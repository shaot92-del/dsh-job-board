// v2.10.7：DSH 0.4.0 `ctx.agents.create` 路径 + 0.3.x `ctx.agentLoop.createAgent` 回退。
//
// 真实 0.4.0 API（app.asar 内 dsh-agent/src/index.ts）：
//   agents.create({ sessionId?, meta?, agentOptions?, setup?, signal? }) -> Promise<{ agent, dispose() }>
//   setup(agentCtx, agent) 由 AgentLoop 在 agent 发布前调用；preset 不会按 meta.agentPreset 自动挂载，
//   必须像 dsh-api-session-controller 一样在 setup 里 `await agentPresets.mount(agentCtx, resolvedId)`。
//   Agent.cancel(cause, options?) 的 cause 必填；旧版 0.3.x 无参。
// 这里不连真 DSH：用假 host/假服务把「传什么、何时挂、怎么取消、失败怎么传播」钉死。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createAgentRunner, createDshAgentHost } from '../../lib/worker/agent-runner.js';

const SESSION_ID = 'worker-040-modern';

function tempStateDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-agent040-'));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  return dir;
}

function agentConfig(stateDir, extra = {}) {
  return {
    agentEnabled: true,
    agentPreset: 'test-preset',
    agentTools: { allowedPresets: ['test-preset'] },
    agentCwdRoot: os.homedir(),
    allowUnscopedCwd: false,
    agentTimeoutMs: 4000,
    agentProvider: 'deepseek-account',
    agentModel: 'deepseek-flash',
    agentAllowlist: [{ id: 'test-allow', matchAll: true }],
    agentApproval: 'auto',
    agentBudgetPerDay: 20,
    stateDir,
    ...extra,
  };
}

function makeModernRig(opts = {}) {
  const calls = {
    resolve: [],
    mount: [],
    create: [],
    followup: [],
    cancel: [],
    dispose: 0,
    idle: 0,
    event: '',
    handler: null,
    legacyCreate: 0,
    whenIdle: null,
    onFollowup: null,
    onCancel: null,
    resolveError: opts.resolveError || null,
    createError: opts.createError || null,
  };
  const agent = {
    id: opts.agentId || SESSION_ID,
    session: null,
    async followup(payload) {
      calls.followup.push(payload);
      if (calls.onFollowup) await calls.onFollowup(payload, agent);
    },
    whenIdle() {
      calls.idle += 1;
      return calls.whenIdle ? calls.whenIdle() : Promise.resolve();
    },
    cancel(...args) {
      calls.cancel.push({ cause: args[0], options: args[1], argc: args.length });
      if (calls.onCancel) calls.onCancel(args);
    },
  };
  const session = {
    id: agent.id,
    // DSH 0.4.0：ownEvents 已弃用，最终文本改读异步 readEvents()；这里让 ownEvents 抛错以钉住不再调用它。
    ownEvents: () => { throw new Error('deprecated ownEvents must not be used when readEvents is available'); },
    readEvents: async () => [
      {
        type: 'assistant/message',
        data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '最终文本' }] } },
      },
    ],
  };
  agent.session = session;

  const services = {};
  const presets = {
    async resolve(id) {
      calls.resolve.push(id);
      if (calls.resolveError) throw calls.resolveError;
      return { id: opts.resolvedId || id };
    },
    async mount(agentCtx, id) {
      calls.mount.push([agentCtx, id]);
      return { id };
    },
  };
  services.agents = {
    async create(request) {
      calls.create.push(request);
      if (calls.createError) throw calls.createError;
      return {
        agent,
        async dispose() {
          calls.dispose += 1;
        },
      };
    },
  };
  if (opts.withPresets !== false) services.agentPresets = presets;

  const ctx = {
    get(name) {
      return services[name];
    },
    on(event, handler) {
      calls.event = event;
      calls.handler = handler;
      return () => {
        if (calls.handler === handler) calls.handler = null;
      };
    },
    // 若实现误回退到旧 API，这里会留下痕迹并显式失败。
    agentLoop: {
      async createAgent() {
        calls.legacyCreate += 1;
        throw new Error('legacy createAgent must not be used when ctx.agents.create is available');
      },
    },
  };
  return { ctx, calls, agent, session, services };
}

