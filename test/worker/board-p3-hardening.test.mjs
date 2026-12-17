import { PYTHON_EXE } from '../helper/python.mjs';
// R-07（FIX-13）health 分级 + R-10（FIX-16）超大 body 413。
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
const ADMIN = 'tok-admin-p3-000000001';
const GT = 'tok-worker-1-p3-000000001';

async function waitHealth(port, child, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (child.exitCode !== null) throw new Error('board exited ' + child.exitCode);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('health timeout');
}

test('R-07/R-10：health 分级 + 超大 body 413', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-hard-'));
  const port = await freeSafePort();
  const child = spawn(PY, ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', path.join(dir, 'state.json')], {
    cwd: ROOT,
    env: { ...process.env, GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT }), GP_BOARD_TOKEN: '', GP_BOARD_TOKENS: '' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  try {
    await waitHealth(port, child);

    const adminH = await (await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { 'x-board-token': ADMIN } })).json();
    assert.ok('authTokens' in adminH, 'admin health 应含 authTokens');

    const gtH = await (await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { 'x-board-token': GT } })).json();
    assert.equal('authTokens' in gtH, false, '绑定 token health 不应泄露 authTokens');
    assert.ok('machine' in gtH, '绑定 token health 应含 machine');
    assert.ok('tasks' in gtH, '绑定 token health 应含本机 tasks');

    // 超大 body（>1MiB）→ 413；服务端在边界外可能直接 RST（同样代表拒绝），两者都算通过。
    const big = 'x'.repeat(1024 * 1024 + 2048);
    let status = 0;
    let reset = false;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/create`, {
        method: 'POST', headers: { 'x-board-token': ADMIN, 'content-type': 'application/json' }, body: big,
      });
      status = r.status;
    } catch (e) {
      reset = /ECONNRESET|fetch failed/i.test(String(e && e.message));
    }
    assert.ok(status === 413 || reset, `超大 body 应 413 或因超限被拒(RST)，实得 status=${status} reset=${reset}`);
  } finally {
    if (child.exitCode === null) { child.kill(); await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); }); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
