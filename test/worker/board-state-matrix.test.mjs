import { PYTHON_EXE } from '../helper/python.mjs';
// FIX-12（2.8.24，P2）：状态机 × 动作矩阵（起真实 Python 板子，走完整 HTTP 链路）。
// 本文件锁定：FIX-02（untake 终态门 / failed-blocked 需 note）、FIX-03（release 缺省 queued）、
// FIX-10（beat 对 queued 拒绝）、FIX-07（claim 接管 stale 时清旧 remote_id/result/reason）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const ADMIN = 'tok-admin-matrix-00000001';
const GT = 'tok-worker-1-matrix-00000001';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function startBoard(port, stateFile) {
  return spawn(PY, ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile], {
    cwd: ROOT,
    env: { ...process.env, GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT }), GP_BOARD_TOKEN: '', GP_BOARD_TOKENS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
}
async function waitHealth(port, child, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('board health timeout');
}
async function startHealthyBoard(stateFile, attempts = 2) {
  let lastErr = null;
  for (let i = 0; i < attempts; i += 1) {
    const port = await freeSafePort();
    const child = startBoard(port, stateFile);
    try {
      await waitHealth(port, child, 20000);
      return { port, child };
    } catch (e) {
      lastErr = e;
      await stopBoard(child);
    }
  }
  throw lastErr || new Error('board start failed');
}
async function call(port, p, { token, body } = {}) {
  const headers = { 'x-board-token': token };
  const init = { method: body === undefined ? 'GET' : 'POST', headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null; try { json = await r.json(); } catch { /* ignore */ }
  return { status: r.status, json };
}
async function stopBoard(child) {
  if (child.exitCode === null) {
    child.kill();
    await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); });
  }
}

test('FIX-02/03/10：untake 终态门 / failed 需 note / release 缺省 queued / beat 拒 queued', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-matrix-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  let child = startBoard(port, stateFile);
  try {
    await waitHealth(port, child);

    // FIX-02：done 任务不能被 untake 翻回
    await call(port, '/api/create', { token: ADMIN, body: { task_id: 't-done', goal: 'g', machine: 'worker-1', dispatch: 'auto' } });
    await call(port, '/api/take', { token: ADMIN, body: { task_id: 't-done', machine: 'worker-1' } });
    await call(port, '/api/release', { token: ADMIN, body: { task_id: 't-done', machine: 'worker-1', status: 'done' } });
    let r = await call(port, '/api/untake', { token: ADMIN, body: { task_id: 't-done', machine: 'worker-1' } });
    assert.equal(r.status, 409, 'untake done 应 409');
    assert.equal(r.json.error, 'task-terminal');

    // FIX-02：failed 无 note → 400 note-required；有 note → 200 queued
    await call(port, '/api/create', { token: ADMIN, body: { task_id: 't-fail', goal: 'g', machine: 'worker-1', dispatch: 'auto' } });
    await call(port, '/api/take', { token: ADMIN, body: { task_id: 't-fail', machine: 'worker-1' } });
    await call(port, '/api/release', { token: ADMIN, body: { task_id: 't-fail', machine: 'worker-1', status: 'failed' } });
    r = await call(port, '/api/untake', { token: ADMIN, body: { task_id: 't-fail', machine: 'worker-1' } });
    assert.equal(r.status, 400, 'failed 无 note 应 400');
    assert.equal(r.json.error, 'note-required');
    r = await call(port, '/api/untake', { token: ADMIN, body: { task_id: 't-fail', machine: 'worker-1', note: '人工退回' } });
    assert.equal(r.status, 200, 'failed 带 note 应 200');
    assert.equal(r.json.status, 'queued');

    // FIX-03：release 不带 status → 默认 queued
    await call(port, '/api/create', { token: ADMIN, body: { task_id: 't-rel', goal: 'g', machine: 'worker-1', dispatch: 'auto' } });
    await call(port, '/api/take', { token: ADMIN, body: { task_id: 't-rel', machine: 'worker-1' } });
    r = await call(port, '/api/release', { token: ADMIN, body: { task_id: 't-rel', machine: 'worker-1' } });
    assert.equal(r.status, 200, 'release 无 status 应 200');
    assert.equal(r.json.status, 'queued', `release 缺省应为 queued，实得 ${r.json.status}`);
    const board = await call(port, '/api/board', { token: ADMIN });
    assert.equal(board.json.tasks['t-rel'].status, 'queued', '板上应为 queued');

    // FIX-10：beat 对 queued → 409 not-claimed；认领后可续租
    await call(port, '/api/create', { token: ADMIN, body: { task_id: 't-beat', goal: 'g', machine: 'worker-1' } });
    r = await call(port, '/api/beat', { token: GT, body: { task_id: 't-beat', machine: 'worker-1' } });
    assert.equal(r.status, 409, 'beat queued 应 409');
    assert.equal(r.json.error, 'not-claimed');
    const cl = await call(port, '/api/claim', { token: GT, body: { task_id: 't-beat', machine: 'worker-1', holder: 'w1' } });
    assert.equal(cl.status, 200, 'claim 应 200');
    r = await call(port, '/api/beat', { token: GT, body: { task_id: 't-beat', machine: 'worker-1', holder: 'w1' } });
    assert.equal(r.status, 200, 'claim 后 beat 应 200');
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FIX-07：claim 接管 stale 任务时清掉旧 remote_id/result/reason', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-matrix-stale-'));
  const stateFile = path.join(dir, 'state.json');
  let { port, child } = await startHealthyBoard(stateFile);
  try {
    await call(port, '/api/create', { token: ADMIN, body: { task_id: 't-stale', goal: 'g', machine: 'worker-1', dispatch: 'auto' } });
    await call(port, '/api/take', { token: ADMIN, body: { task_id: 't-stale', machine: 'worker-1', minutes: 1 } });
    await stopBoard(child);

    // 直接改盘制造「租约过期 + 旧结果残留」的 stale 现场
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const t = st.tasks['t-stale'];
    t.status = 'claimed';
    t.lease_until = 1; // 远在过去，+STALE_GRACE 后必判 stale
    t.remote_id = 'old-rid';
    t.result = { ok: true, expected: 1, actual: 1 };
    t.reason = 'old-reason';
    fs.writeFileSync(stateFile, JSON.stringify(st, null, 1), 'utf8');

    const again = await startHealthyBoard(stateFile);
    port = again.port; child = again.child;
    const r = await call(port, '/api/claim', { token: GT, body: { task_id: 't-stale', machine: 'worker-1', holder: 'w1' } });
    assert.equal(r.status, 200, `stale 接管应成功，实得 ${r.status} ${JSON.stringify(r.json)}`);

    const board = await call(port, '/api/board', { token: ADMIN });
    const after = board.json.tasks['t-stale'];
    assert.equal(after.status, 'claimed');
    assert.ok(!('remote_id' in after) || after.remote_id === '', `接管后不应保留旧 remote_id：${JSON.stringify(after.remote_id)}`);
    assert.ok(!('result' in after) || after.result == null, `接管后不应保留旧 result：${JSON.stringify(after.result)}`);
    assert.ok(!('reason' in after) || after.reason === '', `接管后不应保留旧 reason：${JSON.stringify(after.reason)}`);
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