// ── ① 0.4.0 新路径 ────────────────────────────────────────────────────────────
test('DSH040-01 0.4.0 新路径：agents.create 参数、preset setup 挂载、followup/文本/错误归因与带 cause 取消', async () => {
  const rig = makeModernRig({ resolvedId: 'preset-resolved-7' });
  const host = createDshAgentHost({
    ctx: rig.ctx,
    config: { agentPreset: '  preset-alias  ', agentSourceKind: 'cordis-host-runner' },
  });
  assert.deepEqual(host.available(), { ok: true, reason: '' });

  const ac = new AbortController();
  const handle = await host.start({
    sessionId: SESSION_ID,
    cwd: os.homedir(),
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    signal: ac.signal,
  });
  assert.equal(handle.agent, rig.agent);
  assert.equal(rig.calls.legacyCreate, 0, '有 agents.create 时不得调用旧版 createAgent');
  assert.equal(rig.calls.create.length, 1);
  const req = rig.calls.create[0];
  assert.deepEqual(Object.keys(req).sort(), ['agentOptions', 'meta', 'sessionId', 'setup', 'signal']);
  assert.equal(req.sessionId, SESSION_ID);
  assert.deepEqual(req.meta, { cwd: os.homedir(), agentPreset: 'preset-resolved-7' });
  assert.deepEqual(req.agentOptions, { provider: 'deepseek-account', model: 'deepseek-flash' });
  assert.equal(req.signal, ac.signal);
  assert.equal(typeof req.setup, 'function');
  assert.deepEqual(rig.calls.resolve, ['preset-alias'], 'resolve 应收到配置里的 preset id');
  assert.equal(rig.calls.mount.length, 0, 'mount 必须留给 setup 在 agent 发布前调用');

  const agentCtx = { marker: 'agent-scope' };
  const commit = await req.setup(agentCtx, rig.agent);
  assert.equal(commit, undefined, 'setup 只挂 preset，不应返回伪 commit');
  assert.equal(rig.calls.mount.length, 1);
  assert.equal(rig.calls.mount[0][0], agentCtx);
  assert.equal(rig.calls.mount[0][1], 'preset-resolved-7', 'mount 用 resolve 后的 id');

  await host.deliver(handle.agent, '核对 0.4 API');
  assert.equal(rig.calls.followup.length, 1);
  const msg = rig.calls.followup[0];
  assert.equal(msg.role, 'user');
  assert.ok(msg.id && typeof msg.id === 'string', 'followup 必须带 id');
  assert.deepEqual(msg.content, [{ type: 'text', text: '核对 0.4 API' }]);
  assert.deepEqual(msg.source, { kind: 'cordis-host-runner' });

  await host.waitIdle(handle.agent);
  assert.equal(rig.calls.idle, 1);
  // 0.4.0 的 agent.session.readEvents() 直接可用；fake ctx 没有 sessions 服务也必须取到文本。
  assert.equal(await host.finalText(handle.agent, SESSION_ID), '最终文本');
  assert.equal(host.popError(SESSION_ID), '');

  assert.equal(rig.calls.event, 'agent/error');
  rig.calls.handler({ agent: handle.agent, turn: 1, step: 2, error: new Error('provider exploded') });
  assert.equal(host.popError(SESSION_ID), 'provider exploded');
  assert.equal(host.popError(SESSION_ID), '', '错误取一次即清');

  host.cancel(handle.agent);
  assert.equal(rig.calls.cancel.length, 1);
  assert.equal(rig.calls.cancel[0].argc, 1);
  assert.deepEqual(rig.calls.cancel[0].cause, { kind: 'user' }, '0.4.0 cancel 必须带合法 cause');
});

