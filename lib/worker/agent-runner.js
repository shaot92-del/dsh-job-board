// agent 模式执行器：在**本进程内**起一个 DSH 会话，把任务书投进去，等它空闲，
// 取最后一段助手文本写回 board。替代 dsh-remote-agent 的 agent 模式（rc.3 上
// 那条路是 spawn EINVAL —— 它去起子进程了，而宿主里本来就能直接开会话）。
//
// 分两层：
//   createAgentRunner({ host })      —— 与 DSH 无关的编排（超时/取消/notes）
//   createDshAgentHost({ ctx })      —— 唯一碰 DSH 服务的地方（agentLoop/sessions）
// 这样单测用假 host 就能覆盖全部分支，等 worker-1 上真机验证时只改 host 这一层。
//
// ⚠ 状态：milestone 1 只交付 exec 路径，本文件的 DSH host 适配层**尚未真机验证**。
//   已知不确定点写在 docs/REVIEW.md，别当成已验证结论引用。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { oneLine, NOTE_TEXT_BUDGET, isWithin } from './exec-runner.js';
import { maskText } from './log.js';
import { checkAgentPreset, checkAgentPrompt, matchAgentAllowlist, normalizeAgentTools } from './agent-gate.js';
import { createAgentBudget } from './agent-budget.js';
import { approvalExtras, createAgentApprovals, promptFingerprint } from './agent-approval.js';
import { expandPathSpec } from './config.js';
// v2.9.2（R3）：agent/error 与 agent/created 同属跨作用域事件，必须挂 root。
import { subscribeEvent } from '../event-ctx.js';

export const AGENT_NOTE_BUDGET = NOTE_TEXT_BUDGET;
export const MAX_SESSION_ID = 80;

/** agentToSession 上界：保留最近 256 条，超出按插入序淘汰（v2.6.28 安全审计 C-5）。 */
const MAX_AGENT_TO_SESSION = 256;

/**
 * 有界 Map：保留最近 maxEntries 条，超出按插入序淘汰（Map 的 keys() 迭代序 = 插入序）。
 * v2.6.28（安全审计 C-5）：agentToSession 原为无界 Map，长跑进程内存泄漏。
 * 返回的对象兼容 Map 的 get/set/has/delete/size 接口，可直接替换 `new Map()`。
 */
export function createBoundedMap(maxEntries) {
  const map = new Map();
  const cap = Math.max(1, Number(maxEntries) || 256);
  return {
    set(key, value) {
      map.set(key, value);
      if (map.size > cap) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    },
    get(key) { return map.get(key); },
    has(key) { return map.has(key); },
    delete(key) { return map.delete(key); },
    get size() { return map.size; },
  };
}

export function makeSessionId(taskId, random = () => crypto.randomBytes(3).toString('hex')) {
  const safe = String(taskId || 'task')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'task';
  return `worker-${safe}-${random()}`.slice(0, MAX_SESSION_ID);
}

/** "provider/model" → {provider, model}；只有 model 时 provider 走默认。 */
export function parseModelRef(modelRef, fallback = {}) {
  const raw = String(modelRef || '').trim();
  if (!raw) {
    return { provider: String(fallback.provider || ''), model: String(fallback.model || '') };
  }
  const slash = raw.indexOf('/');
  if (slash > 0) return { provider: raw.slice(0, slash), model: raw.slice(slash + 1) };
  return { provider: String(fallback.provider || ''), model: raw };
}

/** AUD-01 / AUD-02：匹配 provider 返回的「模型名不支持」错误，用于无目录时降级为 blocked。 */
const PROVIDER_MODEL_ERR_RE =
  /supported API model names|no provider\/model|model[^\n]{0,40}not[^\n]{0,20}support|unsupported model|unknown model|invalid model/i;

/** D5/D6：匹配云 provider 缺登录/账号鉴权错误，降级为可操作 blocked 并退还预算，不落沉默 failed。 */
const PROVIDER_AUTH_ERR_RE =
  /sign\s*in\s+to\b[^\n]{0,60}\baccount\s+provider|request\s+destination\s+must\s+allow\s+account\s+authentication|not\s+signed\s+in|please\s+sign\s+in|login\s+required|requires?\s+(?:account\s+)?(?:sign[- ]?in|login|authentication)|(?:provider|account)[^\n]{0,40}(?:not\s+logged\s+in|not\s+signed\s+in|not\s+authenticated|unauthenticated|missing\s+(?:api[\s_-]?key|credentials?|token))|(?:api[\s_-]?key|credentials?)[^\n]{0,30}(?:missing|required|not\s+configured|not\s+set)|no\s+api[\s_-]?key/i;

const LOCAL_MODEL_FAMILY_RE =
  /^(?:qwen|llama|mistral|gemma|phi|yi|baichuan|chatglm|glm|internlm|minicpm|codellama|starcoder|ollama|local)/i;

const MAX_LISTED_MODELS = 8;
const MAX_REPORTED_MODELS = 60;
const MAX_REPORTED_MODELS_BYTES = 3072;
const MAX_PROBED_PROVIDERS = 20;

function normalizeModelEntries(raw, defaultProvider = '', acc = null) {
  const state = acc || { seen: new Set(), out: [], usedBytes: 2, full: false };
  if (!Array.isArray(raw) || state.full) return state.out;
  const pLower = String(defaultProvider || '').trim().toLowerCase();
  for (const item of raw) {
    let prov = String(defaultProvider || '').trim();
    let id = '';
    let name = '';
    if (typeof item === 'string') {
      const s = item.trim();
      const slash = s.indexOf('/');
      if (slash > 0) {
        prov = s.slice(0, slash).trim();
        id = s.slice(slash + 1).trim();
      } else {
        id = s;
      }
      name = id;
    } else if (item && typeof item === 'object') {
      const itemProv = String(item.provider || '').trim();
      if (pLower && itemProv && itemProv.toLowerCase() !== pLower) continue;
      prov = itemProv || prov;
      const rawId = String(item.id || item.model || item.name || '').trim();
      const slash = !itemProv ? rawId.indexOf('/') : -1;
      if (slash > 0) {
        prov = rawId.slice(0, slash).trim();
        id = rawId.slice(slash + 1).trim();
      } else {
        id = rawId;
      }
      name = String(item.name || id).trim();
    }
    if (!id) continue;
    const key = (prov ? `${prov}/${id}` : id).toLowerCase();
    if (state.seen.has(key)) continue;
    state.seen.add(key);
    const entry = {
      provider: prov.slice(0, 64),
      id: id.slice(0, 120),
      name: (name || id).slice(0, 120),
    };
    const nextBytes = state.usedBytes + (state.out.length > 0 ? 1 : 0) + Buffer.byteLength(JSON.stringify(entry), 'utf8');
    if (nextBytes > MAX_REPORTED_MODELS_BYTES) {
      state.full = true;
      break;
    }
    state.usedBytes = nextBytes;
    state.out.push(entry);
    if (state.out.length >= MAX_REPORTED_MODELS) {
      state.full = true;
      break;
    }
  }
  return state.out;
}

/**
 * 探测当前 DSH 进程 agent 通道在线模型清单（用于上报到板子 caps.agentModels）。
 * 只认 DSH ctx 的 provider/model 服务；无目录时返回 null（不混用本机探测清单 caps.models）。
 */
