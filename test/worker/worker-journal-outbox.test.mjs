// Issue #10-1 / #10-2 行为级回归：Worker 本地持久化 Journal / Outbox 与 fencing 感知的 Worker 行为。
// 直接单测生产模块 createWorkerJournal / createWorker；用注入的假 board 客户端做确定性故障注入，
// 不依赖真实网络/外部服务；双板真实 HTTP 端到端矩阵见 scripts/dispatch-recovery-smoke.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createWorkerJournal } from '../../lib/worker/worker-journal.js';
import { createWorker } from '../../lib/worker/worker.js';

const QUIET = Object.freeze({ debug() {}, info() {}, warn() {}, error() {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `wjo-${prefix}-`));
}

/** 假 board：实现 worker 需要的 snapshot/claim/beat/mark/caps，可注入一次 claim 响应丢失或持续离线。 */
function makeFakeBoard({ initialTask = null, claimResponseLostOnce = false, offline = false } = {}) {
  let task = initialTask ? { ...initialTask } : {
    id: 't-unit-1', task_id: 't-unit-1', status: 'queued', machine: 'worker-u', mode: 'exec',
    dispatch: 'auto', title: 'unit task', goal: 'echo unit', created_at: 1, lease_until: 0, lease_epoch: 0, lease_protocol: 0,
  };
  const calls = { snapshot: 0, claim: [], beat: [], mark: [], caps: [] };
  let lose = claimResponseLostOnce;
  const lease = () => ({ lease_epoch: task.lease_epoch, lease_protocol: 2, fenced: true, holder: task.holder || '', lease_until: task.lease_until });
  const api = {
    async snapshot() {
      calls.snapshot += 1;
      return { ok: true, status: 200, data: { tasks: [{ ...task }] } };
    },
    async claim(p) {
      calls.claim.push(p);
      if (lose) {
        lose = false;
        task = { ...task, status: 'claimed', machine: p.machine, holder: p.holder, lease_epoch: (Number(task.lease_epoch) || 0) + 1, lease_protocol: 2, lease_until: Math.floor(Date.now() / 1000) + 600 };
        return { ok: false, status: 0, network: true, error: 'simulated-response-lost' };
      }
      if (task.status === 'claimed' && task.holder === p.holder) {
        return { ok: true, status: 200, data: { ok: true, task_id: task.id, ...lease() } };
      }
      if (task.status !== 'queued') return { ok: false, status: 409, error: 'taken', data: { error: 'taken' } };
      task = { ...task, status: 'claimed', machine: p.machine, holder: p.holder, lease_epoch: (Number(task.lease_epoch) || 0) + 1, lease_protocol: 2, lease_until: Math.floor(Date.now() / 1000) + 600 };
      return { ok: true, status: 200, data: { ok: true, task_id: task.id, ...lease() } };
    },
    async beat(p) {
      calls.beat.push(p);
      return { ok: true, status: 200, data: { ok: true } };
    },
    async mark(p) {
      calls.mark.push(p);
      if (offline) return { ok: false, status: 0, network: true, error: 'simulated-offline' };
      if (p.status === 'running') {
        task = { ...task, status: 'running' };
        return { ok: true, status: 200, data: { ok: true } };
      }
      if (p.status === 'done') {
        task = { ...task, status: 'done', note: p.note || '', result: p.result ?? null };
        return { ok: true, status: 200, data: { ok: true, lease_epoch: task.lease_epoch || 1 } };
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
    async caps() { return { ok: true, status: 200, data: { ok: true } }; },
  };
  return { api, calls, getTask: () => ({ ...task }) };
}

function makeWorker({ board, stateDir, executeTask, log = QUIET, configExtra = {}, randomId = () => 'rand0001' }) {
  return createWorker({
    config: {
      machine: 'worker-u', workerId: 'wu', workerMode: 'on', stateDir, maxConcurrent: 1, pollMs: 200,
      beatMs: 20000, leaseMinutes: 1, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: 'unit-token', ...configExtra,
    },
    board, executeTask, log, randomId,
  });
}

test('WJ-01 journal claim 元数据原子落盘、phase 迁移、TTL 清理与诊断', () => {
  const dir = tmpDir('ttl');
  try {
    let fakeNow = 1_000_000;
    const j = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w1', ttlMs: 1000, now: () => fakeNow });
    assert.equal(j.recordClaim({ taskId: 'task-a', attemptId: 'att-1', holder: 'w1/1-aa', leaseEpoch: 7, protocol: 2 }).ok, true);
    assert.equal(j.markClaimPhase('task-a', 'att-1', 'running').ok, true);
    const c = j.getClaim('task-a');
    assert.equal(c.leaseEpoch, 7);
    assert.equal(c.protocol, 2);
    assert.equal(c.phase, 'running');
    const enq = j.enqueueOutcome({ taskId: 'task-a', attemptId: 'att-1', holder: 'w1/1-aa', leaseEpoch: 7, protocol: 2, body: { status: 'done', note: 'ok' } });
    assert.equal(enq.ok, true);
    const metaRaw = fs.readFileSync(j.file, 'utf8');
    assert.ok(metaRaw.includes('task-a') && !metaRaw.includes('\\"note\\"'), 'journal 元数据文件不应内嵌结果正文');
    assert.equal(fs.readdirSync(j.payloadDir).length, 1);

    fakeNow += 2000;
    const cleaned = j.cleanupExpired();
    assert.equal(cleaned.ok, true);
    assert.equal(cleaned.removedClaims, 1);
    assert.equal(cleaned.removedOutbox, 1);
    assert.equal(cleaned.removedPayloads, 1);
    assert.equal(fs.readdirSync(j.payloadDir).length, 0);
    assert.equal(j.listClaims().length, 0);
    assert.equal(j.listOutbox().length, 0);
    const codes = j.status().diagnostics.map((d) => d.code);
    assert.ok(codes.includes('claim-expired') && codes.includes('outbox-expired'), `diag=${JSON.stringify(codes)}`);

    // TTL 内不清理
    assert.equal(j.enqueueOutcome({ taskId: 'task-b', attemptId: 'att-2', holder: 'w1/1-aa', leaseEpoch: 8, protocol: 2, body: { status: 'failed', note: 'x' } }).ok, true);
    fakeNow += 500;
    assert.equal(j.cleanupExpired().removedOutbox, 0);
    assert.equal(j.listOutbox().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WJ-02 outbox payload 只含白名单字段（不存票据/token/goal 原文）并按容量裁剪；ACK/永久拒绝/损坏清理', () => {
  const dir = tmpDir('payload');
  try {
    const j = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w2', maxPayloadBytes: 2048 });
    const enq = j.enqueueOutcome({
      taskId: 'task-p', attemptId: 'att-p', holder: 'w2/1-bb', leaseEpoch: 3, protocol: 2,
      maintTicket: 'ticket-should-not-persist', token: 'token-should-not-persist', goal: 'goal-should-not-persist',
      body: { status: 'done', note: `note ${'x'.repeat(4000)}`, maintTicket: 'ticket-in-body', token: 'token-in-body', artifact: 'artifact-neutral', result: { ok: true, reasons: ['looks fine'] } },
    });
    assert.equal(enq.ok, true);
    const entry = j.listOutbox()[0];
    const read = j.readOutboxPayload(entry);
    assert.equal(read.ok, true);
    const payloadRaw = JSON.stringify(read.payload);
    for (const secret of ['ticket-should-not-persist', 'token-should-not-persist', 'goal-should-not-persist', 'ticket-in-body', 'token-in-body']) {
      assert.ok(!payloadRaw.includes(secret), `payload 不应包含 ${secret}`);
    }
    const files = fs.readdirSync(j.payloadDir);
    assert.equal(files.length, 1);
    assert.ok(fs.statSync(path.join(j.payloadDir, files[0])).size <= 2048, 'payload 文件必须受 maxPayloadBytes 限制');
    assert.equal(read.payload.body.status, 'done');
    assert.equal(read.payload.attemptId, 'att-p');

    const ack = j.ackOutbox('task-p', 'att-p');
    assert.equal(ack.ok, true);
    assert.equal(j.listOutbox().length, 0);
    assert.equal(j.listClaims().length, 0);
    assert.equal(fs.readdirSync(j.payloadDir).length, 0);
    assert.equal(j.ackOutbox('task-p', 'att-p').ok, true, '重复 ACK 必须幂等');

    assert.equal(j.enqueueOutcome({ taskId: 'task-r', attemptId: 'att-r', holder: 'w2/1-bb', leaseEpoch: 4, protocol: 2, body: { status: 'done', note: 'reject-me' } }).ok, true);
    const rej = j.rejectOutbox('task-r', 'att-r', 'lease-epoch-stale', 'fenced out');
    assert.equal(rej.ok, true);
    assert.equal(j.listOutbox().length, 0);
    assert.equal(fs.readdirSync(j.payloadDir).length, 0);
    assert.ok(j.status().diagnostics.some((d) => d.code === 'lease-epoch-stale'));

    assert.equal(j.enqueueOutcome({ taskId: 'task-c', attemptId: 'att-c', holder: 'w2/1-bb', leaseEpoch: 5, protocol: 2, body: { status: 'done', note: 'corrupt-me' } }).ok, true);
    const payloadFile = path.join(j.payloadDir, fs.readdirSync(j.payloadDir)[0]);
    fs.writeFileSync(payloadFile, '{not-json', 'utf8');
    const bad = j.readOutboxPayload(j.listOutbox()[0]);
    assert.equal(bad.ok, false);
    assert.equal(bad.corrupt, true);
    assert.equal(j.rejectOutbox('task-c', 'att-c', 'payload-corrupt', bad.error || 'corrupt').ok, true);
    assert.equal(j.listOutbox().length, 0);
    assert.ok(j.status().diagnostics.some((d) => d.code === 'payload-corrupt'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WJ-03 journal 损坏被隔离为 .corrupt-* 并标 degraded/loadIssue，不崩且可重建', () => {
  const dir = tmpDir('corrupt');
  try {
    const j = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w3' });
    fs.writeFileSync(j.file, '{broken-json', 'utf8');
    const st0 = j.status();
    assert.equal(st0.degraded, true);
    assert.ok(st0.loadIssue);
    const backups = fs.readdirSync(path.dirname(j.file)).filter((n) => n.includes('.corrupt-'));
    assert.ok(backups.length >= 1, '损坏文件必须留 .corrupt-* 隔离副本');
    assert.equal(j.recordClaim({ taskId: 'task-z', attemptId: 'att-z', holder: 'w3/1-cc', leaseEpoch: 1, protocol: 2 }).ok, true);
    assert.equal(j.getClaim('task-z').attemptId, 'att-z');
    assert.ok(fs.readFileSync(j.file, 'utf8').includes('task-z'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WJ-04 同机不同 workerId 的 journal 文件隔离；同 workerId 重启沿用同一文件续账', () => {
  const dir = tmpDir('iso');
  try {
    const a = createWorkerJournal({ stateDir: dir, machine: 'same-host', workerId: 'slot-a' });
    const b = createWorkerJournal({ stateDir: dir, machine: 'same-host', workerId: 'slot-b' });
    const a2 = createWorkerJournal({ stateDir: dir, machine: 'same-host', workerId: 'slot-a' });
    assert.notEqual(a.file, b.file);
    assert.equal(a.file, a2.file);
    assert.equal(path.dirname(a.file), path.dirname(b.file));
    assert.equal(a.recordClaim({ taskId: 'only-a', attemptId: 'att-a', holder: 'slot-a/1-xx', leaseEpoch: 1, protocol: 2 }).ok, true);
    assert.equal(b.listClaims().length, 0, '同机另一个 workerId 的 claim 不应互相可见');
    assert.equal(a2.listClaims().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WORKER-01 claim 响应丢失：对账发现板端已由本实例持有 → 立即恢复执行、claimsRecovered 计数、journal 清空', async () => {
  const dir = tmpDir('lost');
  try {
    const board = makeFakeBoard({ claimResponseLostOnce: true });
    let executions = 0;
    const w = makeWorker({
      board: board.api, stateDir: dir, randomId: () => 'abcd',
      executeTask: async () => { executions += 1; return { status: 'done', note: 'recovered after lost claim response' }; },
    });
    const r = await w.tick();
    await w.waitForIdle({ timeoutMs: 6000 });
    const st = w.status();
    assert.deepEqual(r.claimed, ['t-unit-1']);
    assert.equal(board.calls.claim.length, 1);
    assert.ok(board.calls.claim[0].protocol >= 2 && !('leaseEpoch' in board.calls.claim[0]), 'claim 请求只需上报 protocol，由板端发放 epoch');
    assert.ok(st.stats.claimsRecovered >= 1);
    assert.equal(executions, 1);
    assert.equal(board.getTask().status, 'done');
    assert.equal(w.journal.listClaims().length, 0);
    assert.equal(w.journal.listOutbox().length, 0);
    const doneMark = board.calls.mark.find((m) => m.status === 'done');
    assert.ok(doneMark && doneMark.leaseEpoch === 1 && doneMark.protocol >= 2, `终态回写必须带当前 epoch/protocol：${JSON.stringify(doneMark)}`);
    await w.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WORKER-02 断网终态先落持久 pending outbox；重启后新进程继续补写并只清 payload 于板端确认之后', async () => {
  const dir = tmpDir('offline');
  try {
    const offlineBoard = makeFakeBoard({ offline: true });
    let execA = 0;
    const wA = makeWorker({
      board: offlineBoard.api, stateDir: dir,
      executeTask: async () => { execA += 1; return { status: 'done', note: 'persisted-offline-result' }; },
    });
    const tick = await wA.tick();
    assert.deepEqual(tick.claimed, ['t-unit-1']);
    await wA.waitForIdle({ timeoutMs: 9000 });
    const stA = wA.status();
    assert.equal(stA.journal.pending, 1);
    assert.equal(stA.journal.degraded, false);
    const outbox = wA.journal.listOutbox();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].taskId, 't-unit-1');
    assert.equal(outbox[0].status, 'done');
    assert.ok(outbox[0].outcomeDigest, 'outbox 必须记录结果摘要');
    const payloadFiles = fs.readdirSync(wA.journal.payloadDir);
    assert.equal(payloadFiles.length, 1);
    assert.ok(offlineBoard.calls.mark.filter((m) => m.status === 'done').length >= 2, '断网时应已尝试重试');
    assert.notEqual(offlineBoard.getTask().status, 'done', '板端未确认前不得假标终态');
    await wA.stop();

    const onlineBoard = makeFakeBoard({ initialTask: offlineBoard.getTask(), offline: false });
    let execB = 0;
    const wB = makeWorker({
      board: onlineBoard.api, stateDir: dir, randomId: () => 'efgh',
      executeTask: async () => { execB += 1; return { status: 'done', note: 'must-not-rerun' }; },
    });
    await wB.tick();
    await wB.waitForIdle({ timeoutMs: 6000 });
    for (let i = 0; i < 5 && wB.journal.listOutbox().length > 0; i += 1) { await sleep(220); await wB.tick(); }
    const stB = wB.status();
    assert.equal(onlineBoard.calls.claim.length, 0, '重启补写不应重新 claim/重复执行');
    assert.equal(execB, 0);
    assert.equal(execA, 1);
    assert.equal(onlineBoard.getTask().status, 'done');
    assert.ok(String(onlineBoard.getTask().note).includes('persisted-offline-result'));
    const doneMark = onlineBoard.calls.mark.find((m) => m.status === 'done');
    assert.ok(doneMark && doneMark.leaseEpoch === 1 && doneMark.holder === outbox[0].holder, '重启补写必须沿用持久化的 holder/leaseEpoch');
    assert.equal(wB.journal.listOutbox().length, 0);
    assert.equal(wB.journal.listClaims().length, 0);
    assert.equal(fs.readdirSync(wB.journal.payloadDir).length, 0);
    assert.ok(stB.stats.outboxAcked >= 1);
    await wB.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WORKER-03 journal 目录不可写：显式告警并降级到内存队列，结果仍送达板端（不静默丢任务）', async () => {
  const dir = tmpDir('unwritable');
  try {
    const badPath = path.join(dir, 'occupied-by-file');
    fs.writeFileSync(badPath, 'occupied', 'utf8');
    const direct = createWorkerJournal({ stateDir: badPath, machine: 'm9', workerId: 'w9' });
    const rc = direct.recordClaim({ taskId: 'x', attemptId: 'a', holder: 'h', leaseEpoch: 1, protocol: 2 });
    assert.equal(rc.ok, false);
    assert.match(String(rc.error), /^journal-dir:/);

    const board = makeFakeBoard();
    const warns = [];
    const log = { debug() {}, info() {}, warn(m) { warns.push(String(m)); }, error(m) { warns.push(String(m)); } };
    let executions = 0;
    const w = makeWorker({
      board: board.api, stateDir: badPath, log,
      executeTask: async () => { executions += 1; return { status: 'done', note: 'degraded memory delivery' }; },
    });
    await w.tick();
    await w.waitForIdle({ timeoutMs: 6000 });
    const st = w.status();
    assert.equal(st.journal.degraded, true);
    assert.ok(warns.length > 0, '必须记录 journal 告警');
    assert.equal(executions, 1);
    assert.equal(board.getTask().status, 'done');
    assert.ok(String(board.getTask().note).includes('degraded memory delivery'));
    await w.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
