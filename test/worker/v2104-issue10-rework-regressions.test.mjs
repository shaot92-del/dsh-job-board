// Issue #10 复审返工（2.10.4）行为级回归：
// - 双板取消回环身份豁免、活跃任务不得经 mark 直接 superseded（只能先 release）；
// - solo /api/create 与共享建单核心同规则（机器须已登记、goal 上限、maint 规则、票据仅随 maint 保存）；
// - 同 epoch 幂等重复终态不改写并回报 changed-payload 诊断；fenced beat 的 stale 诊断优先于 holder 分支；
// - 协议门配置非法值 fail-closed 并暴露 configWarnings；
// - outbox 失败分类：认证/限流/网关类 4xx 重试、仅协议级永久拒绝清理；终态 409 归档不计 tickErrors；
// - journal 原型键安全、条目上限、权限模型显式。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { startSoloBoard } from '../../lib/solo-board.mjs';
import { classifyOutboxFailure, createWorker, WORKER_PROTOCOL } from '../../lib/worker/worker.js';
import { createWorkerJournal } from '../../lib/worker/worker-journal.js';
import { createBoardClient } from '../../lib/worker/board-client.js';
import { freeSafePort } from './safe-port.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY_BOARD = path.join(REPO_ROOT, 'tools', 'board_server.py');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rid = (n = 4) => crypto.randomBytes(n).toString('hex');
const QUIET_LOG = { debug() {}, info() {}, warn() {}, error() {} };

