// safe-port helper 行为测试（v2.10.4 测试端口竞态修复）。
// 只调用 isBlockedPort / listenSafe / freeSafePort，不对 blocked 端口发真实 fetch，
// 避免依赖网络或触发 undici bad port 的慢等待。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';

import { isBlockedPort, listenSafe, freeSafePort } from './safe-port.mjs';

// WHATWG Fetch「bad port」完整表（与 undici 的 badPorts 一致）。
// 历史上这里只排除了 6000/6566/6665-6669/6697/10080，漏掉 2049、3659、4045、
// 4190、5060、5061、6679 等端口：listen(0) 能绑上，但 fetch 立即 TypeError bad port。
const FETCH_BAD_PORTS = [
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540,
  548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
  3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679,
  6697, 10080,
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

test('WHATWG-FETCH-BAD-PORTS: isBlockedPort 覆盖完整 Fetch 禁用端口表且不误伤安全端口', () => {
  for (const port of FETCH_BAD_PORTS) {
    assert.equal(isBlockedPort(port), true, `Fetch 禁用端口 ${port} 必须判为 blocked`);
  }
  for (const port of [2049, 3659, 4045, 4190, 5060, 5061, 6679]) {
    assert.equal(isBlockedPort(port), true, `漏掉的 Fetch 禁用端口 ${port} 必须判为 blocked`);
  }
  for (const port of [0, -1, 1024.5, Number.NaN, Number.POSITIVE_INFINITY, 65536]) {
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