// ── ② 0.3.x 回退 ─────────────────────────────────────────────────────────────
test('DSH040-02 0.3.x 回退：ctx.agents 缺失时走 agentLoop.createAgent(ctx, options)，cancel 保持无参', async () => {
  const seen = { options: null, sameCtx: false, followup: null, idle: 0, cancelArgc: -1, event: '' };
  const legacyAgent = {
    id: 'legacy-agent-9',
    async followup(payload) {
      seen.followup = payload;
    },
    async whenIdle() {
      seen.idle += 1;
    },
    cancel(...args) {
      seen.cancelArgc = args.length;
    },
  };
  const session = {
    ownEvents: () => [{ type: 'assistant/message', blocks: [{ type: 'text', text: '旧版最终文本' }] }],
  };
  const ctx = {
    agentLoop: {
      async createAgent(ownerCtx, options) {
        seen.sameCtx = ownerCtx === ctx;
        seen.options = options;
        return {
          agent: legacyAgent,
          async dispose() {},
        };
      },
    },
    sessions: { get: (id) => (id === 'worker-legacy-1' ? session : null) },
    on(event, handler) {
      seen.event = event;
      seen.handler = handler;
      return () => {};
    },
  };
  const host = createDshAgentHost({
    ctx,
    config: { agentPreset: 'test-preset', agentSourceKind: 'cordis-host-runner' },
  });
  assert.deepEqual(host.available(), { ok: true, reason: '' });

  const signal = new AbortController().signal;
  const handle = await host.start({
    sessionId: 'worker-legacy-1',
    cwd: os.homedir(),
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    signal,
  });
  assert.equal(seen.sameCtx, true, '旧版第一个参数必须是插件 ctx');
  assert.equal('setup' in seen.options, false, '旧版 createAgent 不得收到 0.4.0 的 setup 选项');
  assert.deepEqual(Object.keys(seen.options).sort(), ['agentOptions', 'meta', 'sessionId', 'signal']);
  assert.deepEqual(seen.options, {
    sessionId: 'worker-legacy-1',
    meta: { cwd: os.homedir(), agentPreset: 'test-preset' },
    agentOptions: { provider: 'deepseek-account', model: 'deepseek-flash' },
    signal,
  });

  await host.deliver(handle.agent, '旧版任务');
  assert.equal(seen.followup.role, 'user');
  assert.deepEqual(seen.followup.source, { kind: 'cordis-host-runner' });
  await host.waitIdle(handle.agent);
  assert.equal(seen.idle, 1);
  assert.equal(await host.finalText(handle.agent, 'worker-legacy-1'), '旧版最终文本', '旧版从 sessions.get 读 ownEvents 事件');
  seen.handler({ agent: { id: 'legacy-agent-9' }, error: { message: 'legacy boom' } });
  assert.equal(host.popError('worker-legacy-1'), 'legacy boom');
  host.cancel(handle.agent);
  assert.equal(seen.cancelArgc, 0, '旧版 cancel() 必须保持无参调用');
});

