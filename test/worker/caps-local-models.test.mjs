// v2.9.8 回归测试：collectCaps 自动扫描本机模型端点（127.0.0.1:8080/8088/11434/1234），
// 保留板子旧 caps.models 人工编辑字段，旧快照读取失败时不覆盖，扫描为空时上报 models: []。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, LOCAL_MODEL_PORTS, probeLocalModels, mergeLocalModels } from '../../lib/index.js';

function makeHarness({ boardResponse, localPortResponses = {}, applyConfig = {}, services = {} }) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v298-state-'));
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v298-id-'));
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

    const localMatch = /^http:\/\/127\.0\.0\.1:(\d+)\/v1\/models$/.exec(u);
    if (localMatch) {
      const port = Number(localMatch[1]);
      const handler = localPortResponses[port];
      if (typeof handler === 'function') return handler(u, init);
      if (handler) return handler;
      throw new Error('ECONNREFUSED');
    }

    if (u.includes('/api/board')) {
      if (typeof boardResponse === 'function') return boardResponse(u, init);
      const text = JSON.stringify(boardResponse);
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => text };
    }

    const okText = JSON.stringify({ ok: true });
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => okText };
  };

  const tools = new Map();
  const ctx = {
    tools: { register: (spec) => { tools.set(spec.name, spec); return () => {}; } },
    webServer: {
      register: () => () => {},
      getOrigin: () => 'http://127.0.0.1:4063',
    },
    get: (k) => (Object.prototype.hasOwnProperty.call(services, k) ? services[k] : null),
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  const dispose = apply(ctx, {
    boardUrl: 'http://127.0.0.1:18965',
    machine: 'worker-1',
    token: 'tok-test',
    autoDispatch: false,
    dispatchAsk: true,
    petImage: '',
    ...applyConfig,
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
  return { tools, calls, cleanup };
}

test('v2.9.8：probeLocalModels 多端口返回模型按固定形状输出、按 endpoint|id 去重并截断至 80 条', async () => {
  assert.deepEqual(LOCAL_MODEL_PORTS, [8080, 8088, 11434, 1234]);
  const visited = [];
  const longId = 'm-' + 'x'.repeat(150);
  const port8080Data = [
    { id: 'qwen35-9b' },
    { id: 'qwen35-9b' }, // 同端口重复，应去重
    { id: longId },
    { id: '' }, // 空 id 忽略
    { noId: true },
  ];
  const port8088Data = [{ id: 'qwen35-9b' }]; // 不同端口同 id，应保留
  const port11434Data = Array.from({ length: 85 }, (_, i) => ({ id: `ollama-${i}` }));

  const models = await probeLocalModels({
    timeoutMs: 800,
    fetchImpl: async (url) => {
      visited.push(String(url));
      if (url === 'http://127.0.0.1:8080/v1/models') {
        return { ok: true, json: async () => ({ data: port8080Data }) };
      }
      if (url === 'http://127.0.0.1:8088/v1/models') {
        return { ok: true, text: async () => JSON.stringify({ data: port8088Data }) };
      }
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return { ok: true, json: async () => ({ data: port11434Data }) };
      }
      return { ok: true, json: async () => ({ data: [{ id: 'lmstudio-extra' }] }) };
    },
  });

  assert.deepEqual(visited, [
    'http://127.0.0.1:8080/v1/models',
    'http://127.0.0.1:8088/v1/models',
    'http://127.0.0.1:11434/v1/models',
    'http://127.0.0.1:1234/v1/models',
  ]);
  assert.equal(models.length, 80, '总数上限必须为 80');
  assert.deepEqual(models[0], {
    id: 'qwen35-9b',
    endpoint: 'http://127.0.0.1:8080/v1',
    location: 'local',
    provider: 'local',
    ctx: null,
    modalities: ['text'],
    tags: [],
    source: 'guessed',
    loaded: false,
  });
  assert.equal(models[1].id.length, 120);
  assert.equal(models[1].id, longId.slice(0, 120));
  assert.equal(models[2].endpoint, 'http://127.0.0.1:8088/v1');
  assert.equal(models[2].id, 'qwen35-9b');
  assert.equal(models[3].endpoint, 'http://127.0.0.1:11434/v1');
  assert.equal(models[3].id, 'ollama-0');
  assert.equal(models[79].id, 'ollama-76');
});

test('v2.9.8：probeLocalModels 扫描失败、超时、非 2xx 与非 JSON data 静默忽略不抛错', async () => {
  let hit503 = false;
  const models = await probeLocalModels({
    timeoutMs: 50,
    ports: [8080, 8088, 11434, 1234, 18080],
    fetchImpl: async (url, init) => {
      assert.equal(init && init.redirect, 'manual', '必须禁止自动跟随重定向');
      if (url === 'http://127.0.0.1:8080/v1/models') {
        throw new Error('ECONNREFUSED');
      }
      if (url === 'http://127.0.0.1:8088/v1/models') {
        assert.ok(init && init.signal, '应传入超时 signal');
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return { ok: true, text: async () => '<html>not json</html>' };
      }
      if (url === 'http://127.0.0.1:1234/v1/models') {
        return { ok: true, json: async () => ({ data: [{ id: 'healthy-model' }] }) };
      }
      if (url === 'http://127.0.0.1:18080/v1/models') {
        hit503 = true;
        return { ok: false, status: 503, text: async () => '' };
      }
      throw new Error('unexpected url: ' + url);
    },
  });

  assert.equal(hit503, true, '非 2xx（503）分支必须实际覆盖');
  assert.equal(models.length, 1);
  assert.equal(models[0].id, 'healthy-model');
  assert.equal(models[0].endpoint, 'http://127.0.0.1:1234/v1');

  const allFail = await probeLocalModels({
    fetchImpl: async () => { throw new Error('network down'); },
  });
  assert.deepEqual(allFail, []);
});

test('v2.9.8：mergeLocalModels 与 collectCaps 保留旧 caps.models 同 endpoint+id 的 tags/modalities/source/loaded', async () => {
  const manyTags = Array.from({ length: 15 }, (_, i) => `tag-${i}`);
  const merged = mergeLocalModels(
    [
      { id: 'qwen35-9b', endpoint: 'http://127.0.0.1:8080/v1' },
      { id: 'ds4-9b', endpoint: 'http://127.0.0.1:8080/v1' },
      { id: 'new-model', endpoint: 'http://127.0.0.1:11434/v1' },
    ],
    [
      {
        id: 'qwen35-9b',
        endpoint: 'http://127.0.0.1:8080/v1',
        tags: manyTags,
        modalities: ['text', 'vision'],
        source: 'bench',
        loaded: true,
      },
      {
        id: 'ds4-9b',
        endpoint: 'http://127.0.0.1:8080/v1',
        tags: ['code-review'],
        modalities: [],
        source: 'declared',
        loaded: false,
      },
      {
        id: 'new-model',
        endpoint: 'http://127.0.0.1:8080/v1', // 不同 endpoint，不应合并
        tags: ['wrong-port'],
        source: 'declared',
        loaded: true,
      },
    ],
  );

  assert.equal(merged.length, 3);
  assert.equal(merged[0].tags.length, 12, 'tags 最多保留 12 条');
  assert.deepEqual(merged[0].modalities, ['text', 'vision']);
  assert.equal(merged[0].source, 'bench');
  assert.equal(merged[0].loaded, true);

  assert.deepEqual(merged[1].tags, ['code-review']);
  assert.deepEqual(merged[1].modalities, ['text'], '旧 modalities 为空时回退 text');
  assert.equal(merged[1].source, 'declared');
  assert.equal(merged[1].loaded, false);

  assert.deepEqual(merged[2].tags, [], 'endpoint 不同不继承旧编辑');
  assert.equal(merged[2].source, 'guessed');
  assert.equal(merged[2].loaded, false);

  // 端到端通过 board_assess -> reportCaps -> POST /api/caps 验证合并
  const h = makeHarness({
    boardResponse: {
      now: 1000,
      updated: 1000,
      counts: {},
      machines: {
        'worker-1': {
          online: true,
          last_seen: 1000,
          caps: {
            models: [
              {
                id: 'qwen35-9b',
                endpoint: 'http://127.0.0.1:8080/v1',
                tags: ['code-review', 'fast-chat'],
                modalities: ['text', 'vision'],
                source: 'declared',
                loaded: true,
              },
              {
                id: 'deleted-model',
                endpoint: 'http://127.0.0.1:8080/v1',
                tags: ['old'],
                source: 'declared',
              },
            ],
          },
        },
      },
      tasks: {},
      events: [],
    },
    localPortResponses: {
      8080: { ok: true, json: async () => ({ data: [{ id: 'qwen35-9b' }] }) },
    },
  });

  try {
    const res = await h.tools.get('board_assess').execute({ force: true });
    assert.equal(res.ok, true);
    const capPosts = h.calls.filter((c) => c.url.includes('/api/caps'));
    assert.ok(capPosts.length >= 1);
    const postedModels = capPosts[0].body.caps.models;
    assert.equal(postedModels.length, 1);
    assert.deepEqual(postedModels[0], {
      id: 'qwen35-9b',
      endpoint: 'http://127.0.0.1:8080/v1',
      location: 'local',
      provider: 'local',
      ctx: null,
      modalities: ['text', 'vision'],
      tags: ['code-review', 'fast-chat'],
      source: 'declared',
      loaded: true,
    });
  } finally {
    h.cleanup();
  }
});

test('v2.9.8：旧快照读取失败时 collectCaps 不上报 models 字段（不覆盖人工编辑）', async () => {
  const h = makeHarness({
    boardResponse: async () => ({
      ok: false,
      status: 503,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ ok: false, error: 'board unavailable' }),
    }),
    localPortResponses: {
      8080: { ok: true, json: async () => ({ data: [{ id: 'qwen35-9b' }] }) },
    },
  });

  try {
    const res = await h.tools.get('board_assess').execute({ force: true });
    assert.equal(res.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(res.caps, 'models'), false);
    const capPosts = h.calls.filter((c) => c.url.includes('/api/caps'));
    assert.ok(capPosts.length >= 1);
    assert.equal(Object.prototype.hasOwnProperty.call(capPosts[0].body.caps, 'models'), false);
  } finally {
    h.cleanup();
  }
});

