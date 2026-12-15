// v2.9.5 回归测试：移除 remote-agent hub 集成后，board_options / board_dispatch / summary / probeAgentModelEntries 行为验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';
import { probeAgentModelEntries } from '../../lib/worker/agent-runner.js';

function makeHarness(boardPayload, extraCfg = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v295-state-'));
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v295-id-'));
  const prevState = process.env.DSH_TEAM_STATE_DIR;
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR;
  process.env.DSH_TEAM_STATE_DIR = stateDir;
  process.env.DSH_TEAM_IDENTITY_DIR = idDir;

  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, method: (init && init.method) || 'GET' });
    if (u.includes('/api/remote-agent/')) {
      throw new Error('v2.9.5 不应调用 remote-agent 路由: ' + u);
    }
    if (u.includes('/api/board')) {
      const text = JSON.stringify(boardPayload);
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => text };
    }
    const okText = JSON.stringify({ ok: true });
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => okText };
  };

  const tools = new Map();
  const routes = new Map();
  const ctx = {
    tools: { register: (spec) => { tools.set(spec.name, spec); return () => {}; } },
    webServer: {
      register: (route) => { routes.set(route.path, route.handler); return () => {}; },
      getOrigin: () => 'http://127.0.0.1:4063',
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  const dispose = apply(ctx, {
    boardUrl: 'http://127.0.0.1:18965',
    machine: 'host',
    token: 'tok-test',
    autoDispatch: false,
    dispatchAsk: true,
    petImage: '',
    ...extraCfg,
  });

  const cleanup = () => {
    dispose();
    globalThis.fetch = origFetch;
    if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR;
    else process.env.DSH_TEAM_STATE_DIR = prevState;
    if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR;
    else process.env.DSH_TEAM_IDENTITY_DIR = prevId;
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(idDir, { recursive: true, force: true });
  };
  return { tools, routes, calls, cleanup };
}

test('v2.9.5：board_options 只读板子 caps.agentModels，不混入本机探测清单 caps.models，且不产生 hub /nodes 告警', async () => {
  const h = makeHarness({
    now: 1000,
    updated: 1000,
    counts: {},
    machines: {
      GT14: {
        online: true,
        last_seen: 1000,
        caps: {
          models: [
            { id: 'ds4-9b', provider: 'local', location: 'local' },
            { id: 'qwen35-9b', provider: 'local', location: 'local' },
          ],
          agentModels: [
            { provider: 'deepseek-account', id: 'deepseek-flash', name: 'DeepSeek Flash' },
            { provider: 'deepseek-account', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
          ],
          agentDefaultModel: { provider: 'deepseek-account', model: 'deepseek-flash' },
        },
      },
      PC2: {
        online: true,
        last_seen: 1000,
        caps: {
          models: [{ id: 'qwen35-9b', provider: 'local', location: 'local' }],
        },
      },
    },
    tasks: {},
    events: [],
  });

  try {
    const res = await h.tools.get('board_options').execute({});
    assert.equal(res.ok, true);
    assert.deepEqual(res.warnings, [], '无 remote-agent 时不应产生 hub /nodes 告警');
    assert.equal(h.calls.filter((c) => c.url.includes('/api/remote-agent/')).length, 0);

    const gt14 = res.machines.find((m) => m.machine === 'GT14');
    assert.ok(gt14);
    assert.deepEqual(
      gt14.models.map((m) => `${m.provider}/${m.model}`),
      ['deepseek-account/deepseek-flash', 'deepseek-account/deepseek-v4-pro'],
    );
    assert.deepEqual(gt14.defaultModel, { provider: 'deepseek-account', model: 'deepseek-flash' });

    const pc2 = res.machines.find((m) => m.machine === 'PC2');
    assert.ok(pc2);
    assert.deepEqual(pc2.models, [], 'PC2 仅有 caps.models 时，agent 清单必须为空，绝不混入本机探测模型');
    assert.equal(pc2.defaultModel, null);
  } finally {
    h.cleanup();
  }
});

test('v2.9.5：board_dispatch 在 dispatchAsk=true 且无任何 agentModels 时不输出 hub /nodes 告警', async () => {
  const h = makeHarness({
    now: 1000,
    updated: 1000,
    counts: {},
    machines: {
      GT14: { online: true, last_seen: 1000, caps: {} },
    },
    tasks: {},
    events: [],
  });
  try {
    const res = await h.tools.get('board_dispatch').execute({ goal: '只回答 OK', mode: 'agent' });
    assert.equal(res.needSelection, true);
    assert.equal(
      (res.warnings || []).some((w) => /hub \/nodes|remote-agent/i.test(String(w))),
      false,
      'warnings 不得包含 remote-agent/hub 告警：' + JSON.stringify(res.warnings),
    );
  } finally {
    h.cleanup();
  }
});

test('v2.9.5：/api/board/ui/summary 从 caps.agentModels 构建 nodeModels 且不调用 remote-agent', async () => {
  const h = makeHarness({
    now: 1000,
    updated: 1000,
    counts: {},
    machines: {
      GT14: {
        online: true,
        last_seen: 1000,
        caps: {
          agentModels: [{ provider: 'deepseek-account', id: 'deepseek-v4-pro', name: 'V4 Pro' }],
          agentDefaultModel: { provider: 'deepseek-account', model: 'deepseek-v4-pro' },
        },
      },
    },
    tasks: {},
    events: [],
  });
  try {
    const handler = h.routes.get('/api/board/ui/summary');
    assert.ok(handler);
    const out = await new Promise((resolve) => {
      const req = Readable.from([]);
      req.method = 'GET';
      req.url = '/api/board/ui/summary';
      req.headers = { host: '127.0.0.1:4063' };
      const res = {
        status: 0,
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { resolve({ status: this.status, body: JSON.parse(String(buf || '{}')) }); },
      };
      handler(req, res);
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.ok, true);
    assert.equal(h.calls.filter((c) => c.url.includes('/api/remote-agent/')).length, 0);
    assert.equal(out.body.nodeModels.gt14.models.length, 1);
    assert.equal(out.body.nodeModels.gt14.models[0].provider, 'deepseek-account');
    assert.equal(out.body.nodeModels.gt14.models[0].model, 'deepseek-v4-pro');
  } finally {
    h.cleanup();
  }
});

test('v2.9.5：probeAgentModelEntries 兼容严格 Cordis Proxy（ctx.get 优先）并保留 provider 信息', async () => {
  const strictCtx = new Proxy(
    {
      get(key) {
        if (key === 'llm') {
          return {
            async listModels(prov) {
              assert.equal(prov, 'deepseek-account');
              return [
                { id: 'deepseek-flash', name: 'DeepSeek Flash' },
                { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
              ];
            },
          };
        }
        return null;
      },
    },
    {
      get(target, prop) {
        if (prop === 'get') return target.get;
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      },
    },
  );
  const entries = await probeAgentModelEntries(strictCtx, 'deepseek-account');
  assert.deepEqual(entries, [
    { provider: 'deepseek-account', id: 'deepseek-flash', name: 'DeepSeek Flash' },
    { provider: 'deepseek-account', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
  ]);
});
