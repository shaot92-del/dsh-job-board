import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createWorker, taskList, isClaimable, sortByCreatedAt } from '../../lib/worker/worker.js';
import { registerShellTools } from '../../lib/shell.js';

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

function makeBoard(tasks, opts = {}) {
  const calls = [];
  return {
    tasks,
    calls,
    opts,
    async snapshot() {
      if (opts.snapshotFailTimes && opts.snapshotFailTimes > 0) {
        opts.snapshotFailTimes -= 1;
        calls.push({ kind: 'snapshot', ok: false });
        return { ok: false, status: 0, error: 'ECONNREFUSED', network: true };
      }
      calls.push({ kind: 'snapshot', ok: true });
      return { ok: true, status: 200, data: { tasks } };
    },
    async claim(body) {
      calls.push({ kind: 'claim', ...body });
      const t = tasks[body.taskId];
      if (!t) return { ok: false, status: 404, error: '没有这个任务' };
      if (opts.claimConflict) return { ok: false, status: 409, error: '已被占用' };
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
        if (body.result) t.result = body.result;
        if (body.artifact) t.artifact = body.artifact;
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
    async beat(body) {
      calls.push({ kind: 'beat', ...body });
      if (opts.beatTerminal409) return { ok: false, status: 409, error: '终态任务不再接受 beat' };
      return { ok: true, status: 200, data: { ok: true } };
    },
  };
}

function task(id, over = {}) {
  return {
    id,
    title: `任务 ${id}`,
    status: 'queued',
    dispatch: 'auto',
    machine: 'worker-3',
    mode: 'exec',
    goal: '{"scriptPath":"C:\\\\tools\\\\a.ps1"}',
    created_at: 1000,
    ...over,
  };
}

function doneOutcome(over = {}) {
  return { status: 'done', stage: 'exec', note: 'stage=exec exit=0 result=ok', result: { ok: true }, artifact: '', ...over };
}

function makeWorker(board, executeTask, configOver = {}, workerOpts = {}) {
  return createWorker({
    config: { ...BASE_CONFIG, ...configOver },
    board,
    executeTask,
    recoverOnStart: false,
    log: { debug() {}, info() {}, warn() {}, error() {} },
    ...workerOpts,
  });
}

test('taskList / isClaimable / sortByCreatedAt：board 的 tasks 是对象不是数组', () => {
  const list = taskList({ a: { status: 'queued' }, b: null, c: { status: 'done' } });
  assert.deepEqual(list.map((t) => t.id).sort(), ['a', 'c']);

  assert.equal(isClaimable(task('x'), { machine: 'worker-3' }), true);
  assert.equal(isClaimable(task('x'), { machine: 'worker-1' }), false);
  assert.equal(isClaimable(task('x', { dispatch: 'manual' }), { machine: 'worker-3' }), false);
  assert.equal(isClaimable(task('x', { status: 'claimed' }), { machine: 'worker-3' }), false);
  assert.equal(isClaimable(task('x', { remote_id: 'hub-1' }), { machine: 'worker-3' }), false);

  const sorted = [task('b', { created_at: 2 }), task('a', { created_at: 1 })].sort(sortByCreatedAt);
  assert.deepEqual(sorted.map((t) => t.id), ['a', 'b']);
});

test('tick：认领 → running → 执行 → 回写 done（note 带 worker 前缀与 stage）', async () => {
  const seen = [];
  const boards = makeBoard({ t1: task('t1') });
  const worker = makeWorker(boards, async (t) => {
    seen.push(t.id);
    return doneOutcome();
  });
  const res = await worker.tick();
  assert.deepEqual(res.claimed, ['t1']);
  await worker.waitForIdle({ timeoutMs: 2000 });

  assert.deepEqual(seen, ['t1']);
  assert.equal(boards.tasks.t1.status, 'done');
  assert.match(boards.tasks.t1.note, /^worker:worker-3 inst:/);
  assert.match(boards.tasks.t1.note, /stage=exec exit=0/);

  const claim = boards.calls.find((c) => c.kind === 'claim');
  assert.equal(claim.machine, 'worker-3');
  assert.equal(claim.holder, worker.instanceId);
  assert.equal(claim.maintReceiptVersion, 1, '新 worker 必须声明维护完成协议');
  assert.match(claim.note, /^worker:worker-3/);

  const marks = boards.calls.filter((c) => c.kind === 'mark').map((c) => c.status);
  assert.deepEqual(marks, ['running', 'done']);
  assert.equal(worker.status().stats.done, 1);
  assert.equal(worker.status().stats.claimed, 1);
  assert.equal(worker.jobs.size, 0);
});

test('G-03：maint 完成回写带原票据与结构化 reason', async () => {
  const boards = makeBoard({ m1: task('m1', { mode: 'maint', maint_ticket: 'T'.repeat(32) }) });
  const worker = makeWorker(boards, async () => doneOutcome({ reason: 'ok' }));
  const res = await worker.tick();
  assert.deepEqual(res.claimed, ['m1']);
  await worker.waitForIdle({ timeoutMs: 2000 });
  const done = boards.calls.find((c) => c.kind === 'mark' && c.status === 'done');
  assert.ok(done, '必须回写 done');
  assert.equal(done.maintTicket, 'T'.repeat(32), '完成标记必须携带原 maint 票据');
  assert.equal(done.reason, 'ok', '结构化 reason 供面板/审批入口读取');
});

test('tick：只认领 queued + auto + 本机 + 无 remote_id', async () => {
  const boards = makeBoard({
    manual: task('manual', { dispatch: 'manual' }),
    other: task('other', { machine: 'worker-1' }),
    taken: task('taken', { remote_id: 'hub-7' }),
    done: task('done', { status: 'done' }),
    mine: task('mine'),
  });
  const checked = [];
  const worker = makeWorker(boards, async (t) => {
    checked.push(t.id);
    return doneOutcome();
  });
  await worker.tick();
  await worker.waitForIdle({ timeoutMs: 2000 });
  assert.deepEqual(checked, ['mine']);
  assert.equal(boards.calls.filter((c) => c.kind === 'claim').length, 1);
});

test('认领冲突（409）：不执行、不回写、计数进 claimErrors', async () => {
  const boards = makeBoard({ t1: task('t1') }, { claimConflict: true });
  let executed = 0;
  const worker = makeWorker(boards, async () => {
    executed += 1;
    return doneOutcome();
  });
  const res = await worker.tick();
  assert.deepEqual(res.claimed, []);
  assert.equal(executed, 0);
  assert.equal(boards.tasks.t1.status, 'queued');
  assert.equal(worker.status().stats.claimErrors, 1);
  assert.equal(boards.calls.filter((c) => c.kind === 'mark').length, 0);
});

test('看板不可达：tick 返回退避时长，连续失败指数增长，恢复后清零', async () => {
  const boards = makeBoard({}, { snapshotFailTimes: 2 });
  const worker = makeWorker(boards, async () => doneOutcome());
  const first = await worker.tick();
  assert.equal(first.skipped, 'board');
  assert.equal(first.backoffMs, 200);
  const second = await worker.tick();
  assert.equal(second.backoffMs, 400);
  const third = await worker.tick();
  assert.equal(third.skipped, undefined);
  assert.equal(worker.status().consecutiveFailures, 0);
});

test('并发上限：maxConcurrent=1 时第二个任务要等第一个做完', async () => {
  const boards = makeBoard({ a: task('a', { created_at: 1 }), b: task('b', { created_at: 2 }) });
  const releases = [];
  const started = [];
  const worker = makeWorker(boards, (t) =>
    new Promise((resolve) => {
      started.push(t.id);
      releases.push(() => resolve(doneOutcome()));
    }),
  );

  await worker.tick();
  assert.deepEqual(started, ['a']);
  const busy = await worker.tick();
  assert.equal(busy.skipped, 'busy');

  const jobA = [...worker.jobs.values()][0];
  releases.shift()();
  await jobA.promise;
  assert.equal(boards.tasks.a.status, 'done');

  await worker.tick();
  assert.deepEqual(started, ['a', 'b']);
  releases.shift()();
  await worker.waitForIdle({ timeoutMs: 2000 });
  assert.equal(boards.tasks.b.status, 'done');
});

test('取消：abort 后运行中的任务回写 blocked/canceled', async () => {
  const boards = makeBoard({ t1: task('t1') });
  const worker = makeWorker(
    boards,
    (t, { signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () =>
          resolve({ status: 'blocked', stage: 'exec', note: 'stage=exec reason=canceled', result: null, artifact: '' }),
        );
      }),
  );
  await worker.tick();
  assert.equal(worker.cancelTask('t1').ok, true);
  await worker.waitForIdle({ timeoutMs: 2000 });
  assert.equal(boards.tasks.t1.status, 'blocked');
  assert.match(boards.tasks.t1.note, /reason=canceled/);
  assert.equal(worker.cancelTask('nope').ok, false);
});