test('v2.9.8：本机扫描为空且旧快照可读时上报 models: [] 使已删除旧模型消失', async () => {
  const h = makeHarness({
    boardResponse: {
      now: 1000,
      updated: 1000,
      counts: {},
      machines: {
        'worker-1': {
          online: true,
          last_seen: 1000,
          caps: {
            models: [
              { id: 'stale-1', endpoint: 'http://127.0.0.1:8080/v1', tags: ['old'], source: 'declared' },
              { id: 'stale-2', endpoint: 'http://127.0.0.1:8080/v1', tags: [], source: 'guessed' },
            ],
          },
        },
      },
      tasks: {},
      events: [],
    },
    localPortResponses: {},
  });

  try {
    const res = await h.tools.get('board_assess').execute({ force: true });
    assert.equal(res.ok, true);
    assert.deepEqual(res.caps.models, []);
    const capPosts = h.calls.filter((c) => c.url.includes('/api/caps'));
    assert.ok(capPosts.length >= 1);
    assert.deepEqual(capPosts[0].body.caps.models, []);
  } finally {
    h.cleanup();
  }
});

test('v2.9.8：mergeLocalModels 与 collectCaps 保留旧 caps.models 中 LAN/cloud/非四端口本机模型并移除四端口已消失模型', async () => {
  const prev = [
    {
      id: 'qwen35-9b',
      endpoint: 'http://127.0.0.1:8080/v1',
      location: 'local',
      provider: 'local',
      tags: ['fast'],
      source: 'declared',
      loaded: true,
    },
    {
      id: 'gone-local-8080',
      endpoint: 'http://127.0.0.1:8080/v1',
      location: 'local',
      provider: 'local',
      tags: ['old'],
      source: 'declared',
    },
    {
      id: 'lan-llama',
      endpoint: 'http://192.168.1.50:8080/v1',
      location: 'lan',
      provider: '',
      ctx: 32768,
      modalities: ['text', 'vision'],
      tags: ['lan-gpu'],
      source: 'bench',
      loaded: true,
    },
    {
      id: 'cloud-gpt',
      endpoint: 'https://api.example.com/v1',
      location: 'local', // 试图伪造为 local，按 caps-apply 规则必须归一为 cloud
      provider: 'openai',
      ctx: 128000,
      tags: ['cloud'],
      source: 'declared',
      loaded: false,
    },
    {
      id: 'custom-local-9000',
      endpoint: 'http://127.0.0.1:9000/v1',
      location: 'local',
      provider: 'vllm',
      ctx: 16384,
      tags: ['custom-port'],
      source: 'declared',
      loaded: true,
    },
    { id: '', endpoint: 'https://api.example.com/v1' }, // 无效 id 忽略
    { id: 'no-ep', endpoint: '' }, // 无效 endpoint 忽略
  ];

  const merged = mergeLocalModels(
    [{ id: 'qwen35-9b', endpoint: 'http://127.0.0.1:8080/v1' }],
    prev,
  );

  assert.equal(merged.length, 4);
  assert.equal(merged[0].id, 'qwen35-9b');
  assert.equal(merged[0].endpoint, 'http://127.0.0.1:8080/v1');
  assert.deepEqual(merged[0].tags, ['fast']);

  assert.deepEqual(merged[1], {
    id: 'lan-llama',
    endpoint: 'http://192.168.1.50:8080/v1',
    location: 'lan',
    provider: 'lan',
    ctx: 32768,
    modalities: ['text', 'vision'],
    tags: ['lan-gpu'],
    source: 'bench',
    loaded: true,
  });

  assert.deepEqual(merged[2], {
    id: 'cloud-gpt',
    endpoint: 'https://api.example.com/v1',
    location: 'cloud',
    provider: 'openai',
    ctx: 128000,
    modalities: ['text'],
    tags: ['cloud'],
    source: 'declared',
    loaded: false,
  });

  assert.deepEqual(merged[3], {
    id: 'custom-local-9000',
    endpoint: 'http://127.0.0.1:9000/v1',
    location: 'local',
    provider: 'vllm',
    ctx: 16384,
    modalities: ['text'],
    tags: ['custom-port'],
    source: 'declared',
    loaded: true,
  });

  // 端到端验证：四端口扫描为空时，四端口旧模型移除，但 LAN/cloud/非四端口模型保留
  const h = makeHarness({
    boardResponse: {
      now: 1000,
      updated: 1000,
      counts: {},
      machines: {
        'worker-1': {
          online: true,
          last_seen: 1000,
          caps: { models: prev },
        },
      },
      tasks: {},
      events: [],
    },
    localPortResponses: {},
  });

  try {
    const res = await h.tools.get('board_assess').execute({ force: true });
    assert.equal(res.ok, true);
    const ids = res.caps.models.map((m) => m.id);
    assert.deepEqual(ids, ['lan-llama', 'cloud-gpt', 'custom-local-9000']);
  } finally {
    h.cleanup();
  }
});

