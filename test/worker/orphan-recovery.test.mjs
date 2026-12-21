import { PYTHON_EXE } from '../helper/python.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker } from '../../lib/worker/worker.js';
import { createBoardClient } from '../../lib/worker/board-client.js';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const BOARD_SERVER_PY = path.join(ROOT, 'tools', 'board_server.py');

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

const BASE_CONFIG = {
  machine: 'worker-3',
  workerId: 'worker-3',
  boardUrl: 'http://127.0.0.1:8977',
  pollMs: 200,
  beatMs: 60000,
  backoffMs: 200,
  maxBackoffMs: 1000,
  leaseMinutes: 10,
  maxConcurrent: 1,
  allowlist: [],
  approvalMode: 'manual',
  orphanPolicy: 'blocked',
};

function makeBoard(tasks) {
  const calls = [];
  return {
    tasks,
    calls,
    async snapshot() {
      calls.push({ kind: 'snapshot', ok: true });
      return { ok: true, status: 200, data: { tasks } };
    },
    async claim(body) {
      calls.push({ kind: 'claim', ...body });
      const t = tasks[body.taskId];
      if (!t) return { ok: false, status: 404, error: '没有这个任务' };
      if (String(t.status) !== 'queued') return { ok: false, status: 409, error: '任务不在 queued' };
      t.status = 'claimed';
      t.machine = body.machine;
      t.holder = body.holder;
      return { ok: true, status: 200, data: { ok: true } };
    },
    async mark(body) {
      calls.push({ kind: 'mark', ...body });
      const t = tasks[body.taskId];
      if (t) {
        t.status = body.status;
        if (body.note !== undefined) t.note = body.note;
        if (body.status === 'queued') {
          delete t.holder;
          delete t.taker;
          delete t.remote_id;
          t.lease_until = 0;
        } else if (body.status === 'blocked') {
          delete t.holder;
          delete t.lease_until;
        }
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
    async beat(body) {
      calls.push({ kind: 'beat', ...body });
      return { ok: true, status: 200, data: { ok: true } };
    },
  };
}

function task(id, over = {}) {
  return {
    id,
    title: `任务 ${id}`,
    status: 'stale',
    dispatch: 'auto',
    machine: 'worker-3',
    mode: 'exec',
    goal: '{"scriptPath":"C:\\\\tools\\\\a.ps1"}',
    holder: 'worker-3/9999-abcd1234',
    lease_until: Math.floor(Date.now() / 1000) - 600,
    created_at: 1000,
    ...over,
  };
}

function makeWorker(board, executeTask, configOver = {}) {
  return createWorker({
    config: { ...BASE_CONFIG, ...configOver },
    board,
    executeTask,
    recoverOnStart: false,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
}

function startBoard(port, stateFile, tokenMap) {
  const child = spawn(
    PY,
    [BOARD_SERVER_PY, '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: tokenMap,
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  return { child };
}

async function waitHealth(port, child, timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('board health timeout');
}

async function stopBoard(handle) {
  if (handle && handle.child && handle.child.exitCode === null) {
    handle.child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      handle.child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

test('LOG-01：stale 态 exec 与 exec-legacy 孤儿只接管置 blocked 且绝不重跑（即使 orphanPolicy=requeue）', async () => {
  const boards = makeBoard({
    ex1: task('ex1', { mode: 'exec', status: 'stale' }),
    exLegacy: task('exLegacy', { mode: 'exec-legacy', status: 'stale' }),
  });
  let executed = 0;
  const worker = makeWorker(
    boards,
    async () => {
      executed += 1;
      return { status: 'done', stage: 'exec', note: 'ok', result: { ok: true }, artifact: '' };
    },
    { orphanPolicy: 'requeue' },
  );

  const rec1 = await worker.recoverOrphans();
  assert.deepEqual(rec1.adopted.sort(), ['ex1', 'exLegacy']);
  assert.equal(boards.tasks.ex1.status, 'blocked');
  assert.equal(boards.tasks.exLegacy.status, 'blocked');
  assert.match(boards.tasks.ex1.note, /reason=orphan-stale/);
  assert.match(boards.tasks.exLegacy.note, /reason=orphan-stale/);

  await worker.tick();
  assert.equal(executed, 0, 'exec / exec-legacy 孤儿绝不重跑');

  const rec2 = await worker.recoverOrphans();
  assert.deepEqual(rec2.adopted, [], '二次 recoverOrphans 必须幂等');
});

test('Issue #10-1：stale 态 agent 孤儿（本机或空 taker、无 remote_id）接管为 blocked（agent-stale-unknown），不再自动 requeue', async () => {
  const boards = makeBoard({
    agEmptyTaker: task('agEmptyTaker', { mode: 'agent', status: 'stale', goal: 'summarize', taker: '', remote_id: '' }),
    agSameTaker: task('agSameTaker', { mode: 'agent', status: 'stale', goal: 'summarize 2', taker: 'worker-3', remote_id: '' }),
  });
  const worker = makeWorker(
    boards,
    async () => ({ status: 'done', stage: 'agent', note: 'ok', result: { ok: true }, artifact: '' }),
    { orphanPolicy: 'blocked' },
  );

  const rec1 = await worker.recoverOrphans();
  assert.deepEqual(rec1.adopted.sort(), ['agEmptyTaker', 'agSameTaker']);
  assert.equal(boards.tasks.agEmptyTaker.status, 'blocked');
  assert.equal(boards.tasks.agSameTaker.status, 'blocked');
  assert.match(boards.tasks.agEmptyTaker.note, /reason=agent-stale-unknown/);
  assert.match(boards.tasks.agSameTaker.note, /reason=agent-stale-unknown/);
  // 保守策略：即使调用方显式配了 orphanPolicy=requeue，agent 也只标 blocked，防止重复副作用
  const boards2 = makeBoard({
    agRequeue: task('agRequeue', { mode: 'agent', status: 'stale', goal: 'summarize', taker: '', remote_id: '' }),
  });
  const worker2 = makeWorker(
    boards2,
    async () => ({ status: 'done', stage: 'agent', note: 'ok', result: { ok: true }, artifact: '' }),
    { orphanPolicy: 'requeue' },
  );
  const recR = await worker2.recoverOrphans();
  assert.deepEqual(recR.adopted, ['agRequeue']);
  assert.equal(boards2.tasks.agRequeue.status, 'blocked');
  assert.match(boards2.tasks.agRequeue.note, /reason=agent-stale-unknown/);

  const rec2 = await worker.recoverOrphans();
  assert.deepEqual(rec2.adopted, [], 'agent 孤儿标 blocked 后不再重复接管');
});

test('LOG-01：不得接管带 remote_id、他机 taker 或他机 holder 的 stale 任务', async () => {
  const boards = makeBoard({
    withRemote: task('withRemote', { mode: 'agent', status: 'stale', remote_id: 'rem-123' }),
    foreignTaker: task('foreignTaker', { mode: 'agent', status: 'stale', taker: 'worker-1', remote_id: '' }),
    foreignHolder: task('foreignHolder', { mode: 'exec', status: 'stale', holder: 'worker-1/1-aa' }),
  });
  const worker = makeWorker(boards, async () => ({ status: 'done', stage: 'exec', note: 'ok', result: { ok: true }, artifact: '' }));

  const rec = await worker.recoverOrphans();
  assert.deepEqual(rec.adopted, []);
  assert.equal(boards.tasks.withRemote.status, 'stale');
  assert.equal(boards.tasks.foreignTaker.status, 'stale');
  assert.equal(boards.tasks.foreignHolder.status, 'stale');
  assert.equal(boards.calls.filter((c) => c.kind === 'mark').length, 0);
});

test('Issue #10-1 真实 HTTP 板子端到端：租约过期折算 stale 后，worker 接管 exec→blocked(0 次执行) 与 agent→blocked（agent-stale-unknown）并幂等', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log01-real-board-'));
  const stateFile = path.join(dir, 'state.json');
  const nowSec = Math.floor(Date.now() / 1000);
  const expiredLease = nowSec - 600;
  const ADMIN = 'tok-admin-log01-0123456789';
  const WORKER3_TOK = 'tok-worker-3-log01-0123456789';

  fs.writeFileSync(stateFile, JSON.stringify({
    updated: nowSec,
    machines: {},
    events: [],
    tasks: {
      'exec-stale-1': {
        status: 'claimed',
        machine: 'worker-3',
        owner: 'worker-3',
        mode: 'exec',
        dispatch: 'auto',
        goal: '{"scriptPath":"C:\\\\tools\\\\a.ps1"}',
        holder: 'worker-3/9999-abcd1234',
        claimed_at: expiredLease - 600,
        lease_until: expiredLease,
        updated_at: expiredLease,
        remote_id: '',
      },
      'agent-stale-1': {
        status: 'running',
        machine: 'worker-3',
        owner: 'worker-3',
        mode: 'agent',
        dispatch: 'auto',
        goal: 'recover agent task',
        holder: 'worker-3/9999-abcd1234',
        taker: '',
        claimed_at: expiredLease - 600,
        lease_until: expiredLease,
        updated_at: expiredLease,
        remote_id: '',
      },
    },
  }), 'utf8');

  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN, 'worker-3': WORKER3_TOK }));
  try {
    await waitHealth(port, handle.child);
    const board = createBoardClient({ baseUrl: `http://127.0.0.1:${port}`, token: WORKER3_TOK, machine: 'worker-3' });

    // 先确认真实板子读快照已将两个任务折算为 stale
    const preSnap = await board.snapshot();
    assert.equal(preSnap.ok, true);
    assert.equal(preSnap.data.tasks['exec-stale-1'].status, 'stale');
    assert.equal(preSnap.data.tasks['agent-stale-1'].status, 'stale');

    let executed = 0;
    const worker = createWorker({
      config: { ...BASE_CONFIG, boardUrl: `http://127.0.0.1:${port}`, token: WORKER3_TOK },
      board,
      executeTask: async () => {
        executed += 1;
        return { status: 'done', stage: 'exec', note: 'ok', result: { ok: true }, artifact: '' };
      },
      recoverOnStart: false,
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });

    const rec1 = await worker.recoverOrphans();
    assert.deepEqual(rec1.adopted.sort(), ['agent-stale-1', 'exec-stale-1']);

    const postSnap = await board.snapshot();
    assert.equal(postSnap.ok, true);
    assert.equal(postSnap.data.tasks['exec-stale-1'].status, 'blocked');
    assert.match(postSnap.data.tasks['exec-stale-1'].note, /reason=orphan-stale/);
    assert.equal(postSnap.data.tasks['agent-stale-1'].status, 'blocked');
    assert.equal(postSnap.data.tasks['agent-stale-1'].holder, undefined);
    assert.match(postSnap.data.tasks['agent-stale-1'].note, /reason=agent-stale-unknown/);
    // 人工处置入口仍在：blocked 任务可被显式重派/操作，不会被自动再认领
    const postClaim = await board.claim({ taskId: 'agent-stale-1', machine: 'worker-3', holder: 'worker-3/1-x' });
    assert.equal(postClaim.ok, false, 'blocked 的 agent 孤儿不得被自动重新认领（不会被重复执行）');

    // 只跑一次 recoverOrphans 后再跑第二次，必须幂等；且 exec 任务绝不执行
    const rec2 = await worker.recoverOrphans();
    assert.deepEqual(rec2.adopted, []);
    assert.equal(executed, 0);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
