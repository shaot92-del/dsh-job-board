#!/usr/bin/env node
/**
 * dispatch-recovery-smoke.mjs —— 内置 Worker 派工恢复 / 调度所有权 / 故障矩阵（Issue #10，v2.10.4）。
 *
 * 自包含：只用 os.tmpdir() 下的临时状态目录 + 本地回环 HTTP（solo 板进程内起，独立板
 * tools/board_server.py 子进程），不连接真实作业板、不读真实凭据、不依赖 GP_ACCEPT_FIXTURES。
 *
 * 覆盖：
 *   A. 双板同一契约矩阵（solo-board.mjs 与 tools/board_server.py）：
 *      claim 发放单调 lease_epoch、beat/mark 强校验、旧 epoch 延迟写 409 且不改状态、
 *      同 epoch 同终态幂等、attach 轮换 epoch、re-claim/release 轮换、旧协议 Worker
 *      holder-scoped 兼容与升级后被 fence、严格模式（allowLegacyWorkers=false）拒旧版 claim、
 *      旧状态文件缺 lease_epoch/lease_protocol 迁移后过期接管、无 holder 路径不得覆盖新 attempt。
 *   B. 内置 Worker 一体化（真实 createWorker + 真实 board-client + 真实 HTTP）：
 *      双 Worker 抢占、claim 响应丢失后对账恢复、心跳 409 立即停止本地执行、
 *      断网 pending outbox 持久化 + 重启补写、ACK 丢失后幂等重试不重复副作用、
 *      进程崩溃重启后 agent 结果未知保守标 blocked(agent-stale-unknown) 不重跑。
 *   C. Journal/Outbox 本地行为：落盘元数据/受限 payload、确认清理、拒绝诊断清理、
 *      TTL 清理、损坏隔离、不可写目录降级告警（不静默丢任务）、同机不同 workerId 隔离。
 *
 * 用法：node scripts/dispatch-recovery-smoke.mjs [--json]
 * 退出码：全部 PASS → 0；任何 FAIL/异常 → 1。找不到 Python 3 → FAIL（不 SKIP）。
 * 测试可 import { runFaultMatrix }；直接执行才跑 main。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { startSoloBoard } from '../lib/solo-board.mjs';
import { createBoardClient } from '../lib/worker/board-client.js';
import { createWorker, WORKER_PROTOCOL } from '../lib/worker/worker.js';
import { createWorkerJournal } from '../lib/worker/worker-journal.js';

const THIS_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(THIS_FILE), '..');
const PY_BOARD = path.join(REPO_ROOT, 'tools', 'board_server.py');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const QUIET_LOG = Object.freeze({ debug() {}, info() {}, warn() {}, error() {} });
const rid = (n = 6) => crypto.randomBytes(n).toString('hex');
const nowSec = () => Math.floor(Date.now() / 1000);

// ── Python 解析（与 scripts/smoke-all.mjs 同口径；不 import 以免触发其 main） ──────────────
function probePython(cmd, prefixArgs = [], env = process.env) {
  try {
    const r = spawnSync(cmd, [...prefixArgs, '-c', 'import sys; print(sys.version_info[0])'], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000,
    });
    return r.status === 0 && String(r.stdout || '').trim() === '3';
  } catch {
    return false;
  }
}

export function resolvePython(env = process.env, platform = process.platform) {
  const custom = String((env && env.DSH_PYTHON) || '').trim();
  if (custom) return probePython(custom, [], env) ? { cmd: custom, args: [] } : null;
  const candidates = platform === 'win32'
    ? [{ cmd: 'python', args: [] }, { cmd: 'python3', args: [] }, { cmd: 'py', args: ['-3'] }]
    : [{ cmd: 'python3', args: [] }, { cmd: 'python', args: [] }];
  for (const cand of candidates) {
    if (probePython(cand.cmd, cand.args, env)) return cand;
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function httpJson(baseUrl, token, method, apiPath, body, timeoutMs = 8000) {
  const headers = { 'x-board-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 200) }; }
  return { status: res.status, data: data || {} };
}

function pickTask(snap, taskId) {
  const tasks = snap && snap.tasks;
  if (!tasks) return null;
  if (Array.isArray(tasks)) return tasks.find((t) => t && (t.id === taskId || t.task_id === taskId)) || null;
  return tasks[taskId] || Object.values(tasks).find((t) => t && (t.id === taskId || t.task_id === taskId)) || null;
}

function pickMachine(snap, machineId) {
  const machines = snap && snap.machines;
  if (!machines) return null;
  if (Array.isArray(machines)) {
    return machines.find((m) => m && (m.id === machineId || m.machine === machineId || m.name === machineId)) || null;
  }
  return machines[machineId] || Object.values(machines).find((m) => m && (m.id === machineId || m.machine === machineId)) || null;
}

/**
 * 统一板驱动：solo（进程内 startSoloBoard）或 python（tools/board_server.py 子进程）。
 * 同一实例上可 down()/up() 重启以验证持久化状态迁移。
 */
function makeBoardDriver(kind, { dir, py, env = {}, soloOpts = {} } = {}) {
  const token = `smoke-${rid(12)}`;
  const stateFile = kind === 'solo' ? path.join(dir, 'solo-board.json') : path.join(dir, 'state.json');
  let baseUrl = '';
  let solo = null;
  let proc = null;
  let stderrTail = '';
  const headers = { 'x-board-token': token };

  async function waitHealth(url, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (proc && proc.exitCode !== null) throw new Error(`board_server exited code=${proc.exitCode} ${stderrTail.slice(-300)}`);
      try {
        const r = await fetch(`${url}/api/health`, { headers, signal: AbortSignal.timeout(1500) });
        if (r.status === 200) {
          const j = await r.json().catch(() => ({}));
          if (j && j.ok) return true;
        }
      } catch { /* not ready */ }
      await sleep(100);
    }
    throw new Error(`board health timeout (${kind}) ${stderrTail.slice(-200)}`);
  }

  async function up() {
    if (kind === 'solo') {
      solo = await startSoloBoard({ stateDir: dir, host: '127.0.0.1', port: 0, token, ...soloOpts });
      baseUrl = solo.url;
      return;
    }
    fs.mkdirSync(dir, { recursive: true });
    const port = await freePort();
    const childEnv = {
      ...process.env,
      GP_BOARD_TOKENS: token,
      PYTHONIOENCODING: 'utf-8',
      GP_BOARD_ALLOW_LEGACY_WORKERS: '1',
      ...env,
    };
    if (!Object.prototype.hasOwnProperty.call(env, 'GP_BOARD_MIN_WORKER_PROTOCOL')) delete childEnv.GP_BOARD_MIN_WORKER_PROTOCOL;
    proc = spawn(py.cmd, [...py.args, PY_BOARD, '--bind', '127.0.0.1', '--port', String(port), '--state', stateFile], {
      env: childEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    stderrTail = '';
    proc.stderr.on('data', (chunk) => { stderrTail = (`${stderrTail}${chunk}`).slice(-1500); });
    baseUrl = `http://127.0.0.1:${port}`;
    try {
      await waitHealth(baseUrl);
    } catch (err) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      proc = null;
      throw new Error(`${err.message} ${String(stderrTail).split(token).join('<redacted>').slice(-300)}`);
    }
  }

  async function down() {
    if (solo) {
      const s = solo;
      solo = null;
      await s.close();
    }
    if (proc) {
      const p = proc;
      proc = null;
      if (p.exitCode === null) {
        const exited = new Promise((resolve) => p.once('exit', resolve));
        try { p.kill(); } catch { /* ignore */ }
        await Promise.race([exited, sleep(3000)]);
        if (p.exitCode === null) {
          try { p.kill('SIGKILL'); } catch { /* ignore */ }
          await Promise.race([exited, sleep(2000)]);
        }
      }
    }
  }

  return {
    kind,
    stateFile,
    get baseUrl() { return baseUrl; },
    token,
    up,
    down,
    async call(method, apiPath, body) {
      if (kind === 'solo' && String(method).toUpperCase() === 'POST' && apiPath === '/api/create' && body && body.machine) {
        await httpJson(baseUrl, token, 'POST', '/api/seen', { machine: body.machine }, 8000);
      }
      return httpJson(baseUrl, token, method, apiPath, body, 8000);
    },
    async post(action, body) {
      // solo 板建单与 Host UI 共用建单核心：机器必须先在本板登记（caps/seen/claim），
      // 未登记的机器名会被拒绝。这里模拟真实部署中机器已报到。
      if (kind === 'solo' && action === 'create' && body && body.machine) {
        await httpJson(baseUrl, token, 'POST', '/api/seen', { machine: body.machine }, 8000);
      }
      return httpJson(baseUrl, token, 'POST', `/api/${action}`, body || {}, 8000);
    },
    async snapshot() { return httpJson(baseUrl, token, 'GET', '/api/board', undefined, 8000); },
    async task(taskId) { const s = await httpJson(baseUrl, token, 'GET', '/api/board', undefined, 8000); return pickTask(s.data, taskId); },
    async machine(machineId) { const s = await httpJson(baseUrl, token, 'GET', '/api/board', undefined, 8000); return pickMachine(s.data, machineId); },
  };
}

function isOk(r, status = 200) {
  return Boolean(r) && r.status === status && r.data && r.data.ok !== false;
}

function errCode(r) {
  const d = (r && r.data) || {};
  return String(d.code || d.error || '');
}

function mutateStateTask(stateFile, taskId, mutate) {
  const text = fs.readFileSync(stateFile, 'utf8');
  const state = JSON.parse(text);
  const tasks = state && state.tasks;
  let t = null;
  if (Array.isArray(tasks)) t = tasks.find((x) => x && (x.id === taskId || x.task_id === taskId));
  else if (tasks && typeof tasks === 'object') t = tasks[taskId] || Object.values(tasks).find((x) => x && (x.id === taskId || x.task_id === taskId));
  if (!t) throw new Error(`state task not found: ${taskId}`);
  mutate(t);
  fs.writeFileSync(stateFile, `${JSON.stringify(state)}\n`, 'utf8');
}

