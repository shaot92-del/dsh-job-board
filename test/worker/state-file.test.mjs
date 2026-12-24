// state-file.mjs 测试：withFileLock 的 stale 心跳校验与 error 分类。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { withFileLock, writeStateJson } from '../../lib/state-file.mjs';

// v2.6.28（安全审计 C-8）：withFileLock 的 stale 只看 mtime，进程挂起时锁被误抢。
// 加 pid/心跳校验——读锁文件里的 pid，若该 pid 仍存活则不抢。
test('withFileLock：stale 但 pid 存活时不抢锁', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-state-c8-'));
  const file = path.join(dir, 'state.json');
  const lockFile = `${file}.lock`;
  try {
    // 手动创建锁文件（模拟另一个进程持锁），pid = 当前进程（存活），mtime 已 stale
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() - 100000 }), 'utf8');
    // staleMs=1 → mtime 远超 stale → stale=true
    // 但 pid = 当前进程（存活）→ 不抢 → busy
    const r = withFileLock(file, () => 'should-not-run', { waitMs: 50, staleMs: 1 });
    assert.equal(r.ok, false);
    assert.equal(r.busy, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// v2.6.28（安全审计 C-9）：withFileLock 的 fn 抛异常时返回不区分「锁失败」与「业务失败」。
// error 分类：lock-timeout vs fn-error。
test('withFileLock：fn 抛异常时 kind=fn-error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-state-c9-'));
  const file = path.join(dir, 'state.json');
  try {
    const r = withFileLock(file, () => { throw new Error('business boom'); }, { waitMs: 100 });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'fn-error', `fn 抛错应归类为 fn-error，got kind=${r.kind}`);
    assert.match(r.error, /business boom/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withFileLock：锁超时时 kind=lock-timeout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-state-c9b-'));
  const file = path.join(dir, 'state.json');
  try {
    // 先拿锁（不释放——fn 持有锁不返回）
    // withFileLock 是同步的，fn 执行完就释放。要模拟锁被占用，
    // 我们用一个子进程持锁。但这里更简单：直接验证 wait-timeout 的 kind。
    // 用 staleMs 很大 + waitMs 很小，让锁被占时超时
    // 先拿锁
    const r1 = withFileLock(file, () => {
      // 持有锁不返回——但 withFileLock 是同步的，fn 必须返回
      // 所以这里用另一个方式：直接创建锁文件
      return 'held';
    }, { waitMs: 100 });
    assert.equal(r1.ok, true);
    // r1 已释放锁。要模拟锁被占，手动创建锁文件
    const lockFile = `${file}.lock`;
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
    // 现在锁文件存在，pid = 当前进程（存活），staleMs 很大 → 不 stale → 等 waitMs 超时
    const r2 = withFileLock(file, () => 'should-not-run', { waitMs: 50, staleMs: 60000 });
    assert.equal(r2.ok, false);
    assert.equal(r2.kind, 'lock-timeout', `锁超时应归类为 lock-timeout，got kind=${r2.kind}`);
    assert.equal(r2.busy, true);
    // 清理手动创建的锁文件
    fs.rmSync(lockFile, { force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
// v2.10.3（F-01）：Windows 上锁文件刚 rmSync 后短窗口（DELETE_PENDING / 杀软扫描）
// 会让 openSync('wx') 瞬时抛 EPERM/EBUSY/EACCES；必须在 waitMs 预算内有界退避重试。
test('F-01：openSync 瞬时 EPERM 在 waitMs 预算内退避重试后成功拿锁并清理', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-state-f01-eperm-'));
  const file = path.join(dir, 'state.json');
  const lockFile = `${file}.lock`;
  const origOpenSync = fs.openSync;
  let openCalls = 0;
  let fnCalls = 0;
  try {
    fs.openSync = (p, flags, ...rest) => {
      if (p === lockFile && flags === 'wx') {
        openCalls += 1;
        if (openCalls <= 3) {
          const e = new Error(`EPERM: operation not permitted, open '${p}'`);
          e.code = 'EPERM';
          throw e;
        }
      }
      return origOpenSync.call(fs, p, flags, ...rest);
    };
    const r = withFileLock(file, () => {
      fnCalls += 1;
      assert.equal(fs.existsSync(lockFile), true, '持锁期间锁文件应存在');
      return 'acquired-after-eperm';
    }, { waitMs: 500, staleMs: 30000 });
    assert.equal(r.ok, true, `瞬时 EPERM 应重试恢复，got: ${JSON.stringify(r)}`);
    assert.equal(r.value, 'acquired-after-eperm');
    assert.equal(openCalls, 4, '前 3 次 EPERM + 第 4 次成功');
    assert.equal(fnCalls, 1, '回调必须且仅执行一次');
    assert.equal(fs.existsSync(lockFile), false, '释放后锁文件必须清理干净');
  } finally {
    fs.openSync = origOpenSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01：openSync 持续 EPERM 耗尽预算或重试上限后 fail-closed 返回 lock-error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-state-f01-persist-'));
  const file = path.join(dir, 'state.json');
  const lockFile = `${file}.lock`;
  const origOpenSync = fs.openSync;
  let openCalls = 0;
  let fnCalls = 0;
  try {
    fs.openSync = (p, flags, ...rest) => {
      if (p === lockFile && flags === 'wx') {
        openCalls += 1;
        const e = new Error(`EPERM: operation not permitted, open '${p}'`);
        e.code = 'EPERM';
        throw e;
      }
      return origOpenSync.call(fs, p, flags, ...rest);
    };
    const t0 = Date.now();
    const r = withFileLock(file, () => {
      fnCalls += 1;
      return 'must-not-run';
    }, { waitMs: 120, staleMs: 30000 });
    const dt = Date.now() - t0;
    assert.equal(r.ok, false);
    assert.equal(r.error, 'EPERM');
    assert.equal(r.why, 'open failed');
    assert.equal(r.kind, 'lock-error');
    assert.equal(fnCalls, 0, '拿不到锁绝不能执行回调');
    assert.ok(openCalls >= 2 && openCalls <= 41, `应进行有界重试，实测 openCalls=${openCalls}`);
    assert.ok(dt < 1000, `持久 EPERM 必须按预算及时返回，实测 ${dt}ms`);
  } finally {
    fs.openSync = origOpenSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01：openSync 瞬时 EBUSY/EACCES 恢复且 waitMs=0 时立即返回 lock-error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-state-f01-ebusy-'));
  const file = path.join(dir, 'state.json');
  const lockFile = `${file}.lock`;
  const origOpenSync = fs.openSync;
  let openCalls = 0;
  try {
    // 1) 瞬时 EBUSY + EACCES 后恢复
    fs.openSync = (p, flags, ...rest) => {
      if (p === lockFile && flags === 'wx') {
        openCalls += 1;
        if (openCalls === 1) {
          const e = new Error('EBUSY');
          e.code = 'EBUSY';
          throw e;
        }
        if (openCalls === 2) {
          const e = new Error('EACCES');
          e.code = 'EACCES';
          throw e;
        }
      }
      return origOpenSync.call(fs, p, flags, ...rest);
    };
    const rOk = withFileLock(file, () => 'recovered', { waitMs: 500, staleMs: 30000 });
    assert.equal(rOk.ok, true, `瞬时 EBUSY/EACCES 应恢复，got: ${JSON.stringify(rOk)}`);
    assert.equal(rOk.value, 'recovered');
    assert.equal(openCalls, 3);
    assert.equal(fs.existsSync(lockFile), false);

    // 2) waitMs=0 时不重试，立即 fail-closed 返回 lock-error
    let zeroCalls = 0;
    fs.openSync = (p, flags, ...rest) => {
      if (p === lockFile && flags === 'wx') {
        zeroCalls += 1;
        const e = new Error('EPERM');
        e.code = 'EPERM';
        throw e;
      }
      return origOpenSync.call(fs, p, flags, ...rest);
    };
    const rZero = withFileLock(file, () => 'no', { waitMs: 0, staleMs: 30000 });
    assert.equal(rZero.ok, false);
    assert.equal(rZero.error, 'EPERM');
    assert.equal(rZero.why, 'open failed');
    assert.equal(rZero.kind, 'lock-error');
    assert.equal(zeroCalls, 1, 'waitMs=0 不得重试');
  } finally {
    fs.openSync = origOpenSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
