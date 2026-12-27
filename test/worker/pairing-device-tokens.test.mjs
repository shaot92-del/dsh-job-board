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
import { apply as applyHost } from '../../lib/index.js';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const BOARD_SERVER_PY = path.join(ROOT, 'tools', 'board_server.py');
const ADMIN = 'tok-admin-sec01-0123456789';
const worker1 = 'tok-worker-1-sec01-0123456789';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function deriveLegacy(secret, purpose) {
  return crypto.createHmac('sha256', secret).update(purpose).digest('base64url');
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function startBoard(port, stateFile, tokenMap, envExtra = {}) {
  const child = spawn(
    PY,
    [BOARD_SERVER_PY, '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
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
  const init = { method: method || (body === undefined ? 'GET' : 'POST'), headers, signal: AbortSignal.timeout(5000) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  const json = await r.json().catch(() => null);
  return { status: r.status, headers: r.headers, json };
}

async function pairDevice(port, role = 'operator') {
  const issued = await call(port, '/api/pair/code', { token: ADMIN, body: { role } });
  assert.equal(issued.status, 200, JSON.stringify(issued.json));
  const paired = await call(port, '/api/pair', {
    body: { code: issued.json.code, client: { name: 'Sec01TestApp', platform: 'harmonyos', ver: '1.0.0' } },
  });
  assert.equal(paired.status, 200, JSON.stringify(paired.json));
  return paired.json;
}

test('SEC-01：配对签发 256-bit 每设备随机令牌、state 只存 sha256 hash、正常与越权路径校验', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01-issue-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);

    const opA = await pairDevice(port, 'operator');
    const opB = await pairDevice(port, 'operator');
    const vw = await pairDevice(port, 'viewer');

    assert.equal(opA.version, 4);
    assert.equal(opA.expires_in, 604800, '默认 device token TTL 应为 7 天（604800s）');
    assert.ok(typeof opA.device_id === 'string' && opA.device_id.startsWith('dev-'), `缺少 device_id: ${JSON.stringify(opA)}`);
    assert.equal(opA.token.length, 43, `256-bit base64url 无填充应为 43 字符，实得 ${opA.token.length}`);
    assert.notEqual(opA.token, opB.token, '两次配对必须生成不同随机 token');
    assert.notEqual(opA.token, deriveLegacy(ADMIN, 'app-operator-v1'));
    assert.notEqual(vw.token, deriveLegacy(ADMIN, 'app-viewer-v1'));

    // 正常路由仍 200，operator 禁用路线仍 403
    const opHealth = await call(port, '/api/health', { token: opA.token });
    assert.equal(opHealth.status, 200);
    assert.equal('legacyAppTokensActive' in opHealth.json, false);
    assert.equal((await call(port, '/api/board', { token: opA.token })).status, 200);

    const tid = '1'.repeat(32);
    assert.equal((await call(port, '/api/create', {
      token: opA.token,
      body: { task_id: tid, goal: 'sec01 create test', mode: 'agent', dispatch: 'auto' },
    })).status, 200);
    assert.equal((await call(port, '/api/say', {
      token: opA.token,
      body: { task_id: tid, text: 'sec01 say test' },
    })).status, 200);

    assert.equal((await call(port, '/api/prune', { token: opA.token, body: {} })).status, 403);
    assert.equal((await call(port, '/api/claim', { token: opA.token, body: { task_id: tid, machine: 'worker-1' } })).status, 403);
    assert.equal((await call(port, '/api/revoke', { token: opA.token, body: { device_id: opB.device_id } })).status, 403);

    assert.equal((await call(port, '/api/health', { token: vw.token })).status, 200);
    assert.equal((await call(port, '/api/board', { token: vw.token })).status, 200);
    assert.equal((await call(port, '/api/create', {
      token: vw.token,
      body: { task_id: '2'.repeat(32), goal: 'viewer forbidden' },
    })).status, 403);

    // 落盘 state.json 与进程输出不得含明文 token，只存 sha256 hash
    const stateRaw = fs.readFileSync(stateFile, 'utf8');
    for (const pair of [opA, opB, vw]) {
      assert.equal(stateRaw.includes(pair.token), false, 'state.json 不得出现任何明文 device token');
      assert.equal(handle.out.includes(pair.token), false, 'stdout 不得出现明文 device token');
      assert.equal(handle.err.includes(pair.token), false, 'stderr 不得出现明文 device token');
    }
    const state = JSON.parse(stateRaw);
    const rec = state.devices[opA.device_id];
    assert.ok(rec, 'state["devices"] 应记录设备条目');
    assert.equal(rec.device_id, opA.device_id);
    assert.equal(rec.role, 'operator');
    assert.equal(rec.token_hash, sha256Hex(opA.token));
    assert.ok(rec.created_at > 0 && rec.expires_at > rec.created_at && rec.last_seen >= rec.created_at);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-01：过期设备令牌在读 body 之前返回 401', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01-exp-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  // TTL=2：expires_at 由 int(now)+TTL 得出，TTL=1 时真实寿命是 (0,1]s，跨整秒就 401（竞态）。
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }), {
    GP_BOARD_DEVICE_TTL_SEC: '2',
  });
  try {
    await waitHealth(port, handle.child);
    const dev = await pairDevice(port, 'operator');
    assert.equal(dev.expires_in, 2);
    assert.equal((await call(port, '/api/board', { token: dev.token })).status, 200);

    await new Promise((r) => setTimeout(r, 2100));
    assert.equal((await call(port, '/api/board', { token: dev.token })).status, 401);

    // 错 Content-Type + 坏 JSON body：过期校验在读体之前，必须直接 401 而非 415/400
    const r = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': dev.token, 'Content-Type': 'text/plain' },
      body: '{bad-json',
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(r.status, 401);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-01：POST /api/revoke admin-only 单设备吊销生效（401）与伪造 device_id 拒绝（401/403）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01-revoke-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);
    const devA = await pairDevice(port, 'operator');
    const devB = await pairDevice(port, 'operator');

    // 伪造 x-board-device-id 头 -> 401；匹配自身 device_id -> 200
    assert.equal((await call(port, '/api/board', {
      token: devA.token,
      extraHeaders: { 'x-board-device-id': devB.device_id },
    })).status, 401);
    assert.equal((await call(port, '/api/board', {
      token: devA.token,
      extraHeaders: { 'x-board-device-id': 'dev-forged-xyz' },
    })).status, 401);
    assert.equal((await call(port, '/api/board', {
      token: devA.token,
      extraHeaders: { 'x-board-device-id': devA.device_id },
    })).status, 200);

    // body 里伪造 device_id -> 403
    assert.equal((await call(port, '/api/create', {
      token: devA.token,
      body: { task_id: '3'.repeat(32), goal: 'body forged dev', device_id: 'dev-forged-xyz' },
    })).status, 403);

    // /api/revoke 权限：无 token + 错体 -> 401；machine/operator -> 403
    const unauthRev = await fetch(`http://127.0.0.1:${port}/api/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{bad',
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(unauthRev.status, 401);
    assert.equal((await call(port, '/api/revoke', { token: worker1, body: { device_id: devA.device_id } })).status, 403);
    assert.equal((await call(port, '/api/revoke', { token: devB.token, body: { device_id: devA.device_id } })).status, 403);

    // admin 吊销 devA -> devA 立刻 401（含读体前校验），devB 保持 200
    const revOk = await call(port, '/api/revoke', { token: ADMIN, body: { device_id: devA.device_id } });
    assert.equal(revOk.status, 200, JSON.stringify(revOk.json));
    assert.equal(revOk.json.revoked, true);
    assert.equal((await call(port, '/api/board', { token: devA.token })).status, 401);
    const revPost = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': devA.token, 'Content-Type': 'text/plain' },
      body: '{bad-json',
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(revPost.status, 401);
    assert.equal((await call(port, '/api/board', { token: devB.token })).status, 200);

    // 再次吊销不存在的设备 -> 404
    assert.equal((await call(port, '/api/revoke', { token: ADMIN, body: { device_id: devA.device_id } })).status, 404);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-01：静态派生 token 默认关闭；设 GP_BOARD_LEGACY_APP_TOKENS=1 才放行且 doctor 标 deprecated', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01-legacy-'));
  const state1 = path.join(dir, 's1.json');
  const state2 = path.join(dir, 's2.json');
  const legacyOp = deriveLegacy(ADMIN, 'app-operator-v1');
  const legacyVw = deriveLegacy(ADMIN, 'app-viewer-v1');

  const origFetch = globalThis.fetch;
  const allowedPorts = new Set();
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    const u = new URL(rawUrl);
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && allowedPorts.has(Number(u.port))) {
      return origFetch(input, init);
    }
    if (u.protocol === 'https:' && u.hostname === 'api.github.com') {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`test fetch blocked unexpected url: ${u.origin}${u.pathname}`);
  };

  let dshState = '';
  let dshId = '';
  let prevState;
  let prevId;
  let h2 = null;
  let cleanup = () => {};
  try {
    const port1 = await freeSafePort();
    allowedPorts.add(port1);
    const h1 = startBoard(port1, state1, JSON.stringify({ admin: ADMIN }));
    try {
      await waitHealth(port1, h1.child);
      assert.equal((await call(port1, '/api/board', { token: legacyOp })).status, 401);
      assert.equal((await call(port1, '/api/board', { token: legacyVw })).status, 401);
      assert.equal((await call(port1, '/api/create', {
        token: legacyOp,
        body: { task_id: '4'.repeat(32), goal: 'should fail' },
      })).status, 401);
      const admH1 = await call(port1, '/api/health', { token: ADMIN });
      assert.equal(admH1.json.legacyAppTokensActive, false);
    } finally {
      await stopBoard(h1);
    }

    const port2 = await freeSafePort();
    allowedPorts.add(port2);
    h2 = startBoard(port2, state2, JSON.stringify({ admin: ADMIN }), {
      GP_BOARD_LEGACY_APP_TOKENS: '1',
    });
    dshState = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01-doc-state-'));
    dshId = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01-doc-id-'));
    prevState = process.env.DSH_TEAM_STATE_DIR;
    prevId = process.env.DSH_TEAM_IDENTITY_DIR;
    process.env.DSH_TEAM_STATE_DIR = dshState;
    process.env.DSH_TEAM_IDENTITY_DIR = dshId;

    await waitHealth(port2, h2.child);
    assert.equal((await call(port2, '/api/board', { token: legacyOp })).status, 200);
    assert.equal((await call(port2, '/api/board', { token: legacyVw })).status, 200);
    const admH2 = await call(port2, '/api/health', { token: ADMIN });
    assert.equal(admH2.json.legacyAppTokensActive, true);

    const routes = new Map();
    cleanup = applyHost({
      tools: { register: () => () => {} },
      webServer: {
        register: (rt) => { routes.set(rt.path, rt.handler); return () => {}; },
        getOrigin: () => 'http://127.0.0.1:9999',
      },
      get: () => null,
      effect: () => {},
      logger: { info() {}, warn() {}, error() {} },
    }, {
      boardUrl: `http://127.0.0.1:${port2}`,
      token: ADMIN,
      machine: 'host-sec01',
      autoDispatch: false,
      workerMode: 'off',
      timeoutMs: 2000,
      writeTimeoutMs: 2000,
      petImage: '',
      profileDir: dshState,
      rescueTaskExec: async () => ({ exists: false }),
    });

    const docHandler = routes.get('/api/board/ui/doctor');
    const docOut = await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(val);
      };
      const timer = setTimeout(() => finish(reject, new Error('doctor handler timed out after 15000ms')), 15000);
      timer.unref?.();
      const req = Readable.from([]);
      req.method = 'GET';
      req.url = '/api/board/ui/doctor';
      req.headers = { host: '127.0.0.1:2980' };
      const ret = docHandler(req, {
        status: 0,
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { finish(resolve, { status: this.status, body: String(buf || '') }); },
      });
      if (ret && typeof ret.catch === 'function') {
        ret.catch((err) => finish(reject, err));
      }
    });
    assert.equal(docOut.status, 200);
    const docJson = JSON.parse(docOut.body);
    const depCheck = (docJson.checks || []).find((c) => c.id === 'legacy-app-tokens-deprecated');
    assert.ok(depCheck, `doctor 应提示 deprecated：${JSON.stringify(docJson.checks)}`);
    assert.equal(depCheck.level, 'warn');
    assert.match(String(depCheck.message || ''), /deprecated/i);
  } finally {
    cleanup();
    if (h2) await stopBoard(h2);
    globalThis.fetch = origFetch;
    if (dshState) {
      if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR;
      else process.env.DSH_TEAM_STATE_DIR = prevState;
      if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR;
      else process.env.DSH_TEAM_IDENTITY_DIR = prevId;
      fs.rmSync(dshState, { recursive: true, force: true });
    }
    if (dshId) fs.rmSync(dshId, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-01b：admin 被移除或设备记录缺 admin_fp 时 fail-closed（变异 M5 回归）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01b-failclosed-'));
  try {
    // 场景 A：正常配对后从 state 删掉 admin_fp（旧版/坏记录）→ 仍必须 401
    const stateA = path.join(dir, 'a.json');
    const portA = await freeSafePort();
    const hA = startBoard(portA, stateA, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
    let devA;
    try {
      await waitHealth(portA, hA.child);
      devA = await pairDevice(portA, 'operator');
      assert.equal((await call(portA, '/api/board', { token: devA.token })).status, 200);
    } finally {
      await stopBoard(hA);
    }
    const st = JSON.parse(fs.readFileSync(stateA, 'utf8'));
    delete st.devices[devA.device_id].admin_fp;
    fs.writeFileSync(stateA, JSON.stringify(st));
    const portB = await freeSafePort();
    const hB = startBoard(portB, stateA, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
    try {
      await waitHealth(portB, hB.child);
      assert.equal((await call(portB, '/api/board', { token: devA.token })).status, 401, '缺 admin_fp 必须 fail-closed');
      assert.equal((await call(portB, '/api/board', { token: worker1 })).status, 200, 'machine token 不受影响');
    } finally {
      await stopBoard(hB);
    }

    // 场景 B：配好设备后重启，token map 里没有 admin（admin 被移除）→ 设备必须 401
    const stateB = path.join(dir, 'b.json');
    const portC = await freeSafePort();
    const hC = startBoard(portC, stateB, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
    let devB;
    try {
      await waitHealth(portC, hC.child);
      devB = await pairDevice(portC, 'operator');
    } finally {
      await stopBoard(hC);
    }
    const portD = await freeSafePort();
    const hD = startBoard(portD, stateB, JSON.stringify({ 'worker-1': worker1 }));
    try {
      await waitHealth(portD, hD.child);
      assert.equal((await call(portD, '/api/board', { token: devB.token })).status, 401, 'admin 移除后设备必须 fail-closed');
      assert.equal((await call(portD, '/api/board', { token: worker1 })).status, 200, 'machine token 不受影响');
    } finally {
      await stopBoard(hD);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-01b：state.devices 为 list 时 /api/revoke 不 500（404 自愈回归）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec01b-revoke-list-'));
  const stateFile = path.join(dir, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ updated: Math.floor(Date.now() / 1000), devices: [1] }));
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-1': worker1 }));
  try {
    await waitHealth(port, handle.child);
    const r = await call(port, '/api/revoke', { token: ADMIN, body: { device_id: 'dev-not-exist' } });
    assert.equal(r.status, 404, JSON.stringify(r.json));
    assert.equal(r.json.error, 'device-not-found');
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