test('执行抛异常：兜底成 failed/internal-error，任务不会留在 running', async () => {
  const boards = makeBoard({ t1: task('t1') });
  const worker = makeWorker(boards, async () => {
    throw new Error('boom in executor');
  });
  await worker.tick();
  await worker.waitForIdle({ timeoutMs: 2000 });
  assert.equal(boards.tasks.t1.status, 'failed');
  assert.match(boards.tasks.t1.note, /reason=internal-error/);
  assert.match(boards.tasks.t1.note, /boom in executor/);
});

test('孤儿任务：holder 是我的、租约已过期 → 标 blocked 且绝不重放', async () => {
  const nowSec = Date.now() / 1000;
  const boards = makeBoard({
    orphan: {
      ...task('orphan', {
        status: 'claimed',
        note: 'worker:worker-3 inst:worker-3/9999-abcd stage=exec',
        lease_until: nowSec - 600,
        holder: 'worker-3/9999-abcd',
      }),
    },
  });
  let executed = 0;
  const worker = makeWorker(boards, async () => {
    executed += 1;
    return doneOutcome();
  });

  const rec = await worker.recoverOrphans();
  assert.deepEqual(rec.adopted, ['orphan']);
  assert.equal(boards.tasks.orphan.status, 'blocked');
  assert.match(boards.tasks.orphan.note, /reason=orphan/);

  const mark = boards.calls.find((c) => c.kind === 'mark');
  assert.equal(mark.status, 'blocked');
  assert.equal(mark.holder, undefined, '孤儿接管不能带 holder（老实例 id 会 409）');

  await worker.tick();
  assert.equal(executed, 0, '孤儿任务绝不能被重新执行');
});

