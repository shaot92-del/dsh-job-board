// agent 任务的**本机**人工审批（milestone 2 第 4 层）。
//
// 为什么不用「任务 note 里带一个标记」：看板的 note 是提交者能写、worker 回写时也会写的
// 同一个字段。于是任何能提交/重派任务的人，只要把 marker 抄进 note 就能自己批自己
// （第一遍审计实测：第一次 blocked 的 note 原样当新任务 note 再派一次 → done）。
//
// 真正的边界是「谁在这台机器上」：审批记录只落在本机 stateDir，由本机操作者通过
// `worker_control action=approve taskId=…` 写下，并且**绑定提示词指纹**——
// 批准过 A 提示词，换成 B 提示词要重新批。看板侧的提交者拿不到这个文件。
//
// 指纹归一化必须与执行侧一致：执行用的是任务书 trim 后的文本，而看板快照里的 goal
// 可能带首尾空白/换行——两边不一致会让合法任务永远 `fingerprint-mismatch`
// （第二遍审计 P2-A 实测）。所以 promptFingerprint 自己先做 trim + 空白折叠。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock, sleepSync } from '../state-file.mjs';
import { normalizeAgentTools } from './agent-gate.js';

export const APPROVALS_FILE = 'agent-approvals.json';

/** 审批有效期：批过 24 小时没派来的任务要重新批（避免一条旧批准被反复利用）。 */
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/** 最多保留多少条记录（超出按时间淘汰最旧的）。 */
export const MAX_APPROVALS = 200;

/** 指纹用的提示词归一化：与执行侧一致（trim + 折叠内部空白）。 */
export function normalizeGoalForFingerprint(goal) {
  const text = typeof goal === 'string' ? goal : goal === undefined || goal === null ? '' : String(goal);
  return text.trim().replace(/\s+/g, ' ');
}

/**
 * 指纹长度（hex 字符）。v2.7.0（安全审计 S-9）：16 → 32，即 128 bit。
 * 旧记录仍是 16 位，读取时按旧算法前缀比对，命中后就地升级（见 check()）。
 */
export const FP_HEX_LEN = 32;

/**
 * R-04b：构造审批指纹的扩展维度（record 与 check 两侧必须调用同一函数，避免漂移）。
 * tools 用 normalizeAgentTools 归一化后排序，保证同一配置稳定同值。
 */
export function approvalExtras(config, task) {
  const cfg = config && typeof config === 'object' ? config : {};
  const t = task && typeof task === 'object' ? task : {};
  const tools = normalizeAgentTools(cfg.agentTools).tools.allowedPresets.slice().sort();
  const workspace = asString(t.cwd).trim() || asString(t.workspace).trim() || asString(cfg.agentCwdRoot).trim();
  return {
    preset: asString(cfg.agentPreset),
    tools,
    workspace,
    machine: asString(cfg.machine),
  };
}

/** 旧版 v1 指纹（32 hex，只绑 goal/model/provider）：用于兼容升级前的 32 位记录。 */
function promptFingerprintV1(goal, model, provider) {
  const material = JSON.stringify([
    normalizeGoalForFingerprint(goal),
    asString(model),
    asString(provider),
  ]);
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, FP_HEX_LEN);
}

/**
 * 提示词指纹：审批绑定的是「这条任务书 + 路由 + 执行环境（preset/tools/workspace/machine）」。
 * 换成别的提示词/模型/provider/preset/tools/workspace/machine 必须重新审批。
 *
 * 结构化输入用 JSON 数组编码，避免 NUL 等合法字符让字段切分发生歧义。
 * 未传 extras 时回退 v1 口径（兼容旧调用方）；传入 extras 对象时启用 v2 口径。
 */
export function promptFingerprint(goal, model, provider, extras) {
  if (extras === undefined || extras === null) {
    return promptFingerprintV1(goal, model, provider);
  }
  const ex = typeof extras === 'object' ? extras : {};
  const tools = Array.isArray(ex.tools) ? ex.tools.map(asString).filter(Boolean).slice().sort() : [];
  const material = JSON.stringify([
    normalizeGoalForFingerprint(goal),
    asString(model),
    asString(provider),
    asString(ex.preset),
    tools,
    asString(ex.workspace),
    asString(ex.machine),
  ]);
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, FP_HEX_LEN);
}

/** 旧版指纹（只绑 goal）的 32 hex：只为兼容升级前的 16 位记录。 */
function legacyFingerprint(goal) {
  return crypto.createHash('sha256').update(normalizeGoalForFingerprint(goal), 'utf8').digest('hex').slice(0, FP_HEX_LEN);
}

