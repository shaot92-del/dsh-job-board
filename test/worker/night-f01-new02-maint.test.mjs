// 夜间任务 4（F-01 + NEW-02 短期修复）行为级回归测试。
// 覆盖：
//   · NEW-02：solo-board.mjs 的 mark/release 对带票据 mode=maint 任务做 maint_ticket 常量时间校验与
//     maint_receipt_verified=true 写入，缺票/空票/错票 403 fail-closed，非字符串 400，
//     非 maint 与无票只读 maint 兼容，以及 GP_BOARD_LEGACY_GRACE=1 等价行为。
//   · F-01：maint done 在持久 outbox 已写、worker 重启丢内存票据后收到 403 maint-ticket-* 时，
//     转入持久隔离区保留完整 payload 与最小元数据并显式告警（不静默丢弃），
//     二次隔离/重启幂等，隔离区有界 FIFO 淘汰与 TTL 清理，错误回显脱敏零泄漏。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { startSoloBoard } from '../../lib/solo-board.mjs';
import { createBoardClient } from '../../lib/worker/board-client.js';
import { createWorkerJournal } from '../../lib/worker/worker-journal.js';
import { classifyOutboxFailure, createWorker } from '../../lib/worker/worker.js';
import { PYTHON_EXE } from '../helper/python.mjs';
import { freeSafePort } from './safe-port.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY_BOARD = path.join(REPO_ROOT, 'tools', 'board_server.py');
const QUIET = Object.freeze({ debug() {}, info() {}, warn() {}, error() {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `night4-${prefix}-`));
}

function makeLogCollector() {
  const entries = [];
  const push = (level, msg) => entries.push({ level, msg: String(msg) });
  return {
    entries,
    warns: () => entries.filter((e) => e.level === 'warn' || e.level === 'error').map((e) => e.msg),
    log: {
      debug(m) { push('debug', m); },
      info(m) { push('info', m); },
      warn(m) { push('warn', m); },
      error(m) { push('error', m); },
    },
  };
}

function readAllFilesText(dir) {
  const chunks = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        try { chunks.push(fs.readFileSync(full, 'utf8')); } catch { /* ignore */ }
      }
    }
  };
  walk(dir);
  return chunks.join('\n');
}

async function httpJson(baseUrl, token, method, apiPath, body) {
  const headers = { 'x-board-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 120) }; }
  return { status: res.status, data };
}

function isPythonReady() {
  try {
    const r = spawnSync(PYTHON_EXE, ['-c', 'import sys; print(sys.version_info[0])'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000,
    });
    return r.status === 0 && String(r.stdout || '').trim() === '3';
  } catch {
    return false;
  }
}

const PY_READY = isPythonReady();

async function startPythonBoard(stateDir, token) {
  fs.mkdirSync(stateDir, { recursive: true });
  const port = await freeSafePort();
  const stateFile = path.join(stateDir, 'state.json');
  const env = {
    ...process.env,
    GP_BOARD_TOKENS: token,
    PYTHONIOENCODING: 'utf-8',
    GP_BOARD_ALLOW_LEGACY_WORKERS: '1',
  };
  delete env.GP_BOARD_MIN_WORKER_PROTOCOL;
  delete env.GP_BOARD_LEGACY_GRACE;
  let errTail = '';
  const proc = spawn(
    PYTHON_EXE,
    [PY_BOARD, '--bind', '127.0.0.1', '--port', String(port), '--state', stateFile],
    { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  );
  proc.stderr.on('data', (c) => { errTail = `${errTail}${c}`.slice(-800); });
  const baseUrl = `http://127.0.0.1:${port}`;
  const close = async () => {
    if (proc.exitCode !== null) return;
    try { proc.kill(); } catch { /* ignore */ }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        resolve();
      }, 3000);
      proc.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  };
  try {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      if (proc.exitCode !== null) {
        throw new Error(`python board exited early code=${proc.exitCode}: ${errTail.split(token).join('<redacted>')}`);
      }
      try {
        const r = await fetch(`${baseUrl}/api/health`, {
          headers: { 'x-board-token': token },
          signal: AbortSignal.timeout(1500),
        });
        if (r.status === 200) return { url: baseUrl, port, token, close };
      } catch { /* wait */ }
      await sleep(80);
    }
    throw new Error(`python board not healthy: ${errTail.split(token).join('<redacted>')}`);
  } catch (err) {
    await close();
    throw err;
  }
}

