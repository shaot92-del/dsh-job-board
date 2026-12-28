// worker 主循环：轮询 → 认领 → 执行 → 回写，外加心跳、租约、退避、并发上限、
// 取消，以及「重启后绝不重放」的孤儿任务处理。
//
// 这一层不含任何 DSH / HTTP 细节：board 客户端与 executeTask 都是注入的，
// 所以单测可以完全离线地覆盖 claim 竞态、租约过期、断线退避、并发上限这些
// 靠人工点不出来的场景。
//
// 状态机（一台机器一次最多 maxConcurrent 个任务）：
//   idle ──tick──▶ claiming ──claim ok──▶ running ──mark──▶ idle
//                      └─claim 409（别人抢到）→ idle
//   mode: on（接单）/ drain（做完手上的，不接新的）/ off（不接也不跑）
//
// 绝不重放：重启后遇到「自己名下、租约已过期、还停在 claimed/running」的任务，
// 按 orphanPolicy 标 blocked（默认）或 requeue —— 不会重新执行一遍。

import crypto from 'node:crypto';
import os from 'node:os';
import { createLogger, maskText } from './log.js';
import { isMaintMode, normalizeTaskMode } from '../dispatch-filter.js';
import { createWorkerJournal } from './worker-journal.js';
// v2.10.3（SEC-14）：boardUrl 可能含 userinfo / query token，日志与 worker_status 输出
// 统一复用 maintenance.js 的 sanitizeUrl（唯一实现，避免两处各写一份规则）。
import { sanitizeUrl } from './maintenance.js';

export const TERMINAL_STATUSES = new Set(['done', 'failed', 'blocked']);
const BOARD_TERMINAL_STATUSES = new Set(['done', 'failed', 'blocked', 'superseded']);
/** Issue #10-2：支持 lease_epoch fencing 的 Worker 协议版本（claim 时上报）。 */
export const WORKER_PROTOCOL = 2;

/** 409 是否为 fencing 类拒绝（epoch 过期/缺失）：必须立即停止本地执行，不重试。 */
export function isFenceConflict(res) {
  if (!res || res.status !== 409) return false;
  const data = res.data && typeof res.data === 'object' ? res.data : {};
  const code = String(data.code || data.error || '').trim().toLowerCase();
  return code === 'lease-epoch-stale' || code === 'lease-epoch-required' || /lease-epoch/.test(String(res.error || ''));
}

// 复审 P3-4：outbox 补写失败分类。只有「板端明确永久拒绝」的协议级错误码才允许清理已持久化结果；
// 认证/权限/代理/限流类 4xx（401/403/407/408/413/429…）以及未识别的 4xx 一律可重试（由 TTL 兜底），
// 绝不因为 token 轮换窗口或网关故障就静默丢弃终态结果。
const PERMANENT_OUTBOX_CODES = new Set([
  'lease-epoch-stale', 'lease-epoch-required', 'invalid-lease-epoch',
  'task-terminal', 'task-not-found', 'not-claimed',
  'maint-ticket-required', 'maint-ticket-payload-mismatch', 'maint-ticket-invalid', 'maint-ticket-expired',
]);
const MAINT_TICKET_CODES = new Set([
  'maint-ticket-required',
  'maint-ticket-invalid',
  'maint-ticket-untrusted',
  'maint-ticket-badsig',
  'maint-ticket-wrongmachine',
  'maint-ticket-expired',
  'maint-ticket-replayed',
  'maint-ticket-payload-mismatch',
  'maint-ticket-task-mismatch',
  'maint-ticket-verb-mismatch',
]);

function normalizeMaintTicketCode(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s.startsWith('maint-ticket-')) return '';
  const m = /^(maint-ticket-[a-z0-9-]+)/.exec(s);
  const head = m ? m[1] : '';
  if (head && MAINT_TICKET_CODES.has(head)) return head;
  for (const known of MAINT_TICKET_CODES) {
    if (s.startsWith(`${known}-`)) return known;
  }
  return 'maint-ticket-rejected';
}

export function classifyOutboxFailure(res) {
  const status = Number(res && res.status) || 0;
  const data = res && res.data && typeof res.data === 'object' ? res.data : {};
  const code = String(data.code || data.error || (res && res.code) || '').trim().toLowerCase();
  // F-01 短期止血：maint-ticket-* 仍属非可自动重试（避免重启丢票后无限 403 空转），
  // 但标 quarantine=true，由 flushOne 转入持久隔离区保留 payload 并显式告警，禁止静默丢弃。
  const maintCode = normalizeMaintTicketCode(code);
  if (maintCode) {
    return { retryable: false, quarantine: true, code: maintCode };
  }
  // Tester P3-1：仅匹配明确的协议级永久拒绝码（移除宽泛的 /^invalid-/，避免网关 401 invalid-api-key / 403 invalid-token 误判永久拒绝丢 outbox）。
  if (code && (PERMANENT_OUTBOX_CODES.has(code) || /^lease-epoch-/.test(code))) {
    return { retryable: false, quarantine: false, code };
  }
  if (status === 404) return { retryable: false, quarantine: false, code: code || 'task-not-found' };
  // v2.9.8 回归：板端以结构化 status/code 表示“任务已是终态”的 409 属于语义拒绝（重复回执/旧板
  // 文案），直接归档，不按网络故障反复重试也不计 tickErrors。
  if (isTerminalConflict(res)) return { retryable: false, quarantine: false, code: code || 'task-terminal' };
  if (status === 409 && /holder|占位|不一致|mismatch|forbidden/.test(code)) return { retryable: false, quarantine: false, code: code || 'holder-mismatch' };
  if (!res || res.network || status === 0 || status === 408 || status === 429 || status === 401 || status === 403
      || status === 407 || status === 413 || status >= 500) {
    return { retryable: true, quarantine: false, code };
  }
  // 其余 4xx：未识别的错误不当作永久拒绝（宁可退避重试到 TTL 到期并告警，也不静默丢结果）。
  return { retryable: true, quarantine: false, code };
}

function isHolderConflict(res) {
  if (!res || res.status !== 409) return false;
  const data = res.data && typeof res.data === 'object' ? res.data : {};
  const code = String(data.error || '').toLowerCase();
  const msg = `${String(res.error || '')} ${String(data.error || '')} ${String(data.hint || '')}`;
  if (isFenceConflict(res)) return false;
  if (/holder|占位|不一致/.test(msg)) return true;
  return code.includes('holder');
}

/** 从板端 claim/attach 响应或快照任务解析租约字段；旧板/旧任务没有 lease_epoch → 旧协议模式。 */
export function parseLeaseFromTask(t) {
  const epoch = t && Number.isInteger(t.lease_epoch) && t.lease_epoch > 0 ? t.lease_epoch : null;
  const fenced = Boolean(t) && (t.fenced === true || (Number.isInteger(t.lease_protocol) && t.lease_protocol >= WORKER_PROTOCOL));
  const protocol = fenced && epoch !== null ? WORKER_PROTOCOL : 0;
  return { leaseEpoch: epoch, protocol, fenced: protocol === WORKER_PROTOCOL };
}

function leaseFromClaimResponse(res) {
  const data = res && res.data && typeof res.data === 'object' ? res.data : {};
  return parseLeaseFromTask(data);
}

function isTerminalConflict(res) {
  if (!res || res.status !== 409) return false;
  const data = res.data && typeof res.data === 'object' ? res.data : {};
  const st = String(data.status || '').trim().toLowerCase();
  if (st) return BOARD_TERMINAL_STATUSES.has(st);
  const code = String(data.error || '').trim().toLowerCase();
  if (code === 'task-terminal') return true;
  // 兜底：无结构化 status/code 时才用文案匹配，避开 holder 冲突文案里的「终态归档」字样
  const msg = `${String(res.error || '')} ${String(data.hint || '')}`;
  if (/holder|占位|不一致/.test(msg)) return false;
  return /终态任务|已(?:是|为)?终态|task-terminal/i.test(msg);
}
export const NOTE_LIMIT = 480;
/** 租约还剩多久算「另一个活着的实例在跑」，不要碰 */
export const ORPHAN_GRACE_MS = 60_000;
export const TICK_IN_FLIGHT = 'tick-in-flight';

/** 机器名比较键：board 侧 `_canon_machine` 归一化过大小写，我们也按小写比。 */
export function machineKey(m) {
  return String(m ?? '').trim().toLowerCase();
}

/** board 的 tasks 是「以 id 为键的对象」，不是数组——这里统一成数组。 */
export function taskList(tasks) {
  if (Array.isArray(tasks)) return tasks.filter((t) => t && typeof t === 'object');
  if (tasks && typeof tasks === 'object') {
    return Object.entries(tasks)
      .filter(([, t]) => t && typeof t === 'object')
      .map(([id, t]) => ({ id, ...t }));
  }
  return [];
}

/** 这个任务现在可以被我认领吗？ */
export function isClaimable(task, opts = {}) {
  if (!task || !task.id) return false;
  if (String(task.status || '') !== 'queued') return false;
  if (String(task.dispatch || '') !== 'auto') return false;
  if (machineKey(task.machine) !== machineKey(opts.machine)) return false;
  // remote_id 非空 = 曾被 dsh-remote-agent / 网关接管过，我们不抢（避免双执行）
  if (task.remote_id) return false;
  if (opts.jobs && opts.jobs.has(task.id)) return false;
  if (opts.skipIds && opts.skipIds.has(task.id)) return false;
  return true;
}

export function sortByCreatedAt(a, b) {
  const ca = Number((a && a.created_at) || 0);
  const cb = Number((b && b.created_at) || 0);
  if (ca !== cb) return ca - cb;
  return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
}

function clampNote(text, limit = NOTE_LIMIT) {
  const t = String(text || '')
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length <= limit ? t : t.slice(0, limit - 1) + '…';
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{
 *   config: object,
 *   board: object,
 *   executeTask: Function,
 *   log?: object,
 *   now?: Function,
 *   sleep?: Function,
 *   randomId?: Function,
 *   recoverOnStart?: boolean,
 * }} opts
 */