/**
 * 记录指纹与当前任务是否匹配。
 * @param {boolean} [allowLegacyUpgrade=false] 显式开启迁移模式时才允许旧 16/v1 32 hex 记录升级到 v2；
 *   默认 fail-closed：带 extras 的 v2 校验绝不接受未绑定 preset/tools/workspace/machine 的旧记录。
 * @returns {{ok: boolean, fp: string, upgrade: boolean}}
 */
function matchFingerprint(recorded, goal, model, provider, extras, allowLegacyUpgrade = false) {
  const fp = promptFingerprint(goal, model, provider, extras);
  if (recorded === fp) return { ok: true, fp, upgrade: false };
  const hasExtras = extras !== undefined && extras !== null;
  if (allowLegacyUpgrade) {
    if (typeof recorded === 'string' && recorded.length === FP_HEX_LEN && recorded === promptFingerprintV1(goal, model, provider)) {
      return { ok: true, fp, upgrade: true };
    }
  }
  // 无 extras 的旧 3 参调用（如 S-9 兼容）或显式开启 allowLegacyUpgrade 时允许 16 位旧记录升级。
  if ((!hasExtras || allowLegacyUpgrade) && typeof recorded === 'string' && recorded.length === 16 && legacyFingerprint(goal).slice(0, 16) === recorded) {
    return { ok: true, fp, upgrade: true };
  }
  return { ok: false, fp, upgrade: false };
}