test('v2.9.8：collectCaps 在 80 个本机模型加 agentModels 时按 7000B 预算从尾部裁剪且整包小于 8192B', async () => {
  const eightyModels = Array.from({ length: 80 }, (_, i) => ({
    id: `local-model-${String(i).padStart(2, '0')}-${'a'.repeat(40)}`,
  }));
  const agentCatalog = Array.from({ length: 50 }, (_, i) => ({
    id: `agent-model-${String(i).padStart(2, '0')}-${'m'.repeat(30)}`,
    provider: 'prov-alpha',
  }));

  const h = makeHarness({
    boardResponse: {
      now: 1000,
      updated: 1000,
      counts: {},
      machines: { 'worker-1': { online: true, last_seen: 1000, caps: { models: [] } } },
      tasks: {},
      events: [],
    },
    localPortResponses: {
      8080: { ok: true, json: async () => ({ data: eightyModels }) },
    },
    applyConfig: {
      workerMode: 'drain',
      worker: { agentEnabled: true, agentProvider: 'prov-alpha' },
    },
    services: {
      llm: {
        listModels: async () => agentCatalog,
      },
    },
  });

  try {
    const res = await h.tools.get('board_assess').execute({ force: true });
    assert.equal(res.ok, true);
    const capPosts = h.calls.filter((c) => c.url.includes('/api/caps') && c.body && c.body.caps && Object.prototype.hasOwnProperty.call(c.body.caps, 'models'));
    assert.ok(capPosts.length >= 1, '应有包含 models 的 /api/caps 上报');
    const postedCaps = capPosts[capPosts.length - 1].body.caps;
    assert.ok(Array.isArray(postedCaps.agentModels) && postedCaps.agentModels.length > 0, '应包含 agentModels');
    assert.ok(Array.isArray(postedCaps.models) && postedCaps.models.length > 0 && postedCaps.models.length < 80, `80 个模型应被从尾部裁剪，实际 ${postedCaps.models && postedCaps.models.length}`);
    assert.equal(postedCaps.models[0].id, eightyModels[0].id, '裁剪应从尾部移除、保留头部模型');
    const bytes = Buffer.byteLength(JSON.stringify(postedCaps), 'utf8');
    assert.ok(bytes <= 7000, `collectCaps 整包应 ≤ 7000B，实际 ${bytes}B`);
    assert.ok(bytes < 8192, `collectCaps 整包应 < 8192B，实际 ${bytes}B`);
  } finally {
    h.cleanup();
  }
});

