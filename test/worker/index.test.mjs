// apply() 的工具面：宿主层给全部工具，agent 会话只给 worker_status，并用 tools.restrict 遮掉
// worker_control（第三遍审计 P1-NEW：DSH 的工具注册是全局层可继承，只「少注册」遮不住）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { apply as applyHost } from '../../lib/index.js';
import { apply, WORKER_SESSION_DENY } from '../../lib/worker/index.js';
import { listenSafe } from './safe-port.mjs';
import { pathToFileURL } from 'node:url';
import { createDshAgentHost } from '../../lib/worker/agent-runner.js';

function makeCtx() {
  const handlers = {};
  const registered = [];
  const defs = {};
  // v2.9.2：worker 的 agent/created 现在优先挂 root；假 ctx 也必须带 root 符号，
  // 否则会被「非 root → restrict 不可确认 → drain」的 fail-safe 判成 broken。
  const root = {
    on(event, handler) {
      handlers[event] = handler;
      return () => {
        delete handlers[event];
      };
    },
  };
  const ctx = {
    [Symbol.for('cordis.root')]: root,
    tools: {
      register(def) {
        registered.push(def.name);
        defs[def.name] = def;
        return () => {};
      },
    },
    on(event, handler) {
      handlers[event] = handler;
      return () => {
        delete handlers[event];
      };
    },
    effect() {},
  };
  return { ctx, handlers, registered, defs };
}

function makeAgentCtx(opts = {}) {
  const registered = [];
  const restricts = [];
  const actx = {
    tools: {
      register(def) {
        registered.push(def.name);
        return () => {};
      },
    },
  };
  if (opts.withRestrict !== false) {
    actx.tools.restrict = (filter) => {
      restricts.push(filter);
      return () => {};
    };
  }
  return { actx, registered, restricts };
}

const CONFIG = {
  machine: 'worker-3',
  workerMode: 'off',
  worker: { workerMode: 'off', stateDir: path.join(os.tmpdir(), 'dsh-worker-apply-test') },
};

test('apply：宿主层注册全部工具，agent 会话只注册 worker_status 并 restrict 掉 worker_control', () => {
  const { ctx, handlers, registered } = makeCtx();
  apply(ctx, CONFIG);
  assert.ok(registered.includes('worker_status'));
  assert.ok(registered.includes('worker_control'));

  const { actx, registered: agentTools, restricts } = makeAgentCtx();
  assert.equal(typeof handlers['agent/created'], 'function');
  handlers['agent/created']({ agent: { id: 'worker-abc', ctx: actx } });

  assert.deepEqual(agentTools, ['worker_status']);
  assert.equal(restricts.length, 1);
  assert.deepEqual(restricts[0], { deny: WORKER_SESSION_DENY });
});

test('apply：没有 tools.restrict 时抛错否决创建（0.4 veto）、停主循环，并在 status 里如实报 agentRestrictBroken', async () => {
  const { ctx, handlers, defs } = makeCtx();
  apply(ctx, CONFIG);
  const { actx, registered, restricts } = makeAgentCtx({ withRestrict: false });
  assert.throws(
    () => handlers['agent/created']({ agent: { id: 'worker-def', ctx: actx } }),
    (err) => err && err.code === 'WORKER_TOOL_RESTRICT_FAILED' && /拒绝创建（fail-closed）/.test(err.message),
    'restrict 不可用时必须抛错让 DSH 0.4.0 announce 否决创建，不能只 cancel 后返回成功',
  );
  assert.deepEqual(registered, ['worker_status']);
  assert.equal(restricts.length, 0);
  const status = await defs.worker_status.execute({});
  assert.equal(status.agentRestrictBroken, true, 'restrict 不可用必须置 agentRestrictBroken');
  assert.ok(status.agentRestrictFailures >= 1);
  for (const action of ['tick', 'drain', 'resume', 'approve', 'revoke', 'orphans']) {
    const r = await defs.worker_control.execute({ action });
    assert.equal(r.ok, false, `restrictBroken 时 ${action} 必须被拒绝`);
    assert.equal(r.error, 'agent-restrict-broken');
  }
});

test('apply：DSH 0.4.0 restrict 不可用或缺少 actx.tools 时，两分支都抛错否决创建且 cancel 带合法 cause {kind:"user"}', () => {
  const { ctx, handlers } = makeCtx();
  apply(ctx, CONFIG);
  const noRestrict = makeAgentCtx({ withRestrict: false });
  const cancelledA = [];
  assert.throws(
    () =>
    handlers['agent/created']({
      agent: {
        id: 'worker-cause-no-restrict',
        ctx: noRestrict.actx,
        cancel: (...args) => cancelledA.push(args),
      },
    }),
    (err) => err && err.code === 'WORKER_TOOL_RESTRICT_FAILED',
    'restrict 不可用分支必须抛错否决创建',
  );
  assert.deepEqual(cancelledA, [[{ kind: 'user' }]], 'restrict 失败时必须带 cause 取消');

  const cancelledB = [];
  assert.throws(
    () =>
    handlers['agent/created']({
      agent: {
        id: 'worker-cause-no-tools',
        ctx: {},
        cancel: (...args) => cancelledB.push(args),
      },
    }),
    (err) => err && err.code === 'WORKER_TOOL_RESTRICT_FAILED',
    '缺少 actx.tools 分支必须抛错否决创建',
  );
  assert.deepEqual(cancelledB, [[{ kind: 'user' }]], '缺少 actx.tools 时必须带 cause 取消');
});

