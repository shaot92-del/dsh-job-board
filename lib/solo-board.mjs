/**
 * solo-board.mjs —— 插件自带的「本机板子」（v1.5.0）。
 *
 * 背景：从插件市场装完 dsh-team 的用户，第一次启用时既没有板子进程、也没有 token，
 * 面板只会一片空白（worker-3 就是这么卡住的）。这个模块让插件在**零配置**下也能自举：
 * 没有 token/boardUrl 时，在 127.0.0.1 上起一个最小板子，随机生成 token，状态落在
 * 插件自己的状态目录里。用户不需要装 Python、不需要改 cordis.patch.yml。
 *
 * 它只实现 solo 需要的子集（12 条路由），语义与 tools/board_server.py 对齐：
 *   GET  /api/health          无 token 只回 {ok:true}
 *   GET  /api/board           快照（需要 token）
 *   POST /api/create|claim|take|untake|attach|mark|beat|release|caps|metrics|say|seen
 *
 * 刻意的边界：
 *   · 只监听 127.0.0.1，不对外网开放；多机团队仍用 Python 板子（功能全、已加固）。
 *   · 每次写都落盘（tmp + rename），崩溃后任务不丢。
 *   · token 只接受精确匹配（timingSafeEqual），不做「空 token 放行」。
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { sleepSync } from './state-file.mjs'
import { validateCreateRequest } from './dispatch-service.js'
import { isBlockedPort } from './safe-port.mjs'

const BOARD_ID_RE = /^board-[0-9a-f]{32}$/
const newBoardId = () => `board-${randomBytes(16).toString('hex')}`
const SOLO_SERVER_VERSION = (() => {
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim()
  } catch { /* ignore */ }
    return '2.10.7'
})()
const ALIAS_STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g

const MAX_BODY_BYTES = 1024 * 1024
// v2.0.2：与 Python 板子对齐，避免 solo 的 tasks 无上限增长 / 可被无限造任务。
const MAX_ACTIVE_TASKS = 5000
const TERMINAL_TTL_SEC = 30 * 24 * 3600
const TERMINAL_STATUS = new Set(['done', 'failed', 'blocked', 'superseded'])
const TASK_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const getTask = (state, id) => (hasOwn(state.tasks, id) ? state.tasks[id] : null)
const activeCount = (state) =>
  Object.keys(state.tasks).filter((id) => !TERMINAL_STATUS.has(str((state.tasks[id] || {}).status))).length
function pruneTerminal(state) {
  // v2.0.3：终态任务不参与上限，但也不能无限长；加载时剪掉 30 天前的终态记录。
  for (const id of Object.keys(state.tasks)) {
    const t = state.tasks[id]
    if (TERMINAL_STATUS.has(str(t.status)) && now() - Number(t.updated_at || t.claimed_at || 0) > TERMINAL_TTL_SEC) {
      delete state.tasks[id]
    }
  }
}
const ONLINE_WINDOW = 1200
const DEFAULT_MINUTES = 30
const STALE_GRACE = 120
const EFFECTIVE_TERMINAL = new Set(['done', 'failed', 'blocked', 'superseded'])
const STATUS_WHITELIST = new Set(['queued', 'claimed', 'running', 'done', 'failed', 'blocked', 'superseded', 'stale'])
const RELEASE_STATUS = new Set(['done', 'blocked', 'failed', 'queued', 'superseded'])

// Issue #10-1/#10-2：与 tools/board_server.py 对齐的 fencing token（lease_epoch）与协议兼容规则。
// 新 Worker claim 带 protocol>=2 → 本次 attempt lease_protocol=2（fenced），每次新 attempt 递增 epoch；
// 旧 Worker 不带 protocol（按 0）→ lease_protocol=0，仅 holder-scoped 兼容，无 fencing 保护；
// 一旦任务被新 Worker / attach / take 接管，旧 Worker 的延迟写入（无 epoch 或旧 epoch）一律 409。
export const WORKER_PROTOCOL_FENCED = 2
const leaseEpochOf = (t) => {
  const v = t && t.lease_epoch
  return Number.isInteger(v) && v > 0 ? v : 0
}
const leaseFenced = (t) => t && t.lease_protocol === WORKER_PROTOCOL_FENCED
const bumpLeaseEpoch = (t) => {
  const next = leaseEpochOf(t) + 1
  t.lease_epoch = next
  return next
}
function parseLeaseEpoch(body) {
  if (!body || !hasOwn(body, 'lease_epoch') || body.lease_epoch === null || body.lease_epoch === '') {
    return { present: false, value: null, error: null }
  }
  const raw = body.lease_epoch
  const error = [400, { error: 'invalid-lease-epoch', code: 'invalid-lease-epoch', hint: 'lease_epoch 必须是非负整数' }]
  let val
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0) return { present: false, value: null, error }
    val = raw
  } else if (typeof raw === 'string') {
    const s = raw.trim()
    if (!/^[0-9]{1,18}$/.test(s)) return { present: false, value: null, error }
    val = Number(s)
  } else {
    return { present: false, value: null, error }
  }
  return { present: true, value: val, error: null }
}
function parseWorkerProtocol(body) {
  const raw = body && body.protocol
  if (raw === undefined || raw === null || raw === '') return { value: 0, error: null }
  const error = [400, { error: 'invalid-protocol', code: 'invalid-protocol', hint: 'protocol 必须是非负整数' }]
  let val
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0) return { value: 0, error }
    val = raw
  } else if (typeof raw === 'string') {
    const s = raw.trim()
    if (!/^[0-9]{1,9}$/.test(s)) return { value: 0, error }
    val = Number(s)
  } else {
    return { value: 0, error }
  }
  return { value: val, error: null }
}
function leaseViewOf(t) {
  return {
    lease_epoch: leaseEpochOf(t),
    lease_protocol: leaseFenced(t) ? WORKER_PROTOCOL_FENCED : 0,
    fenced: !!leaseFenced(t),
    holder: str(t.holder),
  }
}
function fenceReject(t, taskId, ep, targetStatus = '') {
  if (targetStatus === 'superseded') return null
  const cur = leaseEpochOf(t)
  if (ep.present) {
    if (ep.value !== cur) {
      return [409, {
        error: 'lease-epoch-stale',
        code: 'lease-epoch-stale',
        task_id: taskId,
        lease_epoch: cur,
        holder: str(t.holder),
        hint: '租约已被新 attempt 接管（fencing token 已过期），本次写入被拒绝且未改状态',
      }]
    }
    return null
  }
  if (leaseFenced(t)) {
    return [409, {
      error: 'lease-epoch-required',
      code: 'lease-epoch-required',
      task_id: taskId,
      lease_epoch: cur,
      holder: str(t.holder),
      hint: '该任务由支持 fencing 的 Worker 持有，写入必须携带当前 lease_epoch',
    }]
  }
  return null
}

const now = () => Math.floor(Date.now() / 1000)
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const clip = (v, n) => str(v).trim().slice(0, n)