export async function probeAgentModelEntries(ctx, provider = '') {
  const targetProvider = String(provider || '').trim();
  const readService = (name) => {
    if (!ctx) return null;
    if (typeof ctx.get === 'function') {
      try {
        const v = ctx.get(name);
        if (v) return v;
      } catch {
        /* fallback */
      }
    }
    try {
      return ctx[name] || null;
    } catch {
      return null;
    }
  };
  const candidates = [
    readService('providers'),
    readService('models'),
    readService('llm'),
    readService('modelRegistry'),
    readService('agentLoop'),
  ].filter(Boolean);
  for (const svc of candidates) {
    try {
      if (typeof svc.listModels === 'function') {
        if (!targetProvider && typeof svc.listProviders === 'function') {
          const acc = { seen: new Set(), out: [], usedBytes: 2, full: false };
          try {
            const rawProviders = await svc.listProviders();
            if (Array.isArray(rawProviders)) {
              const seenProvs = new Set();
              for (const p of rawProviders) {
                const pid = String(typeof p === 'string' ? p : (p && (p.id || p.provider)) || '').trim();
                if (!pid) continue;
                const pidKey = pid.toLowerCase();
                if (seenProvs.has(pidKey)) continue;
                seenProvs.add(pidKey);
                if (seenProvs.size > MAX_PROBED_PROVIDERS) break;
                try {
                  const rawModels = await svc.listModels(pid);
                  if (Array.isArray(rawModels) && rawModels.length > 0) {
                    const tagged = rawModels.map((m) => {
                      if (typeof m === 'string') {
                        const s = m.trim();
                        return s && s.indexOf('/') <= 0 ? { provider: pid, id: s } : m;
                      }
                      if (m && typeof m === 'object' && !String(m.provider || '').trim()) {
                        return { ...m, provider: pid };
                      }
                      return m;
                    });
                    normalizeModelEntries(tagged, '', acc);
                  }
                } catch {
                  /* ignore single provider listModels error */
                }
                if (acc.full) break;
              }
            }
          } catch {
            /* ignore listProviders error and fall through */
          }
          if (acc.out.length > 0) return acc.out;
        }
        try {
          const list = normalizeModelEntries(await svc.listModels(targetProvider), targetProvider);
          if (list.length > 0) return list;
        } catch {
          /* ignore direct listModels error and fall through */
        }
      }
      if (typeof svc.getModels === 'function') {
        const list = normalizeModelEntries(await svc.getModels(targetProvider), targetProvider);
        if (list.length > 0) return list;
      }
      if (typeof svc.getProvider === 'function' && targetProvider) {
        const prov = await svc.getProvider(targetProvider);
        const list = normalizeModelEntries(prov && prov.models, targetProvider);
        if (list.length > 0) return list;
      }
      if (Array.isArray(svc.models)) {
        const flat = [];
        for (const item of svc.models) {
          if (item && typeof item === 'object' && Array.isArray(item.models)) {
            const containerProv = String(item.provider || item.id || '').trim();
            for (const m of item.models) {
              if (typeof m === 'string') {
                flat.push(containerProv ? { provider: containerProv, id: m } : m);
              } else if (m && typeof m === 'object') {
                flat.push(m.provider ? m : { ...m, provider: containerProv });
              }
            }
          }
        }
        if (flat.length > 0) {
          const list = normalizeModelEntries(flat, targetProvider);
          if (list.length > 0) return list;
        }
      }
    } catch {
      /* ignore single service probe error */
    }
  }
  return null;
}

