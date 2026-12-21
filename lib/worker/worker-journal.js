// Worker 本地持久化 Journal / Outbox（Issue #10-1，零第三方依赖）。
//
// 解决三类跨步骤故障：
//   1. claim 成功后进程崩溃/重启 —— 本地记下 attempt 元数据（taskId/attemptId/leaseEpoch/holder/phase），
//      重启后先向板端对账，而不是白等整段租约或重复认领。
//   2. 执行结束（done/failed/blocked）时板端不可达 —— 结果先原子落入 outbox（payload 单独受限文件），
//      由退避重试在后台持续补写；进程重启后继续补写；板端确认（含幂等 200）后才删 payload。
//   3. 板端明确永久拒绝（epoch 过期/被接管/maint 票据失效）—— 记诊断并清掉，不无限重放。
//
// 安全与隐私边界：
//   · journal 元数据只含 machine/workerId/taskId/attemptId/leaseEpoch/holder/protocol/phase/时间戳/摘要，
//     不存 goal 原文、不存环境变量、不存 board token、不存 maint_ticket（bearer 凭据只在内存里附带）。
//   · 结果正文（note/reason/result/artifact，均已由 worker 脱敏）单独写成 payload 文件；
//     目录 0700、文件 0600 为 best-effort（Windows 上 chmod 语义有限，不强行失败）。
//   · 目录按 (machine, workerId) 隔离：同机两个 worker 不抢写同一文件；同 workerId 的两个进程靠
//     withFileLock（lib/state-file.mjs）互斥，锁失败返回错误由 worker 降级到内存重试并告警。
//   · 损坏文件不静默丢：隔离为 *.corrupt-<ts> 并记 loadIssue 诊断；TTL 默认 24h，启动/周期清理。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { withFileLock, sleepSync } from '../state-file.mjs';

export const JOURNAL_VERSION = 1;
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024;
export const DEFAULT_MAX_ENTRIES = 500;
const MAX_DIAGNOSTICS = 30;