// ── ③ 服务晚注册 ─────────────────────────────────────────────────────────────
test('DSH040-03 服务晚注册：同一 host 先不可用 → 旧版可用 → 装上 0.4.0 服务后优先走 agents.create，取消按各自路径', async () => {
  const services = {};
  const ctx = {
    get(name) {
      return services[name];
    },
    on() {
      return () => {};
    },
  };
  const host = createDshAgentHost({ ctx, config: { agentPreset: 'test-preset' } });
  assert.equal(host.available().ok, false, '启动时服务全无 → 不可用');
  await assert.rejects(
    () => host.start({ sessionId: 'worker-late-0', cwd: os.homedir() }),
    /agent-unavailable/,
  );

  // 旧版服务晚注册：同一个 host 立刻可用（不缓存 null）。
  const legacySeen = { calls: 0 };
  const legacyAgent = {
    id: 'legacy-late-1',
    async followup() {},
    async whenIdle() {},
    cancel(...args) {
      legacySeen.cancelArgc = args.length;
    },
  };
  services.agentLoop = {
    async createAgent(ownerCtx, options) {
      legacySeen.calls += 1;
      legacySeen.options = options;
      legacySeen.sameCtx = ownerCtx === ctx;
      return { agent: legacyAgent, async dispose() {} };
    },
  };
  services.sessions = { get: () => null };
  assert.deepEqual(host.available(), { ok: true, reason: '' });
  const legacyHandle = await host.start({ sessionId: 'worker-late-1', cwd: os.homedir() });
  assert.equal(legacySeen.calls, 1);
  assert.equal(legacySeen.sameCtx, true);
  assert.equal(legacyHandle.agent, legacyAgent);
  assert.deepEqual(legacySeen.options.meta, { cwd: os.homedir(), agentPreset: 'test-preset' });

  // 0.4.0 服务随后注册：同一个 host 必须改走 agents.create。
  const modernSeen = { create: [], resolve: [], mount: [], cancel: [] };
  const modernAgent = {
    id: 'worker-late-2',
    session: { id: 'worker-late-2', ownEvents: () => [] },
    async followup() {},
    async whenIdle() {},
    cancel(cause) {
      modernSeen.cancel.push(cause);
    },
  };
  const lateAgentCtx = { marker: 'late-agent-scope' };
  services.agents = {
    async create(request) {
      modernSeen.create.push(request);
      // 真实 AgentLoop 在 agents.create 内部、agent 发布前调用 setup。
      await request.setup(lateAgentCtx, modernAgent);
      return { agent: modernAgent, async dispose() {} };
    },
  };
  services.agentPresets = {
    async resolve(id) {
      modernSeen.resolve.push(id);
      return { id: 'test-preset-v2' };
    },
    async mount(agentCtx, id) {
      modernSeen.mount.push([agentCtx, id]);
    },
  };
  assert.deepEqual(host.available(), { ok: true, reason: '' });
  const modernHandle = await host.start({ sessionId: 'worker-late-2', cwd: os.homedir() });
  assert.equal(modernHandle.agent, modernAgent);
  assert.equal(modernSeen.create.length, 1, '晚装 agents 服务后同一个 host 必须优先新 API');
  assert.equal(legacySeen.calls, 1, '旧 API 不再被调用');
  assert.deepEqual(modernSeen.resolve, ['test-preset']);
  assert.deepEqual(modernSeen.mount, [[lateAgentCtx, 'test-preset-v2']]);
  assert.equal(modernSeen.create[0].meta.agentPreset, 'test-preset-v2');
  assert.equal(modernSeen.create[0].agentOptions, undefined, '未指定 provider/model 时不传空 agentOptions');

  // 新建路径的 agent 用 {kind:'user'}；晚注册前建的旧 handle 仍走无参 cancel。
  host.cancel(modernHandle.agent);
  assert.deepEqual(modernSeen.cancel, [{ kind: 'user' }]);
  host.cancel(legacyHandle.agent);
  assert.equal(legacySeen.cancelArgc, 0);

  // 属性式 ctx（无 get）同样不缓存 null：先缺后补后可用。
  const propCtx = {
    on() {
      return () => {};
    },
  };
  const propHost = createDshAgentHost({ ctx: propCtx, config: { agentPreset: 'test-preset' } });
  assert.equal(propHost.available().ok, false);
  propCtx.agents = { async create() { return { agent: modernAgent, async dispose() {} }; } };
  propCtx.agentPresets = { async resolve() { return { id: 'test-preset' }; }, async mount() {} };
  assert.deepEqual(propHost.available(), { ok: true, reason: '' });
});

// ── ④ 二者均不可用 ───────────────────────────────────────────────────────────
test('DSH040-04 二者均不可用：available 明确报缺、start 拒绝、runner 归 agent-unavailable 且不耗预算', async (t) => {
  const ctx = {
    on() {
      return () => {};
    },
  };
  const host = createDshAgentHost({ ctx, config: { agentPreset: 'test-preset' } });
  const av = host.available();
  assert.equal(av.ok, false);
  assert.match(av.reason, /ctx\.agents\.create/);
  assert.match(av.reason, /ctx\.agentLoop\.createAgent/);
  await assert.rejects(
    () => host.start({ sessionId: 'worker-none-1', cwd: os.homedir() }),
    /agent-unavailable/,
  );

  const runner = createAgentRunner({ host, config: agentConfig(tempStateDir(t)) });
  const out = await runner.run(
    { goal: '检查不可用路径', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'none-040' },
  );
  assert.equal(out.status, 'blocked');
  assert.equal(out.stage, 'agent');
  assert.equal(out.reason, 'agent-unavailable');
  assert.equal(out.result, null);
  assert.equal(out.text, '');
  assert.equal(out.sessionId, '');
  assert.match(out.note, /reason=agent-unavailable/);
  assert.match(out.note, /agents\.create/);
  assert.equal(runner.budget.peek().used, 0, '不可用不得扣预算');
});

// ── 新路径的 fail-closed：缺配置 / 缺 preset 服务 ─────────────────────────────
test('DSH040-05 0.4.0 未配置 preset：agent-preset-required，绝不无 preset 启动', async () => {
  const rig = makeModernRig();
  const host = createDshAgentHost({ ctx: rig.ctx, config: {} });
  const av = host.available();
  assert.equal(av.ok, false);
  assert.match(av.reason, /^agent-preset-required:/);
  await assert.rejects(() => host.start({ sessionId: SESSION_ID }), /agent-preset-required/);
  assert.equal(rig.calls.create.length, 0);
  assert.deepEqual(rig.calls.resolve, []);
  // 仅空白的 preset 等同未配置，绝不能把空白 id 送去 resolve/mount。
  const blankHost = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: '   ' } });
  assert.match(blankHost.available().reason, /^agent-preset-required:/);
});

