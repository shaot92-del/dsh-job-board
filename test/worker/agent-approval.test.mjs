// 审批记录：写盘失败时的返回值与「只回错误码」约束（第三遍审计 N2 / P2-C / N3）。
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-approval-'));
}

function quietLog() {
  const warns = [];
  return { warns, warn: (m) => warns.push(String(m)), debug() {} };
}

test('F-02：record 写盘失败回滚且同进程/新实例都 fail-closed', () => {
  const dir = tmpDir();
  const log = quietLog();
  const healthy = createAgentApprovals({ stateDir: dir, log });
  assert.equal(healthy.record('persisted', '已有批准', 'm1', 'p1').ok, true);
  const fsImpl = {
    mkdirSync: fs.mkdirSync,
    writeFileSync: fs.writeFileSync,
    readFileSync: fs.readFileSync,
    renameSync: () => {
      const err = new Error('EPERM: rename denied');
      err.code = 'EPERM';
      throw err;
    },
  };
  const approvals = createAgentApprovals({ stateDir: dir, fsImpl, log });
  const r = approvals.record('t1', '未持久化批准', 'm2', 'p2');
  assert.equal(r.ok, false);
  assert.equal(r.inMemoryOnly, true);
  assert.match(r.error, /写盘失败/);
  assert.match(r.error, /EPERM/);
  assert.ok(!r.error.includes(dir), '错误里不能带本机 stateDir 路径');
  assert.equal(approvals.writeFailed(), true);
  assert.equal(approvals.check('t1', '未持久化批准', 'm2', 'p2').approved, false);
  assert.equal(approvals.check('persisted', '已有批准', 'm1', 'p1').approved, true, '已落盘记录不受影响');
  const fresh = createAgentApprovals({ stateDir: dir, log: quietLog() });
  assert.equal(fresh.check('t1', '未持久化批准', 'm2', 'p2').approved, false);
  // 日志里保留错误原因，便于本机排查（不把 stateDir 写进对外错误）
  assert.match(log.warns.join('\n'), /EPERM/);
});

test('revoke：写盘失败不再假装成功，且内存里已撤销', () => {
  const dir = tmpDir();
  const approvals = createAgentApprovals({ stateDir: dir, log: quietLog() });
  assert.equal(approvals.record('t2', '写周报').ok, true);
  assert.equal(approvals.check('t2', '写周报').reason, 'approved');

  const fsImpl = {
    mkdirSync: fs.mkdirSync,
    writeFileSync: fs.writeFileSync,
    readFileSync: fs.readFileSync,
    renameSync: () => {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    },
  };
  // 复用同一 stateDir，但换一个会失败的 fs：新建实例读的是同一份文件
  const failing = createAgentApprovals({ stateDir: dir, fsImpl, log: quietLog() });
  const r = failing.revoke('t2');
  assert.equal(r.revoked, true);
  assert.equal(r.ok, false);
  assert.equal(r.inMemoryOnly, true);
  assert.match(r.error, /EACCES/);
  assert.equal(failing.check('t2', '写周报').reason, 'no-record');
});

test('revoke：没有记录时是无操作成功（不报错）', () => {
  const approvals = createAgentApprovals({ stateDir: tmpDir(), log: quietLog() });
  const r = approvals.revoke('nope');
  assert.equal(r.ok, true);
  assert.equal(r.revoked, false);
});

// 第四遍审计 N7：撤销写盘失败后（tombstone 状态）再次撤销，不能回「已处理」——
// 内存里确实没有记录，但文件里还在，重启后仍会 approved。
test('revoke：tombstone 状态下二次撤销要如实说「还没写进磁盘」', () => {
  const dir = tmpDir();
  const ok = createAgentApprovals({ stateDir: dir, log: quietLog() });
  assert.equal(ok.record('t9', '写周报').ok, true);

  const failingFs = {
    mkdirSync: fs.mkdirSync,
    writeFileSync: fs.writeFileSync,
    readFileSync: fs.readFileSync,
    renameSync: () => {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    },
  };
  const failing = createAgentApprovals({ stateDir: dir, fsImpl: failingFs, log: quietLog() });
  assert.equal(failing.revoke('t9').ok, false);

  const again = failing.revoke('t9');
  assert.equal(again.ok, false, '文件里还有记录，不能报成功');
  assert.equal(again.revoked, false);
  assert.equal(again.inMemoryOnly, true);
  assert.match(again.error, /还没写进磁盘|未写进磁盘/);
});