test('孤儿任务：归属看 holder 不看 note（note 谁都能写）', async () => {
  const nowSec = Date.now() / 1000;
  const expired = nowSec - 3600;
  const boards = makeBoard({
    // note 冒充我们的 workerId，但 holder 是别的 worker —— 不许接管
    forged: {
      ...task('forged', { status: 'running', note: 'worker:worker-3 inst:worker-3/1-aa', lease_until: expired }),
      holder: 'OTHER/9-zz',
    },
    // 真正的我们的孤儿（结构字段与 note 都对）
    real: {
      ...task('real', { status: 'running', note: 'worker:worker-3 inst:worker-3/2-bb', lease_until: expired }),
      holder: 'worker-3/2-bb',
    },
  });
  const worker = makeWorker(boards, async () => doneOutcome());
  const rec = await worker.recoverOrphans();
  assert.deepEqual(rec.adopted, ['real']);
  assert.equal(boards.tasks.forged.status, 'running', '别人的任务不许动');
});

test('finishTask：note / artifact 落看板前要脱敏（token 与家目录）', async () => {
  const boards = makeBoard({ t1: task('t1') });
  const token = 'supersecret-token-abc123';
  const home = os.homedir();
  const worker = makeWorker(
    boards,
    async () => ({
      status: 'failed',
      stage: 'exec',
      note: `stage=exec exit=1 stderr=x-board-token: ${token} home ${home}\\x`,
      result: null,
      artifact: `${home}\\.dsh\\board-tokens.txt`,
    }),
    { ...BASE_CONFIG, token },
  );
  await worker.tick();
  await new Promise((r) => setTimeout(r, 30));
  const mark = boards.calls.find((c) => c.kind === 'mark' && c.status === 'failed');
  assert.ok(mark, '应该有 failed 回写');
  assert.ok(!mark.note.includes(token), `note 泄漏 token: ${mark.note}`);
  assert.ok(!mark.note.includes(home), `note 泄漏家目录: ${mark.note}`);
  assert.ok(!String(mark.artifact || '').includes(home), `artifact 泄漏家目录: ${mark.artifact}`);
});

test('孤儿任务：租约还没过期 → 不动（可能是同机另一个存活实例）', async () => {
  const nowSec = Date.now() / 1000;
  const boards = makeBoard({
    live: {
      ...task('live', { status: 'running', note: 'worker:worker-3 inst:other', lease_until: nowSec + 600 }),
    },
  });
  const worker = makeWorker(boards, async () => doneOutcome());
  const rec = await worker.recoverOrphans();
  assert.deepEqual(rec.adopted, []);
  assert.equal(boards.calls.filter((c) => c.kind === 'mark').length, 0);
});