test('DSH040-06 0.4.0 缺 agentPresets 服务：agent-preset-unavailable（fail-closed），runner 不扣预算', async (t) => {
  const rig = makeModernRig({ withPresets: false });
  const host = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: 'test-preset' } });
  const av = host.available();
  assert.equal(av.ok, false);
  assert.match(av.reason, /^agent-preset-unavailable:/);
  await assert.rejects(
    () => host.start({ sessionId: SESSION_ID, cwd: os.homedir(), provider: 'p', model: 'm' }),
    /agent-preset-unavailable/,
  );
  assert.equal(rig.calls.create.length, 0, '无法挂 preset 时不得调 agents.create');

  const runner = createAgentRunner({ host, config: agentConfig(tempStateDir(t)) });
  const out = await runner.run(
    { goal: '检查 preset fail-closed', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'preset-040' },
  );
  assert.equal(out.status, 'blocked');
  assert.equal(out.reason, 'agent-preset-unavailable');
  assert.equal(out.result, null);
  assert.match(out.note, /agent-preset-unavailable/);
  assert.equal(rig.calls.create.length, 0);
  assert.equal(runner.budget.peek().used, 0);
});

// ── ⑤ runner 行为层：取消 / 超时 / 运行期错误 / 启动失败 ──────────────────────
test('DSH040-07 0.4.0 runner 取消：外部 abort 立即以 canceled 收敛、cancel({kind:"user"})、释放 handle', async (t) => {
  const rig = makeModernRig();
  let releaseIdle;
  let startedResolve;
  const idleStarted = new Promise((resolve) => {
    startedResolve = resolve;
  });
  rig.calls.whenIdle = () =>
    new Promise((resolve) => {
      releaseIdle = resolve;
      startedResolve();
    });
  rig.calls.onCancel = () => {
    if (releaseIdle) releaseIdle('canceled');
  };
  const host = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: 'test-preset' } });
  const runner = createAgentRunner({ host, config: agentConfig(tempStateDir(t), { agentTimeoutMs: 4000 }) });
  const ac = new AbortController();
  const p = runner.run(
    { goal: '取消我', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'cancel-040', signal: ac.signal },
  );
  await idleStarted;
  const t0 = Date.now();
  ac.abort();
  const out = await p;
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1500, `abort 必须立刻收敛（实际 ${elapsed}ms），不能等 4s 超时`);
  assert.equal(out.status, 'blocked');
  assert.equal(out.reason, 'canceled');
  assert.match(out.note, /reason=canceled/);
  assert.equal(out.result, null);
  assert.equal(rig.calls.idle, 1);
  assert.deepEqual(rig.calls.cancel.map((c) => c.cause), [{ kind: 'user' }]);
  assert.equal(rig.calls.dispose, 1, '取消后必须 dispose 释放 handle');
});

test('DSH040-08 0.4.0 runner 超时：以 failed/timeout 收敛、真正 cancel 并释放 handle', async (t) => {
  const rig = makeModernRig();
  let releaseIdle;
  rig.calls.whenIdle = () =>
    new Promise((resolve) => {
      releaseIdle = resolve;
    });
  rig.calls.onCancel = () => {
    if (releaseIdle) releaseIdle('canceled');
  };
  const host = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: 'test-preset' } });
  const runner = createAgentRunner({ host, config: agentConfig(tempStateDir(t), { agentTimeoutMs: 80 }) });
  const out = await runner.run(
    { goal: '超时我', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'timeout-040' },
  );
  assert.equal(out.status, 'failed');
  assert.equal(out.reason, 'timeout');
  assert.match(out.note, /reason=timeout/);
  assert.equal(out.result, null);
  assert.equal(rig.calls.idle, 1);
  assert.deepEqual(rig.calls.cancel.map((c) => c.cause), [{ kind: 'user' }]);
  assert.equal(rig.calls.dispose, 1, '超时后必须 dispose 释放 handle');
});