// v2.6.27（安全审计 P1，v266-solo-redact）：solo 板子原来只 clip 不 redact，
// 副机把 token / 家目录写进 note 就原样进看板。规则与 tools/board_server.py 的
// _SECRET_RULES 同源（Python 侧是权威，两边改动要同步）。
const ACTIVE_AUTH_TOKENS = new Set()
const REDACT_RULES = [
  // v2.10.3（SEC-03 同步 + TR-04 收紧）：Authorization 任意 scheme 或裸值最前整体替换，与 log.js / board_server.py 同源
  /(\bauthorization["']?[ \t]*[:=][ \t]*["']?)(?:(?:[A-Za-z][A-Za-z0-9._-]{0,31}[ \t]+(?!(?:set-cookie|cookie|x-board-token|x-board-ui-session|authorization)\b))?(?:(?:[A-Za-z0-9._-]+(?:[ \t]+=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+)|=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')|=[^\s'",;}]+))|(?:[A-Za-z0-9._-]+:[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+))|(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+))(?:(?:[ \t]*,?[ \t]*)(?!(?:set-cookie|cookie|x-board-token|x-board-ui-session|authorization)\b)[A-Za-z0-9._-]+(?:[ \t]+=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s'",;}]+)|=[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')|=[^\s'",;}]+))*)/gi,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  /nt_[0-9a-fA-F]{32}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /AQ\.[A-Za-z0-9_-]{30,}/g,
  /MC4CAQAwBQYDK2Vw[A-Za-z0-9+/=]{40,}/g,
  /(?:--token|-token)\s+['"]?[^\s'",;}]+/gi,
  /(\b(?:private[_-]?key(?:b64)?|x-board-token|x-board-ui-session|session[_-]?token|session[_-]?id|nodetoken|node_token|access_token|api[_-]?key|token|secret|password|boardToken|workerToken|agentToken)\b\s*['"]?\s*[:=]\s*['"]?)[^\s'",;}]+/gi,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /(\baws_secret_access_key\b["']?[ \t]*[:=][ \t]*["']?)[^\s'",;}]+/gi,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /glpat-[A-Za-z0-9_-]{20,}/g,
  /npm_[A-Za-z0-9]{36}/g,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g,
  /:\/\/[^/\s:@]+:[^/\s@]+@/g,
  /((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?[ \t]*[:=][ \t]*["']?)[^\s,'";}]{6,}/gi,
  /(\bpwd["']?[ \t]*[:=][ \t]*["']?)[^\s,'";}]{6,}/g,
  // v2.8.15（P3 裸 PEM）：多行私钥以前整段漏出（单行规则只认 BEGIN 行）。
  // 与 tools/board_server.py 的 _SECRET_RULES 同步（Python 侧用 re.S）。
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
]
// 40–128 位 hex 按凭证处理；只有紧跟 sha256/digest 标签的诊断值才豁免。
// goal 是操作员写的指令，走 redact(text, { hex: false }) 保留 git SHA 等原文。
const HEX_REDACT_RE = /(?<![0-9a-zA-Z])[0-9a-fA-F]{40,128}(?![0-9a-zA-Z])/g
const HEX_LABEL_RE = /(?:sha256|digest)\s*[:=]\s*$/i
function redact(text, opts = {}) {
  if (typeof text !== 'string' || !text) return text
  let out = text.replace(/\b((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi, '$1<redacted>')
  for (const re of REDACT_RULES) {
    re.lastIndex = 0
    out = out.replace(re, (m, prefix) => `${typeof prefix === 'string' ? prefix : ''}<redacted>`)
  }
  if (opts.hex !== false) {
    out = out.replace(HEX_REDACT_RE, (match, offset) => {
      const prefix = out.slice(Math.max(0, offset - 24), offset)
      return match.length === 64 && HEX_LABEL_RE.test(prefix) ? match : '<redacted>'
    })
  }
  for (const token of ACTIVE_AUTH_TOKENS) if (token) out = out.split(token).join('<redacted>')
  return out
}
function redactActiveTokens(text) {
  if (typeof text !== 'string' || !text) return text
  let out = text
  for (const token of ACTIVE_AUTH_TOKENS) if (token) out = out.split(token).join('<redacted>')
  return out
}
/**
 * v2.8.15（G-04）：对象级脱敏移到模块级 —— loadState() 在 startSoloBoard 内
 * 先于局部 const 初始化执行，留在函数内会踩 TDZ。返回普通对象；调用方需要
 * 无原型表时（tasks/machines）自己 Object.assign(Object.create(null), ...)。
 * 与 tools/board_server.py redact_obj(obj, allow_maint_task=...) 同口径：
 * 仅顶层任务在调用方显式传 allowMaintTask: true 时豁免 maint 的 goal/maint_ticket，
 * 嵌套 caps/live/子对象绝不豁免，且仍擦除 ACTIVE_AUTH_TOKENS 字面值。
 */
function redactObj(value, { allowMaintTask = false } = {}) {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((item) => redactObj(item))
  if (value && typeof value === 'object') {
    const isMaint = allowMaintTask && str(value.mode).trim().startsWith('maint')
    if (isMaint) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [
        k,
        (k === 'goal' || k === 'maint_ticket') && typeof v === 'string'
          ? redactActiveTokens(v)
          : redactObj(v),
      ]))
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [
      k,
      allowMaintTask && k === 'goal' && typeof v === 'string'
        ? redact(v, { hex: false })
        : redactObj(v),
    ]))
  }
  return value
}
/** 与 tools/board_server.py _clean_result 同口径。 */
function cleanResult(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  if (typeof v.ok !== 'boolean') return null
  const out = { ok: v.ok }
  for (const k of ['expected', 'actual']) {
    const n = v[k]
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1e12) {
      out[k] = Number.isInteger(n) ? n : Math.round(n * 1000) / 1000
    }
  }
  if (Array.isArray(v.reasons)) {
    const cleaned = v.reasons.slice(0, 5).map((r) => (r == null ? '' : safeField(String(r), 120))).filter(Boolean)
    if (cleaned.length) out.reasons = cleaned
  }
  return out
}
/** 出站文本字段统一入口：先 redact（脱敏）再 clip（截断）。 */
const safeField = (v, n) => clip(redact(v == null ? '' : String(v)), n)
/** goal 是操作员指令：保留 git SHA 等 hex，只做凭证键值/前缀类脱敏。 */
const safeGoal = (v, n) => clip(redact(v == null ? '' : String(v), { hex: false }), n)

/** 键序无关的 JSON 序列化（用于幂等回执的载荷差异诊断）。 */
function stableJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v)
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']'
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableJson(v[k])).join(',') + '}'
}
/**
 * 复审 P3-5：同 epoch 重复终态回执只认「首次终态为准」——不改写已落库内容，但如果本次载荷与已存
 * note/reason/result/remote_id 不同，返回 ignoredChangedPayload 诊断，避免调用方误以为修正已生效。
 */
function outcomePayloadChanged(t, body) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k)
  if (has('note') && safeField(body.note, 500) !== str(t.note)) return true
  if (has('reason') && safeField(body.reason, 120) !== str(t.reason)) return true
  if (has('remote_id') && clip(body.remote_id, 120) !== str(t.remote_id)) return true
  if (has('result')) {
    const incoming = body.result === null ? null : cleanResult(body.result)
    if (stableJson(incoming) !== stableJson(t.result === undefined ? null : t.result)) return true
  }
  return false
}

function timingSafeTextEqual(a, b) {
  const ba = Buffer.from(str(a), 'utf8')
  const bb = Buffer.from(str(b), 'utf8')
  if (ba.length !== bb.length) {
    if (bb.length > 0) timingSafeEqual(bb, bb)
    return false
  }
  return timingSafeEqual(ba, bb)
}

/**
 * NEW-02：与 tools/board_server.py `_maint_receipt_check` 对齐。
 * 完成带票据的 mode=maint 任务时强制校验原 maint_ticket（常量时间比对），
 * 合法匹配写 `maint_receipt_verified = true`；缺失/错票返回 403 `maint-ticket-required` fail-closed。
 * 仅当显式设置 `GP_BOARD_LEGACY_GRACE=1` 时，对未声明 `maint_receipt_protocol=1` 的旧 worker 允许首次无票放行一次。
 */
function maintReceiptCheck(t, body, status) {
  if (status !== 'done') return null
  if (str(t.mode) !== 'maint' || !str(t.maint_ticket)) return null
  const expectedTicket = str(t.maint_ticket)
  const supplied = str(body && body.maint_ticket).trim()
  if (supplied) {
    if (!timingSafeTextEqual(supplied, expectedTicket)) {
      return [403, { error: 'maint-ticket-required', hint: '完成 maint 任务必须带本任务原票据' }]
    }
    t.maint_receipt_verified = true
    delete t.maint_receipt_unverified
    return null
  }
  const graceEnabled = str(process.env.GP_BOARD_LEGACY_GRACE ?? '').trim() === '1'
  if (graceEnabled) {
    if (t.maint_receipt_protocol === 1 || t.maint_receipt_unverified === true) {
      return [403, { error: 'maint-ticket-required', hint: '该任务不支持无票完成（旧 worker 兼容已用完）' }]
    }
    t.maint_receipt_unverified = true
    return 'unverified'
  }
  return [403, { error: 'maint-ticket-required', hint: '完成 maint 任务必须带本任务原票据' }]
}

function emptyState() {
  return { updated: 0, boardId: '', machines: Object.create(null), tasks: Object.create(null), events: [] }
}