test('apply：同一个 agent 只处理一次（ported 去重）', () => {
  const { ctx, handlers } = makeCtx();
  apply(ctx, CONFIG);
  const first = makeAgentCtx();
  const event = { agent: { id: 'worker-dup', ctx: first.actx } };
  handlers['agent/created'](event);
  handlers['agent/created'](event);
  assert.equal(first.restricts.length, 1);
});

test('apply：agent 层拿到的工具名集合恰为只读的 worker_status', () => {
  const { ctx, handlers } = makeCtx();
  apply(ctx, CONFIG);
  const { actx, registered, restricts } = makeAgentCtx();
  handlers['agent/created']({ agent: { id: 'worker-x', ctx: actx } });
  assert.deepEqual(registered, ['worker_status']);
  assert.equal(registered.includes('worker_control'), false);
  assert.deepEqual(restricts, [{ deny: WORKER_SESSION_DENY }]);
});

// P1-2（DSH 0.4.0 行为回归）：dsh-tools 的 restrict({deny}) 只过滤继承层，agent 自己 ctx 上
// 注册的 own 层工具无条件可见。宿主半边此前把 14 个 board_* 全量注册进 worker-* 的 own 层，
// 于是 9 个写工具绕过 WORKER_SESSION_DENY。下面用与真实实现同构的 own/inherited 视图模型，
// 同时驱动宿主半边与 worker 半边的 agent/created 监听器验证最终模型可见工具面。
test('P1-2/DSH 0.4.0：worker 会话 own 层不再注册 board_*，restrict 后继承层写工具全部不可见；操作员会话不受影响', () => {
  const hostGlobals = [];
  const hostHandlers = {};
  const hostCtx = {
    tools: { register: (def) => { hostGlobals.push(def.name); return () => {}; } },
    webServer: { register: () => () => {}, getOrigin: () => 'http://127.0.0.1:9999' },
    get: () => null,
    on(event, handler) { if (!(event in hostHandlers)) hostHandlers[event] = handler; return () => {}; },
    effect: () => {},
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  const cleanup = applyHost(hostCtx, {
    boardUrl: 'http://127.0.0.1:1', machine: 'p12-host', token: 'x', timeoutMs: 200, writeTimeoutMs: 200,
    autoDispatch: false, workerMode: 'off', petImage: '',
  });
  try {
    const hostCreated = hostHandlers['agent/created'];
    assert.equal(typeof hostCreated, 'function', '宿主半边必须订阅 agent/created');
    assert.ok(hostGlobals.includes('board_dispatch') && hostGlobals.includes('board_done'), '全局层仍应注册 board_* 供普通会话继承');

    // worker 半边（真实 apply）与宿主半边共用同一个 fake actx；0.4 restrict 只记录 deny。
    const { ctx: wctx, handlers: wh } = makeCtx();
    apply(wctx, CONFIG);
    const workerCreated = wh['agent/created'];
    assert.equal(typeof workerCreated, 'function');
    const own = [];
    const restricts = [];
    const agent = {
      id: 'worker-p12-abc123',
      cancel() {},
      ctx: { tools: {
        register(def) { own.push(def.name); return () => {}; },
        restrict(filter) { restricts.push(filter); return () => {}; },
      } },
    };
    const event = { agent };
    hostCreated(event);
    workerCreated(event);
    assert.deepEqual(restricts, [{ deny: WORKER_SESSION_DENY }]);
    assert.equal(own.some((n) => n.startsWith('board_')), false, 'worker 的 own 层不得注册任何 board_*：' + own.join(','));
    assert.ok(own.includes('worker_status') && own.includes('sh_read') && own.includes('sh_list'), '只读工具应就位：' + own.join(','));
    // DSH 0.4.0 可见面 = 继承层（经 restrict 过滤）∪ own 层（豁免）。继承层以宿主全局注册为准，
    // 外加 worker 插件在同级全局层注册的 worker_status/worker_control。
    const inherited = [...new Set([...hostGlobals, 'worker_status', 'worker_control'])]
      .filter((name) => !WORKER_SESSION_DENY.includes(name));
    const visible = new Set([...inherited, ...own]);
    for (const denied of WORKER_SESSION_DENY) {
      assert.equal(visible.has(denied), false, `worker 会话不得看见/调用被 deny 的工具 ${denied}（own 或继承层泄漏）`);
    }
    for (const allowed of ['worker_status', 'board_status', 'board_list', 'sh_read', 'sh_list']) {
      assert.ok(visible.has(allowed), `只读工具 ${allowed} 应保持可用`);
    }

    // 主 host / 操作员自己的会话仍须拿到 own 层全量 board_* 与可写 shell（不受 worker 修复影响）。
    const operator = { id: 'sess-operator-1', ctx: { tools: { register(def) { own.push('op:' + def.name); return () => {}; } } } };
    hostCreated({ agent: operator });
    for (const name of ['board_status', 'board_dispatch', 'board_done', 'sh_run', 'sh_write']) {
      assert.ok(own.includes('op:' + name), `操作员会话 own 层应注册 ${name}`);
    }
  } finally {
    try { cleanup(); } catch { /* ignore */ }
  }
});

test('apply：非 worker 会话（操作员自己/子 agent）不注册、不 restrict', () => {
  const { ctx, handlers } = makeCtx();
  apply(ctx, CONFIG);
  for (const id of ['sess-operator-1', 'subagent-xyz', 'agent-42']) {
    const agent = makeAgentCtx();
    handlers['agent/created']({ agent: { id, ctx: agent.actx } });
    assert.deepEqual(agent.registered, [], `${id} 不该注册工具`);
    assert.deepEqual(agent.restricts, [], `${id} 不该被 restrict（否则没人能批审批）`);
  }
});

test('apply：restrict 首次抛错会当场重试一次（DSH 只发一次 agent/created）', () => {
  const { ctx, handlers } = makeCtx();
  apply(ctx, CONFIG);
  let attempts = 0;
  const agent = makeAgentCtx();
  agent.actx.tools.restrict = () => {
    attempts += 1;
    if (attempts === 1) throw new Error('unknown global tool: worker_control');
    return () => {};
  };
  const event = { agent: { id: 'worker-retry', ctx: agent.actx } };
  assert.doesNotThrow(() => handlers['agent/created'](event));
  assert.equal(attempts, 2, '首个失败后应立刻重试一次');
  // 重试成功后已 ported.add，再投同一事件不再处理
  assert.doesNotThrow(() => handlers['agent/created'](event));
  assert.equal(attempts, 2);
});

test('apply：restrict 连续两次失败 → 抛错否决创建，不标记已处理（status 计数 +1，可再次重试）', () => {
  const { ctx, handlers } = makeCtx();
  apply(ctx, CONFIG);
  let attempts = 0;
  const agent = makeAgentCtx();
  agent.actx.tools.restrict = () => {
    attempts += 1;
    throw new Error('unknown global tool: worker_control');
  };
  const event = { agent: { id: 'worker-fail', ctx: agent.actx } };
  assert.throws(() => handlers['agent/created'](event), (err) => err && err.code === 'WORKER_TOOL_RESTRICT_FAILED');
  assert.equal(attempts, 2, '失败后立刻重试一次');
  // 两次都失败 => 没有 ported.add，再投同一事件还会再试
  assert.throws(() => handlers['agent/created'](event), (err) => err && err.code === 'WORKER_TOOL_RESTRICT_FAILED');
  assert.equal(attempts, 4);
});

test('apply：有 actx.effect 时 lift 挂到会话 ctx，不进全局 disposers', () => {
  const disposers = [];
  const effects = [];
  const lift = () => disposers.push('lift-called');
  const agent = makeAgentCtx();
  agent.actx.effect = (cb) => {
    effects.push(cb);
  };
  agent.actx.tools.restrict = () => lift;
  const { ctx, handlers } = makeCtx();
  apply(ctx, CONFIG);
  handlers['agent/created']({ agent: { id: 'worker-eff', ctx: agent.actx } });
  assert.equal(effects.length, 1, '应当用 actx.effect 托管 lift');
  assert.equal(typeof effects[0](), 'function');
});
// v2.6.28（安全审计 C-18）：approve 动作不校验任务是否 agent 模式/已终态。
// 补两条校验：mode 必须是 agent，status 必须是 queued。
test('apply：worker_control approve 非 agent 模式任务 → 拒绝', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tasks: { t1: { id: 't1', mode: 'exec', status: 'queued', goal: 'do something' } } }));
  });
  await listenSafe(server);
  const port = server.address().port;
  try {
    const { ctx, defs } = makeCtx();
    apply(ctx, {
      machine: 'worker-3',
      workerMode: 'off',
      boardUrl: `http://127.0.0.1:${port}`,
      agentEnabled: true,
      agentPreset: 'default',
      agentCwdRoot: os.homedir(),
      stateDir: path.join(os.tmpdir(), 'dsh-c18-test'),
    });
    const wc = defs['worker_control'];
    const r = await wc.execute({ action: 'approve', taskId: 't1' });
    assert.equal(r.ok, false);
    assert.match(r.error, /不是 agent 模式/);
  } finally {
    server.close();
  }
});