test('DSH040-09 0.4.0 运行期错误：agent/error 的 {agent,turn,step,error} 载荷归到本会话，报 agent-error 不伪装 done', async (t) => {
  const rig = makeModernRig();
  rig.calls.onFollowup = (_payload, agent) => {
    rig.calls.handler({ agent, turn: 1, step: 2, error: new Error('provider exploded') });
  };
  const host = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: 'test-preset' } });
  const runner = createAgentRunner({ host, config: agentConfig(tempStateDir(t)) });
  const out = await runner.run(
    { goal: '触发运行期错误', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'error-040' },
  );
  assert.equal(out.status, 'failed');
  assert.equal(out.reason, 'agent-error');
  assert.match(out.note, /provider exploded/);
  assert.equal(out.result, null);
  assert.equal(rig.calls.dispose, 1, '失败也必须 dispose 释放 handle');
  assert.equal(rig.calls.cancel.length, 0, '未取消时不应误调 cancel');
});

test('DSH040-10 0.4.0 启动失败：preset 解析异常与 agents.create 拒绝都向上传播，runner 报 agent-start-failed 并退预算', async (t) => {
  const stateDir = tempStateDir(t);

  // preset.resolve 抛错 → 不得继续 create；runner 失败可辨、预算退回。
  {
    const rig = makeModernRig({ resolveError: new Error('preset "test-preset" not found') });
    const host = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: 'test-preset' } });
    await assert.rejects(
      () => host.start({ sessionId: SESSION_ID, cwd: os.homedir() }),
      /preset "test-preset" not found/,
    );
    assert.equal(rig.calls.create.length, 0, 'preset 解析失败时不得继续 agents.create');
    const runner = createAgentRunner({ host, config: agentConfig(stateDir) });
    const out = await runner.run(
      { goal: 'preset 解析失败', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
      { taskId: 'start-fail-a' },
    );
    assert.equal(out.status, 'failed');
    assert.equal(out.reason, 'agent-start-failed');
    assert.equal(out.result, null);
    assert.match(out.note, /preset "test-preset" not found/);
    assert.equal(runner.budget.peek().used, 0, '启动失败必须退预算');
  }

  // agents.create 拒绝（含真实 AgentLoop 在 setup 阶段失败）→ 原错误消息透出，预算退回。
  {
    const rig = makeModernRig({ createError: new Error('setup failed: mount exploded') });
    const host = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: 'test-preset' } });
    const runner = createAgentRunner({ host, config: agentConfig(stateDir) });
    const out = await runner.run(
      { goal: 'create 拒绝', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
      { taskId: 'start-fail-b' },
    );
    assert.equal(out.status, 'failed');
    assert.equal(out.reason, 'agent-start-failed');
    assert.match(out.note, /setup failed: mount exploded/);
    assert.equal(out.result, null);
    assert.equal(rig.calls.create.length, 1);
    assert.deepEqual(rig.calls.resolve, ['test-preset']);
    assert.equal(rig.calls.mount.length, 0);
    assert.equal(rig.calls.dispose, 0, 'create 未返回 handle，不应误调 dispose');
    assert.equal(runner.budget.peek().used, 0);
  }

  // P2：presets.resolve 返回 broken（DSH 0.4.0 AgentPreset 定义/装配损坏）必须显式失败，
  // 不得把半残 preset 挂进 setup 继续 create。
  {
    const rig = makeModernRig();
    rig.services.agentPresets.resolve = async (id) => {
      rig.calls.resolve.push(id);
      return { id, broken: 'preset 装配失败: 缺工具依赖' };
    };
    const host = createDshAgentHost({ ctx: rig.ctx, config: { agentPreset: '  broken-preset  ' } });
    const runner = createAgentRunner({ host, config: agentConfig(stateDir) });
    const out = await runner.run(
      { goal: 'broken preset', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
      { taskId: 'start-fail-broken' },
    );
    assert.equal(out.status, 'failed');
    assert.equal(out.reason, 'agent-start-failed');
    assert.match(out.note, /agent-preset-broken/);
    assert.match(out.note, /preset 装配失败/);
    assert.deepEqual(rig.calls.resolve, ['broken-preset'], 'resolve 必须收到 trim 后的 id');
    assert.equal(rig.calls.create.length, 0, 'broken preset 不得进入 agents.create');
    assert.equal(rig.calls.mount.length, 0, 'broken preset 不得 mount');
    assert.equal(runner.budget.peek().used, 0);
  }
});
