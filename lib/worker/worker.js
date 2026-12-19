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
// v2.10.3（SEC-14）：boardUrl 可能含 userinfo / query token，日志与 worker_status 输出
// 统一复用 maintenance.js 的 sanitizeUrl（唯一实现，避免两处各写一份规则）。
import { sanitizeUrl } from './maintenance.js';

export const TERMINAL_STATUSES = new Set(['done', 'failed', 'blocked']);
const BOARD_TERMINAL_STATUSES = new Set(['done', 'failed', 'blocked', 'superseded']);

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

  const jobs = new Map();
  const stats = { claimed: 0, done: 0, failed: 0, blocked: 0, claimErrors: 0, tickErrors: 0, beats: 0 };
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
  async function claimOne(task) {
    const res = await board.claim({
      taskId: task.id,
      machine,
      holder: instanceId,
      minutes: leaseMinutes,
      note: preamble,
      // G-03：声明本 worker 会在完成时带回 maint_ticket；board 据此拒绝缺票完成。
      maintReceiptVersion: 1,
    });
    if (!res.ok) {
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
    startJob(task);
    return { started: true };
  }

  function oneLineSafe(text, max) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length <= max ? t : t.slice(0, max - 1) + '…';
  }

  // ── 任务生命周期 ────────────────────────────────────────────────────────
  function startJob(task) {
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
    };
    jobs.set(task.id, job);

    const promise = (async () => {
      try {
        await markRunning(task, job);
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
    const res = await board.mark({
      taskId: task.id,
      machine,
      holder: instanceId,
      status: 'running',
      note: `${preamble} stage=${stage} title=${oneLineSafe(task.title, 60)}`,
    });
    if (!res.ok) {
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
    const mask = (text) => maskText(String(text || ''), { secrets: [config.token], home: os.homedir() });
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

    const res = await markWithRetry(task.id, body);
    const durationMs = now() - job.startedAt;
    if (res.ok) {
      stats[status] = (stats[status] || 0) + 1;
      log.info(`任务结束 task=${task.id} status=${status} dur=${durationMs}ms`);
    } else if (isTerminalConflict(res)) {
      log.info(`任务已在板上终结，跳过收尾回写 task=${task.id} status=${status}`);
    } else {
      stats.tickErrors += 1;
      lastError = `mark: ${res.error}`;
      log.error(`回写失败 task=${task.id} status=${status} ${res.error}（任务会停在 running，等租约过期后由孤儿策略接管）`);
    }
  }

  /** 只在网络/5xx/429 上重试：4xx 是语义错误，重试无意义（board 的 409 也是一样）。 */
  async function markWithRetry(taskId, body, attempts = 3) {
    let last = null;
    for (let i = 0; i < attempts; i++) {
      last = await board.mark({ taskId, machine, holder: instanceId, ...body });
      if (last.ok) return last;
      const retryable = last.network || last.status === 429 || last.status >= 500;
      if (!retryable) return last;
      // v2.6.28（安全审计 C-16）：退避 sleep 改为可中断（每 100ms 查 stopped），
      // stop() 时 markWithRetry 快速返回，不再睡满整个退避。
      if (i < attempts - 1) await sleepForMark(Math.min(5000, 400 * 2 ** i));
    }
    return last;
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
          holder: instanceId,
          minutes: leaseMinutes,
          progress: job.progress || '',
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
        } else if (res.status === 409 && /holder|占位|不一致/.test(String(res.error || '') + String((res.data || {}).error || ''))) {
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
    if (tickInFlight) return { skipped: TICK_IN_FLIGHT };
    tickInFlight = true;
    lastTickAt = now();
    try {
      if (mode !== 'on') return { skipped: 'mode', mode };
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
      const candidates = tasks.filter((t) => isClaimable(t, { machine, jobs })).sort(sortByCreatedAt);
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
      if (claimBackoffMs) return { claimed: started, candidates: candidates.length, backoffMs: claimBackoffMs };
      return { claimed: started, candidates: candidates.length };
    } finally {
      tickInFlight = false;
    }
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
      return Boolean(holder) && holder.startsWith(holderPrefix);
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
        if (rawStatus === 'stale' || config.orphanPolicy === 'requeue') {
          status = 'queued';
          note = `${preamble} stage=claim reason=orphan-requeue（重启接管，重新排队）`;
        } else {
          status = 'blocked';
          note = `${preamble} stage=claim reason=orphan（重启接管，未重放执行，请人工确认）`;
        }
      } else {
        status = 'blocked';
        note =
          rawStatus === 'stale'
            ? `${preamble} stage=claim reason=orphan-stale（租约过期孤儿接管，未重放执行，请人工确认）`
            : `${preamble} stage=claim reason=orphan（重启接管，未重放执行，请人工确认）`;
      }
      // 不带 holder：老实例 id 已失效，带上会 409
      const res = await board.mark({ taskId: task.id, machine, status, note });
      if (res.ok) {
        adopted.push(task.id);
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
    if (recoverOnStart) {
      orphanRecovery = recoverOrphans().catch((err) => {
        log.warn(`孤儿检查异常：${(err && err.message) || err}`);
        return { error: (err && err.message) || String(err) };
      });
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
    return {
      ok: true,
      machine,
      workerId,
      instanceId,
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