export function createWorker(opts = {}) {
  const config = opts.config || {};
  const board = opts.board;
  const executeTask = opts.executeTask;
  if (!board || typeof board.snapshot !== 'function') throw new Error('createWorker: 缺少 board 客户端');
  if (typeof executeTask !== 'function') throw new Error('createWorker: 缺少 executeTask');

  const log = opts.log || createLogger({ limit: config.logLimit });
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : defaultSleep;
  // v2.6.28（S-17）：同机同秒启动的实例有碰撞概率——randomBytes(2) 只有 16 bit。
  // 改 randomBytes(4)（8 位 hex），holder 里的 rand 段更难撞。
  const randomId = typeof opts.randomId === 'function' ? opts.randomId : () => crypto.randomBytes(4).toString('hex');
  const recoverOnStart = opts.recoverOnStart !== false;

  const machine = String(config.machine || '').trim();
  if (!machine) throw new Error('createWorker: config.machine 为空');
  const workerId = String(config.workerId || machine).trim();
  const instanceId = `${workerId}/${process.pid}-${randomId()}`;
  const preamble = `worker:${workerId} inst:${instanceId}`;
  const maxConcurrent = Math.max(1, Number(config.maxConcurrent) || 1);
  const pollMs = Math.max(200, Number(config.pollMs) || 2000);
  const leaseMinutes = Math.max(1, Number(config.leaseMinutes) || 10);
  const maxSafeBeatMs = Math.max(1000, Math.floor((leaseMinutes * 60000) / 3));
  const beatMs = Math.min(Math.max(1000, Number(config.beatMs) || 30000), maxSafeBeatMs);
  const backoffMs = Math.max(200, Number(config.backoffMs) || 2000);
  const maxBackoffMs = Math.max(backoffMs, Number(config.maxBackoffMs) || 60000);
  // Issue #10-1：结果补写退避（独立于看板轮询退避；持久化到 outbox 的 nextAttemptAt）。
  const outboxBackoffMs = Math.max(200, Number(config.outboxBackoffMs) || 1000);
  const outboxMaxBackoffMs = Math.max(outboxBackoffMs, Number(config.outboxMaxBackoffMs) || 60000);
  const journalCleanupMs = Math.max(60000, Number(config.journalCleanupMs) || 10 * 60 * 1000);
  // 本地 journal/outbox：优先用注入实例（测试），否则用 config.stateDir（默认用户级安全目录）。
  const journal = opts.journal !== undefined
    ? opts.journal
    : (config.journalEnabled === false || !config.stateDir
      ? null
      : createWorkerJournal({
        stateDir: config.stateDir,
        machine,
        workerId,
        ttlMs: Number(config.journalTtlMs) > 0 ? Number(config.journalTtlMs) : undefined,
        maxPayloadBytes: Number(config.journalMaxPayloadBytes) > 0 ? Number(config.journalMaxPayloadBytes) : undefined,
        log,
        now,
      }));

  const jobs = new Map();
  const stats = {
    claimed: 0, done: 0, failed: 0, blocked: 0, claimErrors: 0, tickErrors: 0, beats: 0,
    outboxAcked: 0, outboxRetried: 0, outboxRejected: 0, outboxQuarantined: 0, claimsRecovered: 0,
  };
  // journal 不可用/不可写时的降级通道：仍保留在本进程内存里按同一退避重试，并显式告警不静默丢。
  const memoryOutbox = new Map();
  // F-01 短期止血：journal 不可用或隔离写失败时的有界内存隔离兜底（不存 maintTicket）。
  const MAX_MEMORY_QUARANTINE = 100;
  const memoryQuarantine = new Map();
  // maintenance 完成票据是 bearer 凭据：只在内存里按 attemptId 暂存，随 mark 即时送出，绝不写 journal/payload。
  const runtimeTickets = new Map();
  let journalDegraded = false;
  let journalLastError = '';
  let lastCleanupAt = 0;
  let flushPromise = null;
  let reconcilePromise = null;

  function noteJournalIssue(op, why) {
    journalDegraded = true;
    journalLastError = `${op}:${String(why || '').slice(0, 160)}`;
    try { log.warn(`worker journal 异常（降级为内存重试，不静默丢结果）${journalLastError}`); } catch { /* ignore */ }
  }
  let mode = config.workerMode === 'off' ? 'off' : config.workerMode === 'drain' ? 'drain' : 'on';
  let running = false;
  // v2.6.27：区分「自动循环该跑」与「当前是否在跑」，resume 只在应该自动跑时拉起循环。
  let autoLoop = false;
  let stopped = false;
  // v2.9.9（P2 stop/tick 竞态）：stop() 进行中置 stopping=true。tick 的候选循环与
  // claimOne 认领成功后都据此再校验一次，避免 stop 之后又认领、又起「无心跳运行」的任务。
  let stopping = false;
  // v2.9.9（P3 resume-after-stop）：记住是否曾经 start() 过，stop 后 resume 才能重新拉起主循环。
  let everStarted = false;
  let loopPromise = null;
  // v2.9.9（P3 resume-after-stop）：跟踪「当前主循环是否已结算」与「循环代号」。
  // resume 在旧 loop 尚未结算时先等其退出（有上界），代号用于兜底：即便上界先到、
  // 新 loop 已起，旧 loop 也会因代号不匹配在下一轮退出，绝不两个主循环长期并存。
  let loopSettled = true;
  let loopGeneration = 0;
  let loopsActive = 0;
  let loopsPeak = 0;
  let wake = null;
  let tickInFlight = false;
  let consecutiveFailures = 0;
  let consecutiveClaimFailures = 0;
  let lastTickAt = 0;
  let lastBoardOkAt = 0;
  let lastError = '';
  let orphanRecovery = null;

  // ── 可中断 sleep：stop() 要立刻返回，而不是等一个 pollMs ────────────────
  function sleepInterruptible(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve('timeout');
      }, ms);
      timer.unref?.();
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resolve('wake');
      };
    });
  }

  // v2.6.28（安全审计 C-16）：markWithRetry 的退避 sleep 原为不可中断的 `sleep(ms)`，
  // stop() 时仍要等完整退避（400/800/1600ms），退出慢。改为每 100ms 醒来查 stopped，
  // 被中断时快速返回，stop() flush 待回写状态后立刻结束。
  function sleepForMark(ms) {
    return new Promise((resolve) => {
      const total = Math.max(0, Number(ms) || 0);
      const step = 100;
      let elapsed = 0;
      const timer = setInterval(() => {
        if (stopped) {
          clearInterval(timer);
          resolve('stopped');
          return;
        }
        elapsed += step;
        if (elapsed >= total) {
          clearInterval(timer);
          resolve('timeout');
        }
      }, step);
      timer.unref?.();
    });
  }

  function backoffDelay(failures = consecutiveFailures) {
    const exp = Math.min(Math.max(0, Number(failures) || 0), 6);
    return Math.min(maxBackoffMs, backoffMs * 2 ** Math.max(0, exp - 1));
  }

  // ── 认领 ────────────────────────────────────────────────────────────────
  function newAttemptId(taskId, leaseEpoch) {
    return `${taskId}#${leaseEpoch ?? 0}#${randomId()}${randomId()}`;
  }

  function recordClaimSafe(taskId, info) {
    if (!journal) return false;
    try {
      const r = journal.recordClaim({
        taskId,
        attemptId: info.attemptId,
        holder: info.holder,
        leaseEpoch: info.leaseEpoch,
        protocol: info.protocol,
      });
      if (!r || !r.ok) {
        noteJournalIssue('recordClaim', (r && r.error) || 'failed');
        return false;
      }
      return true;
    } catch (err) {
      noteJournalIssue('recordClaim', (err && err.message) || err);
      return false;
    }
  }

  // claim 响应丢失/超时：板端可能已经落定本次认领 —— 拉一次快照对账，
  // 若任务已由本实例（holder===instanceId）持有，直接转成本地执行，不白等整段租约。
  async function reconcileLostClaim(task) {
    let snap = null;
    try { snap = await board.snapshot(); } catch { snap = null; }
    if (!snap || !snap.ok) return false;
    const t = taskList(snap.data && snap.data.tasks).find((x) => x && x.id === task.id);
    if (!t) return false;
    if (String(t.holder || '') !== instanceId) return false;
    if (machineKey(t.machine) !== machineKey(machine)) return false;
    const st = String(t.status || '');
    if (st !== 'claimed' && st !== 'running') return false;
    if (jobs.has(t.id)) return true;
    const lease = parseLeaseFromTask(t);
    const attemptId = newAttemptId(t.id, lease.leaseEpoch);
    recordClaimSafe(t.id, { attemptId, holder: instanceId, leaseEpoch: lease.leaseEpoch, protocol: lease.protocol });
    consecutiveClaimFailures = 0;
    stats.claimed += 1;
    stats.claimsRecovered += 1;
    log.info(`认领响应丢失：对账确认板端已由本实例持有 task=${t.id} epoch=${lease.leaseEpoch ?? 'legacy'}，恢复执行`);
    startJob(t, { attemptId, holder: instanceId, leaseEpoch: lease.leaseEpoch, protocol: lease.protocol, recovered: true });
    return true;
  }

  async function claimOne(task) {
    const res = await board.claim({
      taskId: task.id,
      machine,
      holder: instanceId,
      minutes: leaseMinutes,
      note: preamble,
      // G-03：声明本 worker 会在完成时带回 maint_ticket；board 据此拒绝缺票完成。
      maintReceiptVersion: 1,
      // Issue #10-2：上报 Worker 协议版本；新板据此为本次 attempt 开启 lease_epoch fencing。
      protocol: WORKER_PROTOCOL,
    });
    if (!res.ok) {
      const retryable = Boolean(res.network) || res.status === 0 || res.status === 429 || res.status >= 500;
      if (retryable) {
        const recovered = await reconcileLostClaim(task);
        if (recovered) return { started: true };
      }
      stats.claimErrors += 1;
      // 409 = 被别人抢了 / holder 冲突，正常竞态，下一轮再说
      if (res.status === 409 || res.status === 400 || res.status === 404) {
        consecutiveClaimFailures = 0;
        log.debug(`认领未成功 task=${task.id} status=${res.status} ${res.error}`);
        return { started: false };
      }
      // v2.6.28（安全审计 C-2）：非 409/400/404 错误独立累加 consecutiveClaimFailures
      // （不被每轮 snapshot 成功清零），让 claim 持续 5xx/网络错误时指数退避真正递增。
      consecutiveClaimFailures += 1;
      lastError = `claim: ${res.error}`;
      log.warn(`认领失败 task=${task.id} ${res.error}`);
      return { started: false, stop: true, backoffMs: backoffDelay(consecutiveClaimFailures) };
    }
    // Issue #10-1：claim 成功后先把 claim 记录原子落盘，再执行；旧板响应无 lease_epoch → 旧协议兼容模式。
    const lease = leaseFromClaimResponse(res);
    const attemptId = newAttemptId(task.id, lease.leaseEpoch);
    recordClaimSafe(task.id, { attemptId, holder: instanceId, leaseEpoch: lease.leaseEpoch, protocol: lease.protocol });
    // v2.9.9（P2 stop/tick 竞态）：认领是一次 await，期间 stop() 可能已经跑过 abort 阶段。
    // 此时若照常 startJob，任务会在没有心跳的情况下运行（stop 已错过对它的 abort）。
    // 认领成功后、startJob 之前再校验一次，已停止就放弃启动，把任务留在板上等孤儿策略接管。
    if (stopped || stopping) {
      log.warn(`认领成功但已停止，放弃启动 task=${task.id}`);
      return { started: false, stop: true };
    }
    consecutiveClaimFailures = 0;
    stats.claimed += 1;
    log.info(`已认领 task=${task.id} title=${oneLineSafe(task.title, 40)}`);
    startJob(task, { attemptId, holder: instanceId, leaseEpoch: lease.leaseEpoch, protocol: lease.protocol });
    return { started: true };
  }

  function oneLineSafe(text, max) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length <= max ? t : t.slice(0, max - 1) + '…';
  }

  // ── 任务生命周期 ────────────────────────────────────────────────────────
  function startJob(task, claim = {}) {
    const holder = claim.holder || instanceId;
    const leaseEpoch = Number.isInteger(claim.leaseEpoch) ? claim.leaseEpoch : null;
    const protocol = claim.protocol === WORKER_PROTOCOL && leaseEpoch !== null ? WORKER_PROTOCOL : 0;
    const attemptId = claim.attemptId || newAttemptId(task.id, leaseEpoch);
    const controller = new AbortController();
    const job = {
      taskId: task.id,
      title: String(task.title || ''),
      mode: String(task.mode || ''),
      startedAt: now(),
      controller,
      progress: '',
      beats: 0,
      beatErrors: 0,
      timer: null,
      done: false,
      promise: null,
      holder,
      leaseEpoch,
      protocol,
      attemptId,
      recovered: Boolean(claim.recovered),
      fencedOut: false,
      markRunningError: '',
    };
    jobs.set(task.id, job);

    const promise = (async () => {
      try {
        await markRunning(task, job);
        if (job.fencedOut) {
          // 板端已由新 attempt 持有（epoch 过期）：绝不执行本地副作用，清理本地 claim 记录。
          log.warn(`任务租约已被接管/围栏拒绝，跳过本地执行 task=${task.id} epoch=${job.leaseEpoch ?? 'legacy'}`);
          if (journal) {
            try { journal.dropClaim(task.id, job.attemptId); } catch { /* ignore */ }
          }
          return;
        }
        if (journal) {
          try {
            const r = journal.markClaimPhase(task.id, job.attemptId, 'running');
            if (!r || !r.ok) noteJournalIssue('markClaimPhase', (r && r.error) || 'failed');
          } catch (err) {
            noteJournalIssue('markClaimPhase', (err && err.message) || err);
          }
        }
        scheduleBeat(job);
        let outcome;
        try {
          outcome = await executeTask(task, {
            signal: controller.signal,
            onProgress: (text) => {
              // 进度会随 beat 上行到看板，落板前先脱敏（与 note/artifact 同一条通道）。
              // 先脱敏再截断：反过来会把跨边界的 token 截成半截，掩码就匹配不到了。
              job.progress = maskText(String(text || ''), {
                secrets: [config.token],
                home: os.homedir(),
              }).slice(0, 200);
            },
          });
        } catch (err) {
          const msg = (err && err.message) || String(err);
          log.error(`执行异常 task=${task.id} ${msg}`);
          outcome = {
            status: 'failed',
            stage: taskModeStage(task),
            note: `stage=${taskModeStage(task)} reason=internal-error ${oneLineSafe(msg, 200)}`,
            result: null,
            artifact: '',
          };
        }
        await finishTask(task, job, outcome || {});
      } catch (err) {
        log.error(`任务收尾异常 task=${task.id} ${(err && err.message) || err}`);
      } finally {
        job.done = true;
        stopBeat(job);
        jobs.delete(task.id);
      }
    })();
    job.promise = promise;
    // 兜底：任何漏网 rejection 都不许变成 unhandled 把常驻进程带走，但也不能静默吞掉
    promise.catch((err) => {
      log.error(`任务 promise 异常 task=${task.id} ${(err && err.message) || err}`);
    });
    return promise;
  }

  async function markRunning(task, job) {
    const stage = taskModeStage(task);
    let res;
    try {
      res = await board.mark({
        taskId: task.id,
        machine,
        holder: job.holder,
        status: 'running',
        note: `${preamble} stage=${stage} title=${oneLineSafe(task.title, 60)}`,
        protocol: job.protocol,
        leaseEpoch: job.leaseEpoch ?? undefined,
      });
    } catch (err) {
      res = { ok: false, status: 0, network: true, error: (err && err.message) || String(err) };
    }
    if (!res.ok) {
      if (isFenceConflict(res)) {
        job.fencedOut = true;
        try { job.controller.abort(); } catch { /* ignore */ }
        return;
      }
      // 认领已经成功、心跳还会把 claimed→running，所以这里失败只记日志
      log.warn(`标记 running 失败 task=${task.id} ${res.error}`);
      job.markRunningError = res.error;
    }
  }

  /**
   * result 只允许契约里的四个字段，且 reasons 逐条脱敏、截断到板子的上限。
   * 重建而不是「深拷贝后改」：脚本塞进来的额外字段本来也过不了板子的 _clean_result，
   * 与其让它夹带，不如在这里就丢掉。
   */
  function maskResult(result, mask) {
    if (!result || typeof result !== 'object') return null;
    if (typeof result.ok !== 'boolean') return null;
    const out = { ok: result.ok };
    for (const key of ['expected', 'actual']) {
      const n = Number(result[key]);
      if (Number.isFinite(n) && n >= 0 && n <= 1e12) out[key] = n;
    }
    if (Array.isArray(result.reasons)) {
      const reasons = result.reasons
        .filter((r) => typeof r === 'string' && r.trim())
        .slice(0, 5)
        .map((r) => mask(String(r).trim()).slice(0, 120));
      if (reasons.length) out.reasons = reasons;
    }
    return out;
  }

  async function finishTask(task, job, outcome) {
    const status = TERMINAL_STATUSES.has(outcome.status) ? outcome.status : 'failed';
    const stage = String(outcome.stage || taskModeStage(task));
    // note / artifact 会落到看板上（UI、日志、备份都看得到），出去之前必须脱敏：
    // 脚本完全可能把 token 或家目录打到 stderr，而 exec-runner 只做截断不做脱敏。
    const taskTicket = task && typeof task.maint_ticket === 'string' ? task.maint_ticket : '';
    const mask = (text) => maskSensitive(text, taskTicket);
    const note = clampNote(mask(`${preamble} ${outcome.note || `stage=${stage} status=${status}`}`));
    const body = { status, note };
    // G-02：审批按钮只认结构化 reason，不再从 note 里做子串匹配。worker 把执行侧
    // 已经判定的 reason 原样回写；board / 面板都按精确等值读取。
    if (outcome.reason) body.reason = mask(String(outcome.reason)).slice(0, 120);
    // result 的 reasons 完全由脚本 stdout 控制（DSH_RESULT），看板侧只做形状校验、
    // 不做脱敏 —— 不在这里过一遍 mask，脚本把 token 塞进 reasons 就能原样落板。
    if (outcome.result) body.result = maskResult(outcome.result, mask);
    if (outcome.artifact) body.artifact = mask(String(outcome.artifact)).slice(0, 300);
    // G-03：新 worker 在 maint 任务完成时必须把本任务的原票据带回 board；board 以
    // 常量时间比对后才写 maint_receipt_verified，面板成功判定只信这个服务端字段。
    // v2.9.9（P2）：板子把 mode 截成 `maintenanc`，这里必须用与前缀判据一致的 isMaintMode，
    // 不能再拿字面量 'maint' 精确比较——否则被截断的维护任务完成时不会回传票据。
    if (status === 'done' && isMaintMode(task.mode) && task.maint_ticket) {
      body.maintTicket = String(task.maint_ticket);
    }

    // Issue #10-1：结果先落入持久 outbox（payload 不含 maint 票据；票据只在内存暂存并随本次 mark 送出），
    // 再尝试回写；断网/重启后由 flushOutbox 继续补写，直到板端确认或明确永久拒绝。
    const ticket = body.maintTicket || '';
    const persistBody = { ...body };
    delete persistBody.maintTicket;
    const res = await deliverOutcome({
      taskId: task.id,
      attemptId: job.attemptId,
      machine,
      holder: job.holder,
      leaseEpoch: job.leaseEpoch,
      protocol: job.protocol,
      requiresMaintTicket: Boolean(ticket),
      body: persistBody,
    }, ticket);
    const durationMs = now() - job.startedAt;
    if (res.ok) {
      stats[status] = (stats[status] || 0) + 1;
      log.info(`任务结束 task=${task.id} status=${status} dur=${durationMs}ms`);
    } else if (res.quarantined) {
      stats.tickErrors += 1;
      lastError = `mark: quarantined (${res.code || 'maint-ticket-required'})`;
      log.warn(`任务收尾回写已转入隔离区（未丢弃 payload），需人工核对/恢复 task=${task.id} status=${status} code=${res.code || ''} ticketState=${res.ticketState || ''}`);
    } else if (res.permanent) {
      if (isTerminalConflict(res)) {
        log.info(`任务已在板上终结，跳过收尾回写 task=${task.id} status=${status}`);
      } else {
        // 非终态的永久拒绝（holder 不一致 / epoch 过期 / 参数错误等）：outbox 已清理，但板端状态未落定，
        // 必须计入错误计数（可观测），不能被当成成功或终态归档。
        stats.tickErrors += 1;
        lastError = `mark: ${res.error}`;
        log.warn(`任务收尾回写被板端永久拒绝，已清理 outbox task=${task.id} status=${status} code=${res.code || ''}`);
      }
    } else {
      stats.tickErrors += 1;
      lastError = `mark: ${res.error}`;
      log.error(`回写失败 task=${task.id} status=${status} ${res.error}（结果已持久化到 outbox，将按退避自动补写）`);
    }
  }

  function outboxRetryDelay(attemptsDone) {
    const exp = Math.min(10, Math.max(0, Number(attemptsDone) || 0));
    return Math.min(outboxMaxBackoffMs, outboxBackoffMs * 2 ** exp);
  }

  function journalAckSafe(entry) {
    if (!journal) return;
    try {
      const r = journal.ackOutbox(entry.taskId, entry.attemptId);
      if (!r || !r.ok) noteJournalIssue('ackOutbox', (r && r.error) || 'failed');
    } catch (err) {
      noteJournalIssue('ackOutbox', (err && err.message) || err);
    }
  }

  function journalRejectSafe(entry, code, detail) {
    if (!journal) return;
    try {
      const r = journal.rejectOutbox(entry.taskId, entry.attemptId, code, detail);
      if (!r || !r.ok) noteJournalIssue('rejectOutbox', (r && r.error) || 'failed');
    } catch (err) {
      noteJournalIssue('rejectOutbox', (err && err.message) || err);
    }
  }

  function maskSensitive(text, extraSecret = '') {
    const secrets = [config.token, extraSecret]
      .filter((s) => typeof s === 'string')
      .map((s) => s.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    let out = maskText(String(text || ''), {
      secrets,
      home: os.homedir(),
    });
    for (const secret of secrets) {
      if (secret.length < 6) continue;
      const variants = [secret];
      const escaped = JSON.stringify(secret).slice(1, -1);
      if (escaped !== secret) variants.push(escaped);
      for (const v of variants) {
        const re = new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        out = out.replace(re, '***');
      }
    }
    return out;
  }

  function rememberMemoryQuarantine(rec) {
    const qKey = `${rec.taskId}\0${rec.attemptId}`;
    if (memoryQuarantine.has(qKey)) return { alreadyQuarantined: true, id: qKey };
    while (memoryQuarantine.size >= MAX_MEMORY_QUARANTINE) {
      const oldestKey = memoryQuarantine.keys().next().value;
      if (oldestKey === undefined) break;
      memoryQuarantine.delete(oldestKey);
    }
    memoryQuarantine.set(qKey, rec);
    return { alreadyQuarantined: false, id: qKey };
  }

  function journalQuarantineSafe(entry, info) {
    if (!journal || typeof journal.quarantineOutbox !== 'function') {
      return { ok: false, error: 'quarantine-unsupported' };
    }
    try {
      const r = journal.quarantineOutbox(entry.taskId, entry.attemptId, info);
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'failed' };
      return r;
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  /**
   * 投递一条已入队的终态结果：把 outbox 记录翻译成 board.mark 参数并处理确认/重试/永久拒绝。
   * 传输成功（含同 epoch 幂等 200）→ ack；网络/429/5xx/认证与网关类 4xx → 持久化退避；
   * 仅明确的协议级永久拒绝（见 classifyOutboxFailure：lease-epoch-* / invalid-lease-epoch / maint-ticket-* / 404 task-not-found / 终态 409 task-terminal / 409 holder 冲突）→ 记诊断并清理。
   */
  async function flushOne(entry, opts = {}) {
    const maxAttempts = Math.max(1, Number(opts.maxAttempts) || 1);
    let body;
    let ticket = '';
    if (entry.source === 'memory') {
      const m = memoryOutbox.get(entry.taskId);
      if (!m || m.attemptId !== entry.attemptId) return { ok: true, gone: true };
      body = m.body || {};
      ticket = body.maintTicket || '';
    } else {
      let payload;
      try { payload = journal.readOutboxPayload(entry); } catch (err) { payload = { ok: false, corrupt: true, error: (err && err.message) || String(err) }; }
      if (!payload.ok) {
        journalRejectSafe(entry, 'payload-corrupt', payload.error);
        runtimeTickets.delete(entry.attemptId);
        stats.outboxRejected += 1;
        log.warn(`outbox payload 损坏/缺失，已清理并记诊断 task=${entry.taskId} ${payload.error}`);
        return { ok: false, permanent: true, corrupt: true, error: payload.error };
      }
      body = (payload.payload && payload.payload.body) || {};
      ticket = runtimeTickets.get(entry.attemptId) || '';
    }
    let last = null;
    for (let i = 0; i < maxAttempts; i += 1) {
      const params = {
        taskId: entry.taskId,
        machine: entry.machine || machine,
        holder: entry.holder,
        status: body.status,
        protocol: entry.protocol,
        leaseEpoch: Number.isInteger(entry.leaseEpoch) ? entry.leaseEpoch : undefined,
      };
      if (body.note !== undefined) params.note = body.note;
      if (body.reason !== undefined) params.reason = body.reason;
      if (body.result !== undefined) params.result = body.result;
      if (body.artifact !== undefined) params.artifact = body.artifact;
      if (ticket) params.maintTicket = ticket;
      let res;
      try { res = await board.mark(params); } catch (err) { res = { ok: false, status: 0, network: true, error: (err && err.message) || String(err) }; }
      if (res && res.ok) {
        if (entry.source === 'journal') journalAckSafe(entry);
        else memoryOutbox.delete(entry.taskId);
        runtimeTickets.delete(entry.attemptId);
        stats.outboxAcked += 1;
        return { ok: true, res, idempotent: Boolean(res.data && res.data.idempotent) };
      }
      last = res || { ok: false, status: 0, network: true, error: 'empty-response' };
      const retryable = classifyOutboxFailure(last).retryable;
      if (!retryable) break;
      if (i < maxAttempts - 1) {
        // v2.6.28（C-16）：可中断退避——stop() 时立刻醒来，把未送达条目留在持久 outbox。
        const slept = await sleepForMark(Math.min(5000, 400 * 2 ** i));
        if (slept === 'stopped') break;
      }
    }
    const cls = classifyOutboxFailure(last);
    const retryable = cls.retryable;
    const data = last && last.data && typeof last.data === 'object' ? last.data : {};
    const code = String(cls.code || data.code || data.error || (last && last.error) || '').slice(0, 80);
    if (!retryable) {
      const shouldQuarantine = Boolean(cls.quarantine && (body.status === 'done' || entry.requiresMaintTicket));
      if (shouldQuarantine) {
        const ticketState = ticket ? 'present-rejected' : (entry.requiresMaintTicket ? 'stripped-on-restart' : 'missing-in-memory');
        const safeCode = normalizeMaintTicketCode(cls.code) || 'maint-ticket-required';
        const rawDataErr = typeof data.error === 'string' ? data.error.trim() : '';
        const rawLastErr = typeof (last && last.error) === 'string' ? last.error.trim() : '';
        const rawDetail = (rawDataErr && rawLastErr && rawDataErr.startsWith(rawLastErr) && rawDataErr.length > rawLastErr.length)
          ? rawDataErr
          : (rawLastErr || rawDataErr || safeCode);
        const maskedDetail = maskSensitive(rawDetail, ticket).slice(0, 160);
        const safeBody = { status: body.status };
        if (body.note !== undefined) safeBody.note = body.note;
        if (body.reason !== undefined) safeBody.reason = body.reason;
        if (body.result !== undefined) safeBody.result = body.result;
        if (body.artifact !== undefined) safeBody.artifact = body.artifact;
        const qInfo = {
          code: safeCode, httpStatus: Number(last && last.status) || 0, ticketState,
          requiresMaintTicket: Boolean(entry.requiresMaintTicket || ticket), detail: maskedDetail,
          holder: entry.holder, leaseEpoch: entry.leaseEpoch, protocol: entry.protocol,
          createdAt: entry.createdAt, attempts: entry.attempts, body: safeBody,
        };
        if (journal) {
          const qRes = journalQuarantineSafe(entry, qInfo);
          if (qRes && qRes.ok) {
            runtimeTickets.delete(entry.attemptId);
            if (entry.source === 'memory') memoryOutbox.delete(entry.taskId);
            if (!qRes.alreadyQuarantined) stats.outboxQuarantined += 1;
            lastError = `mark: quarantined (${safeCode})`;
            log.warn(`maint done 回执已隔离保留（未丢弃 payload）task=${entry.taskId} attempt=${entry.attemptId} status=${last && last.status} code=${safeCode} ticketState=${ticketState} file=${qRes.file || ''}`);
            return {
              ok: false, permanent: true, quarantined: true, alreadyQuarantined: Boolean(qRes.alreadyQuarantined),
              quarantineId: qRes.id || '', quarantineFile: qRes.file || '', ticketState,
              status: last && last.status, code: safeCode, error: maskedDetail, data: {},
            };
          }
          noteJournalIssue('quarantineOutbox', (qRes && qRes.error) || 'failed');
          const memQ = rememberMemoryQuarantine({
            id: `${entry.taskId}\0${entry.attemptId}`, taskId: entry.taskId, attemptId: entry.attemptId,
            machine: entry.machine || machine, holder: entry.holder || '',
            leaseEpoch: Number.isInteger(entry.leaseEpoch) ? entry.leaseEpoch : null,
            protocol: Number.isInteger(entry.protocol) ? entry.protocol : 0,
            status: safeBody.status, reasonCode: safeCode, httpStatus: qInfo.httpStatus, ticketState,
            requiresMaintTicket: qInfo.requiresMaintTicket, detail: maskedDetail,
            createdAt: entry.createdAt || now(), quarantinedAt: now(), attempts: Number(entry.attempts) || 0, body: safeBody,
          });
          if (!memQ.alreadyQuarantined) stats.outboxQuarantined += 1;
          log.warn(`maint done 回执隔离落盘失败，保留原 outbox 等待重试（未丢弃 payload）task=${entry.taskId} code=${safeCode} ticketState=${ticketState}`);
          if (entry.source === 'journal') {
            const nextAttemptAt = now() + outboxRetryDelay((Number(entry.attempts) || 0) + 1);
            try {
              const r = journal.markOutboxRetry(entry.taskId, entry.attemptId, { nextAttemptAt, lastError: maskedDetail });
              if (!r || !r.ok) noteJournalIssue('markOutboxRetry', (r && r.error) || 'failed');
            } catch (err) { noteJournalIssue('markOutboxRetry', (err && err.message) || err); }
          }
          return { ok: false, pending: true, retryable: true, error: maskedDetail };
        }
        const memQ = rememberMemoryQuarantine({
          id: `${entry.taskId}\0${entry.attemptId}`, taskId: entry.taskId, attemptId: entry.attemptId,
          machine: entry.machine || machine, holder: entry.holder || '',
          leaseEpoch: Number.isInteger(entry.leaseEpoch) ? entry.leaseEpoch : null,
          protocol: Number.isInteger(entry.protocol) ? entry.protocol : 0,
          status: safeBody.status, reasonCode: safeCode, httpStatus: qInfo.httpStatus, ticketState,
          requiresMaintTicket: qInfo.requiresMaintTicket, detail: maskedDetail,
          createdAt: entry.createdAt || now(), quarantinedAt: now(), attempts: Number(entry.attempts) || 0, body: safeBody,
        });
        memoryOutbox.delete(entry.taskId);
        runtimeTickets.delete(entry.attemptId);
        if (!memQ.alreadyQuarantined) stats.outboxQuarantined += 1;
        lastError = `mark: quarantined (${safeCode})`;
        log.warn(`maint done 回执已转入内存隔离区（journal 未启用，未丢弃 payload）task=${entry.taskId} attempt=${entry.attemptId} status=${last && last.status} code=${safeCode} ticketState=${ticketState}`);
        return {
          ok: false, permanent: true, quarantined: true, alreadyQuarantined: memQ.alreadyQuarantined,
          quarantineId: memQ.id, quarantineFile: '', ticketState,
          status: last && last.status, code: safeCode, error: maskedDetail, data: {},
        };
      }
      if (entry.source === 'journal') journalRejectSafe(entry, code || `http-${last && last.status}`, (last && last.error) || '');
      else memoryOutbox.delete(entry.taskId);
      runtimeTickets.delete(entry.attemptId);
      stats.outboxRejected += 1;
      log.warn(`回写被板端永久拒绝，清理 outbox task=${entry.taskId} status=${last && last.status} code=${code}`);
      return { ok: false, permanent: true, status: last && last.status, code, error: (last && last.error) || code, data: (last && last.data) || {} };
    }
    stats.outboxRetried += 1;
    if (entry.source === 'journal') {
      const nextAttemptAt = now() + outboxRetryDelay((Number(entry.attempts) || 0) + 1);
      try {
        const r = journal.markOutboxRetry(entry.taskId, entry.attemptId, { nextAttemptAt, lastError: (last && last.error) || 'network' });
        if (!r || !r.ok) noteJournalIssue('markOutboxRetry', (r && r.error) || 'failed');
      } catch (err) {
        noteJournalIssue('markOutboxRetry', (err && err.message) || err);
      }
    } else {
      const m = memoryOutbox.get(entry.taskId);
      if (m && m.attemptId === entry.attemptId) {
        m.attempts = (Number(m.attempts) || 0) + 1;
        m.nextAttemptAt = now() + outboxRetryDelay(m.attempts);
        m.lastError = String((last && last.error) || 'network').slice(0, 160);
      }
    }
    return { ok: false, pending: true, retryable: true, error: (last && last.error) || 'network' };
  }

  /**
   * 扫描并补写 pending outbox（持久 journal 优先，其次 journal 不可用时的内存降级队列）。
   * 后台循环/每次 tick 只对到期条目各尝试一次，不长时间占用心跳或其它任务；刚完成的结果用
   * only+maxAttempts=3 做有限次即时重试（仍失败则留给后台退避，不阻塞任务槽位）。
   */
  async function flushOutbox(opts = {}) {
    if (flushPromise) { try { await flushPromise; } catch { /* ignore */ } }
    const run = async () => {
      const only = opts.only || null;
      const maxAttempts = Math.max(1, Number(opts.maxAttempts) || 1);
      const maxPerPass = Math.max(1, Number(opts.maxPerPass) || 20);
      const entries = [];
      if (only) {
        let entry = null;
        if (journal) {
          try { entry = journal.listOutbox().find((e) => e.taskId === only.taskId && e.attemptId === only.attemptId) || null; } catch { entry = null; }
        }
        if (entry) entries.push({ ...entry, source: 'journal' });
        else {
          const m = memoryOutbox.get(only.taskId);
          if (m && m.attemptId === only.attemptId) entries.push({ ...m, source: 'memory' });
        }
      } else {
        let jlist = [];
        if (journal) {
          try { jlist = journal.listOutbox(); } catch (err) { noteJournalIssue('listOutbox', (err && err.message) || err); }
        }
        for (const e of jlist) entries.push({ ...e, source: 'journal' });
        for (const m of memoryOutbox.values()) {
          if (jlist.some((e) => e.taskId === m.taskId && e.attemptId === m.attemptId)) continue;
          entries.push({ ...m, source: 'memory' });
        }
        entries.sort((a, b) => ((a.createdAt || 0) - (b.createdAt || 0)) || String(a.taskId).localeCompare(String(b.taskId)));
      }
      let processed = 0;
      let lastResult = null;
      for (const entry of entries) {
        if (processed >= maxPerPass) break;
        if (!only && !opts.ignoreNext && Number(entry.nextAttemptAt || 0) > now()) continue;
        if (!only && (stopped || stopping) && !opts.ignoreStop) break;
        processed += 1;
        const r = await flushOne(entry, { maxAttempts });
        lastResult = r;
        if (only) return { entryResult: r };
        if ((stopped || stopping) && !opts.ignoreStop) break;
      }
      return { entryResult: lastResult };
    };
    flushPromise = run();
    try {
      return await flushPromise;
    } catch (err) {
      noteJournalIssue('flushOutbox', (err && err.message) || err);
      return { entryResult: { ok: false, pending: true, retryable: true, error: (err && err.message) || String(err) } };
    } finally {
      flushPromise = null;
    }
  }

  async function deliverOutcome(delivery, ticket) {
    let persistent = false;
    if (journal) {
      try {
        const r = journal.enqueueOutcome(delivery);
        if (r && r.ok) persistent = true;
        else noteJournalIssue('enqueueOutcome', (r && r.error) || 'failed');
      } catch (err) {
        noteJournalIssue('enqueueOutcome', (err && err.message) || err);
      }
    }
    if (!persistent) {
      // 降级：journal 不可写/未配置时仍保留在内存中按同一退避重试（带 maint 票据），并已记录告警。
      memoryOutbox.set(delivery.taskId, {
        ...delivery,
        body: ticket ? { ...delivery.body, maintTicket: ticket } : delivery.body,
        attempts: 0,
        nextAttemptAt: 0,
        lastError: '',
        createdAt: now(),
        updatedAt: now(),
      });
    } else if (ticket) {
      runtimeTickets.set(delivery.attemptId, ticket);
    }
    const flushed = await flushOutbox({
      only: { taskId: delivery.taskId, attemptId: delivery.attemptId },
      maxAttempts: 3,
      ignoreNext: true,
    });
    if (flushed && flushed.entryResult) return flushed.entryResult;
    return { ok: false, pending: true, retryable: true, error: 'outbox-flush-busy' };
  }

  function scheduleBeat(job) {
    if (job.done || !running) return;
    job.timer = setTimeout(async () => {
      job.timer = null;
      if (job.done) return;
      try {
        const res = await board.beat({
          taskId: job.taskId,
          machine,
          holder: job.holder,
          minutes: leaseMinutes,
          progress: job.progress || '',
          protocol: job.protocol,
          leaseEpoch: job.leaseEpoch ?? undefined,
        });
        if (res.ok) {
          job.beats += 1;
          job.beatErrors = 0;
          stats.beats += 1;
        } else if (isTerminalConflict(res)) {
          // v2.6.11（sec-v2611 P3-B）：板子已把任务标成终态，这是语义拒绝而非网络故障；
          // 停止心跳与本地执行，不累计 beatErrors，也不把日志写成“任务会停在 running”。
          log.info(`任务已是终态，停止心跳与本地执行 task=${job.taskId}`);
          try {
            job.controller.abort();
          } catch {
            /* ignore */
          }
          return;
        } else if (isFenceConflict(res)) {
          // Issue #10-1：租约 epoch 已过期/缺失 = 任务已被新 attempt 接管，立刻停止本地执行，绝不继续跑到结尾。
          const fcode = (res.data && (res.data.code || res.data.error)) || res.error || '';
          log.warn(`心跳被拒（${fcode}：lease_epoch 已失效，立即停止本地执行）task=${job.taskId}`);
          job.fencedOut = true;
          try {
            job.controller.abort();
          } catch {
            /* ignore */
          }
          return;
        } else if (isHolderConflict(res)) {
          // v2.6.27（安全审计 P1）：租约已被别的实例接手，再多等 3 次心跳
          // 就是 90 秒双执行窗口。holder 不一致必须立刻停本地执行。
          log.warn(`心跳被拒（holder 不一致，立刻停止本地执行）task=${job.taskId}`);
          try { job.controller.abort(); } catch { /* ignore */ }
          return;
        } else {
          job.beatErrors += 1;
          log.warn(`心跳失败 task=${job.taskId} status=${res.status} ${res.error}`);
        }
      } catch (err) {
        job.beatErrors += 1;
        log.warn(`心跳异常 task=${job.taskId} ${(err && err.message) || err}`);
      }
      // v2.6.6（外部审查 S-6）：连续 3 次心跳失败就本地取消，避免租约过期后
      // 任务被别的实例重新认领、同一 allowlist 脚本双跑。
      if (!job.done && job.beatErrors >= 3) {
        log.error(`心跳连续失败 ${job.beatErrors} 次，本地取消 task=${job.taskId}`);
        try {
          job.controller.abort();
        } catch {
          /* ignore */
        }
      }
      if (!job.done) scheduleBeat(job);
    }, beatMs);
    job.timer.unref?.();
  }

  function stopBeat(job) {
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
  }

  // 归一化只有一份（lib/dispatch-filter.js）：板子把 mode 截到 10 字符、Python 的
  // `.strip()` 不吃 BOM，手写第 N 份拷贝迟早和 Host 判据走偏（审计 P3）。
  function taskModeStage(task) {
    const mode = normalizeTaskMode(task && task.mode);
    if (mode === 'agent') return 'agent';
    if (isMaintMode(mode)) return 'maint';
    return 'exec';
  }

  // ── 一轮轮询 ────────────────────────────────────────────────────────────
  async function tick() {
    if (stopped) return { skipped: 'stopped', claimed: [] };
    if (mode !== 'on') {
      // drain：即使另一轮 tick 正在进行，也不认领新任务；此时只做终态 outbox 补写/清理（不阻塞调用方）。
      if (!tickInFlight) {
        tickInFlight = true;
        try {
          await flushOutbox({ maxAttempts: 1 });
          maybeCleanup();
        } finally {
          tickInFlight = false;
        }
      }
      return { skipped: 'mode', mode };
    }
    if (tickInFlight) return { skipped: TICK_IN_FLIGHT };
    tickInFlight = true;
    lastTickAt = now();
    try {
      // Issue #10-1：先补写待送达的终态结果（不接新任务时也补写，避免结果烂在本地）。
      await flushOutbox({ maxAttempts: 1 });
      maybeCleanup();
      if (jobs.size >= maxConcurrent) return { skipped: 'busy', running: jobs.size };

      const snap = await board.snapshot();
      if (!snap.ok) {
        consecutiveFailures += 1;
        stats.tickErrors += 1;
        lastError = `snapshot: ${snap.error}`;
        log.warn(`拉取看板失败（连续 ${consecutiveFailures} 次）：${snap.error}`);
        return { skipped: 'board', error: snap.error, backoffMs: backoffDelay() };
      }
      consecutiveFailures = 0;
      lastBoardOkAt = now();
      lastError = '';

      const tasks = taskList(snap.data && snap.data.tasks);
      // Issue #10-1：claim 响应丢失后，板端可能已把任务记在本实例名下（holder===instanceId）。
      // 下一次快照对账时直接转为执行，不白等整段租约；仅恢复 claimed（尚未开始执行）且租约未过期的任务。
      const adoptedOwn = [];
      if (!stopped && !stopping && mode === 'on') {
        for (const t of tasks) {
          if (jobs.size >= maxConcurrent) break;
          if (!t || String(t.holder || '') !== instanceId) continue;
          if (String(t.status || '') !== 'claimed') continue;
          if (machineKey(t.machine) !== machineKey(machine)) continue;
          if (jobs.has(t.id)) continue;
          if (hasPendingOutbox(t.id)) continue;
          let known = null;
          if (journal) {
            try { known = journal.getClaim(t.id); } catch { known = null; }
          }
          if (known) continue; // 启动时由 reconcileJournalClaims 处理，避免重复恢复
          const leaseUntilMs = Number(t.lease_until || 0) * 1000;
          if (leaseUntilMs && leaseUntilMs <= now()) continue;
          const lease = parseLeaseFromTask(t);
          const attemptId = newAttemptId(t.id, lease.leaseEpoch);
          recordClaimSafe(t.id, { attemptId, holder: instanceId, leaseEpoch: lease.leaseEpoch, protocol: lease.protocol });
          stats.claimed += 1;
          stats.claimsRecovered += 1;
          log.info(`对账恢复：板端已由本实例持有 task=${t.id} epoch=${lease.leaseEpoch ?? 'legacy'}（claim 响应曾丢失）`);
          startJob(t, { attemptId, holder: instanceId, leaseEpoch: lease.leaseEpoch, protocol: lease.protocol, recovered: true });
          adoptedOwn.push(t.id);
        }
      }
      const candidates = tasks
        .filter((t) => isClaimable(t, { machine, jobs }))
        .filter((t) => !adoptedOwn.includes(t.id))
        .sort(sortByCreatedAt);
      const started = [];
      // v2.6.28（安全审计 C-2）：claimOne 非 409 错误返回 backoffMs，这里要传播到
      // tick 的返回值，loop 才走 backoffDelay 而不是 pollMs。
      let claimBackoffMs = 0;
      for (const task of candidates) {
        if (jobs.size >= maxConcurrent) break;
        if (mode !== 'on') break;
        // v2.9.9（P2 stop/tick 竞态）：stop() 可能在两轮 claim 之间介入，立刻停止认领。
        if (stopped || stopping) break;
        const res = await claimOne(task);
        if (res.started) started.push(task.id);
        else if (res.stop) {
          if (res.backoffMs) claimBackoffMs = res.backoffMs;
          break;
        }
      }
      if (started.length) log.info(`本轮认领 ${started.length} 个：${started.join(', ')}`);
      const recoveredField = adoptedOwn.length ? { recovered: adoptedOwn } : {};
      if (claimBackoffMs) return { claimed: started, candidates: candidates.length, backoffMs: claimBackoffMs, ...recoveredField };
      return { claimed: started, candidates: candidates.length, ...recoveredField };
    } finally {
      tickInFlight = false;
    }
  }

  // ── 本地 journal / outbox 辅助 ──────────────────────────────────────────
  function hasPendingOutbox(taskId) {
    if (memoryOutbox.has(taskId)) return true;
    if (!journal) return false;
    try {
      return journal.listOutbox().some((e) => e.taskId === taskId);
    } catch {
      return false;
    }
  }

  function maybeCleanup(force = false) {
    if (!journal) return;
    const ts = now();
    if (!force && ts - lastCleanupAt < journalCleanupMs) return;
    lastCleanupAt = ts;
    try {
      const r = journal.cleanupExpired();
      if (!r || !r.ok) {
        noteJournalIssue('cleanupExpired', (r && r.error) || 'failed');
        return;
      }
      if (r.removedOutbox || r.removedClaims || r.removedQuarantine || r.removedOrphans) {
        log.warn(`worker journal 清理：expiredClaims=${r.removedClaims} expiredOutbox=${r.removedOutbox} expiredQuarantine=${r.removedQuarantine || 0} orphanPayloads=${r.removedOrphans}`);
      }
    } catch (err) {
      noteJournalIssue('cleanupExpired', (err && err.message) || err);
    }
  }

  /**
   * 启动对账：读取本地 journal 的 claim 记录，逐条与板端快照比对。
   *   · phase=claimed（claim 落盘后、执行前中断）且板端仍由该 holder/epoch 持有且租约未过期 → 恢复执行；
   *   · phase=running（执行中进程退出，结果未知）→ 绝不重跑，入 outbox 标 blocked 交人工确认；
   *   · 板端已终态 / 被他人持有 / epoch 已变 → 安静清理本地记录。
   */
  async function reconcileJournalClaims() {
    if (!journal) return { adopted: [], dropped: [], blocked: [] };
    if (stopped || stopping || mode !== 'on') return { skipped: 'mode', adopted: [], dropped: [], blocked: [] };
    let claims = [];
    try {
      claims = journal.listClaims();
    } catch (err) {
      noteJournalIssue('listClaims', (err && err.message) || err);
      return { error: (err && err.message) || String(err) };
    }
    const outboxIds = new Set();
    try {
      for (const e of journal.listOutbox()) outboxIds.add(e.taskId);
    } catch { /* ignore */ }
    const pending = claims.filter((c) => c && c.taskId && c.attemptId && c.phase !== 'pending' && !outboxIds.has(c.taskId));
    if (!pending.length) return { adopted: [], dropped: [], blocked: [] };
    let snap = null;
    try { snap = await board.snapshot(); } catch { snap = null; }
    if (!snap || !snap.ok) {
      const why = (snap && snap.error) || 'snapshot-failed';
      log.warn(`journal 对账跳过（看板不可达）：${why}`);
      return { error: why, adopted: [], dropped: [], blocked: [] };
    }
    const tasks = taskList(snap.data && snap.data.tasks);
    const adopted = [];
    const dropped = [];
    const blocked = [];
    for (const c of pending) {
      const t = tasks.find((x) => x && x.id === c.taskId);
      const drop = () => {
        try { journal.dropClaim(c.taskId, c.attemptId); } catch { /* ignore */ }
        dropped.push(c.taskId);
      };
      if (!t) { drop(); continue; }
      const st = String(t.status || '');
      if (st === 'done' || st === 'failed' || st === 'blocked' || st === 'superseded' || st === 'queued') { drop(); continue; }
      if (machineKey(t.machine) !== machineKey(machine)) { drop(); continue; }
      if (String(t.holder || '') !== c.holder) { drop(); continue; }
      const lease = parseLeaseFromTask(t);
      if ((lease.leaseEpoch ?? null) !== (c.leaseEpoch ?? null)) { drop(); continue; }
      const leaseUntilMs = Number(t.lease_until || 0) * 1000;
      const leaseExpired = leaseUntilMs > 0 && leaseUntilMs <= now();
      if (c.phase === 'claimed') {
        if (!leaseExpired && (st === 'claimed' || st === 'running') && jobs.size < maxConcurrent
            && !jobs.has(t.id) && mode === 'on' && !stopped) {
          stats.claimed += 1;
          stats.claimsRecovered += 1;
          log.info(`journal 对账恢复认领 task=${c.taskId} epoch=${c.leaseEpoch ?? 'legacy'}（claim 已落盘，尚未开始执行）`);
          adopted.push(c.taskId);
          startJob(t, { attemptId: c.attemptId, holder: c.holder, leaseEpoch: c.leaseEpoch, protocol: c.protocol, recovered: true });
        } else if (leaseExpired) {
          // 过期认领交给 recoverOrphans 保守处置（agent → blocked agent-stale-unknown），成功后 dropClaim。
          continue;
        } else {
          drop();
        }
        continue;
      }
      // phase=running：上次进程在执行中退出（结果未知）→ 绝不重跑，入 outbox 标 blocked。
      if (st === 'claimed' || st === 'running' || st === 'stale') {
        const taskMode = normalizeTaskMode(t.mode);
        const reason = taskMode === 'agent' ? 'agent-stale-unknown' : 'orphan-unknown';
        const statusOut = 'blocked';
        const note = `${preamble} stage=claim reason=${reason}（重启发现上次执行中断，结果未知；不自动重跑，请人工核对后显式重新派单）`;
        let enq = null;
        try {
          enq = journal.enqueueOutcome({
            taskId: c.taskId,
            attemptId: c.attemptId,
            machine,
            holder: c.holder,
            leaseEpoch: c.leaseEpoch,
            protocol: c.protocol,
            body: { status: statusOut, note, reason },
          });
        } catch (err) {
          noteJournalIssue('enqueueOutcome', (err && err.message) || err);
        }
        if (!enq || !enq.ok) {
          if (enq) noteJournalIssue('enqueueOutcome', enq.error || 'failed');
          continue;
        }
        const flushed = await flushOutbox({ only: { taskId: c.taskId, attemptId: c.attemptId }, maxAttempts: 1, ignoreNext: true });
        blocked.push({
          taskId: c.taskId,
          status: statusOut,
          reason,
          delivered: Boolean(flushed && flushed.entryResult && flushed.entryResult.ok),
        });
      } else {
        drop();
      }
    }
    return { adopted, dropped, blocked };
  }

  // ── 孤儿任务：重启后接管，但绝不重放 ────────────────────────────────────
  async function recoverOrphans() {
    if (config.orphanPolicy === 'ignore') return { skipped: 'policy' };
    const snap = await board.snapshot();
    if (!snap.ok) {
      log.warn(`孤儿检查跳过（看板不可达）：${snap.error}`);
      return { error: snap.error };
    }
    const tasks = taskList(snap.data && snap.data.tasks);
    const holderPrefix = `${workerId}/`;
    const mine = tasks.filter((t) => {
      if (!['claimed', 'running', 'stale'].includes(String(t.status || ''))) return false;
      if (machineKey(t.machine) !== machineKey(machine)) return false;
      if (jobs.has(t.id)) return false;
      const taker = String(t.taker || '').trim();
      if (taker && machineKey(taker) !== machineKey(machine)) return false;
      // 归属只看结构化字段 holder（`<workerId>/<pid>-<rand>`）。
      // 没有 holder 的任务**不自动接管**：note 是任务书作者可写的自由文本，靠它判归属
      // 等于把「接管谁的任务」交给对方。这类任务留给人工/看板处理（0.1.0 明确不支持）。
      const holder = String(t.holder || '');
      if (!holder || !holder.startsWith(holderPrefix)) return false;
      // 本地 outbox 还有该任务的待补写终态结果：先让补写完成，不抢先把任务判成孤儿。
      if (hasPendingOutbox(t.id)) return false;
      return true;
    });
    const adopted = [];
    for (const task of mine) {
      const leaseUntilMs = Number(task.lease_until || 0) * 1000;
      if (leaseUntilMs && leaseUntilMs > now() - ORPHAN_GRACE_MS) {
        // 租约还在：可能是同机另一个活着的实例，别抢
        log.debug(`孤儿检查跳过 task=${task.id}（租约未过期）`);
        continue;
      }
      const rawStatus = String(task.status || '');
      const taskMode = normalizeTaskMode(task.mode);
      let status = 'blocked';
      let note = '';
      if (taskMode === 'exec' || taskMode === 'exec-legacy') {
        status = 'blocked';
        note =
          rawStatus === 'stale'
            ? `${preamble} stage=claim reason=orphan-stale（租约过期孤儿接管，exec 绝不重放，请人工确认）`
            : `${preamble} stage=claim reason=orphan（重启接管，未重放执行，请人工确认）`;
      } else if (taskMode === 'agent') {
        if (String(task.remote_id || '').trim()) {
          log.debug(`孤儿检查跳过 task=${task.id}（已有 remote_id，避免重派）`);
          continue;
        }
        // Issue #10-1：agent 过期/结果未知默认标 blocked（agent-stale-unknown），不再自动 requeue ——
        // agent 可能已产生副作用，自动重新排队会重复执行；只能由人工核对后显式重新派单/重跑。
        // orphanPolicy=requeue 仅为旧配置兼容保留（不报错），对 agent 不再生效。
        status = 'blocked';
        note = `${preamble} stage=claim reason=agent-stale-unknown（租约过期/结果未知：agent 可能已产生副作用，不自动重跑；请人工核对结果与工作区后显式重新派单）`;
      } else {
        status = 'blocked';
        note =
          rawStatus === 'stale'
            ? `${preamble} stage=claim reason=orphan-stale（租约过期孤儿接管，未重放执行，请人工确认）`
            : `${preamble} stage=claim reason=orphan（重启接管，未重放执行，请人工确认）`;
      }
      // fenced 任务必须带当前 lease_epoch；holder 用板端记录的原持有者（fenced 下 holder 仅观测字段）。
      const lease = parseLeaseFromTask(task);
      const markParams = { taskId: task.id, machine, status, note };
      if (lease.leaseEpoch !== null) markParams.leaseEpoch = lease.leaseEpoch;
      if (lease.protocol === WORKER_PROTOCOL) markParams.protocol = WORKER_PROTOCOL;
      let res;
      try { res = await board.mark(markParams); } catch (err) { res = { ok: false, status: 0, network: true, error: (err && err.message) || String(err) }; }
      if (res.ok) {
        adopted.push(task.id);
        if (journal) {
          try { journal.dropClaim(task.id); } catch { /* ignore */ }
        }
        log.warn(`孤儿任务 task=${task.id} → ${status}`);
      } else {
        log.warn(`孤儿任务接管失败 task=${task.id} ${res.error}`);
      }
    }
    return { adopted, checked: mine.length };
  }

  // ── 主循环 ──────────────────────────────────────────────────────────────
  // gen 是本循环的代号：只有仍等于 loopGeneration 的循环才允许继续，避免旧 loop
  // 与新 loop 并存（resume-after-stop 竞态，P3）。
  async function loop(gen) {
    loopsActive += 1;
    if (loopsActive > loopsPeak) loopsPeak = loopsActive;
    try {
      while (running && gen === loopGeneration) {
        let delay = pollMs;
        try {
          const res = await tick();
          if (res && res.backoffMs) delay = res.backoffMs;
        } catch (err) {
          stats.tickErrors += 1;
          consecutiveFailures += 1;
          lastError = `tick: ${(err && err.message) || err}`;
          log.error(`轮询异常：${(err && err.message) || err}`);
          delay = backoffDelay();
        }
        if (!running || gen !== loopGeneration) break;
        await sleepInterruptible(delay);
      }
    } finally {
      loopsActive -= 1;
    }
  }

  // 统一的起循环入口：分配新代号、登记 loopPromise，并在其结算时置 loopSettled。
  // stop() 仍 await loopPromise 等它退出；resume() 靠 loopSettled 判断旧 loop 是否还在。
  function launchLoop() {
    const gen = ++loopGeneration;
    loopSettled = false;
    const p = loop(gen);
    loopPromise = p;
    p.then(
      () => {},
      (err) => log.error(`主循环退出：${(err && err.message) || err}`),
    ).finally(() => {
      // 只有当它仍是当前循环时才标记已结算（旧 loop 迟到的结算不能覆盖新 loop 的状态）。
      if (loopGeneration === gen) loopSettled = true;
    });
    return p;
  }

  async function start() {
    if (running) return { ok: true, already: true };
    if (mode === 'off') return { ok: false, reason: 'mode-off' };
    running = true;
    autoLoop = true;
    stopped = false;
    stopping = false;
    // v2.9.9（P3）：记录曾经启动过，stop 后 resume 才能重新拉起主循环。
    everStarted = true;
    // Issue #10-1：启动时先清理过期 journal，再补写 pending outbox → 对账 claim → 保守处理孤儿。
    maybeCleanup(true);
    if (recoverOnStart) {
      orphanRecovery = (async () => {
        await flushOutbox({ maxAttempts: 1, ignoreStop: true });
        try {
          const rec = await reconcileJournalClaims();
          if (rec && ((rec.adopted && rec.adopted.length) || (rec.blocked && rec.blocked.length))) {
            log.info(`journal 对账完成：adopted=${(rec.adopted || []).join(',') || '-'} blocked=${(rec.blocked || []).map((b) => b.taskId).join(',') || '-'}`);
          }
        } catch (err) {
          log.warn(`journal 对账异常：${(err && err.message) || err}`);
        }
        return recoverOrphans();
      })().catch((err) => {
        log.warn(`孤儿检查异常：${(err && err.message) || err}`);
        return { error: (err && err.message) || String(err) };
      });
    } else {
      flushOutbox({ maxAttempts: 1, ignoreStop: true }).catch(() => {});
    }
    launchLoop();
    log.info(
      `worker 启动 machine=${machine} board=${sanitizeUrl(config.boardUrl)} mode=${mode} maxConcurrent=${maxConcurrent} allowlist=${(config.allowlist || []).length}`,
    );
    return { ok: true, machine, instanceId };
  }

  async function stop(options = {}) {
    running = false;
    autoLoop = false;
    stopped = true;
    // v2.9.9（P2 stop/tick 竞态）：stopping 覆盖整个 stop 异步过程。与 stopped 一起，
    // 让在飞的 tick / claimOne 在认领成功后能识别「已进入停止」并放弃 startJob。
    stopping = true;
    if (wake) wake();
    const waitMs = Number.isFinite(options.waitMs) ? options.waitMs : 0;
    if (loopPromise) {
      await Promise.race([loopPromise.catch(() => {}), sleep(Math.max(1, waitMs === 0 ? 1 : waitMs || 1500))]);
    }
    // 先 abort 所有在跑的任务：触发 executeTask 的 abort 监听，让它尽快返回，
    // 这样 finishTask/markWithRetry 才能开始（或继续）收尾。
    for (const job of jobs.values()) {
      stopBeat(job);
      // v2.6.6 复审 P2-5：停止心跳但子进程还在跑，租约过期会被别的实例重认领 → 双执行。
      try { job.controller.abort(); } catch { /* ignore */ }
    }
    // v2.6.28（安全审计 C-16）：flush 待回写状态——等在跑的 finishTask/markWithRetry 完成。
    // abort 已触发 executeTask 返回，这里只等收尾（markWithRetry 的退避 sleep 已被改成
    // 可中断，每 100ms 查 stopped，stop 后不会睡满整个退避，最多 ~100ms 即返回）。
    // 3 秒兜底防止异常场景卡住 stop。
    if (jobs.size > 0) {
      const pending = [...jobs.values()].map((j) => j.promise || Promise.resolve());
      await Promise.race([Promise.all(pending), sleep(3000)]);
    }
    log.info('worker 停止');
    // stop 过程结束：stopped 保持 true（直到 resume/start 清除），stopping 归位。
    stopping = false;
    return { ok: true, running: jobs.size };
  }

  /** 把手上的任务做完，但不接新的（升级前用）。 */
  async function drain(options = {}) {
    mode = 'drain';
    log.info('worker 进入 drain：不再接新任务');
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 0;
    if (!timeoutMs) return { ok: true, mode };
    const drained = await waitForIdle({ timeoutMs });
    return { ok: drained, mode, running: jobs.size };
  }

  function resume() {
    mode = 'on';
    stopped = false;
    stopping = false;
    // v2.9.9（P3 resume-after-stop）：stop() 之后主循环已经退出（while(running)），
    // 旧版只在 autoLoop 为真时重启，而 stop() 会把 autoLoop 也置 false ⇒ resume 永远恢复不了。
    // 现在记录 everStarted：只要曾经 start() 过，stop 之后 resume 就重新拉起主循环。
    // 纯手动 tick 的场景（单测、worker_control tick，从未 start）everStarted=false，
    // 不会拉起后台循环去和调用方的 tick 抢任务。
    if (!running && everStarted) {
      if (loopSettled) {
        // 旧主循环已结算：直接同步重建，保持原有同步语义。
        running = true;
        autoLoop = true;
        launchLoop();
        log.info('worker 主循环已重启（resume）');
      } else {
        // v2.9.9（P3）：stop() 用了很小的 waitMs 就返回、旧主循环还在收尾（如有慢 tick 在飞）。
        // 此时若立刻 running=true 并起新 loop，旧 loop 会在下一轮 while 检查处看到 running
        // 仍为真而继续，导致两个主循环并存（多一个空转轮询）。先带上界等旧 loop 结算，
        // 再 running=true 并重建循环；上界到期兜底靠 loopGeneration，使旧 loop 在下一轮退出。
        log.info('worker 检测到旧主循环仍在退出，等待其结算后重启（resume）');
        const prev = loopPromise;
        Promise.race([prev ? prev.catch(() => {}) : Promise.resolve(), defaultSleep(2000)])
          .then(() => {
            // await 期间可能又被 stop()：此时不再拉起新循环。
            if (running || stopped || !everStarted) return;
            running = true;
            autoLoop = true;
            launchLoop();
            log.info('worker 主循环已重启（resume）');
          })
          .catch((err) => log.error(`resume 重启主循环异常：${(err && err.message) || err}`));
      }
    } else if (wake) {
      wake();
    }
    log.info('worker 恢复接单');
    return { ok: true, mode, running };
  }

  async function waitForIdle(options = {}) {
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 30000;
    const startedAt = now();
    while (jobs.size > 0) {
      if (now() - startedAt >= timeoutMs) return false;
      await sleep(50);
    }
    return true;
  }

  function cancelTask(taskId) {
    const job = jobs.get(String(taskId || ''));
    if (!job) return { ok: false, error: 'not-running', taskId };
    try {
      job.controller.abort();
    } catch {
      /* ignore */
    }
    log.warn(`取消任务 task=${taskId}`);
    return { ok: true, taskId };
  }

  function status() {
    const memQEntries = [...memoryQuarantine.values()].map((q) => ({
      id: q.id, taskId: q.taskId, attemptId: q.attemptId, status: q.status, reasonCode: q.reasonCode,
      httpStatus: q.httpStatus, ticketState: q.ticketState, requiresMaintTicket: q.requiresMaintTicket,
      detail: q.detail, file: '', createdAt: q.createdAt, quarantinedAt: q.quarantinedAt, attempts: q.attempts,
    }));
    let journalStatus = {
      enabled: false, claims: 0, pending: memoryOutbox.size, pendingTasks: [...memoryOutbox.keys()],
      quarantined: memQEntries.length, quarantinedTasks: [...new Set(memQEntries.map((q) => q.taskId))],
      quarantineEntries: memQEntries.slice(-10), diagnostics: [], loadIssue: null, degraded: true, lastError: journalLastError,
    };
    if (journal) {
      try {
        const st = journal.status();
        const diskQ = Array.isArray(st.quarantineEntries) ? st.quarantineEntries : [];
        const diskQTasks = Array.isArray(st.quarantinedTasks) ? st.quarantinedTasks : diskQ.map((q) => q.taskId);
        const mergedTasks = [...new Set([...diskQTasks, ...memQEntries.map((q) => q.taskId)])];
        const mergedEntries = [...diskQ, ...memQEntries.filter((mq) => !diskQ.some((dq) => dq.taskId === mq.taskId && dq.attemptId === mq.attemptId))];
        journalStatus = {
          ...st, dir: 'journal',
          pending: Math.max(Number(st.pending) || 0, memoryOutbox.size),
          quarantined: Math.max(Number(st.quarantined) || 0, mergedTasks.length),
          quarantinedTasks: mergedTasks,
          quarantineEntries: mergedEntries.slice(-10),
          degraded: journalDegraded || Boolean(st.degraded),
          lastError: journalLastError || undefined,
        };
      } catch (err) {
        journalStatus = { ...journalStatus, lastError: (err && err.message) || String(err) };
      }
    }
    return {
      ok: true,
      machine,
      workerId,
      instanceId,
      // Issue #10-2：本 Worker 的协议版本（新板据此开启 fencing；旧板忽略）。
      protocol: WORKER_PROTOCOL,
      fencing: true,
      mode,
      running,
      // v2.9.9（P3）：主循环并发自检——正常只应有 1 个 loop 存活；peak 用于回归测试
      // 断言 resume-after-stop 之后任何时刻都不并存第二个主循环（仅诊断字段）。
      loopActive: loopsActive,
      loopPeak: loopsPeak,
      boardUrl: sanitizeUrl(config.boardUrl),
      maxConcurrent,
      pollMs,
      beatMs,
      leaseMinutes,
      approvalMode: config.approvalMode,
      allowInline: Boolean(config.allowInline),
      allowlist: config.allowlist || [],
      orphanPolicy: config.orphanPolicy,
      jobs: [...jobs.values()].map((j) => ({
        taskId: j.taskId,
        title: j.title,
        mode: j.mode,
        startedAt: j.startedAt,
        elapsedMs: now() - j.startedAt,
        beats: j.beats,
        beatErrors: j.beatErrors,
        progress: j.progress,
      })),
      stats: { ...stats },
      consecutiveFailures,
      lastTickAt,
      lastBoardOkAt,
      lastError,
      orphanRecovery: orphanRecovery ? 'scheduled' : 'none',
      journal: journalStatus,
      outboxPending: journalStatus.pending,
      outboxQuarantined: journalStatus.quarantined,
      warnings: [
        ...(journalStatus.permissionModel === 'windows-acl-inheritance' ? [journalStatus.permissionNotice || 'Windows 下 journal 权限依赖目录 ACL'] : []),
        ...(journalDegraded ? ['worker journal 处于降级状态（内存兜底），请检查 worker.stateDir 可写性与日志'] : []),
        ...(journalStatus.quarantined > 0
          ? [`存在 ${journalStatus.quarantined} 条维护任务 done 回执因票据缺失/校验失败被隔离保留（任务：${journalStatus.quarantinedTasks.slice(0, 5).join(', ')}），未丢弃结果，请人工核对板端状态与 journal/quarantine 记录`]
          : []),
      ],
      now: now(),
    };
  }

  return {
    start,
    stop,
    drain,
    resume,
    tick,
    status,
    cancelTask,
    waitForIdle,
    recoverOrphans,
    flushOutbox,
    reconcileJournalClaims,
    get journal() {
      return journal;
    },
    get instanceId() {
      return instanceId;
    },
    get workerId() {
      return workerId;
    },
    get machine() {
      return machine;
    },
    get jobs() {
      return jobs;
    },
    get mode() {
      return mode;
    },
  };
}