test('apply：worker_control approve 非 queued 状态任务 → 拒绝', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tasks: { t1: { id: 't1', mode: 'agent', status: 'done', goal: 'do something' } } }));
  });
  await listenSafe(server);
  const port = server.address().port;
  try {
    const { ctx, defs } = makeCtx();
    apply(ctx, {
      machine: 'worker-3',
      workerMode: 'off',
      boardUrl: `http://127.0.0.1:${port}`,
      agentEnabled: true,
      agentPreset: 'default',
      agentCwdRoot: os.homedir(),
      stateDir: path.join(os.tmpdir(), 'dsh-c18-test2'),
    });
    const wc = defs['worker_control'];
    const r = await wc.execute({ action: 'approve', taskId: 't1' });
    assert.equal(r.ok, false);
    assert.match(r.error, /已不是 queued 或 blocked/);
  } finally {
    server.close();
  }
});

async function runDoctorWithConfig(extraConfig = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-idx-doc-state-'));
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-idx-doc-id-'));
  const prevState = process.env.DSH_TEAM_STATE_DIR;
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR;
  process.env.DSH_TEAM_STATE_DIR = stateDir;
  process.env.DSH_TEAM_IDENTITY_DIR = idDir;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify({
      ok: true,
      nodes: [{ nodeId: 'w1', url: 'http://127.0.0.1:19387' }],
      machines: {},
      tasks: {},
      counts: {},
    }),
  });
  const routes = new Map();
  const hostCtx = {
    tools: { register: () => () => {} },
    webServer: {
      register: (route) => {
        routes.set(route.path, route.handler);
        return () => {};
      },
      getOrigin: () => 'http://127.0.0.1:9999',
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  const cleanup = applyHost(hostCtx, {
    boardUrl: 'http://127.0.0.1:1',
    machine: 'doc-preset-test',
    token: 'x',
    timeoutMs: 200,
    writeTimeoutMs: 200,
    autoDispatch: false,
    petImage: '',
    rescueTaskExec: async () => ({ exists: false }),
    ...extraConfig,
  });
  try {
    const handler = routes.get('/api/board/ui/doctor');
    assert.ok(handler, 'doctor 路由未注册');
    const out = await new Promise((resolve) => {
      const req = Readable.from([]);
      req.method = 'GET';
      req.url = '/api/board/ui/doctor';
      req.headers = { host: '127.0.0.1:2980' };
      handler(req, {
        status: 0,
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { resolve({ status: this.status, body: String(buf || '') }); },
      });
    });
    assert.equal(out.status, 200);
    return JSON.parse(out.body);
  } finally {
    cleanup();
    globalThis.fetch = origFetch;
    if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR;
    else process.env.DSH_TEAM_STATE_DIR = prevState;
    if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR;
    else process.env.DSH_TEAM_IDENTITY_DIR = prevId;
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(idDir, { recursive: true, force: true });
  }
}

test('v2.8.27: doctor 在 agentEnabled 且 agentPreset 不在默认白名单时输出 preset-not-allowlisted error', async () => {
  const json = await runDoctorWithConfig({
    worker: { agentEnabled: true, agentPreset: 'studio' },
  });
  const hit = (json.checks || []).find((c) => c.id === 'preset-not-allowlisted');
  assert.ok(hit, '应输出 preset-not-allowlisted 检查项：' + JSON.stringify(json.checks));
  assert.equal(hit.level, 'error');
  assert.match(String(hit.message || ''), /studio/);
  assert.match(String(hit.message || ''), /standard/);
  assert.match(String(hit.hint || ''), /agentTools\.allowedPresets/);
});

test('v2.8.27: doctor 对自动迁移的 legacy agentPreset default 不误报 preset-not-allowlisted', async () => {
  const json = await runDoctorWithConfig({
    worker: { agentEnabled: true, agentPreset: 'default' },
  });
  const hits = (json.checks || []).filter((c) => c.id === 'preset-not-allowlisted');
  assert.equal(hits.length, 0, 'legacy default 自动迁移为 standard 后不应误报：' + JSON.stringify(hits));
});

const ROOT_SYMBOL = Symbol.for('cordis.root');
const CACHE_VERSION = '2.9.2-1';

function hasRealPkgs(dir) {
  return ['cordis', 'dsh-scope', 'cosmokit'].every((name) =>
    fs.existsSync(path.join(dir, '@deepseek-ai', name, 'lib', 'index.js')),
  );
}

/** 从 Electron asar 里抽出 cordis/dsh-scope/cosmokit（只需 lib/index.js + package.json）。 */
function extractFromAsar(asarPath) {
  const stat = fs.statSync(asarPath);
  const cacheDir = path.join(os.tmpdir(), `dsh-${CACHE_VERSION}-cordis-${stat.size}-${Math.floor(stat.mtimeMs)}`);
  const modulesDir = path.join(cacheDir, 'node_modules');
  if (hasRealPkgs(modulesDir)) return modulesDir;

  const fd = fs.openSync(asarPath, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const jsonLen = head.readUInt32LE(12);
    const headerBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, headerBuf, 0, jsonLen, 16);
    const header = JSON.parse(headerBuf.toString('utf8'));
    const rawBase = 16 + jsonLen;
    const base = rawBase + ((4 - (rawBase % 4)) % 4);
    const wanted = ['cordis', 'dsh-scope', 'cosmokit'].map((n) => `dsh/node_modules/@deepseek-ai/${n}/`);
    const files = [];
    const walk = (node, prefix) => {
      if (!node || typeof node !== 'object') return;
      if (node.files) {
        for (const [name, child] of Object.entries(node.files)) walk(child, prefix ? prefix + '/' + name : name);
        return;
      }
      if (!prefix || !node.size || node.unpacked) return;
      if (!wanted.some((p) => prefix.startsWith(p))) return;
      if (!/\.(js|mjs|cjs|json)$/.test(prefix)) return;
      files.push({ p: prefix, size: Number(node.size), offset: Number(node.offset) });
    };
    walk(header, '');
    if (!files.length) throw new Error('asar 里没找到 @deepseek-ai/cordis 等包');
    for (const f of files) {
      if (f.size > 4 * 1024 * 1024) continue;
      const buf = Buffer.alloc(f.size);
      fs.readSync(fd, buf, 0, f.size, base + f.offset);
      const rel = f.p.replace(/^dsh\/node_modules\//, '');
      const dst = path.join(modulesDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, buf);
    }
    if (!hasRealPkgs(modulesDir)) throw new Error('asar 抽取后仍缺包');
    return modulesDir;
  } finally {
    fs.closeSync(fd);
  }
}

function resolveRealPkgs() {
  const candidates = [];
  if (process.env.DSH_CORDIS_MODULES) candidates.push(process.env.DSH_CORDIS_MODULES);
  candidates.push(path.join(os.tmpdir(), 'audit291b-cordis-test', 'node_modules'));
  candidates.push(path.join(process.cwd(), 'node_modules'));
  candidates.push(path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules'));
  for (const dir of candidates) {
    if (hasRealPkgs(dir)) return dir;
  }
  const asarCandidates = [];
  if (process.env.DSH_ASAR) asarCandidates.push(process.env.DSH_ASAR);
  if (process.env.LOCALAPPDATA) {
    asarCandidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'app.asar'));
  }
  for (const asarPath of asarCandidates) {
    try {
      if (fs.existsSync(asarPath)) return extractFromAsar(asarPath);
    } catch {
      /* 尝试下一个候选 */
    }
  }
  return null;
}