test('指纹：首尾空白与内部连续空白等价', () => {
  assert.equal(promptFingerprint('写一份报告\n'), promptFingerprint('写一份报告'));
  assert.equal(promptFingerprint('  写  一份  报告  '), promptFingerprint('写 一份 报告'));
});

// v2.7.0（安全审计 S-9）：指纹 16 → 32 hex（128 bit），并且绑 model/provider。
test('S-9：指纹是 32 hex（128 bit），同一输入稳定', () => {
  const a = promptFingerprint('写周报', 'deepseek-v4', 'deepseek');
  const b = promptFingerprint('写周报', 'deepseek-v4', 'deepseek');
  assert.equal(a, b);
  assert.equal(a.length, FP_HEX_LEN);
  assert.equal(FP_HEX_LEN, 32);
  assert.match(a, /^[0-9a-f]{32}$/);
  // 空 model/provider 也参与拼接：与「只绑 goal」的旧口径不同。
  assert.notEqual(promptFingerprint('写周报'), promptFingerprint('写周报', 'm', 'p'));
});

test('F-01：结构化指纹无 NUL/换行/回车/制表符分隔碰撞', () => {
  const auditVectorA = ['总结 README', 'TEXT\u0000REST', 'deepseek-account'];
  const auditVectorB = ['总结 README\u0000TEXT', 'REST', 'deepseek-account'];
  assert.notEqual(promptFingerprint(...auditVectorA), promptFingerprint(...auditVectorB));

  for (const separator of ['\u0000', '\n', '\r', '\t']) {
    const modelSplitA = ['goal', `model${separator}provider`, 'route'];
    const modelSplitB = [`goal${separator}model`, 'provider', 'route'];
    assert.notEqual(
      promptFingerprint(...modelSplitA),
      promptFingerprint(...modelSplitB),
      `model separator ${JSON.stringify(separator)} must not collide with a goal cut`,
    );
  }
});

test('F-01：同一输入稳定，目标中的换行/回车/制表符不会造成跨字段重切分', () => {
  for (const separator of ['\n', '\r', '\t']) {
    const left = ['summary', `TEXT${separator}REST`, 'provider'];
    const right = [`summary${separator}TEXT`, 'REST', 'provider'];
    assert.notEqual(promptFingerprint(...left), promptFingerprint(...right));
  }
});

test('S-9：旧 16 位记录按前缀命中并升级重写为 128 bit', () => {
  const dir = tmpDir();
  const goal = '写周报';
  const at = 1700000000000;
  const legacy = crypto.createHash('sha256').update(normalizeGoalForFingerprint(goal), 'utf8').digest('hex').slice(0, 16);
  fs.writeFileSync(
    path.join(dir, 'agent-approvals.json'),
    `${JSON.stringify({ t1: { at, fp: legacy } })}\n`,
    'utf8',
  );
  const approvals = createAgentApprovals({ stateDir: dir, log: quietLog(), now: () => at });
  const r = approvals.check('t1', goal, 'deepseek-v4', 'deepseek');
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.reason, 'approved');
  // 文件里的记录已升级
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'agent-approvals.json'), 'utf8'));
  assert.equal(raw.t1.fp.length, FP_HEX_LEN);
  assert.equal(raw.t1.fp, promptFingerprint(goal, 'deepseek-v4', 'deepseek'));
});

test('S-9：改 model 或 provider 都要 fingerprint-mismatch', () => {
  const approvals = createAgentApprovals({ stateDir: tmpDir(), log: quietLog() });
  assert.equal(approvals.record('t3', '写周报', 'm1', 'p1').ok, true);
  assert.equal(approvals.check('t3', '写周报', 'm1', 'p1').reason, 'approved');
  assert.equal(approvals.check('t3', '写周报', 'm2', 'p1').reason, 'fingerprint-mismatch');
  assert.equal(approvals.check('t3', '写周报', 'm1', 'p2').reason, 'fingerprint-mismatch');
});

test('P3-05：审批 API 不再暴露直接写入调用方 fp 的 recordFingerprint', () => {
  const approvals = createAgentApprovals({ stateDir: tmpDir(), log: quietLog() });
  assert.equal(typeof approvals.recordFingerprint, 'undefined');
});