test('NEW-02[solo]：maint done 缺少/空串/错误/非字符串 maint_ticket 拒绝对齐 Python 板且不改状态；合法票据 200 并写 maint_receipt_verified=true', async () => {
  const dir = tmpDir('new02-strict');
  const token = 'SyntheticSoloTokenNew02A001';
  const validTicket = 'MaintTicketSoloTest0001';
  const sameLenWrong = 'MaintTicketSoloTest0002';
  const diffLenWrong = 'WrongShortTicket01';
  let board = null;
  let reloaded = null;
  try {
    board = await startSoloBoard({ stateDir: dir, host: '127.0.0.1', port: 0, token });
    const post = (p, body) => httpJson(board.url, token, 'POST', `/api/${p}`, body);
    const taskOf = async (id) => (await httpJson(board.url, token, 'GET', '/api/board?machine=worker-1')).data.tasks[id];

    assert.equal((await post('seen', { machine: 'worker-1' })).status, 200);
    assert.equal((await post('create', {
      task_id: 'm-strict-1',
      mode: 'maint',
      machine: 'worker-1',
      goal: '{"verb":"status"}',
      maint_ticket: validTicket,
    })).status, 200);
    const c1 = await post('claim', {
      task_id: 'm-strict-1',
      machine: 'worker-1',
      holder: 'w1/1-a',
      protocol: 2,
      maint_receipt_version: 1,
    });
    assert.equal(c1.status, 200);
    const epoch1 = c1.data.lease_epoch;

    const missing = await post('mark', {
      task_id: 'm-strict-1', machine: 'worker-1', holder: 'w1/1-a', status: 'done', lease_epoch: epoch1, note: 'no-ticket',
    });
    assert.equal(missing.status, 403);
    assert.equal(missing.data.error, 'maint-ticket-required');
    assert.equal((await taskOf('m-strict-1')).status, 'claimed');
    assert.notEqual((await taskOf('m-strict-1')).maint_receipt_verified, true);

    const blank = await post('mark', {
      task_id: 'm-strict-1', machine: 'worker-1', holder: 'w1/1-a', status: 'done', lease_epoch: epoch1, maint_ticket: '   ',
    });
    assert.equal(blank.status, 403);
    assert.equal(blank.data.error, 'maint-ticket-required');
    assert.equal((await taskOf('m-strict-1')).status, 'claimed');

    for (const bad of [sameLenWrong, diffLenWrong]) {
      const wrong = await post('mark', {
        task_id: 'm-strict-1', machine: 'worker-1', holder: 'w1/1-a', status: 'done', lease_epoch: epoch1, maint_ticket: bad,
      });
      assert.equal(wrong.status, 403);
      assert.equal(wrong.data.error, 'maint-ticket-required');
      assert.equal((await taskOf('m-strict-1')).status, 'claimed');
    }

    const nonStr = await post('mark', {
      task_id: 'm-strict-1', machine: 'worker-1', holder: 'w1/1-a', status: 'done', lease_epoch: epoch1, maint_ticket: 12345,
    });
    assert.equal(nonStr.status, 400);
    assert.equal(nonStr.data.error, 'invalid-field');
    assert.equal(nonStr.data.field, 'maint_ticket');
    assert.equal((await taskOf('m-strict-1')).status, 'claimed');

    const relMissing = await post('release', {
      task_id: 'm-strict-1', machine: 'worker-1', holder: 'w1/1-a', status: 'done', lease_epoch: epoch1,
    });
    assert.equal(relMissing.status, 403);
    assert.equal(relMissing.data.error, 'maint-ticket-required');
    assert.equal((await taskOf('m-strict-1')).status, 'claimed');

    const okDone = await post('mark', {
      task_id: 'm-strict-1', machine: 'worker-1', holder: 'w1/1-a', status: 'done', lease_epoch: epoch1, maint_ticket: validTicket, note: 'verified-done',
    });
    assert.equal(okDone.status, 200);
    const tDone = await taskOf('m-strict-1');
    assert.equal(tDone.status, 'done');
    assert.equal(tDone.maint_receipt_verified, true);

    // 同 epoch 重复 done（无票）走幂等分支，保留 maint_receipt_verified=true。
    const dup = await post('mark', {
      task_id: 'm-strict-1', machine: 'worker-1', holder: 'w1/1-b', status: 'done', lease_epoch: epoch1, note: 'dup-without-ticket',
    });
    assert.equal(dup.status, 200);
    assert.equal(dup.data.idempotent, true);
    assert.equal((await taskOf('m-strict-1')).maint_receipt_verified, true);

    // 第二单：release(status=done) 带合法票据写入 maint_receipt_verified=true。
    assert.equal((await post('create', {
      task_id: 'm-strict-2', mode: 'maint', machine: 'worker-1', goal: '{"verb":"status"}', maint_ticket: validTicket,
    })).status, 200);
    const c2 = await post('claim', {
      task_id: 'm-strict-2', machine: 'worker-1', holder: 'w1/2-a', protocol: 2, maint_receipt_version: 1,
    });
    assert.equal(c2.status, 200);
    const relNonStr = await post('release', {
      task_id: 'm-strict-2', machine: 'worker-1', holder: 'w1/2-a', status: 'done', lease_epoch: c2.data.lease_epoch, maint_ticket: 98765,
    });
    assert.equal(relNonStr.status, 400);
    assert.equal(relNonStr.data.error, 'invalid-field');
    assert.equal(relNonStr.data.field, 'maint_ticket');
    const relOk = await post('release', {
      task_id: 'm-strict-2', machine: 'worker-1', holder: 'w1/2-a', status: 'done', lease_epoch: c2.data.lease_epoch, maint_ticket: validTicket,
    });
    assert.equal(relOk.status, 200);
    assert.equal((await taskOf('m-strict-2')).maint_receipt_verified, true);

    // 第三单：release(queued) 与 mark(queued) 清理语义保持一致。
    assert.equal((await post('create', {
      task_id: 'm-strict-3', mode: 'maint', machine: 'worker-1', goal: '{"verb":"status"}', maint_ticket: validTicket,
    })).status, 200);
    const c3 = await post('claim', {
      task_id: 'm-strict-3', machine: 'worker-1', holder: 'w1/3-a', protocol: 2, maint_receipt_version: 1,
    });
    assert.equal(c3.status, 200);
    assert.equal((await post('release', {
      task_id: 'm-strict-3', machine: 'worker-1', holder: 'w1/3-a', status: 'queued', lease_epoch: c3.data.lease_epoch,
    })).status, 200);
    assert.equal((await taskOf('m-strict-3')).maint_receipt_verified, undefined);
    const c3b = await post('claim', {
      task_id: 'm-strict-3', machine: 'worker-1', holder: 'w1/3-b', protocol: 2, maint_receipt_version: 1,
    });
    assert.equal(c3b.status, 200);
    assert.equal((await post('mark', {
      task_id: 'm-strict-3', machine: 'worker-1', holder: 'w1/3-b', status: 'queued', lease_epoch: c3b.data.lease_epoch,
    })).status, 200);
    assert.equal((await taskOf('m-strict-3')).maint_receipt_verified, undefined);

    // 重启 solo 板后 maint_receipt_verified=true 必须持久化。
    await board.close();
    board = null;
    reloaded = await startSoloBoard({ stateDir: dir, host: '127.0.0.1', port: 0, token });
    const reloadedTask = (await httpJson(reloaded.url, token, 'GET', '/api/board?machine=worker-1')).data.tasks['m-strict-1'];
    assert.equal(reloadedTask.status, 'done');
    assert.equal(reloadedTask.maint_receipt_verified, true);
  } finally {
    if (board) await board.close().catch(() => {});
    if (reloaded) await reloaded.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NEW-02[solo]：非 maint 与无票只读 maint 兼容不受影响；GP_BOARD_LEGACY_GRACE=1 等价于 Python 板', async () => {
  const dir = tmpDir('new02-compat');
  const token = 'SyntheticSoloTokenNew02B001';
  const ticket = 'MaintTicketCompatTest001';
  const prevGrace = process.env.GP_BOARD_LEGACY_GRACE;
  let board = null;
  try {
    delete process.env.GP_BOARD_LEGACY_GRACE;
    board = await startSoloBoard({ stateDir: dir, host: '127.0.0.1', port: 0, token });
    const post = (p, body) => httpJson(board.url, token, 'POST', `/api/${p}`, body);
    const taskOf = async (id) => (await httpJson(board.url, token, 'GET', '/api/board?machine=worker-1')).data.tasks[id];

    assert.equal((await post('seen', { machine: 'worker-1' })).status, 200);

    // 非 maint（exec / agent）无需票据完成。
    for (const [id, mode] of [['t-exec', 'exec'], ['t-agent', 'agent']]) {
      assert.equal((await post('create', { task_id: id, mode, machine: 'worker-1', goal: 'echo ok' })).status, 200);
      const c = await post('claim', { task_id: id, machine: 'worker-1', holder: `w1/${id}`, protocol: 2 });
      assert.equal(c.status, 200);
      assert.equal((await post('mark', { task_id: id, machine: 'worker-1', holder: `w1/${id}`, status: 'done', lease_epoch: c.data.lease_epoch })).status, 200);
      assert.equal((await taskOf(id)).maint_receipt_verified, undefined);
    }

    // 无票据只读 maint 无需票据完成。
    assert.equal((await post('create', { task_id: 't-ro-maint', mode: 'maint', machine: 'worker-1', goal: '{"verb":"status"}' })).status, 200);
    const cro = await post('claim', { task_id: 't-ro-maint', machine: 'worker-1', holder: 'w1/ro', protocol: 2 });
    assert.equal(cro.status, 200);
    assert.equal((await post('mark', { task_id: 't-ro-maint', machine: 'worker-1', holder: 'w1/ro', status: 'done', lease_epoch: cro.data.lease_epoch })).status, 200);
    assert.equal((await taskOf('t-ro-maint')).maint_receipt_verified, undefined);

    // 带票 maint 的非 done 状态（running / blocked / failed）无需票据。
    for (const [id, st] of [['t-run', 'running'], ['t-blk', 'blocked'], ['t-fail', 'failed']]) {
      assert.equal((await post('create', { task_id: id, mode: 'maint', machine: 'worker-1', goal: '{"verb":"status"}', maint_ticket: ticket })).status, 200);
      const c = await post('claim', { task_id: id, machine: 'worker-1', holder: `w1/${id}`, protocol: 2, maint_receipt_version: 1 });
      assert.equal(c.status, 200);
      assert.equal((await post('mark', { task_id: id, machine: 'worker-1', holder: `w1/${id}`, status: st, lease_epoch: c.data.lease_epoch })).status, 200);
    }

    // 默认无 GP_BOARD_LEGACY_GRACE：旧 worker 无票 done 必须 403。
    assert.equal((await post('create', { task_id: 't-leg-default', mode: 'maint', machine: 'worker-1', goal: '{"verb":"status"}', maint_ticket: ticket })).status, 200);
    assert.equal((await post('claim', { task_id: 't-leg-default', machine: 'worker-1', holder: 'w1/leg0' })).status, 200);
    const legDef = await post('mark', { task_id: 't-leg-default', machine: 'worker-1', holder: 'w1/leg0', status: 'done', note: 'legacy-def' });
    assert.equal(legDef.status, 403);
    assert.equal(legDef.data.error, 'maint-ticket-required');

    // GP_BOARD_LEGACY_GRACE=1：旧 worker 允许首次无票放行一次并标 receipt-unverified，第二次 403；
    // 已声明 maint_receipt_version=1 的新 worker 仍然首次 403。
    process.env.GP_BOARD_LEGACY_GRACE = '1';
    assert.equal((await post('create', { task_id: 't-leg-grace', mode: 'maint', machine: 'worker-1', goal: '{"verb":"status"}', maint_ticket: ticket })).status, 200);
    assert.equal((await post('claim', { task_id: 't-leg-grace', machine: 'worker-1', holder: 'w1/leg1' })).status, 200);
    const first = await post('mark', { task_id: 't-leg-grace', machine: 'worker-1', holder: 'w1/leg1', status: 'done', note: 'legacy-ok' });
    assert.equal(first.status, 200);
    const tGrace = await taskOf('t-leg-grace');
    assert.match(String(tGrace.note || ''), /receipt-unverified/);
    assert.notEqual(tGrace.maint_receipt_verified, true);
    assert.equal(tGrace.maint_receipt_unverified, true);
    const second = await post('mark', { task_id: 't-leg-grace', machine: 'worker-1', holder: 'w1/leg1', status: 'done', note: 'legacy-second' });
    assert.equal(second.status, 403);
    assert.equal(second.data.error, 'maint-ticket-required');

    assert.equal((await post('create', { task_id: 't-strict-grace', mode: 'maint', machine: 'worker-1', goal: '{"verb":"status"}', maint_ticket: ticket })).status, 200);
    assert.equal((await post('claim', { task_id: 't-strict-grace', machine: 'worker-1', holder: 'w1/sg', maint_receipt_version: 1 })).status, 200);
    const sg = await post('mark', { task_id: 't-strict-grace', machine: 'worker-1', holder: 'w1/sg', status: 'done', note: 'strict-no-ticket' });
    assert.equal(sg.status, 403);
    assert.equal(sg.data.error, 'maint-ticket-required');
  } finally {
    if (prevGrace === undefined) delete process.env.GP_BOARD_LEGACY_GRACE;
    else process.env.GP_BOARD_LEGACY_GRACE = prevGrace;
    if (board) await board.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01[journal]：quarantineOutbox 持久保留 payload 与最小元数据、零明文凭据、二次隔离幂等、有界淘汰与 TTL 清理', () => {
  const dir = tmpDir('f01-journal');
  try {
    let fakeNow = 1_700_000_000_000;
    const j = createWorkerJournal({
      stateDir: dir,
      machine: 'worker-j',
      workerId: 'wj',
      maxQuarantineEntries: 2,
      quarantineTtlMs: 5000,
      now: () => fakeNow,
    });
    assert.equal(j.recordClaim({ taskId: 'm-1', attemptId: 'm-1#1#aaaa', holder: 'wj/1-a', leaseEpoch: 1, protocol: 2 }).ok, true);
    const enq1 = j.enqueueOutcome({
      taskId: 'm-1',
      attemptId: 'm-1#1#aaaa',
      holder: 'wj/1-a',
      leaseEpoch: 1,
      protocol: 2,
      requiresMaintTicket: true,
      maintTicket: 'NeverPersistTicket0001',
      body: {
        status: 'done',
        note: 'upgrade applied',
        reason: 'ok',
        result: { ok: true, expected: 1, actual: 1 },
        artifact: 'pkg.tgz',
        maintTicket: 'NeverPersistTicketBody',
      },
    });
    assert.equal(enq1.ok, true);
    assert.equal(j.listOutbox()[0].requiresMaintTicket, true);

    const q1 = j.quarantineOutbox('m-1', 'm-1#1#aaaa', {
      code: 'maint-ticket-required',
      httpStatus: 403,
      ticketState: 'stripped-on-restart',
      detail: '403 maint-ticket-required',
    });
    assert.equal(q1.ok, true);
    assert.equal(q1.alreadyQuarantined, false);
    assert.equal(j.listOutbox().length, 0);
    assert.equal(j.listClaims().length, 0);
    assert.equal(fs.readdirSync(j.payloadDir).length, 0);
    assert.equal(j.listQuarantine().length, 1);
    assert.equal(fs.readdirSync(j.quarantineDir).length, 1);

    const indexText = fs.readFileSync(j.file, 'utf8');
    assert.ok(!indexText.includes('\\"note\\"'), 'journal 索引文件不得内嵌正文 note');
    assert.ok(!indexText.includes('NeverPersistTicket'), 'journal 索引不得含票据明文');

    const rec = j.readQuarantineRecord(j.listQuarantine()[0]);
    assert.equal(rec.ok, true);
    assert.deepEqual(rec.record.body, {
      status: 'done',
      note: 'upgrade applied',
      reason: 'ok',
      result: { ok: true, expected: 1, actual: 1 },
      artifact: 'pkg.tgz',
    });
    assert.equal(rec.record.taskId, 'm-1');
    assert.equal(rec.record.attemptId, 'm-1#1#aaaa');
    assert.equal(rec.record.leaseEpoch, 1);
    assert.equal(rec.record.reasonCode, 'maint-ticket-required');
    assert.equal(rec.record.httpStatus, 403);
    assert.equal(rec.record.ticketState, 'stripped-on-restart');
    assert.equal(rec.record.requiresMaintTicket, true);
    const allDisk = readAllFilesText(dir);
    assert.ok(!allDisk.includes('NeverPersistTicket0001'));
    assert.ok(!allDisk.includes('NeverPersistTicketBody'));

    // 二次隔离幂等，不增加诊断也不写第二份文件。
    const diagBefore = j.status().diagnostics.length;
    const q1Again = j.quarantineOutbox('m-1', 'm-1#1#aaaa', {
      code: 'maint-ticket-required',
      httpStatus: 403,
      ticketState: 'stripped-on-restart',
    });
    assert.equal(q1Again.ok, true);
    assert.equal(q1Again.alreadyQuarantined, true);
    assert.equal(j.listQuarantine().length, 1);
    assert.equal(fs.readdirSync(j.quarantineDir).length, 1);
    assert.equal(j.status().diagnostics.length, diagBefore);

    // 有界淘汰（maxQuarantineEntries=2）：再隔离 m-2、m-3，最老 m-1 被淘汰。
    fakeNow += 100;
    assert.equal(j.enqueueOutcome({ taskId: 'm-2', attemptId: 'm-2#1#bbbb', holder: 'wj/1-b', leaseEpoch: 2, protocol: 2, requiresMaintTicket: true, body: { status: 'done', note: 'n2' } }).ok, true);
    assert.equal(j.quarantineOutbox('m-2', 'm-2#1#bbbb', { code: 'maint-ticket-required', httpStatus: 403, ticketState: 'stripped-on-restart' }).ok, true);
    fakeNow += 100;
    assert.equal(j.enqueueOutcome({ taskId: 'm-3', attemptId: 'm-3#1#cccc', holder: 'wj/1-c', leaseEpoch: 3, protocol: 2, requiresMaintTicket: true, body: { status: 'done', note: 'n3' } }).ok, true);
    assert.equal(j.quarantineOutbox('m-3', 'm-3#1#cccc', { code: 'maint-ticket-required', httpStatus: 403, ticketState: 'stripped-on-restart' }).ok, true);

    assert.equal(j.listQuarantine().length, 2);
    assert.deepEqual(j.listQuarantine().map((q) => q.taskId), ['m-2', 'm-3']);
    assert.equal(fs.readdirSync(j.quarantineDir).length, 2);
    assert.ok(j.status().diagnostics.some((d) => d.code === 'quarantine-evicted'));

    // TTL 清理。
    fakeNow += 10_000;
    const cleaned = j.cleanupExpired();
    assert.equal(cleaned.ok, true);
    assert.equal(cleaned.removedQuarantine, 2);
    assert.equal(j.listQuarantine().length, 0);
    assert.equal(fs.readdirSync(j.quarantineDir).length, 0);
    assert.ok(j.status().diagnostics.some((d) => d.code === 'quarantine-expired'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01[solo-e2e]：maint done 落 outbox 后重启遇 solo 板 403 转隔离保留 payload + 显式告警，二次处理/再重启幂等且零明文泄漏', async () => {
  const dir = tmpDir('f01-solo-e2e');
  const boardDir = path.join(dir, 'board');
  const stateDir = path.join(dir, 'worker-state');
  const stateDirC = path.join(dir, 'worker-state-idem');
  const ticket = 'SyntheticMaintTicketAlpha0001';
  const boardToken = 'SyntheticBoardTokenTest000001';
  let board = null;
  let workerA = null;
  let workerB = null;
  let workerC = null;
  let workerA2 = null;
  let workerB2 = null;
  try {
    board = await startSoloBoard({ stateDir: boardDir, host: '127.0.0.1', port: 0, token: boardToken });
    const post = (p, body) => httpJson(board.url, boardToken, 'POST', `/api/${p}`, body);
    const taskOf = async (id) => (await httpJson(board.url, boardToken, 'GET', '/api/board?machine=worker-s')).data.tasks[id];

    assert.equal((await post('seen', { machine: 'worker-s' })).status, 200);
    assert.equal((await post('create', {
      task_id: 'm-restart-1',
      mode: 'maint',
      machine: 'worker-s',
      goal: '{"verb":"status"}',
      maint_ticket: ticket,
    })).status, 200);

    // Case A：Worker A 执行完成，但 done 回写断网，结果留在持久 outbox（不含票据）。
    const baseClient = createBoardClient({ baseUrl: board.url, token: boardToken, machine: 'worker-s', timeoutMs: 5000 });
    const offlineProxy = Object.assign(Object.create(baseClient), {
      async mark(p) {
        if (p.status === 'done') return { ok: false, status: 0, network: true, error: 'simulated-offline' };
        return baseClient.mark(p);
      },
    });
    workerA = createWorker({
      config: {
        machine: 'worker-s', workerId: 'ws', workerMode: 'on', stateDir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: boardToken,
      },
      board: offlineProxy,
      executeTask: async () => ({
        status: 'done',
        note: 'maint-done-payload-keep',
        reason: 'ok',
        result: { ok: true, expected: 2, actual: 2 },
        artifact: 'maint.tgz',
      }),
      recoverOnStart: false,
      log: QUIET,
    });
    await workerA.tick();
    await workerA.waitForIdle({ timeoutMs: 6000 });
    assert.equal(workerA.status().outboxPending, 1);
    const beforeDisk = readAllFilesText(stateDir);
    assert.ok(!beforeDisk.includes(ticket), '持久 outbox 不得写入 maint_ticket 明文');
    assert.ok(!beforeDisk.includes(boardToken), '持久 outbox 不得写入 board token 明文');
    await workerA.stop({ waitMs: 500 });
    workerA = null;

    // 重启 Worker B（内存 runtimeTickets 已丢失），直连真实 solo 板。
    const lcB = makeLogCollector();
    let markDoneCalls = 0;
    const onlineSpy = Object.assign(Object.create(baseClient), {
      async mark(p) {
        if (p.status === 'done') markDoneCalls += 1;
        return baseClient.mark(p);
      },
    });
    workerB = createWorker({
      config: {
        machine: 'worker-s', workerId: 'ws', workerMode: 'on', stateDir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: boardToken,
      },
      board: onlineSpy,
      executeTask: async () => { throw new Error('must-not-rerun-quarantined-task'); },
      recoverOnStart: false,
      log: lcB.log,
    });
    await workerB.tick();
    await workerB.waitForIdle({ timeoutMs: 3000 });
    for (let i = 0; i < 6 && workerB.status().outboxPending > 0; i += 1) {
      await sleep(220);
      await workerB.tick();
      await workerB.waitForIdle({ timeoutMs: 3000 });
    }
    const stB = workerB.status();
    assert.equal(stB.outboxPending, 0);
    assert.equal(stB.outboxQuarantined, 1);
    assert.equal(stB.journal.quarantined, 1);
    assert.ok(stB.journal.quarantinedTasks.includes('m-restart-1'));
    assert.equal(stB.stats.outboxQuarantined, 1);
    assert.equal(stB.stats.outboxRejected, 0);
    assert.ok(stB.warnings.some((w) => w.includes('m-restart-1') && /隔离/.test(w)), JSON.stringify(stB.warnings));
    assert.ok(lcB.warns().some((w) => w.includes('m-restart-1') && /隔离/.test(w)), JSON.stringify(lcB.warns()));

    const qList = workerB.journal.listQuarantine();
    assert.equal(qList.length, 1);
    assert.equal(qList[0].ticketState, 'stripped-on-restart');
    assert.equal(qList[0].reasonCode, 'maint-ticket-required');
    assert.equal(qList[0].httpStatus, 403);
    const qRec = workerB.journal.readQuarantineRecord(qList[0]);
    assert.equal(qRec.ok, true);
    assert.equal(qRec.record.body.status, 'done');
    assert.match(qRec.record.body.note, /maint-done-payload-keep/);
    assert.deepEqual(qRec.record.body.result, { ok: true, expected: 2, actual: 2 });
    assert.equal(qRec.record.body.artifact, 'maint.tgz');

    const afterDisk = readAllFilesText(stateDir);
    assert.ok(!afterDisk.includes(ticket), '隔离落盘不得泄露 maint_ticket');
    assert.ok(!afterDisk.includes(boardToken), '隔离落盘不得泄露 board token');
    const statusText = JSON.stringify(stB);
    assert.ok(!statusText.includes(ticket));
    assert.ok(!statusText.includes(boardToken));
    for (const w of lcB.warns()) {
      assert.ok(!w.includes(ticket));
      assert.ok(!w.includes(boardToken));
    }

    // 二次 tick 幂等：不再重发 mark。
    const callsAfterFirst = markDoneCalls;
    await workerB.tick();
    assert.equal(markDoneCalls, callsAfterFirst);
    assert.equal(workerB.status().outboxQuarantined, 1);

    // Case B：正向对照（无重启）正常带票完成并写 maint_receipt_verified=true。
    assert.equal((await post('create', {
      task_id: 'm-normal-2',
      mode: 'maint',
      machine: 'worker-s',
      goal: '{"verb":"status"}',
      maint_ticket: ticket,
    })).status, 200);
    await workerB.stop({ waitMs: 500 });
    workerB = null;

    workerC = createWorker({
      config: {
        machine: 'worker-s', workerId: 'ws', workerMode: 'on', stateDir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: boardToken,
      },
      board: onlineSpy,
      executeTask: async () => ({ status: 'done', note: 'normal-verified-done', reason: 'ok' }),
      recoverOnStart: false,
      log: QUIET,
    });
    const callsBeforeC = markDoneCalls;
    await workerC.tick();
    await workerC.waitForIdle({ timeoutMs: 6000 });
    assert.equal(workerC.status().outboxQuarantined, 1);
    assert.ok(workerC.status().warnings.some((w) => w.includes('m-restart-1') && /隔离/.test(w)));
    assert.equal((await taskOf('m-normal-2')).status, 'done');
    assert.equal((await taskOf('m-normal-2')).maint_receipt_verified, true);
    assert.equal(markDoneCalls, callsBeforeC + 1, '重启后隔离任务不得再次发送 mark，仅正向对照发送 1 次');
    await workerC.stop({ waitMs: 500 });
    workerC = null;

    // Case C：板端已落定 done 但响应丢失 → 重启后无票重发获 200 idempotent 正常 ack，不误隔离。
    assert.equal((await post('create', {
      task_id: 'm-idem-3',
      mode: 'maint',
      machine: 'worker-s',
      goal: '{"verb":"status"}',
      maint_ticket: ticket,
    })).status, 200);
    let committed = false;
    const lostAfterCommitProxy = Object.assign(Object.create(baseClient), {
      async mark(p) {
        if (p.status === 'done' && !committed) {
          committed = true;
          const real = await baseClient.mark(p);
          assert.equal(real.ok, true);
          return { ok: false, status: 0, network: true, error: 'lost-response-after-commit' };
        }
        return baseClient.mark(p);
      },
    });
    workerA2 = createWorker({
      config: {
        machine: 'worker-s', workerId: 'ws-idem', workerMode: 'on', stateDir: stateDirC, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: boardToken,
      },
      board: lostAfterCommitProxy,
      executeTask: async () => ({ status: 'done', note: 'committed-before-drop', reason: 'ok' }),
      recoverOnStart: false,
      log: QUIET,
    });
    await workerA2.tick();
    await workerA2.waitForIdle({ timeoutMs: 6000 });
    assert.equal((await taskOf('m-idem-3')).status, 'done');
    assert.equal((await taskOf('m-idem-3')).maint_receipt_verified, true);
    await workerA2.stop({ waitMs: 500 });
    workerA2 = null;

    workerB2 = createWorker({
      config: {
        machine: 'worker-s', workerId: 'ws-idem', workerMode: 'on', stateDir: stateDirC, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: boardToken,
      },
      board: baseClient,
      executeTask: async () => { throw new Error('must-not-rerun-idem-task'); },
      recoverOnStart: false,
      log: QUIET,
    });
    await workerB2.tick();
    await workerB2.waitForIdle({ timeoutMs: 3000 });
    for (let i = 0; i < 6 && workerB2.status().outboxPending > 0; i += 1) {
      await sleep(220);
      await workerB2.tick();
    }
    assert.equal(workerB2.status().outboxPending, 0);
    assert.equal(workerB2.status().outboxQuarantined, 0, '板端已落定 done 的幂等补写不得误隔离');
  } finally {
    if (workerA) await workerA.stop({ waitMs: 300 }).catch(() => {});
    if (workerB) await workerB.stop({ waitMs: 300 }).catch(() => {});
    if (workerC) await workerC.stop({ waitMs: 300 }).catch(() => {});
    if (workerA2) await workerA2.stop({ waitMs: 300 }).catch(() => {});
    if (workerB2) await workerB2.stop({ waitMs: 300 }).catch(() => {});
    if (board) await board.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01[secret-mask]：板端 403 错误回显 ticket 或 token 时，隔离文件、诊断与日志全部脱敏不泄漏明文', async () => {
  const dir = tmpDir('f01-mask');
  const ticket = 'SyntheticEchoTicketSecret0001';
  const authToken = 'SyntheticEchoBoardToken000001';
  const lc = makeLogCollector();
  let worker = null;
  try {
    let task = {
      id: 'm-echo-1', task_id: 'm-echo-1', status: 'queued', machine: 'worker-m', mode: 'maint',
      dispatch: 'auto', title: 'echo leak', goal: '{"verb":"status"}', maint_ticket: ticket,
      created_at: 1, lease_until: 0, lease_epoch: 0, lease_protocol: 0,
    };
    const fakeBoard = {
      async snapshot() { return { ok: true, status: 200, data: { tasks: [{ ...task }] } }; },
      async claim(p) {
        task = { ...task, status: 'claimed', holder: p.holder, lease_epoch: 1, lease_protocol: 2, lease_until: Math.floor(Date.now() / 1000) + 600 };
        return { ok: true, status: 200, data: { ok: true, task_id: task.id, lease_epoch: 1, lease_protocol: 2, fenced: true, holder: p.holder } };
      },
      async beat() { return { ok: true, status: 200, data: { ok: true } }; },
      async mark(p) {
        if (p.status === 'running') {
          task = { ...task, status: 'running' };
          return { ok: true, status: 200, data: { ok: true } };
        }
        return {
          ok: false,
          status: 403,
          error: `maint-ticket-required leak=${ticket} tok=${authToken}`,
          data: { error: 'maint-ticket-required', hint: `bad ${ticket} ${authToken}` },
        };
      },
      async caps() { return { ok: true, status: 200, data: { ok: true } }; },
    };
    worker = createWorker({
      config: {
        machine: 'worker-m', workerId: 'wm', workerMode: 'on', stateDir: dir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: authToken,
      },
      board: fakeBoard,
      executeTask: async () => ({ status: 'done', note: 'echo-test-note' }),
      recoverOnStart: false,
      log: lc.log,
    });
    await worker.tick();
    await worker.waitForIdle({ timeoutMs: 6000 });
    const st = worker.status();
    assert.equal(st.outboxQuarantined, 1);
    assert.equal(st.outboxPending, 0);
    assert.equal(st.stats.outboxRejected, 0);
    const allDisk = readAllFilesText(dir);
    assert.ok(!allDisk.includes(ticket), '磁盘隔离/索引文件不得泄露回显的 maint_ticket');
    assert.ok(!allDisk.includes(authToken), '磁盘隔离/索引文件不得泄露回显的 board token');
    const stText = JSON.stringify(st);
    assert.ok(!stText.includes(ticket), 'worker.status() 不得泄露回显的 maint_ticket');
    assert.ok(!stText.includes(authToken), 'worker.status() 不得泄露回显的 board token');
    for (const line of lc.entries.map((e) => e.msg)) {
      assert.ok(!line.includes(ticket), '日志不得泄露回显的 maint_ticket');
      assert.ok(!line.includes(authToken), '日志不得泄露回显的 board token');
    }
  } finally {
    if (worker) await worker.stop({ waitMs: 300 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01[python-e2e]：重启后收到 Python 板 403 maint-ticket-required 同样转隔离保留 payload 并告警', { skip: !PY_READY ? 'python 不可用' : false }, async () => {
  const dir = tmpDir('f01-py-e2e');
  const boardDir = path.join(dir, 'py-board');
  const stateDir = path.join(dir, 'worker-state');
  const ticket = 'SyntheticMaintTicketPyTest001';
  const boardToken = 'SyntheticPyBoardTokenTest0001';
  let board = null;
  let workerA = null;
  let workerB = null;
  try {
    board = await startPythonBoard(boardDir, boardToken);
    const post = (p, body) => httpJson(board.url, boardToken, 'POST', `/api/${p}`, body);
    assert.equal((await post('create', {
      task_id: 'm-py-restart-1',
      mode: 'maint',
      machine: 'worker-p',
      goal: '{"verb":"status"}',
      dispatch: 'auto',
      maint_ticket: ticket,
    })).status, 200);

    const baseClient = createBoardClient({ baseUrl: board.url, token: boardToken, machine: 'worker-p', timeoutMs: 5000 });
    const offlineProxy = Object.assign(Object.create(baseClient), {
      async mark(p) {
        if (p.status === 'done') return { ok: false, status: 0, network: true, error: 'simulated-py-offline' };
        return baseClient.mark(p);
      },
    });
    workerA = createWorker({
      config: {
        machine: 'worker-p', workerId: 'wp', workerMode: 'on', stateDir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: boardToken,
      },
      board: offlineProxy,
      executeTask: async () => ({ status: 'done', note: 'py-maint-payload-preserved', reason: 'ok' }),
      recoverOnStart: false,
      log: QUIET,
    });
    await workerA.tick();
    await workerA.waitForIdle({ timeoutMs: 6000 });
    assert.equal(workerA.status().outboxPending, 1);
    await workerA.stop({ waitMs: 500 });
    workerA = null;

    const lcB = makeLogCollector();
    workerB = createWorker({
      config: {
        machine: 'worker-p', workerId: 'wp', workerMode: 'on', stateDir, maxConcurrent: 1, pollMs: 100, beatMs: 60000,
        leaseMinutes: 2, outboxBackoffMs: 200, outboxMaxBackoffMs: 400, journalCleanupMs: 60000, token: boardToken,
      },
      board: baseClient,
      executeTask: async () => { throw new Error('must-not-rerun-py-task'); },
      recoverOnStart: false,
      log: lcB.log,
    });
    await workerB.tick();
    await workerB.waitForIdle({ timeoutMs: 3000 });
    for (let i = 0; i < 6 && workerB.status().outboxPending > 0; i += 1) {
      await sleep(220);
      await workerB.tick();
      await workerB.waitForIdle({ timeoutMs: 3000 });
    }
    const stB = workerB.status();
    assert.equal(stB.outboxPending, 0);
    assert.equal(stB.outboxQuarantined, 1);
    assert.equal(stB.stats.outboxRejected, 0);
    assert.ok(stB.warnings.some((w) => w.includes('m-py-restart-1') && /隔离/.test(w)));
    assert.ok(lcB.warns().some((w) => w.includes('m-py-restart-1') && /隔离/.test(w)));
    const qList = workerB.journal.listQuarantine();
    assert.equal(qList.length, 1);
    assert.equal(qList[0].reasonCode, 'maint-ticket-required');
    assert.equal(qList[0].httpStatus, 403);
    assert.equal(qList[0].ticketState, 'stripped-on-restart');
    const qRec = workerB.journal.readQuarantineRecord(qList[0]);
    assert.equal(qRec.ok, true);
    assert.match(qRec.record.body.note, /py-maint-payload-preserved/);

    const allDisk = readAllFilesText(stateDir);
    assert.ok(!allDisk.includes(ticket));
    assert.ok(!allDisk.includes(boardToken));
    assert.ok(!JSON.stringify(stB).includes(ticket));
    assert.ok(!JSON.stringify(stB).includes(boardToken));
  } finally {
    if (workerA) await workerA.stop({ waitMs: 300 }).catch(() => {});
    if (workerB) await workerB.stop({ waitMs: 300 }).catch(() => {});
    if (board) await board.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01[secret-mask-http403]：真实 HTTP 403 data.error 回显长小写 token 与混合大小写票据时 reasonCode/detail/finishTask 均零泄漏', async () => {
  const dir = tmpDir('f01-mask-http403');
  const token64Lower = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
  const mixedTicket = 'SyntheticMixedCaseTicket998877';

  const findCaseInsensitiveSub = (haystack, needle, minLen = 16) => {
    const h = String(haystack || '').toLowerCase();
    const n = String(needle || '').toLowerCase();
    for (let len = n.length; len >= minLen; len -= 1) {
      for (let i = 0; i <= n.length - len; i += 1) {
        const sub = n.slice(i, i + len);
        if (h.includes(sub)) return sub;
      }
    }
    return '';
  };

  // 直接校验 classifyOutboxFailure 白名单归一化
  assert.deepEqual(
    classifyOutboxFailure({ ok: false, status: 403, data: { error: `maint-ticket-required ${token64Lower}` } }),
    { retryable: false, quarantine: true, code: 'maint-ticket-required' },
  );
  assert.deepEqual(
    classifyOutboxFailure({ ok: false, status: 403, data: { error: `maint-ticket-required ${mixedTicket}` } }),
    { retryable: false, quarantine: true, code: 'maint-ticket-required' },
  );
  assert.deepEqual(
    classifyOutboxFailure({ ok: false, status: 403, data: { error: 'maint-ticket-expired' } }),
    { retryable: false, quarantine: true, code: 'maint-ticket-expired' },
  );
  assert.deepEqual(
    classifyOutboxFailure({ ok: false, status: 403, data: { error: `maint-ticket-${mixedTicket}` } }),
    { retryable: false, quarantine: true, code: 'maint-ticket-rejected' },
  );

  let scenario = { taskId: 'm-http403-init', status: 'queued', holder: '', markError: 'maint-ticket-required' };
  const server = http.createServer(async (req, res) => {
    const rawBody = await new Promise((resolve) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    let parsed = {};
    try { parsed = rawBody ? JSON.parse(rawBody) : {}; } catch { parsed = {}; }
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && pathname === '/api/board') {
      return send(200, {
        ok: true,
        tasks: [{
          id: scenario.taskId,
          task_id: scenario.taskId,
          status: scenario.status,
          machine: 'wb',
          mode: 'maint',
          dispatch: 'auto',
          title: 'http403-mask',
          goal: '{"verb":"status"}',
          maint_ticket: mixedTicket,
          holder: scenario.holder || undefined,
          created_at: 1,
          lease_until: scenario.status === 'queued' ? 0 : Math.floor(Date.now() / 1000) + 600,
          lease_epoch: scenario.status === 'queued' ? 0 : 1,
          lease_protocol: scenario.status === 'queued' ? 0 : 2,
        }],
      });
    }
    if (req.method === 'POST' && pathname === '/api/claim') {
      scenario.status = 'claimed';
      scenario.holder = parsed.holder || '';
      return send(200, { ok: true, task_id: scenario.taskId, lease_epoch: 1, lease_protocol: 2, fenced: true, holder: scenario.holder });
    }
    if (req.method === 'POST' && (pathname === '/api/beat' || pathname === '/api/caps')) {
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/mark') {
      if (parsed.status === 'running') {
        scenario.status = 'running';
        return send(200, { ok: true });
      }
      return send(403, { error: scenario.markError });
    }
    return send(404, { error: 'not-found' });
  });

  const port = await freeSafePort();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const client = createBoardClient({ baseUrl, token: token64Lower, machine: 'wb', timeoutMs: 5000 });

  const runScenario = async (subName, markError, outcomeNote) => {
    const stateDir = path.join(dir, subName);
    scenario = { taskId: `m-${subName}`, status: 'queued', holder: '', markError };
    const lc = makeLogCollector();
    const worker = createWorker({
      config: {
        machine: 'wb',
        workerId: subName,
        workerMode: 'on',
        stateDir,
        maxConcurrent: 1,
        pollMs: 100,
        beatMs: 60000,
        leaseMinutes: 2,
        outboxBackoffMs: 200,
        outboxMaxBackoffMs: 400,
        journalCleanupMs: 60000,
        token: token64Lower,
      },
      board: client,
      executeTask: async () => ({ status: 'done', note: outcomeNote }),
      recoverOnStart: false,
      log: lc.log,
    });
    try {
      await worker.tick();
      await worker.waitForIdle({ timeoutMs: 5000 });
      const st = worker.status();
      const qList = worker.journal.listQuarantine();
      const qRec = qList.length ? worker.journal.readQuarantineRecord(qList[0]) : { ok: false, record: null };
      const diskText = readAllFilesText(stateDir);
      const statusText = JSON.stringify(st);
      const logText = lc.entries.map((e) => e.msg).join('\n');
      return { st, qList, qRec, diskText, statusText, logText, warns: lc.warns() };
    } finally {
      await worker.stop({ waitMs: 300 }).catch(() => {});
    }
  };

  try {
    // B1：data.error 回显 64 位小写随机 board token
    const b1 = await runScenario('b1-tok64', `maint-ticket-required ${token64Lower}`, 'b1-ok');
    assert.equal(b1.st.outboxQuarantined, 1);
    assert.equal(b1.st.outboxPending, 0);
    assert.equal(b1.st.stats.outboxRejected, 0);
    assert.equal(b1.qList.length, 1);
    assert.equal(b1.qList[0].reasonCode, 'maint-ticket-required');
    assert.equal(b1.qList[0].detail, 'maint-ticket-required ***');
    assert.equal(findCaseInsensitiveSub(b1.diskText, token64Lower, 16), '', 'B1 disk 不得泄露 token64Lower 子串');
    assert.equal(findCaseInsensitiveSub(b1.statusText, token64Lower, 16), '', 'B1 worker.status() 不得泄露 token64Lower 子串');
    assert.equal(findCaseInsensitiveSub(b1.logText, token64Lower, 16), '', 'B1 日志不得泄露 token64Lower 子串');

    // B2：data.error 回显混合大小写 maint_ticket 且 outcome.note（finishTask）也回显 maint_ticket
    const b2 = await runScenario('b2-ticket-mixed', `maint-ticket-required ${mixedTicket}`, `note-echo=${mixedTicket}`);
    assert.equal(b2.st.outboxQuarantined, 1);
    assert.equal(b2.st.outboxPending, 0);
    assert.equal(b2.st.stats.outboxRejected, 0);
    assert.equal(b2.qList.length, 1);
    assert.equal(b2.qList[0].reasonCode, 'maint-ticket-required');
    assert.equal(b2.qList[0].detail, 'maint-ticket-required ***');
    assert.equal(b2.qRec.ok, true);
    assert.match(b2.qRec.record.body.note, /note-echo=\*\*\*/);
    assert.equal(findCaseInsensitiveSub(b2.diskText, mixedTicket, 16), '', 'B2 disk 不得泄露混合大小写票据（含大小写无关）');
    assert.equal(findCaseInsensitiveSub(b2.statusText, mixedTicket, 16), '', 'B2 worker.status() 不得泄露混合大小写票据（含大小写无关）');
    assert.equal(findCaseInsensitiveSub(b2.logText, mixedTicket, 16), '', 'B2 日志不得泄露混合大小写票据（含大小写无关）');

    // B3：服务端已把混合大小写票据转成小写后回显在 data.error
    const b3 = await runScenario('b3-ticket-lower', `maint-ticket-required ${mixedTicket.toLowerCase()}`, 'b3-ok');
    assert.equal(b3.qList.length, 1);
    assert.equal(b3.qList[0].reasonCode, 'maint-ticket-required');
    assert.equal(b3.qList[0].detail, 'maint-ticket-required ***');
    assert.equal(findCaseInsensitiveSub(b3.diskText, mixedTicket, 16), '', 'B3 disk 不得泄露小写化票据');
    assert.equal(findCaseInsensitiveSub(b3.statusText, mixedTicket, 16), '', 'B3 worker.status() 不得泄露小写化票据');
    assert.equal(findCaseInsensitiveSub(b3.logText, mixedTicket, 16), '', 'B3 日志不得泄露小写化票据');

    // B4：data.error 用连字符直接拼接 token（maint-ticket-required-<token64Lower>）
    const b4 = await runScenario('b4-hyphen-tok', `maint-ticket-required-${token64Lower}`, 'b4-ok');
    assert.equal(b4.qList.length, 1);
    assert.equal(b4.qList[0].reasonCode, 'maint-ticket-required');
    assert.equal(b4.qList[0].detail, 'maint-ticket-required-***');
    assert.equal(findCaseInsensitiveSub(b4.diskText, token64Lower, 16), '', 'B4 disk 不得泄露连字符拼接的 token');
    assert.equal(findCaseInsensitiveSub(b4.statusText, token64Lower, 16), '', 'B4 worker.status() 不得泄露连字符拼接的 token');
    assert.equal(findCaseInsensitiveSub(b4.logText, token64Lower, 16), '', 'B4 日志不得泄露连字符拼接的 token');

    // B5：超 300 字符 data.error，transport/http.js 会把 res.error 从 token 中间截断
    const b5 = await runScenario('b5-long-trunc', `maint-ticket-required ${'p'.repeat(260)}${token64Lower}`, 'b5-ok');
    assert.equal(b5.qList.length, 1);
    assert.equal(b5.qList[0].reasonCode, 'maint-ticket-required');
    assert.equal(findCaseInsensitiveSub(b5.diskText, token64Lower, 16), '', 'B5 disk 不得泄露被 transport 截断的 token 前缀');
    assert.equal(findCaseInsensitiveSub(b5.statusText, token64Lower, 16), '', 'B5 worker.status() 不得泄露被 transport 截断的 token 前缀');
    assert.equal(findCaseInsensitiveSub(b5.logText, token64Lower, 16), '', 'B5 日志不得泄露被 transport 截断的 token 前缀');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
