import { PYTHON_EXE } from '../helper/python.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';
import { apply, runBoardPairCli } from '../../lib/index.js';
import { parseTaskSpec } from '../../lib/worker/task-spec.js';
import { createTaskExecutor } from '../../lib/worker/executor.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const ADMIN = 'tok-admin-pair-0123456789';
const ADMIN_ROTATED = 'tok-admin-rotated-9876543210';
const worker1 = 'tok-worker-1-pair-0123456789';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function deriveExpected(secret, purpose) {
  return crypto.createHmac('sha256', secret).update(purpose).digest('base64url');
}

function startBoard(port, stateFile, tokenMap, envExtra = {}) {
  const child = spawn(
    PY,
    ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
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
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null;
  try { json = await r.json(); } catch { /* non-json */ }
  return { status: r.status, headers: r.headers, json };
}

async function pairDevice(port, role = 'operator') {
  const issued = await call(port, '/api/pair/code', { token: ADMIN, body: { role } });
  assert.equal(issued.status, 200, JSON.stringify(issued.json));
  const paired = await call(port, '/api/pair', { body: { code: issued.json.code } });
  assert.equal(paired.status, 200, JSON.stringify(paired.json));
  return paired.json;
}

test('board-pairing：码创建/兑换/单次/错码/限速与审计事件', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-basic-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);

    // 机器 token 不能生成配对码
    const nonAdmin = await call(port, '/api/pair/code', { token: worker1, body: { role: 'operator' } });
    assert.equal(nonAdmin.status, 403);

    // 缺省 role = operator，返回 6 位 Crockford Base32 与 ttl=120
    const issued1 = await call(port, '/api/pair/code', { token: ADMIN, body: {} });
    assert.equal(issued1.status, 200, JSON.stringify(issued1.json));
    assert.equal(issued1.json.ok, true);
    assert.equal(issued1.json.role, 'operator');
    assert.equal(issued1.json.ttl, 120);
    assert.match(issued1.json.code, /^[0-9A-HJKMNP-TV-Z]{6}$/);
    assert.equal(typeof issued1.json.expires_at, 'number');

    // 生成第二个码时第一个码不失效
    const issued2 = await call(port, '/api/pair/code', { token: ADMIN, body: { role: 'viewer' } });
    assert.equal(issued2.status, 200);
    assert.equal(issued2.json.role, 'viewer');

    // 兑换第一个码（无 token）
    const pair1 = await call(port, '/api/pair', {
      body: { code: issued1.json.code, client: { name: 'HarmonyOS App', platform: 'harmonyos', ver: '1.0.0' } },
    });
    assert.equal(pair1.status, 200, JSON.stringify(pair1.json));
    assert.equal(pair1.json.ok, true);
    assert.equal(pair1.json.role, 'operator');
    assert.equal(pair1.json.version, 4);
    assert.equal(pair1.json.expires_in, 604800);
    assert.ok(typeof pair1.json.device_id === 'string' && pair1.json.device_id.startsWith('dev-'));
    assert.equal(pair1.json.token.length, 43);
    assert.notEqual(pair1.json.token, deriveExpected(ADMIN, 'app-operator-v1'));

    // 重复兑换同一码 -> 409 code-used
    const replay = await call(port, '/api/pair', { body: { code: issued1.json.code } });
    assert.equal(replay.status, 409, JSON.stringify(replay.json));
    assert.equal(replay.json.error, 'code-used');

    // 第一个码消费后，第二个码仍然有效；同时验证尾斜杠 /api/pair/ 与忽略 x-dsh-team-ui 等未知请求头
    const pair2 = await call(port, '/api/pair/', {
      body: { code: issued2.json.code },
      extraHeaders: { 'x-dsh-team-ui': '1', 'x-unknown-header': 'ignore-me' },
    });
    assert.equal(pair2.status, 200);
    assert.equal(pair2.json.role, 'viewer');
    assert.equal(pair2.json.version, 4);
    assert.equal(pair2.json.expires_in, 604800);
    assert.ok(typeof pair2.json.device_id === 'string' && pair2.json.device_id.startsWith('dev-'));
    assert.equal(pair2.json.token.length, 43);
    assert.notEqual(pair2.json.token, pair1.json.token);
    assert.notEqual(pair2.json.token, deriveExpected(ADMIN, 'app-viewer-v1'));

    // 格式不对 -> 400 invalid-code；不存在 -> 404 code-not-found
    const badFmt = await call(port, '/api/pair', { body: { code: 'bad-code' } });
    assert.equal(badFmt.status, 400);
    assert.equal(badFmt.json.error, 'invalid-code');

    const notFound = await call(port, '/api/pair', { body: { code: 'ZZZZZZ' } });
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.error, 'code-not-found');

    // 第 6 次 /api/pair（已用 5 次：pair1, replay, pair2, badFmt, notFound）-> 429 rate-limited + Retry-After
    const rl = await call(port, '/api/pair', { body: { code: 'ZZZZZ9' } });
    assert.equal(rl.status, 429, JSON.stringify(rl.json));
    assert.equal(rl.json.error, 'rate-limited');
    assert.ok(Number(rl.headers.get('retry-after')) >= 1, '缺少 Retry-After 头');

    // /api/pair/code 同一来源第 6 次 -> 429
    for (let i = 0; i < 3; i += 1) {
      const r = await call(port, '/api/pair/code', { token: ADMIN, body: { role: 'operator' } });
      assert.equal(r.status, 200);
    }
    const codeRl = await call(port, '/api/pair/code', { token: ADMIN, body: { role: 'operator' } });
    assert.equal(codeRl.status, 429, JSON.stringify(codeRl.json));
    assert.ok(Number(codeRl.headers.get('retry-after')) >= 1);

    // 审计事件检查（含 pair-issued / pair-consumed / pair-failed 且不含 token 明文）
    const board = await call(port, '/api/board', { token: ADMIN });
    const kinds = new Set((board.json.events || []).map((e) => e.kind));
    assert.ok(kinds.has('pair-issued'));
    assert.ok(kinds.has('pair-consumed'));
    assert.ok(kinds.has('pair-failed'));
    const boardRaw = JSON.stringify(board.json);
    assert.equal(boardRaw.includes(pair1.json.token), false, '事件不得包含 operator token 明文');
    assert.equal(boardRaw.includes(pair2.json.token), false, '事件不得包含 viewer token 明文');
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('board-pairing：TTL 过期 410 与全局活跃码上限 5', { skip: !hasPython && 'python 不可用' }, async () => {
  // 1) 全局活跃码上限 5：用受信代理 + 不同 X-Forwarded-For 避免触发同源 5/分限速
  const dirCap = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-cap5-'));
  const stateCap = path.join(dirCap, 'state.json');
  const portCap = await freeSafePort();
  const hCap = startBoard(portCap, stateCap, JSON.stringify({ admin: ADMIN }), {
    GP_BOARD_TRUSTED_PROXIES: '127.0.0.1',
  });
  try {
    await waitHealth(portCap, hCap.child);
    for (let i = 1; i <= 5; i += 1) {
      const r = await call(portCap, '/api/pair/code', {
        token: ADMIN,
        body: { role: 'operator' },
        extraHeaders: { 'X-Forwarded-For': `10.0.0.${i}` },
      });
      assert.equal(r.status, 200, `active code #${i} 应成功: ${JSON.stringify(r.json)}`);
    }
    const over5 = await call(portCap, '/api/pair/code', {
      token: ADMIN,
      body: { role: 'operator' },
      extraHeaders: { 'X-Forwarded-For': '10.0.0.6' },
    });
    assert.equal(over5.status, 429, JSON.stringify(over5.json));
    assert.equal(over5.json.error, 'too-many-active-codes');
    assert.ok(Number(over5.headers.get('retry-after')) >= 1, '缺少 Retry-After 头');
  } finally {
    await stopBoard(hCap);
    fs.rmSync(dirCap, { recursive: true, force: true });
  }

  // 2) TTL 过期返回 410
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-ttl-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }), {
    GP_BOARD_PAIR_TTL_SEC: '1',
  });
  try {
    await waitHealth(port, handle.child);
    const issued = await call(port, '/api/pair/code', { token: ADMIN, body: { role: 'operator' } });
    assert.equal(issued.status, 200);
    await new Promise((r) => setTimeout(r, 1250));
    const expired = await call(port, '/api/pair', { body: { code: issued.json.code } });
    assert.equal(expired.status, 410, JSON.stringify(expired.json));
    assert.equal(expired.json.error, 'code-expired');
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('board-pairing：operator/viewer 权限矩阵、建单约束、限速、未终结上限与轮换失效', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-rbac-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  let handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));

  try {
    await waitHealth(port, handle.child);
    const opToken = (await pairDevice(port, 'operator')).token;
    const vwToken = (await pairDevice(port, 'viewer')).token;

    // admin 先建一单（带 maint_ticket 的 maint 单用于测试脱敏与 say 隔离）
    const adminTid = 'a'.repeat(32);
    const admCreate = await call(port, '/api/create', {
      token: ADMIN,
      body: { task_id: adminTid, goal: 'version', mode: 'maint', maint_ticket: 'TicketSecretValue123456', machine: 'worker-1' },
    });
    assert.equal(admCreate.status, 200);

    // viewer：health 最小面、board 全板（脱敏 maint_ticket）、写接口全 403、HTML 403
    const vwHealth = await call(port, '/api/health', { token: vwToken });
    assert.equal(vwHealth.status, 200);
    assert.equal(vwHealth.json.ok, true);
    assert.equal('authTokens' in vwHealth.json, false);
    assert.equal('legacyAdminActive' in vwHealth.json, false);
    assert.equal('build' in vwHealth.json, false);
    assert.equal('routes' in vwHealth.json, false);
    assert.equal('reconcileError' in vwHealth.json, false);

    const vwBoard = await call(port, '/api/board', { token: vwToken });
    assert.equal(vwBoard.status, 200);
    assert.ok(adminTid in vwBoard.json.tasks);
    assert.equal('maint_ticket' in vwBoard.json.tasks[adminTid], false);

    const vwHtml = await call(port, '/', { token: vwToken });
    assert.equal(vwHtml.status, 403);

    const vwCreate = await call(port, '/api/create', {
      token: vwToken,
      body: { task_id: 'b'.repeat(32), goal: 'hi', mode: 'agent' },
    });
    assert.equal(vwCreate.status, 403);
    assert.equal((await call(port, '/api/say', { token: vwToken, body: { task_id: adminTid, text: 'hi' } })).status, 403);

    // operator：health 最小面 + 读全板
    const opHealth = await call(port, '/api/health', { token: opToken });
    assert.equal(opHealth.status, 200);
    assert.equal('authTokens' in opHealth.json, false);
    assert.equal((await call(port, '/api/board', { token: opToken })).status, 200);

    // operator 建单约束：非 32 hex 400、maint/exec 403、合法 agent+auto 200
    const badTid = await call(port, '/api/create', {
      token: opToken,
      body: { task_id: 'short-id', goal: 'hi', mode: 'agent' },
    });
    assert.equal(badTid.status, 400);

    for (const badMode of ['maint', 'exec']) {
      const r = await call(port, '/api/create', {
        token: opToken,
        body: { task_id: 'c'.repeat(32), goal: 'version', mode: badMode },
      });
      assert.equal(r.status, 403, `mode=${badMode} 应 403`);
    }

    const opTid = '1'.repeat(32);
    const opCreate = await call(port, '/api/create', {
      token: opToken,
      body: { task_id: opTid, goal: 'run report', title: 'app task', mode: 'agent', dispatch: 'auto' },
    });
    assert.equal(opCreate.status, 200, JSON.stringify(opCreate.json));

    // operator say：只能对自己建的单 say，不能对 admin 单 say
    const ownSay = await call(port, '/api/say', { token: opToken, body: { task_id: opTid, text: 'progress check' } });
    assert.equal(ownSay.status, 200, JSON.stringify(ownSay.json));
    const otherSay = await call(port, '/api/say', { token: opToken, body: { task_id: adminTid, text: 'hijack' } });
    assert.equal(otherSay.status, 403);
    const noTidSay = await call(port, '/api/say', { token: opToken, body: { text: 'orphan' } });
    assert.equal(noTidSay.status, 400);

    // operator 禁用路线全 403
    const forbidden = [
      ['/api/take', { task_id: opTid, machine: 'host' }],
      ['/api/untake', { task_id: opTid, machine: 'host' }],
      ['/api/mark', { task_id: opTid, status: 'done' }],
      ['/api/beat', { task_id: opTid, machine: 'worker-1' }],
      ['/api/release', { task_id: opTid, status: 'done' }],
      ['/api/attach', { task_id: opTid, remote_id: 'r1' }],
      ['/api/alias', { machine: 'worker-1', alias: 'x' }],
      ['/api/seed', { tasks: [] }],
      ['/api/prune', {}],
      ['/api/forget-machine', { machine: 'worker-1' }],
      ['/api/caps', { machine: 'worker-1', caps: {} }],
      ['/api/metrics', { machine: 'worker-1', live: {} }],
    ];
    for (const [p, b] of forbidden) {
      const r = await call(port, p, { token: opToken, body: b });
      assert.equal(r.status, 403, `${p} 对 operator 必须 403，实得 ${r.status}`);
    }

    // operator 建单每分钟第 7 次 -> 429 + Retry-After
    for (let i = 2; i <= 6; i += 1) {
      const tid = String(i).repeat(32);
      const r = await call(port, '/api/create', { token: opToken, body: { task_id: tid, goal: 'g' + i } });
      assert.equal(r.status, 200, `create #${i} 应成功: ${JSON.stringify(r.json)}`);
    }
    const rate7 = await call(port, '/api/create', {
      token: opToken,
      body: { task_id: '7'.repeat(32), goal: 'g7' },
    });
    assert.equal(rate7.status, 429, JSON.stringify(rate7.json));
    assert.ok(Number(rate7.headers.get('retry-after')) >= 1);

    // 轮换 admin token 后，旧 operator / viewer token 立即 401
    await stopBoard(handle);
    handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN_ROTATED, 'worker-1': worker1 }));
    await waitHealth(port, handle.child);
    assert.equal((await call(port, '/api/board', { token: opToken })).status, 401);
    assert.equal((await call(port, '/api/board', { token: vwToken })).status, 401);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('board-pairing：operator 未终结任务上限 20 -> 429 + hint', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-cap-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }), {
    GP_BOARD_OP_RATE_MIN: '100',
    GP_BOARD_OP_RATE_HOUR: '100',
  });
  try {
    await waitHealth(port, handle.child);
    const opToken = (await pairDevice(port, 'operator')).token;
    for (let i = 0; i < 20; i += 1) {
      const tid = i.toString(16).padStart(32, '0');
      const r = await call(port, '/api/create', { token: opToken, body: { task_id: tid, goal: 'cap ' + i } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
    }
    const over = await call(port, '/api/create', {
      token: opToken,
      body: { task_id: 'f'.repeat(32), goal: 'over 20' },
    });
    assert.equal(over.status, 429, JSON.stringify(over.json));
    assert.ok(String(over.json.hint || '').length > 0);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('board-pairing：UI 路由 /api/board/ui/pair 守卫（非 loopback/缺 session 403，solo 板 400 + hint）', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ui-pair-'));
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ui-pair-id-'));
  process.env.DSH_TEAM_STATE_DIR = stateDir;
  process.env.DSH_TEAM_IDENTITY_DIR = idDir;
  delete process.env.DSH_UI_SESSION_TOKEN;

  const routes = new Map();
  const ctx = {
    tools: { register: () => () => {} },
    webServer: {
      register: (rt) => { routes.set(rt.path, rt); return () => {}; },
      getOrigin: () => 'http://127.0.0.1:9999',
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  const cleanup = apply(ctx, {
    machine: 'pair-ui-host',
    timeoutMs: 200,
    writeTimeoutMs: 200,
    autoDispatch: false,
    petImage: '',
  });
  // 等待 solo 板初始化
  await new Promise((r) => setTimeout(r, 200));

  function hit(route, { method = 'POST', headers = {}, remote, host = '127.0.0.1:2980', body = {} } = {}) {
    return new Promise((resolve) => {
      const req = Readable.from([JSON.stringify(body)]);
      req.method = method;
      req.url = '/api/board/ui/pair';
      req.headers = { host, 'x-dsh-team-ui': '1', 'content-type': 'application/json', ...headers };
      if (remote) req.socket = { remoteAddress: remote };
      const res = {
        status: 0, body: '', _done: false,
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { this.body = String(buf || ''); if (!this._done) { this._done = true; resolve(this); } },
      };
      Promise.resolve(route.handler(req, res)).catch(() => {});
    });
  }

  try {
    const route = routes.get('/api/board/ui/pair');
    assert.ok(route, '缺少 /api/board/ui/pair 路由');
    assert.equal(route.write, true, '/api/board/ui/pair 必须标记 write=true');

    // 非 loopback socket 403
    const nonLoop = await hit(route, { remote: '10.1.2.3' });
    assert.equal(nonLoop.status, 403);

    // 缺 session 403
    const noSess = await hit(route, { remote: '127.0.0.1' });
    assert.equal(noSess.status, 403);

    // 拿 session 令牌后，solo 板返回 400 + hint
    const sessRoute = routes.get('/api/board/ui/session');
    const sessRes = await new Promise((resolve) => {
      const req = Readable.from([]);
      req.method = 'GET';
      req.url = '/api/board/ui/session';
      req.headers = { host: '127.0.0.1:2980' };
      const res = {
        status: 0, body: '',
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { resolve(JSON.parse(String(buf || '{}'))); },
      };
      sessRoute.handler(req, res);
    });
    const soloRes = await hit(route, {
      remote: '127.0.0.1',
      headers: { 'x-board-ui-session': sessRes.token },
    });
    assert.equal(soloRes.status, 400, soloRes.body);
    const soloJson = JSON.parse(soloRes.body);
    assert.ok(soloJson.hint && soloJson.hint.length > 0);
  } finally {
    cleanup();
    await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(idDir, { recursive: true, force: true });
  }
});

test('board-pairing：CLI board pair --role operator --json 与终端输出', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-cli-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }));
  const origLog = console.log;
  const origErr = console.error;
  const logs = [];
  const errs = [];
  try {
    await waitHealth(port, handle.child);
    console.log = (...a) => logs.push(a.join(' '));
    console.error = (...a) => errs.push(a.join(' '));
    // 测试环境下若机器恰好有非虚拟 LAN IP，runBoardPairCli 返回 0；若无 LAN IP（纯隔离 CI），返回 1 且带提示
    const rc = await runBoardPairCli(['--role', 'operator', '--json'], {
      boardUrl: `http://127.0.0.1:${port}`,
      token: ADMIN,
      name: 'host-cli',
      solo: false,
    });
    if (rc === 0) {
      const payload = JSON.parse(logs[0]);
      assert.equal(payload.v, 2);
      assert.equal(payload.r, 'operator');
      assert.equal(payload.n, 'host-cli');
      assert.match(payload.c, /^[0-9A-HJKMNP-TV-Z]{6}$/);
    } else {
      assert.equal(rc, 1);
      const errObj = JSON.parse(errs[0]);
      assert.ok(
        errObj.error === 'no-lan-address' || errObj.error === 'no-reachable-lan-address',
        `未生成 payload 时错误码应为 no-lan-address / no-reachable-lan-address，实得 ${errObj.error}`,
      );
    }
  } finally {
    console.log = origLog;
    console.error = origErr;
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-2828-01：operator 空 mode 归一为 agent，scriptPath goal 不得落入 exec runner', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-sec01-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);
    const opToken = (await pairDevice(port, 'operator')).token;
    const scriptGoal = JSON.stringify({ scriptPath: 'C:\\Windows\\Temp\\audit-operator.ps1', args: ['-pwn'] });
    const tidEmpty = 'e1'.repeat(16);
    const tidOmit = 'e2'.repeat(16);

    const rEmpty = await call(port, '/api/create', {
      token: opToken,
      body: { task_id: tidEmpty, goal: scriptGoal, mode: '', dispatch: 'auto', machine: 'worker-1', note: 'injected' },
    });
    assert.equal(rEmpty.status, 200, JSON.stringify(rEmpty.json));

    const rOmit = await call(port, '/api/create', {
      token: opToken,
      body: { task_id: tidOmit, goal: scriptGoal, dispatch: 'auto', machine: 'worker-1', note: 'injected' },
    });
    assert.equal(rOmit.status, 200, JSON.stringify(rOmit.json));

    const board = await call(port, '/api/board', { token: ADMIN });
    for (const tid of [tidEmpty, tidOmit]) {
      const stored = board.json.tasks[tid];
      assert.ok(stored, `任务 ${tid} 应存在`);
      assert.equal(stored.mode, 'agent', `operator 建单空 mode 必须服务端归一为 agent，实得 ${JSON.stringify(stored.mode)}`);
      assert.equal(stored.note, '', 'operator agent 单不得采纳提交者 note');

      const parsed = parseTaskSpec({ ...stored, id: tid });
      assert.equal(parsed.kind, 'agent', `worker parseTaskSpec 必须解析为 agent，实得 ${parsed.kind}`);

      let execCalled = false;
      let agentCalled = false;
      const execTask = createTaskExecutor({
        execRunner: {
          run: async () => {
            execCalled = true;
            return { status: 'done', stage: 'exec', reason: '', result: null, artifact: '', durationMs: 0, note: 'exec' };
          },
        },
        agentRunner: {
          run: async () => {
            agentCalled = true;
            return { status: 'done', stage: 'agent', reason: '', result: null, artifact: '', durationMs: 0, note: 'agent' };
          },
        },
      });
      await execTask({ ...stored, id: tid });
      assert.equal(execCalled, false, '空 mode 建单绝不能进入 execRunner');
      assert.equal(agentCalled, true, '应路由到 agentRunner');
    }
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-2828-01-P1：旧 state 加载迁移 operator 空 mode，且 worker 对 operator 的 exec/maint 强制 blocked', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-legacy-state-'));
  const stateFile = path.join(dir, 'state.json');
  const scriptGoal = JSON.stringify({ scriptPath: 'C:\\Windows\\Temp\\legacy-op.ps1', args: ['-x'] });
  const nowSec = Math.floor(Date.now() / 1000);
  fs.writeFileSync(stateFile, JSON.stringify({
    updated: nowSec,
    tasks: {
      'legacy-op-empty': {
        status: 'queued',
        mode: '',
        dispatch: 'auto',
        machine: 'worker-1',
        goal: scriptGoal,
        note: 'legacy-note',
        created_by_role: 'operator',
        created_by_fp: 'deadbeef01234567',
        created_at: nowSec,
        updated_at: nowSec,
      },
      'legacy-op-exec': {
        status: 'queued',
        mode: 'exec',
        dispatch: 'auto',
        machine: 'worker-1',
        goal: JSON.stringify({ scriptPath: 'C:\\Windows\\Temp\\legacy-exec.ps1' }),
        note: 'exec-note',
        created_by_role: 'operator',
        created_by_fp: 'deadbeef01234567',
        created_at: nowSec,
        updated_at: nowSec,
      },
    },
    machines: {},
    events: [],
  }, null, 2));

  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);
    const board = await call(port, '/api/board', { token: ADMIN });
    assert.equal(board.status, 200);

    const migratedEmpty = board.json.tasks['legacy-op-empty'];
    assert.equal(migratedEmpty.mode, 'agent', `旧 state 空 mode 必须迁移为 agent，实得 ${JSON.stringify(migratedEmpty.mode)}`);
    assert.equal(migratedEmpty.note, '', '旧 state 空 mode 迁移为 agent 后应清空提交者 note');

    const migratedExec = board.json.tasks['legacy-op-exec'];
    assert.equal(migratedExec.status, 'blocked', `旧 state operator 非 agent mode 必须阻塞，实得 ${migratedExec.status}`);
    assert.equal(migratedExec.reason, 'operator-mode-forbidden');
    assert.equal(migratedExec.dispatch, undefined);

    const parsed = parseTaskSpec({ ...migratedEmpty, id: 'legacy-op-empty' });
    assert.equal(parsed.kind, 'agent');
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // worker 端纵深防御：即使直接收到未迁移的 operator exec/empty/maint 任务也必须强制 blocked
  let execCalled = false;
  let maintCalled = false;
  let agentCalled = false;
  const execTask = createTaskExecutor({
    execRunner: {
      run: async () => {
        execCalled = true;
        return { status: 'done', stage: 'exec', reason: '', result: null, artifact: '', durationMs: 0, note: 'exec' };
      },
    },
    maintenanceRunner: {
      run: async () => {
        maintCalled = true;
        return { status: 'done', stage: 'maint', reason: '', result: null, artifact: '', durationMs: 0, note: 'maint' };
      },
    },
    agentRunner: {
      run: async () => {
        agentCalled = true;
        return { status: 'done', stage: 'agent', reason: '', result: null, artifact: '', durationMs: 0, note: 'agent' };
      },
    },
  });

  const resEmpty = await execTask({ id: 'raw-op-empty', created_by_role: 'operator', mode: '', goal: scriptGoal });
  assert.equal(resEmpty.status, 'blocked');
  assert.equal(resEmpty.reason, 'operator-mode-forbidden');
  assert.equal(execCalled, false);

  const resExec = await execTask({ id: 'raw-op-exec', created_by_role: 'operator', mode: 'exec', goal: scriptGoal });
  assert.equal(resExec.status, 'blocked');
  assert.equal(resExec.reason, 'operator-mode-forbidden');
  assert.equal(execCalled, false);

  const resMaint = await execTask({ id: 'raw-op-maint', created_by_role: 'operator', mode: 'maint', goal: 'version' });
  assert.equal(resMaint.status, 'blocked');
  assert.equal(resMaint.reason, 'operator-mode-forbidden');
  assert.equal(maintCalled, false);
  assert.equal(agentCalled, false);

  // 对照：非 operator 来源的合法 exec 任务仍正常走 execRunner
  const resAdmin = await execTask({ id: 'adm-exec', mode: 'exec', goal: JSON.stringify({ scriptPath: 'C:\\Windows\\Temp\\ok.ps1' }) });
  assert.equal(resAdmin.status, 'done');
  assert.equal(execCalled, true);
});