test('孤儿任务：workerId 不是我的就不碰', async () => {
  const nowSec = Date.now() / 1000;
  const boards = makeBoard({
    foreign: { ...task('foreign', { status: 'claimed', note: 'worker:worker-2 inst:x', lease_until: nowSec - 600 }) },
  });
  const worker = makeWorker(boards, async () => doneOutcome());
  const rec = await worker.recoverOrphans();
  assert.equal(rec.checked, 0);
});

test('orphanPolicy=ignore 时完全不检查', async () => {
  const boards = makeBoard({});
  const worker = makeWorker(boards, async () => doneOutcome(), { orphanPolicy: 'ignore' });
  const rec = await worker.recoverOrphans();
  assert.equal(rec.skipped, 'policy');
  assert.equal(boards.calls.length, 0);
});

test('drain：不接新任务；resume 后恢复', async () => {
  const boards = makeBoard({ t1: task('t1') });
  const worker = makeWorker(boards, async () => doneOutcome());
  worker.drain();
  const res = await worker.tick();
  assert.equal(res.skipped, 'mode');
  assert.equal(boards.calls.filter((c) => c.kind === 'claim').length, 0);
  worker.resume();
  await worker.tick();
  await worker.waitForIdle({ timeoutMs: 2000 });
  assert.equal(boards.tasks.t1.status, 'done');
});

test('mode=off 时不启动主循环', async () => {
  const worker = makeWorker(makeBoard({}), async () => doneOutcome(), { workerMode: 'off' });
  const res = await worker.start();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'mode-off');
  await worker.stop({ waitMs: 10 });
});

test('start/stop：循环跑起来后 stop 能立刻返回', async () => {
  const boards = makeBoard({});
  const worker = makeWorker(boards, async () => doneOutcome());
  await worker.start();
  await new Promise((r) => setTimeout(r, 50));
  const stopped = await worker.stop({ waitMs: 1000 });
  assert.equal(stopped.ok, true);
  assert.equal(worker.status().running, false);
});

