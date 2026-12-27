// v2104-issue10-host-dispatch-cleanup.test.mjs —— Issue #10-2 / #10-4：
// Host 已不再自动派工（v2.9.5 移除 remote-agent），也不再存在 owner/observer 调度角色。
// 本文件锁住四件事：
//   1) 旧 profile 的 autoDispatch / dispatchRole（含 team 存档 config.json 里的旧键）仍能加载不崩；
//   2) doctor 的 role 固定为 worker-pull，不再把旧 dispatchRole 当真；
//   3) doctor 明确点名「在线但仍是旧协议（无 lease_epoch fencing 能力）」的 Worker；
//   4) 新协议 Worker / 仅 Host 机器 / 离线旧 Worker 不误报。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v2104-host-cleanup-'));
process.env.DSH_TEAM_STATE_DIR = STATE_DIR;
const IDENTITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v2104-host-id-'));
process.env.DSH_TEAM_IDENTITY_DIR = IDENTITY_DIR;
const TEMP_DIRS = [STATE_DIR, IDENTITY_DIR];
const CONFIG_FILE = path.join(STATE_DIR, 'config.json');

function stubFetch(machines) {
  const original = globalThis.fetch;
  const body = JSON.stringify({ ok: true, machines, tasks: {}, counts: {}, updated: Math.floor(Date.now() / 1000) });
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => body });
  return () => { globalThis.fetch = original; };
}

function makeCtx() {
  const routes = new Map();
  const ctx = {
    tools: { register: () => () => {} },
    webServer: {
      register: (route) => { routes.set(route.path, route.handler); return () => {}; },
      getOrigin: () => 'http://127.0.0.1:9999',
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  return { routes, ctx };
}

async function readDoctor(handler) {
  const out = await new Promise((resolve) => {
    const req = Readable.from([]);
    req.method = 'GET';
    req.url = '/api/board/ui/doctor';
    req.headers = { host: '127.0.0.1:2980' };
    const res = {
      status: 0,
      writeHead(code) { this.status = code; return this; },
      setHeader() { return this; },
      end(buf) { resolve({ status: this.status, body: String(buf || '') }); },
    };
    handler(req, res);
  });
  assert.equal(out.status, 200);
  return JSON.parse(out.body);
}

function baseConfig(extra) {
  return Object.assign({
    boardUrl: 'http://127.0.0.1:1',
    machine: 'host-alpha',
    token: 'fixture-token',
    timeoutMs: 300,
    writeTimeoutMs: 300,
    petImage: '',
    rescueTaskExec: async () => ({ exists: false }),
  }, extra || {});
}

async function withDoctor(machines, config, fn) {
  const restore = stubFetch(machines);
  const { routes, ctx } = makeCtx();
  const cleanup = apply(ctx, config);
  await new Promise((r) => setTimeout(r, 80));
  try {
    const handler = routes.get('/api/board/ui/doctor');
    assert.ok(handler, 'doctor 路由未注册');
    const json = await readDoctor(handler);
    await fn(json);
  } finally {
    cleanup();
    restore();
    await new Promise((r) => setTimeout(r, 40));
  }
}

function legacyWorker(alias, online = true) {
  return { online, last_seen: Math.floor(Date.now() / 1000), status: online ? 'idle' : 'offline', caps: { workerMode: 'on', alias, version: '2.10.3', protocol: undefined, fencing: undefined } };
}

test('旧 profile 带 autoDispatch=true / dispatchRole=observer：兼容加载不崩，doctor role=worker-pull', async () => {
  await withDoctor({}, baseConfig({ autoDispatch: true, dispatchRole: 'observer' }), async (json) => {
    assert.ok(Array.isArray(json.checks), 'doctor 应返回完整 checks');
    assert.equal((json.checks || []).filter((c) => c.level === 'error' && /dispatch|autoDispatch/i.test(JSON.stringify(c))).length, 0,
      '旧配置键不应产生派工类错误：' + JSON.stringify(json.checks || []));
    assert.equal(json.role, 'worker-pull', '旧 dispatchRole 不再生效');
  });
});

test('team 存档 config.json 里的旧键 dispatchRole / autoDispatch 被忽略且不影响加载', async () => {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({ dispatchRole: 'observer', autoDispatch: false, machineAlias: 'AliasFromSaved' }));
  try {
    await withDoctor({}, baseConfig(), async (json) => {
      assert.ok(Array.isArray(json.checks), 'doctor 应返回完整 checks');
      assert.equal(json.role, 'worker-pull');
      assert.equal(json.configSource, 'saved');
    });
  } finally {
    try { fs.rmSync(CONFIG_FILE, { force: true }); } catch { /* ignore */ }
  }
});

test('doctor 点名旧协议 Worker（未上报 fencing），给出滚动升级与严格模式指引', async () => {
  const machines = {
    'legacy-rig': { online: true, last_seen: Math.floor(Date.now() / 1000), status: 'idle', caps: { workerMode: 'on', alias: 'OldRigAlias', version: '2.10.3' } },
    'fenced-rig': { online: true, last_seen: Math.floor(Date.now() / 1000), status: 'idle', caps: { workerMode: 'on', alias: 'NewRigAlias', version: '2.10.4', protocol: 2, fencing: true } },
  };
  await withDoctor(machines, baseConfig(), async (json) => {
    const legacy = (json.checks || []).filter((c) => c.id === 'worker-legacy-protocol');
    assert.equal(legacy.length, 1, '应有一条旧协议 Worker 告警：' + JSON.stringify(json.checks || []));
    assert.equal(legacy[0].level, 'warn');
    assert.ok(legacy[0].message.includes('OldRigAlias'), '应点名旧协议机器：' + legacy[0].message);
    assert.ok(!legacy[0].message.includes('NewRigAlias'), '新协议 Worker 不应被点名：' + legacy[0].message);
    assert.ok(/fencing/.test(legacy[0].message));
    assert.ok(/升级/.test(legacy[0].hint) && /allowLegacyWorkers|GP_BOARD_ALLOW_LEGACY_WORKERS/.test(legacy[0].hint));
  });
});

test('新协议 Worker / 仅 Host 机器 / 离线旧 Worker 不触发旧协议告警', async () => {
  const machines = {
    'fenced-rig': { online: true, last_seen: Math.floor(Date.now() / 1000), status: 'idle', caps: { workerMode: 'on', alias: 'NewRigAlias', protocol: 2, fencing: true } },
    'host-only': { online: true, last_seen: Math.floor(Date.now() / 1000), status: 'idle', caps: { workerMode: 'off', alias: 'HostOnly' } },
    'offline-old': legacyWorker('OfflineOld', false),
  };
  await withDoctor(machines, baseConfig(), async (json) => {
    const legacy = (json.checks || []).filter((c) => c.id === 'worker-legacy-protocol');
    assert.equal(legacy.length, 0, '不应误报：' + JSON.stringify(legacy));
  });
});

test.after(() => {
  for (const d of TEMP_DIRS) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