function asString(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * @param {{stateDir?: string, now?: Function, fsImpl?: object, log?: object, ttlMs?: number}} opts
 * @returns {{record: Function, revoke: Function, check: Function, list: Function, count: Function, file: string, writeFailed: Function}}
 */
export function createAgentApprovals(opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const log = opts.log || { warn() {}, debug() {} };
  const ttlMs = Number(opts.ttlMs) > 0 ? Math.floor(Number(opts.ttlMs)) : APPROVAL_TTL_MS;
  const allowLegacyUpgrade = opts.allowLegacyUpgrade === true;
  const dir = asString(opts.stateDir).trim();
  const file = dir ? path.join(dir, APPROVALS_FILE) : '';
  // 没有 stateDir 就只在进程内记（重启即失效）：审批本来就该是「本机、当下」的决定
  let memory = {};
  // memory 只在无 stateDir 时作为存储；有文件时始终从磁盘读，未落盘变更绝不参与 check。
  let dirty = false;
  // 写盘失败时被删掉的 taskId：文件里还留着旧记录，读的时候必须遮掉（否则撤销静默失效）
  const tombstones = new Set();

  function readFileAll() {
    if (!file) return {};
    try {
      const raw = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out = {};
      for (const key of Object.keys(raw)) {
        const item = raw[key];
        if (!item || typeof item !== 'object') continue;
        const at = Number(item.at);
        const fp = asString(item.fp);
        if (!Number.isFinite(at) || !fp) continue;
        out[key] = { at: Math.floor(at), fp };
      }
      return out;
    } catch {
      // 读不到/损坏：当作「没有任何审批」。这是 fail closed 的方向（少批比多批安全）。
      return {};
    }
  }

  function readAll() {
    if (!file) {
      const out = { ...memory };
      for (const id of tombstones) delete out[id];
      return out;
    }
    const fromFile = readFileAll();
    for (const id of tombstones) delete fromFile[id];
    return fromFile;
  }

  function writeAll(all) {
    // 只保留最近 MAX_APPROVALS 条，按 at 降序
    const entries = Object.entries(all)
      .sort((a, b) => (b[1] && b[1].at ? b[1].at : 0) - (a[1] && a[1].at ? a[1].at : 0))
      .slice(0, MAX_APPROVALS);
    const next = Object.fromEntries(entries);
    if (!file) {
      memory = next;
      dirty = false;
      tombstones.clear();
      return { ok: true, file: '' };
    }
    try {
      fsImpl.mkdirSync(dir, { recursive: true });
      // v2.6.19：tmp 名带 pid（已在 withFileLock 内互斥）；Windows EPERM/EBUSY 退避重试并清理残留 tmp
      const tmp = `${file}.${process.pid}.tmp`;
      fsImpl.writeFileSync(tmp, `${JSON.stringify(next)}\n`, 'utf8');
      const waits = [20, 50, 100];
      let lastErr = null;
      for (let i = 0; i <= waits.length; i += 1) {
        try {
          fsImpl.renameSync(tmp, file);
          lastErr = null;
          break;
        } catch (renErr) {
          lastErr = renErr;
          const code = String((renErr && renErr.code) || '');
          if (!/^(EPERM|EBUSY|EACCES)$/.test(code) || i === waits.length) break;
          sleepSync(waits[i]);
        }
      }
      if (lastErr) {
        try { if (typeof fsImpl.rmSync === 'function') fsImpl.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        throw lastErr;
      }
      memory = next;
      dirty = false;
      tombstones.clear();
      return { ok: true, file };
    } catch (err) {
      // 不能假装成功：操作者会以为批过了，而重启后记录消失（第二遍审计 P2-C）。
      log.warn(`agent 审批写盘失败（本次仅在进程内生效，重启即失效）：${(err && err.message) || err}`);
      dirty = true;
      // 对外只回错误码：err.message 里带本机绝对路径（第三遍审计 N2 实测 ENOTDIR 泄漏 stateDir）
      const code = err && err.code ? String(err.code) : '';
      return { ok: false, file, error: code ? `写盘失败（${code}）` : '写盘失败（原因见本机日志）' };
    }
  }

  /** 记一条审批：taskId + 该任务（goal/model/provider/extras）的提示词指纹。 */
  function recordUnlocked(taskId, goal, model, provider, extras) {
    const id = asString(taskId).trim();
    if (!id) return { ok: false, reason: 'task-id-empty' };
    const all = readAll();
    all[id] = { at: now(), fp: promptFingerprint(goal, model, provider, extras) };
    const written = writeAll(all);
    return {
      ok: written.ok,
      taskId: id,
      fingerprint: all[id].fp,
      file: written.file,
      ...(written.ok ? {} : { error: written.error, inMemoryOnly: true }),
    };
  }

  /** 撤销：直接按 taskId 删本地记录（不依赖看板里任务还在不在）。 */
  function revokeUnlocked(taskId) {
    const id = asString(taskId).trim();
    const all = readAll();
    const had = Boolean(all[id]);
    if (!had) {
      // 之前撤销写盘失败时留了 tombstone：内存里没有、文件里可能还在，不能回「已处理」
      if (tombstones.has(id)) {
        return {
          ok: false,
          taskId: id,
          revoked: false,
          inMemoryOnly: true,
          error: '撤销未写进磁盘（重启后记录可能还在）',
        };
      }
      return { ok: true, taskId: id, revoked: false };
    }
    // v2.6.6 复审 M5：同一指纹的记录一起撤 —— 否则 revoke(重派后的新 id)
    // 只删一条，其它同 goal 记录仍会把新任务放行。
    const fp = all[id].fp;
    const removed = Object.keys(all).filter((k) => k === id || (fp && all[k] && all[k].fp === fp));
    for (const k of removed) delete all[k];
    const written = writeAll(all);
    // 写盘失败：记录只在内存里删了，文件里还在——用 tombstone 遮住它们（撤销仍然立即生效）
    if (!written.ok) for (const k of removed) tombstones.add(k);
    // 与 record 对齐：写盘失败不能报成功，否则重启后记录又回来（第三遍审计 P2-C / N3）
    return {
      ok: written.ok,
      taskId: id,
      revoked: true,
      file: written.file,
      ...(written.ok ? {} : { error: written.error, inMemoryOnly: true }),
    };
  }

  /**
   * 审批是否成立：taskId 有记录、未过期、且（goal, model, provider, extras）指纹一致。
   * @returns {{ok: boolean, approved: boolean, required: boolean, reason: string}}
   */
  function checkUnlocked(taskId, goal, model, provider, extras) {
    const id = asString(taskId).trim();
    const all = readAll();
    const item = id ? all[id] : null;
    const fp = promptFingerprint(goal, model, provider, extras);
    if (!item) {
      // v2.6.6：重派会生成新 taskId，审批按“提示词指纹”复用仍有效的记录，
      // 否则 approve → board_retry → 新 id 无记录 → 永远 blocked。
      const hit = Object.entries(all).find(([, rec]) => {
        if (!rec) return false;
        if (!matchFingerprint(rec.fp, goal, model, provider, extras, allowLegacyUpgrade).ok) return false;
        return now() - Number(rec.at || 0) <= ttlMs;
      });
      if (hit) {
        let changed = false;
        // v2.7.0（S-9）/ R-04b：旧 16 位或旧 v1 32 位记录命中后，同指纹的记录一并升级到最新指纹。
        // 先记住原始指纹：循环里会就地改写 rec.fp，不能拿改写后的值再比较。
        const hitFp = hit[1].fp;
        for (const rec of Object.values(all)) {
          if (!rec || rec.fp !== hitFp || rec.fp === fp) continue;
          const m = matchFingerprint(rec.fp, goal, model, provider, extras, allowLegacyUpgrade);
          if (m.ok && m.upgrade) {
            rec.fp = m.fp;
            changed = true;
          }
        }
        // v2.6.6 复审 M5：把记录迁到新 taskId，使 revoke(新 id) 真的生效；
        // 同时保留原 id 的旧记录（TTL 内仍可复用）。
        if (id && !all[id]) {
          all[id] = { at: Number(hit[1].at || now()), fp };
          changed = true;
        }
        if (changed) {
          const wrote = writeAll(all);
          // v2.6.27（安全审计 P1）：check() 是读函数却内嵌写（迁移/升级）。
          // 迁移写盘失败时旧版仍回 approved —— 本进程放行、重启后记录不存在。
          // 这里要求写盘成功才认「迁移成功」，否则按无记录拒（保守）。
          if (wrote && wrote.ok === false) {
            return { ok: false, approved: false, required: true, reason: 'no-record', error: wrote.error || 'approval-migrate-failed' };
          }
        }
        return { ok: true, approved: true, required: true, reason: 'approved-fingerprint', viaTaskId: hit[0] };
      }
      return { ok: false, approved: false, required: true, reason: 'no-record' };
    }
    if (now() - item.at > ttlMs) return { ok: false, approved: false, required: true, reason: 'expired' };
    const matched = matchFingerprint(item.fp, goal, model, provider, extras, allowLegacyUpgrade);
    if (!matched.ok) {
      return { ok: false, approved: false, required: true, reason: 'fingerprint-mismatch' };
    }
    if (matched.upgrade) {
      // 旧 16 位或旧 v1 32 位记录命中后必须先持久化升级；升级失败即 fail-closed。
      all[id] = { at: item.at, fp: matched.fp };
      const wrote = writeAll(all);
      if (wrote && wrote.ok === false) {
        return { ok: false, approved: false, required: true, reason: 'no-record', error: wrote.error || 'approval-upgrade-failed' };
      }
    }
    return { ok: true, approved: true, required: true, reason: 'approved' };
  }

  // 全部审批读-改-写都在同一跨进程锁内，迁移写不会把并发撤销覆盖回去。
  const lockOpts = { staleMs: 15000, waitMs: 2000 };
  function runLocked(fn, id, fallback) {
    if (!file) return fn();
    const locked = withFileLock(file, fn, lockOpts);
    if (!locked || locked.ok !== true) {
      return { ok: false, taskId: id, ...(fallback || {}), error: 'approval-lock-busy' };
    }
    return locked.value;
  }
  function record(taskId, goal, model, provider, extras) {
    const id = asString(taskId).trim();
    if (!id) return { ok: false, reason: 'task-id-empty' };
    return runLocked(() => recordUnlocked(id, goal, model, provider, extras), id);
  }
  function revoke(taskId) {
    const id = asString(taskId).trim();
    return runLocked(() => revokeUnlocked(id), id);
  }
  function check(taskId, goal, model, provider, extras) {
    const id = asString(taskId).trim();
    if (!file) return checkUnlocked(id, goal, model, provider, extras);
    const locked = withFileLock(file, () => checkUnlocked(id, goal, model, provider, extras), lockOpts);
    if (!locked || locked.ok !== true) {
      return { ok: false, approved: false, required: true, reason: 'no-record', error: 'approval-lock-busy' };
    }
    return locked.value;
  }

  /**
   * 列出仍然有效的审批（过期的不算：worker_status 里列出「已过期」会让人以为还能派）。
   */
  function list() {
    const all = readAll();
    const at = now();
    return Object.keys(all)
      .filter((id) => at - all[id].at <= ttlMs)
      .map((id) => ({ taskId: id, at: all[id].at, fingerprint: all[id].fp }))
      .sort((a, b) => b.at - a.at)
      .slice(0, 20);
  }

  /** 有效审批的总条数（list 有 20 条展示上限，不能拿来当计数）。 */
  function count() {
    const all = readAll();
    const at = now();
    return Object.keys(all).filter((id) => at - all[id].at <= ttlMs).length;
  }

  return { record, revoke, check, list, count, file, writeFailed: () => dirty };
}
