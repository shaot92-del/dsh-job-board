// RW-01（P2，R-04b 返工）：maint-verbs.runApprove 主审批路径必须传 approvalExtras，
// 否则落盘的是 v1 32 hex 指纹，agent-runner 首次 check 会命中 v1 兼容分支并接受任意 workspace/preset。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMaintVerbs } from '../../lib/worker/maint-verbs.js';
import {
  createAgentApprovals,
  approvalExtras,
  promptFingerprint,
} from '../../lib/worker/agent-approval.js';

const quietLog = { info() {}, warn() {}, error() {}, debug() {} };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-approval-maint-path-'));
}

test('RW-01：maint-verbs approve 落盘 v2 指纹，换 workspace/preset 必须 fingerprint-mismatch 且两侧指纹一致', async () => {
  const stateDir = tmpDir();
  const at = 1700000000000;
  const goal = '整理本周构建日志';
  const model = 'safe-model';
  const provider = 'safe-provider';
  const task = {
    mode: 'agent',
    machine: 'worker-2',
    status: 'blocked',
    goal,
    model: `${provider}/${model}`,
    workspace: 'C:\\work\\good',
    result: { reasons: ['agent-approval-required'] },
  };
  const config = {
    stateDir,
    machine: 'worker-2',
    agentProvider: provider,
    agentModel: model,
    agentPreset: 'standard',
    agentCwdRoot: 'C:\\work\\root',
    agentTools: { allowedPresets: ['standard'] },
    maintenanceWriteEnabled: true,
  };
  const board = {
    snapshot: async () => ({ ok: true, data: { tasks: { 'maint-t1': { ...task } } } }),
  };

  const verbs = createMaintVerbs({ config, board, log: quietLog, now: () => at });
  const approved = await verbs.run('approve', { verb: 'approve', taskId: 'maint-t1' }, { taskId: 'm-1', machine: 'worker-2' });
  assert.equal(approved.ok, true, `approve 应成功：${JSON.stringify(approved)}`);

  // 两侧（board task.workspace vs agent-runner spec.cwd）promptFingerprint 必须一致
  const extrasRecord = approvalExtras(config, task);
  const extrasRunner = approvalExtras(config, { cwd: 'C:\\work\\good' });
  assert.deepEqual(extrasRecord, extrasRunner);
  const fpRecord = promptFingerprint(goal, model, provider, extrasRecord);
  const fpRunner = promptFingerprint(goal, model, provider, extrasRunner);
  assert.equal(fpRecord, fpRunner, 'maint-verbs 与 agent-runner 两侧 promptFingerprint 必须一致');

  const saved = JSON.parse(fs.readFileSync(path.join(stateDir, 'agent-approvals.json'), 'utf8'));
  assert.equal(saved['maint-t1'].fp, fpRecord, 'maint-verbs 落盘指纹必须为带 extras 的 v2 指纹');

  const approvals = createAgentApprovals({ stateDir, log: quietLog, now: () => at });

  // 换 workspace → 必须 fingerprint-mismatch（旧代码此处因 v1 兼容分支会返回 approved:true）
  const evilWs = approvals.check('maint-t1', goal, model, provider, approvalExtras(config, { cwd: 'C:\\work\\evil' }));
  assert.equal(evilWs.approved, false, '换 workspace 后不应命中审批');
  assert.equal(evilWs.reason, 'fingerprint-mismatch');

  // 换 preset → 必须 fingerprint-mismatch
  const evilPreset = approvals.check(
    'maint-t1',
    goal,
    model,
    provider,
    approvalExtras({ ...config, agentPreset: 'full' }, { cwd: 'C:\\work\\good' }),
  );
  assert.equal(evilPreset.approved, false, '换 preset 后不应命中审批');
  assert.equal(evilPreset.reason, 'fingerprint-mismatch');

  // 相同 extras → approved
  const okRes = approvals.check('maint-t1', goal, model, provider, extrasRunner);
  assert.equal(okRes.approved, true);
  assert.equal(okRes.reason, 'approved');
});
