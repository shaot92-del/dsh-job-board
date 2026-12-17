import { PYTHON_EXE } from '../helper/python.mjs';
// R-02 / FIX-08（2.8.24，P2）：reconcile 索引按 (machine, remote_id)，两台机同名 remote_id 不串台。
// 真起 Python 板（127.0.0.1 + 隔离 state + GP_RECONCILE_SEC=1 + GP_REMOTE_LOGS 临时目录）。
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
const ADMIN = 'tok-admin-reconcile-0001';

async function call(port, p, body) {
  const headers = { 'x-board-token': ADMIN };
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

test('R-02：两台机同名 remote_id 的结果各自归位，不串台', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-x-'));
  const stateFile = path.join(dir, 'state.json');
  const logsRoot = path.join(dir, 'remote-logs');
  const port = await freeSafePort();
  const child = spawn(PY, ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile], {
    cwd: ROOT,
    env: { ...process.env, GP_BOARD_TOKEN: ADMIN, GP_BOARD_TOKEN_MAP: '', GP_BOARD_TOKENS: '', GP_REMOTE_LOGS: logsRoot, GP_RECONCILE_SEC: '1' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  try {
    await waitHealth(port, child);
    // 两台机各一条 running 任务，remote_id 都是 dup-1
    for (const [tid, m] of [['ta', 'M1'], ['tb', 'M2']]) {
      await call(port, '/api/create', { task_id: tid, goal: 'g', machine: m, dispatch: 'auto' });
      const at = await call(port, '/api/attach', { task_id: tid, remote_id: 'dup-1', machine: m });
      assert.equal(at.status, 200, `attach ${tid} 应 200，实得 ${at.status}`);
    }
    // 两台机目录下放同名结果文件，内容各不同
    for (const [m, line] of [['M1', 'RESULT_M1'], ['M2', 'RESULT_M2']]) {
      const tdir = path.join(logsRoot, m, 'tasks');
      fs.mkdirSync(tdir, { recursive: true });
      fs.writeFileSync(path.join(tdir, 'dup-1.json'), JSON.stringify({ status: 'completed', logs: [{ line }] }), 'utf8');
    }
    // 轮询到两条都 done
    const t0 = Date.now();
    while (Date.now() - t0 < 10000) {
      const b = await call(port, '/api/board');
      if (b.json.tasks.ta.status === 'done' && b.json.tasks.tb.status === 'done') break;
      await new Promise((r) => setTimeout(r, 300));
    }
    const b = await call(port, '/api/board');
    const ta = b.json.tasks.ta;
    const tb = b.json.tasks.tb;
    assert.equal(ta.status, 'done', 'ta 应 done');
    assert.equal(tb.status, 'done', 'tb 应 done');
    assert.match(String(ta.note || ''), /RESULT_M1/, `ta 应拿到 M1 结果，实得 ${ta.note}`);
    assert.doesNotMatch(String(ta.note || ''), /RESULT_M2/, 'ta 不应串到 M2');
    assert.match(String(tb.note || ''), /RESULT_M2/, `tb 应拿到 M2 结果，实得 ${tb.note}`);
    assert.doesNotMatch(String(tb.note || ''), /RESULT_M1/, 'tb 不应串到 M1');
  } finally {
    if (child.exitCode === null) { child.kill(); await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); }); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
