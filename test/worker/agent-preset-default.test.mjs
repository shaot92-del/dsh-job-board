import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAgentTools, checkAgentPreset } from '../../lib/worker/agent-gate.js';
import { detectMachine as hostDetect } from '../../lib/index.js';
import { detectMachine as workerDetect, normalizeConfig } from '../../lib/worker/config.js';

test('F-02: normalizeAgentTools 默认将空配置归一为 [standard] 并产生警告', () => {
  const emptyRes = normalizeAgentTools({});
  assert.deepEqual(emptyRes.tools.allowedPresets, ['standard']);
  assert.equal(emptyRes.tools.deny.length, 0);
  assert.ok(emptyRes.warnings.length >= 1);
  assert.match(emptyRes.warnings[0], /agentTools\.allowedPresets 未配置，使用默认 \[standard\]/);

  const emptyArrayRes = normalizeAgentTools({ allowedPresets: [] });
  assert.deepEqual(emptyArrayRes.tools.allowedPresets, ['standard']);
  assert.ok(emptyArrayRes.warnings.length >= 1);
});

test('F-02: normalizeAgentTools 显式配置时保留原设定且不产生默认警告', () => {
  const explicitRes = normalizeAgentTools({ allowedPresets: ['standard', 'fast'] });
  assert.deepEqual(explicitRes.tools.allowedPresets, ['standard', 'fast']);
  assert.equal(explicitRes.warnings.length, 0);
});

test('F-02: checkAgentPreset 校验预设放行与阻断', () => {
  const defaultTools = normalizeAgentTools({}).tools;
  const okCheck = checkAgentPreset('standard', defaultTools);
  assert.equal(okCheck.ok, true);

  const blockedCheck = checkAgentPreset('expert', defaultTools);
  assert.equal(blockedCheck.ok, false);
  assert.match(blockedCheck.reason, /agent-preset-denied:expert/);
});

test('F-05: host 与 worker 端的 detectMachine 行为逐项对齐', () => {
  const cases = [
    ['DESKTOP-ABC', 'host'],
    ['DESKTOP2-XYZ', 'host'],
    ['worker-1-PRO', 'worker-1-pro'],
    ['worker-2-TEST', 'worker-2-test'],
    ['worker-3-NODE', 'worker-3-node'],
    ['worker-node-1', 'worker-node-1'],
    ['', ''],
  ];

  for (const [input, expected] of cases) {
    const hRes = hostDetect(input);
    const wRes = workerDetect(input);
    assert.equal(hRes, expected, `Host detect failure on: ${input}`);
    assert.equal(wRes, expected, `Worker detect failure on: ${input}`);
    assert.equal(hRes, wRes, `Divergence on: ${input}`);
  }
});

test('v2.8.27: agentPreset default（未显式配置 allowedPresets）自动迁移为 standard 并告警', () => {
  const res = normalizeConfig({ worker: { agentPreset: 'default' } });
  assert.equal(res.config.agentPreset, 'standard');
  assert.ok(
    res.warnings.some((w) => w.includes("已迁移为 'standard'")),
    `应给出迁移 warning，实际：${JSON.stringify(res.warnings)}`,
  );
  assert.equal(checkAgentPreset(res.config.agentPreset, res.config.agentTools).ok, true);

  const upper = normalizeConfig({ worker: { agentPreset: '  DEFAULT  ' } });
  assert.equal(upper.config.agentPreset, 'standard');
});

test('v2.8.27: 显式配置 agentTools.allowedPresets 时 default 不迁移，仍 agent-preset-denied:default', () => {
  const res = normalizeConfig({
    worker: { agentPreset: 'default', agentTools: { allowedPresets: ['studio'] } },
  });
  assert.equal(res.config.agentPreset, 'default');
  assert.equal(
    res.warnings.some((w) => w.includes("已迁移为 'standard'")),
    false,
    '显式配置 allowedPresets 时不应触发迁移告警',
  );
  assert.deepEqual(checkAgentPreset(res.config.agentPreset, res.config.agentTools), {
    ok: false,
    reason: 'agent-preset-denied:default',
  });
});