function normalizeModelList(raw, provider = '') {
  if (!Array.isArray(raw)) return [];
  const pLower = String(provider || '').trim().toLowerCase();
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    let id = '';
    if (typeof item === 'string') {
      id = item.trim();
    } else if (item && typeof item === 'object') {
      if (pLower && item.provider && String(item.provider).trim().toLowerCase() !== pLower) continue;
      id = String(item.id || item.model || item.name || '').trim();
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function isModelMatched(provider, model, list) {
  const m = String(model || '').trim().toLowerCase();
  const p = String(provider || '').trim().toLowerCase();
  const full = p ? `${p}/${m}` : m;
  for (const entryRaw of list) {
    const entry = String(entryRaw || '').trim().toLowerCase();
    if (entry === m || entry === full) return true;
    if (p && entry.startsWith(`${p}/`) && entry.slice(p.length + 1) === m) return true;
  }
  return false;
}

function isLikelyLocalModel(model, localSet) {
  const m = String(model || '').trim();
  if (!m) return false;
  if (localSet && localSet.size > 0) return localSet.has(m);
  return LOCAL_MODEL_FAMILY_RE.test(m);
}

function extractSupportedModelsFromError(errText) {
  const m = /supported API model names are\s+([^\n]+?)(?:,\s*but\b|\.$|$)/i.exec(String(errText || ''));
  if (!m) return [];
  return m[1]
    .split(/[,，]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, MAX_LISTED_MODELS);
}

function formatModelBlockedNote(reason, head, provider, model, availableModels) {
  const reqRef = provider ? `${provider}/${model}` : model;
  const shown = Array.isArray(availableModels) ? availableModels.slice(0, MAX_LISTED_MODELS) : [];
  const availText = shown.length
    ? `可用模型（最多显示 ${MAX_LISTED_MODELS} 个）：${shown.join(', ')}`
    : '可用模型清单不可用';
  if (reason === 'agent-model-unknown') {
    return `${head} 请求 ${reqRef}：模型 ${model} 不在在线清单（${availText}）；请在派工面板改选可用模型，或检查 worker.agentProvider / agentModel`;
  }
  return `${head} 请求 ${reqRef} 不可用（${availText}；caps.models 只是探测清单，不代表 agent 通道）`;
}

export function textFromEvent(event) {
  // 实测形状（worker-1 2.6.23 诊断）：{ type:'assistant/message', data:{ turn, step, message, usage, stream } }
  // —— 文本块在 data.message.content 里；早期的 message/event.content 形态也一并兼容。
  const candidates = [
    event && event.blocks,
    event && event.message && event.message.content,
    event && event.content,
    event && event.data && event.data.blocks,
    event && event.data && event.data.content,
    event && event.data && event.data.message && event.data.message.content,
    event && event.data && event.data.message && event.data.message.blocks,
  ];
  for (const blocks of candidates) {
    if (!Array.isArray(blocks)) continue;
    const parts = [];
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    }
    const text = parts.join('\n').trim();
    if (text) return text;
  }
  return '';
}

/**
 * agent 会话目录闸门：词法先拒 `..`/`.` 段，再 realpath 两边比较。
 * 目标必须真实存在且是目录——`root\nope` 这种「现在不存在、以后可能被换掉」的路径
 * 不能靠前缀判断放过去。
 */
export function checkAgentCwd(cwd, root, opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  // UNC 与设备前缀（\\srv\share、//srv/share、\\.\、\\?\）会让 statSync 去摸网络：不可达时实测阻塞 21s。
  // 这些形态在本插件里没有合法用途，直接拒——判在 stat 之前，别让一条任务把事件循环钉住。
  // Windows 上 `//host/share` 与 `\\host\share` 等价，所以正斜杠形态必须一并拒
  // （第二遍审计 P2-D：之前只拒了反斜杠形态，实测 statSync 仍收到 `//host/share/dir`）。
  if (/^[\\/]{2}/.test(String(cwd || ''))) return { ok: false, reason: 'unc' };
  // v2.6.27（安全审计 P1）：root 自身是 UNC 时 realpathSync 会在不可达共享上阻塞 20s+，
  // exec 侧 resolveCwd 早有同款拦截，agent 侧一直缺。
  if (/^[\\/]{2}/.test(String(root || ''))) return { ok: false, reason: 'unc-root' };
  const segs = String(cwd || '').split(/[\\/]+/);
  if (segs.includes('..') || segs.includes('.')) return { ok: false, reason: 'dots' };
  let realCwd = '';
  let realRoot = '';
  try {
    if (!fsImpl.statSync(cwd).isDirectory()) return { ok: false, reason: 'not-dir' };
    realCwd = (fsImpl.realpathSync.native || fsImpl.realpathSync)(cwd) || '';
    realRoot = (fsImpl.realpathSync.native || fsImpl.realpathSync)(root) || '';
  } catch {
    return { ok: false, reason: 'unresolved' };
  }
  if (!realCwd || !realRoot) return { ok: false, reason: 'unresolved' };
  return isWithin(realCwd, realRoot) ? { ok: true, realCwd, realRoot } : { ok: false, reason: 'outside' };
}

/**
 * @param {{host: object, config?: object, log?: object, now?: Function}} opts
 */
export function createAgentRunner(opts = {}) {
  // v2.6.27（安全审计 P1）：agent 的 note 里有回答原文 / hostError / err.message，
  // 旧版直接 oneLine 上板，回答里复述 token 或家目录路径就原样进看板。这里统一打码。
  const host = opts.host || null;
  const config = opts.config || {};
  const noteSecrets = [config && config.token].filter((s) => typeof s === 'string' && s.length >= 1);
  const noteMask = (s) => maskText(String(s == null ? '' : s), { secrets: noteSecrets, home: os.homedir() });
  const log = opts.log || { info() {}, warn() {}, error() {}, debug() {} };
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const agentTimeoutMs = Number(config.agentTimeoutMs) > 0 ? Number(config.agentTimeoutMs) : 1800000;
  // 每日预算：落在 worker.stateDir（缺省 %LOCALAPPDATA%\dsh-job-worker）。
  const budget = createAgentBudget({
    stateDir: config.stateDir,
    maxPerDay: config.agentBudgetMaxPerDay,
    now,
    fsImpl: opts.fs,
    log,
  });
  // 本机人工审批：同样落 stateDir，与预算一样不接受任务输入。
  const approvals = createAgentApprovals({
    stateDir: config.stateDir,
    now,
    fsImpl: opts.fs,
    log,
  });

  function available() {
    // agent 模式被开关关掉时，「服务在不在」并不代表「能不能跑 agent 任务」：
    // 对外一律说不可用，免得台账（worker_status）谎报可用、排障走错方向。
    if (!config.agentEnabled) return { ok: false, reason: 'agent-disabled' };
    // 打开开关不等于配置完整：0.1.0 起要求 preset 与 cwd 白名单同时给出，
    // 否则任务书就是裸提示词、目录也不受限——配置不全直接 fail closed。
    const misconfigured = missingAgentConfig(config);
    if (misconfigured) return { ok: false, reason: `agent-misconfigured:${misconfigured}` };
    // milestone 2 的策略层：白名单为空 / 工具策略无法落实，都等于「没有准入」。
    const policy = missingAgentPolicy(config);
    if (policy) return { ok: false, reason: policy };
    if (!host || typeof host.available !== 'function') return { ok: false, reason: 'host-missing' };
    try {
      const r = host.available();
      return r && typeof r === 'object' ? r : { ok: Boolean(r), reason: '' };
    } catch (err) {
      // v2.6.28（安全审计 S-8）：host.available() 的 err.message 原样进 reason 再进
      // note 未脱敏——DSH 内部路径/凭证可能经此上板。套 noteMask 后再进 reason。
      return { ok: false, reason: `host-error: ${noteMask((err && err.message) || err)}` };
    }
  }

  /**
   * 准入拦截的统一出口：形状与 run() 其它分支一致，免得每个分支各写一份。
   * noteFn 收 `stage=agent reason=<reason>` 前缀，调用方在后面补 why/rule/额度等细节。
   */
  function gateBlocked(reason, startedAt, noteFn, extra = {}) {
    const detail = extra && extra.detail ? ` ${extra.detail}` : '';
    return {
      status: 'blocked',
      stage: 'agent',
      reason,
      result: null,
      artifact: (extra && extra.artifact) || '',
      durationMs: now() - startedAt,
      note: oneLine(noteMask(noteFn(`stage=agent reason=${reason}${detail}`)), AGENT_NOTE_BUDGET),
      text: '',
      sessionId: '',
    };
  }

  const SAFE_REFUND_FAIL_REASONS = new Set([
    'budget-corrupt',
    'budget-write-failed',
    'wait-timeout',
    'stale-lock-churn',
    'stale-lock-stuck',
    'busy',
    'lock-error',
  ]);

  function refundBudgetTag() {
    let refunded = null;
    let threw = false;
    try {
      refunded = budget.refund();
    } catch (refundErr) {
      threw = true;
      log.warn(`agent-budget refund 异常（${noteMask((refundErr && refundErr.message) || refundErr || 'unknown')}），本任务额度可能未退`);
    }
    if (!threw && refunded && refunded.ok === true) {
      return `budget=refunded:${refunded.used}/${refunded.limit}`;
    }
    if (!threw) {
      const why = (refunded && (refunded.reason || refunded.error)) || 'unknown';
      log.warn(`agent-budget refund 未成功（${noteMask(why)}），本任务额度可能未退`);
    }
    if (threw) return 'budget=refund-failed:exception';
    const rawWhy = String((refunded && (refunded.reason || refunded.error)) || '').trim();
    return SAFE_REFUND_FAIL_REASONS.has(rawWhy)
      ? `budget=refund-failed:${rawWhy}`
      : 'budget=refund-failed';
  }

  /**
   * @param {{goal: string, model?: string, cwd?: string}} spec
   * @param {{task?: object, taskId?: string, signal?: AbortSignal}} [runOpts]
   */
  const disposeWithTimeout = async (handle, ms = 1000) => {
    try {
      await Promise.race([
        Promise.resolve(handle.dispose()),
        new Promise((resolve) => setTimeout(resolve, ms)),
      ]);
    } catch {
      /* ignore */
    }
  };

  async function run(spec = {}, runOpts = {}) {
    const startedAt = now();
    const taskId = String(runOpts.taskId || (runOpts.task && runOpts.task.id) || '') || `t-${startedAt}`;
    // agent 模式默认关闭：一条 mode=agent 的任务 = 看板把任意提示词送进本机会话语境
    // （宿主工具全开）。开关不在就 fail closed，而不是"能用就跑"。
    if (!config.agentEnabled) {
      return {
        status: 'blocked',
        stage: 'agent',
        reason: 'agent-disabled',
        result: null,
        artifact: '',
        durationMs: 0,
        note: oneLine(noteMask(
          'stage=agent reason=agent-disabled（agent 模式未启用：配 worker.agentEnabled=true 才会执行 mode=agent 的任务）',
        ), AGENT_NOTE_BUDGET),
        text: '',
        sessionId: '',
      };
    }
    const avail = available();
    if (!avail.ok) {
      const why = String(avail.reason || '未知');
      // 把策略层的具体原因透出去（agent-allowlist-empty / agent-tools-unsupported / agent-misconfigured…），
      // 只有「说不清的原因」才归到 agent-unavailable。
      const tag = /^agent-[a-z-]+/.test(why) ? why.split(':')[0] : 'agent-unavailable';
      return {
        status: 'blocked',
        stage: 'agent',
        reason: tag,
        result: null,
        artifact: '',
        durationMs: 0,
        note: oneLine(noteMask(`stage=agent reason=${tag}（${why}）`), AGENT_NOTE_BUDGET),
        text: '',
        sessionId: '',
      };
    }

    const task = runOpts.task && typeof runOpts.task === 'object' ? runOpts.task : {};
    // 已经在调用前被取消（例如 drain 或人工 cancel）：一步都别走，尤其别开会话。
    if (runOpts.signal && runOpts.signal.aborted) {
      return gateBlocked('canceled', startedAt, (head) => `${head}（任务在开工前已被取消）`);
    }
    const allow = matchAgentAllowlist(config.agentAllowlist, task);
    if (!allow.ok) {
      return gateBlocked('agent-not-allowlisted', startedAt, (head) =>
        `${head}（agentAllowlist 里没有匹配的条目；title/model/goal 前缀至少要命中一条）`,
      );
    }
    const presetVerdict = checkAgentPreset(config.agentPreset, normalizeAgentTools(config.agentTools).tools);
    if (!presetVerdict.ok) {
      return gateBlocked(presetVerdict.reason.split(':')[0], startedAt, (head) => `${head}（${presetVerdict.reason}）`, {
        detail: `preset=${oneLine(config.agentPreset, 60)}`,
      });
    }
    const promptVerdict = checkAgentPrompt(spec.goal, config.agentPromptGate);
    if (!promptVerdict.ok) {
      // 不把命中的原文写进 note：那一行本身可能就是凭证。
      return gateBlocked('agent-prompt-denied', startedAt, (head) =>
        `${head} rule=${promptVerdict.rule}${promptVerdict.detail ? ` detail=${promptVerdict.detail}` : ''}`,
      );
    }
    // v2.7.0（S-9）：审批指纹要绑 model/provider。路由解析是纯函数，提前到这里算，
    // 审批与真正开会话用的是同一对值（下方 start 直接复用）。
    const { provider, model } = parseModelRef(spec.model, {
      provider: config.agentProvider,
      model: config.agentModel,
    });
    // 人工审批只认**本机**记录（taskId + 提示词指纹），不认任务 note 里的任何标记：
    // v2.8.8：没有可解析的 provider/model 时，DSH 的 Agent 会抛一句「has no provider/model」，
    // 从面板看就是任务瞬间失败、像是「消失了」。这里提前拦下并给出可执行的修复提示。
    if (!provider || !model) {
      return gateBlocked('agent-model-unset', startedAt, (head) =>
        `${head} 该副机没有可用的默认模型：在 profile 的 cordis.patch.yml 的 team.config.worker 下配置 agentProvider / agentModel（例如 deepseek-account / deepseek-flash），或在派工面板显式选择模型`);
    }
    // v2.8.26（AUD-01 / AUD-02）：派发前模型预检。宿主能提供模型目录（ctx 服务或 host.listModels）时，
    // 校验 provider 支持的模型集合；不在清单内则直接 blocked，不烧预算、不落 failed。
    // 宿主没有目录时不得改变现有行为（继续派发，若 provider 报模型不支持则在下方转为 blocked）。
    if (typeof host.listModels === 'function') {
      let catalog = null;
      try {
        const rawList = await host.listModels(provider);
        const norm = normalizeModelList(rawList, provider);
        if (norm.length > 0) catalog = norm;
      } catch (err) {
        log.warn(`agent listModels 失败（降级继续派发）：${(err && err.message) || err}`);
      }
      if (catalog && !isModelMatched(provider, model, catalog)) {
        const localRaw = spec.capsModels || config.capsModels || opts.localModels || [];
        const localSet = new Set(normalizeModelList(Array.isArray(localRaw) ? localRaw : []));
        const reason = isLikelyLocalModel(model, localSet) ? 'agent-model-unavailable' : 'agent-model-unknown';
        return gateBlocked(reason, startedAt, (head) =>
          formatModelBlockedNote(reason, head, provider, model, catalog),
        );
      }
    }
    // note 是提交者能写、worker 也会写的同一字段，认它就等于让提交者自己批自己。
    // 审批由本机操作者用 `worker_control action=approve taskId=…` 写入 stateDir。
    if (config.agentApproval !== 'auto') {
      const extras = approvalExtras(config, spec);
      const approval = approvals.check(taskId, spec.goal, model, provider, extras);
      if (!approval.ok) {
        const fp = promptFingerprint(spec.goal, model, provider, extras);
        return gateBlocked(
          'agent-approval-required',
          startedAt,
          (head) =>
            `${head} allow=${allow.id} preset=${config.agentPreset} why=${approval.reason} fp=${fp}` +
            `（需本机审批：worker_control action=approve taskId=${taskId}；审批绑定提示词指纹）`,
          { artifact: 'approval-request' },
        );
      }
    }
    // 预算在这里**预占**（不是等跑完再记）：额度语义是「开始的会话数」。
    // 超时/取消/宿主报错的会话同样烧了额度，如果只在成功时计数，30 分钟的超时任务就白烧。
    // consume 内部是同步的 read→check→write，同一进程内不会两条任务同时通过。
    // 注意：预占放在所有**准入检查**（白名单/提示词/审批/cwd）之后——准入失败时会话
    // 根本没起来，不能白扣额度（第二遍审计 P2-B：否则连投 20 条 cwd 非法任务即可打满当日额度）。
    const sessionId = makeSessionId(taskId);
    // v2.7.9：workspace/cwd 里的 %VAR% 与 ~ 也要展开，否则真机配 %USERPROFILE% 会判 unresolved。
    // v2.7.15（真机 D3–D7 撞出）：任务没给 cwd 时，旧实现回落到 os.homedir()，
    // 而 agentCwdRoot 常配成 <家目录>\Documents ⇒ 默认 cwd 天然落在根之外，
    // 所有 agent 任务在 cwd 门被拒（外面看是「配了根反而全被拦」）。
    // 正确默认：先取 agentCwdRoot 本身（展开后），取不到才回落到家目录。
    const rootSpec = config.agentCwdRoot ? expandPathSpec(config.agentCwdRoot) : '';
    const cwdGiven = String(spec.cwd || '').trim();
    // P0-1：严禁对不可信任务输入 task.workspace 调用 expandPathSpec（否则可任意展开宿主环境变量并外泄）。
    if (cwdGiven && (/%[^%]+%|\$env:/i.test(cwdGiven))) {
      return gateBlocked('agent-cwd-denied', startedAt, (head) =>
        `${head} why=env-not-allowed（task.workspace 不允许包含环境变量引用）`);
    }
    const cwdRaw = cwdGiven || (rootSpec || os.homedir());
    const cwd = path.isAbsolute(cwdRaw) ? cwdRaw : (rootSpec || os.homedir());
    // workspace 由看板任务书提供：给了 agentCwdRoot 就要求会话目录落在其下，
    // 否则等于让任务自己挑一个目录开会话（可能落在别人的项目里）。
    // 只比词法前缀是不够的：`root\sub\..\..\Windows` 与 root 下的 junction 都能躲过去，
    // 所以先拒 `..`/`.` 段，再 realpath 两边比较，并要求目标真实存在且是目录。
    if (!config.agentCwdRoot && config.allowUnscopedCwd !== true) {
      // v2.6.27（安全审计 P1）：与 exec 侧对齐 —— 未配根就不许任务自带任意 cwd。
      return gateBlocked('agent-cwd-unset', startedAt, (head) =>
        `${head} reason=agent-cwd-unset（未配 worker.agentCwdRoot；配好根目录，或显式 allowUnscopedCwd=true）`);
    }
    if (config.agentCwdRoot) {
      // v2.7.15：比较与回执都用**展开后**的根（配置里可能写 %USERPROFILE%\Documents）。
      // v2.7.16：展开后仍带 `%`/`$env:` 说明变量不可解析（真机 worker-1 上就出现过）。
      // 这种根永远不可能匹配真实 cwd，旧实现会报 why=outside 把配置问题伪装成越界；
      // 现在直接报可操作的原因，提示改成绝对路径。
      if (/%[^%]+%|\$env:/i.test(rootSpec) || !path.isAbsolute(rootSpec)) {
        return {
          status: 'blocked',
          stage: 'agent',
          reason: 'agent-cwd-root-unresolved',
          result: null,
          artifact: '',
          durationMs: now() - startedAt,
          note: oneLine(noteMask(
            `stage=agent reason=agent-cwd-root-unresolved root=${rootSpec}（agentCwdRoot 展开后仍非绝对路径；请写成绝对路径，或确认该环境变量在副机 DSH 进程里存在）`,
          ), AGENT_NOTE_BUDGET),
          text: '',
          sessionId: '',
        };
      }
      const verdict = checkAgentCwd(cwd, rootSpec, { fsImpl: opts.fs || fs });
      if (!verdict.ok) {
        return {
          status: 'blocked',
          stage: 'agent',
          reason: 'agent-cwd-denied',
          result: null,
          artifact: '',
          durationMs: now() - startedAt,
          note: oneLine(noteMask(
            `stage=agent reason=agent-cwd-denied why=${verdict.reason} root=${rootSpec}`,
          ), AGENT_NOTE_BUDGET),
          text: '',
          sessionId: '',
        };
      }
    }

    const quota = budget.consume();
    if (!quota.ok) {
      return gateBlocked('agent-budget-exceeded', startedAt, (head) =>
        `${head} used=${quota.used}/${quota.limit} date=${quota.date}（提高 worker.agentBudgetMaxPerDay 或等次日）`,
      );
    }

    const trace = `allow=${allow.id} preset=${oneLine(config.agentPreset, 60)} budget=${Math.max(0, quota.used - 1)}/${quota.limit}`;

    let handle = null;
    let timedOut = false;
    let canceled = false;
    let timer = null;
    const controller = new AbortController();
    const onAbort = () => {
      canceled = true;
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
      try {
        if (handle) host.cancel(handle.agent);
      } catch {
        /* ignore */
      }
    };
    if (runOpts.signal) {
      if (runOpts.signal.aborted) onAbort();
      else {
        try {
          runOpts.signal.addEventListener('abort', onAbort, { once: true });
        } catch {
          /* ignore */
        }
      }
    }

    try {
      handle = await host.start({ sessionId, cwd, provider, model, signal: controller.signal });
    } catch (err) {
      // 会话没起来：退还预占的额度，并摘掉 abort 监听（否则失败任务会留一个 listener）
      const budgetTag = refundBudgetTag();
      try {
        if (runOpts.signal) runOpts.signal.removeEventListener('abort', onAbort);
      } catch {
        /* ignore */
      }
      const errMsg = String((err && err.message) || err || '');
      if (PROVIDER_MODEL_ERR_RE.test(errMsg)) {
        const extracted = extractSupportedModelsFromError(errMsg);
        const reason = 'agent-model-unavailable';
        return {
          status: 'blocked',
          stage: 'agent',
          reason,
          result: null,
          artifact: '',
          durationMs: now() - startedAt,
          note: oneLine(noteMask(
            formatModelBlockedNote(reason, `stage=agent reason=${reason}`, provider, model, extracted),
          ), AGENT_NOTE_BUDGET),
          text: '',
          sessionId,
        };
      }
      if (PROVIDER_AUTH_ERR_RE.test(errMsg)) {
        const reason = 'agent-provider-auth-required';
        return {
          status: 'blocked',
          stage: 'agent',
          reason,
          result: null,
          artifact: '',
          durationMs: now() - startedAt,
          note: oneLine(noteMask(
            `stage=agent reason=${reason} ${budgetTag} ${errMsg}`,
          ), AGENT_NOTE_BUDGET),
          text: '',
          sessionId,
        };
      }
      return {
        status: 'failed',
        stage: 'agent',
        reason: 'agent-start-failed',
        result: null,
        artifact: '',
        durationMs: now() - startedAt,
        note: oneLine(noteMask(
          `stage=agent reason=agent-start-failed ${budgetTag} ${errMsg}`,
        ), AGENT_NOTE_BUDGET),
        text: '',
        sessionId,
      };
    }

    // 会话刚建好就被取消（signal 在 start 期间触发）：不要投任务，直接收尾。
    if (canceled) {
      try {
        host.cancel(handle.agent);
      } catch {
        /* ignore */
      }
      // 审计 P2：start 成功但未投任务就被取消时，句柄与 abort 监听都要释放，
      // 否则反复取消会累积未 dispose 的会话。
      try {
        if (runOpts.signal) runOpts.signal.removeEventListener('abort', onAbort);
      } catch {
        /* ignore */
      }
      try {
        if (handle && typeof handle.dispose === 'function') await disposeWithTimeout(handle);
      } catch {
        /* ignore */
      }
      return {
        status: 'blocked',
        stage: 'agent',
        reason: 'canceled',
        result: null,
        artifact: sessionId,
        durationMs: now() - startedAt,
        note: oneLine(noteMask(`stage=agent session=${sessionId} ${trace} reason=canceled（start 后即取消，未投任务）`), AGENT_NOTE_BUDGET),
        text: '',
        sessionId,
      };
    }

    try {
      // 先投任务、再等空闲：whenIdle 在 turn 还没登记时会立刻 resolve，
      // 顺序反了就会拿到「还没开始就结束」的假完成。
      await host.deliver(handle.agent, String(spec.goal || ''));
      const waitIdle = Promise.resolve().then(() => host.waitIdle(handle.agent));
      // P1-10：防止 timeout/abort 胜出后 waitIdle 异步 reject 触发 UnhandledPromiseRejection 打崩宿主。
      waitIdle.catch(() => {});
      let abortResolve = null;
      const onRaceAbort = () => { if (abortResolve) abortResolve('abort'); };
      const abortPromise = new Promise((resolve) => {
        abortResolve = resolve;
        if (controller.signal.aborted) resolve('abort');
        else controller.signal.addEventListener('abort', onRaceAbort, { once: true });
      });
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          try {
            controller.abort();
          } catch {
            /* ignore */
          }
          try {
            host.cancel(handle.agent);
          } catch {
            /* ignore */
          }
          resolve('timeout');
        }, agentTimeoutMs);
        timer.unref?.();
      });

      try {
        await Promise.race([waitIdle, timeoutPromise, abortPromise]);
      } finally {
        try {
          controller.signal.removeEventListener('abort', onRaceAbort);
        } catch {
          /* ignore */
        }
      }

      const durationMs = now() - startedAt;
      const text = typeof host.finalText === 'function' ? String((await host.finalText(handle.agent, sessionId)) || '') : '';
      const hostError = typeof host.popError === 'function' ? host.popError(sessionId) : '';
      const base = `stage=agent session=${sessionId} ${trace} dur=${durationMs}ms`;

      if (canceled) {
        return {
          status: 'blocked',
          stage: 'agent',
          reason: 'canceled',
          result: null,
          artifact: sessionId,
          durationMs,
          note: oneLine(noteMask(`${base} reason=canceled`), AGENT_NOTE_BUDGET),
          text,
          sessionId,
        };
      }
      if (timedOut) {
        return {
          status: 'failed',
          stage: 'agent',
          reason: 'timeout',
          result: null,
          artifact: sessionId,
          durationMs,
          note: oneLine(noteMask(`${base} reason=timeout timeoutMs=${agentTimeoutMs}`), AGENT_NOTE_BUDGET),
          text,
          sessionId,
        };
      }
      if (hostError) {
        if (PROVIDER_MODEL_ERR_RE.test(String(hostError))) {
          const extracted = extractSupportedModelsFromError(hostError);
          const reason = 'agent-model-unavailable';
          return {
            status: 'blocked',
            stage: 'agent',
            reason,
            result: null,
            artifact: sessionId,
            durationMs,
            note: oneLine(noteMask(
              formatModelBlockedNote(reason, `stage=agent reason=${reason}`, provider, model, extracted),
            ), AGENT_NOTE_BUDGET),
            text,
            sessionId,
          };
        }
        if (PROVIDER_AUTH_ERR_RE.test(String(hostError))) {
          const budgetTag = refundBudgetTag();
          const reason = 'agent-provider-auth-required';
          return {
            status: 'blocked',
            stage: 'agent',
            reason,
            result: null,
            artifact: sessionId,
            durationMs,
            note: oneLine(noteMask(
              `stage=agent session=${sessionId} reason=${reason} ${budgetTag} dur=${durationMs}ms ${hostError}`,
            ), AGENT_NOTE_BUDGET),
            text,
            sessionId,
          };
        }
        return {
          status: 'failed',
          stage: 'agent',
          reason: 'agent-error',
          result: null,
          artifact: sessionId,
          durationMs,
          note: oneLine(noteMask(`${base} error=${hostError}`), AGENT_NOTE_BUDGET),
          text,
          sessionId,
        };
      }
      // 额度已在准入层预占（语义是「开始的会话数」），成功路径不再重复计数。
      return {
        status: 'done',
        stage: 'agent',
        reason: '',
        // agent 任务没有脚本断言，`result.ok` 语义是「会话正常结束」；
        // reasons 里留准入轨迹（哪条白名单、哪个 preset、工具策略快照大小），便于审计追溯。
        result: {
          ok: true,
          reasons: [
            `allow:${allow.id}`,
            `preset:${oneLine(config.agentPreset, 60)}`,
            `tools:${(config.agentTools && config.agentTools.allowedPresets ? config.agentTools.allowedPresets.length : 0)}`,
            `budget:${Math.max(0, quota.used - 1)}/${quota.limit}`,
          ],
        },
        artifact: sessionId,
        durationMs,
        note: oneLine(noteMask(`${base} text=${text ? text.length : 0}ch${text ? '' : ' no-text'}${text ? ' answer="' + oneLine(noteMask(text), 160) + '"' : ''}`), AGENT_NOTE_BUDGET),
        text,
        sessionId,
      };
    } catch (err) {
      return {
        status: 'failed',
        stage: 'agent',
        reason: 'agent-run-failed',
        result: null,
        artifact: sessionId,
        durationMs: now() - startedAt,
        note: oneLine(noteMask(`stage=agent session=${sessionId} reason=agent-run-failed ${(err && err.message) || err}`), AGENT_NOTE_BUDGET),
        text: '',
        sessionId,
      };
    } finally {
      if (timer) clearTimeout(timer);
      if (runOpts.signal) {
        try {
          runOpts.signal.removeEventListener('abort', onAbort);
        } catch {
          /* ignore */
        }
      }
      try {
        if (handle && typeof handle.dispose === 'function') await disposeWithTimeout(handle);
      } catch (err) {
        log.warn(`agent dispose 失败 session=${sessionId} ${(err && err.message) || err}`);
      }
    }
  }

  return { run, available, approvals, budget, get host() { return host; } };
}