test('SEC-2828-09：非字符串 mode 返回 400 invalid-mode 且旧 state 非字符串 mode 迁移阻断不崩', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-nonstrmode-'));
  const stateFile = path.join(dir, 'state.json');
  const nowSec = Math.floor(Date.now() / 1000);
  fs.writeFileSync(stateFile, JSON.stringify({
    updated: nowSec,
    tasks: {
      'legacy-op-dict-mode': {
        status: 'queued',
        mode: { x: 1 },
        dispatch: 'auto',
        machine: 'worker-1',
        goal: 'legacy bad mode',
        created_by_role: 'operator',
        created_by_fp: 'deadbeef01234567',
        created_at: nowSec,
        updated_at: nowSec,
      },
    },
    machines: {},
    events: [],
  }, null, 2));

  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);
    const opToken = (await pairDevice(port, 'operator')).token;
    const board = await call(port, '/api/board', { token: ADMIN });
    assert.equal(board.status, 200);
    const migrated = board.json.tasks['legacy-op-dict-mode'];
    assert.equal(migrated.status, 'blocked');
    assert.equal(migrated.reason, 'operator-mode-forbidden');

    let idx = 1;
    for (const badMode of [{ x: 1 }, ['agent'], true, 123]) {
      const tid = (`f${idx}`).repeat(16);
      idx += 1;
      const r = await call(port, '/api/create', {
        token: opToken,
        body: { task_id: tid, goal: 'non-string mode test', mode: badMode },
      });
      assert.equal(r.status, 400, `mode=${JSON.stringify(badMode)} 应返回 400`);
      assert.equal(r.json.error, 'invalid-mode');
      const h = await call(port, '/api/health', { token: ADMIN });
      assert.equal(h.status, 200);
    }
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('board-pairing：重新扫码换令牌后仍可对旧任务发言（R-2829-01）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pair-repair-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }));
  try {
    await waitHealth(port, handle.child);
    const op1 = await pairDevice(port, 'operator');
    const tid = 'a'.repeat(32);
    const created = await call(port, '/api/create', {
      token: op1.token,
      body: { task_id: tid, goal: '旧任务归属回归', title: '换机前建的任务' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const say1 = await call(port, '/api/say', { token: op1.token, body: { task_id: tid, text: '第一条回执' } });
    assert.equal(say1.status, 200, JSON.stringify(say1.json));

    // 同一部手机重新扫码 = 新设备令牌；旧设备令牌与旧指纹都不再匹配
    const op2 = await pairDevice(port, 'operator');
    assert.notEqual(op2.token, op1.token);
    const say2 = await call(port, '/api/say', { token: op2.token, body: { task_id: tid, text: '换机后回执' } });
    assert.equal(say2.status, 200, JSON.stringify(say2.json));

    // viewer 仍不能发言
    const viewer = await pairDevice(port, 'viewer');
    const sayViewer = await call(port, '/api/say', { token: viewer.token, body: { task_id: tid, text: '越权' } });
    assert.equal(sayViewer.status, 403, JSON.stringify(sayViewer.json));

    // operator 仍不能对非 operator 创建的任务发言
    const adminTid = 'b'.repeat(32);
    const admCreated = await call(port, '/api/create', { token: ADMIN, body: { task_id: adminTid, goal: 'admin 建的任务' } });
    assert.equal(admCreated.status, 200, JSON.stringify(admCreated.json));
    const sayAdminTask = await call(port, '/api/say', { token: op2.token, body: { task_id: adminTid, text: 'x' } });
    assert.equal(sayAdminTask.status, 403, JSON.stringify(sayAdminTask.json));
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function startBoardT78(port, stateFile, envExtra = {}) {
  const child = spawn(
    PY,
    ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
        ...envExtra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  return child;
}

async function waitHealthT78(port, child, timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return;
    } catch {
      /* wait */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('board health timeout');
}

async function stopBoardT78(child) {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

async function callT78(port, p, { token, body, method } = {}) {
  const headers = {};
  if (token) headers['x-board-token'] = token;
  const init = { method: method || (body === undefined ? 'GET' : 'POST'), headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null;
  try {
    json = await r.json();
  } catch {
    /* non-json */
  }
  return { status: r.status, headers: r.headers, json };
}

function hitT78(route, { method = 'POST', headers = {}, remote = '127.0.0.1', body = {} } = {}) {
  return new Promise((resolve) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    const timer = setTimeout(() => resolve({ status: 0, body: '', error: 'handler-timeout' }), 4000)
    if (typeof timer.unref === 'function') timer.unref();
    req.method = method;
    req.url = route.path;
    req.headers = { host: '127.0.0.1:2980', 'x-dsh-team-ui': '1', 'content-type': 'application/json', ...headers };
    req.socket = { remoteAddress: remote };
    const chunks = [];
    const res = {
      status: 0,
      headersSent: false,
      writeHead(code) {
        this.status = code;
        this.headersSent = true;
        return this;
      },
      setHeader() {
        return this;
      },
      end(buf) {
        if (buf !== undefined) chunks.push(String(buf));
        clearTimeout(timer);
        resolve({ status: this.status, body: chunks.join('') });
      },
    };
    Promise.resolve(route.handler(req, res)).catch((err) => {
      clearTimeout(timer);
      resolve({ status: 0, body: '', error: String((err && err.message) || err) });
    });
  });
}

async function newBoardProjectT78(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = path.join(dir, 'plugin-state');
  const identityDir = path.join(dir, 'plugin-identity');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(identityDir, { recursive: true });
  process.env.DSH_TEAM_STATE_DIR = stateDir;
  process.env.DSH_TEAM_IDENTITY_DIR = identityDir;
  process.env.DSH_UI_SESSION_TOKEN = 't7-session-token';
  const routes = new Map();
  const ctx = {
    tools: { register: () => () => {} },
    webServer: {
      register: (route) => {
        routes.set(route.path, route);
        return () => {};
      },
      getOrigin: () => 'http://127.0.0.1:2980',
    },
    get: () => null,
    effect: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  return { dir, stateDir, identityDir, routes, ctx };
}

test('T7：真板 UI 配对成功路径（签发 → 兑换 → token 可用）', { skip: !hasPython && 'python 不可用' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't7-board-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const child = startBoardT78(port, stateFile);
  const project = await newBoardProjectT78('t7-plugin-');
  let cleanup = null;
  try {
    await waitHealthT78(port, child);
    cleanup = apply(project.ctx, {
      boardUrl: `http://127.0.0.1:${port}`,
      token: ADMIN,
      machine: 't7-host',
      workerMode: 'off',
      autoDispatch: false,
      timeoutMs: 2000,
      writeTimeoutMs: 2000,
      petImage: '',
    });
    await new Promise((r) => setTimeout(r, 100));

    const pairRoute = project.routes.get('/api/board/ui/pair');
    const sessionRoute = project.routes.get('/api/board/ui/session');
    assert.ok(pairRoute, '缺少 /api/board/ui/pair 路由');
    assert.ok(sessionRoute, '缺少 /api/board/ui/session 路由');

    const session = JSON.parse((await hitT78(sessionRoute, { method: 'GET', body: undefined })).body);
    assert.ok(session.token, 'session 路由必须返回进程内会话令牌');

    const paired = await hitT78(pairRoute, {
      headers: { 'x-board-ui-session': session.token },
      body: { role: 'operator' },
    });
    const json = JSON.parse(paired.body);
    if (json && json.error === 'no-lan-address') {
      t.skip('本机没有可用局域网 IPv4，跳过扫码成功路径');
      return;
    }
    assert.equal(paired.status, 200, 'UI 配对应返回 200：' + paired.body);
    assert.equal(json.ok, true);
    assert.match(String(json.code || ''), /^[0-9A-HJKMNP-TV-Z]{6}$/);
    assert.equal(json.role, 'operator');
    assert.ok(json.svg && json.svg.includes('<svg'), '应返回二维码 SVG');
    assert.ok(json.payload && /^http:\/\//.test(String(json.payload.u || '')), '二维码 payload 必须带板子 URL');
    assert.equal(JSON.stringify(json).includes(ADMIN), false, 'UI 响应绝不能回显 admin token');

    // 真板兑换：无 token，仅凭一次性码。
    const redeemed = await callT78(port, '/api/pair', { body: { code: json.code, client: { platform: 'harmonyos', ver: '2.9.2' } } });
    assert.equal(redeemed.status, 200, '兑换配对码应 200：' + JSON.stringify(redeemed.json));
    assert.ok(redeemed.json.token, '兑换必须返回设备 token');
    assert.equal(redeemed.json.role, 'operator');

    // token 可用：读全板。
    const board = await callT78(port, '/api/board', { token: redeemed.json.token });
    assert.equal(board.status, 200, '配对签发的 token 必须能读板子');
    assert.ok(board.json && typeof board.json.tasks === 'object', '板子快照必须含 tasks');
  } finally {
    try {
      if (cleanup) cleanup();
    } catch {
      /* ignore */
    }
    await stopBoardT78(child);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(project.dir, { recursive: true, force: true });
  }
});

test('T8：板子重启后未消费码仍可兑换；已用码 409；过期码 410', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't8-board-'));
  const stateFile = path.join(dir, 'state.json');
  let child = null;
  try {
    const port1 = await freeSafePort();
    child = startBoardT78(port1, stateFile, { GP_BOARD_PAIR_TTL_SEC: '60' });
    await waitHealthT78(port1, child);

    const issueA = await callT78(port1, '/api/pair/code', { token: ADMIN, body: { role: 'operator' } });
    assert.equal(issueA.status, 200, JSON.stringify(issueA.json));
    const issueB = await callT78(port1, '/api/pair/code', { token: ADMIN, body: { role: 'viewer' } });
    assert.equal(issueB.status, 200, JSON.stringify(issueB.json));
    const usedB = await callT78(port1, '/api/pair', { body: { code: issueB.json.code } });
    assert.equal(usedB.status, 200, 'B 码先正常消费');
    const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.ok(persisted.pair_codes && persisted.pair_codes[issueA.json.code], '未消费码必须写入 state.pair_codes');

    await stopBoardT78(child);
    child = null;

    const port2 = await freeSafePort();
    child = startBoardT78(port2, stateFile, { GP_BOARD_PAIR_TTL_SEC: '60' });
    await waitHealthT78(port2, child);

    const afterA = await callT78(port2, '/api/pair', { body: { code: issueA.json.code } });
    assert.equal(afterA.status, 200, '重启后未消费码必须仍可兑换：' + JSON.stringify(afterA.json));
    assert.ok(afterA.json.token, '重启后兑换必须返回 token');
    const boardAfter = await callT78(port2, '/api/board', { token: afterA.json.token });
    assert.equal(boardAfter.status, 200, '重启后签发的 token 必须可用');

    const afterB = await callT78(port2, '/api/pair', { body: { code: issueB.json.code } });
    assert.equal(afterB.status, 409, '已用码重启后仍是 409：' + JSON.stringify(afterB.json));
    assert.equal(afterB.json.error, 'code-used');

    const unknown = await callT78(port2, '/api/pair', { body: { code: 'ZZZZZZ' } });
    assert.equal(unknown.status, 404, '不存在的码仍是 404');
    await stopBoardT78(child);
    child = null;

    // 过期码：短 TTL 签发 → 过期 → 重启 → 410（不是 404）。
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 't8-expired-'));
    const stateFile2 = path.join(dir2, 'state.json');
    try {
      const port3 = await freeSafePort();
      child = startBoardT78(port3, stateFile2, { GP_BOARD_PAIR_TTL_SEC: '1' });
      await waitHealthT78(port3, child);
      const issueC = await callT78(port3, '/api/pair/code', { token: ADMIN, body: { role: 'operator' } });
      assert.equal(issueC.status, 200);
      await new Promise((r) => setTimeout(r, 1300));
      await stopBoardT78(child);
      child = null;

      const port4 = await freeSafePort();
      child = startBoardT78(port4, stateFile2, { GP_BOARD_PAIR_TTL_SEC: '60' });
      await waitHealthT78(port4, child);
      const expired = await callT78(port4, '/api/pair', { body: { code: issueC.json.code } });
      assert.equal(expired.status, 410, '过期码重启后应 410：' + JSON.stringify(expired.json));
      assert.equal(expired.json.error, 'code-expired');
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    await stopBoardT78(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