// ── A. 双板统一契约矩阵 ──────────────────────────────────────────────────────────────────
async function runBoardContract(driver, check) {
  const tag = driver.kind;
  const ck = (name, ok, detail = '') => check(`[${tag}] ${name}`, Boolean(ok), detail);
  await driver.up();
  try {
    const create = async (id, machine, extra = {}) => driver.post('create', {
      task_id: id, title: `smoke ${id}`, goal: 'echo smoke', machine, mode: 'exec', dispatch: 'auto', ...extra,
    });

    // T1 claim → epoch fencing → beat/mark 校验 → 幂等 → 旧 epoch 延迟写
    const t1 = `t1-${rid(4)}`;
    let r = await create(t1, 'worker-a');
    ck('T1 create queued', isOk(r) && (await driver.task(t1))?.status === 'queued', `create=${r.status} ${JSON.stringify(r.data).slice(0, 160)}`);
    const claim1 = await driver.post('claim', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', minutes: 10, note: 'worker:w1', protocol: WORKER_PROTOCOL });
    const e1 = Number(claim1.data && claim1.data.lease_epoch);
    ck('T1 claim 发放单调 lease_epoch 并标记 fenced 协议', isOk(claim1) && Number.isInteger(e1) && e1 >= 1 && claim1.data.fenced === true && Number(claim1.data.lease_protocol) === 2 && claim1.data.holder === 'inst-a1', `claim=${claim1.status} ${JSON.stringify(claim1.data).slice(0, 200)}`);

    const b1 = await driver.post('beat', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', minutes: 10, progress: 'working-1', lease_epoch: e1, protocol: WORKER_PROTOCOL });
    ck('T1 当前 epoch beat 成功', isOk(b1), `beat=${b1.status} ${JSON.stringify(b1.data).slice(0, 160)}`);
    const bStale = await driver.post('beat', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', minutes: 10, progress: 'stale-beat', lease_epoch: e1 - 1, protocol: WORKER_PROTOCOL });
    ck('T1 旧/错 epoch beat → 409 lease-epoch-stale', bStale.status === 409 && errCode(bStale) === 'lease-epoch-stale', `beat=${bStale.status} ${JSON.stringify(bStale.data).slice(0, 160)}`);
    const bMissing = await driver.post('beat', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', minutes: 10, progress: 'no-epoch' });
    ck('T1 fenced attempt 的 beat 缺 epoch → 409 lease-epoch-required', bMissing.status === 409 && errCode(bMissing) === 'lease-epoch-required', `beat=${bMissing.status} ${JSON.stringify(bMissing.data).slice(0, 160)}`);
    const mStale = await driver.post('mark', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'stale-delayed-mark', lease_epoch: e1 - 1, protocol: WORKER_PROTOCOL });
    ck('T1 旧 epoch 延迟 mark → 409 lease-epoch-stale', mStale.status === 409 && errCode(mStale) === 'lease-epoch-stale', `mark=${mStale.status} ${JSON.stringify(mStale.data).slice(0, 160)}`);
    let taskNow = await driver.task(t1);
    ck('T1 被拒的延迟 mark 不改状态（仍 claimed/running 且无 done note）', taskNow && ['claimed', 'running'].includes(taskNow.status) && !String(taskNow.note || '').includes('stale-delayed-mark'), JSON.stringify(taskNow || {}).slice(0, 200));
    const mMissing = await driver.post('mark', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'missing-epoch' });
    ck('T1 fenced attempt 的 mark 缺 epoch → 409 lease-epoch-required', mMissing.status === 409 && errCode(mMissing) === 'lease-epoch-required', `mark=${mMissing.status} ${JSON.stringify(mMissing.data).slice(0, 160)}`);
    const mDone = await driver.post('mark', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'finished-once', lease_epoch: e1, protocol: WORKER_PROTOCOL });
    taskNow = await driver.task(t1);
    ck('T1 当前 epoch mark done 成功并落终态', isOk(mDone) && taskNow?.status === 'done' && !mDone.data.idempotent, `mark=${mDone.status} ${JSON.stringify(mDone.data).slice(0, 160)} task=${taskNow?.status}`);
    const mAgain = await driver.post('mark', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', status: 'done', note: 'finished-once', lease_epoch: e1, protocol: WORKER_PROTOCOL });
    ck('T1 重复同 epoch 同终态 mark 幂等返回成功', isOk(mAgain) && mAgain.data.idempotent === true, `mark=${mAgain.status} ${JSON.stringify(mAgain.data).slice(0, 160)}`);
    const mAfter = await driver.post('mark', { task_id: t1, machine: 'worker-a', holder: 'inst-a1', status: 'failed', note: 'late-after-terminal', lease_epoch: e1 - 1, protocol: WORKER_PROTOCOL });
    taskNow = await driver.task(t1);
    ck('T1 终态后旧 epoch 延迟写仍 409 且不覆盖 done', mAfter.status === 409 && errCode(mAfter) === 'lease-epoch-stale' && taskNow?.status === 'done', `mark=${mAfter.status} ${errCode(mAfter)} task=${taskNow?.status}`);

    // T2 attach 轮换 epoch，旧持有者失效
    const t2 = `t2-${rid(4)}`;
    await create(t2, 'worker-b');
    const c2 = await driver.post('claim', { task_id: t2, machine: 'worker-b', holder: 'inst-b1', minutes: 10, protocol: WORKER_PROTOCOL });
    const e2a = Number(c2.data && c2.data.lease_epoch);
    const att = await driver.post('attach', { task_id: t2, remote_id: 'remote-neutral-1' });
    const e2b = Number(att.data && att.data.lease_epoch);
    let t2Now = await driver.task(t2);
    ck('T2 attach 递增轮换 lease_epoch 并转 fenced running（保留 remote_id 绑定）', isOk(att) && e2b > e2a && att.data.fenced === true && Number(att.data.lease_protocol) === 2 && t2Now?.status === 'running' && !String(t2Now?.holder || '') && t2Now?.remote_id === 'remote-neutral-1', `attach=${att.status} e=${e2a}->${e2b} ${JSON.stringify(att.data).slice(0, 160)}`);
    const lateAttachMark = await driver.post('mark', { task_id: t2, machine: 'worker-b', holder: 'inst-b1', status: 'done', note: 'old-holder-late', lease_epoch: e2a, protocol: WORKER_PROTOCOL });
    t2Now = await driver.task(t2);
    ck('T2 旧持有者旧 epoch 延迟 mark 被拒且不改 running/remote_id', lateAttachMark.status === 409 && errCode(lateAttachMark) === 'lease-epoch-stale' && t2Now?.status === 'running' && t2Now?.remote_id === 'remote-neutral-1' && !String(t2Now?.note || '').includes('old-holder-late'), `mark=${lateAttachMark.status} ${errCode(lateAttachMark)} task=${t2Now?.status}`);
    const attStaleBeat = await driver.post('beat', { task_id: t2, machine: 'worker-b', holder: 'inst-b1', minutes: 10, progress: 'old-beat', lease_epoch: e2a, protocol: WORKER_PROTOCOL });
    ck('T2 attach 后旧 epoch beat → 409（lease-epoch-stale）', attStaleBeat.status === 409 && errCode(attStaleBeat) === 'lease-epoch-stale', `beat=${attStaleBeat.status} ${JSON.stringify(attStaleBeat.data).slice(0, 160)}`);
    const attBeat = await driver.post('beat', { task_id: t2, machine: 'worker-b', minutes: 10, progress: 'new-attempt-beat', lease_epoch: e2b, protocol: WORKER_PROTOCOL });
    ck('T2 attach 后新 epoch beat 成功', isOk(attBeat), `beat=${attBeat.status} ${JSON.stringify(attBeat.data).slice(0, 160)}`);
    const attDone = await driver.post('mark', { task_id: t2, machine: 'worker-b', status: 'done', note: 'new-attempt-done', lease_epoch: e2b, protocol: WORKER_PROTOCOL });
    t2Now = await driver.task(t2);
    ck('T2 新 epoch mark done 成功且保留 remote_id 绑定', isOk(attDone) && t2Now?.status === 'done' && t2Now?.remote_id === 'remote-neutral-1', `mark=${attDone.status} ${JSON.stringify(attDone.data).slice(0, 160)}`);
    const lateAgain = await driver.post('mark', { task_id: t2, machine: 'worker-b', holder: 'inst-b1', status: 'failed', note: 'old-holder-late-2', lease_epoch: e2a, protocol: WORKER_PROTOCOL });
    ck('T2 终态后旧持有者仍被 fence（409 lease-epoch-stale）', lateAgain.status === 409 && errCode(lateAgain) === 'lease-epoch-stale', `mark=${lateAgain.status} ${errCode(lateAgain)}`);

    // T3 活跃占位拒绝他人 claim；释放/再认领轮换 epoch
    const t3 = `t3-${rid(4)}`;
    await create(t3, 'worker-c');
    const c3a = await driver.post('claim', { task_id: t3, machine: 'worker-c', holder: 'inst-c1', minutes: 10, protocol: WORKER_PROTOCOL });
    const e3a = Number(c3a.data && c3a.data.lease_epoch);
    const c3dup = await driver.post('claim', { task_id: t3, machine: 'worker-c', holder: 'inst-c-other', minutes: 10, protocol: WORKER_PROTOCOL });
    ck('T3 活跃任务被其他 holder claim → 409', c3dup.status === 409, `claim=${c3dup.status} ${JSON.stringify(c3dup.data).slice(0, 140)}`);
    const rel = await driver.post('release', { task_id: t3, machine: 'worker-c', holder: 'inst-c1', status: 'queued', lease_epoch: e3a, protocol: WORKER_PROTOCOL });
    ck('T3 当前 epoch release 回队列成功', isOk(rel), `release=${rel.status} ${JSON.stringify(rel.data).slice(0, 160)}`);
    const c3b = await driver.post('claim', { task_id: t3, machine: 'worker-c', holder: 'inst-c2', minutes: 10, protocol: WORKER_PROTOCOL });
    const e3b = Number(c3b.data && c3b.data.lease_epoch);
    ck('T3 重新 claim 发放更大 epoch', isOk(c3b) && e3b > e3a, `claim=${c3b.status} e=${e3a}->${e3b}`);
    const oldRel = await driver.post('release', { task_id: t3, machine: 'worker-c', holder: 'inst-c1', status: 'done', lease_epoch: e3a, protocol: WORKER_PROTOCOL });
    const oldMark = await driver.post('mark', { task_id: t3, machine: 'worker-c', holder: 'inst-c1', status: 'done', note: 'old-attempt-c', lease_epoch: e3a, protocol: WORKER_PROTOCOL });
    const t3Now = await driver.task(t3);
    ck('T3 旧 attempt 的 release/mark 都被 fence（409 lease-epoch-stale）且状态未变', oldRel.status === 409 && errCode(oldRel) === 'lease-epoch-stale' && oldMark.status === 409 && errCode(oldMark) === 'lease-epoch-stale' && ['claimed', 'running'].includes(t3Now?.status) && t3Now?.holder === 'inst-c2', `rel=${oldRel.status}/${errCode(oldRel)} mark=${oldMark.status}/${errCode(oldMark)} task=${t3Now?.status}/${t3Now?.holder}`);
    const c3done = await driver.post('mark', { task_id: t3, machine: 'worker-c', holder: 'inst-c2', status: 'done', note: 'new-attempt-c', lease_epoch: e3b, protocol: WORKER_PROTOCOL });
    ck('T3 新 attempt 正常交付', isOk(c3done) && (await driver.task(t3))?.status === 'done', `mark=${c3done.status}`);

    // T4 旧协议 Worker：默认兼容（holder-scoped，无 fencing 保护）+ caps 上报可见 + attach 后被 fence
    const t4 = `t4-${rid(4)}`;
    await create(t4, 'worker-legacy');
    const capsOld = await driver.post('caps', { machine: 'worker-legacy', caps: { protocol: 1, fencing: false, alias: 'Legacy-One' } });
    const mOld = await driver.machine('worker-legacy');
    ck('T4 旧协议 caps 上报被记录（protocol<2，doctor 可识别）', isOk(capsOld) && Number(mOld?.caps?.protocol) === 1 && mOld?.caps?.fencing !== true, `caps=${capsOld.status} machine=${JSON.stringify(mOld || {}).slice(0, 180)}`);
    const c4 = await driver.post('claim', { task_id: t4, machine: 'worker-legacy', holder: 'legacy/1', minutes: 10 });
    const e4 = Number(c4.data && c4.data.lease_epoch);
    ck('T4 默认配置不拒旧版 claim（旧 Worker 可平滑混跑）', isOk(c4) && Number.isInteger(e4) && c4.data.fenced === false && Number(c4.data.lease_protocol) === 0, `claim=${c4.status} ${JSON.stringify(c4.data).slice(0, 180)}`);
    const legacyBeat = await driver.post('beat', { task_id: t4, machine: 'worker-legacy', holder: 'legacy/1', minutes: 10, progress: 'legacy-progress' });
    let t4Now = await driver.task(t4);
    ck('T4 旧协议 beat 不带 epoch 按 holder-scoped 兼容成功', isOk(legacyBeat) && String(t4Now?.progress || '').includes('legacy-progress'), `beat=${legacyBeat.status} ${JSON.stringify(legacyBeat.data).slice(0, 140)}`);
    const legacyMark = await driver.post('mark', { task_id: t4, machine: 'worker-legacy', holder: 'legacy/1', status: 'done', note: 'should-not-land' , lease_epoch: 0 });
    // 说明：旧协议任务未被 fence 时不带 epoch 的 mark 才走 holder-scoped；带任意 lease_epoch 走强校验（0 != e4）。
    ck('T4 旧协议任务带过期 epoch（0）写入被拒', e4 >= 1 && legacyMark.status === 409 && errCode(legacyMark) === 'lease-epoch-stale', `mark=${legacyMark.status} ${JSON.stringify(legacyMark.data).slice(0, 140)}`);
    const legacyWrongHolder = await driver.post('mark', { task_id: t4, machine: 'worker-legacy', holder: 'legacy/intruder', status: 'done', note: 'wrong-holder' });
    ck('T4 旧协议任务不带 epoch 时仍按 holder 校验（错 holder 被拒）', legacyWrongHolder.status === 409 && (await driver.task(t4))?.status !== 'done', `mark=${legacyWrongHolder.status} ${JSON.stringify(legacyWrongHolder.data).slice(0, 140)}`);
    const att4 = await driver.post('attach', { task_id: t4, remote_id: 'remote-neutral-legacy' });
    const e4b = Number(att4.data && att4.data.lease_epoch);
    t4Now = await driver.task(t4);
    ck('T4 旧协议任务被新 attempt attach 接管（轮换 epoch 并升级 fenced）', isOk(att4) && e4b > e4 && att4.data.fenced === true && t4Now?.status === 'running', `attach=${att4.status} e=${e4}->${e4b} ${JSON.stringify(att4.data).slice(0, 140)}`);
    const legacyLate = await driver.post('mark', { task_id: t4, machine: 'worker-legacy', holder: 'legacy/1', status: 'done', note: 'late-legacy-done' });
    t4Now = await driver.task(t4);
    ck('T4 attach 后旧 Worker 无 epoch 延迟 mark 被拒（lease-epoch-required）且不改状态', legacyLate.status === 409 && errCode(legacyLate) === 'lease-epoch-required' && t4Now?.status === 'running' && !String(t4Now?.note || '').includes('late-legacy-done'), `mark=${legacyLate.status} ${JSON.stringify(legacyLate.data).slice(0, 140)} task=${t4Now?.status}`);
    const legacyLate2 = await driver.post('beat', { task_id: t4, machine: 'worker-legacy', holder: 'legacy/1', minutes: 10, progress: 'late-legacy-beat' });
    ck('T4 attach 后旧 Worker 心跳被拒（409 lease-epoch-required）', legacyLate2.status === 409 && errCode(legacyLate2) === 'lease-epoch-required', `beat=${legacyLate2.status} ${errCode(legacyLate2)}`);
    const att4Done = await driver.post('mark', { task_id: t4, machine: 'worker-legacy', status: 'done', note: 'attach-holder-done', lease_epoch: e4b, protocol: WORKER_PROTOCOL });
    ck('T4 接管后的新 epoch 持有者可正常交付', isOk(att4Done) && (await driver.task(t4))?.status === 'done', `mark=${att4Done.status} ${JSON.stringify(att4Done.data).slice(0, 140)}`);

    // T5 双调度器 take/untake 竞争 + attach 绑定 + 旧 taker 延迟写被拒 + remote_id 全程保留
    const t5 = `t5-${rid(4)}`;
    await create(t5, 'worker-d');
    const [takeA, takeB] = await Promise.all([
      driver.post('take', { task_id: t5, machine: 'sched-a', holder: 'sched-a/1', minutes: 5 }),
      driver.post('take', { task_id: t5, machine: 'sched-b', holder: 'sched-b/1', minutes: 5 }),
    ]);
    const takeWins = [takeA, takeB].filter((x) => isOk(x));
    const takeConflicts = [takeA, takeB].filter((x) => x.status === 409);
    const winner = isOk(takeA) ? { machine: 'sched-a', holder: 'sched-a/1', res: takeA } : { machine: 'sched-b', holder: 'sched-b/1', res: takeB };
    const loser = isOk(takeA) ? { machine: 'sched-b', holder: 'sched-b/1' } : { machine: 'sched-a', holder: 'sched-a/1' };
    const e5a = Number(winner.res.data && winner.res.data.lease_epoch);
    ck('T5 双调度器并发 take 只有一个赢得占位（另一个 409）', takeWins.length === 1 && takeConflicts.length === 1 && Number.isInteger(e5a) && e5a >= 1, `takeA=${takeA.status} takeB=${takeB.status}`);
    const sameHostDup = await driver.post('take', { task_id: t5, machine: winner.machine, holder: `${winner.machine}/2`, minutes: 5 });
    ck('T5 同机第二调度器实例重入 take 被拒（409，防双派）', sameHostDup.status === 409, `dup=${sameHostDup.status} ${JSON.stringify(sameHostDup.data).slice(0, 140)}`);
    const badUntake = await driver.post('untake', { task_id: t5, machine: winner.machine, holder: `${winner.machine}/2`, note: 'wrong-holder' });
    const goodUntake = await driver.post('untake', { task_id: t5, machine: winner.machine, holder: winner.holder, note: 'requeue-for-loser' });
    ck('T5 untake 仅允许原 holder 退回队列（错 holder 409）', badUntake.status === 409 && isOk(goodUntake) && (await driver.task(t5))?.status === 'queued', `bad=${badUntake.status} good=${goodUntake.status}`);
    const take2 = await driver.post('take', { task_id: t5, machine: loser.machine, holder: loser.holder, minutes: 5 });
    const e5b = Number(take2.data && take2.data.lease_epoch);
    const att5 = await driver.post('attach', { task_id: t5, remote_id: 'rem-sched-bind-1' });
    const e5c = Number(att5.data && att5.data.lease_epoch);
    let t5Now = await driver.task(t5);
    ck('T5 第二调度器接手并 attach 绑定 remote_id（epoch 递增且进入 fenced running）', isOk(take2) && e5b > e5a && isOk(att5) && e5c > e5b && att5.data.fenced === true && t5Now?.status === 'running' && t5Now?.remote_id === 'rem-sched-bind-1', `e=${e5a}->${e5b}->${e5c} task=${t5Now?.status}/${t5Now?.remote_id}`);
    const staleTakerMark = await driver.post('mark', { task_id: t5, machine: 'worker-d', holder: winner.holder, status: 'done', note: 'stale-taker-late', lease_epoch: e5a, protocol: WORKER_PROTOCOL });
    t5Now = await driver.task(t5);
    ck('T5 旧调度器延迟 mark 被拒（409 lease-epoch-stale）且 remote_id 绑定保留', staleTakerMark.status === 409 && errCode(staleTakerMark) === 'lease-epoch-stale' && t5Now?.status === 'running' && t5Now?.remote_id === 'rem-sched-bind-1', `mark=${staleTakerMark.status}/${errCode(staleTakerMark)} remote_id=${t5Now?.remote_id}`);
    const t5Done = await driver.post('mark', { task_id: t5, machine: 'worker-d', status: 'done', note: 'sched-b-done', lease_epoch: e5c, protocol: WORKER_PROTOCOL });
    t5Now = await driver.task(t5);
    ck('T5 当前 epoch 交付 done 后 remote_id 绑定不丢失', isOk(t5Done) && t5Now?.status === 'done' && t5Now?.remote_id === 'rem-sched-bind-1', `mark=${t5Done.status} status=${t5Now?.status} remote_id=${t5Now?.remote_id}`);
  } finally {
    await driver.down();
  }
}

// ── A2. 严格模式（allowLegacyWorkers=false / minWorkerProtocol=2） ────────────────────────
async function runStrictContract(driver, check) {
  const tag = driver.kind;
  const ck = (name, ok, detail = '') => check(`[${tag}] ${name}`, Boolean(ok), detail);
  await driver.up();
  try {
    const id = `strict-${rid(4)}`;
    const created = await driver.post('create', { task_id: id, title: 'strict', goal: 'echo smoke', machine: 'worker-new', mode: 'exec', dispatch: 'auto' });
    ck('S1 create', isOk(created), `create=${created.status}`);
    const legacy = await driver.post('claim', { task_id: id, machine: 'worker-new', holder: 'legacy/1', minutes: 10 });
    const tNow = await driver.task(id);
    ck('S2 严格模式：旧协议（无 protocol）claim → 409 legacy-worker-disabled 且任务仍 queued', legacy.status === 409 && errCode(legacy) === 'legacy-worker-disabled' && tNow?.status === 'queued', `claim=${legacy.status} ${JSON.stringify(legacy.data).slice(0, 180)} task=${tNow?.status}`);
    const v1 = await driver.post('claim', { task_id: id, machine: 'worker-new', holder: 'proto1/1', minutes: 10, protocol: 1 });
    ck('S3 严格模式：protocol=1 显式旧协议同样被拒', v1.status === 409 && errCode(v1) === 'legacy-worker-disabled' && (await driver.task(id))?.status === 'queued', `claim=${v1.status} ${JSON.stringify(v1.data).slice(0, 160)}`);
    const good = await driver.post('claim', { task_id: id, machine: 'worker-new', holder: 'neww/1', minutes: 10, protocol: WORKER_PROTOCOL });
    ck('S4 严格模式：新协议 Worker claim 成功并 fenced', isOk(good) && good.data.fenced === true && Number.isInteger(good.data.lease_epoch) && good.data.lease_epoch >= 1, `claim=${good.status} ${JSON.stringify(good.data).slice(0, 160)}`);
  } finally {
    await driver.down();
  }
}

// ── A3. 旧状态文件迁移 + 过期 attempt 接管 + 无 holder 写入不得覆盖新 attempt ─────────────
async function runMigrationContract(driver, check) {
  const tag = driver.kind;
  const ck = (name, ok, detail = '') => check(`[${tag}] ${name}`, Boolean(ok), detail);
  const id = `mig-${rid(4)}`;
  await driver.up();
  try {
    const c = await driver.post('create', { task_id: id, title: 'mig', goal: 'echo smoke', machine: 'worker-old', mode: 'exec', dispatch: 'auto' });
    ck('M1 create', isOk(c), `create=${c.status}`);
    const oldClaim = await driver.post('claim', { task_id: id, machine: 'worker-old', holder: 'old/1', minutes: 10 });
    ck('M2 旧协议 claim 初始成功', isOk(oldClaim) && oldClaim.data.fenced === false && Number(oldClaim.data.lease_epoch) >= 0, `claim=${oldClaim.status} ${JSON.stringify(oldClaim.data).slice(0, 160)}`);
  } finally {
    await driver.down();
  }
  // 离线修改持久化状态：模拟升级前写入的旧状态（缺 lease_epoch/lease_protocol）且租约早已过期。
  mutateStateTask(driver.stateFile, id, (t) => {
    const past = nowSec() - 200000;
    t.status = 'running';
    if ('lease_until' in t || t.status) t.lease_until = past;
    t.claimed_at = past - 10;
    delete t.lease_epoch;
    delete t.lease_protocol;
  });
  await driver.up();
  try {
    const before = await driver.task(id);
    ck('M3 缺 fencing 字段的旧状态文件可正常加载（迁移 0/1，不破坏数据）', Boolean(before) && before.status === 'stale', `task=${JSON.stringify(before || {}).slice(0, 180)}`);
    const newClaim = await driver.post('claim', { task_id: id, machine: 'worker-new', holder: 'new/1', minutes: 10, protocol: WORKER_PROTOCOL });
    const eNew = Number(newClaim.data && newClaim.data.lease_epoch);
    ck('M4 过期旧 attempt 被新协议 Worker 接管：epoch 从迁移值递增并进入 fenced', isOk(newClaim) && Number.isInteger(eNew) && eNew >= 1 && newClaim.data.fenced === true && newClaim.data.holder === 'new/1', `claim=${newClaim.status} ${JSON.stringify(newClaim.data).slice(0, 180)}`);
    const staleOld = await driver.post('mark', { task_id: id, machine: 'worker-old', holder: 'old/1', status: 'done', note: 'old-stale-mark', lease_epoch: 0 });
    ck('M5 旧 attempt 以迁移 epoch(0) 延迟 mark → 409 lease-epoch-stale', staleOld.status === 409 && errCode(staleOld) === 'lease-epoch-stale', `mark=${staleOld.status} ${JSON.stringify(staleOld.data).slice(0, 160)}`);
    const holderless = await driver.post('mark', { task_id: id, status: 'blocked', note: 'stale-reaper-no-holder' });
    const holderless2 = await driver.post('release', { task_id: id, status: 'blocked', note: 'stale-reaper-no-holder' });
    const after = await driver.task(id);
    ck('M6 无 holder 的过期回收/延迟写（mark/release 不带 epoch）不得覆盖新 attempt', holderless.status === 409 && errCode(holderless) === 'lease-epoch-required' && holderless2.status === 409 && errCode(holderless2) === 'lease-epoch-required' && ['claimed', 'running'].includes(after?.status) && after?.holder === 'new/1', `mark=${holderless.status}/${errCode(holderless)} release=${holderless2.status}/${errCode(holderless2)} task=${after?.status}/${after?.holder}`);
    const newDone = await driver.post('mark', { task_id: id, machine: 'worker-new', holder: 'new/1', status: 'done', note: 'new-owner-done', lease_epoch: eNew, protocol: WORKER_PROTOCOL });
    const finalTask = await driver.task(id);
    ck('M7 新 attempt 正常交付 done', isOk(newDone) && finalTask?.status === 'done', `mark=${newDone.status} ${JSON.stringify(newDone.data).slice(0, 140)} task=${finalTask?.status}`);
  } finally {
    await driver.down();
  }
}

// ── B. 内置 Worker 一体化故障矩阵 ────────────────────────────────────────────────────────
function makeWorker({ machine, workerId, stateDir, boardUrl, token, executeTask, wrap, configExtra = {}, randomId, log = QUIET_LOG }) {
  const base = createBoardClient({ baseUrl: boardUrl, token, timeoutMs: 5000 });
  const board = wrap ? wrap(base) : base;
  const config = {
    machine,
    workerId,
    workerMode: 'on',
    stateDir,
    maxConcurrent: 1,
    pollMs: 200,
    beatMs: 20000,
    leaseMinutes: 1,
    outboxBackoffMs: 200,
    outboxMaxBackoffMs: 400,
    journalCleanupMs: 60000,
    token,
    ...configExtra,
  };
  return createWorker({ config, board, executeTask, log, randomId });
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function createTaskBody(id, machine, mode = 'exec') {
  return { task_id: id, title: `fault ${id}`, goal: 'echo neutral-smoke', machine, mode, dispatch: 'auto' };
}

async function runWorkerMatrix(driver, check, { tmpRoot, py }) {
  await driver.up();
  const createdWorkers = [];
  const mk = (opts) => { const w = makeWorker({ boardUrl: driver.baseUrl, token: driver.token, ...opts }); createdWorkers.push(w); return w; };
  try {
    // W1 双 Worker 抢占：同一 machine 上两个 workerId 隔离 journal，并发 tick 只有一个执行
    {
      const id = `w1-${rid(4)}`;
      await driver.post('create', createTaskBody(id, 'worker-1'));
      const stateDir = path.join(tmpRoot, 'w1-state');
      const started = deferred();
      const release = deferred();
      const executions = { w1: 0, w2: 0 };
      const stub = (who) => async () => {
        executions[who] += 1;
        started.resolve(who);
        await release.promise;
        return { status: 'done', note: `done by ${who}` };
      };
      const w1 = mk({ machine: 'worker-1', workerId: 'w1', stateDir, executeTask: stub('w1') });
      const w2 = mk({ machine: 'worker-1', workerId: 'w2', stateDir, executeTask: stub('w2') });
      try {
        const [r1, r2] = await Promise.all([w1.tick(), w2.tick()]);
        const claimedIds = [...(r1.claimed || []), ...(r2.claimed || [])];
        const winner = await Promise.race([started.promise, sleep(3000).then(() => null)]);
        check('[worker] W1 双 Worker 并发抢占只有一个赢得 claim', claimedIds.length === 1 && claimedIds[0] === id && winner !== null, `r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)} winner=${winner}`);
        check('[worker] W1 两个 Worker 的 journal 文件按 machine+workerId 隔离', Boolean(w1.journal && w2.journal) && w1.journal.file !== w2.journal.file && fs.existsSync(path.dirname(w1.journal.file)), `${w1.journal?.file} vs ${w2.journal?.file}`);
        release.resolve();
        await Promise.all([w1.waitForIdle({ timeoutMs: 6000 }), w2.waitForIdle({ timeoutMs: 6000 })]);
        const doneTask = await driver.task(id);
        check('[worker] W1 仅执行一次并成功交付 done，两份 journal 清空', doneTask?.status === 'done' && executions.w1 + executions.w2 === 1 && w1.journal.listClaims().length === 0 && w2.journal.listClaims().length === 0 && w1.journal.listOutbox().length === 0 && w2.journal.listOutbox().length === 0, `task=${doneTask?.status} exec=${JSON.stringify(executions)}`);
      } finally {
        release.resolve();
        await w1.stop().catch(() => {});
        await w2.stop().catch(() => {});
      }
    }

    // W2 claim 响应丢失后对账恢复：板端已记在本实例名下 → 不白等租约
    {
      const id = `w2-${rid(4)}`;
      await driver.post('create', createTaskBody(id, 'worker-2'));
      let lost = false;
      let executions = 0;
      const w = mk({
        machine: 'worker-2', workerId: 'w2', stateDir: path.join(tmpRoot, 'w2-state'),
        executeTask: async () => { executions += 1; return { status: 'done', note: 'done after response lost' }; },
        wrap: (base) => Object.assign(Object.create(base), {
          async claim(p) {
            const res = await base.claim(p);
            if (!lost && res && res.ok) { lost = true; return { ok: false, status: 0, network: true, error: 'simulated-response-lost' }; }
            return res;
          },
        }),
      });
      try {
        const r = await w.tick();
        await w.waitForIdle({ timeoutMs: 6000 });
        const st = w.status();
        const doneTask = await driver.task(id);
        check('[worker] W2 claim 响应丢失：对账发现板端已由本实例持有并立即恢复执行', lost && (r.claimed || []).includes(id) && st.stats.claimsRecovered >= 1 && executions === 1 && doneTask?.status === 'done', `tick=${JSON.stringify(r)} stats=${JSON.stringify(st.stats)} exec=${executions} task=${doneTask?.status}`);
        check('[worker] W2 终态确认后 journal claims/outbox 清空', w.journal.listClaims().length === 0 && w.journal.listOutbox().length === 0, `claims=${JSON.stringify(w.journal.listClaims())} outbox=${JSON.stringify(w.journal.listOutbox())}`);
      } finally {
        await w.stop().catch(() => {});
      }
    }

    // W3 心跳 409（epoch 过期/被 attach 接管）：立即中止本地执行，不重试旧 epoch 的永久拒绝回写
    {
      const id = `w3-${rid(4)}`;
      await driver.post('create', createTaskBody(id, 'worker-3'));
      const started = deferred();
      let abortedByFence = false;
      let executions = 0;
      const w = mk({
        machine: 'worker-3', workerId: 'w3', stateDir: path.join(tmpRoot, 'w3-state'),
        configExtra: { beatMs: 1000, leaseMinutes: 1 },
        executeTask: async (task, { signal }) => {
          executions += 1;
          started.resolve();
          await new Promise((resolve) => {
            if (signal.aborted) { abortedByFence = true; resolve(); return; }
            signal.addEventListener('abort', () => { abortedByFence = true; resolve(); }, { once: true });
          });
          return { status: 'failed', note: 'aborted after fence' };
        },
      });
      try {
        await w.start();
        await Promise.race([started.promise, sleep(3000)]);
        // 模拟新 attempt 接管（attach 轮换 epoch）→ 下一次心跳必带旧 epoch → 409 lease-epoch-stale
        const att = await driver.post('attach', { task_id: id, remote_id: 'remote-neutral-w3' });
        const idle = await w.waitForIdle({ timeoutMs: 6000 });
        const st = w.status();
        const tNow = await driver.task(id);
        check('[worker] W3 attach 接管后旧 Worker 心跳被 409 拒绝并立即停止本地执行', isOk(att) && idle && abortedByFence && executions === 1 && st.stats.beats === 0, `attach=${att.status} aborted=${abortedByFence} exec=${executions} beats=${st.stats.beats} stats=${JSON.stringify(st.stats)}`);
        check('[worker] W3 被 fence 后的终态回写被板端永久拒绝：记诊断并清理 outbox/claim，不无限重放、不覆盖新 attempt', ['running', 'claimed'].includes(tNow?.status) && !tNow?.holder && w.journal.listOutbox().length === 0 && w.journal.listClaims().length === 0 && st.stats.outboxRejected >= 1, `task=${tNow?.status}/${tNow?.holder} outbox=${w.journal.listOutbox().length} claims=${w.journal.listClaims().length} rejected=${st.stats.outboxRejected}`);
      } finally {
        await w.stop().catch(() => {});
      }
    }

    // W4 断网 pending outbox 持久化 + 进程重启后补写
    {
      const id = `w4-${rid(4)}`;
      await driver.post('create', createTaskBody(id, 'worker-4'));
      const stateDir = path.join(tmpRoot, 'w4-state');
      let offline = true;
      let executions = 0;
      const wA = mk({
        machine: 'worker-4', workerId: 'w4', stateDir,
        executeTask: async () => { executions += 1; return { status: 'done', note: 'result persisted while offline' }; },
        wrap: (base) => Object.assign(Object.create(base), {
          async mark(p) {
            if (offline) return { ok: false, status: 0, network: true, error: 'simulated-offline' };
            return base.mark(p);
          },
        }),
      });
      let pendingOk = false;
      try {
        await wA.tick();
        await wA.waitForIdle({ timeoutMs: 8000 });
        const outbox = wA.journal.listOutbox();
        const st = wA.status();
        const tMid = await driver.task(id);
        const payloadFiles = fs.existsSync(wA.journal.payloadDir) ? fs.readdirSync(wA.journal.payloadDir) : [];
        pendingOk = ['claimed', 'running'].includes(tMid?.status) && outbox.length === 1 && outbox[0].taskId === id && outbox[0].status === 'done' && payloadFiles.length === 1 && st.journal.pending === 1 && Boolean(outbox[0].outcomeDigest);
        check('[worker] W4 板端不可达：结果先落持久 pending outbox（含 digest 与受限 payload）且任务未被假标 done', pendingOk, `task=${tMid?.status} outbox=${JSON.stringify(outbox).slice(0, 220)} files=${payloadFiles.length} st=${JSON.stringify(st.journal).slice(0, 200)}`);
        // 同一进程退避后再试：强制忽略 nextAttemptAt 走一次，仍离线 → 仍 pending 且 attempts 递增
        offline = false; // 下一次（重启后）可送达
      } finally {
        await wA.stop().catch(() => {});
      }
      offline = false;
      let executionsB = 0;
      const wB = mk({
        machine: 'worker-4', workerId: 'w4', stateDir,
        executeTask: async () => { executionsB += 1; return { status: 'done', note: 'should not run again' }; },
      });
      try {
        await wB.tick();
        await wB.waitForIdle({ timeoutMs: 6000 });
        // tick 的 flushOutbox 每轮一次；若第一次被退避挡住，下一次 tick 必然送达。
        for (let i = 0; i < 5 && wB.journal.listOutbox().length > 0; i += 1) { await sleep(260); await wB.tick(); }
        const doneTask = await driver.task(id);
        const stB = wB.status();
        const payloadLeft = fs.existsSync(wB.journal.payloadDir) ? fs.readdirSync(wB.journal.payloadDir).length : 0;
        check('[worker] W4 重启后新进程继续补写 pending outbox：板端确认 done 且不重复执行', pendingOk && doneTask?.status === 'done' && String(doneTask?.note || '').includes('result persisted while offline') && executions === 1 && executionsB === 0 && wB.journal.listOutbox().length === 0 && wB.journal.listClaims().length === 0 && payloadLeft === 0 && stB.stats.outboxAcked >= 1, `task=${doneTask?.status} note=${String(doneTask?.note || '').slice(0, 80)} execA=${executions} execB=${executionsB} outbox=${wB.journal.listOutbox().length} payloadLeft=${payloadLeft} acked=${stB.stats.outboxAcked}`);
      } finally {
        await wB.stop().catch(() => {});
      }
    }

    // W5 ACK 丢失 → 退避重试 → 板端同 epoch 幂等成功 → 清 payload；副作用只发生一次
    {
      const id = `w5-${rid(4)}`;
      await driver.post('create', createTaskBody(id, 'worker-5'));
      let ackLostOnce = false;
      let executions = 0;
      const w = mk({
        machine: 'worker-5', workerId: 'w5', stateDir: path.join(tmpRoot, 'w5-state'),
        executeTask: async () => { executions += 1; return { status: 'done', note: 'idempotent delivery' }; },
        wrap: (base) => Object.assign(Object.create(base), {
          async mark(p) {
            const res = await base.mark(p);
            if (!ackLostOnce && p && p.status === 'done' && res && res.ok) {
              ackLostOnce = true;
              return { ok: false, status: 0, network: true, error: 'simulated-ack-lost' };
            }
            return res;
          },
        }),
      });
      try {
        await w.tick();
        await w.waitForIdle({ timeoutMs: 8000 });
        const st = w.status();
        const doneTask = await driver.task(id);
        check('[worker] W5 ACK 丢失后重试拿到板端幂等确认：任务 done、outbox/claim 清空、执行只发生一次', ackLostOnce && doneTask?.status === 'done' && executions === 1 && st.stats.outboxAcked === 1 && st.stats.outboxRejected === 0 && w.journal.listOutbox().length === 0 && w.journal.listClaims().length === 0, `ackLost=${ackLostOnce} task=${doneTask?.status} exec=${executions} stats=${JSON.stringify(st.stats)} outbox=${w.journal.listOutbox().length}`);
      } finally {
        await w.stop().catch(() => {});
      }
    }

    // W6 进程崩溃后重启：phase=running 的 agent 结果未知 → 保守 blocked(agent-stale-unknown)，不自动重跑
    {
      const id = `w6-${rid(4)}`;
      await driver.post('create', createTaskBody(id, 'worker-6', 'agent'));
      const stateDir = path.join(tmpRoot, 'w6-state');
      const env = {
        ...process.env,
        DP_SMOKE_CHILD: JSON.stringify({ boardUrl: driver.baseUrl, token: driver.token, stateDir, taskId: id, machine: 'worker-6', workerId: 'w6' }),
      };
      const child = spawn(process.execPath, [THIS_FILE, '--crash-child'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let childErr = '';
      child.stderr.on('data', (c) => { childErr = (`${childErr}${c}`).slice(-400); });
      const ready = await new Promise((resolve) => {
        let out = '';
        const timer = setTimeout(() => resolve(false), 8000);
        child.stdout.on('data', (c) => {
          out += String(c);
          if (out.includes('READY')) { clearTimeout(timer); resolve(true); }
        });
        child.once('exit', () => { clearTimeout(timer); resolve(false); });
      });
      let claimsAtCrash = [];
      let taskAtCrash = null;
      if (ready) {
        await sleep(200);
        const probeJournal = createWorkerJournal({ stateDir, machine: 'worker-6', workerId: 'w6' });
        claimsAtCrash = probeJournal.listClaims();
        taskAtCrash = await driver.task(id);
        child.kill('SIGKILL');
      } else {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      const exited = await Promise.race([new Promise((r) => child.once('exit', () => r(true))), sleep(3000).then(() => false)]);
      check('[worker] W6 子进程真实执行中（phase=running 已落盘）被强杀', ready && exited && claimsAtCrash.length === 1 && claimsAtCrash[0].taskId === id && claimsAtCrash[0].phase === 'running' && Number.isInteger(claimsAtCrash[0].leaseEpoch) && ['claimed', 'running'].includes(taskAtCrash?.status), `ready=${ready} exited=${exited} claims=${JSON.stringify(claimsAtCrash)} task=${taskAtCrash?.status} childErr=${childErr.slice(-120)}`);

      let executionsAfter = 0;
      const wAfter = mk({
        machine: 'worker-6', workerId: 'w6', stateDir,
        executeTask: async () => { executionsAfter += 1; return { status: 'done', note: 'must not rerun' }; },
      });
      try {
        await wAfter.start();
        let tAfter = null;
        for (let i = 0; i < 40; i += 1) {
          tAfter = await driver.task(id);
          if (tAfter && ['blocked', 'done', 'failed'].includes(tAfter.status)) break;
          await sleep(150);
        }
        await wAfter.stop().catch(() => {});
        const st = wAfter.status();
        const note = String(tAfter?.note || '');
        check('[worker] W6 重启后保守标 blocked(agent-stale-unknown)，不自动重跑 agent（执行次数 0）', tAfter?.status === 'blocked' && note.includes('agent-stale-unknown') && executionsAfter === 0 && wAfter.journal.listOutbox().length === 0 && wAfter.journal.listClaims().length === 0, `task=${tAfter?.status} note=${note.slice(0, 160)} execAfter=${executionsAfter} outbox=${wAfter.journal.listOutbox().length} stats=${JSON.stringify(st.stats)}`);
      } finally {
        await wAfter.stop().catch(() => {});
      }
    }

    // W7 暂停/恢复（#8 暂停要真的停手）+ 暂停期间待补写 outbox 不被阻塞
    {
      const id1 = `w7a-${rid(4)}`;
      const id2 = `w7b-${rid(4)}`;
      await driver.post('create', createTaskBody(id1, 'worker-7'));
      await driver.post('create', createTaskBody(id2, 'worker-7'));
      const stateDir = path.join(tmpRoot, 'w7-state');
      let offline = false;
      let executions = 0;
      let started1;
      const p1Started = new Promise((r) => { started1 = r; });
      let release1;
      const p1Gate = new Promise((r) => { release1 = r; });
      const w = mk({
        machine: 'worker-7', workerId: 'w7', stateDir,
        wrap: (base) => Object.assign(Object.create(base), {
          async mark(p) {
            if (offline && p && p.status === 'done') return { ok: false, status: 0, network: true, error: 'simulated-offline-pause' };
            return base.mark(p);
          },
        }),
        executeTask: async (task) => {
          executions += 1;
          if (task.id === id1) {
            started1();
            await p1Gate;
            return { status: 'done', note: 'w7-first-done' };
          }
          return { status: 'done', note: 'w7-second-done' };
        },
      });
      try {
        const tick1 = w.tick();
        await p1Started;
        // 在第一个任务执行中触发暂停（dispatch-pause 对应的 drain）：不得认领第二个排队任务
        w.drain();
        await w.tick();
        const t2DuringPause = await driver.task(id2);
        check('[worker] W7 暂停（#8 drain）生效：暂停期间不认领新排队任务', w.status().mode === 'drain' && t2DuringPause?.status === 'queued' && executions === 1, `mode=${w.status().mode} t2=${t2DuringPause?.status} exec=${executions}`);
        // 断网释放 p1 → 终态落 pending outbox；随后恢复网络但保持暂停，验证 outbox 补写不被暂停阻塞
        offline = true;
        release1();
        await tick1;
        await w.waitForIdle({ timeoutMs: 6000 });
        const pendingWhileOffline = w.journal.listOutbox().length;
        offline = false;
        for (let i = 0; i < 15; i += 1) {
          await w.tick();
          await w.waitForIdle({ timeoutMs: 2000 });
          if (w.journal.listOutbox().length === 0) break;
          await sleep(100);
        }
        const t1AfterFlush = await driver.task(id1);
        const t2StillQueued = await driver.task(id2);
        check('[worker] W7 暂停期间已有 pending outbox 照常补写送达，且仍不认领新任务', pendingWhileOffline === 1 && t1AfterFlush?.status === 'done' && w.journal.listOutbox().length === 0 && t2StillQueued?.status === 'queued' && executions === 1, `pending=${pendingWhileOffline} t1=${t1AfterFlush?.status} outbox=${w.journal.listOutbox().length} t2=${t2StillQueued?.status} exec=${executions}`);
        // resume 后恢复认领第二个任务并交付
        w.resume();
        await w.tick();
        await w.waitForIdle({ timeoutMs: 6000 });
        const t2AfterResume = await driver.task(id2);
        check('[worker] W7 resume 后恢复认领并交付剩余排队任务', w.status().mode === 'on' && t2AfterResume?.status === 'done' && executions === 2, `mode=${w.status().mode} t2=${t2AfterResume?.status} exec=${executions}`);
      } finally {
        release1();
        await w.stop().catch(() => {});
      }
    }
  } finally {
    for (const w of createdWorkers) { try { await w.stop(); } catch { /* ignore */ } }
    await driver.down();
  }
}

// ── C. Journal / Outbox 本地行为（TTL、损坏、不可写降级、脱敏/容量） ────────────────────────
async function runJournalCases(tmpRoot, check, boardUrl, token) {
  // J1 元数据落盘 + TTL 清理 claim/outbox/孤儿 payload
  {
    let fakeNow = 1_000_000;
    const dir = path.join(tmpRoot, 'j1');
    const j = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w1', ttlMs: 1000, now: () => fakeNow });
    const rc = j.recordClaim({ taskId: 'task-a', attemptId: 'att-1', holder: 'w1/1-aa', leaseEpoch: 7, protocol: 2 });
    j.markClaimPhase('task-a', 'att-1', 'running');
    const c1 = j.getClaim('task-a');
    const enq = j.enqueueOutcome({ taskId: 'task-a', attemptId: 'att-1', holder: 'w1/1-aa', leaseEpoch: 7, protocol: 2, body: { status: 'done', note: 'ok' } });
    const meta = JSON.parse(fs.readFileSync(j.file, 'utf8'));
    check('[journal] J1 claim 元数据原子落盘（含 leaseEpoch/protocol/phase）且 outbox payload 单独成文件', rc.ok && c1 && c1.leaseEpoch === 7 && c1.protocol === 2 && c1.phase === 'running' && enq.ok && fs.existsSync(j.payloadDir) && fs.readdirSync(j.payloadDir).length === 1 && !JSON.stringify(meta).includes('ok'), `rc=${JSON.stringify(rc)} claim=${JSON.stringify(c1)} enq=${JSON.stringify(enq)}`);
    // 孤儿 payload：outbox 仍引用时不动；outbox 过期后 payload 一并清理并写诊断
    fakeNow += 2000;
    const cleaned = j.cleanupExpired();
    const diagCodes = j.status().diagnostics.map((d) => d.code);
    check('[journal] J1 TTL 过期清理 claim+outbox 与 payload，并记 claim-expired/outbox-expired 诊断', cleaned.ok && cleaned.removedClaims === 1 && cleaned.removedOutbox === 1 && cleaned.removedPayloads === 1 && fs.readdirSync(j.payloadDir).length === 0 && j.listClaims().length === 0 && j.listOutbox().length === 0 && diagCodes.includes('claim-expired') && diagCodes.includes('outbox-expired'), `cleaned=${JSON.stringify(cleaned)} diag=${JSON.stringify(diagCodes)}`);
    // 未确认的条目不会被 TTL 内清理
    const enq2 = j.enqueueOutcome({ taskId: 'task-b', attemptId: 'att-2', holder: 'w1/1-aa', leaseEpoch: 8, protocol: 2, body: { status: 'failed', note: 'x' } });
    fakeNow += 500;
    const cleaned2 = j.cleanupExpired();
    check('[journal] J1 TTL 内未到期 outbox 不被清理', enq2.ok && cleaned2.removedOutbox === 0 && j.listOutbox().length === 1, `cleaned2=${JSON.stringify(cleaned2)} outbox=${j.listOutbox().length}`);
  }

  // J2 payload 白名单（不存票据/凭据/goal）、容量裁剪、ACK/REJECT 清理
  {
    const dir = path.join(tmpRoot, 'j2');
    const j = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w2', maxPayloadBytes: 2048 });
    const enq = j.enqueueOutcome({
      taskId: 'task-p', attemptId: 'att-p', holder: 'w2/1-bb', leaseEpoch: 3, protocol: 2,
      maintTicket: 'ticket-should-not-persist', token: 'token-should-not-persist', goal: 'goal-should-not-persist',
      body: { status: 'done', note: `note ${'x'.repeat(4000)}`, maintTicket: 'ticket-in-body', token: 'token-in-body', artifact: 'artifact-neutral', result: { ok: true, reasons: ['looks fine'] } },
    });
    const entry = j.listOutbox()[0] || j.enqueueOutcome({ taskId: 'bad', attemptId: 'bad', holder: 'h', leaseEpoch: 1, protocol: 2, body: { status: 'done' } }).entry;
    const read = j.readOutboxPayload(entry);
    const payloadRaw = JSON.stringify(read.payload || {});
    const payloadBytes = fs.statSync(path.join(j.payloadDir, fs.readdirSync(j.payloadDir)[0])).size;
    check('[journal] J2 payload 只含白名单字段（不含票据/token/goal 原文）且按上限裁剪', enq.ok && read.ok && !payloadRaw.includes('ticket-should-not-persist') && !payloadRaw.includes('token-should-not-persist') && !payloadRaw.includes('goal-should-not-persist') && !payloadRaw.includes('ticket-in-body') && !payloadRaw.includes('token-in-body') && payloadBytes <= 2048 && read.payload.body.status === 'done' && typeof read.payload.attemptId === 'string', `ok=${read.ok} bytes=${payloadBytes} hasTicket=${payloadRaw.includes('ticket')} status=${read.payload?.body?.status}`);
    const ack = j.ackOutbox('task-p', 'att-p');
    const afterAck = { outbox: j.listOutbox().length, claims: j.listClaims().length, files: fs.readdirSync(j.payloadDir).length };
    check('[journal] J2 ACK 清理 outbox+claim+payload 文件，重复 ACK 幂等', ack.ok && afterAck.outbox === 0 && afterAck.claims === 0 && afterAck.files === 0 && j.ackOutbox('task-p', 'att-p').ok, JSON.stringify({ ack, afterAck }));
    j.enqueueOutcome({ taskId: 'task-r', attemptId: 'att-r', holder: 'w2/1-bb', leaseEpoch: 4, protocol: 2, body: { status: 'done', note: 'reject-me' } });
    const rej = j.rejectOutbox('task-r', 'att-r', 'lease-epoch-stale', 'fenced out');
    const diagCodes = j.status().diagnostics.map((d) => d.code);
    check('[journal] J2 永久拒绝（lease-epoch-stale）写诊断并删除 outbox+payload，不重放', rej.ok && j.listOutbox().length === 0 && fs.readdirSync(j.payloadDir).length === 0 && diagCodes.includes('lease-epoch-stale'), `rej=${JSON.stringify(rej)} diag=${JSON.stringify(diagCodes)}`);
    // payload 损坏：readOutboxPayload 必须报 corrupt，由 worker 清理并记诊断
    j.enqueueOutcome({ taskId: 'task-c', attemptId: 'att-c', holder: 'w2/1-bb', leaseEpoch: 5, protocol: 2, body: { status: 'done', note: 'corrupt-me' } });
    const file = path.join(j.payloadDir, fs.readdirSync(j.payloadDir)[0]);
    fs.writeFileSync(file, '{not-json', 'utf8');
    const ent = j.listOutbox()[0];
    const bad = j.readOutboxPayload(ent);
    check('[journal] J2 payload 损坏被识别（corrupt=true）而非静默当成功', bad.ok === false && bad.corrupt === true, JSON.stringify(bad).slice(0, 160));
    j.rejectOutbox('task-c', 'att-c', 'payload-corrupt', bad.error || 'corrupt');
    check('[journal] J2 损坏 payload 清理并留 payload-corrupt 诊断', j.listOutbox().length === 0 && fs.readdirSync(j.payloadDir).length === 0 && j.status().diagnostics.some((d) => d.code === 'payload-corrupt'), JSON.stringify(j.status().diagnostics.slice(-2)));
  }

  // J3 元数据文件损坏 → 隔离 ...corrupt-* 并 degraded 告警；之后可重建
  {
    const dir = path.join(tmpRoot, 'j3');
    const j = createWorkerJournal({ stateDir: dir, machine: 'm1', workerId: 'w3' });
    fs.writeFileSync(j.file, '{broken-json', 'utf8');
    const st0 = j.status();
    const corruptBackups = fs.readdirSync(path.dirname(j.file)).filter((n) => n.includes('.corrupt-'));
    const rec = j.recordClaim({ taskId: 'task-z', attemptId: 'att-z', holder: 'w3/1-cc', leaseEpoch: 1, protocol: 2 });
    const st1 = j.status();
    check('[journal] J3 损坏 journal 隔离为 .corrupt-* 并标 degraded/loadIssue，不崩；随后可重建', st0.degraded === true && Boolean(st0.loadIssue) && corruptBackups.length >= 1 && rec.ok && j.getClaim('task-z')?.attemptId === 'att-z' && fs.readFileSync(j.file, 'utf8').includes('task-z'), `st0=${JSON.stringify(st0).slice(0, 200)} backups=${corruptBackups.length} rec=${JSON.stringify(rec)}`);
    const _ = st1;
  }

  // J4 不可写（stateDir 指向普通文件）→ journal 操作显式报错；Worker 降级到内存仍把结果送达并暴露 degraded 告警
  {
    const badDir = path.join(tmpRoot, 'j4-not-a-dir');
    fs.writeFileSync(badDir, 'occupied', 'utf8');
    const jBad = createWorkerJournal({ stateDir: badDir, machine: 'm9', workerId: 'w9' });
    const rcBad = jBad.recordClaim({ taskId: 'x', attemptId: 'a', holder: 'h', leaseEpoch: 1, protocol: 2 });
    const warnLines = [];
    const captureLog = { debug() {}, info() {}, warn(msg) { warnLines.push(String(msg)); }, error(msg) { warnLines.push(String(msg)); } };
    const id = `wj-${rid(4)}`;
    await httpJson(boardUrl, token, 'POST', '/api/seen', { machine: 'worker-9' }, 8000);
    const created = await httpJson(boardUrl, token, 'POST', '/api/create', createTaskBody(id, 'worker-9'), 8000);
    let executions = 0;
    const w = makeWorker({
      machine: 'worker-9', workerId: 'w9', stateDir: badDir, boardUrl, token, log: captureLog,
      executeTask: async () => { executions += 1; return { status: 'done', note: 'degraded memory delivery' }; },
    });
    let st;
    let doneTask;
    try {
      await w.tick();
      await w.waitForIdle({ timeoutMs: 6000 });
      st = w.status();
      doneTask = await httpJson(boardUrl, token, 'GET', '/api/board', undefined, 8000).then((s) => pickTask(s.data, id));
    } finally {
      await w.stop().catch(() => {});
    }
    check('[journal] J4 journal 路径不可写：操作显式失败（不静默），Worker 记告警并降级内存队列把结果送达板端', rcBad.ok === false && /^journal-dir:/.test(String(rcBad.error || '')) && st.journal.degraded === true && warnLines.length > 0 && isOk(created) && executions === 1 && doneTask?.status === 'done' && String(doneTask?.note || '').includes('degraded memory delivery'), `rcBad=${JSON.stringify(rcBad)} degraded=${st?.journal?.degraded} lastError=${st?.journal?.lastError} warns=${warnLines.length} task=${doneTask?.status} exec=${executions}`);
  }

  // J5 同机不同 workerId 隔离文件；相同 workerId 共享（同一逻辑槽位）
  {
    const dir = path.join(tmpRoot, 'j5');
    const a = createWorkerJournal({ stateDir: dir, machine: 'same-host', workerId: 'slot-a' });
    const b = createWorkerJournal({ stateDir: dir, machine: 'same-host', workerId: 'slot-b' });
    const a2 = createWorkerJournal({ stateDir: dir, machine: 'same-host', workerId: 'slot-a' });
    check('[journal] J5 同机不同 workerId 使用不同 journal 文件（防两 Worker 抢写），同 workerId 重启用同一文件续账', a.file !== b.file && a.file === a2.file && path.dirname(a.file) === path.dirname(b.file), `${path.basename(a.file)} | ${path.basename(b.file)}`);
  }

  // J6 #9 复现：同一 stateDir 下多身份持久化文件按身份隔离、并发写入互不覆盖且重启重载完整保留
  {
    const dir = path.join(tmpRoot, 'j6-issue9');
    const jA1 = createWorkerJournal({ stateDir: dir, machine: 'host-a', workerId: 'slot-1' });
    const jA2 = createWorkerJournal({ stateDir: dir, machine: 'host-a', workerId: 'slot-2' });
    const jB1 = createWorkerJournal({ stateDir: dir, machine: 'host-b', workerId: 'slot-1' });
    const filesDistinct = new Set([jA1.file, jA2.file, jB1.file]).size === 3;
    const rA1 = jA1.enqueueOutcome({ taskId: 't-a1', attemptId: 'att-a1', holder: 'host-a/1', leaseEpoch: 1, protocol: 2, body: { status: 'done', note: 'from-a1' } });
    const rA2 = jA2.enqueueOutcome({ taskId: 't-a2', attemptId: 'att-a2', holder: 'host-a/2', leaseEpoch: 2, protocol: 2, body: { status: 'done', note: 'from-a2' } });
    const rB1 = jB1.enqueueOutcome({ taskId: 't-b1', attemptId: 'att-b1', holder: 'host-b/1', leaseEpoch: 3, protocol: 2, body: { status: 'done', note: 'from-b1' } });
    // 重启重载：三份身份各自读回自己的待补写记录，互不覆盖
    const rldA1 = createWorkerJournal({ stateDir: dir, machine: 'host-a', workerId: 'slot-1' });
    const rldA2 = createWorkerJournal({ stateDir: dir, machine: 'host-a', workerId: 'slot-2' });
    const rldB1 = createWorkerJournal({ stateDir: dir, machine: 'host-b', workerId: 'slot-1' });
    const okA1 = rldA1.listOutbox().length === 1 && rldA1.readOutboxPayload(rldA1.listOutbox()[0]).payload?.body?.note === 'from-a1';
    const okA2 = rldA2.listOutbox().length === 1 && rldA2.readOutboxPayload(rldA2.listOutbox()[0]).payload?.body?.note === 'from-a2';
    const okB1 = rldB1.listOutbox().length === 1 && rldB1.readOutboxPayload(rldB1.listOutbox()[0]).payload?.body?.note === 'from-b1';
    check('[journal] J6 #9 多身份持久化文件隔离：同 stateDir 多 Worker 写入互不覆盖且重启重载完整保留', filesDistinct && rA1.ok && rA2.ok && rB1.ok && okA1 && okA2 && okB1, `distinct=${filesDistinct} ok=${okA1}/${okA2}/${okB1}`);
  }
}

// ── 子进程：模拟 Worker 执行中崩溃（只用于 W6） ───────────────────────────────────────────
async function runCrashChild() {
  let arg;
  try { arg = JSON.parse(process.env.DP_SMOKE_CHILD || '{}'); } catch { process.exit(2); }
  const base = createBoardClient({ baseUrl: arg.boardUrl, token: arg.token, timeoutMs: 5000 });
  const w = createWorker({
    config: {
      machine: arg.machine, workerId: arg.workerId, workerMode: 'on', stateDir: arg.stateDir,
      maxConcurrent: 1, pollMs: 200, leaseMinutes: 1, beatMs: 20000, token: arg.token,
    },
    board: base,
    log: QUIET_LOG,
    executeTask: async (task) => {
      process.stdout.write(`READY ${task.id}\n`);
      await new Promise(() => {});
    },
  });
  await w.tick();
  setInterval(() => {}, 1000);
}

// ── 主流程 ──────────────────────────────────────────────────────────────────────────────
export async function runFaultMatrix({ py, env = process.env, platform = process.platform } = {}) {
  const python = py || resolvePython(env, platform);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-recovery-smoke-'));
  const failures = [];
  const passes = [];
  const check = (name, cond, detail = '') => {
    if (cond) { passes.push(name); console.log(`PASS ${name}`); }
    else {
      failures.push({ name, detail: String(detail || '').replace(/smoke-[0-9a-f]{24}/g, '<token>').slice(0, 500) });
      console.log(`FAIL ${name}${detail ? `  ::  ${String(detail).replace(/smoke-[0-9a-f]{24}/g, '<token>').slice(0, 500)}` : ''}`);
    }
  };
  try {
    // A. 双板契约
    for (const kind of ['solo', 'python']) {
      if (kind === 'python' && !python) {
        check('[python] 找到 Python 3 以运行 tools/board_server.py 双板矩阵', false, '未找到 Python 3（DSH_PYTHON 可指定）');
        continue;
      }
      const dir = path.join(tmpRoot, 'contract', kind);
      const driver = makeBoardDriver(kind, { dir, py: python });
      try {
        await runBoardContract(driver, check);
      } catch (err) {
        check(`[${kind}] 契约矩阵执行未抛异常`, false, (err && err.stack) || String(err));
        await driver.down().catch(() => {});
      }
    }
    for (const kind of ['solo', 'python']) {
      if (kind === 'python' && !python) continue;
      const dir = path.join(tmpRoot, 'strict', kind);
      const driver = kind === 'solo'
        ? makeBoardDriver(kind, { dir, py: python, soloOpts: { allowLegacyWorkers: false } })
        : makeBoardDriver(kind, { dir, py: python, env: { GP_BOARD_ALLOW_LEGACY_WORKERS: '0' } });
      try { await runStrictContract(driver, check); }
      catch (err) { check(`[${kind}] 严格模式矩阵执行未抛异常`, false, (err && err.stack) || String(err)); await driver.down().catch(() => {}); }
    }
    for (const kind of ['solo', 'python']) {
      if (kind === 'python' && !python) continue;
      const dir = path.join(tmpRoot, 'migration', kind);
      const driver = makeBoardDriver(kind, { dir, py: python });
      try { await runMigrationContract(driver, check); }
      catch (err) { check(`[${kind}] 旧状态迁移矩阵执行未抛异常`, false, (err && err.stack) || String(err)); await driver.down().catch(() => {}); }
    }

    // B. 内置 Worker 一体化故障矩阵（solo 板真 HTTP；对 python 板跑一次核心冒烟证明同协议可用）
    const wDir = path.join(tmpRoot, 'worker-solo');
    const wDriver = makeBoardDriver('solo', { dir: wDir });
    try { await runWorkerMatrix(wDriver, check, { tmpRoot }); }
    catch (err) { check('[worker] 故障矩阵执行未抛异常', false, (err && err.stack) || String(err)); await wDriver.down().catch(() => {}); }

    if (python) {
      const pDir = path.join(tmpRoot, 'worker-python');
      const pDriver = makeBoardDriver('python', { dir: pDir, py: python });
      try {
        await pDriver.up();
        const pid = `pw-${rid(4)}`;
        await pDriver.post('create', createTaskBody(pid, 'worker-py'));
        const pbase = createBoardClient({ baseUrl: pDriver.baseUrl, token: pDriver.token, timeoutMs: 5000 });
        let execCount = 0;
        const pw = createWorker({
          config: { machine: 'worker-py', workerId: 'wpy', workerMode: 'on', stateDir: path.join(tmpRoot, 'worker-python-state'), maxConcurrent: 1, pollMs: 200, leaseMinutes: 1, beatMs: 20000, token: pDriver.token },
          board: pbase,
          log: QUIET_LOG,
          executeTask: async () => { execCount += 1; return { status: 'done', note: 'python board worker done' }; },
        });
        try {
          await pw.tick();
          await pw.waitForIdle({ timeoutMs: 6000 });
          const pt = await pDriver.task(pid);
          check('[worker/python] 新协议 Worker 对 tools/board_server.py 完整交付（claim→mark running→done，journal 清空）', pt?.status === 'done' && execCount === 1 && pw.journal.listClaims().length === 0 && pw.journal.listOutbox().length === 0 && pw.status().journal.degraded === false, `task=${pt?.status} exec=${execCount} stats=${JSON.stringify(pw.status().stats)}`);
        } finally { await pw.stop().catch(() => {}); }

        // 旧协议任务在 Python 板上被新协议接管后，旧 Worker 的延迟 mark 必须被拒（与 solo 同矩阵核心项）
        const lid = `pl-${rid(4)}`;
        await pDriver.post('create', createTaskBody(lid, 'worker-py-old'));
        const lc = await pDriver.post('claim', { task_id: lid, machine: 'worker-py-old', holder: 'legacy/1', minutes: 10 });
        const eOld = Number(lc.data && lc.data.lease_epoch);
        const latt = await pDriver.post('attach', { task_id: lid, remote_id: 'remote-neutral-py' });
        const eNew = Number(latt.data && latt.data.lease_epoch);
        const lLate = await pDriver.post('mark', { task_id: lid, machine: 'worker-py-old', holder: 'legacy/1', status: 'done', note: 'late-on-python-board' });
        const lNow = await pDriver.task(lid);
        check('[worker/python] 旧协议 claim 仍可混跑；attach 后旧 Worker 延迟写 409 lease-epoch-required 且状态不变', isOk(lc) && lc.data.fenced === false && isOk(latt) && eNew > eOld && lLate.status === 409 && errCode(lLate) === 'lease-epoch-required' && lNow?.status === 'running', `e=${eOld}->${eNew} late=${lLate.status}/${errCode(lLate)} task=${lNow?.status}`);
      } catch (err) {
        check('[worker/python] 故障矩阵执行未抛异常', false, (err && err.stack) || String(err));
      } finally {
        await pDriver.down().catch(() => {});
      }
    }

    // C. Journal 本地行为（独立于 python；用 solo 板发真实任务验证不可写降级）
    const jDir = path.join(tmpRoot, 'journal-solo');
    const jDriver = makeBoardDriver('solo', { dir: jDir });
    try {
      await jDriver.up();
      await runJournalCases(tmpRoot, check, jDriver.baseUrl, jDriver.token);
    } catch (err) {
      check('[journal] 本地行为矩阵执行未抛异常', false, (err && err.stack) || String(err));
    } finally {
      await jDriver.down().catch(() => {});
    }
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return { passes: passes.length, failures, total: passes.length + failures.length };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(THIS_FILE);
if (invokedDirectly && process.argv.includes('--crash-child')) {
  runCrashChild().catch((err) => { process.stderr.write(`${(err && err.message) || err}\n`); process.exit(1); });
} else if (invokedDirectly) {
  const asJson = process.argv.includes('--json');
  const out = await runFaultMatrix();
  if (asJson) console.log(JSON.stringify({ total: out.total, passes: out.passes, failed: out.failures.length, failures: out.failures.map((f) => f.name) }));
  console.log(`dispatch-recovery-smoke: ${out.passes}/${out.total} PASS, ${out.failures.length} FAIL`);
  process.exit(out.failures.length === 0 ? 0 : 1);
}
