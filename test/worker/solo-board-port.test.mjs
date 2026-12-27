// R-00（2.8.24，P1）：solo 板端口必须避开 undici/浏览器完整 WHATWG Fetch blocked port。
// 直接复用 lib/safe-port.mjs 权威模块；系统分配或显式指定命中都要自动改绑，耗尽必须 fail-closed。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBlockedPort } from '../../lib/safe-port.mjs';
import { startSoloBoard } from '../../lib/solo-board.mjs';

class ScriptedServer extends EventEmitter {
  constructor(ports) {
    super();
    this.pendingPorts = [...ports];
    this.currentPort = null;
    this.listenCalls = [];
    this.closeCalls = 0;
    this.closeAllCalls = 0;
    this.closeIdleCalls = 0;
    this.listening = false;
  }

  listen(port, host, cb) {
    this.listenCalls.push({ port, host });
    this.currentPort = this.pendingPorts.shift();
    queueMicrotask(() => {
      this.listening = true;
      if (typeof cb === 'function') cb();
      this.emit('listening');
    });
  }

  address() {
    if (this.currentPort === null || this.currentPort === undefined) return null;
    return { address: '127.0.0.1', family: 'IPv4', port: this.currentPort };
  }

  close(cb) {
    this.closeCalls += 1;
    this.listening = false;
    queueMicrotask(() => {
      if (typeof cb === 'function') cb();
    });
  }

  closeAllConnections() {
    this.closeAllCalls += 1;
  }

  closeIdleConnections() {
    this.closeIdleCalls += 1;
  }
}

async function assertTokenCleaned(probeToken) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-port-tokchk-'));
  const observer = await startSoloBoard({ stateDir: dir, port: 0, token: 'observer-' + 'z'.repeat(12) });
  try {
    const sayRes = await fetch(observer.url + '/api/say', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-board-token': observer.token,
      },
      body: JSON.stringify({ machine: 'probe', text: 'marker ' + probeToken }),
    });
    assert.equal(sayRes.status, 200);
    const boardRes = await fetch(observer.url + '/api/board', {
      headers: { 'x-board-token': observer.token },
    });
    assert.equal(boardRes.status, 200);
    const board = await boardRes.json();
    const last = (board.events || []).at(-1);
    assert.equal(last && last.text, 'marker ' + probeToken, '被拒绝的 token 必须从 ACTIVE_AUTH_TOKENS 清理');
  } finally {
    await observer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('R-00：连续起 20 次 solo 板，端口均不在 blocked 列表且 /api/health 200', async () => {
  for (let i = 0; i < 20; i += 1) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-port-'));
    const b = await startSoloBoard({ stateDir: dir, port: 0, token: 'p' + i + '-' + 'x'.repeat(8) });
    try {
      assert.equal(isBlockedPort(b.port), false, `第 ${i} 次分到 blocked 端口 ${b.port}`);
      const r = await fetch(b.url + '/api/health');
      assert.equal(r.status, 200, `第 ${i} 次 health 应 200，实得 ${r.status}`);
    } finally {
      await b.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('R-00：显式指定 blocked 端口(6566)会被自动改绑到非 blocked 端口', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-port-'));
  const b = await startSoloBoard({ stateDir: dir, port: 6566, token: 'blocked-' + 'y'.repeat(8) });
  try {
    assert.equal(isBlockedPort(b.port), false, `应改绑到非 blocked 端口，实得 ${b.port}`);
    const r = await fetch(b.url + '/api/health');
    assert.equal(r.status, 200);
  } finally {
    await b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SOLO-PORT-WHATWG：显式指定新增 Fetch 禁用端口(2049/6679)自动改绑到安全端口且 /api/health 200', async () => {
  for (const blockedPort of [2049, 6679]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-port-whatwg-'));
    const b = await startSoloBoard({
      stateDir: dir,
      port: blockedPort,
      token: 'whatwg-' + blockedPort + '-' + 'w'.repeat(8),
    });
    try {
      assert.equal(isBlockedPort(b.port), false, `端口 ${blockedPort} 应改绑到安全端口，实得 ${b.port}`);
      assert.notEqual(b.port, blockedPort, `不应停留在禁用端口 ${blockedPort}`);
      const r = await fetch(b.url + '/api/health');
      assert.equal(r.status, 200, `改绑后 /api/health 应返回 200，实得 ${r.status}`);
    } finally {
      await b.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('SOLO-PORT-EXHAUSTED：重绑连续命中禁用端口达上限时关闭监听、清理 token 并拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-port-exhaust-'));
  const fake = new ScriptedServer([2049, 6679, 6566]);
  const probeToken = 'b1b-probe-port-exhaust';
  try {
    await assert.rejects(
      () => startSoloBoard({
        stateDir: dir,
        port: 2049,
        token: probeToken,
        maxPortAttempts: 3,
        createServer: () => fake,
      }),
      (err) => err instanceof Error
        && err.code === 'SOLO_PORT_EXHAUSTED'
        && /3\/3/.test(err.message)
        && /6566/.test(err.message),
      '连续命中禁用端口达上限应 reject SOLO_PORT_EXHAUSTED 并包含次数与最后端口',
    );
    assert.deepEqual(
      fake.listenCalls.map((c) => c.port),
      [0, 0, 0],
      '显式传入有效禁用端口首次也应按 0 绑定',
    );
    assert.equal(fake.closeCalls, 3, '三次监听都应调用 server.close');
    assert.equal(fake.listening, false, '拒绝后不应残留监听状态');
    await assertTokenCleaned(probeToken);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SOLO-HEALTH-EXHAUSTED：健康自检连续 503/抛错达上限时关闭监听、清理 token 并拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-health-exhaust-'));
  const fake = new ScriptedServer([24561, 24562, 24563]);
  const probeToken = 'b1b-probe-health-exhaust';
  let fetchCalls = 0;
  let cancelCalls = 0;
  try {
    await assert.rejects(
      () => startSoloBoard({
        stateDir: dir,
        port: 0,
        token: probeToken,
        maxPortAttempts: 3,
        createServer: () => fake,
        fetchImpl: async (_url, init) => {
          assert.equal(init && init.headers && init.headers.connection, 'close', 'selfCheck 应发送 connection: close');
          fetchCalls += 1;
          if (fetchCalls === 2) throw new Error('ECONNREFUSED');
          return {
            ok: false,
            status: 503,
            body: {
              cancel: async () => {
                cancelCalls += 1;
              },
            },
          };
        },
      }),
      (err) => err instanceof Error
        && err.code === 'SOLO_HEALTH_EXHAUSTED'
        && /3\/3/.test(err.message)
        && /24563/.test(err.message),
      '健康自检连续失败达上限应 reject SOLO_HEALTH_EXHAUSTED 并包含次数与最后端口',
    );
    assert.equal(fetchCalls, 3, '应执行满 3 次健康自检');
    assert.equal(cancelCalls, 2, '两次 503 响应体都应被 cancel 消费');
    assert.equal(fake.closeCalls, 3, '三次监听都应调用 server.close');
    assert.equal(fake.listening, false, '拒绝后不应残留监听状态');
    await assertTokenCleaned(probeToken);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
