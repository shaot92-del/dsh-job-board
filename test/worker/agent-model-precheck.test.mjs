// AUD-01 / AUD-02：agent 派发前模型预检与 provider 模型不支持错误映射回归测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAgentRunner, createDshAgentHost } from '../../lib/worker/agent-runner.js';

const AGENT_ROOT = os.homedir();

function makeStateDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jb-model-precheck-'));
}

function makeFakeHost(opts = {}) {
  const calls = [];
  const agent = {
    cancel() { calls.push(['agent.cancel']); },
    followup(payload) { calls.push(['followup', payload]); },
  };
  const host = {
    calls,
    available: () => ({ ok: true, reason: '' }),
    async start(spec) {
      calls.push(['start', spec]);
      if (opts.startError) throw new Error(opts.startError);
      return { agent, dispose: async () => calls.push(['dispose']) };
    },
    async deliver(a, text) {
      calls.push(['deliver', text]);
    },
    async waitIdle() {
      calls.push(['waitIdle']);
    },
    cancel() { calls.push(['host.cancel']); },
    finalText() { return opts.text === undefined ? 'OK' : opts.text; },
    popError() { return opts.error || ''; },
  };
  if (typeof opts.listModels === 'function') {
    host.listModels = opts.listModels;
  }
  return { host, calls };
}

function makeConfig(extra = {}) {
  return {
    agentEnabled: true,
    agentPreset: 'standard',
    agentTools: { allowedPresets: ['standard'] },
    agentCwdRoot: AGENT_ROOT,
    allowUnscopedCwd: false,
    agentTimeoutMs: 5000,
    agentApproval: 'auto',
    agentProvider: 'deepseek-account',
    agentModel: 'deepseek-flash',
    agentAllowlist: [{ id: 'all', goalPrefix: '' }],
    agentBudgetMaxPerDay: 20,
    ...extra,
  };
}

