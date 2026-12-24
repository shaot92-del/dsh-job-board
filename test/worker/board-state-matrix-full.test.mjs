import { PYTHON_EXE } from '../helper/python.mjs';
// R-03 / FIX-12（2.8.24，P2）：状态机 × 动作 × 主体矩阵（真起 Python 板，走 HTTP）。
// 断言只写「允许/拒绝 + 错误码 + 状态是否变化」，不重复实现细节；能抓出 3 个已知旧洞：
//   untake 终态、release 缺省、beat queued。stale 接管由 board-state-matrix.test.mjs 覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const ADMIN = 'tok-admin-matrixfull-0001';
const GT = 'tok-worker-1-matrixfull-0001';
const MB = 'tok-worker-2-matrixfull-0001';

async function call(port, p, token, body) {
  const headers = { 'x-board-token': token };
  const init = { method: body === undefined ? 'GET' : 'POST', headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null; try { json = await r.json(); } catch { /* ignore */ }
  return { status: r.status, json };
}
async function waitHealth(port, child, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (child.exitCode !== null) throw new Error('board exited ' + child.exitCode);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('health timeout');
}

test('R-03：状态机×动作×主体矩阵', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-full-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const child = spawn(PY, ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile], {
    cwd: ROOT,
    env: { ...process.env, GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT, 'worker-2': MB }), GP_BOARD_TOKEN: '', GP_BOARD_TOKENS: '' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const c = (p, t, b) => call(port, p, t, b);
  const mk = async (id, { machine = 'worker-1', dispatch = 'auto' } = {}) =>
    c('/api/create', ADMIN, { task_id: id, goal: 'g', machine, dispatch });
  const st = async (id) => (await c('/api/board', ADMIN)).json.tasks[id];
  try {
    await waitHealth(port, child);

    // ---- claim ----
    await mk('q1');
    let r = await c('/api/claim', GT, { task_id: 'q1', machine: 'worker-1', holder: 'w1' });
    assert.equal(r.status, 200, 'claim queued 应 200');
    assert.equal((await st('q1')).status, 'claimed');

    await mk('d1'); await c('/api/release', ADMIN, { task_id: 'd1', machine: 'worker-1', status: 'done' });
    r = await c('/api/claim', GT, { task_id: 'd1', machine: 'worker-1', holder: 'w1' });
    assert.equal(r.status, 409, 'claim done 应 409'); assert.equal(r.json.error, '已完成');

    await mk('f1'); await c('/api/release', ADMIN, { task_id: 'f1', machine: 'worker-1', status: 'failed' });
    r = await c('/api/claim', GT, { task_id: 'f1', machine: 'worker-1', holder: 'w1' });
    assert.equal(r.status, 409, 'claim failed 应 409'); assert.equal(r.json.error, 'task-terminal');

    await mk('b1'); await c('/api/release', ADMIN, { task_id: 'b1', machine: 'worker-1', status: 'blocked' });
    r = await c('/api/claim', GT, { task_id: 'b1', machine: 'worker-1', holder: 'w1' });
    assert.equal(r.status, 409, 'claim blocked 应 409'); assert.equal(r.json.error, 'task-terminal');

    await mk('s1'); await c('/api/release', ADMIN, { task_id: 's1', machine: 'worker-1', status: 'superseded', note: '归档' });
    r = await c('/api/claim', GT, { task_id: 's1', machine: 'worker-1', holder: 'w1' });
    assert.equal(r.status, 409, 'claim superseded 应 409'); assert.equal(r.json.error, '已作废');

    // 主体：别机 token 认领本机任务 → 403 machine-forbidden
    await mk('x1', { machine: 'worker-2' });
    r = await c('/api/claim', GT, { task_id: 'x1', machine: 'worker-2', holder: 'w1' });
    assert.equal(r.status, 403, '别机 token 认领应 403'); assert.equal(r.json.error, 'machine-forbidden');

    // ---- beat ----
    await mk('bq'); // queued
    r = await c('/api/beat', GT, { task_id: 'bq', machine: 'worker-1' });
    assert.equal(r.status, 409, 'beat queued 应 409'); assert.equal(r.json.error, 'not-claimed');

    await mk('bc'); await c('/api/claim', GT, { task_id: 'bc', machine: 'worker-1', holder: 'w1' });
    r = await c('/api/beat', GT, { task_id: 'bc', machine: 'worker-1', holder: 'w1' });
    assert.equal(r.status, 200, 'beat claimed 应 200');

    await mk('bd'); await c('/api/release', ADMIN, { task_id: 'bd', machine: 'worker-1', holder: 'w1', status: 'done' });
    r = await c('/api/beat', GT, { task_id: 'bd', machine: 'worker-1' });
    assert.equal(r.status, 409, 'beat done 应 409'); assert.equal(r.json.error, 'task-terminal');

    // ---- release ----
    await mk('rq'); await c('/api/take', ADMIN, { task_id: 'rq', machine: 'worker-1' });
    r = await c('/api/release', ADMIN, { task_id: 'rq', machine: 'worker-1' }); // 缺省
    assert.equal(r.status, 200, 'release 缺省应 200'); assert.equal(r.json.status, 'queued');
    assert.equal((await st('rq')).status, 'queued');

    await mk('rd'); await c('/api/take', ADMIN, { task_id: 'rd', machine: 'worker-1' });
    r = await c('/api/release', ADMIN, { task_id: 'rd', machine: 'worker-1', status: 'done' });
    assert.equal(r.status, 200); assert.equal((await st('rd')).status, 'done');

    await mk('rs');
    r = await c('/api/release', ADMIN, { task_id: 'rs', status: 'superseded' });
    assert.equal(r.status, 400, 'superseded 缺 note 应 400');

    // ---- take ----
    await mk('tn', { dispatch: '' }); // 非 auto
    r = await c('/api/take', ADMIN, { task_id: 'tn', machine: 'worker-1' });
    assert.equal(r.status, 409, 'take 非 auto 应 409');
    await mk('ta'); // auto
    r = await c('/api/take', ADMIN, { task_id: 'ta', machine: 'worker-1' });
    assert.equal(r.status, 200, 'take auto queued 应 200'); assert.equal((await st('ta')).status, 'claimed');
    await mk('td'); await c('/api/release', ADMIN, { task_id: 'td', machine: 'worker-1', status: 'done' });
    r = await c('/api/take', ADMIN, { task_id: 'td', machine: 'worker-1' });
    assert.equal(r.status, 409, 'take done 应 409');

    // ---- untake ----
    await mk('ud'); await c('/api/take', ADMIN, { task_id: 'ud', machine: 'worker-1' }); await c('/api/release', ADMIN, { task_id: 'ud', machine: 'worker-1', status: 'done' });
    r = await c('/api/untake', ADMIN, { task_id: 'ud', machine: 'worker-1' });
    assert.equal(r.status, 409, 'untake done 应 409'); assert.equal(r.json.error, 'task-terminal');
    await mk('uf'); await c('/api/take', ADMIN, { task_id: 'uf', machine: 'worker-1' }); await c('/api/release', ADMIN, { task_id: 'uf', machine: 'worker-1', status: 'failed' });
    r = await c('/api/untake', ADMIN, { task_id: 'uf', machine: 'worker-1' });
    assert.equal(r.status, 400, 'untake failed 缺 note 应 400'); assert.equal(r.json.error, 'note-required');
    r = await c('/api/untake', ADMIN, { task_id: 'uf', machine: 'worker-1', note: '退回' });
    assert.equal(r.status, 200); assert.equal((await st('uf')).status, 'queued');

    // ---- mark（queued 复位清 taker/holder/remote）----
    await mk('mq'); await c('/api/take', ADMIN, { task_id: 'mq', machine: 'worker-1' }); await c('/api/attach', ADMIN, { task_id: 'mq', remote_id: 'rid-mq', machine: 'worker-1' });
    // Issue #10-1 契约变更（v2.10.4，显式记录）：attach 轮换 epoch 并进入强 fencing；
    // 旧断言曾期待无 epoch 的 mark queued 返回 200 —— 现在这种延迟/旧协议写入必须 409 lease-epoch-required 且不改状态。
    r = await c('/api/mark', ADMIN, { task_id: 'mq', status: 'queued', machine: 'worker-1' });
    assert.equal(r.status, 409, 'attach 后无 epoch 的 mark 应 409');
    assert.equal(r.json.code, 'lease-epoch-required');
    assert.equal((await st('mq')).status, 'running', '被拒写入不得改变状态');
    // 带当前 epoch 的控制面复位仍可用
    const mqEpoch = (await st('mq')).lease_epoch;
    assert.ok(Number.isInteger(mqEpoch) && mqEpoch >= 2, 'attach 必须轮换递增 lease_epoch：' + mqEpoch);
    r = await c('/api/mark', ADMIN, { task_id: 'mq', status: 'queued', machine: 'worker-1', lease_epoch: mqEpoch });
    assert.equal(r.status, 200, '带当前 epoch 的 mark queued 应 200');
    const mqs = await st('mq');
    assert.ok(!mqs.taker && !mqs.holder && !mqs.remote_id, `queued 复位应清 taker/holder/remote：${JSON.stringify(mqs)}`);

    // ---- attach ----
    await mk('at1');
    r = await c('/api/attach', ADMIN, { task_id: 'at1', remote_id: 'r1', machine: 'worker-1' });
    assert.equal(r.status, 200, 'attach running 应 200'); assert.equal((await st('at1')).status, 'running');
    await mk('at2'); await c('/api/release', ADMIN, { task_id: 'at2', machine: 'worker-1', status: 'done' });
    r = await c('/api/attach', ADMIN, { task_id: 'at2', remote_id: 'r2', machine: 'worker-1' });
    assert.equal(r.status, 409, 'attach 终态应 409');
  } finally {
    if (child.exitCode === null) { child.kill(); await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); }); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
