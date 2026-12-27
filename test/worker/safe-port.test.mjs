// safe-port helper 行为测试（v2.10.4 测试端口竞态修复，B1-B 统一到 lib/safe-port.mjs）。
// 只调用 isBlockedPort / listenSafe / freeSafePort，不对 blocked 端口发真实 fetch，
// 避免依赖网络或触发 undici bad port 的慢等待。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  FETCH_BAD_PORTS as LIB_FETCH_BAD_PORTS,
  isBlockedPort as libIsBlockedPort,
} from '../../lib/safe-port.mjs';
import { FETCH_BAD_PORTS, isBlockedPort, listenSafe, freeSafePort } from './safe-port.mjs';

const EXPECTED_GE_1024_BAD_PORTS = [
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];

class ScriptedServer extends EventEmitter {
  constructor(ports) {
    super();
    this.pendingPorts = [...ports];
    this.currentPort = null;
    this.listenCalls = [];
    this.closeCalls = 0;
  }

  listen(_port, _host, cb) {
    this.listenCalls.push(_port);
    this.currentPort = this.pendingPorts.shift();
    queueMicrotask(cb);
  }

  address() {
    if (this.currentPort === null || this.currentPort === undefined) return null;
    return { address: '127.0.0.1', family: 'IPv4', port: this.currentPort };
  }

  close(cb) {
    this.closeCalls += 1;
    queueMicrotask(() => { if (cb) cb(); });
  }
}

class ErrorServer extends EventEmitter {
  constructor(error) {
    super();
    this.error = error;
  }

  listen(_port, _host, _cb) {
    queueMicrotask(() => {
      this.emit('error', this.error);
    });
  }
}

test('WHATWG-FETCH-BAD-PORTS: isBlockedPort 覆盖完整 Fetch 禁用端口表且不误伤安全端口', () => {
  assert.equal(FETCH_BAD_PORTS, LIB_FETCH_BAD_PORTS, '测试辅助必须同源透传 lib/safe-port.mjs 的 FETCH_BAD_PORTS');
  assert.equal(isBlockedPort, libIsBlockedPort, '测试辅助必须同源透传 lib/safe-port.mjs 的 isBlockedPort');
  assert.equal(Object.isFrozen(FETCH_BAD_PORTS), true, 'FETCH_BAD_PORTS 必须冻结');
  assert.equal(FETCH_BAD_PORTS.length, 82, '完整 WHATWG Fetch 禁用端口表应含 82 个端口');
  assert.equal(new Set(FETCH_BAD_PORTS).size, 82, 'FETCH_BAD_PORTS 不应含重复端口');
  assert.deepEqual(
    FETCH_BAD_PORTS.filter((p) => p >= 1024),
    EXPECTED_GE_1024_BAD_PORTS,
    '应覆盖全部 19 个 >=1024 的 Fetch 禁用端口',
  );
  for (const port of FETCH_BAD_PORTS) {
    assert.equal(isBlockedPort(port), true, `Fetch 禁用端口 ${port} 必须判为 blocked`);
  }
  for (const port of [0, 1, 80, 443, 1023]) {
    assert.equal(isBlockedPort(port), true, `<1024 端口 ${port} 必须判为 blocked`);
  }
  for (const port of [-1, 0, 1024.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 65536, '8080', null, undefined]) {
    assert.equal(isBlockedPort(port), true, `非法端口 ${String(port)} 必须判为不可用`);
  }
  for (const port of [1024, 1080, 3000, 5432, 8000, 8080, 8965, 12000, 15000, 19387, 20000, 49152, 65535]) {
    assert.equal(isBlockedPort(port), false, `安全端口 ${port} 不应被误判为 blocked`);
  }
});

test('SAFE-PORT-LISTEN: listenSafe 跳过 blocked 端口并重试，耗尽时明确报错', async () => {
  const fake = new ScriptedServer([2049, 6679, 24567]);
  const port = await listenSafe(fake, 5);
  assert.equal(port, 24567, 'listenSafe 应返回首个非 blocked 端口');
  assert.deepEqual(fake.listenCalls, [0, 0, 0], '前两次 blocked 后应关闭并重新 listen(0)');
  assert.equal(fake.closeCalls, 2, '两个 blocked 端口都应被 close 掉');
  assert.equal(isBlockedPort(port), false);

  const exhausted = new ScriptedServer([2049, 6679]);
  await assert.rejects(
    () => listenSafe(exhausted, 2),
    (e) => e instanceof Error && /listenSafe/.test(e.message) && /非 blocked/.test(e.message),
    '尝试次数耗尽必须抛出带上下文 listenSafe 错误',
  );
  assert.equal(exhausted.closeCalls, 2, '被拒绝的 blocked 端口同样要 close，不能泄漏监听');

  const listenErr = Object.assign(new Error('permission denied'), { code: 'EACCES' });
  const errServer = new ErrorServer(listenErr);
  await assert.rejects(
    () => listenSafe(errServer, 3),
    (e) => e instanceof Error
      && /listenSafe/.test(e.message)
      && /绑定 127\.0\.0\.1:0 失败/.test(e.message)
      && e.cause
      && e.cause.code === 'EACCES',
    'listen 触发 error 事件必须 reject 并保留 cause',
  );
  assert.equal(errServer.listenerCount('error'), 0, 'reject 后不应残留 error 监听器');

  const real = net.createServer();
  try {
    const realPort = await listenSafe(real);
    assert.ok(Number.isInteger(realPort) && realPort >= 1024 && realPort <= 65535, `真实端口非法: ${realPort}`);
    assert.equal(isBlockedPort(realPort), false, `真实 listenSafe 返回了 blocked 端口 ${realPort}`);
  } finally {
    if (real.listening) await new Promise((resolve) => real.close(resolve));
  }
});