const MODULES_DIR = resolveRealPkgs();
const unavailable = MODULES_DIR ? false : '真实 cordis/dsh-scope 不可用（需要 DSH app.asar 或 DSH_CORDIS_MODULES）';

async function loadReal() {
  const base = path.join(MODULES_DIR, '@deepseek-ai');
  const cordis = await import(pathToFileURL(path.join(base, 'cordis', 'lib', 'index.js')).href);
  const scope = await import(pathToFileURL(path.join(base, 'dsh-scope', 'lib', 'index.js')).href);
  return { Context: cordis.Context, ...scope };
}

function isolateState(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.DSH_TEAM_STATE_DIR = dir;
  process.env.DSH_TEAM_IDENTITY_DIR = dir;
  return dir;
}

test('T1：真实 cordis+dsh-scope 下 worker-* 的 agent/created 挂 root，restrict 生效', { skip: unavailable }, async () => {
  const { Context, createScope, scopeTarget, scopeOf } = await loadReal();
  const stateDir = isolateState('dsh-t1-');
  const root = new Context();
  const plugin = createScope(root, Symbol('plugin-scope'));
  const pluginTools = [];
  const pluginDefs = {};
  const pluginCtx = plugin.ctx.extend({
    tools: {
      register(def) {
        pluginTools.push(def.name);
        pluginDefs[def.name] = def;
        return () => {};
      },
    },
    webServer: { register: () => () => {}, getOrigin: () => 'http://127.0.0.1:2980' },
    cli: { register: () => () => {} },
    get: () => null,
  });

  let cleanup = null;
  try {
    cleanup = applyHost(pluginCtx, {
      boardUrl: 'http://127.0.0.1:1',
      token: 'tok-t1-0123456789abcdef',
      machine: 't1-host',
      workerMode: 'on',
      autoDispatch: false,
      timeoutMs: 80,
      writeTimeoutMs: 80,
      petImage: '',
      agentEnabled: true,
        worker: { pollMs: 600000, maxConcurrent: 1, workerMode: 'on' },
    });
    // worker 半边由宿主 apply 异步装配（Promise.resolve().then(startWorker)）。
    await new Promise((r) => setTimeout(r, 80));

    const agent = createScope(root, Symbol('agent-scope'));
    const names = [];
    const restricts = [];
    const agentCtx = agent.ctx.extend({
      tools: {
        register(def) {
          names.push(def.name);
          return () => {};
        },
        restrict(filter) {
          restricts.push(filter);
          return () => {};
        },
      },
    });
    agent.ctx.emit(scopeTarget({}, scopeOf(agent.ctx)), 'agent/created', {
      agent: { id: 'worker-t1-abc123', ctx: agentCtx },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(names.includes('worker_status'), 'worker_status 必须注册到 worker-* 会话：' + names.join(','));
    assert.equal(restricts.length, 1, '必须恰好调用一次 tools.restrict');
    for (const name of ['worker_control', 'board_dispatch', 'board_done', 'sh_run', 'sh_write']) {
      assert.ok(WORKER_SESSION_DENY.includes(name), 'deny 列表必须包含 ' + name);
      assert.ok(restricts[0].deny.includes(name), '实际 deny 必须包含 ' + name);
    }
    assert.equal(names.includes('sh_run'), false, 'worker 会话不应拿到 sh_run');
    assert.equal(names.includes('sh_write'), false, 'worker 会话不应拿到 sh_write');
    // 红线复审缺口：restrict 成功后 host 必须把只读的 sh_read / sh_list 补进 worker 会话。
    assert.ok(names.includes('sh_read') && names.includes('sh_list'),
      'R1：restrict 成功后应补齐只读 sh_read/sh_list：' + names.join(','));

    const status = await pluginDefs.worker_status.execute({});
    assert.equal(status.agentListenerCtx, 'root', 'worker_status 必须报告 agentListenerCtx=root');
    assert.equal(status.agentRestrictBroken, false, 'root 监听 + restrict 成功时不能误报 broken');

    await agent.dispose();
  } finally {
    try {
      if (cleanup) cleanup();
    } catch {
      /* ignore */
    }
    try {
      await plugin.dispose();
    } catch {
      /* ignore */
    }
    try {
      await root.fiber.dispose();
    } catch {
      /* ignore */
    }
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('T2：root 缺失或 root.on 抛错时回退插件 ctx，agentRestrictBroken=true 且不认领', { skip: unavailable }, async () => {
  const { Context, createScope, scopeTarget, scopeOf } = await loadReal();

  const runCase = async (label, makeCtx, expectErr) => {
    const stateDir = isolateState('dsh-t2-');
    const root = new Context();
    const plugin = createScope(root, Symbol('plugin-scope'));
    const tools = { register: () => () => {} };
    const baseCtx = plugin.ctx.extend({ tools });
    const ctx = makeCtx(baseCtx);
    let res = null;
    try {
      res = apply(ctx, {
        boardUrl: 'http://127.0.0.1:1',
        machine: 't2-host',
        token: '',
        workerMode: 'on',
        agentEnabled: true,
        timeoutMs: 50,
        writeTimeoutMs: 50,
        stateDir: path.join(stateDir, 'worker'),
        worker: { pollMs: 600000, maxConcurrent: 1, workerMode: 'on', agentEnabled: true },
      });
      const status = res.status();
      assert.equal(status.agentListenerCtx, 'plugin', `${label}：必须报告 agentListenerCtx=plugin`);
      assert.equal(status.agentRestrictBroken, true, `${label}：非 root 监听必须置 agentRestrictBroken`);
      if (expectErr) {
        assert.ok(String(status.agentListenerError || '').includes(expectErr),
          `${label}：回退后必须保留 root 失败原因（期望含「${expectErr}」，实际「${status.agentListenerError}」）`);
      }

      const agent = createScope(root, Symbol('agent-scope'));
      const restricts = [];
      const agentCtx = agent.ctx.extend({
        tools: {
          register: () => () => {},
          restrict(filter) {
            restricts.push(filter);
            return () => {};
          },
        },
      });
      agent.ctx.emit(scopeTarget({}, scopeOf(agent.ctx)), 'agent/created', {
        agent: { id: 'worker-t2-abc123', ctx: agentCtx },
      });
      assert.equal(restricts.length, 0, `${label}：兄弟作用域事件不应打到插件 ctx 的监听器`);

      assert.ok(res.worker, `${label}：worker 实例应已创建`);
      assert.equal(res.worker.status().mode, 'drain', `${label}：broken 后必须 drain 停止认领`);
      const tick = await res.worker.tick();
      assert.equal(tick && tick.skipped, 'mode', `${label}：drain 后 tick 不应认领任务`);
      await agent.dispose();
    } finally {
      try {
        if (res && typeof res.dispose === 'function') res.dispose();
      } catch {
        /* ignore */
      }
      try {
        await plugin.dispose();
      } catch {
        /* ignore */
      }
      try {
        await root.fiber.dispose();
      } catch {
        /* ignore */
      }
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  };

  // 情形一：root 符号缺失（真实 cordis ctx，但读不到根）。
  await runCase('root-missing', (ctx) => new Proxy(ctx, {
    get(target, prop) {
      if (prop === ROOT_SYMBOL) return undefined;
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }));
  // 情形二：root 存在但 root.on 是坏 getter（读取即抛）。
  await runCase('root-on-throw', (ctx) => new Proxy(ctx, {
    get(target, prop) {
      if (prop === ROOT_SYMBOL) {
        return Object.defineProperty({}, 'on', {
          get() {
            throw new Error('root on getter boom');
          },
        });
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }), 'root on getter boom');
  // 情形三（红线复审缺口）：root.on 是函数，但调用时才抛错。
  await runCase('root-on-call-throw', (ctx) => new Proxy(ctx, {
    get(target, prop) {
      if (prop === ROOT_SYMBOL) {
        return {
          on() {
            throw new Error('root on call boom');
          },
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }), 'root on call boom');
});

test('T3：agent-runner 的 agent/error 订阅挂 root，兄弟作用域异常也能被记录', { skip: unavailable }, async () => {
  const { Context, createScope, scopeTarget, scopeOf } = await loadReal();
  const root = new Context();
  const plugin = createScope(root, Symbol('plugin-scope'));
  const ctx = plugin.ctx.extend({});
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const host = createDshAgentHost({ ctx, config: { machine: 't3-host' }, log });
  try {
    // root 监听器是全局的：兄弟作用域（另一个 scope）派发的 agent/error 也能收到；
    // 旧实现挂在插件 ctx 上时，这个事件收不到（T3 的红灯）。
    const sibling = createScope(root, Symbol('plugin-sibling'));
    sibling.ctx.emit(scopeTarget({}, scopeOf(sibling.ctx)), 'agent/error', {
      session: { id: 'worker-t3-abc' },
      error: { message: 'sibling-scoped-turn-error' },
    });
    assert.equal(host.popError('worker-t3-abc'), 'sibling-scoped-turn-error', 'root 订阅必须能收到兄弟作用域派发的 agent/error');

    const agent = createScope(root, Symbol('agent-scope'));
    agent.ctx.emit(scopeTarget({}, scopeOf(agent.ctx)), 'agent/error', {
      session: { id: 'worker-t3-abc' },
      error: { message: 'turn exploded' },
    });
    assert.equal(host.popError('worker-t3-abc'), 'turn exploded', 'root 订阅必须记录 worker 会话异常');
    await agent.dispose();
    await sibling.dispose();
  } finally {
    try {
      host.dispose();
    } catch {
      /* ignore */
    }
    try {
      await plugin.dispose();
    } catch {
      /* ignore */
    }
    try {
      await root.fiber.dispose();
    } catch {
      /* ignore */
    }
  }
});

test('T4：真实 Cordis 4.2 下未注入 cli 时加载不抛 cannot get property "cli" without inject，后补 cli 可自动注册并随 dispose 释放', { skip: unavailable }, async () => {
  const { Context } = await loadReal();
  const stateDir = isolateState('dsh-t4-');
  const root = new Context();
  const tools = [];
  const routes = [];
  root.provide('webServer', {
    register(spec) {
      routes.push(spec.path);
      return () => {};
    },
    getOrigin() {
      return 'http://127.0.0.1:2980';
    },
  });
  root.provide('tools', {
    register(def) {
      tools.push(def.name);
      return () => {};
    },
  });
  root.provide('agentLoop', {});
  root.provide('sessions', {});

  const registeredCli = [];
  let cliDisposed = 0;
  let fiber = null;
  try {
    // 使用与 cordis.patch.yml 完全一致的 inject 列表（不含 cli）
    fiber = root.plugin({
      name: '@wfcj/dsh-job-board',
      inject: ['webServer', 'tools', 'agentLoop', 'sessions'],
      apply: applyHost,
    }, {
      boardUrl: 'http://127.0.0.1:1',
      machine: 't4-host',
      autoDispatch: false,
      workerMode: 'off',
    });
    await fiber;
    assert.equal(fiber.state, 2, '未提供 cli 服务时插件 fiber 必须正常激活（ACTIVE=2）');
    assert.ok(tools.length > 0, '工具必须正常注册');
    assert.ok(routes.includes('/api/board/ui/doctor'), 'UI 路由必须正常注册');
    assert.equal(registeredCli.length, 0);

    // 运行期提供 cli 服务后，ctx.inject(["cli"], ...) 应自动激活并注册 board pair
    root.provide('cli', {
      register(spec) {
        registeredCli.push(spec.name);
        return () => {
          cliDisposed += 1;
        };
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(registeredCli, ['board pair'], 'cli 服务就绪后应自动注册 board pair');
    assert.equal(cliDisposed, 0);

    await fiber.dispose();
    fiber = null;
    assert.equal(cliDisposed, 1, '插件卸载时应通过子 fiber effect 释放 cli 注册');
  } finally {
    if (fiber) {
      try {
        await fiber.dispose();
      } catch {
        /* ignore */
      }
    }
    try {
      await root.fiber.dispose();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(stateDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test('UPDATE-CACHE-ISOLATION: 独立 apply() 实例不共享成功/失败缓存与在途 Promise，同实例内 TTL 与并发合并仍有效', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-upd-iso-state-'));
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-upd-iso-id-'));
  const prevState = process.env.DSH_TEAM_STATE_DIR;
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR;
  process.env.DSH_TEAM_STATE_DIR = stateDir;
  process.env.DSH_TEAM_IDENTITY_DIR = idDir;
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  const cleanups = [];
  const TAGS_URL = 'https://api.github.com/repos/shaot92-del/dsh-job-board/tags?per_page=100';

  const makeJsonResp = (payload, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  });
  const makeDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  let fetchCount = 0;
  let handlerImpl = async () => {
    throw new Error('fetch handler not configured');
  };
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    if (s !== TAGS_URL) throw new Error(`unexpected fetch url: ${s}`);
    fetchCount += 1;
    return handlerImpl(url, init, fetchCount);
  };

  const mountInstance = (tag) => {
    const routes = new Map();
    const hostCtx = {
      tools: { register: () => () => {} },
      webServer: {
        register: (route) => {
          routes.set(route.path, route.handler);
          return () => {};
        },
        getOrigin: () => 'http://127.0.0.1:9999',
      },
      get: () => null,
      effect: () => {},
      logger: { info() {}, warn() {}, error() {} },
    };
    const cleanup = applyHost(hostCtx, {
      boardUrl: 'http://127.0.0.1:1',
      machine: `upd-iso-${tag}`,
      token: 'x',
      timeoutMs: 200,
      writeTimeoutMs: 200,
      autoDispatch: false,
      workerMode: 'off',
      petImage: '',
      profileDir: stateDir,
    });
    cleanups.push(cleanup);
    const handler = routes.get('/api/board/ui/update-check');
    assert.ok(handler, `实例 ${tag} 应注册 /api/board/ui/update-check`);
    return () => new Promise((resolve, reject) => {
      const req = Readable.from([]);
      req.method = 'GET';
      req.url = '/api/board/ui/update-check';
      req.headers = { host: '127.0.0.1:2980' };
      const p = handler(req, {
        status: 0,
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { resolve({ status: this.status, body: JSON.parse(String(buf || '{}')) }); },
      });
      if (p && typeof p.catch === 'function') p.catch(reject);
    });
  };

  try {
    // 1. 同实例内并发 inflight 合并 + 10 分钟成功 TTL
    const defA = makeDeferred();
    handlerImpl = () => defA.promise;
    const callA = mountInstance('a');
    const pA1 = callA();
    const pA2 = callA();
    assert.equal(fetchCount, 1, '同实例并发 update-check 必须合并为 1 次 fetch');
    defA.resolve(makeJsonResp([{ name: 'v9.1.0' }]));
    const [rA1, rA2] = await Promise.all([pA1, pA2]);
    assert.equal(rA1.status, 200);
    assert.equal(rA2.status, 200);
    assert.equal(rA1.body.latest, '9.1.0');
    assert.equal(rA1.body.error, '');
    assert.equal(rA2.body.latest, '9.1.0');
    const rA3 = await callA();
    assert.equal(fetchCount, 1, '同实例成功 TTL 内应命中缓存');
    assert.equal(rA3.body.latest, '9.1.0');

    // 2. 跨实例成功缓存隔离
    handlerImpl = async () => makeJsonResp([{ name: 'v9.2.0' }]);
    const callB = mountInstance('b');
    const rB = await callB();
    assert.equal(fetchCount, 2, '独立 apply() 实例 B 不得复用实例 A 的成功缓存');
    assert.equal(rB.body.latest, '9.2.0');
    assert.equal(rB.body.error, '');
    const rAStill = await callA();
    assert.equal(fetchCount, 2, '实例 A 的成功缓存不得被实例 B 覆盖');
    assert.equal(rAStill.body.latest, '9.1.0');

    // 3. 跨实例失败缓存隔离 + 同实例 60s 失败 TTL
    handlerImpl = async () => makeJsonResp({ message: 'down' }, 503);
    const callC = mountInstance('c');
    const rC1 = await callC();
    const rC2 = await callC();
    assert.equal(fetchCount, 3, '同实例失败 TTL 内应命中失败缓存');
    assert.equal(rC1.body.error, 'update-check failed');
    assert.equal(rC1.body.latest, '');
    assert.equal(rC2.body.error, 'update-check failed');
    handlerImpl = async () => makeJsonResp([{ name: 'v9.3.0' }]);
    const callD = mountInstance('d');
    const rD = await callD();
    assert.equal(fetchCount, 4, '独立 apply() 实例 D 不得复用实例 C 的失败缓存');
    assert.equal(rD.body.latest, '9.3.0');
    assert.equal(rD.body.error, '');
    const rCStill = await callC();
    assert.equal(fetchCount, 4, '实例 C 的失败缓存不得被实例 D 覆盖');
    assert.equal(rCStill.body.error, 'update-check failed');

    // 4. 跨实例在途 Promise 隔离
    const deferreds = [];
    handlerImpl = () => {
      const d = makeDeferred();
      deferreds.push(d);
      return d.promise;
    };
    const callE = mountInstance('e');
    const callF = mountInstance('f');
    const pE = callE();
    const pF = callF();
    assert.equal(deferreds.length, 2, '两个独立实例并发请求不得共享 inflight Promise');
    deferreds[1].resolve(makeJsonResp([{ name: 'v9.4.2' }]));
    deferreds[0].resolve(makeJsonResp([{ name: 'v9.4.1' }]));
    const [rE, rF] = await Promise.all([pE, pF]);
    assert.equal(rE.body.latest, '9.4.1');
    assert.equal(rF.body.latest, '9.4.2');

    // 5. 同实例成功 TTL 过期后失败保留旧 latest
    const baseNow = origDateNow();
    Date.now = () => baseNow + 10 * 60 * 1000 + 1000;
    try {
      handlerImpl = async () => makeJsonResp({ message: 'boom' }, 500);
      const rAExp = await callA();
      assert.equal(fetchCount, 7, '超过 10 分钟 TTL 后应重新请求');
      assert.equal(rAExp.body.error, 'update-check failed');
      assert.equal(rAExp.body.latest, '9.1.0', '失败时应保留该实例原有的旧 latest');
    } finally {
      Date.now = origDateNow;
    }
  } finally {
    Date.now = origDateNow;
    globalThis.fetch = origFetch;
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR;
    else process.env.DSH_TEAM_STATE_DIR = prevState;
    if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR;
    else process.env.DSH_TEAM_IDENTITY_DIR = prevId;
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(idDir, { recursive: true, force: true });
  }
});
