// node-ops.test.mjs —— v2.8.0（FIX-02）节点操作自证状态机。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNodeOpStore, NODE_OP_PHASES } from '../../lib/node-ops.js';

function makeStore({ waitTask, probe, start = 1_000_000 }) {
  const clock = { t: start };
  const store = createNodeOpStore({
    now: () => clock.t,
    probe,
    waitTask,
    genId: (prefix) => `${prefix}-1`,
    ttlMs: 10 * 60 * 1000,
    maxMs: 8 * 60 * 1000,
    waitMs: 1000,
  });
  return { store, clock };
}

test('node-ops：任务 done 后实例号变化 → verified', async () => {
  const { store } = makeStore({
    waitTask: async () => ({ status: 'done', note: 'restart ok' }),
    probe: async () => ({ ok: true, inst: 'new-2', plugin: '2.8.0' }),
  });
  const op = store.start({ kind: 'restart', machine: 'worker-1', taskId: 't2', before: { inst: 'old-2' } });
  assert.equal(op.phase, NODE_OP_PHASES.DISPATCHED);
  // 一次 advance = 等一次任务终态 + 探一次实例号；任务已 done 时同一步内进入 probing。
  const view = await store.advance(op.opId);
  assert.equal(view.phase, NODE_OP_PHASES.VERIFIED);
  assert.equal(view.verified, true);
  assert.equal(view.done, true);
  assert.match(view.note, /old-2.*new-2/);
});

test('node-ops：探测连续不可达后成功 → verified，probes 计数', async () => {
  let n = 0;
  const { store } = makeStore({
    waitTask: async () => ({ status: 'done' }),
    probe: async () => {
      n += 1;
      return n < 3 ? { ok: false, inst: '' } : { ok: true, inst: 'new-3' };
    },
  });
  const op = store.start({ kind: 'restart', machine: 'worker-3', taskId: 't3', before: { inst: 'old-3' } });
  let view = await store.advance(op.opId); // 探测 1：不可达
  assert.equal(view.phase, NODE_OP_PHASES.PROBING);
  assert.equal(view.verified, false);
  view = await store.advance(op.opId); // 探测 2：不可达
  assert.equal(view.verified, false);
  view = await store.advance(op.opId); // 探测 3：成功
  assert.equal(view.phase, NODE_OP_PHASES.VERIFIED);
  assert.equal(view.probes, 3);
});

test('node-ops：任务 blocked → failed，不再探测', async () => {
  let probed = 0;
  const { store } = makeStore({
    waitTask: async () => ({ status: 'blocked', note: 'maint-ticket-expired' }),
    probe: async () => { probed += 1; return { ok: true, inst: 'x' }; },
  });
  const op = store.start({ kind: 'restart', machine: 'worker-1', taskId: 't4', before: { inst: 'old-4' } });
  const view = await store.advance(op.opId);
  assert.equal(view.phase, NODE_OP_PHASES.FAILED);
  assert.match(view.note, /blocked|expired/);
  assert.equal(probed, 0);
});

test('node-ops：任务迟迟不终态 → waiting，超过 8 分钟 → failed', async () => {
  let clockT = 1_000_000;
  const store = createNodeOpStore({
    now: () => clockT,
    waitTask: async () => null,
    probe: async () => ({ ok: false }),
    genId: () => 'op-wait',
    ttlMs: 10 * 60 * 1000,
    maxMs: 8 * 60 * 1000,
  });
  const op = store.start({ kind: 'restart', machine: 'worker-1', taskId: 't5', before: { inst: 'old-5' } });
  let view = await store.advance(op.opId);
  assert.equal(view.phase, NODE_OP_PHASES.WAITING);
  clockT += 8 * 60 * 1000 + 1;
  view = await store.advance(op.opId);
  assert.equal(view.phase, NODE_OP_PHASES.FAILED);
});

test('node-ops：升级场景实例号没变但运行版本仍旧 → pending-restart', async () => {
  const { store } = makeStore({
    waitTask: async () => ({ status: 'done' }),
    probe: async () => ({ ok: true, inst: 'same-6', plugin: '2.7.25' }),
  });
  const op = store.start({
    kind: 'upgrade', machine: 'worker-1', taskId: 't6',
    before: { inst: 'same-6', plugin: '2.7.25' }, installed: '2.8.0',
  });
  let view = await store.advance(op.opId);
  view = await store.advance(op.opId);
  assert.equal(view.phase, NODE_OP_PHASES.PENDING_RESTART);
  assert.equal(view.pendingRestart, true);
  assert.match(view.note, /2\.8\.0/);
});

test('node-ops：重启前读不到实例号、现在读到 → verified（按已生效处理）', async () => {
  const { store } = makeStore({
    waitTask: async () => ({ status: 'done' }),
    probe: async () => ({ ok: true, inst: 'new-7', plugin: '2.8.0' }),
  });
  const op = store.start({ kind: 'restart', machine: 'worker-1', taskId: 't7', before: { inst: '' } });
  await store.advance(op.opId);
  const view = await store.advance(op.opId);
  assert.equal(view.phase, NODE_OP_PHASES.VERIFIED);
  assert.match(view.note, /读不到/);
});

test('node-ops：TTL 过期后 get 返回 null（不无限增长）', async () => {
  const { store, clock } = makeStore({
    waitTask: async () => null,
    probe: async () => ({ ok: false }),
  });
  const op = store.start({ kind: 'restart', machine: 'worker-1', taskId: 't8' });
  assert.ok(store.get(op.opId));
  clock.t += 11 * 60 * 1000;
  assert.equal(store.get(op.opId), null);
  assert.equal(store.size(), 0);
});

test('node-ops：latest 按机器取最近一次操作（大小写不敏感）', async () => {
  const { store, clock } = makeStore({
    waitTask: async () => null,
    probe: async () => ({ ok: false }),
  });
  store.start({ kind: 'restart', machine: 'worker-1', taskId: 'a' });
  clock.t += 1000;
  const b = store.start({ kind: 'restart', machine: 'worker-1', taskId: 'b' });
  assert.equal(store.latest('worker-1').opId, b.opId);
});
