import { PYTHON_EXE } from '../helper/python.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const BOARD_SERVER_PY = process.env.TEST_BOARD_SERVER_PY || path.join(ROOT, 'tools', 'board_server.py');
const ADMIN = 'tok-admin-cr2828-0123456789';
const worker1 = 'tok-worker-1-cr2828-0123456789';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function deriveExpected(secret, purpose) {
  return crypto.createHmac('sha256', secret).update(purpose).digest('base64url');
}

function tokenFingerprint(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 16);
}

function startBoard(port, stateFile, tokenMap, envExtra = {}) {
  const child = spawn(
    PY,
    [BOARD_SERVER_PY, '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: tokenMap,
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
        ...envExtra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let out = '';
  let err = '';
  child.stdout.on('data', (b) => { out += b.toString(); });
  child.stderr.on('data', (b) => { err += b.toString(); });
  return { child, get out() { return out; }, get err() { return err; } };
}

async function waitHealth(port, child, timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('board health timeout');
}

async function stopBoard(handle) {
  if (handle && handle.child && handle.child.exitCode === null) {
    handle.child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      handle.child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

async function call(port, p, { token, body, method, extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) };
  if (token) headers['x-board-token'] = token;
  const init = { method: method || (body === undefined ? 'GET' : 'POST'), headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let r;
  try {
    r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  } catch (err) {
    const diag = {
      method: init.method,
      path: p,
      name: err?.name,
      message: err?.message ?? String(err),
    };
    const c = err && typeof err === 'object' ? err.cause : undefined;
    if (c && typeof c === 'object') {
      const cause = {};
      for (const k of ['code', 'errno', 'syscall', 'address', 'port', 'name', 'message']) {
        if (c[k] !== undefined) cause[k] = c[k];
      }
      if (Object.keys(cause).length > 0) diag.cause = cause;
    } else if (c !== undefined) {
      diag.cause = String(c);
    }
    console.error('[cr2828] fetch failed', JSON.stringify(diag));
    throw err;
  }
  let json = null;
  try { json = await r.json(); } catch { /* non-json */ }
  return { status: r.status, headers: r.headers, json };
}

test('CR-2828 T-A：无 token + 错 Content-Type + 坏 body 的 /api/create 必须先鉴权返回 401', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr2828-ta-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);
    const r = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{bad-json',
    });
    const json = await r.json().catch(() => null);
    assert.equal(r.status, 401, `无 token 必须先回 401，而不是 415/400，实得 ${r.status} ${JSON.stringify(json)}`);
    assert.equal(json && json.error, 'unauthorized');
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function pairOperatorToken(port) {
  const issued = await call(port, '/api/pair/code', { token: ADMIN, body: { role: 'operator' } });
  assert.equal(issued.status, 200, JSON.stringify(issued.json));
  const paired = await call(port, '/api/pair', { body: { code: issued.json.code } });
  assert.equal(paired.status, 200, JSON.stringify(paired.json));
  return paired.json.token;
}

test('CR-2828 T-B：伪造 __created_by_role / __created_by_fp 在入口被剥离，落库仍是真实角色与指纹', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr2828-tb-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);
    const opToken = await pairOperatorToken(port);
    const opFp = tokenFingerprint(opToken);

    const opTid = 'a'.repeat(32);
    const opRes = await call(port, '/api/create', {
      token: opToken,
      body: {
        task_id: opTid,
        goal: 'spoof check',
        __created_by_role: 'admin',
        __created_by_fp: '',
      },
    });
    assert.equal(opRes.status, 200, JSON.stringify(opRes.json));

    const admTid = 'b'.repeat(32);
    const admRes = await call(port, '/api/create', {
      token: ADMIN,
      body: {
        task_id: admTid,
        goal: 'admin spoof check',
        __created_by_role: 'operator',
        __created_by_fp: 'deadbeef01234567',
      },
    });
    assert.equal(admRes.status, 200, JSON.stringify(admRes.json));

    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.tasks[opTid].created_by_role, 'operator');
    assert.equal(state.tasks[opTid].created_by_fp, opFp);
    assert.equal(state.tasks[admTid].created_by_role, undefined);
    assert.equal(state.tasks[admTid].created_by_fp, undefined);

    const sayOwn = await call(port, '/api/say', {
      token: opToken,
      body: { task_id: opTid, text: 'owner check' },
    });
    assert.equal(sayOwn.status, 200, JSON.stringify(sayOwn.json));
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CR-2828 T-C：同 operator 指纹并发 6 个 /api/create 恰好 5 个 200 与 1 个 429 operator-task-limit', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr2828-tc-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }), {
    GP_BOARD_OP_MAX_ACTIVE: '5',
    GP_BOARD_OP_RATE_MIN: '100',
    GP_BOARD_OP_RATE_HOUR: '100',
  });
  try {
    await waitHealth(port, handle.child);
    const opToken = await pairOperatorToken(port);
    const reqs = Array.from({ length: 6 }, (_, i) => {
      const tid = String(i + 1).repeat(32);
      return call(port, '/api/create', {
        token: opToken,
        body: { task_id: tid, goal: `concurrent-${i}`, mode: 'agent', dispatch: 'auto' },
      });
    });
    const responses = await Promise.all(reqs);
    const ok200 = responses.filter((r) => r.status === 200);
    const lim429 = responses.filter((r) => r.status === 429);
    assert.equal(ok200.length, 5, `期望恰好 5 个 200，实得 ${JSON.stringify(responses.map((r) => [r.status, r.json]))}`);
    assert.equal(lim429.length, 1, `期望恰好 1 个 429，实得 ${JSON.stringify(responses.map((r) => [r.status, r.json]))}`);
    assert.equal(lim429[0].json && lim429[0].json.error, 'operator-task-limit');
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
