import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

import { apply, buildRescueTaskCheck, defaultExec } from '../../lib/index.js'
import { killProcessTree, runBoundedProcess } from '../../lib/bounded-exec.js'

const json = (v) => JSON.stringify(v)
const HEAVY = process.platform === 'win32' && process.env.DSH_HEAVY_EXEC_TESTS === '1'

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

async function waitFor(fn, timeoutMs = 2000, stepMs = 20) {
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

function makeFakeStream() {
  const s = new EventEmitter()
  s.destroyed = false
  s.destroy = () => { s.destroyed = true }
  return s
}

function makeFakeChild(pid = 4242) {
  const c = new EventEmitter()
  c.pid = pid
  c.stdout = makeFakeStream()
  c.stderr = makeFakeStream()
  c.killCalls = []
  c.kill = (sig) => {
    c.killCalls.push({ sig, at: Date.now() })
    return true
  }
  return c
}

function countAllListeners(emitter, events) {
  return events.reduce((acc, ev) => acc + emitter.listenerCount(ev), 0)
}

function callDoctor(handler) {
  return new Promise((resolve) => {
    const req = Readable.from([])
    req.method = 'GET'
    req.url = '/api/board/ui/doctor'
    req.headers = { host: '127.0.0.1:2980' }
    const res = {
      status: 0,
      writeHead(code) { this.status = code; return this },
      setHeader() { return this },
      end(buf) { resolve({ status: this.status, body: String(buf || '') }) },
    }
    handler(req, res)
  })
}

// ── 既有 7 条（CC-B1D-01：仅补 await，标题与断言不变）────────────────────────

test('rescue-task：任务不存在 → info（提示怎么布置）', async () => {
  const r = await buildRescueTaskCheck({ exec: () => json({ exists: false }) })
  assert.equal(r.id, 'rescue-task')
  assert.equal(r.level, 'info')
  assert.match(r.message, /未布置/)
  assert.match(r.hint, /arm-rescue\.ps1/)
})

test('rescue-task：Running 且 lastResult=0 → info', async () => {
  const r = await buildRescueTaskCheck({
    exec: () => json({ exists: true, state: 'Running', lastResult: 0, lastRun: '2026-11-28 01:00:00' }),
  })
  assert.equal(r.level, 'info')
  assert.match(r.message, /state=Running/)
})

test('rescue-task：Disabled → error', async () => {
  const r = await buildRescueTaskCheck({ exec: () => json({ exists: true, state: 'Disabled', lastResult: 267011 }) })
  assert.equal(r.level, 'error')
  assert.match(r.message, /Disabled/)
})

test('rescue-task：Ready 且 lastResult 非 0 → warn', async () => {
  const r = await buildRescueTaskCheck({
    exec: () => json({ exists: true, state: 'Ready', lastResult: -2147024894 }),
  })
  assert.equal(r.level, 'warn')
  assert.match(r.message, /lastResult=-2147024894/)
})

test('rescue-task：查询抛错/超时 → info，不抛异常', async () => {
  const r = await buildRescueTaskCheck({
    exec: () => {
      throw new Error('spawnSync pwsh ETIMEDOUT')
    },
  })
  assert.equal(r.level, 'info')
  assert.match(r.message, /无法查询看门狗任务/)
})

test('rescue-task：exec 返回对象同样可用', async () => {
  const r = await buildRescueTaskCheck({ exec: () => ({ exists: true, state: 'Ready', lastResult: 0 }) })
  assert.equal(r.level, 'info')
})

test('rescue-task：Ready + 267011（尚未首次运行）→ info，不是 warn', async () => {
  const r = await buildRescueTaskCheck({
    exec: () => json({ exists: true, state: 'Ready', lastResult: 267011, nextRun: '2099-01-01 00:00:00' }),
  })
  assert.equal(r.level, 'info')
  assert.match(r.message, /尚未|等待首次/)
})

// ── B1-D 新增回归 ─────────────────────────────────────────────────────────────

test('B1D-RESCUE-01：真实父/孙进程占 stdout/stderr 超时后有界返回 ETIMEDOUT 且父孙均已终止', async () => {
  // Part A: 单进程超时 250ms
  const t0a = Date.now()
  const singleRes = await runBoundedProcess(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    { timeoutMs: 250, taskkillTimeoutMs: 1500, killGraceMs: 1000 },
  )
  const elapsedA = Date.now() - t0a
  assert.equal(singleRes.ok, false)
  assert.equal(singleRes.timedOut, true)
  assert.equal(singleRes.exitConfirmed, true)
  assert.equal(singleRes.killUnconfirmed, false)
  assert.ok(elapsedA < 3500, `单进程超时结算耗时过长：${elapsedA}ms`)

  // Part B: 真实父 + 真实孙进程（继承 stdout/stderr 保持管道打开）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-rescue-01-'))
  const pidFile = path.join(dir, 'pids.json')
  const pids = { parentPid: 0, grandPid: 0 }
  try {
    const parentScript = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      'const pidFile = process.argv[1];',
      "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });",
      'const tmp = pidFile + ".tmp";',
      'fs.writeFileSync(tmp, JSON.stringify({ parentPid: process.pid, grandPid: g.pid }));',
      'fs.renameSync(tmp, pidFile);',
      'setInterval(() => {}, 1000);',
    ].join(' ')
    const t0 = Date.now()
    const runPromise = runBoundedProcess(
      process.execPath,
      ['-e', parentScript, pidFile],
      { timeoutMs: 1000, taskkillTimeoutMs: 1500, killGraceMs: 1000 },
    )
    const spawned = await waitFor(() => fs.existsSync(pidFile), 2000, 15)
    assert.equal(spawned, true, '父/孙进程应在超时前写入 pidFile')
    const rec = JSON.parse(fs.readFileSync(pidFile, 'utf8'))
    pids.parentPid = rec.parentPid
    pids.grandPid = rec.grandPid

    const res = await runPromise
    const elapsed = Date.now() - t0
    assert.equal(res.ok, false)
    assert.equal(res.timedOut, true)
    assert.equal(res.exitConfirmed, true)
    assert.equal(res.killUnconfirmed, false)
    assert.ok(elapsed < 3500, `父孙超时结算应 <3500ms，实际 ${elapsed}ms`)

    const parentDead = await waitFor(() => !isAlive(pids.parentPid), 500, 20)
    const grandDead = await waitFor(() => !isAlive(pids.grandPid), 500, 20)
    assert.equal(parentDead, true, `父进程未退出 pid=${pids.parentPid}`)
    assert.equal(grandDead, true, `孙进程未退出 pid=${pids.grandPid}`)
  } finally {
    forceKill(pids.grandPid)
    forceKill(pids.parentPid)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  // Part C: buildRescueTaskCheck 对 ETIMEDOUT 分类
  const r = await buildRescueTaskCheck({
    exec: async () => {
      const err = new Error('pwsh ETIMEDOUT (250ms)')
      err.code = 'ETIMEDOUT'
      throw err
    },
  })
  assert.equal(r.level, 'info')
  assert.match(r.message, /无法查询看门狗任务.*ETIMEDOUT/)
})

test('B1D-RESCUE-02：apply + rescueTaskExec 并发 3 路 doctor 不阻塞事件循环、单飞去重且 cleanup 立即中止', async () => {
  const prevState = process.env.DSH_TEAM_STATE_DIR
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR
  const origFetch = globalThis.fetch
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-rescue-02-st-'))
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-rescue-02-id-'))
  process.env.DSH_TEAM_STATE_DIR = stateDir
  process.env.DSH_TEAM_IDENTITY_DIR = idDir
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify({ ok: true, machines: {}, tasks: {}, counts: {} }),
  })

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

  const baseCfg = {
    boardUrl: 'http://127.0.0.1:1',
    machine: 'rescue-02-host',
    token: 'fixture-token',
    timeoutMs: 300,
    writeTimeoutMs: 300,
    autoDispatch: false,
    petImage: '',
  }

  try {
    // 子场景 1：并发 3 路 doctor 单飞去重 + 事件循环非阻塞 + 20s TTL 缓存 + 默认 2000ms 超时
    let execCalls = 0
    let receivedOpts = null
    const REQUIRED_EVENT_LOOP_TICKS = 3
    let ticks = 0
    let ticker = null
    let notifyEnoughTicks = null
    const enoughTicks = new Promise((resolve) => { notifyEnoughTicks = resolve })
    const { routes, ctx } = makeCtx()
    const cleanup = apply(ctx, {
      ...baseCfg,
      rescueTaskExec: async (_name, opts) => {
        execCalls += 1
        receivedOpts = opts
        // 事件驱动等待：在途查询要等事件循环真实跑满 REQUIRED_EVENT_LOOP_TICKS 个 interval 拍才返回。
        // 不依赖「120ms 墙钟内能塞进几拍 setInterval」——Windows 并发调度下定时器可能被合并/延迟而少一拍。
        await enoughTicks
        return { exists: true, state: 'Ready', lastResult: 0, lastRun: '2026-12-27 12:00:00' }
      },
    })
    try {
      const handler = routes.get('/api/board/ui/doctor')
      assert.ok(handler, 'doctor 路由未注册')
      ticker = setInterval(() => {
        ticks += 1
        if (ticks >= REQUIRED_EVENT_LOOP_TICKS) notifyEnoughTicks()
      }, 20)
      const [r1, r2, r3] = await Promise.all([callDoctor(handler), callDoctor(handler), callDoctor(handler)])
      clearInterval(ticker)
      ticker = null
      assert.equal(execCalls, 1, `并发 3 路应合并为 1 次调用，实际 ${execCalls}`)
      assert.equal(receivedOpts && receivedOpts.timeoutMs, 2000, `doctor 看门狗查询默认超时应为 2000ms，实际 ${receivedOpts && receivedOpts.timeoutMs}`)
      assert.equal(receivedOpts && receivedOpts.taskkillTimeoutMs, 1500)
      assert.equal(receivedOpts && receivedOpts.killGraceMs, 1000)
      assert.ok(ticks >= REQUIRED_EVENT_LOOP_TICKS, `异步查询期间事件循环定时器应持续触发（ticks>=${REQUIRED_EVENT_LOOP_TICKS}），实际 ${ticks}`)
      for (const r of [r1, r2, r3]) {
        assert.equal(r.status, 200)
        const j = JSON.parse(r.body)
        const item = (j.checks || []).find((c) => c.id === 'rescue-task')
        assert.ok(item && item.level === 'info')
      }
      // 第 4 次命中 20s TTL 缓存
      const r4 = await callDoctor(handler)
      assert.equal(r4.status, 200)
      assert.equal(execCalls, 1, `缓存期内不应再次调用 exec，实际 ${execCalls}`)
    } finally {
      if (ticker) clearInterval(ticker)
      cleanup()
    }

    // 子场景 2：cleanup() 立即 abort 在途查询，doctor 有界收尾
    let aborted = false
    let abortCalls = 0
    const ctx2 = makeCtx()
    const cleanup2 = apply(ctx2.ctx, {
      ...baseCfg,
      rescueTaskExec: async (_name, opts) => {
        abortCalls += 1
        return new Promise((_, reject) => {
          const onAbort = () => {
            aborted = true
            reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }))
          }
          if (opts && opts.signal) {
            if (opts.signal.aborted) onAbort()
            else opts.signal.addEventListener('abort', onAbort, { once: true })
          }
        })
      },
    })
    const handler2 = ctx2.routes.get('/api/board/ui/doctor')
    const tAbort = Date.now()
    const pendingDoctor = callDoctor(handler2)
    await waitFor(() => abortCalls === 1, 500, 10)
    cleanup2()
    const rAbort = await pendingDoctor
    const abortElapsed = Date.now() - tAbort
    assert.equal(aborted, true, 'cleanup 应中止在途 rescueTaskExec signal')
    assert.ok(abortElapsed < 1000, `abort 后 doctor 应快速结算，实际 ${abortElapsed}ms`)
    assert.equal(rAbort.status, 200)

    // 子场景 3：非函数注入一律忽略且不落盘到 config.json
    const ctx3 = makeCtx()
    const cleanup3 = apply(ctx3.ctx, {
      ...baseCfg,
      rescueTaskExec: 'not-a-function',
      workloadProbeRunner: { fake: true },
    })
    try {
      const cfgFile = path.join(stateDir, 'config.json')
      const saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
      assert.equal(Object.prototype.hasOwnProperty.call(saved, 'rescueTaskExec'), false)
      assert.equal(Object.prototype.hasOwnProperty.call(saved, 'workloadProbeRunner'), false)
    } finally {
      cleanup3()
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

test('B1D-RESCUE-03：假永不退出进程与出错/挂住 taskkill 在 grace 后单次结算并清理监听与管道', async () => {
  // Case 1: taskkill 异步 error，必须先等 error 再兜底杀父；grace 后 killUnconfirmed、流销毁、监听归零
  const child1 = makeFakeChild(5151)
  const events1 = []
  const killer1 = new EventEmitter()
  killer1.pid = 8181
  killer1.kill = () => { events1.push('killer-kill') }
  child1.kill = (sig) => { events1.push(`child-kill:${sig}`); return true }
  const p1 = runBoundedProcess('fake-pwsh', [], {
    platform: 'win32',
    timeoutMs: 30,
    taskkillTimeoutMs: 200,
    killGraceMs: 50,
    spawnImpl: (file) => {
      if (String(file).toLowerCase().includes('taskkill')) {
        setTimeout(() => {
          events1.push('killer-error')
          killer1.emit('error', new Error('spawn ENOENT'))
        }, 25)
        return killer1
      }
      return child1
    },
  })
  const res1 = await p1
  assert.equal(res1.timedOut, true)
  assert.equal(res1.ok, false)
  assert.equal(res1.exitConfirmed, false)
  assert.equal(res1.killUnconfirmed, true)
  assert.equal(res1.killResult.reason, 'error')
  assert.ok(events1.indexOf('killer-error') < events1.indexOf('child-kill:SIGKILL'), `必须先等 taskkill 出错再杀父：${events1.join(',')}`)
  assert.equal(child1.stdout.destroyed, true)
  assert.equal(child1.stderr.destroyed, true)
  assert.equal(countAllListeners(child1, ['error', 'exit', 'close']), 0)
  assert.equal(countAllListeners(child1.stdout, ['data', 'error']), 0)
  assert.equal(countAllListeners(child1.stderr, ['data', 'error']), 0)

  // Case 2: taskkill 挂死超时，先杀 killer 再杀父；grace 后 killUnconfirmed、监听归零
  const child2 = makeFakeChild(5252)
  const events2 = []
  const killer2 = new EventEmitter()
  killer2.pid = 8282
  killer2.kill = () => { events2.push('killer-kill') }
  child2.kill = (sig) => { events2.push(`child-kill:${sig}`); return true }
  const p2 = runBoundedProcess('fake-pwsh', [], {
    platform: 'win32',
    timeoutMs: 30,
    taskkillTimeoutMs: 60,
    killGraceMs: 50,
    spawnImpl: (file) => {
      if (String(file).toLowerCase().includes('taskkill')) return killer2
      return child2
    },
  })
  const res2 = await p2
  assert.equal(res2.timedOut, true)
  assert.equal(res2.ok, false)
  assert.equal(res2.exitConfirmed, false)
  assert.equal(res2.killUnconfirmed, true)
  assert.equal(res2.killResult.reason, 'timeout')
  assert.ok(events2.indexOf('killer-kill') < events2.indexOf('child-kill:SIGKILL'), `必须先终止挂死 taskkill 再杀父：${events2.join(',')}`)
  assert.equal(child2.stdout.destroyed, true)
  assert.equal(child2.stderr.destroyed, true)
  assert.equal(countAllListeners(child2, ['error', 'exit', 'close']), 0)
  assert.equal(countAllListeners(child2.stdout, ['data', 'error']), 0)
  assert.equal(countAllListeners(child2.stderr, ['data', 'error']), 0)

  // Case 3: killProcessTree Windows 先等 taskkill exit 再杀父
  const order3 = []
  const child3 = { pid: 5353, kill: () => { order3.push('child-kill'); return true } }
  const killer3 = new EventEmitter()
  killer3.pid = 8383
  const kp3 = killProcessTree(child3, {
    platform: 'win32',
    taskkillPath: 'taskkill.exe',
    taskkillTimeoutMs: 500,
    spawnImpl: () => {
      setTimeout(() => { order3.push('killer-exit'); killer3.emit('exit', 0) }, 25)
      return killer3
    },
  })
  assert.deepEqual(order3, [], 'taskkill 退出前不得杀父进程')
  const kr3 = await kp3
  assert.equal(kr3.ok, true)
  assert.deepEqual(order3, ['killer-exit', 'child-kill'])

  // Case 4: killProcessTree 非 Windows 优先进程组强杀，失败回退 child.kill
  const signals = []
  const krPg = await killProcessTree(
    { pid: 6161, kill: (sig) => { signals.push(`child:${sig}`) } },
    {
      platform: 'linux',
      killImpl: (pid, sig) => { signals.push(`pg:${pid}:${sig}`) },
    },
  )
  assert.equal(krPg.ok, true)
  assert.equal(krPg.method, 'process-group')
  assert.deepEqual(signals, ['pg:-6161:SIGKILL'])

  const fbSignals = []
  const krFb = await killProcessTree(
    { pid: 6262, kill: (sig) => { fbSignals.push(`child:${sig}`) } },
    {
      platform: 'linux',
      killImpl: () => { const e = new Error('no pg'); e.code = 'EPERM'; throw e },
    },
  )
  assert.equal(krFb.ok, true)
  assert.equal(krFb.method, 'child-kill')
  assert.deepEqual(fbSignals, ['child:SIGKILL'])
})

test('B1D-RESCUE-04：非 Windows 短路不 spawn，CmdletizationQuery_NotFound/坏 JSON/超时/Disabled/267011 分类正确', async () => {
  // 非 Windows 短路不 spawn
  let spawnCalls = 0
  const linuxRes = await buildRescueTaskCheck({
    exec: (taskName, opts) => defaultExec(taskName, {
      ...opts,
      platform: 'linux',
      spawnImpl: () => { spawnCalls += 1; throw new Error('should not spawn on linux') },
    }),
  })
  assert.equal(spawnCalls, 0)
  assert.equal(linuxRes.level, 'info')
  assert.match(linuxRes.message, /ScheduledTasks 仅支持 Windows/)

  // 校验生成的 PS 脚本包含 CmdletizationQuery_NotFound，且 stderr 匹配时归类为未布置
  let capturedCmd = ''
  const fakeNotFound = makeFakeChild(7171)
  const nfRes = await buildRescueTaskCheck({
    exec: (taskName, opts) => defaultExec(taskName, {
      ...opts,
      platform: 'win32',
      spawnImpl: (_file, args) => {
        capturedCmd = String(args[args.length - 1] || '')
        setImmediate(() => {
          fakeNotFound.stderr.emit('data', Buffer.from('CmdletizationQuery_NotFound_TaskName,Get-ScheduledTask', 'utf8'))
          fakeNotFound.emit('exit', 1, null)
          fakeNotFound.emit('close', 1, null)
        })
        return fakeNotFound
      },
    }),
  })
  assert.match(capturedCmd, /CmdletizationQuery_NotFound/)
  assert.equal(nfRes.level, 'info')
  assert.match(nfRes.message, /看门狗任务未布置/)

  // 非缺任务错误（如权限拒绝）保持 无法查询看门狗任务
  const fakeDenied = makeFakeChild(7272)
  const deniedRes = await buildRescueTaskCheck({
    exec: (taskName, opts) => defaultExec(taskName, {
      ...opts,
      platform: 'win32',
      spawnImpl: () => {
        setImmediate(() => {
          fakeDenied.stderr.emit('data', Buffer.from('Access is denied', 'utf8'))
          fakeDenied.emit('exit', 1, null)
          fakeDenied.emit('close', 1, null)
        })
        return fakeDenied
      },
    }),
  })
  assert.equal(deniedRes.level, 'info')
  assert.match(deniedRes.message, /无法查询看门狗任务/)

  // 坏 JSON / 超时 / Disabled / 267011
  const badJson = await buildRescueTaskCheck({ exec: async () => '{broken' })
  assert.equal(badJson.level, 'info')
  assert.match(badJson.message, /无法查询看门狗任务/)

  let customTimeoutSeen = null
  const timedOut = await buildRescueTaskCheck({
    timeoutMs: 1200,
    exec: async (_name, opts) => {
      customTimeoutSeen = opts && opts.timeoutMs
      throw new Error(`pwsh ETIMEDOUT (${opts && opts.timeoutMs}ms)`)
    },
  })
  assert.equal(customTimeoutSeen, 1200)
  assert.equal(timedOut.level, 'info')
  assert.match(timedOut.message, /无法查询看门狗任务.*1200ms/)

  const disabled = await buildRescueTaskCheck({ exec: async () => json({ exists: true, state: 'Disabled', lastResult: 267011 }) })
  assert.equal(disabled.level, 'error')
  assert.match(disabled.message, /Disabled/)

  const neverRun = await buildRescueTaskCheck({ exec: async () => json({ exists: true, state: 'Ready', lastResult: 267011, nextRun: '2099-01-01' }) })
  assert.equal(neverRun.level, 'info')
  assert.match(neverRun.message, /尚未|等待首次/)
})

test('B1D-RESCUE-HEAVY：真实 pwsh 不存在任务名与极短超时有界 ETIMEDOUT（默认 skip 不计 PASS）', async (t) => {
  if (!HEAVY) {
    return t.skip('heavy：仅 Windows 且 DSH_HEAVY_EXEC_TESTS=1 运行（默认 skip 不计 PASS）')
  }
  // (a) 不存在的任务名应归类为 未布置。
  // 真 pwsh 冷启动 + Get-ScheduledTask 的耗时会随机器/并发波动（本机单跑约 1.4s）；并发跑全部 worker 用例时 5s 上限
  // 会被调度挤压成假 ETIMEDOUT。放宽到 20s 仍要求真实 pwsh 正常退出并走「未布置」分类：
  // 超时路径得到的是「无法查询看门狗任务（pwsh ETIMEDOUT ...）」，不会误过下面的 /未布置/ 断言。
  const taskName = `DSH_B1D_NONEXISTENT_${process.pid}_${Date.now()}`
  const missing = await buildRescueTaskCheck({ taskName, timeoutMs: 20000 })
  assert.equal(missing.id, 'rescue-task')
  assert.equal(missing.level, 'info')
  assert.match(missing.message, /未布置/, `actual=${missing.message}`)

  // (b) 极短超时经 defaultExec 应在 <3500ms 内返回 ETIMEDOUT 且 exitConfirmed
  const t0 = Date.now()
  let caught = null
  try {
    await defaultExec(taskName, { timeoutMs: 80, taskkillTimeoutMs: 1500, killGraceMs: 1000 })
  } catch (err) {
    caught = err
  }
  const elapsed = Date.now() - t0
  assert.ok(caught, '极短超时应抛出 ETIMEDOUT')
  assert.equal(caught.code, 'ETIMEDOUT')
  assert.equal(caught.result.exitConfirmed, true)
  assert.equal(caught.result.killUnconfirmed, false)
  assert.ok(elapsed < 3500, `极短超时结算应 <3500ms，实际 ${elapsed}ms`)

  // (c) 真 pwsh 睡眠被极短超时终止后 PID 必须不存在（无残留 pwsh）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1d-rescue-heavy-'))
  const pidFile = path.join(dir, 'pwsh.pid')
  let spawnedPid = 0
  try {
    const p = runBoundedProcess(
      'pwsh',
      ['-NoProfile', '-NonInteractive', '-Command', `$PID | Set-Content -LiteralPath '${pidFile}'; Start-Sleep -Seconds 30`],
      { timeoutMs: 1200, taskkillTimeoutMs: 1500, killGraceMs: 1000 },
    )
    await waitFor(() => fs.existsSync(pidFile), 1100, 20)
    if (fs.existsSync(pidFile)) spawnedPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
    const out = await p
    assert.equal(out.timedOut, true)
    assert.equal(out.exitConfirmed, true)
    if (spawnedPid > 0) {
      const dead = await waitFor(() => !isAlive(spawnedPid), 500, 20)
      assert.equal(dead, true, `pwsh 进程仍残留 pid=${spawnedPid}`)
    }
  } finally {
    forceKill(spawnedPid)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
