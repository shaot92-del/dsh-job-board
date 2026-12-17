import { PYTHON_EXE } from '../helper/python.mjs';
// v2.8.20（审查 SEC-2819-01/02/03）：机器绑定 token 的可见面与写入面。
// 起真实 Python 板子（不是 mock），验四件事：
//   1) 机器 token 不能 POST /api/create（只执行本机任务）；
//   2) GET /api/board 的 tasks/events 只含本机（?machine= 不能越权读别机票据）；
//   3) token 键小写（worker-1）与任务显示写法（worker-1）能折回同一身份；
//   4) GP_BOARD_TOKEN_MAP 内部 token 过短时板子拒绝启动。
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
const ADMIN = 'tok-admin-0123456789';
const GT = 'tok-worker-1-0123456789';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

async function freePort() {
  // Windows 动态端口范围可低至 1024，可能落到 undici 的 blocked port；
  // freeSafePort 会跳过这些端口，避免 fetch 直接 bad port。
  return freeSafePort();
}

function startBoard(port, stateFile, tokenMap, envExtra = {}) {
  const child = spawn(
    PY,
    ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: { ...process.env, GP_BOARD_TOKEN_MAP: tokenMap, GP_BOARD_TOKEN: '', GP_BOARD_TOKENS: '', ...envExtra },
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
  // 板子的鉴权头是 x-board-token；Authorization 只是兼容别名。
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

async function stopBoard(handle) {
  if (handle.child.exitCode === null) {
    handle.child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      handle.child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

test('SEC-2819-01/03：机器 token 不能建单，tasks/events 只含本机', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-token-map-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': GT }));
  try {
    await waitHealth(port, handle.child);

    // admin 建两单：t1 属 worker-1，t2（含标题里的敏感词）属 worker-2。
    const c1 = await call(port, '/api/create', { token: ADMIN, body: { task_id: 't1', machine: 'worker-1', goal: 'worker-1 secret goal' } });
    assert.equal(c1.status, 200, JSON.stringify(c1.json));
    const c2 = await call(port, '/api/create', { token: ADMIN, body: { task_id: 't2', machine: 'worker-2', goal: 'worker-2 secret goal' } });
    assert.equal(c2.status, 200, JSON.stringify(c2.json));
    // v2.8.22（SEC-2819-09）：未指派机器的公共排队单，机器 token 也不能抢。
    const c3 = await call(port, '/api/create', { token: ADMIN, body: { task_id: 't3', machine: '', goal: 'unassigned goal' } });
    assert.equal(c3.status, 200, JSON.stringify(c3.json));

    // 机器 token：tasks / events 都只应看到 worker-1。
    const board = await call(port, '/api/board', { token: GT });
    assert.equal(board.status, 200, JSON.stringify(board.json));
    assert.deepEqual(Object.keys(board.json.tasks), ['t1']);
    assert.equal(board.json.events.every((e) => e.machine === 'worker-1'), true, JSON.stringify(board.json.events));
    assert.equal(board.json.events.some((e) => String(e.text || '').includes('worker-2')), false);

    // 机器 token 不能自派任务。
    const created = await call(port, '/api/create', { token: GT, body: { task_id: 't3', goal: 'self dispatch' } });
    assert.equal(created.status, 403);
    assert.equal(created.json.error, 'admin-only');

    // 机器 token 不能借 ?machine= 读别机票据。
    const peek = await call(port, '/api/board?machine=worker-2', { token: GT });
    assert.equal(peek.status, 403);

    // v2.8.21（自查 SEC-2819-05/06）：显示写法 ?machine=worker-1 必须放行（身份按 lower 比），
    // /api/health 的 tasks 只统计本机，不泄露全板任务数。
    const own = await call(port, '/api/board?machine=worker-1', { token: GT });
    assert.equal(own.status, 200, JSON.stringify(own.json));
    assert.deepEqual(Object.keys(own.json.tasks), ['t1']);
    assert.equal((await call(port, '/api/health', { token: GT })).json.tasks, 1);
    assert.equal((await call(port, '/api/health', { token: ADMIN })).json.tasks, 3);
    // v2.8.22（SEC-2819-10）：token map 部署没有旧共享 token 时 legacyAdminActive=false。
    assert.equal((await call(port, '/api/health', { token: ADMIN })).json.legacyAdminActive, false);

    // 管理面与别机/未指派任务面必须全部 403（分类回归：新路由漏分类会在这里或静态分类测试里红）。
    const forbidden = [
      ['/api/seed', { tasks: [] }],
      ['/api/alias', { from: 'worker-1', to: 'worker-1' }],
      ['/api/forget-machine', { machine: 'worker-2' }],
      ['/api/claim', { task_id: 't2' }],
      ['/api/claim', { task_id: 't3' }],
      ['/api/mark', { task_id: 't2', status: 'done' }],
      ['/api/mark', { task_id: 't3', status: 'done' }],
      ['/api/beat', { task_id: 't2' }],
      ['/api/attach', { task_id: 't2', path: 'x' }],
      ['/api/attach', { task_id: 't3', path: 'x' }],
      // v2.8.22（SEC-2819-08）：take/untake 是 Host 调度器的派发权，机器 token 一律 admin-only。
      ['/api/take', { task_id: 't1', machine: 'worker-1' }],
      ['/api/untake', { task_id: 't1', machine: 'worker-1' }],
    ];
    for (const [p2, body2] of forbidden) {
      const r = await call(port, p2, { token: GT, body: body2 });
      assert.equal(r.status, 403, p2 + ' → ' + r.status + ' ' + JSON.stringify(r.json));
    }

    // 本机任务仍可正常认领（收紧只挡别机/未指派，不挡本机执行）。
    const ownClaim = await call(port, '/api/claim', { token: GT, body: { task_id: 't1' } });
    assert.equal(ownClaim.status, 200, JSON.stringify(ownClaim.json));
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-2819-02：token 键小写（worker-1）仍能看到显示写法（worker-1）的本机任务', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-token-case-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': GT }));
  try {
    await waitHealth(port, handle.child);
    const c1 = await call(port, '/api/create', { token: ADMIN, body: { task_id: 't1', machine: 'worker-1', goal: 'case fold' } });
    assert.equal(c1.status, 200, JSON.stringify(c1.json));

    const board = await call(port, '/api/board', { token: GT });
    assert.equal(board.status, 200, JSON.stringify(board.json));
    assert.deepEqual(Object.keys(board.json.tasks), ['t1'], 'token 键 worker-1 与任务 machine worker-1 必须折回同一身份');

    const claim = await call(port, '/api/claim', { token: GT, body: { task_id: 't1' } });
    assert.equal(claim.status, 200, JSON.stringify(claim.json));
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-2819-07：本机事件不会被别机事件挤出尾窗', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-token-events-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': GT }));
  try {
    await waitHealth(port, handle.child);
    const c1 = await call(port, '/api/create', { token: ADMIN, body: { task_id: 't1', machine: 'worker-1', goal: 'events order' } });
    assert.equal(c1.status, 200, JSON.stringify(c1.json));
    // 本机先发一条，再让别机发 31 条把它挤出 STATE["events"][-30:]；
    // 快照必须「先过滤后取尾」，否则本机事件会丢。
    assert.equal((await call(port, '/api/say', { token: GT, body: { text: 'gt-old' } })).status, 200);
    for (let i = 0; i < 31; i += 1) {
      const r = await call(port, '/api/say', { token: ADMIN, body: { machine: 'worker-2', text: `mb-${i}` } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
    }
    const board = await call(port, '/api/board', { token: GT });
    assert.equal(board.status, 200, JSON.stringify(board.json));
    assert.equal(
      board.json.events.some((e) => String(e.text || '') === 'gt-old'),
      true,
      '本机事件被别机事件挤出尾窗：' + JSON.stringify(board.json.events),
    );
    assert.equal(board.json.events.every((e) => String(e.machine || '').toLowerCase() === 'worker-1'), true);
    // admin 仍只取全板尾 30 条（行为不变）
    const all = await call(port, '/api/board', { token: ADMIN });
    assert.equal(all.json.events.length, 30);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('token map 非法：内部 token 过短时拒绝启动（exit 2）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-token-bad-'));
  const handle = startBoard(await freePort(), path.join(dir, 'state.json'), JSON.stringify({ admin: 'short' }));
  const code = await new Promise((resolve) => {
    const t = setTimeout(() => { handle.child.kill(); resolve('timeout'); }, 20000);
    handle.child.once('exit', (c) => { clearTimeout(t); resolve(c); });
  });
  try {
    assert.equal(code, 2, `stderr=${handle.err}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('派生 token 主体与 health 最小面（app-viewer / app-operator）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-token-app-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': GT }), {
    GP_BOARD_LEGACY_APP_TOKENS: '1',
  });
  const viewerTok = crypto.createHmac('sha256', ADMIN).update('app-viewer-v1').digest('base64url');
  const operatorTok = crypto.createHmac('sha256', ADMIN).update('app-operator-v1').digest('base64url');
  try {
    await waitHealth(port, handle.child);
    assert.equal((await call(port, '/api/create', { token: ADMIN, body: { task_id: 't-app-1', machine: 'worker-1', goal: 'app check' } })).status, 200);

    for (const tok of [viewerTok, operatorTok]) {
      const h = await call(port, '/api/health', { token: tok });
      assert.equal(h.status, 200);
      assert.equal(h.json.ok, true);
      assert.equal(h.json.tasks, 1);
      assert.equal(h.json.version, 4);
      assert.equal('authTokens' in h.json, false, 'app 角色 health 不应泄露 authTokens');
      assert.equal('legacyAdminActive' in h.json, false, 'app 角色 health 不应泄露 legacyAdminActive');
      assert.equal('build' in h.json, false, 'app 角色 health 不应泄露 build');
      assert.equal('routes' in h.json, false, 'app 角色 health 不应泄露 routes');
      assert.equal('reconcileError' in h.json, false, 'app 角色 health 不应泄露 reconcileError');

      const b = await call(port, '/api/board', { token: tok });
      assert.equal(b.status, 200);
      assert.ok('t-app-1' in b.json.tasks, 'app 角色应可读全板');
    }
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