/**
 * agent 模式下必须同时配置的项；返回缺失的键名（逗号分隔），齐全或未开启返回空串。
 * 0.1.0 不支持 agent 交付，这里的用途是：即便有人手动打开开关，也不允许裸配置运行
 * （没有 preset = 任务书即提示词；没有 cwd 白名单 = 会话目录不受限）。
 */
export function missingAgentConfig(config = {}) {
  if (!config.agentEnabled) return '';
  const missing = [];
  if (!String(config.agentPreset || '').trim()) missing.push('agentPreset');
  if (!String(config.agentCwdRoot || '').trim()) missing.push('agentCwdRoot');
  return missing.join(',');
}

/**
 * milestone 2 的策略层是否就绪。返回空串表示通过，否则是 worker_status / 任务 note
 * 里的原因码。两条都是 fail closed：
 *   - 白名单为空：没有条目能匹配，等于「什么都能进」，不如什么都别进；
 *   - 工具策略要求按预设运行时禁工具：0.2.0 不做这件事，说了做不到就只能拒绝。
 */
export function missingAgentPolicy(config = {}) {
  if (!config.agentEnabled) return '';
  const list = Array.isArray(config.agentAllowlist) ? config.agentAllowlist : [];
  if (list.length === 0) return 'agent-allowlist-empty';
  const tools = normalizeAgentTools(config.agentTools).tools;
  const deny = Array.isArray(tools.deny) ? tools.deny : [];
  if (deny.length) return `agent-tools-unsupported:${deny.join(',')}`;
  // preset 白名单：可用性判定必须和 run() 用同一个 checkAgentPreset，
  // 否则 worker_status 会说「可用」，而每个任务都被 agent-preset-denied 拒（审计第二遍实测过）。
  const preset = checkAgentPreset(config.agentPreset, tools);
  if (!preset.ok) return preset.reason;
  // 提示词闸门自己写错（extraRules 编不过 / 疑似 ReDoS）：这不是「少一条规则」，是配置无效
  const gate = config.agentPromptGate || {};
  if (gate.invalid) return 'agent-prompt-gate-invalid';
  return '';
}