test('v2.9.8：mergeLocalModels 保留旧 caps.models 的正数值 ctx（无效值归一化为 null）', () => {
  const merged = mergeLocalModels(
    [
      { id: 'm-ok', endpoint: 'http://127.0.0.1:8080/v1' },
      { id: 'm-zero', endpoint: 'http://127.0.0.1:8080/v1' },
      { id: 'm-neg', endpoint: 'http://127.0.0.1:8080/v1' },
      { id: 'm-nan', endpoint: 'http://127.0.0.1:8080/v1' },
    ],
    [
      { id: 'm-ok', endpoint: 'http://127.0.0.1:8080/v1', ctx: '65536' },
      { id: 'm-zero', endpoint: 'http://127.0.0.1:8080/v1', ctx: 0 },
      { id: 'm-neg', endpoint: 'http://127.0.0.1:8080/v1', ctx: -4096 },
      { id: 'm-nan', endpoint: 'http://127.0.0.1:8080/v1', ctx: 'invalid' },
    ],
  );

  assert.equal(merged.length, 4);
  assert.equal(merged[0].ctx, 65536);
  assert.equal(merged[1].ctx, null);
  assert.equal(merged[2].ctx, null);
  assert.equal(merged[3].ctx, null);
});

test('v2.9.8：probeLocalModels 跳过超过 1 MiB 的 content-length 或超大响应文本', async () => {
  let bodyReadOnLargeCL = false;
  const overLimitText = JSON.stringify({ data: [{ id: 'huge-' + 'x'.repeat(1024 * 1024 + 32) }] });
  const models = await probeLocalModels({
    ports: [8080, 8088, 11434],
    fetchImpl: async (url) => {
      if (url === 'http://127.0.0.1:8080/v1/models') {
        return {
          ok: true,
          headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(1024 * 1024 + 1) : null) },
          text: async () => {
            bodyReadOnLargeCL = true;
            return JSON.stringify({ data: [{ id: 'should-not-read' }] });
          },
        };
      }
      if (url === 'http://127.0.0.1:8088/v1/models') {
        return {
          ok: true,
          headers: { get: () => null },
          text: async () => overLimitText,
        };
      }
      return {
        ok: true,
        headers: { get: () => null },
        text: async () => JSON.stringify({ data: [{ id: 'normal-model' }] }),
      };
    },
  });

  assert.equal(bodyReadOnLargeCL, false, 'content-length 超限时应直接跳过不读响应体');
  assert.equal(models.length, 1);
  assert.equal(models[0].id, 'normal-model');
  assert.equal(models[0].endpoint, 'http://127.0.0.1:11434/v1');
});