test('AUD-01 用例 1：listModels 返回 [deepseek-flash]，请求本机模型 qwen35-2b → blocked + agent-model-unavailable', async () => {
  const stateDir = makeStateDir();
  try {
    const { host, calls } = makeFakeHost({
      listModels: async () => ['deepseek-flash'],
    });
    const runner = createAgentRunner({ host, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud01-1', goal: '只回答 OK', model: 'qwen35-2b' });
    assert.equal(res.status, 'blocked');
    assert.equal(res.reason, 'agent-model-unavailable');
    assert.ok(res.note.includes('deepseek-account/qwen35-2b'), `note 应含请求模型，实际：${res.note}`);
    assert.ok(res.note.includes('deepseek-flash'), `note 应含可用模型列表，实际：${res.note}`);
    assert.ok(res.note.includes('caps.models 只是探测清单，不代表 agent 通道'), `note 应含 caps.models 提示，实际：${res.note}`);
    assert.equal(calls.filter((c) => c[0] === 'start').length, 0, '预检拦截时不得调用 host.start');
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AUD-01 用例 2：listModels 返回 [deepseek-flash]，请求 deepseek-flash → 正常 start', async () => {
  const stateDir = makeStateDir();
  try {
    const { host, calls } = makeFakeHost({
      listModels: async () => ['deepseek-flash'],
    });
    const runner = createAgentRunner({ host, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud01-2', goal: '只回答 OK', model: 'deepseek-flash' });
    assert.equal(res.status, 'done');
    const starts = calls.filter((c) => c[0] === 'start');
    assert.equal(starts.length, 1);
    assert.equal(starts[0][1].provider, 'deepseek-account');
    assert.equal(starts[0][1].model, 'deepseek-flash');
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AUD-01 用例 3：无 listModels 时不误伤，照常调用 host.start', async () => {
  const stateDir = makeStateDir();
  try {
    const { host, calls } = makeFakeHost();
    const runner = createAgentRunner({ host, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud01-3', goal: '只回答 OK', model: 'qwen35-2b' });
    assert.equal(res.status, 'done');
    assert.equal(calls.filter((c) => c[0] === 'start').length, 1);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AUD-01 用例 4：无 listModels 且 host.start 抛 supported API model names → blocked + agent-model-unavailable', async () => {
  const stateDir = makeStateDir();
  try {
    const { host } = makeFakeHost({
      startError: 'The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed qwen35-2b',
    });
    const runner = createAgentRunner({ host, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud01-4', goal: '只回答 OK', model: 'qwen35-2b' });
    assert.equal(res.status, 'blocked');
    assert.equal(res.reason, 'agent-model-unavailable');
    assert.ok(res.note.includes('deepseek-account/qwen35-2b'), `note 应含请求模型，实际：${res.note}`);
    assert.ok(res.note.includes('deepseek-flash'), `note 应提取可用模型，实际：${res.note}`);
    assert.ok(res.note.includes('caps.models 只是探测清单，不代表 agent 通道'), `note 应含 caps.models 提示，实际：${res.note}`);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AUD-02 用例 5：已知集合 [deepseek-flash]，请求不存在模型 no-such-model-xyz → blocked + agent-model-unknown', async () => {
  const stateDir = makeStateDir();
  try {
    const { host, calls } = makeFakeHost({
      listModels: async () => ['deepseek-flash'],
    });
    const runner = createAgentRunner({ host, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud02-5', goal: '只回答 OK', model: 'no-such-model-xyz' });
    assert.equal(res.status, 'blocked');
    assert.equal(res.reason, 'agent-model-unknown');
    assert.ok(res.note.includes('模型 no-such-model-xyz 不在在线清单'), `note 应含未知模型提示，实际：${res.note}`);
    assert.ok(res.note.includes('deepseek-flash'), `note 应含在线模型列表，实际：${res.note}`);
    assert.ok(res.note.includes('面板'), `note 应含面板改模型指引，实际：${res.note}`);
    assert.equal(calls.filter((c) => c[0] === 'start').length, 0);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AUD-02 用例 6：provider/model 写法 deepseek-account/deepseek-flash 命中 → 正常派发', async () => {
  const stateDir = makeStateDir();
  try {
    const { host, calls } = makeFakeHost({
      listModels: async (prov) => (prov === 'deepseek-account' ? ['deepseek-flash', 'deepseek-v4-pro'] : []),
    });
    const runner = createAgentRunner({ host, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud02-6', goal: '只回答 OK', model: 'deepseek-account/deepseek-flash' });
    assert.equal(res.status, 'done');
    const starts = calls.filter((c) => c[0] === 'start');
    assert.equal(starts.length, 1);
    assert.equal(starts[0][1].provider, 'deepseek-account');
    assert.equal(starts[0][1].model, 'deepseek-flash');
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AUD-01/02 补充：listModels 超过 8 项截断到 8 个，且 createDshAgentHost 从 ctx.providers 读取目录', async () => {
  const stateDir = makeStateDir();
  try {
    const many = Array.from({ length: 12 }, (_, i) => `m-${i + 1}`);
    const { host } = makeFakeHost({ listModels: async () => many });
    const runner = createAgentRunner({ host, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud-trunc', goal: '只回答 OK', model: 'no-such-model-xyz' });
    assert.equal(res.status, 'blocked');
    assert.ok(res.note.includes('m-8'), '前 8 个模型应在提示中');
    assert.ok(!res.note.includes('m-9'), '第 9 个及以后模型应截断');

    const dshHost = createDshAgentHost({
      ctx: {
        agentLoop: { createAgent: async () => ({}) },
        sessions: { get: () => null },
        providers: { listModels: (p) => (p === 'deepseek-account' ? ['deepseek-flash', { id: 'deepseek-v4-pro' }] : []) },
      },
      config: makeConfig(),
    });
    const got = await dshHost.listModels('deepseek-account');
    assert.deepEqual(got, ['deepseek-flash', 'deepseek-v4-pro']);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('AUD-01/02 校验加固：provider 容器（ctx.providers.models=[{id:…}]）不得被当成模型清单', async () => {
  const hostWithContainers = createDshAgentHost({
    ctx: {
      agentLoop: { createAgent: async () => ({}) },
      sessions: { get: () => null },
      providers: { models: [{ id: 'deepseek-account' }, { id: 'local' }] },
    },
    config: makeConfig(),
  });
  assert.equal(await hostWithContainers.listModels('deepseek-account'), null, '容器 id 不能当模型名返回');

  const hostWithNested = createDshAgentHost({
    ctx: {
      agentLoop: { createAgent: async () => ({}) },
      sessions: { get: () => null },
      providers: { models: [{ id: 'deepseek-account', models: ['deepseek-flash'] }, { id: 'local', models: [] }] },
    },
    config: makeConfig(),
  });
  assert.deepEqual(await hostWithNested.listModels('deepseek-account'), ['deepseek-flash']);

  // 大小写不敏感：目录写 DeepSeek-Flash、请求写 deepseek-flash 仍应命中。
  const { host: caseHost, calls: caseCalls } = makeFakeHost({ listModels: async () => ['DeepSeek-Flash'] });
  const stateDir = makeStateDir();
  try {
    const runner = createAgentRunner({ host: caseHost, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-aud-case', goal: '只回答 OK', model: 'deepseek-account/deepseek-flash' });
    assert.equal(res.status, 'done', '大小写不同的合法模型不应被拦');
    assert.equal(caseCalls.filter((c) => c[0] === 'start').length, 1);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('v2.9.4 P2：strict ctx 读属性抛 without inject 但 ctx.get("llm") 可用时，readService 走 ctx.get 优先且模型预检仍生效', async () => {
  const stateDir = makeStateDir();
  try {
    const services = {
      agentLoop: { createAgent: async () => ({}) },
      sessions: { get: () => null },
      llm: { listModels: (p) => (p === 'deepseek-account' ? ['deepseek-flash'] : []) },
    };
    // 模拟 DSH 0.3.0-rc.2 Cordis 4.2 严格代理：未在 inject 声明的属性直接访问抛 without inject，
    // 但 ctx.get(key) 可读取已注册服务。
    const strictCtx = new Proxy(
      {
        get(key) {
          return services[key];
        },
      },
      {
        get(target, prop, receiver) {
          if (prop === 'get') return target.get;
          if (prop === 'on' || prop === 'root' || typeof prop === 'symbol') return undefined;
          throw new Error(`cannot get property "${String(prop)}" without inject`);
        },
      },
    );

    const dshHost = createDshAgentHost({ ctx: strictCtx, config: makeConfig() });
    assert.deepEqual(dshHost.available(), { ok: true, reason: '' });
    const got = await dshHost.listModels('deepseek-account');
    assert.deepEqual(got, ['deepseek-flash']);

    // 端到端预检：createAgentRunner 挂载该 host，请求未在清单的本地模型时应被 AUD-01 拦截
    const runner = createAgentRunner({ host: dshHost, config: makeConfig(), stateDir });
    const res = await runner.run({ taskId: 'bd-p294-strict-ctx', goal: '只回答 OK', model: 'qwen35-2b' });
    assert.equal(res.status, 'blocked');
    assert.equal(res.reason, 'agent-model-unavailable');
    assert.ok(res.note.includes('deepseek-flash'), `note 应含可用模型，实际：${res.note}`);

    // 优先级验证：ctx.get(key) 与 ctx[key] 同时存在时优先走 ctx.get(key)
    const priorityCtx = {
      agentLoop: { createAgent: async () => ({}) },
      sessions: { get: () => null },
      llm: { listModels: () => ['from-prop'] },
      get(key) {
        if (key === 'llm') return { listModels: () => ['from-get'] };
        return undefined;
      },
    };
    const priorityHost = createDshAgentHost({ ctx: priorityCtx, config: makeConfig() });
    assert.deepEqual(await priorityHost.listModels('deepseek-account'), ['from-get']);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
