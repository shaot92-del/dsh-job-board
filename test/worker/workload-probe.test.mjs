import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { apply, WORKLOAD_PROBE_MAX_BYTES, runWorkloadProbe } from '../../lib/index.js'

const MAX_BYTES = 4 * 1024 * 1024

function isAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch (err) {
    return err && err.code !== 'ESRCH'
  }
}

async function waitFor(fn, timeoutMs = 3000, stepMs = 20) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fn()) return true
    await new Promise((r) => setTimeout(r, stepMs))
  }
  return fn()
}

function forceKill(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return
  try { process.kill(n, 'SIGKILL') } catch { /* ignore */ }
}

function callPost(handler, urlPath, bodyObj) {
  return new Promise((resolve) => {
    const req = Readable.from([Buffer.from(JSON.stringify(bodyObj), 'utf8')])
    req.method = 'POST'
    req.url = urlPath
    req.headers = {
      host: '127.0.0.1:2980',
      'content-type': 'application/json',
      'x-dsh-team-ui': '1',
    }
    const res = {
      status: 0,
      writeHead(code) { this.status = code; return this },
      setHeader() { return this },
      end(buf) { resolve({ status: this.status, body: String(buf || '') }) },
    }
    handler(req, res)
  })
}

test('B1D-WL-01：stdout/stderr 恰好 4 MiB（含多字节 UTF-8）正常成功', async () => {
  assert.equal(WORKLOAD_PROBE_MAX_BYTES, MAX_BYTES)

  // stdout 与 stderr 同时各自恰好 4 MiB（ASCII）
  const exactRes = await runWorkloadProbe('video.transcode', 15000, {
    file: process.execPath,
    args: [
      '-e',
      `const b = Buffer.alloc(${MAX_BYTES}, 0x61); process.stdout.write(b); process.stderr.write(b);`,
    ],
  })
  assert.equal(exactRes.ok, true)
  assert.equal(exactRes.overflowed, false)
  assert.equal(exactRes.timedOut, false)
  assert.equal(exactRes.code, 0)
  assert.equal(Buffer.byteLength(exactRes.stdout, 'utf8'), MAX_BYTES)
  assert.equal(Buffer.byteLength(exactRes.stderr, 'utf8'), MAX_BYTES)

  // 多字节 UTF-8：'中' 占 3 字节 / 1 个 UTF-16 字符；1,398,101 * 3 + 1 = 4,194,304 字节（恰好等于上限放行）
  const utf8ExactScript = "const s = '中'.repeat(1398101) + 'a'; process.stdout.write(s);"
  const utf8Exact = await runWorkloadProbe('video.transcode', 15000, {
    file: process.execPath,
    args: ['-e', utf8ExactScript],
  })
  assert.equal(utf8Exact.ok, true)
  assert.equal(utf8Exact.overflowed, false)
  assert.equal(Buffer.byteLength(utf8Exact.stdout, 'utf8'), MAX_BYTES)

  // 多字节 UTF-8 + 1 字节：UTF-16 length 仅 1,398,103（远小于 4 MiB），但 UTF-8 字节 = 4,194,305，必须触发溢出
  const utf8OverScript = "const s = '中'.repeat(1398101) + 'ab'; process.stdout.write(s);"
  const utf8Over = await runWorkloadProbe('video.transcode', 15000, {
    file: process.execPath,
    args: ['-e', utf8OverScript],
  })
  assert.equal(utf8Over.ok, false)
  assert.equal(utf8Over.overflowed, true)
  assert.equal(utf8Over.overflowStream, 'stdout')
  assert.equal(utf8Over.error, '探测输出超过上限（4 MiB，已终止进程树）')
})

