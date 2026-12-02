import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAgentTools, checkAgentPreset } from '../../lib/worker/agent-gate.js';
import { detectMachine as hostDetect } from '../../lib/index.js';
import { detectMachine as workerDetect } from '../../lib/worker/config.js';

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
    ['GT14-PRO', 'GT14'],
    ['MB14-TEST', 'MB14'],
    ['PC2-NODE', 'PC2'],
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