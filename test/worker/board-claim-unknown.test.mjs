import { PYTHON_EXE } from '../helper/python.mjs';
// R-12（P3）：claim 未知 task_id 返回 404，不自动建幽灵任务。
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
const ADMIN = 'tok-admin-claim-unknown-01';
const GT = 'tok-worker-1-claim-unknown-01';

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

async function call(port, p, { token = ADMIN, body } = {}) {
  const headers = { 'x-board-token': token };
  const init = { method: body === undefined ? 'GET' : 'POST', headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null;
  try { json = await r.json(); } catch { /* ignore */ }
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

test('R-12：claim 未知 task_id 返回 404 task-not-found 且 tasks 数不变', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-unknown-'));
  const port = await freeSafePort();
  const child = startBoard(port, path.join(dir, 'state.json'));
  try {
    await waitHealth(port, child);
    const before = await call(port, '/api/board');
    const beforeCount = Object.keys(before.json?.tasks || {}).length;

    const r = await call(port, '/api/claim', {
      token: ADMIN,
      body: { task_id: 'ghost-999', machine: 'worker-1', holder: 'w1' },
    });
    assert.equal(r.status, 404, `未知 task_id 应返回 404，实际 ${r.status} ${JSON.stringify(r.json)}`);
    assert.equal(r.json?.error, 'task-not-found');
    assert.equal(r.json?.task_id, 'ghost-999');

    const after = await call(port, '/api/board');
    const afterCount = Object.keys(after.json?.tasks || {}).length;
    assert.equal(afterCount, beforeCount, 'claim 未知任务不得写入 STATE');
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R-12：已知 queued 任务仍可正常 claim（200 回归）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-known-'));
  const port = await freeSafePort();
  const child = startBoard(port, path.join(dir, 'state.json'));
  try {
    await waitHealth(port, child);
    const created = await call(port, '/api/create', {
      token: ADMIN,
      body: { task_id: 'known-1', goal: 'echo ok', machine: 'worker-1' },
    });
    assert.equal(created.status, 200);

    const claimed = await call(port, '/api/claim', {
      token: GT,
      body: { task_id: 'known-1', machine: 'worker-1', holder: 'w1' },
    });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.json?.ok, true);
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