test('v2.9.8-fix：probeLocalModels 流式读取超 1 MiB 时立即 cancel 并放弃该端口，且按 UTF-8 字节计数', async () => {
  let chunksRead = 0;
  let canceled = false;
  let released = false;
  const chunk300k = Buffer.alloc(300 * 1024, 0x61); // 300 KiB ASCII
  // 400k 个中文字符 = 1,200,000 UTF-8 字节 > 1 MiB，但字符串长度仅 400k < 1 MiB
  const cjkOverByteLimit = JSON.stringify({ data: [{ id: '中'.repeat(400_000) }] });
  // 将一个含多字节 UTF-8 字符的正常 JSON 跨块切分
  const splitPayload = Buffer.from(JSON.stringify({ data: [{ id: '中文-ok-model' }] }), 'utf8');
  const splitIdx = splitPayload.indexOf(Buffer.from('中', 'utf8')) + 1;
  const splitChunks = [splitPayload.subarray(0, splitIdx), splitPayload.subarray(splitIdx)];

  const models = await probeLocalModels({
    ports: [8080, 8088, 11434],
    fetchImpl: async (url) => {
      if (url === 'http://127.0.0.1:8080/v1/models') {
        return {
          ok: true,
          headers: { get: () => null },
          body: {
            getReader() {
              return {
                async read() {
                  chunksRead += 1;
                  return { done: false, value: chunk300k };
                },
                async cancel() {
                  canceled = true;
                },
                releaseLock() {
                  released = true;
                },
              };
            },
          },
        };
      }
      if (url === 'http://127.0.0.1:8088/v1/models') {
        return {
          ok: true,
          headers: { get: () => null },
          text: async () => cjkOverByteLimit,
        };
      }
      let idx = 0;
      return {
        ok: true,
        headers: { get: () => null },
        body: {
          getReader() {
            return {
              async read() {
                if (idx >= splitChunks.length) return { done: true, value: undefined };
                const value = splitChunks[idx];
                idx += 1;
                return { done: false, value };
              },
              async cancel() {},
              releaseLock() {},
            };
          },
        },
      };
    },
  });

  assert.equal(canceled, true, '流式响应超过 1 MiB 必须立即 cancel reader');
  assert.equal(released, true, 'reader 结束时应释放锁');
  assert.ok(chunksRead <= 4, `超过 1 MiB（4×300KiB=1.2MiB）后应立即停止读取，实际读了 ${chunksRead} 块`);
  assert.equal(models.length, 1, '仅正常端口模型应保留（超大流式与超 UTF-8 字节限制的均被跳过）');
  assert.equal(models[0].id, '中文-ok-model');
  assert.equal(models[0].endpoint, 'http://127.0.0.1:11434/v1');
});