test('stop 后 tick 不再认领，resume 清掉 stopped', async () => {
  const boards = makeBoard({});
  const worker = makeWorker(boards, async () => doneOutcome());
  await worker.start();
  await worker.stop({ waitMs: 1000 });
  const claimsBefore = boards.calls.filter((c) => c.kind === 'claim').length;
  boards.tasks.t1 = task('t1');
  const blocked = await worker.tick();
  assert.equal(blocked.skipped, 'stopped');
  assert.equal(boards.calls.filter((c) => c.kind === 'claim').length, claimsBefore);
  worker.resume();
  // v2.9.9：resume 现在会真正重启主循环。等它把 t1 认领并执行完（轮询到 done，
  // 避免与后台 tick 的调度时序竞争；旧版这里用手动 tick + waitForIdle 会有竞态）。
  const resumeDeadline = Date.now() + 3000;
  while (boards.tasks.t1.status !== 'done' && Date.now() < resumeDeadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(boards.tasks.t1.status, 'done');
  // 测试结束前停掉后台主循环，避免泄漏到其它用例。
  await worker.stop({ waitMs: 200 });
});

test('finishTask：result.reasons 落看板前也要脱敏（stdout 通道，P1-1 残留）', async () => {
  const boards = makeBoard({ t1: task('t1') });
  const token = 'opaque-board-token-9f8e7d6c5b4a';
  const home = os.homedir();
  const worker = makeWorker(
    boards,
    async () => ({
      status: 'failed',
      stage: 'exec',
      note: 'stage=exec exit=1',
      result: { ok: false, expected: 30, actual: 0, reasons: ['token ' + token + ' expired', 'home ' + home] },
      artifact: '',
    }),
    { ...BASE_CONFIG, token },
  );
  await worker.tick();
  await new Promise((r) => setTimeout(r, 30));
  const mark = boards.calls.find((c) => c.kind === 'mark' && c.status === 'failed');
  assert.ok(mark, '应该有 failed 回写');
  const json = JSON.stringify(mark.result);
  assert.ok(!json.includes(token), `result 泄漏 token: ${json}`);
  assert.ok(!json.includes(home), `result 泄漏家目录: ${json}`);
  assert.equal(mark.result.ok, false);
  assert.equal(mark.result.expected, 30);
});

test('finishTask：reason 里的 token 跨越 120 字符边界时也必须被完整打码（result.js 不再预截断）', async () => {
  const boards = makeBoard({ t1: task('t1') });
  const token = 'opaque-board-token-boundary-1a2b3c4d5e6f';
  // 让 token 从第 110 字符开始，横跨 120 边界：净化阶段若先截到 120，token 会被切成 10 字符残片
  const padded = 'p'.repeat(110) + token + ' tail';
  const worker = makeWorker(
    boards,
    async () => ({
      status: 'failed',
      stage: 'exec',
      note: 'stage=exec exit=1',
      result: { ok: false, reasons: [padded] },
      artifact: '',
    }),
    { ...BASE_CONFIG, token },
  );
  await worker.tick();
  await new Promise((r) => setTimeout(r, 30));
  const mark = boards.calls.find((c) => c.kind === 'mark' && c.status === 'failed');
  assert.ok(mark, '应该有 failed 回写');
  const first = String((mark.result && mark.result.reasons && mark.result.reasons[0]) || '');
  assert.ok(!first.includes(token.slice(0, 10)), `reason 泄漏 token 前缀残片: ${first}`);
  assert.equal(first.length <= 120, true, '最终落板仍必须 ≤120 字符');
});

test('finishTask：result 里夹带的额外字段被丢掉', async () => {
  const boards = makeBoard({ t1: task('t1') });
  const worker = makeWorker(boards, async () => ({
    status: 'done',
    stage: 'exec',
    note: 'stage=exec exit=0',
    result: { ok: true, actual: 3, extra: 'should-not-survive', nested: { a: 1 } },
    artifact: '',
  }));
  await worker.tick();
  await new Promise((r) => setTimeout(r, 30));
  const mark = boards.calls.find((c) => c.kind === 'mark' && c.status === 'done');
  assert.deepEqual(Object.keys(mark.result).sort(), ['actual', 'ok']);
});

test('孤儿任务：没有 holder 的任务不自动接管（note 自称是我的也不认）', async () => {
  const nowSec = Date.now() / 1000;
  const tasks = {
    forged: task('forged', {
      status: 'running',
      machine: 'worker-3',
      holder: '',
      note: 'worker:worker-3 inst:worker-3/9-zz stage=exec',
      lease_until: nowSec - 600,
    }),
    alsoForged: task('alsoForged', {
      status: 'claimed',
      machine: 'worker-3',
      holder: '',
      note: 'hello worker:worker-3 inst:worker-3/7-aa',
      lease_until: nowSec - 600,
    }),
  };
  const boards = makeBoard(tasks);
  const worker = makeWorker(boards, async () => doneOutcome());
  const res = await worker.recoverOrphans();
  assert.deepEqual(res.adopted, [], '没有 holder 的任务一律不接管（归属不能靠 note 自由文本）');
  assert.equal(tasks.forged.status, 'running');
  assert.equal(tasks.alsoForged.status, 'claimed');
});

test('进度上行前也要脱敏（同一条 job.progress 会被 beat 与 status 读出）', async () => {
  let seen = '';
  let home = '';
  const boards = makeBoard({ t1: task('t1') });
  const worker = makeWorker(
    boards,
    async (t, { onProgress }) => {
      home = os.homedir();
      onProgress(`进度 token Tok-abcdef123456 at ${home}\\out.txt`);
      seen = String(worker.status().jobs[0].progress || '');
      return doneOutcome();
    },
    { token: 'Tok-abcdef123456' },
  );
  await worker.tick();
  await worker.waitForIdle({ timeoutMs: 3000 });
  assert.ok(seen.includes('进度'), `进度原文应保留（只脱敏凭证）：${seen}`);
  assert.ok(!seen.includes('Tok-abcdef123456'), `进度泄漏 token：${seen}`);
  assert.ok(!seen.includes(home), `进度泄漏家目录：${seen}`);
});


test('终态 beat 409：停止心跳并 abort 本地执行，不累计失败', async () => {
  let aborted = false;
  const boards = makeBoard({ t1: task('t1') }, { beatTerminal409: true });
  const worker = makeWorker(
    boards,
    async (t, { signal }) => {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 500);
        signal.addEventListener('abort', () => {
          aborted = true;
          clearTimeout(timer);
          resolve();
        });
      });
      return doneOutcome();
    },
    { beatMs: 20, pollMs: 10 },
  );
  await worker.start();
  await new Promise((r) => setTimeout(r, 150));
  await worker.stop({ waitMs: 200 });
  assert.equal(aborted, true, '终态 409 应 abort 本地执行');
  const beats = boards.calls.filter((c) => c.kind === 'beat').length;
  assert.ok(beats <= 2, '终态后不应继续心跳 beats=' + beats);
});
// v2.6.28（安全审计 C-2）：claimOne 非 409/400/404 错误只断循环不 backoff——
// 看板持续 500 时 worker 以 2s interval 打 claim，不退避。
test('claim 非 409/400/404 错误 → tick 返回 backoffMs（与 snapshot 失败同路径）', async () => {
  const boards = makeBoard({ t1: task('t1') }, { claimError500: true });
  // 让 claim 返回 500
  boards.claim = async (body) => { boards.calls.push({ kind: 'claim', ...body }); return { ok: false, status: 500, error: 'server error', network: true }; };
  const worker = makeWorker(boards, async () => doneOutcome(), { backoffMs: 200, maxBackoffMs: 1000 });
  const res = await worker.tick();
  assert.equal(res.claimed.length, 0);
  assert.ok(res.backoffMs > 0, `claim 500 应返回 backoffMs，got ${res.backoffMs}`);
  await worker.stop({ waitMs: 100 });
});
// v2.6.28（S-17）：instanceId 随机后缀只有 16 bit（randomBytes(2)）——同机同秒启动的实例
// 有碰撞概率。改 randomBytes(4)（8 位 hex）。断言尾段长度 = 8 且两次生成不同。
test('instanceId 尾段长度 = 8（randomBytes(4)）且两次生成不同', () => {
  const boards = makeBoard({});
  const w1 = makeWorker(boards, async () => doneOutcome());
  const w2 = makeWorker(boards, async () => doneOutcome());
  const id1 = w1.instanceId;
  const id2 = w2.instanceId;
  // instanceId 形如 <workerId>/<pid>-<rand>，尾段 = 最后一个 '-' 之后的 hex
  const tail1 = id1.slice(id1.lastIndexOf('-') + 1);
  const tail2 = id2.slice(id2.lastIndexOf('-') + 1);
  assert.equal(tail1.length, 8, `尾段应 8 位 hex，实际 ${tail1}（id=${id1}）`);
  assert.equal(tail2.length, 8, `尾段应 8 位 hex，实际 ${tail2}（id=${id2}）`);
  assert.match(tail1, /^[0-9a-f]{8}$/, '尾段应是 8 位 hex');
  assert.match(tail2, /^[0-9a-f]{8}$/, '尾段应是 8 位 hex');
  assert.notEqual(tail1, tail2, '两次生成的随机尾段应不同');
});
// v2.6.28（安全审计 C-16）：markWithRetry 的退避 sleep 原为不可中断，stop() 时仍要等
// 完整退避（400ms 起步）。改为可中断（每 100ms 查 stopped）+ stop() flush 待回写后，
// stop 后 markWithRetry 在 <300ms 内返回。
test('stop 后 markWithRetry 在 <300ms 内返回（v2.6.28 C-16）', async () => {
  const boards = makeBoard({ t1: task('t1') });
  let markCalls = 0;
  // 前 2 次 mark 返回 503（retryable）：第 1 次是 markRunning（不重试，只记日志），
  // 第 2 次是 markWithRetry 首次（触发重试退避 sleep）。第 3 次成功。
  boards.mark = async (body) => {
    markCalls += 1;
    if (markCalls <= 2) return { ok: false, status: 503, error: 'busy', network: true };
    return { ok: true, status: 200, data: { ok: true } };
  };
  const worker = makeWorker(boards, async () => doneOutcome());
  await worker.tick(); // 认领 t1 → 启动 job → executeTask 返回 done → finishTask → markWithRetry
  // 等 markWithRetry 进入退避 sleep 阶段（首次 mark 503 后开始 sleep 400ms）
  await new Promise((r) => setTimeout(r, 50));
  const started = Date.now();
  await worker.stop({ waitMs: 1000 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 300, `stop 应在 <300ms 内返回（markWithRetry sleep 被中断），实际 ${elapsed}ms`);
});

test('v2.9.8-fix：claim 持续 5xx 时独立计数使指数退避真正递增（不被 snapshot 成功清零）', async () => {
  const boards = makeBoard({ t1: task('t1') });
  let failClaim = true;
  boards.claim = async (body) => {
    boards.calls.push({ kind: 'claim', ...body });
    if (failClaim) return { ok: false, status: 500, error: 'claim 500', network: true };
    return { ok: true, status: 200, data: { ok: true } };
  };
  const worker = makeWorker(boards, async () => doneOutcome(), { backoffMs: 200, maxBackoffMs: 1000 });
  const r1 = await worker.tick();
  const r2 = await worker.tick();
  const r3 = await worker.tick();
  const r4 = await worker.tick();
  assert.equal(r1.backoffMs, 200, '第 1 次 claim 500 退避 200ms');
  assert.equal(r2.backoffMs, 400, '第 2 次 claim 500 应递增至 400ms（不被 snapshot 成功清零）');
  assert.equal(r3.backoffMs, 800, '第 3 次 claim 500 应递增至 800ms');
  assert.equal(r4.backoffMs, 1000, '第 4 次 claim 500 应封顶 maxBackoffMs=1000ms');

  // 恢复成功后 claim 失败计数清零，后续再次 500 从 200ms 重新起步
  failClaim = false;
  const rOk = await worker.tick();
  assert.deepEqual(rOk.claimed, ['t1']);
  await worker.waitForIdle();
  boards.tasks.t2 = task('t2');
  failClaim = true;
  const rAgain = await worker.tick();
  assert.equal(rAgain.backoffMs, 200, 'claim 恢复成功后失败计数应重置为初始退避');
  await worker.stop({ waitMs: 100 });
});

test('v2.9.8-fix：finishTask 与 scheduleBeat 统一用结构化 status 判终态 409，不把 holder 冲突误判为终态', async () => {
  // 1) finishTask：英文/改版文案但带结构化 data.status=done → 判定终态，不计 tickErrors
  const b1 = makeBoard({ t1: task('t1') });
  b1.mark = async (body) => {
    b1.calls.push({ kind: 'mark', ...body });
    if (body.status === 'running') return { ok: true, status: 200, data: { ok: true } };
    return { ok: false, status: 409, error: 'already finished', data: { status: 'done' } };
  };
  const w1 = makeWorker(b1, async () => doneOutcome());
  await w1.tick();
  await w1.waitForIdle();
  assert.equal(w1.status().stats.tickErrors, 0, '结构化 status=done 应判为终态跳过，不计 tickErrors');
  await w1.stop({ waitMs: 100 });

  // 2) finishTask：board_server.py 真实 holder 冲突文案含「终态归档」，但无终态 status → 不得误判为终态，应计 tickErrors
  const b2 = makeBoard({ t2: task('t2') });
  b2.mark = async (body) => {
    b2.calls.push({ kind: 'mark', ...body });
    if (body.status === 'running') return { ok: true, status: 200, data: { ok: true } };
    return {
      ok: false,
      status: 409,
      error: 'mark 必须带同一 holder（回环/终态归档/租约过期回收除外）',
      data: { holder: 'other-inst' },
    };
  };
  const w2 = makeWorker(b2, async () => doneOutcome());
  await w2.tick();
  await w2.waitForIdle();
  assert.equal(w2.status().stats.tickErrors, 1, 'holder 冲突含「终态归档」字样不得误判为终态');
  await w2.stop({ waitMs: 100 });

  // 3) scheduleBeat：结构化 data.status=superseded（无中文文案）→ 立即 abort 且不计 beatErrors
  const b3 = makeBoard({ t3: task('t3') });
  b3.beat = async (body) => {
    b3.calls.push({ kind: 'beat', ...body });
    return { ok: false, status: 409, error: 'conflict', data: { status: 'superseded' } };
  };
  let aborted = false;
  const w3 = makeWorker(
    b3,
    async (_t, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        resolve({ status: 'failed', note: 'aborted' });
      }, { once: true });
    }),
    { beatMs: 20 },
  );
  // beatMs 最小 1000ms，改用 start+等待会慢；改为直接验证 1000ms 一次心跳足够快
  w3.start();
  await new Promise((r) => setTimeout(r, 1250));
  await w3.stop({ waitMs: 500 });
  assert.equal(aborted, true, 'scheduleBeat 收到结构化 status=superseded 409 应 abort 本地执行');
});