function probePython(cmd, args = []) {
  try {
    const r = spawnSync(cmd, [...args, '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
    return r.status === 0 && String(r.stdout || '').trim() === '3';
  } catch { return false; }
}
function findPython() {
  const custom = String(process.env.DSH_PYTHON || '').trim();
  if (custom) return probePython(custom) ? { cmd: custom, args: [] } : null;
  const cands = process.platform === 'win32'
    ? [{ cmd: 'python', args: [] }, { cmd: 'python3', args: [] }, { cmd: 'py', args: ['-3'] }]
    : [{ cmd: 'python3', args: [] }, { cmd: 'python', args: [] }];
  return cands.find((c) => probePython(c.cmd, c.args)) || null;
}
const PY = findPython();

async function httpJson(baseUrl, token, method, apiPath, body) {
  const headers = { 'x-board-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(6000),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 120) }; }
  return { status: res.status, data };
}

/** 最小双板驱动（solo 进程内，python 独立子进程）。 */
function makeBoard(kind, stateDir, { envExtra = {}, soloOpts = {} } = {}) {
  const token = `ut-${rid(10)}`;
  let solo = null;
  let proc = null;
  let baseUrl = '';
  let errTail = '';
  async function up() {
    if (kind === 'solo') {
      solo = await startSoloBoard({ stateDir, host: '127.0.0.1', port: 0, token, ...soloOpts });
      baseUrl = solo.url;
      return;
    }
    fs.mkdirSync(stateDir, { recursive: true });
    const port = await freeSafePort();
    const env = { ...process.env, GP_BOARD_TOKENS: token, PYTHONIOENCODING: 'utf-8', GP_BOARD_ALLOW_LEGACY_WORKERS: '1', ...envExtra };
    if (!('GP_BOARD_MIN_WORKER_PROTOCOL' in envExtra)) delete env.GP_BOARD_MIN_WORKER_PROTOCOL;
    errTail = '';
    proc = spawn(PY.cmd, [...PY.args, PY_BOARD, '--bind', '127.0.0.1', '--port', String(port), '--state', path.join(stateDir, 'state.json')], {
      env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    proc.stderr.on('data', (c) => { errTail = (`${errTail}${c}`).slice(-800); });
    baseUrl = `http://127.0.0.1:${port}`;
    try {
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        if (proc.exitCode !== null) {
          throw new Error(`python board exited early code=${proc.exitCode}: ${errTail.split(token).join('<redacted>').slice(-400)}`);
        }
        try {
          const r = await fetch(`${baseUrl}/api/health`, { headers: { 'x-board-token': token }, signal: AbortSignal.timeout(1500) });
          if (r.status === 200) return;
        } catch { /* wait */ }
        await sleep(80);
      }
      throw new Error(`python board not healthy: ${errTail.split(token).join('<redacted>').slice(-400)}`);
    } catch (err) {
      await down();
      throw err;
    }
  }
  async function down() {
    if (solo) { const s = solo; solo = null; await s.close(); }
    if (proc) {
      const p = proc; proc = null;
      if (p.exitCode === null) {
        const exited = new Promise((r) => p.once('exit', r));
        try { p.kill(); } catch { /* ignore */ }
        await Promise.race([exited, sleep(3000)]);
        if (p.exitCode === null) { try { p.kill('SIGKILL'); } catch { /* ignore */ } await Promise.race([exited, sleep(1500)]); }
      }
    }
  }
  const call = (method, apiPath, body) => httpJson(baseUrl, token, method, apiPath, body);
  const post = async (action, body) => {
    if (kind === 'solo' && action === 'create' && body && body.machine) {
      await call('POST', '/api/seen', { machine: body.machine });
    }
    return call('POST', `/api/${action}`, body || {});
  };
  async function task(id) {
    const s = await call('GET', '/api/board');
    const tasks = s.data && s.data.tasks;
    if (Array.isArray(tasks)) return tasks.find((t) => t && (t.id === id || t.task_id === id)) || null;
    return (tasks && tasks[id]) || Object.values(tasks || {}).find((t) => t && (t.id === id || t.task_id === id)) || null;
  }
  return { up, down, call, post, task, token, get baseUrl() { return baseUrl; } };
}

function errCode(r) { return String((r.data && (r.data.code || r.data.error)) || ''); }
function createBody(id, machine, extra = {}) {
  return { task_id: id, title: `ut ${id}`, goal: 'echo neutral', machine, mode: 'exec', dispatch: 'auto', ...extra };
}
const KINDS = ['solo', 'python'];

async function run01(kind) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `i10r-01-${kind}-`));
    const b = makeBoard(kind, dir);
    try {
      await b.up();
      const id = `r1-${rid()}`;
      assert.equal((await b.post('create', createBody(id, 'worker-r'))).status, 200);
      // 回环 + 仅 token、无 machine/holder：mark 与 release 均 identity-required，状态不变。
      const noId = await b.post('mark', { task_id: id, status: 'failed', note: 'loopback-no-identity' });
      assert.equal(noId.status, 400, JSON.stringify(noId.data));
      assert.equal(errCode(noId), 'identity-required');
      const noRel = await b.post('release', { task_id: id, status: 'superseded', note: 'loopback-archive' });
      assert.equal(noRel.status, 400, JSON.stringify(noRel.data));
      assert.equal(errCode(noRel), 'identity-required');
      let t = await b.task(id);
      assert.equal(t.status, 'queued');
      assert.ok(!String(t.note || '').includes('loopback-no-identity'));

      // 合法身份可归档 queued 活跃任务（非租约持有者路径保留）。
      const arch = await b.post('mark', { task_id: id, machine: 'worker-r', status: 'superseded', note: 'operator-archive' });
      assert.equal(arch.status, 200, JSON.stringify(arch.data));
      assert.equal((await b.task(id)).status, 'superseded');

      // fenced claimed/running 任务：即使携带当前 epoch + holder 也不能通过 mark 直接 superseded。
      const id2 = `r2-${rid()}`;
      assert.equal((await b.post('create', createBody(id2, 'worker-r'))).status, 200);
      const c = await b.post('claim', { task_id: id2, machine: 'worker-r', holder: 'inst-r1', minutes: 10, protocol: WORKER_PROTOCOL });
      assert.equal(c.status, 200, JSON.stringify(c.data));
      const e1 = c.data.lease_epoch;
      const active = await b.post('mark', { task_id: id2, machine: 'worker-r', holder: 'inst-r1', status: 'superseded', note: 'operator-archive', lease_epoch: e1, protocol: WORKER_PROTOCOL });
      assert.equal(active.status, 409, JSON.stringify(active.data));
      assert.equal(errCode(active), 'task-active');
      assert.equal(active.data.code, 'task-active', 'SEC-R2-03：409 body 必须含 code:task-active');
      t = await b.task(id2);
      assert.ok(['claimed', 'running'].includes(t.status), `status=${t.status}`);
      assert.ok(!t.note || !String(t.note).includes('operator-archive'));
      // 持有者正常 release 仍可结束（不被 task-active 守卫误伤）。
      const done = await b.post('mark', { task_id: id2, machine: 'worker-r', holder: 'inst-r1', status: 'done', note: 'normal-done', lease_epoch: e1, protocol: WORKER_PROTOCOL });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal((await b.task(id2)).status, 'done');
    } finally {
      await b.down();
      fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('I10R-01[solo]：取消回环身份豁免；活跃任务不能经 mark 直接 superseded（只能 release）', () => run01('solo'));
test('I10R-01[python]：取消回环身份豁免；活跃任务不能经 mark 直接 superseded（只能 release）', { skip: !PY ? 'python 不可用' : false }, () => run01('python'));

test('I10R-02 solo /api/create：复用共享建单校验（机器已登记、goal 上限、maint 规则、票据仅随 maint、非对象体）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i10r-02-solo-'));
  const b = makeBoard('solo', dir);
  try {
    await b.up();
    assert.equal((await b.post('seen', { machine: 'worker-s' })).status, 200);
    const nonObj = await b.call('POST', '/api/create', ['not', 'an', 'object']);
    assert.equal(nonObj.status, 400, JSON.stringify(nonObj.data));
    assert.match(String(nonObj.data.error || ''), /invalid-json-body|task_id/);
    const noGoal = await b.call('POST', '/api/create', { task_id: 'z1', machine: 'host' });
    assert.equal(noGoal.status, 400, JSON.stringify(noGoal.data));
    assert.match(String(noGoal.data.error || ''), /goal/);
    const ghost = await b.call('POST', '/api/create', { task_id: 'z2', machine: 'ghost-machine', goal: 'echo ghost' });
    assert.equal(ghost.status, 400, JSON.stringify(ghost.data));
    assert.match(String(ghost.data.error || ''), /板子上没有这台机器/);
    const tooLong = await b.call('POST', '/api/create', { task_id: 'z3', machine: 'worker-s', goal: 'x'.repeat(401) });
    assert.equal(tooLong.status, 400, JSON.stringify(tooLong.data));
    assert.match(String(tooLong.data.error || ''), /goal/i);

    const ticket = 'VElDS0VULVdSSVRFLTAxMjM0NTY3OA';
    // 非 maint 任务（缺省 agent）：票据被共享组装器丢弃，不落库。
    const agent = await b.call('POST', '/api/create', { task_id: 'z4', machine: 'worker-s', goal: 'echo agent', mode: 'agent', maint_ticket: ticket });
    assert.equal(agent.status, 200, JSON.stringify(agent.data));
    assert.ok(!(await b.task('z4')).maint_ticket, '非 maint 任务不得保存 bearer 票据');
    // maint 写动词缺票据 → 400；带合法票据但 goal 不是合法维护指令 → 400。
    const writeNoTicket = await b.call('POST', '/api/create', { task_id: 'z5', machine: 'worker-s', mode: 'maint', goal: '{"verb":"restart"}' });
    assert.equal(writeNoTicket.status, 400, JSON.stringify(writeNoTicket.data));
    const badGoal = await b.call('POST', '/api/create', { task_id: 'z6', machine: 'worker-s', mode: 'maint', goal: 'not-json', maint_ticket: ticket });
    assert.equal(badGoal.status, 400, JSON.stringify(badGoal.data));
    const shortTicket = await b.call('POST', '/api/create', { task_id: 'z7', machine: 'worker-s', mode: 'maint', goal: '{"verb":"status"}', maint_ticket: 'TICKET-A' });
    assert.equal(shortTicket.status, 400, JSON.stringify(shortTicket.data));
    // 合法 maint 建单：票据原样保存，任务可被列出自机视图。
    const maint = await b.call('POST', '/api/create', { task_id: 'z8', machine: 'worker-s', mode: 'maint', goal: '{"verb":"status"}', maint_ticket: ticket });
    assert.equal(maint.status, 200, JSON.stringify(maint.data));
    const own = await b.call('GET', '/api/board?machine=worker-s');
    assert.equal(own.data.tasks.z8.maint_ticket, ticket);
    assert.equal(own.data.tasks.z8.status, 'queued');
  } finally {
    await b.down();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function run03(kind) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `i10r-03-${kind}-`));
    const b = makeBoard(kind, dir);
    try {
      await b.up();
      const id = `r3-${rid()}`;
      assert.equal((await b.post('create', createBody(id, 'worker-e'))).status, 200);
      const c = await b.post('claim', { task_id: id, machine: 'worker-e', holder: 'inst-e1', minutes: 10, protocol: WORKER_PROTOCOL });
      assert.equal(c.status, 200, JSON.stringify(c.data));
      const e1 = c.data.lease_epoch;
      // stale epoch 的 beat：即便 holder 不匹配（旧实例），也必须返回 lease-epoch-stale 而不是 holder 错误。
      const staleBeat = await b.post('beat', { task_id: id, machine: 'worker-e', holder: 'inst-other', minutes: 10, progress: 'stale-progress', lease_epoch: e1 - 1, protocol: WORKER_PROTOCOL });
      assert.equal(staleBeat.status, 409, JSON.stringify(staleBeat.data));
      assert.equal(errCode(staleBeat), 'lease-epoch-stale');
      const okBeat = await b.post('beat', { task_id: id, machine: 'worker-e', holder: 'inst-e1', minutes: 10, progress: 'good-progress', lease_epoch: e1, protocol: WORKER_PROTOCOL });
      assert.equal(okBeat.status, 200, JSON.stringify(okBeat.data));

      const doneBody = { task_id: id, machine: 'worker-e', holder: 'inst-e1', status: 'done', note: 'first-result', result: { ok: true, reasons: ['first'] }, lease_epoch: e1, protocol: WORKER_PROTOCOL };
      const done = await b.post('mark', doneBody);
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.notEqual(done.data.idempotent, true);
      // 完全相同载荷重放：幂等成功且不报告 changed payload。
      const same = await b.post('mark', doneBody);
      assert.equal(same.status, 200, JSON.stringify(same.data));
      assert.equal(same.data.idempotent, true);
      assert.equal(Number(same.data.lease_protocol), WORKER_PROTOCOL, 'SEC-R2-02：双板幂等响应须带 lease_protocol');
      assert.equal(same.data.fenced, true, 'SEC-R2-02：双板幂等响应须带 fenced');
      assert.equal(typeof same.data.holder, 'string', 'SEC-R2-02：双板幂等响应须带 holder');
      assert.notEqual(same.data.ignoredChangedPayload, true);
      // 同 epoch 不同载荷：仍 200 幂等（首次终态为准），但明确诊断内容未生效。
      const changed = await b.post('mark', { ...doneBody, note: 'second-different-note', result: { ok: false, reasons: ['changed'] } });
      assert.equal(changed.status, 200, JSON.stringify(changed.data));
      assert.equal(changed.data.idempotent, true);
      assert.equal(changed.data.ignoredChangedPayload, true, JSON.stringify(changed.data));
      let t = await b.task(id);
      assert.equal(t.status, 'done');
      assert.equal(t.note, 'first-result');
      assert.deepEqual(t.result, { ok: true, reasons: ['first'] });
      // 旧 epoch 的迟到写仍必须是可诊断 409 且不改状态。
      const late = await b.post('mark', { ...doneBody, status: 'failed', note: 'late-write', lease_epoch: e1 - 1 });
      assert.equal(late.status, 409);
      assert.equal(errCode(late), 'lease-epoch-stale');
      t = await b.task(id);
      assert.equal(t.status, 'done');
      assert.equal(t.note, 'first-result');
    } finally {
      await b.down();
      fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('I10R-03[solo]：同 epoch 幂等重复终态不回写内容并诊断 changed-payload；stale beat 诊断优先于 holder 分支', () => run03('solo'));
test('I10R-03[python]：同 epoch 幂等重复终态不回写内容并诊断 changed-payload；stale beat 诊断优先于 holder 分支', { skip: !PY ? 'python 不可用' : false }, () => run03('python'));

async function run04(kind) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `i10r-04-${kind}-`));
    const b = makeBoard(kind, dir, {
      envExtra: { GP_BOARD_ALLOW_LEGACY_WORKERS: 'maybe', GP_BOARD_MIN_WORKER_PROTOCOL: 'not-a-number' },
      soloOpts: { allowLegacyWorkers: 'maybe', minWorkerProtocol: 'not-a-number' },
    });
    try {
      await b.up();
      const h = await b.call('GET', '/api/health');
      assert.equal(h.status, 200, JSON.stringify(h.data));
      assert.equal(h.data.allowLegacyWorkers, false, '非法 allowLegacyWorkers 必须 fail-closed 为严格模式');
      assert.equal(Number(h.data.minWorkerProtocol), WORKER_PROTOCOL, '非法 minWorkerProtocol 必须 fail-closed 到当前 fenced 协议');
      assert.ok(Array.isArray(h.data.configWarnings) && h.data.configWarnings.length >= 2, `configWarnings=${JSON.stringify(h.data.configWarnings)}`);
      const id = `r4-${rid()}`;
      assert.equal((await b.post('create', createBody(id, 'worker-old'))).status, 200);
      const legacyClaim = await b.post('claim', { task_id: id, machine: 'worker-old', holder: 'old/1', minutes: 10 });
      assert.equal(legacyClaim.status, 409, JSON.stringify(legacyClaim.data));
      assert.equal(errCode(legacyClaim), 'legacy-worker-disabled');
      assert.equal((await b.task(id)).status, 'queued');
    } finally {
      await b.down();
      fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('I10R-04[solo]：协议门配置非法值 fail-closed（严格模式）、health/configWarnings 显式告警且旧 Worker claim 被拒', () => run04('solo'));
test('I10R-04[python]：协议门配置非法值 fail-closed（严格模式）、health/configWarnings 显式告警且旧 Worker claim 被拒', { skip: !PY ? 'python 不可用' : false }, () => run04('python'));

test('I10R-05 outbox 失败分类：认证/权限/网关类 4xx 重试，仅协议级永久拒绝清理；终态 409 归档', () => {
  for (const status of [401, 403, 407, 408, 413, 429, 500, 502, 503]) {
    const c = classifyOutboxFailure({ ok: false, status, error: `http-${status}`, data: { error: 'gateway-or-auth' } });
    assert.equal(c.retryable, true, `status=${status}`);
  }
  // Tester P3-1：网关 401 invalid-api-key / 403 invalid-token 必须可重试，不能被宽泛正则误杀。
  assert.equal(classifyOutboxFailure({ ok: false, status: 401, error: 'invalid-api-key', data: { error: 'invalid-api-key', code: 'invalid-api-key' } }).retryable, true);
  assert.equal(classifyOutboxFailure({ ok: false, status: 403, error: 'invalid-token', data: { error: 'invalid-token', code: 'invalid-token' } }).retryable, true);
  assert.equal(classifyOutboxFailure({ ok: false, network: true, error: 'ECONNRESET' }).retryable, true);
  // 未识别的 4xx 也不清理（宁可退避重试到 TTL，并告警）。
  assert.equal(classifyOutboxFailure({ ok: false, status: 400, error: 'weird', data: { error: 'weird' } }).retryable, true);
  assert.equal(classifyOutboxFailure({ ok: false, status: 409, error: 'conflict', data: { error: 'holder-mismatch' } }).retryable, false);
  for (const code of ['lease-epoch-stale', 'lease-epoch-required', 'invalid-lease-epoch', 'maint-ticket-required', 'maint-ticket-expired']) {
    const c = classifyOutboxFailure({ ok: false, status: 409, data: { code, error: code } });
    assert.equal(c.retryable, false, code);
  }
  const notFound = classifyOutboxFailure({ ok: false, status: 404, error: 'gone' });
  assert.equal(notFound.retryable, false);
  assert.equal(notFound.code, 'task-not-found');
  const terminal = classifyOutboxFailure({ ok: false, status: 409, error: 'already finished', data: { status: 'done' } });
  assert.equal(terminal.retryable, false);
  assert.equal(terminal.code, 'task-terminal');
});

test('I10R-06 Worker：回写遇到 401 时结果先持久留在 outbox、退避后补写成功并清空（不因认证窗口丢结果）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i10r-06-worker-'));
  const stateDir = path.join(dir, 'worker-state');
  const b = makeBoard('solo', dir);
  let worker = null;
  try {
    await b.up();
    const id = `r5-${rid()}`;
    assert.equal((await b.post('create', createBody(id, 'worker-w'))).status, 200);
    const base = createBoardClient({ baseUrl: b.baseUrl, token: b.token, timeoutMs: 5000 });
    let first = true;
    let allow = false;
    let authRejects = 0;
    const proxy = Object.assign(Object.create(base), {
      async mark(p) {
        if (p.status === 'done' && !allow) {
          if (first) { first = false; authRejects += 1; }
          return { ok: false, status: 401, error: 'unauthorized', data: { error: 'unauthorized' } };
        }
        return base.mark(p);
      },
    });
    worker = createWorker({
      config: {
        machine: 'worker-w', workerId: 'w1', workerMode: 'on', stateDir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 1, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: 'neutral-smoke-token',
      },
      board: proxy,
      executeTask: async () => ({ status: 'done', note: 'done-after-auth-window' }),
      recoverOnStart: false, log: QUIET_LOG,
    });
    await worker.tick();
    await worker.waitForIdle({ timeoutMs: 6000 });
    assert.equal(authRejects, 1);
    let st = worker.status();
    assert.equal(st.outboxPending, 1, '401 后结果必须仍在持久 outbox 中等待补写');
    assert.ok(st.journal.degraded !== true, '正常磁盘不应降级');
    allow = true;
    // 退避到期后重新扫描 outbox 补写；重复调用直到清空（有上限避免挂死）。
    let delivered = false;
    for (let i = 0; i < 25; i += 1) {
      await sleep(120);
      await worker.tick();
      await worker.waitForIdle({ timeoutMs: 3000 });
      st = worker.status();
      if (st.outboxPending === 0 && (await b.task(id)).status === 'done') { delivered = true; break; }
    }
    assert.equal(delivered, true, JSON.stringify({ pending: st.outboxPending, task: (await b.task(id))?.status }));
    const t = await b.task(id);
    assert.match(String(t.note || ''), /done-after-auth-window$/);
    assert.equal(worker.status().journal.pending, 0);
  } finally {
    if (worker) await worker.stop({ waitMs: 300 }).catch(() => {});
    await b.down();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('I10R-07 journal：原型保留键 taskId 不污染原型、条目上限显式拒绝、权限模型显式可见', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i10r-07-journal-'));
  try {
    const j = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w1' });
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const att = 'att-' + key;
      const rc = j.recordClaim({ taskId: key, attemptId: att, holder: 'h', leaseEpoch: 1, protocol: 2 });
      assert.equal(rc.ok, true, key + ': ' + JSON.stringify(rc));
      assert.equal(j.getClaim(key)?.attemptId, att, 'claim 应可按自有键读回: ' + key);
      const enq = j.enqueueOutcome({ taskId: key, attemptId: att, holder: 'h', leaseEpoch: 1, protocol: 2, body: { status: 'done', note: 'ok-' + key } });
      assert.equal(enq.ok, true, key + ': ' + JSON.stringify(enq));
      const entry = j.listOutbox().find((e) => e.taskId === key);
      assert.ok(entry, 'outbox 应枚举保留键: ' + key);
      const pl = j.readOutboxPayload(entry);
      assert.equal(pl.ok, true);
      assert.equal(pl.payload?.body?.note, 'ok-' + key);
    }
    assert.equal(({}).attemptId, undefined, 'Object.prototype 不得被污染');
    assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'attemptId'), false);
    const prot = Object.getOwnPropertyDescriptor(Object.prototype, '__proto__');
    assert.equal(prot && typeof prot.get, 'function', 'Object.prototype.__proto__ 访问器不应被删除或替换');
    // 模拟重启：新实例从磁盘重载仍能枚举全部 3 个保留键。
    const jReload = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w1' });
    const reloadedKeys = jReload.listOutbox().map((e) => e.taskId).sort();
    assert.deepEqual(reloadedKeys, ['__proto__', 'constructor', 'prototype']);
    assert.equal(jReload.listClaims().length, 3);

    const j2 = createWorkerJournal({ stateDir: path.join(dir, 'cap'), machine: 'm1', workerId: 'w2', maxEntries: 2 });
    assert.equal(j2.enqueueOutcome({ taskId: 't-a', attemptId: 'a1', holder: 'h', leaseEpoch: 1, body: { status: 'done', note: 'a' } }).ok, true);
    assert.equal(j2.enqueueOutcome({ taskId: 't-b', attemptId: 'a2', holder: 'h', leaseEpoch: 1, body: { status: 'done', note: 'b' } }).ok, true);
    const full = j2.enqueueOutcome({ taskId: 't-c', attemptId: 'a3', holder: 'h', leaseEpoch: 1, body: { status: 'done', note: 'c' } });
    assert.equal(full.ok, false);
    assert.equal(full.error, 'outbox-full');
    assert.equal(j2.listOutbox().length, 2);
    // 已有 task 的更新仍可入队（上限只拦新增键）。
    assert.equal(j2.enqueueOutcome({ taskId: 't-a', attemptId: 'a1', holder: 'h', leaseEpoch: 1, body: { status: 'done', note: 'a2' } }).ok, true);
    assert.equal(j2.listOutbox().length, 2);

    const st = j.status();
    if (process.platform === 'win32') {
      assert.equal(st.permissionModel, 'windows-acl-inheritance');
      assert.match(String(st.permissionNotice || ''), /ACL|stateDir/);
    } else {
      assert.equal(st.permissionModel, 'posix-0700-0600');
      assert.equal(st.permissionNotice, '');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('I10R-08 solo /api/create：非 maint goal 首次落盘即脱敏（盘面/事件不含明文）且重启后仍脱敏', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i10r-08-redact-'));
  const secretToken = ['sk', 'proj', 'TestSecretValue99887766554433221100'].join('-');
  const bearerVal = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'payloadtoken1234567890', 'sigabcdef123456'].join('.');
  const b1 = makeBoard('solo', dir);
  try {
    await b1.up();
    assert.equal((await b1.post('seen', { machine: 'worker-sec' })).status, 200);
    const created = await b1.call('POST', '/api/create', {
      task_id: 'sec-goal-1',
      machine: 'worker-sec',
      mode: 'exec',
      goal: `run --key ${secretToken} Authorization: Bearer ${bearerVal}`,
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    // 立即检查磁盘文件（首次落盘即必须已脱敏，不能只靠读路径脱敏）。
    const disk1 = fs.readFileSync(path.join(dir, 'solo-board.json'), 'utf8');
    assert.ok(!disk1.includes(secretToken), '首次落盘 solo-board.json 不得含明文 sk- 密钥');
    assert.ok(!disk1.includes(bearerVal), '首次落盘 solo-board.json 不得含明文 Bearer 凭据');
    await b1.down();

    // 重启后重新加载，快照与盘面依然无明文。
    const b2 = makeBoard('solo', dir);
    try {
      await b2.up();
      const t = await b2.task('sec-goal-1');
      assert.ok(t, '重启后任务仍在');
      assert.ok(!String(t.goal || '').includes(secretToken));
      assert.ok(!String(t.goal || '').includes(bearerVal));
      assert.ok(!String(t.title || '').includes(secretToken));
    } finally {
      await b2.down();
    }
  } finally {
    await b1.down().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('I10R-09[python]：GP_BOARD_MIN_WORKER_PROTOCOL 超长纯数字（4301 位）不崩溃，fail-closed 到 2 并告警', { skip: !PY ? 'python 不可用' : false }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i10r-09-py-'));
  const huge = '9'.repeat(4301);
  const b = makeBoard('python', dir, { envExtra: { GP_BOARD_MIN_WORKER_PROTOCOL: huge } });
  try {
    await b.up();
    // 免鉴权 /api/health 保持最小 {ok:true}，不泄露 configWarnings。
    const unauth = await fetch(`${b.baseUrl}/api/health`, { signal: AbortSignal.timeout(4000) });
    const unauthData = await unauth.json();
    assert.equal(unauth.status, 200);
    assert.deepEqual(unauthData, { ok: true });
    // 带令牌 /api/health 返回 fail-closed 状态与 configWarnings。
    const h = await b.call('GET', '/api/health');
    assert.equal(h.status, 200, JSON.stringify(h.data));
    assert.equal(Number(h.data.minWorkerProtocol), WORKER_PROTOCOL);
    assert.ok(Array.isArray(h.data.configWarnings) && h.data.configWarnings.length >= 1, JSON.stringify(h.data.configWarnings));
    const id = `r9-${rid()}`;
    assert.equal((await b.post('create', createBody(id, 'worker-old'))).status, 200);
    const legacyClaim = await b.post('claim', { task_id: id, machine: 'worker-old', holder: 'old/1', minutes: 10 });
    assert.equal(legacyClaim.status, 409, JSON.stringify(legacyClaim.data));
    assert.equal(errCode(legacyClaim), 'legacy-worker-disabled');
  } finally {
    await b.down();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('I10R-10 Worker：网关返回 401 invalid-api-key / 403 invalid-token 时不丢 outbox，恢复后补写成功', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i10r-10-auth-'));
  const b = makeBoard('solo', dir);
  let worker;
  try {
    await b.up();
    const id = `r10-${rid()}`;
    assert.equal((await b.post('seen', { machine: 'worker-gw' })).status, 200);
    assert.equal((await b.post('create', createBody(id, 'worker-gw'))).status, 200);
    const base = createBoardClient({ baseUrl: b.baseUrl, token: b.token, timeoutMs: 5000 });
    let allow = false;
    let saw401 = 0;
    let saw403 = 0;
    const proxy = Object.assign(Object.create(base), {
      async mark(p) {
        if (p.status === 'done' && !allow) {
          if (saw401 === 0) {
            saw401 += 1;
            return { ok: false, status: 401, error: 'invalid-api-key', data: { error: 'invalid-api-key', code: 'invalid-api-key' } };
          }
          saw403 += 1;
          return { ok: false, status: 403, error: 'invalid-token', data: { error: 'invalid-token', code: 'invalid-token' } };
        }
        return base.mark(p);
      },
    });
    worker = createWorker({
      config: {
        machine: 'worker-gw', workerId: 'wgw', workerMode: 'on', stateDir: dir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 1, outboxBackoffMs: 120, outboxMaxBackoffMs: 250, journalCleanupMs: 60000, token: 'neutral-smoke-token',
      },
      board: proxy,
      executeTask: async () => ({ status: 'done', note: 'done-after-gateway-invalid-auth' }),
      recoverOnStart: false, log: QUIET_LOG,
    });
    await worker.tick();
    await worker.waitForIdle({ timeoutMs: 6000 });
    assert.ok(saw401 >= 1 && saw403 >= 1, `saw401=${saw401} saw403=${saw403}`);
    assert.equal(worker.status().outboxPending, 1, '401 invalid-api-key / 403 invalid-token 后结果必须留在 outbox');
    allow = true;
    let delivered = false;
    for (let i = 0; i < 25; i += 1) {
      await sleep(120);
      await worker.tick();
      await worker.waitForIdle({ timeoutMs: 3000 });
      if (worker.status().outboxPending === 0 && (await b.task(id)).status === 'done') { delivered = true; break; }
    }
    assert.equal(delivered, true, JSON.stringify({ saw401, saw403, pending: worker.status().outboxPending }));
    assert.equal(worker.status().stats.outboxRejected, 0, '不得把网关 401/403 计为永久拒绝');
    assert.match(String((await b.task(id)).note || ''), /done-after-gateway-invalid-auth$/);
  } finally {
    if (worker) await worker.stop({ waitMs: 300 }).catch(() => {});
    await b.down();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function runMinProtoUpperBoundCase(kind) {
  const dirOk = fs.mkdtempSync(path.join(os.tmpdir(), `i10r-11-ok-${kind}-`));
  const dirOver = fs.mkdtempSync(path.join(os.tmpdir(), `i10r-11-over-${kind}-`));
  const bOk = kind === "solo"
    ? makeBoard("solo", dirOk, { soloOpts: { minWorkerProtocol: 999999999 } })
    : makeBoard("python", dirOk, { envExtra: { GP_BOARD_MIN_WORKER_PROTOCOL: "999999999" } });
  const bOver = kind === "solo"
    ? makeBoard("solo", dirOver, { soloOpts: { minWorkerProtocol: 1000000000 } })
    : makeBoard("python", dirOver, { envExtra: { GP_BOARD_MIN_WORKER_PROTOCOL: "1000000000" } });
  try {
    await bOk.up();
    const hOk = await bOk.call("GET", "/api/health");
    assert.equal(hOk.status, 200, JSON.stringify(hOk.data));
    assert.equal(Number(hOk.data.minWorkerProtocol), 999999999);
    assert.deepEqual(hOk.data.configWarnings, []);

    await bOver.up();
    const hOver = await bOver.call("GET", "/api/health");
    assert.equal(hOver.status, 200, JSON.stringify(hOver.data));
    assert.equal(Number(hOver.data.minWorkerProtocol), WORKER_PROTOCOL);
    assert.ok(Array.isArray(hOver.data.configWarnings) && hOver.data.configWarnings.length >= 1, JSON.stringify(hOver.data.configWarnings));
    const id = `r11-${rid()}`;
    if (kind === "solo") assert.equal((await bOver.post("seen", { machine: "worker-old" })).status, 200);
    assert.equal((await bOver.post("create", createBody(id, "worker-old"))).status, 200);
    const legacyClaim = await bOver.post("claim", { task_id: id, machine: "worker-old", holder: "old/1", minutes: 10 });
    assert.equal(legacyClaim.status, 409, JSON.stringify(legacyClaim.data));
    assert.equal(errCode(legacyClaim), "legacy-worker-disabled");

    if (kind === "solo") {
      // 同步验证 solo 读环境变量 GP_BOARD_MIN_WORKER_PROTOCOL 的 999999999 / 1000000000 边界。
      const prev = process.env.GP_BOARD_MIN_WORKER_PROTOCOL;
      const dirEnvOk = fs.mkdtempSync(path.join(os.tmpdir(), "i10r-11-env-ok-"));
      const dirEnvOver = fs.mkdtempSync(path.join(os.tmpdir(), "i10r-11-env-over-"));
      let bEnvOk = null;
      let bEnvOver = null;
      try {
        process.env.GP_BOARD_MIN_WORKER_PROTOCOL = "999999999";
        bEnvOk = makeBoard("solo", dirEnvOk);
        await bEnvOk.up();
        const heOk = await bEnvOk.call("GET", "/api/health");
        assert.equal(Number(heOk.data.minWorkerProtocol), 999999999);
        assert.deepEqual(heOk.data.configWarnings, []);

        process.env.GP_BOARD_MIN_WORKER_PROTOCOL = "1000000000";
        bEnvOver = makeBoard("solo", dirEnvOver);
        await bEnvOver.up();
        const heOver = await bEnvOver.call("GET", "/api/health");
        assert.equal(Number(heOver.data.minWorkerProtocol), WORKER_PROTOCOL);
        assert.ok(Array.isArray(heOver.data.configWarnings) && heOver.data.configWarnings.length >= 1);
      } finally {
        if (prev === undefined) delete process.env.GP_BOARD_MIN_WORKER_PROTOCOL;
        else process.env.GP_BOARD_MIN_WORKER_PROTOCOL = prev;
        if (bEnvOk) await bEnvOk.down().catch(() => {});
        if (bEnvOver) await bEnvOver.down().catch(() => {});
        fs.rmSync(dirEnvOk, { recursive: true, force: true });
        fs.rmSync(dirEnvOver, { recursive: true, force: true });
      }
    }
  } finally {
    await bOk.down().catch(() => {});
    await bOver.down().catch(() => {});
    fs.rmSync(dirOk, { recursive: true, force: true });
    fs.rmSync(dirOver, { recursive: true, force: true });
  }
}

test('I10R-11[solo]：minWorkerProtocol 统一上界 999999999 接受、1000000000 fail-closed 到 2 并告警', () => runMinProtoUpperBoundCase("solo"));
test('I10R-11[python]：minWorkerProtocol 统一上界 999999999 接受、1000000000 fail-closed 到 2 并告警', { skip: !PY ? "python 不可用" : false }, () => runMinProtoUpperBoundCase("python"));
