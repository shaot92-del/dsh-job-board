// v2.9.5 回归测试：移除 remote-agent hub 集成后，board_options / board_dispatch / summary / probeAgentModelEntries 行为验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../lib/index.js';
import { apply as applyWorker } from '../../lib/worker/index.js';
import { probeAgentModelEntries } from '../../lib/worker/agent-runner.js';

function makeHarness(boardPayload, extraCfg = {}, extraCtx = {}) {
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
    let parsedBody = null;
    if (init && typeof init.body === 'string') {
      try { parsedBody = JSON.parse(init.body); } catch { parsedBody = null; }
    }
    calls.push({ url: u, method: (init && init.method) || 'GET', body: parsedBody });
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
    ...extraCtx,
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

test('v2.9.5：probeAgentModelEntries 受 3072B UTF-8 字节预算限制，超限时按顺序截断并保留字段长度上限', async () => {
  const bigRaw = Array.from({ length: 60 }, (_, i) => ({
    provider: `prov-${String(i).padStart(2, '0')}-${'p'.repeat(80)}`,
    id: `model-${String(i).padStart(2, '0')}-${'m'.repeat(140)}`,
    name: `模型-${String(i).padStart(2, '0')}-${'字'.repeat(140)}`,
  }));
  const ctx = {
    get(key) {
      if (key === 'llm') return { async listModels() { return bigRaw; } };
      return null;
    },
  };
  const entries = await probeAgentModelEntries(ctx, '');
  assert.ok(Array.isArray(entries));
  assert.ok(entries.length > 0 && entries.length < 60, `预期在 3072B 处截断，实得 length=${entries.length}`);
  const bytes = Buffer.byteLength(JSON.stringify(entries), 'utf8');
  assert.ok(bytes <= 3072, `agentModels 序列化字节应 ≤ 3072，实得 ${bytes}`);
  assert.equal(entries[0].provider.length, 64);
  assert.equal(entries[0].id.length, 120);
  assert.equal(entries[0].name.length, 120);
  assert.ok(entries[0].id.startsWith('model-00-'), '应按顺序保留前面的条目');
});

test('v2.9.5：collectCaps（board_assess）按 workerMode/agentEnabled 门控，且整包字节 < 8192', async () => {
  const bigRaw = Array.from({ length: 60 }, (_, i) => ({
    provider: 'deepseek-account',
    id: `model-${String(i).padStart(2, '0')}-${'x'.repeat(100)}`,
    name: `模型名称-${String(i).padStart(2, '0')}-${'测'.repeat(60)}`,
  }));
  const emptyBoard = { now: 1000, updated: 1000, counts: {}, machines: {}, tasks: {}, events: [] };

  // 1) host (workerMode: 'off') 即使配了 agentEnabled/agentProvider/agentModel 也不探测、不上报
  {
    let probeCount = 0;
    const h = makeHarness(
      emptyBoard,
      { workerMode: 'off', agentEnabled: true, agentProvider: 'deepseek-account', agentModel: 'deepseek-flash' },
      { get: (k) => (k === 'llm' ? { async listModels() { probeCount++; return bigRaw; } } : null) },
    );
    try {
      const res = await h.tools.get('board_assess').execute({ force: true });
      assert.equal(res.ok, true);
      assert.equal(probeCount, 0, 'workerMode=off 不应调用 probeAgentModelEntries');
      assert.equal(res.caps.agentModels, undefined);
      assert.equal(res.caps.agentDefaultModel, undefined);
      const capPosts = h.calls.filter((c) => c.url.includes('/api/caps'));
      assert.ok(capPosts.length >= 1);
      assert.equal(capPosts[0].body.caps.agentModels, undefined);
      assert.equal(capPosts[0].body.caps.agentDefaultModel, undefined);
    } finally {
      h.cleanup();
    }
  }

  // 2) exec-only 副机 (workerMode: 'on', agentEnabled: false) 也不探测、不上报
  {
    let probeCount = 0;
    const h = makeHarness(
      emptyBoard,
      { workerMode: 'on', agentEnabled: false, agentProvider: 'deepseek-account', agentModel: 'deepseek-flash' },
      { get: (k) => (k === 'llm' ? { async listModels() { probeCount++; return bigRaw; } } : null) },
    );
    try {
      const res = await h.tools.get('board_assess').execute({ force: true });
      assert.equal(res.ok, true);
      assert.equal(probeCount, 0, 'agentEnabled=false 不应调用 probeAgentModelEntries');
      assert.equal(res.caps.agentModels, undefined);
      assert.equal(res.caps.agentDefaultModel, undefined);
    } finally {
      h.cleanup();
    }
  }

  // 3) workerMode: 'on' 且 agentEnabled: true 时正常上报，且受字节预算约束（整包 < 8192）
  {
    let probeCount = 0;
    const h = makeHarness(
      emptyBoard,
      {
        workerMode: 'on',
        worker: { agentEnabled: true, agentProvider: 'deepseek-account', agentModel: 'deepseek-flash' },
      },
      { get: (k) => (k === 'llm' ? { async listModels() { probeCount++; return bigRaw; } } : null) },
    );
    try {
      const res = await h.tools.get('board_assess').execute({ force: true });
      assert.equal(res.ok, true);
      assert.ok(probeCount >= 1, 'workerMode=on && agentEnabled=true 应探测 agentModels');
      assert.ok(Array.isArray(res.caps.agentModels) && res.caps.agentModels.length > 0);
      assert.deepEqual(res.caps.agentDefaultModel, { provider: 'deepseek-account', model: 'deepseek-flash' });
      assert.ok(Buffer.byteLength(JSON.stringify(res.caps.agentModels), 'utf8') <= 3072);
      assert.ok(Buffer.byteLength(JSON.stringify(res.caps), 'utf8') < 8192);
    } finally {
      h.cleanup();
    }
  }
});

test('v2.9.5：worker 启动增量 /api/caps 按 agentEnabled 门控（exec-only 不报 agentDefaultModel/agentModels）', async () => {
  const runWorkerCaps = async (agentEnabled) => {
    let probeCount = 0;
    const capPosts = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      let body = null;
      if (init && typeof init.body === 'string') {
        try { body = JSON.parse(init.body); } catch { body = null; }
      }
      if (u.includes('/api/caps')) capPosts.push(body);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ ok: true, tasks: {}, machines: {} }),
      };
    };
    const ctx = {
      tools: { register: () => () => {} },
      get: (k) => (k === 'llm' ? {
        async listModels() {
          probeCount++;
          return [{ provider: 'deepseek-account', id: 'deepseek-flash', name: 'DeepSeek Flash' }];
        },
      } : null),
      on: () => () => {},
      effect: () => {},
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    };
    const rt = applyWorker(ctx, {
      boardUrl: 'http://127.0.0.1:18965',
      machine: 'gt14',
      token: 'tok-worker',
      workerMode: 'on',
      pollMs: 60000,
      agentEnabled,
      agentProvider: 'deepseek-account',
      agentModel: 'deepseek-flash',
    });
    try {
      await new Promise((r) => setTimeout(r, 80));
      return { probeCount, capPosts };
    } finally {
      rt.dispose();
      globalThis.fetch = origFetch;
    }
  };

  const execOnly = await runWorkerCaps(false);
  assert.equal(execOnly.probeCount, 0, 'exec-only worker 不应探测 agentModels');
  assert.equal(execOnly.capPosts.length, 0, 'exec-only worker 不应上报 agentDefaultModel 或 agentModels');

  const agentOn = await runWorkerCaps(true);
  assert.ok(agentOn.probeCount >= 1);
  assert.ok(agentOn.capPosts.length >= 1);
  assert.deepEqual(agentOn.capPosts[0].caps.agentDefaultModel, {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
  });
  assert.equal(agentOn.capPosts[0].caps.agentModels.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(agentOn.capPosts[0].caps), 'utf8') < 8192);
});