test('B1D-WL-02：stdout 与 stderr 各自超 4 MiB+1B 触发整树强杀与退出确认，父孙 ESRCH 且缓冲有界', async () => {
  for (const streamName of ['stdout', 'stderr']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `b1d-wl-02-${streamName}-`))
    const pidFile = path.join(dir, 'pids.json')
    const pids = { parentPid: 0, grandPid: 0 }
    try {
      const parentScript = [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        'const pidFile = process.argv[1];',
        'const target = process.argv[2];',
        `const overBytes = ${MAX_BYTES} + 1;`,
        "const g = spawn(process.execPath, ['-e', \"process.send('ready'); setInterval(() => {}, 1000);\"], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });",
        "g.once('message', () => {",
        '  const tmp = pidFile + ".tmp";',
        '  fs.writeFileSync(tmp, JSON.stringify({ parentPid: process.pid, grandPid: g.pid }));',
        '  fs.renameSync(tmp, pidFile);',
        '  const chunk = Buffer.alloc(65536, 0x78);',
        '  let remaining = overBytes;',
        '  while (remaining > 0) {',
        '    const n = Math.min(remaining, chunk.length);',
        '    process[target].write(n === chunk.length ? chunk : chunk.subarray(0, n));',
        '    remaining -= n;',
        '  }',
        '  setInterval(() => {}, 1000);',
        '});',
      ].join(' ')
      const t0 = Date.now()
      const p = runWorkloadProbe('video.transcode', 15000, {
        file: process.execPath,
        args: ['-e', parentScript, pidFile, streamName],
        taskkillTimeoutMs: 3000,
        killGraceMs: 3000,
        exitDrainMs: 250,
      })
      const ready = await waitFor(() => fs.existsSync(pidFile), 3000, 15)
      assert.equal(ready, true, `${streamName} 场景应在超时前写入 pidFile`)
      const rec = JSON.parse(fs.readFileSync(pidFile, 'utf8'))
      pids.parentPid = rec.parentPid
      pids.grandPid = rec.grandPid

      const res = await p
      const elapsed = Date.now() - t0
      assert.equal(res.ok, false)
      assert.equal(res.timedOut, false)
      assert.equal(res.overflowed, true)
      assert.equal(res.overflowStream, streamName)
      assert.equal(res.error, '探测输出超过上限（4 MiB，已终止进程树）')
      assert.equal(res.exitConfirmed, true)
      assert.equal(res.killUnconfirmed, false)
      assert.ok(Buffer.byteLength(res[streamName], 'utf8') <= MAX_BYTES, `${streamName} 返回缓冲必须 <= 4 MiB`)
      assert.ok(elapsed < 5000, `${streamName} 溢出强杀耗时过长：${elapsed}ms`)

      const parentDead = await waitFor(() => !isAlive(pids.parentPid), 500, 20)
      const grandDead = await waitFor(() => !isAlive(pids.grandPid), 500, 20)
      assert.equal(parentDead, true, `${streamName} 父进程未退出 pid=${pids.parentPid}`)
      assert.equal(grandDead, true, `${streamName} 孙进程未退出 pid=${pids.grandPid}`)
    } finally {
      forceKill(pids.grandPid)
      forceKill(pids.parentPid)
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
})