export function startSoloBoard({
  stateDir,
  host = '127.0.0.1',
  port = 0,
  token,
  allowLegacyWorkers,
  minWorkerProtocol,
  maxPortAttempts = 12,
  createServer = http.createServer,
  fetchImpl = fetch,
} = {}) {
  if (!stateDir) throw new Error('startSoloBoard 需要 stateDir')
  const portAttemptLimit = Number.isInteger(maxPortAttempts) && maxPortAttempts > 0 ? maxPortAttempts : 12
  const makeServer = typeof createServer === 'function' ? createServer : http.createServer
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch
  // Issue #10-2：异构设备混跑开关（与 tools/board_server.py 同名同默认）。
  // allowLegacyWorkers 默认 true（env GP_BOARD_ALLOW_LEGACY_WORKERS=0/false 可关）；
  // minWorkerProtocol 为显式最低协议版本（env GP_BOARD_MIN_WORKER_PROTOCOL），高于自动推导时生效。
  // 复审 P3-3：显式写了非法值时不静默回落旧协议——记录 configWarnings 并按 fail-closed 处理
  // （allowLegacyWorkers 非法 → false；minWorkerProtocol 非法 → 当前 fenced 协议 2）。
  const configWarnings = []
  let legacyWorkersAllowed
  if (typeof allowLegacyWorkers === 'boolean') {
    legacyWorkersAllowed = allowLegacyWorkers
  } else if (allowLegacyWorkers !== undefined && allowLegacyWorkers !== null && allowLegacyWorkers !== '') {
    configWarnings.push('allowLegacyWorkers 取值非法，已按严格模式处理（false）：请使用 true/false')
    legacyWorkersAllowed = false
  } else {
    const envRaw = str(process.env.GP_BOARD_ALLOW_LEGACY_WORKERS ?? '').trim().toLowerCase()
    if (!envRaw) legacyWorkersAllowed = true
    else if (['0', 'false', 'off', 'no'].includes(envRaw)) legacyWorkersAllowed = false
    else if (['1', 'true', 'on', 'yes'].includes(envRaw)) legacyWorkersAllowed = true
    else {
      configWarnings.push('GP_BOARD_ALLOW_LEGACY_WORKERS 取值非法，已按严格模式处理（false）：请使用 0/1/true/false')
      legacyWorkersAllowed = false
    }
  }
  const MAX_WORKER_PROTOCOL = 999999999
  let explicitMinProto = 0
  if (minWorkerProtocol !== undefined && minWorkerProtocol !== null && minWorkerProtocol !== '') {
    if (Number.isInteger(minWorkerProtocol) && minWorkerProtocol >= 0 && minWorkerProtocol <= MAX_WORKER_PROTOCOL) explicitMinProto = minWorkerProtocol
    else {
      configWarnings.push('minWorkerProtocol 取值非法，已按严格模式处理（2）：请使用 0..999999999 的非负整数')
      explicitMinProto = WORKER_PROTOCOL_FENCED
    }
  }
  const envMinRaw = str(process.env.GP_BOARD_MIN_WORKER_PROTOCOL ?? '').trim()
  let envMinProto = 0
  if (envMinRaw) {
    // minWorkerProtocol 为最多 9 位 ASCII 十进制数字，前导零也占位数，越界按 fail-closed 回退 2 并告警
    if (/^\d{1,9}$/.test(envMinRaw)) envMinProto = Number(envMinRaw)
    else {
      configWarnings.push('GP_BOARD_MIN_WORKER_PROTOCOL 取值非法，已按严格模式处理（2）：请使用 0..999999999 的非负整数')
      envMinProto = WORKER_PROTOCOL_FENCED
    }
  }
  const effectiveMinProto = Math.max(legacyWorkersAllowed ? 0 : WORKER_PROTOCOL_FENCED, explicitMinProto, envMinProto)
  if (configWarnings.length) {
    try { console.warn('[solo-board] 协议门配置告警：' + configWarnings.join('；')) } catch { /* ignore */ }
  }
  const dir = path.resolve(stateDir)
  fs.mkdirSync(dir, { recursive: true })
  const stateFile = path.join(dir, 'solo-board.json')
  const authToken = str(token) || randomBytes(24).toString('hex')
  ACTIVE_AUTH_TOKENS.add(authToken)
  const expected = Buffer.from(authToken, 'utf8')

  let state = emptyState()
  const loadState = () => {
    const next = emptyState()
    try {
      const j = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      if (j && typeof j === 'object') {
        next.updated = Number(j.updated) || 0
        next.boardId = typeof j.boardId === 'string' && BOARD_ID_RE.test(j.boardId) ? j.boardId : ''
        // 复核（v2.0.6，P2-7）：机器表也必须无原型，否则 machine='__proto__' 会写进 Object.prototype。
        next.machines = Object.assign(Object.create(null), j.machines && typeof j.machines === 'object' ? j.machines : {})
        // v2.0.3（复核 L1）：用无原型对象，`tasks['constructor']` 不会再命中原型成员。
        next.tasks = Object.assign(Object.create(null), j.tasks && typeof j.tasks === 'object' ? j.tasks : {})
        next.events = Array.isArray(j.events) ? j.events.slice(-200) : []
        pruneTerminal(next)
        // v2.8.15（G-04）：历史 state 里的明文凭证不能原样回显。加载时先脱敏一次，
        // 之后所有出口（board/take）都只看到打码后的内存副本；磁盘文件保持原样，
        // 避免「读一次就把旧存档改掉」——写盘仍走 save() 的当前状态。
        const redactedTasks = Object.create(null)
        for (const [k, v] of Object.entries(next.tasks)) {
          redactedTasks[k] = redactObj(v, { allowMaintTask: true })
        }
        // Issue #10-1：旧状态文件缺 lease_epoch/lease_protocol 时迁移为 0（未 fencing 的旧 attempt），
        // 不破坏现有数据；下一次 claim/attach/take 递增并落盘。
        for (const t of Object.values(redactedTasks)) {
          if (!t || typeof t !== 'object') continue
          if (!Number.isInteger(t.lease_epoch) || t.lease_epoch < 0) t.lease_epoch = 0
          if (t.lease_protocol !== WORKER_PROTOCOL_FENCED) t.lease_protocol = 0
        }
        next.tasks = redactedTasks
        next.machines = Object.assign(Object.create(null), redactObj(next.machines))
        next.events = redactObj(next.events)
      }
    } catch {
      /* 没有存档就从头开始 */
    }
    return next
  }
  state = loadState()

  const save = () => {
    state.updated = now()
    // 唯一临时名 + Windows EPERM/EBUSY 有限重试，避免并发/杀软占用导致写盘失败。
    const tmp = `${stateFile}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 })
      let lastErr = null
      // v2.10.1（外审 P1-12）：Windows 上 rename 可能被瞬时 EPERM/EBUSY 拦住，
      // 与 agent-budget/state-file 同口径做有限退避重试，仍失败才抛错回滚。
      const waits = [20, 50, 100]
      for (let i = 0; i <= waits.length; i += 1) {
        try {
          fs.renameSync(tmp, stateFile)
          lastErr = null
          break
        } catch (err) {
          lastErr = err
          const code = String((err && err.code) || '')
          if (!/^(EPERM|EBUSY|EACCES)$/.test(code) || i === waits.length) break
          sleepSync(waits[i])
        }
      }
      if (lastErr) throw lastErr
    } catch (e) {
      try { fs.unlinkSync(tmp) } catch { /* ignore */ }
      // 复核（v2.0.6，P1-6）：落盘失败不能当成功。回滚内存到磁盘上的上一版，
      // 再把错误抛给请求层 —— 否则 create/claim 返回 200，重启后任务消失。
      const prevBoardId = state.boardId
      try {
        state = loadState()
        if (!BOARD_ID_RE.test(str(state.boardId))) {
          state.boardId = BOARD_ID_RE.test(str(prevBoardId)) ? prevBoardId : newBoardId()
        }
      } catch {
        /* 回滚失败也仍然要抛 */
      }
      const err = new Error('save-failed: ' + String((e && e.message) || e))
      err.code = 'SAVE_FAILED'
      throw err
    }
  }

  if (!BOARD_ID_RE.test(str(state.boardId))) {
    state.boardId = newBoardId()
    try { save() } catch { /* e.g. read-only / N-02 dir fixture */ }
  }

  const canonMachine = (name) => {
    const raw = clip(name, 60)
    if (!raw) return raw
    for (const k of Object.keys(state.machines)) {
      if (k.toLowerCase() === raw.toLowerCase()) return k
    }
    for (const t of Object.values(state.tasks)) {
      const m = str(t && t.machine)
      if (m && m.toLowerCase() === raw.toLowerCase()) return m
    }
    return raw
  }

  const touchMachine = (name, current = '') => {
    const key = canonMachine(name)
    if (!key) return
    const m = hasOwn(state.machines, key) ? state.machines[key] : {}
    if (current) m.current = current
    m.last_seen = now()
    state.machines[key] = m
  }

  const addEvent = (kind, machine, taskId, text) => {
    const ts = now()
    const tid = str(taskId)
    state.events.push({
      at: ts,
      t: ts,
      kind,
      machine: redact(str(machine)),
      task_id: tid,
      task: tid,
      text: safeField(text, 300),
    })
    if (state.events.length > 200) state.events = state.events.slice(-200)
  }

  const effectiveTask = (t) => {
    const out = { ...t }
    if (out.status === 'claimed' || out.status === 'running') {
      if (now() > Number(out.lease_until || 0) + STALE_GRACE) out.status = 'stale'
    }
    return out
  }

  const snapshot = (ticketForMachine = '') => {
    // 复核（v2.0.6，P2-7）：快照也不能重建普通对象，否则 '__proto__' 任务会从 tasks 里消失。
    // v2.8.0（FIX-01）：票据是 bearer 凭据，只发给「本机自己的」任务；其余任务剥掉
    // maint_ticket（与 tools/board_server.py 的 board_snapshot 同口径）。
    // v2.8.15（G-04）：任务/机器/事件统一过 safeTask / redactObj；票据给目标机时
    // 恢复**原始** bearer 值（脱敏会破坏票据本身）。
    const who = str(ticketForMachine).trim().toLowerCase()
    const tasks = Object.create(null)
    for (const [k, v] of Object.entries(state.tasks)) {
      // safeTask 依赖模块级 redactObj（已先于 startSoloBoard 初始化）
      // eslint-disable-next-line no-use-before-define
      const t = safeTask(effectiveTask(v))
      const owner = str(t.machine).trim().toLowerCase()
      const isMaint = str(t.mode).trim().startsWith('maint')
      if (who && owner === who) {
        if (v.maint_ticket != null) t.maint_ticket = v.maint_ticket
      } else if (isMaint) {
        // TA-15：非目标机视图（含未传 machine 查询参数时）一律隐藏 maint 签名 payload goal。
        t.goal = ''
      }
      tasks[k] = t
    }
    const machines = Object.create(null)
    for (const [name, m] of Object.entries(state.machines)) {
      machines[name] = {
        online: now() - Number(m.last_seen || 0) <= ONLINE_WINDOW,
        current: str(m.current),
        note: redactObj(str(m.note)),
        last_seen: Number(m.last_seen || 0),
        caps: m.caps == null ? null : redactObj(m.caps),
        caps_at: Number(m.caps_at || 0),
        live: m.live == null ? null : redactObj(m.live),
        live_at: Number(m.live_at || 0),
      }
    }
    const counts = {}
    for (const s of ['queued', 'claimed', 'running', 'done', 'blocked', 'failed', 'stale', 'superseded']) {
      counts[s] = Object.values(tasks).filter((t) => t.status === s).length
    }
    return {
      now: now(),
      updated: state.updated,
      boardId: str(state.boardId),
      server: { version: SOLO_SERVER_VERSION, build: 'solo' },
      machines,
      tasks,
      events: redactObj(state.events.slice(-30)),
      counts,
    }
  }

  const json = (res, code, obj) => {
    const body = Buffer.from(JSON.stringify(obj), 'utf8')
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
    })
    res.end(body)
  }


  const safeTask = (task) => {
    const out = redactObj({ ...task }, { allowMaintTask: true })
    delete out.maint_ticket
    return out
  }
  /**
   * v2.8.15（G-04，有意行为变更）：成功 take 的响应仅在请求 machine 与任务目标机
   * 匹配时才返回原始 maint_ticket（非目标机剥除）。
   */
  const taskForTaker = (task, requesterMachine = '') => {
    const view = safeTask(task)
    const owner = str(task && task.machine).trim().toLowerCase()
    const reqM = str(requesterMachine).trim().toLowerCase()
    if (task.maint_ticket != null && owner && reqM && owner === reqM) {
      view.maint_ticket = task.maint_ticket
    }
    return view
  }

  const extractToken = (req) => {
    const hTok = str(req.headers['x-board-token']).trim()
    if (hTok) return hTok
    const auth = str(req.headers.authorization).trim()
    if (auth.length >= 7 && auth.slice(0, 7).toLowerCase() === 'bearer ') {
      return auth.slice(7).trim()
    }
    return ''
  }

  const tokenOk = (req) => {
    const got = Buffer.from(extractToken(req), 'utf8')
    return got.length === expected.length && timingSafeEqual(got, expected)
  }

  const originOk = (req) => {
    const origin = str(req.headers.origin)
    if (!origin) return true
    try {
      const u = new URL(origin)
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]' || u.hostname === '::1'
    } catch {
      return false
    }
  }

  const readJson = (req) =>
    new Promise((resolve) => {
      const n = Number(req.headers['content-length'] || 0)
      if (n > MAX_BODY_BYTES) {
        req.resume()
        resolve({ __tooLarge: true })
        return
      }
      const chunks = []
      let size = 0
      let tooLarge = false
      let settled = false
      const done = (v) => {
        if (settled) return
        settled = true
        resolve(v)
      }
      req.on('data', (c) => {
        size += c.length
        if (size > MAX_BODY_BYTES) {
          tooLarge = true
          chunks.length = 0
        } else if (!tooLarge) {
          chunks.push(c)
        }
      })
      req.on('end', () => {
        if (tooLarge) return done({ __tooLarge: true })
        if (!chunks.length) return done({})
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (!j || typeof j !== 'object' || Array.isArray(j)) {
            return done({ __invalidType: true })
          }
          done(j)
        } catch {
          done({})
        }
      })
      req.on('error', () => done({}))
      req.on('aborted', () => done({}))
      req.on('close', () => done({}))
    })

  // ── 动作（与 board_server.py 的返回形状保持一致）────────────────────────
  const actions = {
    create(body) {
      // Issue #10-3 复审 P2-1：solo 建单不再维护第二套宽松校验——直接复用 dispatch-service
      // 的 validateCreateRequest（与 /api/board/ui/create、uiCreateTask 同一出口）：
      // goal 上限 400 拒绝（不截断）、machine 必须是已上报/已知身份、maint 票据形态与 goal 合法。
      const known = Object.entries(state.machines).map(([id, m]) => ({
        id,
        name: str(((m && m.caps) || {}).alias) || id,
        online: true,
        caps: (m && typeof m.caps === 'object' && m.caps) || {},
      }))
      const checked = validateCreateRequest(body, known)
      if (!checked.ok) return [checked.status, checked.body]
      const p = checked.built.payload
      const taskId = clip(checked.built.taskId, 120)
      if (!TASK_ID_RE.test(taskId)) {
        return [400, { ok: false, error: 'task_id 只能包含字母数字 . _ : @ -，长度 1-128' }]
      }
      if (hasOwn(state.tasks, taskId)) return [409, { ok: false, error: 'task_id 已存在', task_id: taskId }]
      // v2.0.3（复核 D）：上限只算活跃任务；终态记录运行期与加载时统一按 30 天剪枝。
      pruneTerminal(state)
      if (activeCount(state) >= MAX_ACTIVE_TASKS) {
        return [429, { ok: false, error: '活跃任务太多', limit: MAX_ACTIVE_TASKS }]
      }
      const mode = p.mode
      // SEC-R2-01：非 maint 任务的 goal 在首次落盘前必须走 safeGoal 脱敏（与基线一致），
      // title 与 create 事件同样取脱敏后的 goal，禁止明文凭据先落盘再在读路径掩盖。
      const goal = mode === 'maint' ? clip(p.goal, 300) : safeGoal(p.goal, 300)
      state.tasks[taskId] = {
        status: 'queued',
        machine: p.machine,
        owner: p.machine,
        agent: 'board_dispatch',
        title: safeField(p.title, 120) || (mode === 'maint' ? 'maint' : goal.slice(0, 60)),
        goal,
        note: safeField(p.note, 500),
        dispatch: clip(p.dispatch, 20),
        mode,
        workspace: safeField(p.workspace, 300),
        model: clip(p.model, 160),
        // v2.8.0（FIX-01/B1）：solo 板同样要能承载维护写票据（Host 派 maint/agent 任务时带）。
        maint_ticket: clip(p.maint_ticket || '', 2048),
        created_at: now(),
        claimed_at: 0,
        lease_until: 0,
        updated_at: now(),
        progress: '',
        artifact: '',
        remote_id: '',
      }
      addEvent('create', p.machine || 'host', taskId, mode === 'maint' ? 'maint' : (safeField(p.title, 120) || goal.slice(0, 120)))
      save()
      return [200, { ok: true, task_id: taskId, status: 'queued' }]
    },

    claim(body) {
      const taskId = clip(body.task_id, 120)
      const machine = clip(body.machine, 60)
      if (!taskId || !machine) return [400, { error: 'task_id 和 machine 必填' }]
      if (!TASK_ID_RE.test(taskId)) return [400, { error: 'task_id 只能包含字母数字 . _ : @ -，长度 1-128' }]
      const rawReceiptVer = body.maint_receipt_version
      const receiptProtocol = typeof rawReceiptVer !== 'boolean'
        && Number.isInteger(Number(rawReceiptVer || 0))
        && Number(rawReceiptVer || 0) === 1
      // Issue #10-1/2：解析协议版本与能力上报（claim 是唯一决定 lease_protocol 的入口）。
      const proto = parseWorkerProtocol(body)
      if (proto.error) return proto.error
      if (proto.value < effectiveMinProto) {
        return [409, {
          error: 'legacy-worker-disabled',
          code: 'legacy-worker-disabled',
          protocol: proto.value,
          min_worker_protocol: effectiveMinProto,
          hint: '本板已要求支持 lease_epoch fencing 的新版 Worker，请先升级该副机 Worker 后再试',
        }]
      }
      // R-12 对齐 Python 板子：claim 只能认领已存在的任务；未知 task_id 返回 404，不自动建幽灵任务。
      const t = getTask(state, taskId)
      if (!t) {
        return [404, { error: 'task-not-found', task_id: taskId }]
      }
      const eff = effectiveTask(t)
      const reqHolder = clip(body.holder, 120)
      const curHolder = str(t.holder)
      // 同 holder 续租运行中任务：只延长租约，不换 epoch（与 Python 板 do_claim 的 retained 分支一致）。
      if (eff.status === 'running' && curHolder && reqHolder === curHolder) {
        t.lease_until = now() + minutes(body) * 60
        t.updated_at = now()
        if (body.note) t.note = safeField(body.note, 300)
        touchMachine(machine, taskId)
        save()
        return [200, {
          ok: true,
          task_id: taskId,
          lease_until: t.lease_until,
          status: 'running',
          renewed: true,
          ...leaseViewOf(t),
        }]
      }
      if (eff.status === 'claimed' || eff.status === 'running') {
        if (curHolder) {
          if (reqHolder !== curHolder) {
            return [409, {
              error: '已被同机的另一个实例占住（claim 需带同一 holder）',
              task_id: taskId,
              holder: curHolder,
              lease_until: Number(t.lease_until || 0),
            }]
          }
        } else {
          // v2.6.9：旧实例没登记 holder，无法确认是不是同一执行者 —— fail-closed。
          return [409, { error: '旧占位没有登记 holder，无法确认归属；等租约过期后再接管', task_id: taskId, lease_until: Number(t.lease_until || 0) }]
        }
      }
      if (eff.status === 'done' || eff.status === 'superseded') {
        return [409, { error: eff.status === 'done' ? '已完成' : '已作废', task_id: taskId }]
      }
      // FIX-11（2.8.24，P2）：failed/blocked 也是终态，不能被 solo 板 claim 翻回 claimed。
      if (eff.status === 'failed' || eff.status === 'blocked') {
        return [409, {
          error: 'task-terminal',
          hint: eff.status === 'failed' ? '已失败（需重新派单）' : '已阻塞（需人工处理）',
          status: eff.status,
          task_id: taskId,
        }]
      }
      const took = eff.status === 'stale'
      const nextStatus = eff.status === 'running' ? 'running' : 'claimed'
      const cur = (state.tasks[taskId] = { ...t, status: nextStatus, machine, owner: machine })
      if (receiptProtocol && str(cur.maint_ticket)) {
        cur.maint_receipt_protocol = 1
      }
      // 每次新 attempt（新 claim / 接管过期任务）递增单调 epoch；协议标记由本次 claim 决定。
      const epoch = bumpLeaseEpoch(cur)
      cur.lease_protocol = proto.value >= WORKER_PROTOCOL_FENCED ? WORKER_PROTOCOL_FENCED : 0
      if (cur.lease_protocol === 0) cur.legacy_claimed_at = now()
      if (body.agent) cur.agent = clip(body.agent, 60)
      if (body.note) cur.note = safeField(body.note, 300)
      if (reqHolder) cur.holder = reqHolder
      else delete cur.holder
      cur.claimed_at = now()
      cur.lease_until = now() + minutes(body) * 60
      cur.updated_at = now()
      delete cur.taker
      if (took) {
        cur.progress = ''
        cur.artifact = ''
        delete cur.remote_id
        delete cur.result
        delete cur.reason
        delete cur.started_at
      }
      touchMachine(machine, taskId)
      addEvent('claim', machine, taskId, took ? '接管过期任务' : '')
      save()
      return [200, { ok: true, task_id: taskId, lease_until: cur.lease_until, ...leaseViewOf(cur), lease_epoch: epoch }]
    },

    take(body) {
      const taskId = clip(body.task_id, 120)
      const machine = clip(body.machine, 60)
      const holder = clip(body.holder, 120)
      if (!taskId || !machine) return [400, { error: 'task_id 和 machine 必填' }]
      const t = getTask(state, taskId)
      if (!t) return [404, { error: '没有这道任务', task_id: taskId }]
      const st = effectiveTask(t).status
      if (st === 'done' || st === 'superseded' || st === 'failed' || st === 'blocked') {
        return [409, { error: '任务已结束', status: st }]
      }
      if (str(t.dispatch) !== 'auto') return [409, { error: '不是自动派发任务', dispatch: str(t.dispatch) }]
      const taker = str(t.taker)
      if (st === 'claimed') {
        if (taker.toLowerCase() === machine.toLowerCase()) {
          const curHolder = str(t.holder)
          if (curHolder && holder !== curHolder) {
            return [409, { error: '已被同机的另一个实例占住', taker, holder: curHolder }]
          }
          if (holder) t.holder = holder
          t.lease_until = now() + minutes(body) * 60
          t.updated_at = now()
          save()
          return [200, { ok: true, task_id: taskId, taken: true, reentrant: true, lease_epoch: leaseEpochOf(t), lease_protocol: Number(t.lease_protocol) || 0, task: taskForTaker(t, machine) }]
        }
        if (taker) return [409, { error: '已被别的调度器占住', taker }]
        if (str(t.remote_id)) return [409, { error: '已派出，避免重复派' }]
        if (now() <= Number(t.lease_until || 0) + STALE_GRACE) {
          return [409, { error: '占位未过期', machine: str(t.machine) }]
        }
      } else if (st !== 'queued' && st !== 'stale') {
        return [409, { error: '状态不可派发', status: st }]
      }
      t.status = 'claimed'
      t.taker = machine
      if (holder) t.holder = holder
      else if (str(t.holder) || st === 'stale') {
        // Issue #10-1：无显式 holder 的新占位也轮换 holder，旧协议 Worker 的延迟写入按 holder-scoped 校验被拒。
        t.holder = 'taker:' + machine
      }
      // 调度器占位也是新 attempt：始终换号（单调递增并持久化）。它不是 Worker 认领 ——
      // lease_protocol 保持 0，控制台/旧调度器 take→release/untake（不带 epoch）保持兼容；
      // attach 或新协议 Worker claim 才进入强 fencing。
      bumpLeaseEpoch(t)
      t.lease_protocol = 0
      t.claimed_at = now()
      t.lease_until = now() + minutes(body) * 60
      t.updated_at = now()
      if (st === 'stale') {
        t.progress = ''
        t.artifact = ''
        delete t.remote_id
        delete t.result
        delete t.reason
        delete t.started_at
      }
      addEvent('take', machine, taskId, '调度器占位')
      save()
      return [200, { ok: true, task_id: taskId, taken: true, lease_epoch: leaseEpochOf(t), lease_protocol: 0, task: taskForTaker(t, machine) }]
    },

    untake(body) {
      const taskId = clip(body.task_id, 120)
      const machine = clip(body.machine, 60)
      if (!taskId || !machine) return [400, { error: 'task_id 和 machine 必填' }]
      const t = getTask(state, taskId)
      if (!t) return [404, { error: '没有这道任务', task_id: taskId }]
      // v2.10.0（外审 P1-03）：终态任务不能被 untake 回滚成 queued。
      if (EFFECTIVE_TERMINAL.has(str(t.status))) {
        return [409, { error: '终态任务不能再 untake', status: str(t.status) }]
      }
      if (str(t.taker).toLowerCase() !== machine.toLowerCase()) {
        return [409, { error: '不是你占的', taker: str(t.taker) }]
      }
      // 复核（v2.0.6，P2-8）：同机不同实例不能替对方撤销占位。
      const holder = clip(body.holder, 120)
      const curHolder = str(t.holder)
      const legacyTakerPlaceholder = !holder && curHolder.startsWith('taker:')
      if (curHolder && holder !== curHolder && !legacyTakerPlaceholder) {
        return [409, { error: '占位归另一个实例，拒绝 untake', holder: curHolder }]
      }
      delete t.taker
      delete t.holder
      delete t.remote_id
      t.status = 'queued'
      t.dispatch = 'auto'
      t.claimed_at = 0
      t.lease_until = 0
      t.lease_protocol = 0
      bumpLeaseEpoch(t)
      t.updated_at = now()
      addEvent('untake', machine, taskId, safeField(body.note, 200) || '派发失败，退回队列')
      save()
      return [200, { ok: true, task_id: taskId, status: 'queued' }]
    },

    attach(body) {
      const taskId = clip(body.task_id, 120)
      const remoteId = clip(body.remote_id, 120)
      const machine = clip(body.machine, 60)
      if (!taskId) return [400, { error: 'task_id 必填' }]
      const t = getTask(state, taskId)
      if (!t) return [404, { error: '没有这道任务', task_id: taskId }]
      if (EFFECTIVE_TERMINAL.has(str(t.status))) {
        return [409, { error: '终态任务不能再 attach', status: str(t.status) }]
      }
      // Issue #10-1：attach 轮换 epoch —— 旧持有者/旧 epoch 的延迟写入立即失效（即使 holder 名字相同）。
      const epoch = bumpLeaseEpoch(t)
      t.lease_protocol = WORKER_PROTOCOL_FENCED
      delete t.legacy_claimed_at
      if (machine) {
        t.machine = machine
        t.owner = machine
      }
      if (remoteId) t.remote_id = remoteId
      delete t.dispatch
      delete t.taker
      delete t.holder
      t.status = 'running'
      t.claimed_at = now()
      t.lease_until = now() + minutes(body, 240) * 60
      t.updated_at = now()
      touchMachine(machine || str(t.machine) || 'host', taskId)
      addEvent('attach', machine || str(t.machine) || 'host', taskId, remoteId)
      save()
      return [200, { ok: true, task_id: taskId, remote_id: remoteId, status: 'running', ...leaseViewOf(t), lease_epoch: epoch }]
    },

    mark(body) {
      if (body.maint_ticket !== undefined && body.maint_ticket !== null && typeof body.maint_ticket !== 'string') {
        return [400, { error: 'invalid-field', field: 'maint_ticket', hint: 'maint_ticket 必须是字符串' }]
      }
      const taskId = clip(body.task_id, 120)
      const status = clip(body.status, 20)
      const machine = clip(body.machine, 60)
      const holder = clip(body.holder, 120)
      if (status && !STATUS_WHITELIST.has(status)) {
        return [400, { error: 'status 不在白名单', status }]
      }
      const ep = parseLeaseEpoch(body)
      if (ep.error) return ep.error
      const t = getTask(state, taskId)
      if (!t) return [404, { error: '没有这道任务', task_id: taskId }]
      // 作废归档（superseded）不是租约持有者的回写：活跃任务不允许任何调用方（含当前 epoch 持有者）
      // 直接作废，必须先走 release 的 task-active 守卫或等任务结束。与 Python 板 do_mark 一致。
      if (status === 'superseded') {
        const effNow = effectiveTask(t).status
        if (effNow === 'claimed' || effNow === 'running') {
          return [409, {
            error: 'task-active',
            code: 'task-active',
            hint: '任务已被认领/正在执行，不能作废；请等它结束后再归档',
            task_id: taskId,
            status: effNow,
            holder: str(t.holder),
          }]
        }
      }
      // Issue #10-1/#10-2：fencing 校验先于 identity/holder/terminal 兼容分支 —— 旧 epoch 延迟写
      // 与 fenced 任务缺 epoch 一律返回可诊断的 409 lease-epoch-*，语义与 Python 板 mark 一致。
      const fencedRej = fenceReject(t, taskId, ep, str(status))
      if (fencedRej) return fencedRej
      if (t.machine && !machine && !holder) {
        return [400, { error: 'identity-required', hint: 'mark 必须带 machine（执行机）或 holder' }]
      }
      if (machine && t.machine && canonMachine(machine).toLowerCase() !== canonMachine(t.machine).toLowerCase()) {
        return [409, { error: '不是你占的', holder: str(t.machine) }]
      }
      const curHolder = str(t.holder)
      // fenced 租约的归属凭据是 (machine, lease_epoch)：epoch 匹配时忽略 holder 差异（重启补写 holder 会变）。
      const fencedOk = leaseFenced(t) && ep.present && ep.value === leaseEpochOf(t)
      const terminalNow = EFFECTIVE_TERMINAL.has(str(t.status)) && EFFECTIVE_TERMINAL.has(String(status || ''))
      const expired = Number(t.lease_until || 0) > 0 && now() > Number(t.lease_until || 0)
      const sameMachine = !!(machine && t.machine && canonMachine(machine).toLowerCase() === canonMachine(str(t.machine)).toLowerCase())
      if (EFFECTIVE_TERMINAL.has(str(t.status)) && status && status !== str(t.status) && status !== 'superseded') {
        return [409, { error: '终态任务不能再改状态', status: str(t.status) }]
      }
      if (curHolder && holder !== curHolder && !fencedOk && !(terminalNow && machine) && !(expired && sameMachine)) {
        return [409, { error: '已被同机的另一个实例占住', holder: curHolder }]
      }
      // 同 epoch 重复回执：幂等返回成功，不改状态、不覆盖 note/result、不追加事件。
      if (leaseFenced(t) && ep.present && ep.value === leaseEpochOf(t) && status
          && EFFECTIVE_TERMINAL.has(str(t.status)) && status === str(t.status)) {
        const changed = outcomePayloadChanged(t, body)
        return [200, {
          ok: true, task_id: taskId, status: t.status, idempotent: true, ...leaseViewOf(t),
          ...(changed ? { ignoredChangedPayload: true, idempotentHint: '首次终态为准：同 epoch 重复回执不会覆盖已写入的 note/result/reason/remote_id' } : {}),
        }]
      }
      const receipt = maintReceiptCheck(t, body, status)
      if (Array.isArray(receipt)) return receipt
      if (clip(body.dispatch, 20)) t.dispatch = clip(body.dispatch, 20)
      else delete t.dispatch
      if (status) {
        t.status = status
        if (EFFECTIVE_TERMINAL.has(str(status))) {
          delete t.holder
          delete t.lease_until
        }
      }
      if (Object.prototype.hasOwnProperty.call(body, 'remote_id')) {
        const rid = clip(body.remote_id, 120)
        if (rid) t.remote_id = rid
        else delete t.remote_id
      }
      if (Object.prototype.hasOwnProperty.call(body, 'reason')) {
        const reason = safeField(body.reason, 120)
        if (reason) t.reason = reason
        else delete t.reason
      }
      if (Object.prototype.hasOwnProperty.call(body, 'note') || receipt === 'unverified') {
        let noteText = Object.prototype.hasOwnProperty.call(body, 'note')
          ? safeField(body.note, 500)
          : str(t.note)
        if (receipt === 'unverified' && !noteText.includes('receipt-unverified')) {
          noteText = `${noteText} receipt-unverified`.trim()
        }
        t.note = noteText
      }
      if (Object.prototype.hasOwnProperty.call(body, 'result')) {
        if (body.result === null) {
          delete t.result
        } else {
          const rr = cleanResult(body.result)
          if (rr !== null) t.result = rr
        }
      }
      if (status === 'queued') {
        delete t.result
        delete t.reason
        delete t.taker
        delete t.holder
        delete t.remote_id
        delete t.maint_receipt_verified
        t.dispatch = 'auto'
        t.claimed_at = 0
        t.lease_until = 0
        t.lease_protocol = 0
        bumpLeaseEpoch(t)
      }
      t.updated_at = now()
      save()
      return [200, { ok: true, task_id: taskId, dispatch: str(t.dispatch), status: t.status, ...leaseViewOf(t) }]
    },

    beat(body) {
      const taskId = clip(body.task_id, 120)
      const machine = clip(body.machine, 60)
      const ep = parseLeaseEpoch(body)
      if (ep.error) return ep.error
      const t = getTask(state, taskId)
      if (!t) return [404, { error: '没有这道任务', task_id: taskId }]
      // 复审 P3-1（tester）：fencing 校验必须先于 holder/machine 兼容分支（与 Python do_beat 一致）：
      // 旧 attempt 延迟 beat 统一回 409 lease-epoch-stale，诊断码不再随调用方是否带 holder 漂移。
      const fencedRej = fenceReject(t, taskId, ep)
      if (fencedRej) return fencedRej
      if (canonMachine(str(t.machine)).toLowerCase() !== canonMachine(machine).toLowerCase()) {
        return [409, { error: '不是你占的', holder: str(t.machine) }]
      }
      const curH = str(t.holder)
      const beatH = clip(body.holder, 120)
      if (EFFECTIVE_TERMINAL.has(str(t.status))) {
        return [409, { error: '终态任务不再接受 beat', status: t.status }]
      }
      if (str(t.status) === 'queued') {
        return [409, { error: 'not-claimed', hint: '任务尚未被认领，不能续租' }]
      }
      const beatFencedOk = leaseFenced(t) && ep.present && ep.value === leaseEpochOf(t)
      if (curH && beatH !== curH && !beatFencedOk) {
        return [409, { error: 'beats 的 holder 与占位不一致', holder: curH }]
      }
      t.lease_until = now() + minutes(body) * 60
      t.updated_at = now()
      if (t.status === 'claimed') t.status = 'running'
      if (body.progress) t.progress = safeField(body.progress, 200)
      touchMachine(machine, taskId)
      save()
      return [200, { ok: true, lease_until: t.lease_until, ...leaseViewOf(t) }]
    },

    release(body) {
      if (body.maint_ticket !== undefined && body.maint_ticket !== null && typeof body.maint_ticket !== 'string') {
        return [400, { error: 'invalid-field', field: 'maint_ticket', hint: 'maint_ticket 必须是字符串' }]
      }
      const taskId = clip(body.task_id, 120)
      const machine = clip(body.machine, 60)
      const status = clip(body.status, 20) || 'queued'
      const holder = clip(body.holder, 120)
      if (!RELEASE_STATUS.has(status)) {
        return [400, { error: 'status 只能 done/blocked/failed/queued/superseded' }]
      }
      if (status === 'superseded' && !clip(body.note, 300)) {
        return [400, { error: '作废必须写原因（note）' }]
      }
      const ep = parseLeaseEpoch(body)
      if (ep.error) return ep.error
      const t = getTask(state, taskId)
      if (!t) return [404, { error: '没有这道任务', task_id: taskId }]
      if (status === 'superseded') {
        const effNow = effectiveTask(t).status
        if (effNow === 'claimed' || effNow === 'running') {
          return [409, {
            error: 'task-active',
            code: 'task-active',
            hint: '任务已被认领/正在执行，不能作废；请等它结束后再归档',
            task_id: taskId,
            status: effNow,
            holder: str(t.holder),
          }]
        }
      }
      // Issue #10-1/#10-2：fencing 校验先于 identity/machine/holder 兼容分支（与 Python 板 release 一致）。
      const fencedRej = fenceReject(t, taskId, ep, status)
      if (fencedRej) return fencedRej
      if (t.machine) {
        if (machine) {
          if (canonMachine(str(t.machine)).toLowerCase() !== canonMachine(machine).toLowerCase()) {
            return [409, { error: '不是你占的', holder: str(t.machine) }]
          }
        } else if (!holder) {
          return [400, { error: 'identity-required', hint: 'release 必须带 machine（执行机）或 holder' }]
        }
      }
      const curHolder = str(t.holder)
      const fencedOk = leaseFenced(t) && ep.present && ep.value === leaseEpochOf(t)
      const terminalNow = EFFECTIVE_TERMINAL.has(str(t.status)) && EFFECTIVE_TERMINAL.has(status)
      const expired = Number(t.lease_until || 0) > 0 && now() > Number(t.lease_until || 0)
      const sameMachine = !!(machine && t.machine && canonMachine(machine).toLowerCase() === canonMachine(str(t.machine)).toLowerCase())
      if (EFFECTIVE_TERMINAL.has(str(t.status)) && status && status !== str(t.status) && status !== 'superseded') {
        return [409, { error: '终态任务不能再改状态', status: str(t.status) }]
      }
      if (curHolder && holder !== curHolder && !fencedOk && !(terminalNow && machine) && !(expired && sameMachine)) {
        return [409, { error: '已被同机的另一个实例占住', holder: curHolder }]
      }
      if (leaseFenced(t) && ep.present && ep.value === leaseEpochOf(t)
          && EFFECTIVE_TERMINAL.has(str(t.status)) && status === str(t.status)) {
        return [200, { ok: true, task_id: taskId, status, idempotent: true, ...leaseViewOf(t) }]
      }
      const receipt = maintReceiptCheck(t, body, status)
      if (Array.isArray(receipt)) return receipt
      t.status = status
      t.updated_at = now()
      t.lease_until = 0
      if (EFFECTIVE_TERMINAL.has(str(status))) delete t.holder
      if (status === 'queued') {
        delete t.remote_id
        delete t.result
        delete t.reason
        delete t.taker
        delete t.holder
        delete t.machine
        delete t.maint_receipt_verified
        t.dispatch = 'auto'
        t.claimed_at = 0
        t.lease_protocol = 0
        bumpLeaseEpoch(t)
      }
      // FIX-11（2.8.24，P2）：note 只在显式传入时覆盖，缺省不得清空原有回执/说明。
      if ('note' in body || receipt === 'unverified') {
        let noteText = 'note' in body ? safeField(body.note, 500) : str(t.note)
        if (receipt === 'unverified' && !noteText.includes('receipt-unverified')) {
          noteText = `${noteText} receipt-unverified`.trim()
        }
        t.note = noteText
      }
      if (body.artifact) t.artifact = safeField(body.artifact, 300)
      touchMachine(machine)
      if (machine) {
        const key = canonMachine(machine)
        state.machines[key] = { ...(state.machines[key] || {}), current: '' }
      }
      addEvent(status, machine, taskId, t.note)
      save()
      return [200, { ok: true, task_id: taskId, status, ...leaseViewOf(t) }]
    },

    caps(body) {
      const machine = clip(body.machine, 60)
      const caps = body.caps
      if (!machine || !caps || typeof caps !== 'object' || Array.isArray(caps)) {
        return [400, { error: '需要 machine 与 caps（对象）' }]
      }
      if (Buffer.byteLength(JSON.stringify(caps)) > 8192) return [413, { error: 'caps 太大', limit: 8192 }]
      const key = canonMachine(machine)
      const m = hasOwn(state.machines, key) ? state.machines[key] : {}
      const prevAlias = m.caps && typeof m.caps === 'object' ? m.caps.alias : null
      const safeCaps = redactObj(caps)
      const merged = { ...(m.caps || {}), ...safeCaps }
      if (typeof prevAlias === 'string' && prevAlias.trim()) {
        merged.alias = prevAlias
      } else if (!(typeof merged.alias === 'string' && merged.alias.trim())) {
        delete merged.alias
      }
      m.caps = Buffer.byteLength(JSON.stringify(merged)) > 16384 ? { ...safeCaps, ...(typeof prevAlias === 'string' && prevAlias.trim() ? { alias: prevAlias } : {}) } : merged
      // Issue #10-2：记录该机上报的 Worker 协议版本；旧 Worker 不上报 → 0（doctor 据此告警）。
      m.worker_protocol = Number.isInteger(Number(safeCaps.protocol)) && Number(safeCaps.protocol) >= 0 ? Number(safeCaps.protocol) : 0
      m.caps_at = now()
      m.last_seen = now()
      state.machines[key] = m
      save()
      return [200, { ok: true, machine: key, caps: m.caps, caps_at: m.caps_at }]
    },

    metrics(body) {
      const machine = clip(body.machine, 60)
      const live = body.live
      if (!machine || !live || typeof live !== 'object' || Array.isArray(live)) {
        return [400, { error: '需要 machine 与 live（对象）' }]
      }
      if (Buffer.byteLength(JSON.stringify(live)) > 4096) return [413, { error: 'live 太大', limit: 4096 }]
      const key = canonMachine(machine)
      const m = hasOwn(state.machines, key) ? state.machines[key] : {}
      m.live = redactObj(live)
      m.live_at = now()
      m.last_seen = now()
      state.machines[key] = m
      save()
      return [200, { ok: true, machine: key }]
    },

    say(body) {
      const machine = clip(body.machine, 60)
      addEvent('say', machine || '?', '', safeField(body.text, 300))
      if (machine) touchMachine(machine)
      save()
      return [200, { ok: true }]
    },

    seen(body) {
      const machine = clip(body.machine, 60)
      if (!machine) return [400, { error: 'machine 必填' }]
      touchMachine(machine)
      save()
      return [200, { ok: true }]
    },

    // v2.8.0（FIX-01 / 审计 B1）：与 tools/board_server.py 的 do_alias 对齐 ——
    // solo 板以前没这两条路由，面板改名/移除机器在 solo 模式下直接 404。
    alias(body) {
      const machine = clip(body.machine, 60)
      if (!machine) return [400, { error: '需要 machine（身份名）' }]
      const key = canonMachine(machine)
      const m = hasOwn(state.machines, key) ? state.machines[key] : null
      if (!m || typeof m !== 'object') {
        return [404, { error: '板子上没有这台机器', machine, hint: '先让那台机器上报一次 caps，或确认机器名' }]
      }
      const alias = str(body.alias == null ? '' : body.alias).replace(ALIAS_STRIP_RE, '').replace(/\s+/g, ' ').trim().slice(0, 32)
      if (alias) {
        const lower = alias.toLowerCase()
        for (const [k, mm] of Object.entries(state.machines)) {
          if (k === key || !mm || typeof mm !== 'object') continue
          const other = str((mm.caps || {}).alias).trim()
          if (k.toLowerCase() === lower || (other && other.toLowerCase() === lower)) {
            return [409, { error: '显示名已被使用', alias, conflict: k }]
          }
        }
      }
      const oldAlias = str((m.caps || {}).alias)
      const caps = { ...(m.caps || {}) }
      if (alias) caps.alias = alias
      else delete caps.alias
      m.caps = caps
      m.caps_at = now()
      state.machines[key] = m
      addEvent('alias', key, '', `${oldAlias || '(空)'} -> ${alias || '(空)'}`)
      save()
      return [200, { ok: true, machine: key, alias }]
    },

    // 与 board_server.py 的 do_forget_machine 对齐：在线机器需要显式 force。
    'forget-machine'(body) {
      const machine = clip(body.machine, 60)
      if (!machine) return [400, { error: '需要 machine（身份名）' }]
      const key = canonMachine(machine)
      const m = hasOwn(state.machines, key) ? state.machines[key] : null
      if (!m || typeof m !== 'object') return [404, { error: '板子上没有这台机器', machine }]
      const last = Number(m.last_seen || 0)
      if (now() - last < ONLINE_WINDOW && body.force !== true) {
        return [409, {
          error: '这台机器最近还有心跳，先停掉它的 DSH；它再次上报时会重新出现',
          machine: key,
          last_seen: last,
        }]
      }
      const n = Object.values(state.tasks)
        .filter((t) => t && typeof t === 'object' && canonMachine(t.machine || '') === key).length
      delete state.machines[key]
      state.updated = now()
      addEvent('forget', key, '', `force=${body.force === true} last_seen=${last} tasks=${n}`)
      save()
      return [200, { ok: true, machine: key, forgotten: true, tasks: n }]
    },
  }

  function minutes(body, fallback = DEFAULT_MINUTES) {
    const n = Number(body && body.minutes)
    if (!Number.isFinite(n)) return fallback
    return Math.min(1440, Math.max(1, Math.floor(n)))
  }

  const server = makeServer(async (req, res) => {
    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      return json(res, 400, { error: 'invalid url' })
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (url.pathname === '/api/health') {
        if (!tokenOk(req)) return json(res, 200, { ok: true })
        return json(res, 200, {
          ok: true,
          solo: true,
          version: 4,
          tasks: Object.keys(state.tasks).length,
          authTokens: 1,
          authReads: true,
          singleInstance: true,
          build: 'solo',
          leaseProtocol: 2,
          allowLegacyWorkers: legacyWorkersAllowed,
          minWorkerProtocol: effectiveMinProto,
          configWarnings: configWarnings.slice(),
          routes: ['take', 'untake', 'attach', 'mark', 'release'],
        })
      }
      if (url.pathname === '/api/board') {
        if (!originOk(req)) return json(res, 403, { error: 'origin not allowed' })
        if (!tokenOk(req)) return json(res, 401, { error: 'unauthorized' })
        return json(res, 200, snapshot(url.searchParams.get('machine') || ''))
      }
      return json(res, 404, { error: 'not found' })
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
    if (!originOk(req)) return json(res, 403, { error: 'origin not allowed' })
    if (!tokenOk(req)) return json(res, 401, { error: 'unauthorized' })
    const ctype = str(req.headers['content-type']).split(';')[0].trim().toLowerCase()
    if (ctype && ctype !== 'application/json') return json(res, 415, { error: '需要 application/json' })
    const body = await readJson(req)
    if (body && body.__tooLarge) return json(res, 413, { error: 'payload too large', limit: MAX_BODY_BYTES })
    if (body && body.__invalidType) return json(res, 400, { error: 'invalid-json-body', hint: '请求体必须是 JSON 对象' })
    const name = url.pathname.replace(/^\/api\//, '')
    // v2.9.2（R6）：普通对象查表会命中原型方法（/api/toString 等）→ writeHead("[") → 500。
    // 只认自有属性；未命中一律 404。
    const fn = Object.hasOwn(actions, name) ? actions[name] : null
    if (!fn) return json(res, 404, { error: 'not found' })
    try {
      const [code, payload] = fn(body)
      json(res, code, payload)
    } catch (e) {
      // v2.8.15（N-02）：500 不回显异常详情（可能含本机路径/输入片段），只给 ref；
      // 完整 stack 写本机 stderr，运维按 ref 关联日志。
      const ref = randomBytes(4).toString('hex')
      console.error(`[solo-board] internal error ref=${ref}`, (e && e.stack) || e)
      json(res, 500, { error: 'internal', ref })
    }
  })

  server.on('clientError', (_err, socket) => {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    } catch {
      /* ignore */
    }
  })

  // R-00（2.8.24 / B1-B）：Windows 动态端口范围可低至 1024–15000，系统分配（port=0）或用户指定都可能
  // 落在完整 WHATWG Fetch blocked port（./safe-port.mjs）⇒ fetch 直接 bad port。
  // 命中则关掉重绑（默认最多 12 次），并在返回前用 GET /api/health 自检；耗尽则 fail-closed。
  const initialPort =
    Number.isInteger(port) && port > 0 && port <= 65535 && isBlockedPort(port)
      ? 0
      : port
  const closeServer = (cb) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      if (typeof cb === 'function') cb()
    }
    try {
      server.close(() => finish())
    } catch {
      finish()
      return
    }
    try {
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections()
    } catch {
      /* ignore */
    }
    try {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    } catch {
      /* ignore */
    }
  }
  const drainBody = async (res) => {
    if (!res) return
    try {
      if (res.body && typeof res.body.cancel === 'function') await res.body.cancel()
      else if (typeof res.arrayBuffer === 'function') await res.arrayBuffer()
      else if (typeof res.text === 'function') await res.text()
    } catch {
      /* ignore */
    }
  }
  return new Promise((resolve, reject) => {
    let attempts = 0
    let settled = false
    const finishReject = (err) => {
      if (settled) return
      settled = true
      ACTIVE_AUTH_TOKENS.delete(authToken)
      reject(err)
    }
    const closeAndReject = (err) => {
      closeServer(() => finishReject(err))
    }
    const tryListen = () => {
      attempts += 1
      server.once('error', onError)
      server.once('listening', onListening)
      // 首次用有效非禁用 port（禁用但有效正整数直接按 0 绑定；非法负数/>65535 原样交给 listen 报错）
      try {
        server.listen(attempts === 1 ? initialPort : 0, host)
      } catch (err) {
        onError(err)
      }
    }
    const onError = (err) => {
      server.removeListener('error', onError)
      server.removeListener('listening', onListening)
      finishReject(err)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      const addr = server.address()
      const actualPort = typeof addr === 'object' && addr ? addr.port : null
      if (isBlockedPort(actualPort)) {
        if (attempts < portAttemptLimit) {
          closeServer(() => tryListen())
          return
        }
        const err = new Error(
          `solo-board 端口重绑已耗尽（${attempts}/${portAttemptLimit} 次均命中禁用端口，最后端口=${String(actualPort)}）`,
        )
        err.code = 'SOLO_PORT_EXHAUSTED'
        closeAndReject(err)
        return
      }
      // 返回前 health 自检（同进程 loopback，失败重绑，耗尽则关闭并拒绝）
      const selfCheck = async () => {
        let healthErr = null
        let r = null
        try {
          r = await doFetch(`http://${host}:${actualPort}/api/health`, { headers: { connection: 'close' } })
          if (!r || !r.ok) {
            healthErr = new Error(`health ${r && typeof r.status === 'number' ? r.status : 'unknown'}`)
          }
        } catch (err) {
          healthErr = err instanceof Error ? err : new Error(String(err))
        } finally {
          await drainBody(r)
        }
        if (healthErr) {
          if (attempts < portAttemptLimit) {
            closeServer(() => tryListen())
            return
          }
          const err = new Error(
            `solo-board 健康自检已耗尽（${attempts}/${portAttemptLimit} 次均失败，最后端口=${String(actualPort)}：${healthErr.message}）`,
            { cause: healthErr },
          )
          err.code = 'SOLO_HEALTH_EXHAUSTED'
          closeAndReject(err)
          return
        }
        if (settled) return
        settled = true
        resolve({
          url: `http://${host}:${actualPort}`,
          port: actualPort,
          token: authToken,
          server,
          allowLegacyWorkers: legacyWorkersAllowed,
          minWorkerProtocol: effectiveMinProto,
          configWarnings: configWarnings.slice(),
          close: () =>
            new Promise((done) => {
              closeServer(() => {
                ACTIVE_AUTH_TOKENS.delete(authToken)
                done()
              })
            }),
        })
      }
      selfCheck()
    }
    tryListen()
  })
}
