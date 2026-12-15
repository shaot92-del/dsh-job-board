// v2.9.8 回归测试：collectCaps 自动扫描本机模型端点（127.0.0.1:8080/8088/11434/1234），
// 保留板子旧 caps.models 人工编辑字段，旧快照读取失败时不覆盖，扫描为空时上报 models: []。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, LOCAL_MODEL_PORTS, probeLocalModels, mergeLocalModels } from '../../lib/index.js';

function makeHarness({ boardResponse, localPortResponses = {} }) {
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
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  };
  const dispose = apply(ctx, {
    boardUrl: 'http://127.0.0.1:18965',
    machine: 'gt14',
    token: 'tok-test',
    autoDispatch: false,
    dispatchAsk: true,
    petImage: '',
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
  const models = await probeLocalModels({
    timeoutMs: 50,
    fetchImpl: async (url, init) => {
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
      return { ok: false, status: 503, text: async () => '' };
    },
  });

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
        GT14: {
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
        GT14: {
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