test('B1D-WL-03：workload-probe 路由溢出/取消/非零退出 fail-closed（含尾部合法 ok:true）且不写 caps、释放 409 锁', async () => {
  const prevState = process.env.DSH_TEAM_STATE_DIR
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR
  const origFetch = globalThis.fetch
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-wl-03-st-'))
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-wl-03-id-'))
  process.env.DSH_TEAM_STATE_DIR = stateDir
  process.env.DSH_TEAM_IDENTITY_DIR = idDir

  const capsWrites = []
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('/api/caps')) {
      capsWrites.push(JSON.parse(String(init && init.body || '{}')))
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ ok: true }) }
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({
        ok: true,
        machines: {
          'wl-host': { id: 'wl-host', caps: { schema: 2.1, identity: { machine: 'wl-host' }, workloads: [] } },
        },
        tasks: {},
        counts: {},
      }),
    }
  }

  const makeCtx = () => {
    const routes = new Map()
    const ctx = {
      tools: { register: () => () => {} },
      webServer: {
        register: (rt) => { routes.set(rt.path, rt.handler); return () => {} },
        getOrigin: () => 'http://127.0.0.1:9999',
      },
      get: () => null,
      effect: () => {},
      logger: { info() {}, warn() {}, error() {} },
    }
    return { routes, ctx }
  }

  const validJson = JSON.stringify({
    ok: true,
    id: 'video.transcode',
    unit: 'fps',
    value: 120.5,
    samples: 1,
    confidence: 'measured',
    workload: { width: 1920, height: 1080 },
    measuredAt: '2026-12-27T07:00:00Z',
    benchVersion: 1,
    seconds: 2.5,
    tool: 'ffmpeg',
  })

  try {
    let runnerImpl = async () => ({ ok: true, code: 0, stdout: validJson, stderr: '' })
    const { routes, ctx } = makeCtx()
    const cleanup = apply(ctx, {
      boardUrl: 'http://127.0.0.1:1',
      machine: 'wl-host',
      token: 'fixture-token',
      timeoutMs: 300,
      writeTimeoutMs: 300,
      autoDispatch: false,
      petImage: '',
      rescueTaskExec: async () => ({ exists: false }),
      workloadProbeRunner: (id, opts) => runnerImpl(id, opts),
    })
    try {
      const handler = routes.get('/api/board/ui/workload-probe')
      assert.ok(handler, 'workload-probe 路由未注册')

      // (a) 溢出但尾部有合法 ok:true JSON → 500 output-overflow，不解析不写 caps
      runnerImpl = async () => ({
        ok: false,
        timedOut: false,
        overflowed: true,
        overflowStream: 'stdout',
        canceled: false,
        code: null,
        stdout: validJson,
        stderr: '',
        error: '探测输出超过上限（4 MiB，已终止进程树）',
      })
      const ov = await callPost(handler, '/api/board/ui/workload-probe', { workload: 'video.transcode' })
      assert.equal(ov.status, 500)
      const ovJson = JSON.parse(ov.body)
      assert.equal(ovJson.ok, false)
      assert.equal(ovJson.code, 'output-overflow')
      assert.equal(capsWrites.length, 0)

      // (b) 锁已释放：随后合法探测可返回 200 并写 caps
      runnerImpl = async () => ({ ok: true, timedOut: false, overflowed: false, canceled: false, code: 0, stdout: validJson, stderr: '' })
      const okRes = await callPost(handler, '/api/board/ui/workload-probe', { workload: 'video.transcode' })
      assert.equal(okRes.status, 200)
      assert.equal(JSON.parse(okRes.body).saved, true)
      assert.equal(capsWrites.length, 1)

      // (c) 非零退出即使 stdout 有 ok:true → 500 且不写 caps
      runnerImpl = async () => ({ ok: false, timedOut: false, overflowed: false, canceled: false, code: 1, stdout: validJson, stderr: '' })
      const nz = await callPost(handler, '/api/board/ui/workload-probe', { workload: 'video.transcode' })
      assert.equal(nz.status, 500)
      assert.equal(JSON.parse(nz.body).ok, false)
      assert.equal(capsWrites.length, 1)

      // (d) 非零退出且 parsed.error 含 ffmpeg 缺失 → 500 并保留可读错误
      runnerImpl = async () => ({
        ok: false,
        timedOut: false,
        overflowed: false,
        canceled: false,
        code: 1,
        stdout: JSON.stringify({ ok: false, error: 'ffmpeg 不在 PATH' }),
        stderr: '',
      })
      const ff = await callPost(handler, '/api/board/ui/workload-probe', { workload: 'video.transcode' })
      assert.equal(ff.status, 500)
      assert.match(JSON.parse(ff.body).error, /ffmpeg/)
      assert.equal(capsWrites.length, 1)

      // (e) 超时 → 504 原文案且不写 caps
      runnerImpl = async () => ({
        ok: false,
        timedOut: true,
        overflowed: false,
        canceled: false,
        code: null,
        stdout: validJson,
        stderr: '',
      })
      const to = await callPost(handler, '/api/board/ui/workload-probe', { workload: 'video.transcode' })
      assert.equal(to.status, 504)
      assert.match(JSON.parse(to.body).error, /探测超时（已终止 ffmpeg 进程树）/)
      assert.equal(capsWrites.length, 1)

      // (f) 并发 409 + cleanup abort → 503 且即使尾部有 ok:true 也不写 caps
      let started = false
      let releaseAbort = null
      runnerImpl = async (_id, opts) => {
        started = true
        await new Promise((resolve) => {
          releaseAbort = resolve
          if (opts && opts.signal) {
            opts.signal.addEventListener('abort', () => resolve(), { once: true })
          }
        })
        return { ok: true, timedOut: false, overflowed: false, canceled: false, code: 0, stdout: validJson, stderr: '' }
      }
      const inFlight = callPost(handler, '/api/board/ui/workload-probe', { workload: 'video.transcode' })
      await waitFor(() => started, 500, 10)
      const busy = await callPost(handler, '/api/board/ui/workload-probe', { workload: 'video.interp' })
      assert.equal(busy.status, 409)
      cleanup()
      if (releaseAbort) releaseAbort()
      const canceledRes = await inFlight
      assert.equal(canceledRes.status, 503)
      assert.equal(JSON.parse(canceledRes.body).code, 'canceled')
      assert.equal(capsWrites.length, 1)
    } finally {
      cleanup()
    }

    // (g) 非函数 workloadProbeRunner 不落盘
    const ctx2 = makeCtx()
    const cleanup2 = apply(ctx2.ctx, {
      boardUrl: 'http://127.0.0.1:1',
      machine: 'wl-host',
      token: 'fixture-token',
      autoDispatch: false,
      petImage: '',
      rescueTaskExec: async () => ({ exists: false }),
      workloadProbeRunner: 'invalid-string',
    })
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(stateDir, 'config.json'), 'utf8'))
      assert.equal(Object.prototype.hasOwnProperty.call(saved, 'workloadProbeRunner'), false)
    } finally {
      cleanup2()
    }
  } finally {
    globalThis.fetch = origFetch
    if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR
    else process.env.DSH_TEAM_STATE_DIR = prevState
    if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR
    else process.env.DSH_TEAM_IDENTITY_DIR = prevId
    try { fs.rmSync(stateDir, { recursive: true, force: true }) } catch { /* ignore */ }
    try { fs.rmSync(idDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

test('B1D-WL-04：exitDrainMs 有界结算、超时、AbortSignal 取消父孙与预取消、spawn ENOENT 无泄漏', async () => {
  // (a) 父进程正常早退，但孙进程保持 stdout 打开 → exitDrainMs 有界结算
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-wl-04a-'))
  const grandPidFile = path.join(dirA, 'grand.pid')
  let grandPid = 0
  try {
    const scriptA = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      'const pf = process.argv[1];',
      "const g = spawn(process.execPath, ['-e', \"process.send('ready'); setInterval(() => {}, 1000);\"], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });",
      "g.once('message', () => {",
      '  fs.writeFileSync(pf, String(g.pid));',
      "  g.disconnect();",
      "  g.unref();",
      "  process.stdout.write(JSON.stringify({ ok: true }) + '\\n');",
      '  process.exit(0);',
      '});',
    ].join(' ')
    const t0 = Date.now()
    const drainRes = await runWorkloadProbe('video.transcode', 10000, {
      file: process.execPath,
      args: ['-e', scriptA, grandPidFile],
      exitDrainMs: 250,
    })
    const elapsed = Date.now() - t0
    if (fs.existsSync(grandPidFile)) grandPid = Number(fs.readFileSync(grandPidFile, 'utf8').trim())
    assert.equal(drainRes.ok, true)
    assert.equal(drainRes.code, 0)
    assert.equal(drainRes.exitConfirmed, true)
    assert.equal(drainRes.timedOut, false)
    assert.match(drainRes.stdout, /"ok":true/)
    assert.ok(elapsed < 2500, `exitDrain 应有界快速结算，实际 ${elapsed}ms`)
  } finally {
    forceKill(grandPid)
    try { fs.rmSync(dirA, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  // (b) 超时
  const toRes = await runWorkloadProbe('video.transcode', 200, {
    file: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    taskkillTimeoutMs: 1500,
    killGraceMs: 1000,
  })
  assert.equal(toRes.ok, false)
  assert.equal(toRes.timedOut, true)
  assert.equal(toRes.exitConfirmed, true)
  assert.equal(toRes.error, '探测超时（已终止 ffmpeg 进程树）')

  // (c) 预取消不 spawn + 在途 AbortSignal 终止父与孙
  const preAc = new AbortController()
  preAc.abort()
  let preSpawnCalled = false
  const preRes = await runWorkloadProbe('video.transcode', 5000, {
    signal: preAc.signal,
    spawnImpl: () => { preSpawnCalled = true; throw new Error('should not spawn') },
  })
  assert.equal(preSpawnCalled, false)
  assert.equal(preRes.ok, false)
  assert.equal(preRes.canceled, true)

  const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-wl-04c-'))
  const pidFileC = path.join(dirC, 'pids.json')
  const pidsC = { parentPid: 0, grandPid: 0 }
  try {
    const scriptC = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      'const pf = process.argv[1];',
      "const g = spawn(process.execPath, ['-e', \"process.send('ready'); setInterval(() => {}, 1000);\"], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });",
      "g.once('message', () => {",
      '  const tmp = pf + ".tmp";',
      '  fs.writeFileSync(tmp, JSON.stringify({ parentPid: process.pid, grandPid: g.pid }));',
      '  fs.renameSync(tmp, pf);',
      '  setInterval(() => {}, 1000);',
      '});',
    ].join(' ')
    const ac = new AbortController()
    const pC = runWorkloadProbe('video.transcode', 15000, {
      file: process.execPath,
      args: ['-e', scriptC, pidFileC],
      signal: ac.signal,
      taskkillTimeoutMs: 3000,
      killGraceMs: 3000,
    })
    const readyC = await waitFor(() => fs.existsSync(pidFileC), 3000, 15)
    assert.equal(readyC, true, '取消场景应在超时前写入 pidFile')
    const recC = JSON.parse(fs.readFileSync(pidFileC, 'utf8'))
    pidsC.parentPid = recC.parentPid
    pidsC.grandPid = recC.grandPid
    ac.abort()

    const cancelRes = await pC
    assert.equal(cancelRes.ok, false)
    assert.equal(cancelRes.canceled, true)
    assert.equal(cancelRes.exitConfirmed, true)
    assert.equal(cancelRes.error, '探测已取消（插件已卸载或中止）')
    assert.equal(await waitFor(() => !isAlive(pidsC.parentPid), 500, 20), true)
    assert.equal(await waitFor(() => !isAlive(pidsC.grandPid), 500, 20), true)
  } finally {
    forceKill(pidsC.grandPid)
    forceKill(pidsC.parentPid)
    try { fs.rmSync(dirC, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  // (d) spawn ENOENT
  const missingBin = path.join(os.tmpdir(), `nonexistent-b1d-bin-${process.pid}-${Date.now()}`)
  const enoentRes = await runWorkloadProbe('video.transcode', 5000, { file: missingBin, args: [] })
  assert.equal(enoentRes.ok, false)
  assert.equal(enoentRes.timedOut, false)
  assert.equal(enoentRes.overflowed, false)
  assert.equal(enoentRes.canceled, false)
  assert.ok(enoentRes.error.length > 0)
})
