import { PYTHON_EXE } from '../helper/python.mjs';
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
const BOARD_SERVER_PY = path.join(ROOT, 'tools', 'board_server.py');
const ADMIN = 'tok-admin-log03-0123456789';
const WORKER3_TOK = 'tok-worker-3-log03-0123456789';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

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

async function hardKillBoard(handle) {
  if (!handle || !handle.child || handle.child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/PID', String(handle.child.pid)], { windowsHide: true });
  } else {
    handle.child.kill('SIGKILL');
  }
  await new Promise((r) => {
    const t = setTimeout(r, 3000);
    handle.child.once('exit', () => { clearTimeout(t); r(); });
  });
}

async function call(port, p, { token, body } = {}) {
  const headers = {};
  if (token) headers['x-board-token'] = token;
  const init = { method: body === undefined ? 'GET' : 'POST', headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  const json = await r.json().catch(() => null);
  return { status: r.status, json };
}

test('LOG-03：running→running 心跳推进租约超过阈值后即时落盘，强杀重启不倒退', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log03-beat-kill-'));
  const stateFile = path.join(dir, 'state.json');
  const tokenMap = JSON.stringify({ admin: ADMIN, 'worker-3': WORKER3_TOK });
  const port1 = await freeSafePort();
  let handle = startBoard(port1, stateFile, tokenMap);
  try {
    await waitHealth(port1, handle.child);
    const tid = 'b1'.repeat(16);
    assert.equal((await call(port1, '/api/create', {
      token: ADMIN,
      body: { task_id: tid, machine: 'worker-3', mode: 'agent', goal: 'beat durability' },
    })).status, 200);
    assert.equal((await call(port1, '/api/claim', {
      token: WORKER3_TOK,
      body: { task_id: tid, machine: 'worker-3', holder: 'worker-3/1-aa', minutes: 5 },
    })).status, 200);

    // 第一次心跳：claimed -> running（minutes=5）
    const b1 = await call(port1, '/api/beat', {
      token: WORKER3_TOK,
      body: { task_id: tid, machine: 'worker-3', holder: 'worker-3/1-aa', minutes: 5, progress: 'step 1' },
    });
    assert.equal(b1.status, 200);

    // 第二次心跳：running -> running，且租约推进 420s (> 5s 阈值)
    const b2 = await call(port1, '/api/beat', {
      token: WORKER3_TOK,
      body: { task_id: tid, machine: 'worker-3', holder: 'worker-3/1-aa', minutes: 12, progress: 'step 2' },
    });
    assert.equal(b2.status, 200);
    const lease2 = Number(b2.json.lease_until);
    assert.ok(lease2 > Number(b1.json.lease_until) + 300);

    // 强杀板子进程（不触发 finally flush），清理残留锁文件后重启
    await hardKillBoard(handle);
    handle = null;
    try { fs.unlinkSync(`${stateFile}.lock`); } catch { /* ignore */ }

    const port2 = await freeSafePort();
    handle = startBoard(port2, stateFile, tokenMap);
    await waitHealth(port2, handle.child);
    const snap = await call(port2, '/api/board', { token: ADMIN });
    assert.equal(snap.status, 200);
    const recoveredLease = Number(snap.json.tasks[tid].lease_until);
    assert.ok(
      recoveredLease >= lease2 - 5,
      `强杀重启后 lease_until 倒退超过阈值：expected>=${lease2 - 5}, got=${recoveredLease}`,
    );
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LOG-03：load_state 恢复时用 updated_at + 保守余量兜底 lease_until，防误判 stale', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log03-floor-'));
  const stateFile = path.join(dir, 'state.json');
  const nowSec = Math.floor(Date.now() / 1000);
  // 模拟：板子刚处理过心跳（updated_at=nowSec），但持久化里 lease_until 落盘滞后/临近到期
  fs.writeFileSync(stateFile, JSON.stringify({
    updated: nowSec,
    machines: {},
    events: [],
    tasks: {
      't-floor': {
        status: 'running',
        machine: 'worker-3',
        owner: 'worker-3',
        mode: 'agent',
        dispatch: 'auto',
        goal: 'floor check',
        holder: 'worker-3/1-aa',
        claimed_at: nowSec - 600,
        lease_until: nowSec - 150,
        updated_at: nowSec,
      },
    },
  }), 'utf8');

  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-3': WORKER3_TOK }));
  try {
    await waitHealth(port, handle.child);
    const snap = await call(port, '/api/board', { token: ADMIN });
    assert.equal(snap.status, 200);
    const rec = snap.json.tasks['t-floor'];
    assert.ok(rec.lease_until >= nowSec + 30, `恢复兜底后 lease_until 应 >= now+30，实得 ${rec.lease_until} vs now=${nowSec}`);
    assert.equal(rec.status, 'running', '有近期 updated_at 兜底的任务重启后不应被折算成 stale');
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