/**
 * DSH 适配层：唯一直接使用 ctx.agents / ctx.agentLoop / ctx.agentPresets / ctx.sessions 的地方。
 * 0.4.0+ 优先走 ctx.agents.create(...)（preset 必须由 setup 里的 agentPresets.mount 落实）；
 * 旧版回退 ctx.agentLoop.createAgent(ctx, ...)。服务每次现查，不缓存晚注册的 null。
 * available() 失败时返回可读 reason，不抛异常（抛了会把主循环带走）。
 */
export function createDshAgentHost(opts = {}) {
  const ctx = opts.ctx;
  const config = opts.config || {};
  // preset id 允许配置里带首尾空白；所有对外调用（available/start/resolve/mount）统一用 trim 后的值。
  const configuredPreset = typeof config.agentPreset === 'string' ? config.agentPreset.trim() : '';
  const log = opts.log || { info() {}, warn() {}, error() {}, debug() {} };
  const errors = new Map();
  /** errors Map 的上界：只留最近 200 条，避免长跑进程里无界增长。 */
  const MAX_ERRORS = 200;
  /**
   * 我们自己起过的会话 id（含 agent 侧 id）。
   * v2.6.22：agent/error 的 payload 不一定带 session.id —— 有的版本只给 agent.id，
   * 而 agent.id 与 sessionId 未必相同。旧逻辑只认 `worker-` 前缀，
   * 这类错误会被整条丢掉，症状是「任务 done、无文本、也没有失败原因」。
   */
  const ownSessionIds = new Set();
  const MAX_OWN = 500;
  /** agent.id → 我们自己的 sessionId：错误事件的键未必等于 sessionId，统一回填。 */
  const agentToSession = createBoundedMap(MAX_AGENT_TO_SESSION);
  let lastDroppedTrace = 0;
  const rememberSession = (id) => {
    const key = String(id || '');
    if (!key) return;
    ownSessionIds.add(key);
    if (ownSessionIds.size > MAX_OWN) {
      const oldest = ownSessionIds.values().next().value;
      if (oldest !== undefined) ownSessionIds.delete(oldest);
    }
  };
  let unsubscribe = null;

  const readService = (key) => {
    if (!ctx) return null;
    if (typeof ctx.get === 'function') {
      try {
        const svc = ctx.get(key);
        if (svc) return svc;
      } catch {
        /* ignore */
      }
    }
    try {
      return ctx[key] || null;
    } catch {
      return null;
    }
  };
  /** 经 DSH 0.4.0+ ctx.agents.create 起的 agent：cancel 必须带 cause（见 Agent.cancel(cause, options?)）。 */
  const modernAgents = new WeakSet();
  /**
   * 每次调用现查服务（不缓存）：Cordis 服务可能晚注册/重载。
   * 优先 DSH 0.4.0+ 的 ctx.agents.create；旧版回退 ctx.agentLoop.createAgent。
   */
  const resolveAgentApi = () => {
    const agents = readService('agents');
    if (agents && typeof agents.create === 'function') return { mode: 'agents', agents };
    const agentLoop = readService('agentLoop');
    if (agentLoop && typeof agentLoop.createAgent === 'function') return { mode: 'agentLoop', agentLoop };
    return null;
  };
  /** 0.4.0 的 preset 由调用方在 setup(agentCtx) 里 mount；两个方法缺一不可。 */
  const resolvePresetService = () => {
    const presets = readService('agentPresets');
    if (presets && typeof presets.resolve === 'function' && typeof presets.mount === 'function') return presets;
    return null;
  };

  // rc.3 的坑：kick() 会把 turn 里的异常吞掉，症状是「任务 20ms 就完成、没有任何输出」。
  // 唯一能看见错误的是 agent/error 事件 —— 必须订阅，否则失败看起来像成功。
  try {
    {
      const bound = subscribeEvent(ctx, 'agent/error', (payload) => {
        try {
          const id =
            (payload && payload.session && payload.session.id) ||
            (payload && payload.agent && payload.agent.id) ||
            (payload && payload.sessionId) ||
            '';
          const msg = (payload && (payload.error && (payload.error.message || payload.error))) || 'agent/error';
          // 只收我们自己起的会话（sessionId 以 worker- 开头）：否则任何会话的报错
          // 都会被塞进这张表，既会串到别人任务上，Map 也会无界增长。
          // v2.6.22：除了前缀，也认我们登记过的 id（含 agent.id）—— 见 ownSessionIds 注释。
          const rawId = String(id || '');
          const mapped = agentToSession.get(rawId) || '';
          const isOwn = Boolean(rawId) && (rawId.startsWith('worker-') || ownSessionIds.has(rawId));
          if (isOwn) {
            const key = mapped || rawId;
            errors.set(key, String(msg).slice(0, 300));
            if (mapped) errors.set(rawId, String(msg).slice(0, 300));
            if (errors.size > MAX_ERRORS) {
              const oldest = errors.keys().next().value;
              if (oldest !== undefined) errors.delete(oldest);
            }
          } else if (rawId) {
            // 诊断用：被丢弃的错误留一条痕迹，避免「完全查不到原因」。节流到 60 秒一条。
            const nowTs = Date.now();
            if (nowTs - lastDroppedTrace > 60000) {
              lastDroppedTrace = nowTs;
              log.warn(`agent/error 丢弃（非本插件会话）id=${rawId.slice(0, 60)} msg=${String(msg).slice(0, 160)}`);
            }
          }
        } catch {
          /* ignore */
        }
      }, { trace: (m) => log.warn(m) });
      // 订阅返回值是退订函数（cordis 约定）：留着，dispose 时调用，
      // 否则插件重载会把同一个 handler 越挂越多。
      if (typeof bound.unsub === 'function') unsubscribe = bound.unsub;
      if (bound.kind !== 'root') {
        log.warn(`agent/error 未挂到 root ctx（当前=${bound.kind}${bound.error ? '，' + bound.error : ''}），turn 异常可能静默丢失`);
      }
    }
  } catch (err) {
    log.warn(`agent/error 订阅失败：${(err && err.message) || err}`);
  }

  return {
    /** 退订 + 清表：插件 dispose 时调用（index.js 的 disposeAll 会调它）。 */
    dispose() {
      try {
        if (typeof unsubscribe === 'function') unsubscribe();
      } catch {
        /* ignore */
      }
      unsubscribe = null;
      errors.clear();
    },

    available() {
      const api = resolveAgentApi();
      if (!api) {
        return { ok: false, reason: 'agent 运行接口不可用（DSH 0.4.0+ 需提供 ctx.agents.create，旧版需提供 ctx.agentLoop.createAgent；服务晚注册时下次调用会自动重读）' };
      }
      if (api.mode === 'agents') {
        // DSH 0.4.0 起 agents.create 不会按 meta.agentPreset 自动挂 preset（由调用方 setup 负责）。
        // 未挂 preset 的 worker 会话会继承宿主全部工具 ⇒ 必须 fail-closed，绝不静默降级。
        if (!configuredPreset) {
          return { ok: false, reason: 'agent-preset-required: DSH 0.4.0+ ctx.agents.create 路径必须显式配置 preset（由 agentPresets.mount 在发布前落实），拒绝以未挂 preset 的默认工具面启动' };
        }
        if (!resolvePresetService()) {
          return { ok: false, reason: `agent-preset-unavailable: ctx.agentPresets.resolve/mount 不可用，无法在 agents.create 路径落实 preset=${configuredPreset}；拒绝降级为未挂 preset 的会话` };
        }
        return { ok: true, reason: '' };
      }
      const sessions = readService('sessions');
      if (!sessions || typeof sessions.get !== 'function') {
        return { ok: false, reason: 'sessions 服务不可用（旧版 agentLoop.createAgent 路径需要 ctx.sessions.get；服务晚注册时下次调用会自动重读）' };
      }
      return { ok: true, reason: '' };
    },

    /** AUD-01/02：可选模型目录查询；优先查 DSH ctx 暴露的 provider/model 服务，无目录时返回 null。 */
    async listModels(provider) {
      const candidates = [
        readService('providers'),
        readService('models'),
        readService('llm'),
        readService('modelRegistry'),
        readService('agentLoop'),
      ].filter(Boolean);
      for (const svc of candidates) {
        try {
          if (typeof svc.listModels === 'function') {
            const list = normalizeModelList(await svc.listModels(provider), provider);
            if (list.length > 0) return list;
          }
          if (typeof svc.getModels === 'function') {
            const list = normalizeModelList(await svc.getModels(provider), provider);
            if (list.length > 0) return list;
          }
          if (typeof svc.getProvider === 'function' && provider) {
            const prov = await svc.getProvider(provider);
            const list = normalizeModelList(prov && prov.models, provider);
            if (list.length > 0) return list;
          }
          if (Array.isArray(svc.models)) {
            // v2.8.26 校验加固：`svc.models` 可能是「provider 容器」而不是模型清单
            // （例如 ctx.providers.models = [{id:'deepseek-account'}, …]）。
            // 直接把容器 id 当模型名会得到一份假目录，把所有模型都判成不在清单里。
            // 只接受显式带 models 数组的容器，且展开后必须真的拿到模型；否则跳过该探测。
            const flat = [];
            for (const item of svc.models) {
              if (item && typeof item === 'object' && Array.isArray(item.models)) flat.push(...item.models);
            }
            if (flat.length > 0) {
              const list = normalizeModelList(flat, provider);
              if (list.length > 0) return list;
            }
          }
        } catch {
          /* ignore single service probe error */
        }
      }
      return null;
    },

    async start({ sessionId, cwd, provider, model, signal } = {}) {
      const api = resolveAgentApi();
      if (!api) {
        // 调用方绕过 available() 直接 start 时也不能假装启动成功。
        throw new Error('agent-unavailable: 未找到可用的 agent 运行接口（需要 DSH 0.4.0+ ctx.agents.create 或旧版 ctx.agentLoop.createAgent）');
      }
      const meta = {};
      if (cwd) meta.cwd = cwd;
      // preset 决定会话能用哪些工具/权限（0.1.0 起 agent 模式要求显式配置）。
      if (configuredPreset) meta.agentPreset = configuredPreset;
      const agentOptions = {};
      if (provider) agentOptions.provider = provider;
      if (model) agentOptions.model = model;
      let handle;
      if (api.mode === 'agents') {
        if (!configuredPreset) {
          throw new Error('agent-preset-required: DSH 0.4.0+ ctx.agents.create 路径必须显式配置 preset（由 agentPresets.mount 在发布前落实），拒绝以未挂 preset 的默认工具面启动');
        }
        // available() 已核验过；这里重新读服务（两次调用之间可能被卸载）。
        const presets = resolvePresetService();
        if (!presets) {
          throw new Error(`agent-preset-unavailable: ctx.agentPresets.resolve/mount 不可用，拒绝在未挂 preset=${configuredPreset} 的情况下用 agents.create 启动（会绕过工具白名单）`);
        }
        const resolved = await presets.resolve(configuredPreset);
        // resolve 返回 broken 表示该 preset 的定义/装配已损坏：挂上去只会得到半残工具面，必须显式失败。
        if (resolved && resolved.broken) {
          throw new Error(`agent-preset-broken: preset=${configuredPreset} 已损坏，拒绝启动：${String(resolved.broken).slice(0, 200)}`);
        }
        const resolvedId = String((resolved && resolved.id) || configuredPreset);
        meta.agentPreset = resolvedId;
        // 与 dsh-api-session-controller 一致：setup 在 agent 发布前把 preset 挂到 agentCtx；
        // 不做这一步，agents.create 起的会话就只有宿主默认工具面。
        const setup = async (agentCtx) => {
          await presets.mount(agentCtx, resolvedId);
        };
        const request = { sessionId };
        if (Object.keys(meta).length) request.meta = meta;
        if (Object.keys(agentOptions).length) request.agentOptions = agentOptions;
        if (signal) request.signal = signal;
        request.setup = setup;
        handle = await api.agents.create(request);
        if (handle && handle.agent && (typeof handle.agent === 'object' || typeof handle.agent === 'function')) {
          modernAgents.add(handle.agent);
        }
      } else {
        handle = await api.agentLoop.createAgent(ctx, {
          sessionId,
          meta: Object.keys(meta).length ? meta : undefined,
          agentOptions: Object.keys(agentOptions).length ? agentOptions : undefined,
          signal,
        });
      }
      // v2.6.22：把 agent 侧 id 记下来。错误事件的 payload.session.id 与 agent.id
      // 未必都等于 sessionId，不登记就会把「本会话的错误」当成别人的丢弃。
      try {
        rememberSession(sessionId);
        const aid = handle && handle.agent && handle.agent.id;
        const sid2 = handle && handle.agent && handle.agent.session && handle.agent.session.id;
        for (const cand of [aid, sid2]) {
          const key = String(cand || '');
          if (!key) continue;
          rememberSession(key);
          agentToSession.set(key, String(sessionId));
        }
      } catch {
        /* ignore */
      }
      return handle;
    },

    async deliver(agent, text) {
      // v2.6.21：followup() 收的是 **UserMessage 实例**，不是随手拼的对象。
      // DSH 的 createUserMessage() = deepFreeze(structuredClone({ ...input, id, role:'user' }))；
      // 少了 role/id，inbox 会收下但不进 driver —— 症状是「会话 2.5 秒就结束、
      // 没有任何模型请求、取不到文本、也不报错」（worker-1 实测 budget 涨了 1、text=0ch）。
      // source 仍必须是「插件来源」：省略会被当成人类输入（rc.3 实测）。
      const message = {
        id: crypto.randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: String(text || '') }],
        source: { kind: config.agentSourceKind || 'cordis-host-runner' },
      };
      await agent.followup(message);
    },

    async waitIdle(agent) {
      await agent.whenIdle();
    },

    cancel(agent) {
      try {
        if (!agent || typeof agent.cancel !== 'function') return;
        if (modernAgents.has(agent)) {
          // DSH 0.4.0：Agent.cancel(cause, options?) 的 cause 必填
          // （{ kind: 'user' } | { kind: 'parent' } | { kind: 'hook', reason } | { kind: 'disposed' }）。
          agent.cancel({ kind: 'user' });
        } else {
          agent.cancel();
        }
      } catch {
        /* ignore */
      }
    },

    async finalText(agent, sessionId) {
      let session = null;
      try {
        const sessions = readService('sessions');
        session = (agent && agent.session) || (sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : null);
      } catch {
        session = null;
      }
      // DSH 0.4.0：ownEvents 已标记 @deprecated（dsh-session/src/session.ts:101-107），新 API 是
      // 异步 readEvents()（:92-99）；旧版运行时没有 readEvents，才回退 ownEvents。
      let events = [];
      try {
        if (session && typeof session.readEvents === 'function') events = (await session.readEvents()) || [];
        else if (session && typeof session.ownEvents === 'function') events = session.ownEvents() || [];
      } catch {
        events = [];
      }
      if (!Array.isArray(events)) events = Array.from(events);
      for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i];
        if (!ev || ev.type !== 'assistant/message') continue;
        const text = textFromEvent(ev);
        if (text) return text;
      }
      // v2.6.23 兜底：事件类型/字段形状不止一种（assistant/message 之外还有 chunk/attempt，
      // 数据可能挂在 data.message / data.blocks / content 上）。倒序扫一遍所有事件，
      // 只要能捞到 text 块就返回 —— 拿不到再走诊断日志。
      for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i];
        if (!ev) continue;
        // 别把「我们自己投进去的任务书」当成回答：user/* 事件里有同样的 text 块。
        if (String(ev.type || '').startsWith('user/')) continue;
        const text = textFromEvent(ev);
        if (text) return text;
      }
      // 诊断：把「有没有会话 / 事件类型分布 / 最后一条 assistant 事件的块类型」写进日志，
      // 免得每次只能靠猜（worker-1 那两次就是 done + text=0ch，日志里什么都没有）。
      try {
        const types = new Map();
        for (const ev of events) {
          const t = String((ev && ev.type) || '?');
          types.set(t, (types.get(t) || 0) + 1);
        }
        const brief = [...types.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([t, n]) => `${t}×${n}`)
          .join(' ');
        log.warn(`agent 无文本：session=${session ? 'yes' : 'no'} events=${events.length} ${brief}`.slice(0, 180));
        let last = null;
        for (let i = events.length - 1; i >= 0; i--) {
          if (events[i] && String(events[i].type || '').startsWith('assistant/')) {
            last = events[i];
            break;
          }
        }
        if (last) {
          const raw = last.data || last;
          const blocks = raw.blocks || (raw.message && raw.message.content) || raw.content || [];
          const blockTypes = Array.isArray(blocks) ? blocks.map((b) => String((b && b.type) || '?')).slice(0, 6).join(',') : typeof blocks;
          const keys = Object.keys(raw).slice(0, 8).join(',');
          log.warn(`agent 无文本：lastType=${last.type} blockTypes=[${blockTypes}] keys=[${keys}]`.slice(0, 180));
        }
      } catch {
        /* ignore */
      }
      return '';
    },

    popError(sessionId) {
      const key = String(sessionId || '');
      const msg = errors.get(key) || '';
      if (msg) errors.delete(key);
      return msg;
    },
  };
}
