// R-04b（P2）：审批指纹 v2 —— 纳入 preset / tools / workspace / machine，保留跨 taskId 复用与旧记录升级。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  createAgentApprovals,
  promptFingerprint,
  normalizeGoalForFingerprint,
  FP_HEX_LEN,
} from '../../lib/worker/agent-approval.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-approval-v2-'));
}

function quietLog() {
  const warns = [];
  return { warns, warn: (m) => warns.push(String(m)), debug() {} };
}

function v1Fingerprint(goal, model, provider) {
  const material = JSON.stringify([
    normalizeGoalForFingerprint(goal),
    typeof model === 'string' ? model : '',
    typeof provider === 'string' ? provider : '',
  ]);
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, FP_HEX_LEN);
}

test('R-04b-a：同 goal/model/provider、换 preset → check 不命中', () => {
  const approvals = createAgentApprovals({ stateDir: tmpDir(), log: quietLog() });
  const base = { preset: 'standard', tools: ['standard'], workspace: 'C:\\work', machine: 'worker-1' };
  const changed = { ...base, preset: 'full' };
  assert.equal(approvals.record('t1', '写周报', 'm1', 'p1', base).ok, true);
  assert.equal(approvals.check('t1', '写周报', 'm1', 'p1', base).approved, true);
  const res = approvals.check('t1', '写周报', 'm1', 'p1', changed);
  assert.equal(res.approved, false, '换 preset 后不应命中旧审批');
  assert.equal(res.reason, 'fingerprint-mismatch');
});

test('R-04b-b：同 goal、换 tools（如加 narrow）→ check 不命中', () => {
  const approvals = createAgentApprovals({ stateDir: tmpDir(), log: quietLog() });
  const base = { preset: 'standard', tools: ['standard'], workspace: 'C:\\work', machine: 'worker-1' };
  const changed = { ...base, tools: ['narrow', 'standard'] };
  assert.equal(approvals.record('t2', '写周报', 'm1', 'p1', base).ok, true);
  const res = approvals.check('t2', '写周报', 'm1', 'p1', changed);
  assert.equal(res.approved, false, '换 tools 后不应命中旧审批');
  assert.equal(res.reason, 'fingerprint-mismatch');
  // tools 顺序不同但集合相同 → 指纹稳定一致
  const reordered = { ...base, tools: ['standard', 'narrow'] };
  assert.equal(
    promptFingerprint('写周报', 'm1', 'p1', changed),
    promptFingerprint('写周报', 'm1', 'p1', reordered),
  );
});

test('R-04b-c：同 goal/model/provider/preset/tools/workspace/machine、换 taskId → 命中（保留跨 taskId 复用）', () => {
  const approvals = createAgentApprovals({ stateDir: tmpDir(), log: quietLog() });
  const extras = { preset: 'standard', tools: ['standard'], workspace: 'C:\\work', machine: 'worker-1' };
  assert.equal(approvals.record('orig-1', '写周报', 'm1', 'p1', extras).ok, true);
  const res = approvals.check('retry-2', '写周报', 'm1', 'p1', extras);
  assert.equal(res.ok, true);
  assert.equal(res.approved, true);
  assert.equal(res.reason, 'approved-fingerprint');
  assert.equal(res.viaTaskId, 'orig-1');
});

test('R-04b-d：旧 32 hex（v1）记录命中并就地升级为 v2 指纹', () => {
  const dir = tmpDir();
  const at = 1700000000000;
  const goal = '写周报';
  const model = 'm1';
  const provider = 'p1';
  const extras = { preset: 'standard', tools: ['standard'], workspace: 'C:\\work', machine: 'worker-1' };
  const oldFp = v1Fingerprint(goal, model, provider);
  const expectedNewFp = promptFingerprint(goal, model, provider, extras);
  assert.notEqual(oldFp, expectedNewFp, 'v2 指纹必须与旧 v1 指纹不同');

  fs.writeFileSync(
    path.join(dir, 'agent-approvals.json'),
    `${JSON.stringify({ tOld: { at, fp: oldFp } })}\n`,
    'utf8',
  );
  // 默认 fail-closed：旧 v1 32 hex 记录不得静默升级绕过新增 extras 绑定
  const strictApprovals = createAgentApprovals({ stateDir: dir, log: quietLog(), now: () => at });
  const denied = strictApprovals.check('tOld', goal, model, provider, extras);
  assert.equal(denied.approved, false, '默认模式应拒绝旧 v1 记录绕过 extras');
  assert.equal(denied.reason, 'fingerprint-mismatch');

  // 显式 allowLegacyUpgrade=true 时允许迁移升级
  const approvals = createAgentApprovals({ stateDir: dir, log: quietLog(), now: () => at, allowLegacyUpgrade: true });
  const res = approvals.check('tOld', goal, model, provider, extras);
  assert.equal(res.ok, true);
  assert.equal(res.approved, true);
  assert.equal(res.reason, 'approved');

  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'agent-approvals.json'), 'utf8'));
  assert.equal(raw.tOld.fp, expectedNewFp, '显式开启迁移时命中旧 32 hex 应就地升级为 v2 指纹');
});

test('R-04b-e：旧 32 hex 升级写盘失败 → fail-closed', () => {
  const dir = tmpDir();
  const at = 1700000000000;
  const goal = '写周报';
  const model = 'm1';
  const provider = 'p1';
  const extras = { preset: 'standard', tools: ['standard'], workspace: 'C:\\work', machine: 'worker-1' };
  const oldFp = v1Fingerprint(goal, model, provider);

  fs.writeFileSync(
    path.join(dir, 'agent-approvals.json'),
    `${JSON.stringify({ tFail: { at, fp: oldFp } })}\n`,
    'utf8',
  );
  const failingFs = {
    mkdirSync: fs.mkdirSync,
    readFileSync: fs.readFileSync,
    writeFileSync: fs.writeFileSync,
    renameSync: () => {
      const err = new Error('EPERM: read-only stateDir');
      err.code = 'EPERM';
      throw err;
    },
  };
  const approvals = createAgentApprovals({ stateDir: dir, fsImpl: failingFs, log: quietLog(), now: () => at, allowLegacyUpgrade: true });
  const res = approvals.check('tFail', goal, model, provider, extras);
  assert.equal(res.ok, false);
  assert.equal(res.approved, false);
  assert.equal(res.reason, 'no-record');
});
