// doctor-hub-nodes.test.mjs —— v2.9.5：remote-agent hub 已移除，doctor 不再探测 /api/remote-agent/ui/nodes。
//
// 四条断言：
//   1) getOrigin 正常时：doctor 绝不请求 /api/remote-agent/ui/*，且 checks 里没有任何 hub-nodes 项；
//   2) getOrigin 一直抛错时：doctor 仍返回 200、不请求 /api/remote-agent/ui/*、没有任何 hub-nodes 告警；
//   3) cordis.patch.yml 的 mtime 晚于本进程启动 ⇒ config-restart-pending 给 warn；
//   4) 没有 cordis.patch.yml ⇒ 不报 config-restart-pending。
//
// 不联网：fetch 被替换成假实现，boardUrl 指向不可达端口；state/identity 目录隔离到临时目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doctor-hub-'));
process.env.DSH_TEAM_STATE_DIR = STATE_DIR;
const IDENTITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doctor-hub-id-'));
process.env.DSH_TEAM_IDENTITY_DIR = IDENTITY_DIR;

const TEMP_DIRS = [STATE_DIR, IDENTITY_DIR];

/** 假 fetch：记录请求 URL，并回最小板子快照。 */
function stubFetch() {
  const original = globalThis.fetch;
  const urls = [];
  const body = JSON.stringify({
    ok: true,
    machines: {},
    tasks: {},
    counts: {},
  });
  globalThis.fetch = async (u) => {
    urls.push(String(u));
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => body,
    };
  };
  return {
    urls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function makeCtx(getOrigin) {
  const routes = new Map();
  const ctx = {
    tools: { register: () => () => {} },
    webServer: {
      register: (route) => {
        routes.set(route.path, route.handler);
        return () => {};
      },
      getOrigin,
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  return { routes, ctx };
}

/** 调 doctor handler，拿解析后的 JSON。 */
async function readDoctor(handler) {
  const out = await new Promise((resolve) => {
    const req = Readable.from([]);
    req.method = 'GET';
    req.url = '/api/board/ui/doctor';
    req.headers = { host: '127.0.0.1:2980' };
    const res = {
      status: 0,
      writeHead(code) {
        this.status = code;
        return this;
      },
      setHeader() {
        return this;
      },
      end(buf) {
        resolve({ status: this.status, body: String(buf || '') });
      },
    };
    handler(req, res);
  });
  assert.equal(out.status, 200, 'doctor 应返回 200，实际 ' + out.status + ' body=' + out.body.slice(0, 120));
  return JSON.parse(out.body);
}

function baseConfig(extra) {
  return Object.assign(
    {
      boardUrl: 'http://127.0.0.1:1',
      machine: 'doc-hub-test',
      token: 'x',
      timeoutMs: 300,
      writeTimeoutMs: 300,
      autoDispatch: false,
      petImage: '',
      rescueTaskExec: async () => ({ exists: false }),
    },
    extra || {},
  );
}

test('doctor 不再探测 /api/remote-agent/ui/nodes，也不输出 hub-nodes 检查项', async () => {
  const sf = stubFetch();
  const { routes, ctx } = makeCtx(() => 'http://127.0.0.1:9999');
  const cleanup = apply(ctx, baseConfig());
  await new Promise((r) => setTimeout(r, 80));
  try {
    const handler = routes.get('/api/board/ui/doctor');
    assert.ok(handler, 'doctor 路由未注册');
    const json = await readDoctor(handler);
    const hub = (json.checks || []).filter((c) => c.id === 'hub-nodes');
    assert.equal(hub.length, 0, '不应再输出 hub-nodes 检查项：' + JSON.stringify(hub));
    const raCalls = sf.urls.filter((u) => u.includes('/api/remote-agent/'));
    assert.equal(raCalls.length, 0, '不应请求 /api/remote-agent/*：' + JSON.stringify(raCalls));
  } finally {
    cleanup();
    sf.restore();
    await new Promise((r) => setTimeout(r, 50));
  }
});

test('getOrigin 一直不可用 ⇒ doctor 仍正常返回且无 hub-nodes 误报', async () => {
  const sf = stubFetch();
  const { routes, ctx } = makeCtx(() => {
    throw new Error('webServer 还没 listen');
  });
  const cleanup = apply(ctx, baseConfig());
  await new Promise((r) => setTimeout(r, 80));
  try {
    const handler = routes.get('/api/board/ui/doctor');
    assert.ok(handler, 'doctor 路由未注册');
    const json = await readDoctor(handler);
    const hub = (json.checks || []).filter((c) => c.id === 'hub-nodes');
    assert.equal(hub.length, 0, '不应出现 hub-nodes：' + JSON.stringify(hub));
    const raCalls = sf.urls.filter((u) => u.includes('/api/remote-agent/'));
    assert.equal(raCalls.length, 0, '不应请求 /api/remote-agent/*：' + JSON.stringify(raCalls));
  } finally {
    cleanup();
    sf.restore();
    await new Promise((r) => setTimeout(r, 50));
  }
});

test('cordis.patch.yml 比进程启动还新 ⇒ config-restart-pending 给 warn', async () => {
  const sf = stubFetch();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doctor-profile-'));
  TEMP_DIRS.push(profileDir);
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  fs.writeFileSync(patchFile, '- id: team\n');
  const future = new Date(Date.now() + 60 * 1000);
  fs.utimesSync(patchFile, future, future);

  const { routes, ctx } = makeCtx(() => 'http://127.0.0.1:9999');
  const cleanup = apply(ctx, baseConfig({ profileDir }));
  await new Promise((r) => setTimeout(r, 120));
  try {
    const handler = routes.get('/api/board/ui/doctor');
    assert.ok(handler, 'doctor 路由未注册');
    const json = await readDoctor(handler);
    const pending = (json.checks || []).filter((c) => c.id === 'config-restart-pending');
    assert.equal(pending.length, 1, '应有一条 config-restart-pending：' + JSON.stringify(pending));
    assert.equal(pending[0].level, 'warn', 'config-restart-pending 应为 warn：' + JSON.stringify(pending[0]));
    assert.ok(/重启/.test(String(pending[0].hint || '')), 'hint 应提示重启 DSH：' + String(pending[0].hint || ''));
  } finally {
    cleanup();
    sf.restore();
    await new Promise((r) => setTimeout(r, 50));
  }
});

test('没有 cordis.patch.yml ⇒ 不报 config-restart-pending', async () => {
  const sf = stubFetch();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doctor-profile-empty-'));
  TEMP_DIRS.push(profileDir);
  const { routes, ctx } = makeCtx(() => 'http://127.0.0.1:9999');
  const cleanup = apply(ctx, baseConfig({ profileDir }));
  await new Promise((r) => setTimeout(r, 120));
  try {
    const handler = routes.get('/api/board/ui/doctor');
    assert.ok(handler, 'doctor 路由未注册');
    const json = await readDoctor(handler);
    const pending = (json.checks || []).filter((c) => c.id === 'config-restart-pending');
    assert.equal(pending.length, 0, '没有 patch 文件时不应误报：' + JSON.stringify(pending));
  } finally {
    cleanup();
    sf.restore();
    await new Promise((r) => setTimeout(r, 50));
  }
});

process.on('exit', () => {
  for (const d of TEMP_DIRS) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响结论 */
    }
  }
});