// v2.9.9（P2 stop/tick 竞态）：claim 是一次 await，stop 可能正好插在认领期间。
// 认领成功后必须再校验一次已停止——否则会 startJob 起一个「无心跳运行」的任务。
test('v2.9.9-fix：stop 期间在飞的 tick 认领成功后也不再启动任务（无心跳运行）', async () => {
  const boards = makeBoard({ t1: task('t1') });
  let releaseClaim = null;
  boards.claim = (body) => new Promise((resolve) => {
    boards.calls.push({ kind: 'claim', ...body });
    releaseClaim = () => resolve({ ok: true, status: 200, data: { ok: true } });
  });
  const executed = [];
  const worker = makeWorker(boards, async (t) => { executed.push(t.id); return doneOutcome(); });
  const ticking = worker.tick();               // 进入 claim await
  await new Promise((r) => setTimeout(r, 20)); // 确保 claim 已在飞
  assert.equal(typeof releaseClaim, 'function', 'claim 应已发起');
  await worker.stop({ waitMs: 200 });          // stop 在认领 await 期间发生
  releaseClaim();                              // 认领此时才成功返回
  await ticking;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(executed.length, 0, 'stop 后不得启动任务（否则是无心跳运行）');
  assert.equal(worker.status().jobs.length, 0, '不得残留运行中的 job');
});

