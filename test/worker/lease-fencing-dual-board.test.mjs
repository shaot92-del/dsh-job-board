// Issue #10-1 / #10-2 行为级回归：双板（solo-board.mjs 与 tools/board_server.py）租约 fencing。
// 覆盖：单调 lease_epoch、旧 epoch 延迟写 409 且不改状态（含终态/错机器/旧 holder/无 holder 优先诊断）、
// 同 epoch 同终态幂等、attach 轮换 epoch 后旧持有者失效、旧协议 Worker holder-scoped 兼容与升级后被 fence、
// 严格模式拒旧版 claim、旧状态文件缺字段迁移后过期接管。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { startSoloBoard } from '../../lib/solo-board.mjs';
import { WORKER_PROTOCOL } from '../../lib/worker/worker.js';
import { freeSafePort } from './safe-port.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY_BOARD = path.join(REPO_ROOT, 'tools', 'board_server.py');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
const rid = (n = 4) => crypto.randomBytes(n).toString('hex');

function probePython(cmd, args = []) {
  try {
    const r = spawnSync(cmd, [...args, '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
    return r.status === 0 && String(r.stdout || '').trim() === '3';
  } catch { return false; }
}
function findPython() {
  const custom = String(process.env.DSH_PYTHON || '').trim();
  if (custom) return probePython(custom) ? { cmd: custom, args: [] } : null;
  const cands = process.platform === 'win32'
    ? [{ cmd: 'python', args: [] }, { cmd: 'python3', args: [] }, { cmd: 'py', args: ['-3'] }]
    : [{ cmd: 'python3', args: [] }, { cmd: 'python', args: [] }];
  return cands.find((c) => probePython(c.cmd, c.args)) || null;
}
const PY = findPython();

async function httpJson(baseUrl, token, method, apiPath, body) {
  const headers = { 'x-board-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(6000),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 120) }; }
  return { status: res.status, data };
}

/** 最小双板驱动（只依赖生产模块；solo 进程内，python 独立子进程）。 */
function makeBoard(kind, stateDir, { envExtra = {}, soloOpts = {} } = {}) {
  const token = `ut-${rid(10)}`;
  const stateFile = kind === 'solo' ? path.join(stateDir, 'solo-board.json') : path.join(stateDir, 'state.json');
  let solo = null;
  let proc = null;
  let baseUrl = '';
  let errTail = '';
  async function up() {
    if (kind === 'solo') {
      solo = await startSoloBoard({ stateDir, host: '127.0.0.1', port: 0, token, ...soloOpts });
      baseUrl = solo.url;
      return;
    }
    fs.mkdirSync(stateDir, { recursive: true });
    const port = await freeSafePort();
    const env = { ...process.env, GP_BOARD_TOKENS: token, PYTHONIOENCODING: 'utf-8', GP_BOARD_ALLOW_LEGACY_WORKERS: '1', ...envExtra };
    if (!('GP_BOARD_MIN_WORKER_PROTOCOL' in envExtra)) delete env.GP_BOARD_MIN_WORKER_PROTOCOL;
    errTail = '';
    proc = spawn(PY.cmd, [...PY.args, PY_BOARD, '--bind', '127.0.0.1', '--port', String(port), '--state', stateFile], {
      env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    proc.stderr.on('data', (c) => { errTail = (`${errTail}${c}`).slice(-800); });
    baseUrl = `http://127.0.0.1:${port}`;
    try {
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        if (proc.exitCode !== null) {
          throw new Error(`python board exited early code=${proc.exitCode}: ${errTail.split(token).join('<redacted>').slice(-400)}`);
        }
        try {
          const r = await fetch(`${baseUrl}/api/health`, { headers: { 'x-board-token': token }, signal: AbortSignal.timeout(1500) });
          if (r.status === 200) return;
        } catch { /* wait */ }
        await sleep(80);
      }
      throw new Error(`python board not healthy: ${errTail.split(token).join('<redacted>').slice(-400)}`);
    } catch (err) {
      await down();
      throw err;
    }
  }
  async function down() {
    if (solo) { const s = solo; solo = null; await s.close(); }
    if (proc) {
      const p = proc; proc = null;
      if (p.exitCode === null) {
        const exited = new Promise((r) => p.once('exit', r));
        try { p.kill(); } catch { /* ignore */ }
        await Promise.race([exited, sleep(3000)]);
        if (p.exitCode === null) { try { p.kill('SIGKILL'); } catch { /* ignore */ } await Promise.race([exited, sleep(1500)]); }
      }
    }
  }
  const call = (method, apiPath, body) => httpJson(baseUrl, token, method, apiPath, body);
  // solo 板在 Phase B 后与 uiCreateTask 共用建单校验：machine 必须是已上报的已知身份。
  // 夹具在 create 前先 /api/seen 登记 worker（与真实副机首次上线 touchMachine 的路径一致）。
  const post = async (action, body) => {
    if (kind === 'solo' && action === 'create' && body && body.machine) {
      await call('POST', '/api/seen', { machine: body.machine });
    }
    return call('POST', `/api/${action}`, body || {});
  };
  async function task(id) {
    const s = await call('GET', '/api/board');
    const tasks = s.data && s.data.tasks;
    if (Array.isArray(tasks)) return tasks.find((t) => t && (t.id === id || t.task_id === id)) || null;
    return (tasks && tasks[id]) || Object.values(tasks || {}).find((t) => t && (t.id === id || t.task_id === id)) || null;
  }
  async function machine(id) {
    const s = await call('GET', '/api/board');
    const ms = s.data && s.data.machines;
    if (Array.isArray(ms)) return ms.find((m) => m && (m.id === id || m.machine === id || m.name === id)) || null;
    return (ms && ms[id]) || null;
  }
  return { up, down, call, post, task, machine, stateFile, baseUrl };
}

function errCode(r) { return String((r.data && (r.data.code || r.data.error)) || ''); }
function createBody(id, machine, extra = {}) {
  return { task_id: id, title: `ut ${id}`, goal: 'echo neutral', machine, mode: 'exec', dispatch: 'auto', ...extra };
}
function mutateStateTask(stateFile, taskId, fn) {
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const tasks = state.tasks;
  const t = Array.isArray(tasks) ? tasks.find((x) => x && (x.id === taskId || x.task_id === taskId)) : (tasks[taskId] || Object.values(tasks).find((x) => x && (x.id === taskId || x.task_id === taskId)));
  assert.ok(t, 'state task exists');
  fn(t);
  fs.writeFileSync(stateFile, `${JSON.stringify(state)}\n`, 'utf8');
}

for (const kind of ['solo', 'python']) {
  const skip = kind === 'python' && !PY ? 'python 不可用' : false;

  test('LEASE-EPOCH[' + kind + ']：claim 发放单调 epoch；旧/缺失 epoch 的 beat/mark 409 且不改状态；同 epoch 幂等；旧 epoch 终态后仍诊断 stale', { skip }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lease-a-${kind}-`));
    const b = makeBoard(kind, dir);
    try {
      await b.up();
      const id = `la-${rid()}`;
      assert.equal((await b.post('create', createBody(id, 'worker-a'))).status, 200);
      const c = await b.post('claim', { task_id: id, machine: 'worker-a', holder: 'inst-a1', minutes: 10, protocol: WORKER_PROTOCOL });
      assert.equal(c.status, 200, JSON.stringify(c.data));
      assert.equal(c.data.fenced, true);
      assert.equal(Number(c.data.lease_protocol), 2);
      assert.ok(Number.isInteger(c.data.lease_epoch) && c.data.lease_epoch >= 1, `epoch=${c.data.lease_epoch}`);
      const e1 = c.data.lease_epoch;

      const beatOk = await b.post('beat', { task_id: id, machine: 'worker-a', holder: 'inst-a1', minutes: 10, progress: 'p1', lease_epoch: e1, protocol: WORKER_PROTOCOL });
      assert.equal(beatOk.status, 200);
      const beatStale = await b.post('beat', { task_id: id, machine: 'worker-a', holder: 'inst-a1', minutes: 10, progress: 'p2', lease_epoch: e1 - 1, protocol: WORKER_PROTOCOL });
      assert.equal(beatStale.status, 409);
      assert.equal(errCode(beatStale), 'lease-epoch-stale');
      const beatMissing = await b.post('beat', { task_id: id, machine: 'worker-a', holder: 'inst-a1', minutes: 10, progress: 'p3' });
      assert.equal(beatMissing.status, 409);
      assert.equal(errCode(beatMissing), 'lease-epoch-required');

      const markStale = await b.post('mark', { task_id: id, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'stale-mark', lease_epoch: e1 - 1, protocol: WORKER_PROTOCOL });
      assert.equal(markStale.status, 409);
      assert.equal(errCode(markStale), 'lease-epoch-stale');
      let t = await b.task(id);
      assert.ok(['claimed', 'running'].includes(t.status));
      assert.ok(!String(t.note || '').includes('stale-mark'));
      assert.ok(!String(t.progress || '').includes('p2') && !String(t.progress || '').includes('p3'), '被拒的 beat 不得写入 progress');

      const markMissing = await b.post('mark', { task_id: id, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'no-epoch' });
      assert.equal(markMissing.status, 409);
      assert.equal(errCode(markMissing), 'lease-epoch-required');

      const done = await b.post('mark', { task_id: id, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'done-once', lease_epoch: e1, protocol: WORKER_PROTOCOL });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.notEqual(done.data.idempotent, true);
      assert.equal((await b.task(id)).status, 'done');
      const replay = await b.post('mark', { task_id: id, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'done-once', lease_epoch: e1, protocol: WORKER_PROTOCOL });
      assert.equal(replay.status, 200);
      assert.equal(replay.data.idempotent, true);
      // 终态后旧 epoch 的延迟写：必须仍是可诊断的 lease-epoch-stale 409（不是泛化终态错误），且不覆盖 done。
      const lateStale = await b.post('mark', { task_id: id, machine: 'worker-a', holder: 'inst-a1', status: 'failed', note: 'late-fail', lease_epoch: e1 - 1, protocol: WORKER_PROTOCOL });
      assert.equal(lateStale.status, 409);
      assert.equal(errCode(lateStale), 'lease-epoch-stale');
      t = await b.task(id);
      assert.equal(t.status, 'done');
      assert.ok(!String(t.note || '').includes('late-fail'));
    } finally {
      await b.down();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('LEASE-ATTACH[' + kind + ']：attach 轮换 epoch 并升级 fenced；旧持有者/旧 epoch 延迟 mark/beat 被拒且不改 running；新 epoch 可交付', { skip }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lease-b-${kind}-`));
    const b = makeBoard(kind, dir);
    try {
      await b.up();
      const id = `lb-${rid()}`;
      await b.post('create', createBody(id, 'worker-b'));
      const c = await b.post('claim', { task_id: id, machine: 'worker-b', holder: 'inst-b1', minutes: 10, protocol: WORKER_PROTOCOL });
      assert.equal(c.status, 200);
      const eOld = c.data.lease_epoch;
      const att = await b.post('attach', { task_id: id, remote_id: 'remote-ut-1' });
      assert.equal(att.status, 200, JSON.stringify(att.data));
      assert.equal(att.data.fenced, true);
      assert.equal(Number(att.data.lease_protocol), 2);
      const eNew = att.data.lease_epoch;
      assert.ok(Number.isInteger(eNew) && eNew > eOld, `e=${eOld}->${eNew}`);
      let t = await b.task(id);
      assert.equal(t.status, 'running');
      assert.ok(!t.holder);

      const late = await b.post('mark', { task_id: id, machine: 'worker-b', holder: 'inst-b1', status: 'done', note: 'old-holder-late', lease_epoch: eOld, protocol: WORKER_PROTOCOL });
      assert.equal(late.status, 409);
      assert.equal(errCode(late), 'lease-epoch-stale');
      const staleBeat = await b.post('beat', { task_id: id, machine: 'worker-b', holder: 'inst-b1', minutes: 10, progress: 'old-beat', lease_epoch: eOld, protocol: WORKER_PROTOCOL });
      assert.equal(staleBeat.status, 409);
      assert.equal(errCode(staleBeat), 'lease-epoch-stale');
      t = await b.task(id);
      assert.equal(t.status, 'running');
      assert.ok(!String(t.note || '').includes('old-holder-late'));

      assert.equal((await b.post('beat', { task_id: id, machine: 'worker-b', minutes: 10, progress: 'new-beat', lease_epoch: eNew, protocol: WORKER_PROTOCOL })).status, 200);
      const newDone = await b.post('mark', { task_id: id, machine: 'worker-b', status: 'done', note: 'new-owner', lease_epoch: eNew, protocol: WORKER_PROTOCOL });
      assert.equal(newDone.status, 200);
      const after = await b.post('mark', { task_id: id, machine: 'worker-b', holder: 'inst-b1', status: 'failed', note: 'old-after-terminal', lease_epoch: eOld, protocol: WORKER_PROTOCOL });
      assert.equal(after.status, 409);
      assert.equal(errCode(after), 'lease-epoch-stale');
      assert.equal((await b.task(id)).status, 'done');
    } finally {
      await b.down();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('LEASE-LEGACY[' + kind + ']：旧协议 Worker 默认 holder-scoped 兼容、caps 记录 protocol<2；attach 后被 fence；严格模式拒旧版 claim', { skip }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lease-c-${kind}-`));
    const b = makeBoard(kind, dir);
    try {
      await b.up();
      const id = `lc-${rid()}`;
      await b.post('create', createBody(id, 'worker-legacy'));
      const caps = await b.post('caps', { machine: 'worker-legacy', caps: { protocol: 1, fencing: false, alias: 'Legacy-UT' } });
      assert.equal(caps.status, 200);
      const m = await b.machine('worker-legacy');
      assert.ok(m && Number(m.caps && m.caps.protocol) === 1 && m.caps.fencing !== true, '旧协议能力必须可被 doctor 识别（protocol<2, fencing!==true）');

      const c = await b.post('claim', { task_id: id, machine: 'worker-legacy', holder: 'legacy/1', minutes: 10 });
      assert.equal(c.status, 200, JSON.stringify(c.data));
      assert.equal(c.data.fenced, false);
      assert.equal(Number(c.data.lease_protocol), 0);
      assert.ok(Number.isInteger(c.data.lease_epoch) && c.data.lease_epoch >= 1);
      const eOld = c.data.lease_epoch;
      // 旧协议不带 epoch：holder 匹配时 holder-scoped 兼容（明确记录：此阶段没有 fencing 保护）。
      const lb = await b.post('beat', { task_id: id, machine: 'worker-legacy', holder: 'legacy/1', minutes: 10, progress: 'legacy-ok' });
      assert.equal(lb.status, 200);
      assert.ok(String((await b.task(id)).progress || '').includes('legacy-ok'));
      // 旧协议带过期 epoch（例如 0）→ 强校验拒绝。
      const oldEpoch = await b.post('mark', { task_id: id, machine: 'worker-legacy', holder: 'legacy/1', status: 'done', note: 'epoch-zero', lease_epoch: 0 });
      assert.equal(oldEpoch.status, 409);
      assert.equal(errCode(oldEpoch), 'lease-epoch-stale');
      // 旧协议不带 epoch 但 holder 不对 → holder-scoped 拒绝。
      const wrongHolder = await b.post('mark', { task_id: id, machine: 'worker-legacy', holder: 'legacy/intruder', status: 'done', note: 'wrong-holder' });
      assert.equal(wrongHolder.status, 409);
      assert.notEqual((await b.task(id)).status, 'done');

      const att = await b.post('attach', { task_id: id, remote_id: 'remote-ut-legacy' });
      assert.equal(att.status, 200);
      assert.equal(att.data.fenced, true);
      const eNew = att.data.lease_epoch;
      assert.ok(eNew > eOld);
      const late = await b.post('mark', { task_id: id, machine: 'worker-legacy', holder: 'legacy/1', status: 'done', note: 'legacy-late' });
      assert.equal(late.status, 409);
      assert.equal(errCode(late), 'lease-epoch-required');
      const lateBeat = await b.post('beat', { task_id: id, machine: 'worker-legacy', holder: 'legacy/1', minutes: 10, progress: 'legacy-late-beat' });
      assert.equal(lateBeat.status, 409);
      assert.equal(errCode(lateBeat), 'lease-epoch-required');
      const t = await b.task(id);
      assert.equal(t.status, 'running');
      assert.ok(!String(t.note || '').includes('legacy-late'));
      assert.equal((await b.post('mark', { task_id: id, machine: 'worker-legacy', status: 'done', note: 'new-holder-done', lease_epoch: eNew, protocol: WORKER_PROTOCOL })).status, 200);

      // 严格模式：新增独立板实例，旧协议 claim 被 409 legacy-worker-disabled 拒绝且任务仍 queued。
      const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), `lease-strict-${kind}-`));
      const strict = kind === 'solo'
        ? makeBoard(kind, dir2, { soloOpts: { allowLegacyWorkers: false } })
        : makeBoard(kind, dir2, { envExtra: { GP_BOARD_ALLOW_LEGACY_WORKERS: '0' } });
      try {
        await strict.up();
        const sid = `ls-${rid()}`;
        await strict.post('create', createBody(sid, 'worker-new'));
        for (const payload of [
          { task_id: sid, machine: 'worker-new', holder: 'old/no-proto', minutes: 10 },
          { task_id: sid, machine: 'worker-new', holder: 'old/proto1', minutes: 10, protocol: 1 },
        ]) {
          const rej = await strict.post('claim', payload);
          assert.equal(rej.status, 409, JSON.stringify(rej.data));
          assert.equal(errCode(rej), 'legacy-worker-disabled');
        }
        assert.equal((await strict.task(sid)).status, 'queued');
        const ok = await strict.post('claim', { task_id: sid, machine: 'worker-new', holder: 'new/1', minutes: 10, protocol: WORKER_PROTOCOL });
        assert.equal(ok.status, 200, JSON.stringify(ok.data));
        assert.equal(ok.data.fenced, true);
        assert.ok(ok.data.lease_epoch >= 1);
      } finally {
        await strict.down();
        fs.rmSync(dir2, { recursive: true, force: true });
      }
    } finally {
      await b.down();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('LEASE-MIGRATE[' + kind + ']：旧状态缺 lease_epoch/lease_protocol 迁移不崩；过期旧 attempt 被新协议接管；旧/无 holder 延迟写不得覆盖新 attempt', { skip }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lease-d-${kind}-`));
    const b = makeBoard(kind, dir);
    try {
      await b.up();
      const id = `ld-${rid()}`;
      await b.post('create', createBody(id, 'worker-old'));
      const c0 = await b.post('claim', { task_id: id, machine: 'worker-old', holder: 'old/1', minutes: 10 });
      assert.equal(c0.status, 200);
      await b.down();
      // 模拟升级前的旧状态：没有 fencing 字段，且租约早已过期超过宽限期。
      mutateStateTask(b.stateFile, id, (t) => {
        const past = nowSec() - 200000;
        t.status = 'running';
        t.lease_until = past;
        t.claimed_at = past - 10;
        delete t.lease_epoch;
        delete t.lease_protocol;
      });
      await b.up();
      const before = await b.task(id);
      assert.ok(before && before.status === 'stale', `迁移后过期任务应为 stale，实际 ${JSON.stringify(before && before.status)}`);
      const nc = await b.post('claim', { task_id: id, machine: 'worker-new', holder: 'new/1', minutes: 10, protocol: WORKER_PROTOCOL });
      assert.equal(nc.status, 200, JSON.stringify(nc.data));
      const eNew = nc.data.lease_epoch;
      assert.ok(Number.isInteger(eNew) && eNew >= 1);
      assert.equal(nc.data.fenced, true);
      assert.equal(nc.data.holder, 'new/1');

      // 旧 attempt 跨机延迟写（机器名也旧）：fencing 校验优先 → 可诊断 stale，不落到泛化机器不匹配。
      const oldLate = await b.post('mark', { task_id: id, machine: 'worker-old', holder: 'old/1', status: 'done', note: 'old-cross-machine', lease_epoch: 0 });
      assert.equal(oldLate.status, 409);
      assert.equal(errCode(oldLate), 'lease-epoch-stale');
      // 无 holder 的过期回收路径（mark/release 不带 epoch 也不带身份）：fenced attempt 缺 epoch → 409 required。
      const reaperMark = await b.post('mark', { task_id: id, status: 'blocked', note: 'reaper-mark' });
      assert.equal(reaperMark.status, 409);
      assert.equal(errCode(reaperMark), 'lease-epoch-required');
      const reaperRelease = await b.post('release', { task_id: id, status: 'blocked', note: 'reaper-release' });
      assert.equal(reaperRelease.status, 409);
      assert.equal(errCode(reaperRelease), 'lease-epoch-required');
      const nowTask = await b.task(id);
      assert.ok(['claimed', 'running'].includes(nowTask.status));
      assert.equal(nowTask.holder, 'new/1');
      assert.ok(!String(nowTask.note || '').includes('reaper-mark') && !String(nowTask.note || '').includes('reaper-release'));

      const newDone = await b.post('mark', { task_id: id, machine: 'worker-new', holder: 'new/1', status: 'done', note: 'new-owner-done', lease_epoch: eNew, protocol: WORKER_PROTOCOL });
      assert.equal(newDone.status, 200);
      assert.equal((await b.task(id)).status, 'done');
    } finally {
      await b.down();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