test('v2.9.8-fix：collectCaps 7000B 预算裁剪优先丢自动探测本机模型，保留人工 bench/declared 与 LAN/云条目', async () => {
  const scannedModels = [
    { id: 'local-bench-keep' },
    ...Array.from({ length: 59 }, (_, i) => ({
      id: `auto-local-${String(i).padStart(2, '0')}-${'a'.repeat(40)}`,
    })),
  ];
  const agentCatalog = Array.from({ length: 40 }, (_, i) => ({
    id: `agent-model-${String(i).padStart(2, '0')}-${'m'.repeat(30)}`,
    provider: 'prov-alpha',
  }));

  const h = makeHarness({
    boardResponse: {
      now: 1000,
      updated: 1000,
      counts: {},
      machines: {
        'worker-1': {
          online: true,
          last_seen: 1000,
          caps: {
            models: [
              {
                id: 'local-bench-keep',
                endpoint: 'http://127.0.0.1:8080/v1',
                location: 'local',
                provider: 'local',
                source: 'bench',
                tags: ['fast'],
              },
              {
                id: 'lan-bench-keep',
                endpoint: 'http://192.168.1.50:8080/v1',
                location: 'lan',
                provider: 'lan',
                source: 'bench',
                tags: ['code'],
              },
              {
                id: 'cloud-declared-keep',
                endpoint: 'https://api.example.com/v1',
                location: 'cloud',
                provider: 'openai',
                source: 'declared',
                tags: ['reason'],
              },
            ],
          },
        },
      },
      tasks: {},
      events: [],
    },
    localPortResponses: {
      8080: { ok: true, json: async () => ({ data: scannedModels }) },
    },
    applyConfig: {
      workerMode: 'drain',
      worker: { agentEnabled: true, agentProvider: 'prov-alpha' },
    },
    services: {
      llm: {
        listModels: async () => agentCatalog,
      },
    },
  });

  try {
    const res = await h.tools.get('board_assess').execute({ force: true });
    assert.equal(res.ok, true);
    const capPosts = h.calls.filter((c) => c.url.includes('/api/caps') && c.body && c.body.caps && Object.prototype.hasOwnProperty.call(c.body.caps, 'models'));
    assert.ok(capPosts.length >= 1, '应有包含 models 的 /api/caps 上报');
    const postedCaps = capPosts[capPosts.length - 1].body.caps;
    const ids = postedCaps.models.map((m) => m.id);
    assert.ok(ids.includes('local-bench-keep'), '人工 bench 的本机模型应被优先保留');
    assert.ok(ids.includes('lan-bench-keep'), '尾部保留的 LAN bench 模型不应被优先砍掉');
    assert.ok(ids.includes('cloud-declared-keep'), '尾部保留的云端 declared 模型不应被优先砍掉');
    assert.ok(postedCaps.models.length < 62, '自动探测本机模型应被裁剪以满足 7000B 预算');
    const bytes = Buffer.byteLength(JSON.stringify(postedCaps), 'utf8');
    assert.ok(bytes <= 7000, `collectCaps 整包应 ≤ 7000B，实际 ${bytes}B`);
  } finally {
    h.cleanup();
  }
});