// v2.9.9（P2 finishTask 票据前缀）：板子把 maintenance 截成 maintenanc，
// 必须用前缀判据 isMaintMode，不能拿字面量 'maint' 精确比较。
test('v2.9.9-fix：mode 被截断成 maintenanc 时 finishTask 仍回传 maintTicket', async () => {
  const ticket = 'T'.repeat(32);
  const boards = makeBoard({ m1: task('m1', { mode: 'maintenanc', maint_ticket: ticket }) });
  const worker = makeWorker(boards, async () => doneOutcome({ reason: 'ok' }));
  await worker.tick();
  await worker.waitForIdle({ timeoutMs: 2000 });
  const done = boards.calls.find((c) => c.kind === 'mark' && c.status === 'done');
  assert.ok(done, '必须回写 done');
  assert.equal(done.maintTicket, ticket, 'maintenanc 前缀应被识别为维护任务并回传票据');
});

// v2.9.9（P3 withinRoots）：`..foo` 是名字以两点开头的合法子目录，
// 不能被 `rel.startsWith('..')` 误判成越界的父目录 `../`。
test('v2.9.9-fix：withinRoots 允许名为 ..foo 的子目录（不误判为 ../ 越界）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-worker-shell-'));
  const dotDir = path.join(root, '..foo');
  const file = path.join(dotDir, 'data.txt');
  fs.mkdirSync(dotDir, { recursive: true });
  fs.writeFileSync(file, 'hello', 'utf8');
  try {
    const registered = [];
    const ctx = { tools: { register(def) { registered.push(def); } } };
    registerShellTools(ctx, { allowedRoots: [root], fsImpl: fs });
    const shRead = registered.find((r) => r.name === 'sh_read');
    const r = await shRead.execute({ path: file });
    assert.equal(r.ok, true, `..foo 子目录应可读，实际：${r.message || ''}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v2.9.9（P3 resume-after-stop）：stop 用了很小的 waitMs 就返回、旧主循环还在收尾（慢 tick 在飞）。
// resume 必须先等旧 loop 退出再起新 loop，否则旧 loop 会在下一轮看到 running 仍为真而续跑，
// 两个主循环并存（多一个空转轮询）。用 loopPeak 断言任何时刻都不超过一个主循环。
test('v2.9.9-fix：stop 时有慢 tick 在飞，resume 等旧 loop 退出后再起新循环，不并存两个主循环', async () => {
  const tasks = { t1: task('t1') };
  const boards = makeBoard(tasks);
  const realSnapshot = boards.snapshot;
  let releaseSnapshot = null;
  let snapCount = 0;
  // 第一次 snapshot 挂起，模拟「stop 时有一个慢 tick 在飞」；之后 snapshot 正常返回。
  boards.snapshot = async function () {
    snapCount += 1;
    if (snapCount === 1) {
      await new Promise((resolve) => { releaseSnapshot = resolve; });
    }
    return realSnapshot.call(boards);
  };

  let executed = 0;
  const worker = makeWorker(boards, async () => { executed += 1; return doneOutcome(); }, { pollMs: 20 });

  await worker.start();                         // 进入第一次 tick，snapshot 被挂起（慢 tick 在飞）
  await new Promise((r) => setTimeout(r, 30));  // 确保慢 tick 已在飞
  assert.equal(typeof releaseSnapshot, 'function', '第一次 snapshot 应已在飞');

  await worker.stop({ waitMs: 1 });             // 极小 waitMs：stop 会在旧 loop 退出前就返回
  worker.resume();                              // 立刻 resume：修复前会并存两个主循环

  releaseSnapshot();                            // 放行慢 tick，让旧 loop 有机会退出
  await new Promise((r) => setTimeout(r, 200)); // 等后台稳定（旧 loop 退出 + 新 loop 建立）

  const st = worker.status();
  assert.equal(st.loopPeak, 1, `任何时刻都不应有两个主循环并存（peak=${st.loopPeak}）`);
  assert.equal(st.running, true, 'resume 后主循环应已重新运行');
  assert.equal(executed, 1, 't1 只应被执行一次（单循环 + tickInFlight 串行化）');

  await worker.stop({ waitMs: 300 });
});
