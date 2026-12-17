import { PYTHON_EXE } from '../helper/python.mjs';
// R-06 / FIX-09（2.8.24，P2）：save_state 写盘失败 → 内存回滚 + 客户端 500 state-write-failed。
// 两阶段：先在正常板上建单落盘；再带 GP_BOARD_TEST_SAVE_FAIL=1 重启，对已存在任务做
// claim/mark/release，断言均 500 且任务状态未被改动（内存已回滚）。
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
const ADMIN = 'tok-admin-statewrite-001';

function startBoard(port, stateFile, extraEnv = {}) {
  const child = spawn(PY, ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile], {
    cwd: ROOT,
    env: { ...process.env, GP_BOARD_TOKEN: ADMIN, GP_BOARD_TOKEN_MAP: '', GP_BOARD_TOKENS: '', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let stderr = '';
  child.stdout?.resume();
  child.stderr?.on('data', (buf) => {
    stderr = (stderr + buf.toString('utf8')).slice(-4000);
  });
  child._getStderrTail = () => stderr.trim().slice(-800);
  return child;
}
async function waitHealth(port, child, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (child.exitCode !== null) {
      const tail = child._getStderrTail?.() || '';
      throw new Error(`board exited ${child.exitCode}${tail ? `: ${tail}` : ''}`);
    }
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  const tail = child._getStderrTail?.() || '';
  throw new Error(`health timeout${tail ? `: ${tail}` : ''}`);
}
async function call(port, p, body) {
  const headers = { 'x-board-token': ADMIN };
  const init = { method: body === undefined ? 'GET' : 'POST', headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null; try { json = await r.json(); } catch { /* ignore */ }
  return { status: r.status, json };
}
async function stop(child) {
  if (child.exitCode === null) { child.kill(); await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); }); }
}

test('R-06：save_state 失败 → claim/mark/release 均 500 state-write-failed 且任务未变', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-write-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  let child = startBoard(port, stateFile);
  try {
    await waitHealth(port, child);
    const c = await call(port, '/api/create', { task_id: 'tw', goal: 'g', machine: 'worker-1' });
    assert.equal(c.status, 200, 'phase1 建单应 200');
    await stop(child);

    // Phase 2 改用新端口，避免 Windows allow_reuse_address=False + keep-alive 回收竞态（WinError 10048）
    const port2 = await freeSafePort();
    child = startBoard(port2, stateFile, { GP_BOARD_TEST_SAVE_FAIL: '1' });
    await waitHealth(port2, child);

    let r = await call(port2, '/api/claim', { task_id: 'tw', machine: 'worker-1', holder: 'w1' });
    assert.equal(r.status, 500, 'claim 写盘失败应 500');
    assert.equal(r.json.error, 'state-write-failed');

    r = await call(port2, '/api/mark', { task_id: 'tw', status: 'done', machine: 'worker-1' });
    assert.equal(r.status, 500, 'mark 写盘失败应 500');
    assert.equal(r.json.error, 'state-write-failed');

    r = await call(port2, '/api/release', { task_id: 'tw', status: 'done', machine: 'worker-1' });
    assert.equal(r.status, 500, 'release 写盘失败应 500');
    assert.equal(r.json.error, 'state-write-failed');

    // 内存已回滚：任务仍是 queued、无 holder/终态
    const b = await call(port2, '/api/board');
    const t = b.json.tasks.tw;
    assert.equal(t.status, 'queued', `失败后状态应保持 queued，实得 ${t.status}`);
    assert.ok(!t.holder, 'holder 应被回滚清空');
  } finally {
    await stop(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