test('SAFE-PORT-FREE: freeSafePort 返回的端口互不重复且不在完整 Fetch 禁用端口表内', async () => {
  const seen = new Set();
  const blockedSet = new Set(FETCH_BAD_PORTS);
  for (let i = 0; i < 24; i += 1) {
    const port = await freeSafePort();
    assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, `freeSafePort 返回非法端口: ${port}`);
    assert.equal(isBlockedPort(port), false, `freeSafePort 返回了 blocked 端口 ${port}`);
    assert.equal(blockedSet.has(port), false, `freeSafePort 返回了 Fetch 禁用端口 ${port}`);
    assert.equal(seen.has(port), false, `freeSafePort 重复发放端口 ${port}`);
    seen.add(port);
  }
  assert.equal(seen.size, 24);
});

test('SAFE-PORT-FREE-COLLISION: freeSafePort 跳过 blocked/活跃锁、回收 dead PID 锁并在 probeBind 失败后释放锁换下一安全端口', async () => {
  const tmpLockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1b-safe-port-collision-'));
  const activePid = process.pid + 100000;
  const deadPid = process.pid + 200000;
  const held = new Set([25001]);
  const seq = [2049, 25001, 25002, 25003, 25004];
  const probeCalls = [];
  try {
    fs.writeFileSync(path.join(tmpLockDir, 'p25002.json'), JSON.stringify({ pid: activePid, ts: Date.now() }), 'utf8');
    fs.writeFileSync(path.join(tmpLockDir, 'p25003.json'), JSON.stringify({ pid: deadPid, ts: Date.now() }), 'utf8');
    fs.writeFileSync(path.join(tmpLockDir, 'p25004.json'), JSON.stringify({ pid: deadPid, ts: Date.now() }), 'utf8');

    const port = await freeSafePort(seq.length, {
      lockDir: tmpLockDir,
      held,
      pickPort: (i) => seq[i],
      isPidAlive: (pid) => pid === activePid,
      probeBind: async (p) => {
        probeCalls.push(p);
        return p === 25004;
      },
    });

    assert.equal(port, 25004);
    assert.deepEqual(probeCalls, [25003, 25004], '只应对抢到锁的 25003/25004 执行 probeBind');
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p2049.json')), false, 'blocked 端口不应建锁');
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p25002.json')), true, '活跃锁必须保留');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmpLockDir, 'p25002.json'), 'utf8')).pid, activePid);
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p25003.json')), false, 'probeBind 失败后必须释放锁');
    assert.equal(fs.existsSync(path.join(tmpLockDir, 'p25004.json')), true, '成功分配的端口必须持有锁');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmpLockDir, 'p25004.json'), 'utf8')).pid, process.pid);
    assert.equal(held.has(25004), true);
    assert.equal(held.has(25003), false);
  } finally {
    fs.rmSync(tmpLockDir, { recursive: true, force: true });
  }
});

test('SAFE-PORT-FREE-EXHAUSTED: freeSafePort 耗尽时明确 reject 且 lockDir 无孤儿锁', async () => {
  const tmpLockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1b-safe-port-exhaust-'));
  const seq = [2049, 6679, 26001, 26002];
  try {
    await assert.rejects(
      () => freeSafePort(4, {
        lockDir: tmpLockDir,
        held: new Set(),
        pickPort: (i) => seq[i],
        probeBind: async () => false,
      }),
      (e) => e instanceof Error && /freeSafePort/.test(e.message) && /4 次/.test(e.message),
      '尝试次数耗尽必须明确 reject',
    );
    assert.deepEqual(fs.readdirSync(tmpLockDir), [], '耗尽后 lockDir 不应残留孤儿锁');
  } finally {
    fs.rmSync(tmpLockDir, { recursive: true, force: true });
  }
});
