import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';

import { createAgentRunner } from '../../lib/worker/agent-runner.js';

const D5_AUTH_DIAG =
  'Sign in to DeepSeek to use the account provider. The request destination must allow account authentication.';

function makeFakeHost(opts = {}) {
  let resolveIdle = () => {};
  const idlePromise = new Promise((r) => {
    resolveIdle = r;
  });
  const agent = {
    cancel() {
      resolveIdle('canceled');
    },
    followup() {},
  };
  const host = {
    available: () => ({ ok: true, reason: '' }),
    async start() {
      if (opts.startError) throw new Error(opts.startError);
      return { agent, dispose: async () => {} };
    },
    async deliver() {
      if (opts.deliverError) throw new Error(opts.deliverError);
    },
    async waitIdle() {
      return opts.idleResolves === false ? idlePromise : Promise.resolve();
    },
    cancel() {
      resolveIdle('canceled');
    },
    finalText() {
      return opts.text === undefined ? '' : opts.text;
    },
    popError() {
      return opts.error || '';
    },
  };
  return host;
}

const withAgent = (extra = {}) => ({
  agentEnabled: true,
  agentPreset: 'test-preset',
  agentTools: { allowedPresets: ['test-preset'] },
  agentCwdRoot: os.homedir(),
  allowUnscopedCwd: false,
  agentTimeoutMs: 200,
  agentProvider: 'deepseek-account',
  agentModel: 'deepseek-flash',
  agentAllowlist: [{ id: 'test-allow', matchAll: true }],
  agentApproval: 'auto',
  agentBudgetPerDay: 20,
  ...extra,
});

test('D5/D6 runtime hostError: provider account login required -> blocked with actionable note and refunded budget', async () => {
  const host = makeFakeHost({ error: D5_AUTH_DIAG });
  const runner = createAgentRunner({ host, config: withAgent() });
  assert.equal(runner.budget.peek().used, 0);

  const out = await runner.run(
    { goal: '云模型冒烟', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'd5-auth-runtime' },
  );
  assert.equal(out.status, 'blocked');
  assert.equal(out.stage, 'agent');
  assert.equal(out.reason, 'agent-provider-auth-required');
  assert.equal(out.result, null);
  assert.match(out.note, /Sign in to DeepSeek/i);
  assert.match(out.note, /allow account authentication/i);
  assert.equal(runner.budget.peek().used, 0, 'provider-auth blocked must refund pre-consumed budget');
});

test('D5/D6 start catch: provider account login required -> blocked with actionable note and refunded budget', async () => {
  const host = makeFakeHost({ startError: D5_AUTH_DIAG });
  const runner = createAgentRunner({ host, config: withAgent() });
  assert.equal(runner.budget.peek().used, 0);

  const out = await runner.run(
    { goal: '云模型冒烟', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'd6-auth-start' },
  );
  assert.equal(out.status, 'blocked');
  assert.equal(out.stage, 'agent');
  assert.equal(out.reason, 'agent-provider-auth-required');
  assert.equal(out.result, null);
  assert.match(out.note, /Sign in to DeepSeek/i);
  assert.match(out.note, /allow account authentication/i);
  assert.equal(runner.budget.peek().used, 0, 'start-catch provider-auth blocked must refund pre-consumed budget');
});

test('unknown runtime/start error remains failed (not misclassified as provider-auth blocked)', async () => {
  const hostRun = makeFakeHost({ error: 'ECONNRESET: upstream socket hang up' });
  const runnerRun = createAgentRunner({ host: hostRun, config: withAgent() });
  const outRun = await runnerRun.run(
    { goal: '未知运行错', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'unk-runtime' },
  );
  assert.equal(outRun.status, 'failed');
  assert.equal(outRun.reason, 'agent-error');

  const hostStart = makeFakeHost({ startError: 'unexpected internal boom' });
  const runnerStart = createAgentRunner({ host: hostStart, config: withAgent() });
  const outStart = await runnerStart.run(
    { goal: '未知启动错', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'unk-start' },
  );
  assert.equal(outStart.status, 'failed');
  assert.equal(outStart.reason, 'agent-start-failed');
  assert.equal(runnerStart.budget.peek().used, 0);
});

test('PROVIDER_MODEL_ERR_RE semantics preserved (agent-model-unavailable) alongside timeout and allowlist gates', async () => {
  const modelErr = 'unknown model: ghost-999. supported API model names: deepseek-chat, deepseek-reasoner';
  const runnerModelRun = createAgentRunner({ host: makeFakeHost({ error: modelErr }), config: withAgent() });
  const outModelRun = await runnerModelRun.run(
    { goal: '模型不存在', model: 'deepseek-account/ghost-999', cwd: os.homedir() },
    { taskId: 'model-run' },
  );
  assert.equal(outModelRun.status, 'blocked');
  assert.equal(outModelRun.reason, 'agent-model-unavailable');

  const runnerModelStart = createAgentRunner({ host: makeFakeHost({ startError: modelErr }), config: withAgent() });
  const outModelStart = await runnerModelStart.run(
    { goal: '模型不存在', model: 'deepseek-account/ghost-999', cwd: os.homedir() },
    { taskId: 'model-start' },
  );
  assert.equal(outModelStart.status, 'blocked');
  assert.equal(outModelStart.reason, 'agent-model-unavailable');

  const runnerTimeout = createAgentRunner({
    host: makeFakeHost({ idleResolves: false }),
    config: withAgent({ agentTimeoutMs: 40 }),
  });
  const outTimeout = await runnerTimeout.run(
    { goal: '超时测试', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'timeout-case' },
  );
  assert.equal(outTimeout.status, 'failed');
  assert.equal(outTimeout.reason, 'timeout');

  const runnerDeny = createAgentRunner({
    host: makeFakeHost({ error: D5_AUTH_DIAG }),
    config: withAgent({ agentAllowlist: [{ id: 'only-smoke', titlePrefix: 'smoke' }] }),
  });
  const outDeny = await runnerDeny.run(
    { title: 'other', goal: '未命中白名单', model: 'deepseek-account/deepseek-flash', cwd: os.homedir() },
    { taskId: 'deny-case' },
  );
  assert.equal(outDeny.status, 'blocked');
  assert.equal(outDeny.reason, 'agent-not-allowlisted');
  assert.equal(runnerDeny.budget.peek().used, 0);
});