const nowFn = (v) => (typeof v === 'function' ? v : () => Date.now());
const cleanText = (v, n) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').slice(0, n);
const sha256 = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
const safeSeg = (v, n) => String(v || '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, n) || 'x';
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// 复审 P2-2：claims/outbox 以 taskId 为键、内容来自磁盘 JSON。普通对象上的 `__proto__` 等
// 保留键会改写原型链（任务以 "__proto__" 命名时记录丢失/原型被替换）。统一用无原型字典，
// 读盘时逐个自有键复制，绝不把 JSON 里的键写到 Object.prototype 上。
function nullDict(raw) {
  const out = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const k of Object.keys(raw)) {
    const v = raw[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = v;
  }
  return out;
}

function emptyJournal(machine, workerId) {
  return {
    version: JOURNAL_VERSION,
    machine: String(machine || ''),
    workerId: String(workerId || ''),
    updatedAt: 0,
    claims: nullDict(null),
    outbox: nullDict(null),
    diagnostics: [],
  };
}

function freshStateOf(raw, machine, workerId) {
  return {
    version: JOURNAL_VERSION,
    machine: String(raw.machine || machine || ''),
    workerId: String(raw.workerId || workerId || ''),
    updatedAt: Number(raw.updatedAt) || 0,
    claims: nullDict(raw.claims),
    outbox: nullDict(raw.outbox),
    diagnostics: Array.isArray(raw.diagnostics) ? raw.diagnostics.slice(-MAX_DIAGNOSTICS) : [],
  };
}

function atomicWrite(file, text, mode = 0o600) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode });
    try { fs.chmodSync(tmp, mode); } catch { /* best-effort（Windows） */ }
    const waits = [20, 50, 100];
    let lastErr = null;
    for (let i = 0; i <= waits.length; i += 1) {
      try {
        fs.renameSync(tmp, file);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const code = String((err && err.code) || '');
        if (!/^(EPERM|EBUSY|EACCES)$/.test(code) || i === waits.length) break;
        sleepSync(waits[i]);
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function chmodDirBestEffort(dir) {
  try { fs.chmodSync(dir, 0o700); } catch { /* Windows / 只读介质：best-effort */ }
}

function fitPayload(body, maxBytes) {
  const copy = { ...body };
  const size = () => Buffer.byteLength(JSON.stringify(copy), 'utf8');
  if (size() <= maxBytes) return copy;
  if (typeof copy.note === 'string') {
    let over = size() - maxBytes;
    copy.note = copy.note.slice(0, Math.max(0, copy.note.length - over - 1)) + '…';
  }
  if (size() <= maxBytes) return copy;
  if (typeof copy.artifact === 'string') copy.artifact = copy.artifact.slice(0, 80);
  if (size() <= maxBytes) return copy;
  if (typeof copy.reason === 'string') copy.reason = copy.reason.slice(0, 80);
  if (size() <= maxBytes) return copy;
  delete copy.result;
  if (size() <= maxBytes) return copy;
  copy.note = typeof copy.note === 'string' ? copy.note.slice(0, 160) : '';
  copy.artifact = typeof copy.artifact === 'string' ? copy.artifact.slice(0, 60) : '';
  copy.reason = typeof copy.reason === 'string' ? copy.reason.slice(0, 60) : '';
  return copy;
}

/**
 * @param {{
 *   stateDir: string,
 *   machine: string,
 *   workerId?: string,
 *   ttlMs?: number,
 *   maxPayloadBytes?: number,
 *   maxEntries?: number,
 *   now?: Function,
 *   log?: object,
 * }} opts
 */
export function createWorkerJournal(opts = {}) {
  const stateDir = String(opts.stateDir || '').trim();
  if (!stateDir) return null;
  const machine = String(opts.machine || '').trim();
  const workerId = String(opts.workerId || machine).trim();
  const now = nowFn(opts.now);
  const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_TTL_MS;
  const maxPayloadBytes = Number.isFinite(opts.maxPayloadBytes) && opts.maxPayloadBytes >= 1024
    ? opts.maxPayloadBytes
    : DEFAULT_MAX_PAYLOAD_BYTES;
  const maxEntries = Number.isFinite(opts.maxEntries) && opts.maxEntries >= 1 ? opts.maxEntries : DEFAULT_MAX_ENTRIES;
  const log = opts.log || null;

  const dir = path.join(path.resolve(stateDir), 'journal');
  const key = `${safeSeg(machine, 20)}-${safeSeg(workerId, 20)}-${sha256(`${machine}\0${workerId}`).slice(0, 10)}`;
  const file = path.join(dir, `w-${key}.json`);
  const payloadDir = path.join(dir, 'payloads', key);

  const ensureDirs = () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodDirBestEffort(dir);
    fs.mkdirSync(payloadDir, { recursive: true, mode: 0o700 });
    chmodDirBestEffort(payloadDir);
  };
  try { ensureDirs(); } catch { /* 由各次操作返回错误并告警 */ }

  let loadIssue = null;

  function quarantine(errText) {
    loadIssue = { at: now(), error: cleanText(errText, 200) };
    try {
      const bak = `${file}.corrupt-${now()}-${crypto.randomBytes(3).toString('hex')}`;
      fs.renameSync(file, bak);
    } catch { /* 隔离失败也不阻塞从空状态恢复；下次写会覆盖损坏文件 */ }
    try { log?.warn?.(`worker journal 损坏，已隔离并重建：${loadIssue.error}`); } catch { /* ignore */ }
  }

  function readDisk() {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return emptyJournal(machine, workerId);
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      quarantine(`invalid-json:${(err && err.message) || err}`);
      return emptyJournal(machine, workerId);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || (parsed.version !== undefined && parsed.version !== JOURNAL_VERSION)
        || (parsed.claims !== undefined && (typeof parsed.claims !== 'object' || parsed.claims === null || Array.isArray(parsed.claims)))
        || (parsed.outbox !== undefined && (typeof parsed.outbox !== 'object' || parsed.outbox === null || Array.isArray(parsed.outbox)))) {
      quarantine('invalid-shape');
      return emptyJournal(machine, workerId);
    }
    return freshStateOf(parsed, machine, workerId);
  }

  function payloadFileOf(entry) {
    return path.join(payloadDir, `outbox-${sha256(`${entry.taskId}\0${entry.attemptId}`).slice(0, 24)}.json`);
  }

  function removePayload(entry) {
    if (!entry) return false;
    try {
      fs.unlinkSync(payloadFileOf(entry));
      return true;
    } catch (err) {
      return !err || err.code !== 'ENOENT' ? false : true;
    }
  }

  function mutate(fn) {
    try {
      ensureDirs();
    } catch (err) {
      return { ok: false, error: `journal-dir:${(err && err.code) || (err && err.message) || err}` };
    }
    const locked = withFileLock(file, () => {
      const state = readDisk();
      const extra = fn(state) || {};
      state.version = JOURNAL_VERSION;
      state.machine = machine;
      state.workerId = workerId;
      state.updatedAt = now();
      if (state.diagnostics.length > MAX_DIAGNOSTICS) state.diagnostics = state.diagnostics.slice(-MAX_DIAGNOSTICS);
      atomicWrite(file, `${JSON.stringify(state)}\n`, 0o600);
      return extra;
    }, { waitMs: 300, staleMs: 15000 });
    if (!locked || !locked.ok) return { ok: false, error: `journal-lock:${(locked && (locked.error || locked.kind)) || 'busy'}` };
    return { ok: true, ...(locked.value || {}) };
  }

  function pushDiag(state, taskId, code, detail) {
    state.diagnostics.push({
      at: now(),
      taskId: cleanText(taskId, 128),
      code: cleanText(code, 60),
      detail: cleanText(detail || '', 160),
    });
    if (state.diagnostics.length > MAX_DIAGNOSTICS) state.diagnostics = state.diagnostics.slice(-MAX_DIAGNOSTICS);
  }

  function publicEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      taskId: String(raw.taskId || ''),
      attemptId: String(raw.attemptId || ''),
      machine: String(raw.machine || machine),
      holder: String(raw.holder || ''),
      leaseEpoch: Number.isInteger(raw.leaseEpoch) ? raw.leaseEpoch : null,
      protocol: Number.isInteger(raw.protocol) ? raw.protocol : 0,
      phase: String(raw.phase || ''),
      claimedAt: Number(raw.claimedAt) || 0,
      updatedAt: Number(raw.updatedAt) || 0,
      createdAt: Number(raw.createdAt) || 0,
      attempts: Number(raw.attempts) || 0,
      nextAttemptAt: Number(raw.nextAttemptAt) || 0,
      lastError: String(raw.lastError || ''),
      outcomeDigest: String(raw.outcomeDigest || ''),
      status: raw.status ? String(raw.status) : '',
    };
  }

  function listClaims() {
    try {
      const st = readDisk();
      return Object.values(st.claims).map(publicEntry).filter(Boolean);
    } catch {
      return [];
    }
  }

  function listOutbox() {
    try {
      const st = readDisk();
      return Object.values(st.outbox).map(publicEntry)
        .filter((e) => e && e.taskId && e.attemptId)
        .sort((a, b) => (a.createdAt - b.createdAt) || a.taskId.localeCompare(b.taskId));
    } catch {
      return [];
    }
  }

  function getClaim(taskId) {
    try {
      const st = readDisk();
      const raw = hasOwn(st.claims, taskId) ? st.claims[taskId] : null;
      return publicEntry(raw);
    } catch {
      return null;
    }
  }

  /**
   * claim 成功后、开始执行前：原子记录 attempt 元数据（phase=claimed）。
   */
  function recordClaim(input = {}) {
    const taskId = cleanText(input.taskId, 128);
    const attemptId = cleanText(input.attemptId, 160);
    if (!taskId || !attemptId) return { ok: false, error: 'invalid-claim' };
    return mutate((state) => {
      if (!hasOwn(state.claims, taskId) && Object.keys(state.claims).length >= maxEntries) {
        return { ok: false, error: 'journal-full' };
      }
      const ts = now();
      const prev = hasOwn(state.claims, taskId) ? state.claims[taskId] : null;
      state.claims[taskId] = {
        taskId,
        attemptId,
        machine,
        holder: cleanText(input.holder, 120),
        leaseEpoch: Number.isInteger(input.leaseEpoch) ? input.leaseEpoch : null,
        protocol: Number.isInteger(input.protocol) ? input.protocol : 0,
        phase: 'claimed',
        claimedAt: prev && prev.attemptId === attemptId ? (Number(prev.claimedAt) || ts) : ts,
        updatedAt: ts,
      };
      if (!hasOwn(state.claims, taskId)) return { ok: false, error: 'claim-persist-verify-failed' };
      return { ok: true };
    });
  }

  /** phase: claimed → running；只在 attemptId 匹配时更新（防旧记录覆盖新 attempt）。 */
  function markClaimPhase(taskId, attemptId, phase) {
    return mutate((state) => {
      const rec = hasOwn(state.claims, taskId) ? state.claims[taskId] : null;
      if (!rec || (attemptId && rec.attemptId !== attemptId)) return { ok: true, missing: true };
      rec.phase = cleanText(phase, 20) || rec.phase;
      rec.updatedAt = now();
      return { ok: true };
    });
  }

  /** 清理 claim 元数据（终态确认 / 被他人持有 / 已终态 / 本地放弃）。 */
  function dropClaim(taskId, attemptId) {
    return mutate((state) => {
      const rec = hasOwn(state.claims, taskId) ? state.claims[taskId] : null;
      if (!rec) return { ok: true, missing: true };
      if (attemptId && rec.attemptId !== attemptId) return { ok: true, missing: true };
      // 仍有待补写 outbox 时保留 claim 直到 ack/reject（由 ack/reject 一并删除）。
      if (hasOwn(state.outbox, taskId) && state.outbox[taskId].attemptId === rec.attemptId) return { ok: true, kept: true };
      delete state.claims[taskId];
      return { ok: true };
    });
  }

  /**
   * 执行结束：先把结果 payload 写成受限文件，再原子登记 pending outbox。
   * 注意：maintenance 票据是 bearer 凭据，调用方不得传入；这里显式剔除敏感键。
   */
  function enqueueOutcome(input = {}) {
    const taskId = cleanText(input.taskId, 128);
    const attemptId = cleanText(input.attemptId, 160);
    const status = cleanText(input.body && input.body.status, 20);
    if (!taskId || !attemptId || !status) return { ok: false, error: 'invalid-outcome' };
    const raw = input.body || {};
    const body = { status };
    if (raw.note !== undefined) body.note = cleanText(raw.note, 500);
    if (raw.reason !== undefined) body.reason = cleanText(raw.reason, 120);
    if (raw.result !== undefined && raw.result !== null) body.result = raw.result;
    if (raw.artifact !== undefined) body.artifact = cleanText(raw.artifact, 300);
    // 显式不持久化任何票据/凭据类字段（协议白名单外的键一律不带）。
    const fitted = fitPayload(body, maxPayloadBytes);
    const payload = {
      v: 1,
      taskId,
      attemptId,
      machine,
      holder: cleanText(input.holder, 120),
      leaseEpoch: Number.isInteger(input.leaseEpoch) ? input.leaseEpoch : null,
      protocol: Number.isInteger(input.protocol) ? input.protocol : 0,
      createdAt: now(),
      body: fitted,
    };
    const digest = sha256(JSON.stringify({
      taskId,
      status: fitted.status,
      note: fitted.note || '',
      reason: fitted.reason || '',
      result: fitted.result ?? null,
      artifact: fitted.artifact || '',
    }));
    const payloadFile = payloadFileOf({ taskId, attemptId });
    const result = mutate((state) => {
      const other = Object.values(state.outbox).filter((e) => e && e.attemptId !== attemptId).length;
      if (!hasOwn(state.outbox, taskId) && other >= maxEntries) return { ok: false, error: 'outbox-full' };
      try {
        ensureDirs();
        atomicWrite(payloadFile, `${JSON.stringify(payload)}\n`, 0o600);
      } catch (err) {
        return { ok: false, error: `payload-write:${(err && err.code) || (err && err.message) || err}` };
      }
      const ts = now();
      state.outbox[taskId] = {
        taskId,
        attemptId,
        machine,
        holder: payload.holder,
        leaseEpoch: payload.leaseEpoch,
        protocol: payload.protocol,
        phase: 'pending',
        status,
        outcomeDigest: digest,
        createdAt: ts,
        updatedAt: ts,
        attempts: 0,
        nextAttemptAt: 0,
        lastError: '',
      };
      if (!hasOwn(state.outbox, taskId)) return { ok: false, error: 'outbox-persist-verify-failed' };
      const rec = hasOwn(state.claims, taskId) ? state.claims[taskId] : null;
      if (rec && rec.attemptId === attemptId) {
        rec.phase = 'pending';
        rec.updatedAt = ts;
      }
      return { ok: true, entry: publicEntry(state.outbox[taskId]) };
    });
    if (!result.ok) {
      // 状态写失败时尽量不留孤儿 payload（写成功与否都清理无害）
      try { fs.unlinkSync(payloadFile); } catch { /* ignore */ }
    }
    return result;
  }

  /** 读取某条 pending outbox 的 payload；缺失/损坏返回 corrupt=true 由调用方记诊断并清理。 */
  function readOutboxPayload(entry) {
    if (!entry || !entry.taskId || !entry.attemptId) return { ok: false, corrupt: true, error: 'invalid-entry' };
    let text;
    try {
      text = fs.readFileSync(payloadFileOf(entry), 'utf8');
    } catch (err) {
      return { ok: false, corrupt: true, error: `payload-missing:${(err && err.code) || err}` };
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, corrupt: true, error: 'payload-corrupt' };
    }
    if (!parsed || parsed.v !== 1 || parsed.taskId !== entry.taskId || parsed.attemptId !== entry.attemptId
        || !parsed.body || typeof parsed.body !== 'object' || typeof parsed.body.status !== 'string') {
      return { ok: false, corrupt: true, error: 'payload-invalid' };
    }
    return { ok: true, payload: parsed };
  }

  /** 板端已确认（含幂等成功）：删 outbox 元数据 + claim + payload 文件。 */
  function ackOutbox(taskId, attemptId) {
    let entry = null;
    const res = mutate((state) => {
      entry = hasOwn(state.outbox, taskId) ? state.outbox[taskId] : null;
      if (entry && attemptId && entry.attemptId !== attemptId) { entry = null; return { ok: true, missing: true }; }
      if (entry) delete state.outbox[taskId];
      const rec = hasOwn(state.claims, taskId) ? state.claims[taskId] : null;
      if (rec && (!attemptId || rec.attemptId === attemptId)) delete state.claims[taskId];
      return { ok: true, removed: Boolean(entry) };
    });
    if (res.ok && entry) removePayload(entry);
    return res;
  }

  /** 板端明确永久拒绝 / payload 损坏 / 过期：记诊断并删 outbox + claim + payload。 */
  function rejectOutbox(taskId, attemptId, code, detail) {
    let entry = null;
    const res = mutate((state) => {
      entry = hasOwn(state.outbox, taskId) ? state.outbox[taskId] : null;
      if (entry && attemptId && entry.attemptId !== attemptId) { entry = null; return { ok: true, missing: true }; }
      if (entry) delete state.outbox[taskId];
      const rec = hasOwn(state.claims, taskId) ? state.claims[taskId] : null;
      if (rec && (!attemptId || rec.attemptId === attemptId)) delete state.claims[taskId];
      pushDiag(state, taskId, code || 'outbox-rejected', detail);
      return { ok: true, removed: Boolean(entry) };
    });
    if (res.ok && entry) removePayload(entry);
    return res;
  }

  /** 记录一次可重试失败：累加 attempts、写 nextAttemptAt 与 lastError（诊断字段）。 */
  function markOutboxRetry(taskId, attemptId, patch = {}) {
    return mutate((state) => {
      const entry = hasOwn(state.outbox, taskId) ? state.outbox[taskId] : null;
      if (!entry || (attemptId && entry.attemptId !== attemptId)) return { ok: true, missing: true };
      entry.attempts = (Number(entry.attempts) || 0) + 1;
      entry.updatedAt = now();
      if (Number.isFinite(patch.nextAttemptAt)) entry.nextAttemptAt = Math.max(0, Math.floor(patch.nextAttemptAt));
      if (patch.lastError !== undefined) entry.lastError = cleanText(patch.lastError, 160);
      return { ok: true, attempts: entry.attempts };
    });
  }

  /** 启动/周期清理：TTL 过期的 claims/outbox 与孤儿 payload。返回被清理的过期任务诊断。 */
  function cleanupExpired() {
    const removedPayloads = [];
    const res = mutate((state) => {
      const ts = now();
      let removedClaims = 0;
      let removedOutbox = 0;
      for (const [id, rec] of Object.entries(state.claims)) {
        const at = Number(rec && (rec.updatedAt || rec.claimedAt)) || 0;
        if (ts - at > ttlMs) {
          delete state.claims[id];
          removedClaims += 1;
          pushDiag(state, id, 'claim-expired', 'claim 记录超过 TTL，已清理');
        }
      }
      for (const [id, entry] of Object.entries(state.outbox)) {
        const at = Number(entry && (entry.createdAt || entry.updatedAt)) || 0;
        if (ts - at > ttlMs) {
          removedPayloads.push(entry);
          delete state.outbox[id];
          removedOutbox += 1;
          pushDiag(state, id, 'outbox-expired', '结果补写超过 TTL 仍未送达，已清理；请人工核对板端任务状态');
        }
      }
      return { ok: true, removedClaims, removedOutbox };
    });
    if (!res.ok) return res;
    for (const entry of removedPayloads) removePayload(entry);
    // 孤儿 payload：本 journal 专属 payloads 目录下未被任何 outbox 引用的文件（写 payload 后崩在登记前）。
    let removedOrphans = 0;
    try {
      const referenced = new Set();
      for (const entry of listOutbox()) referenced.add(path.basename(payloadFileOf(entry)));
      for (const name of fs.readdirSync(payloadDir)) {
        if (!name.startsWith('outbox-') || referenced.has(name)) continue;
        try {
          const full = path.join(payloadDir, name);
          const st = fs.statSync(full);
          if (now() - st.mtimeMs > ttlMs) {
            fs.unlinkSync(full);
            removedOrphans += 1;
          }
        } catch { /* ignore */ }
      }
    } catch { /* 目录不存在等忽略 */ }
    return { ...res, removedPayloads: removedPayloads.length, removedOrphans };
  }

  function status() {
    const claims = listClaims();
    const outbox = listOutbox();
    let diagnostics = [];
    try { diagnostics = readDisk().diagnostics.slice(-10); } catch { /* ignore */ }
    const win = process.platform === 'win32';
    return {
      enabled: true,
      dir: 'journal',
      // 复审 P3-2：权限模型显式可见。POSIX 下目录 0700/文件 0600；Windows 下 chmod 不收紧 ACL，
      // 安全性取决于 stateDir 所在目录的 ACL 继承（默认用户目录；自定义共享/宽 ACL 目录会告警）。
      permissionModel: win ? 'windows-acl-inheritance' : 'posix-0700-0600',
      permissionNotice: win ? 'Windows 下 0700/0600 不生效：请把 worker.stateDir 放在仅当前账户可读的目录（默认用户目录）' : '',
      claims: claims.length,
      pending: outbox.length,
      pendingTasks: outbox.map((e) => e.taskId),
      claimsByPhase: claims.reduce((acc, c) => { acc[c.phase] = (acc[c.phase] || 0) + 1; return acc; }, {}),
      diagnostics,
      loadIssue: loadIssue ? { ...loadIssue } : null,
      degraded: Boolean(loadIssue),
    };
  }

  return {
    dir,
    file,
    payloadDir,
    ttlMs,
    maxPayloadBytes,
    maxEntries,
    recordClaim,
    markClaimPhase,
    dropClaim,
    getClaim,
    listClaims,
    enqueueOutcome,
    readOutboxPayload,
    ackOutbox,
    rejectOutbox,
    markOutboxRetry,
    listOutbox,
    cleanupExpired,
    status,
  };
}
