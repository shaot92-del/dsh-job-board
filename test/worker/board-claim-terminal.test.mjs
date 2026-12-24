import { PYTHON_EXE } from '../helper/python.mjs';
// v2.8.23（全量审查 SEC-2822-01）：终态任务不能被 claim 翻回 claimed。
// worker 自己的 isClaimable 只认 queued，但直接打 HTTP API 的客户端（脚本/旧版本）
// 以前可以对 failed/blocked 的排队任务再 claim，破坏调度器状态机。
// 这里起真实 Python 板子，用机器 token 走完整链路。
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
const ADMIN = 'tok-admin-claim-terminal-01';
const GT = 'tok-worker-1-claim-terminal-01';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function startBoard(port, stateFile) {
  return spawn(
    PY,
    ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
}

async function waitHealth(port, child, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('board health timeout');
}

async function call(port, p, { token, body, method } = {}) {
  const headers = { 'x-board-token': token, Authorization: `Bearer ${token}` };
  const init = { method: method || (body === undefined ? 'GET' : 'POST'), headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null;
  try { json = await r.json(); } catch { /* 非 JSON 响应 */ }
  return { status: r.status, json };
}

async function stopBoard(child) {
  if (child.exitCode === null) {
    child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

test('SEC-2822-01：blocked / failed 任务不能被 claim 翻回 claimed', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-terminal-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const child = startBoard(port, stateFile);
  try {
    await waitHealth(port, child);

    for (const st of ['blocked', 'failed']) {
      const id = `t-${st}`;
      const c = await call(port, '/api/create', { token: ADMIN, body: { task_id: id, goal: 'g', machine: 'worker-1' } });
      assert.equal(c.status, 200, `create ${id}`);
      const rel = await call(port, '/api/release', { token: ADMIN, body: { task_id: id, machine: 'worker-1', status: st } });
      assert.equal(rel.status, 200, `release ${id} -> ${st}`);

      const r = await call(port, '/api/claim', { token: GT, body: { task_id: id, machine: 'worker-1', holder: 'w1' } });
      assert.equal(r.status, 409, `${st} 任务不应可认领`);
      assert.equal(r.json.error, 'task-terminal', `${st} 错误码`);
      assert.match(String(r.json.hint || ''), st === 'blocked' ? /阻塞/ : /失败/, `${st} hint`);

      // 状态没被翻转
      const board = await call(port, '/api/board', { token: ADMIN });
      assert.equal(board.json.tasks[id].status, st, `${st} 状态保持`);
    }
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-2822-01：queued 仍可认领，done 仍按旧文案拒绝', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-terminal-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const child = startBoard(port, stateFile);
  try {
    await waitHealth(port, child);

    await call(port, '/api/create', { token: ADMIN, body: { task_id: 't-q', goal: 'g', machine: 'worker-1' } });
    const ok = await call(port, '/api/claim', { token: GT, body: { task_id: 't-q', machine: 'worker-1', holder: 'w1' } });
    assert.equal(ok.status, 200, 'queued 应可认领');
    assert.equal(ok.json.ok, true);

    await call(port, '/api/release', { token: ADMIN, body: { task_id: 't-q', machine: 'worker-1', holder: 'w1', status: 'done' } });
    const done = await call(port, '/api/claim', { token: GT, body: { task_id: 't-q', machine: 'worker-1', holder: 'w1' } });
    assert.equal(done.status, 409, 'done 不应可认领');
    assert.equal(done.json.error, '已完成', 'done 沿用旧文案，避免面板/脚本匹配失效');
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
