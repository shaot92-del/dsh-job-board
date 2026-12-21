/**
 * dsh-team —— 作业板 + 命令工具插件的 Host 半边（原 dsh-board + dsh-shell 合并）。
 *
 * 两件事：
 *   ① 给 agent 一组 board_* 工具（查板子 / 认领 / 心跳 / 交付 / 打回 / 播报）
 *   ② 给 GUI 面板一组 /api/board/ui/* 路由（面板跑在浏览器里，够不着 127.0.0.1 之外的板子）
 *
 * 板子的 HTTP 契约见 `_tools/board_server.py`：
 *   GET  /api/board    → { now, updated, machines, tasks, events, counts }
 *   POST /api/claim    { task_id, machine, agent?, note?, minutes? }
 *   POST /api/beat     { task_id, machine, minutes?, note? }
 *   POST /api/release  { task_id, machine, status, note?, artifact? }
 *   POST /api/say      { machine, text }
 */

import os from 'node:os'
import net from 'node:net'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID, createHash, generateKeyPairSync, createPrivateKey, randomBytes, timingSafeEqual } from 'node:crypto'
import { ensureMaintKeyPair as ensureMaintKeyPairAt, loadPrivateKey as loadMaintPrivateKey } from './worker/maint-key-store.js'
import { signTicket } from './worker/maint-ticket.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerShellTools } from './shell.js'
// 2.8.18：note 截断前先抠出 agent 回答，快照单独下发（否则面板看不到答案）。
import { extractAgentAnswer } from './worker/agent-answer.js'
import { startSoloBoard } from './solo-board.mjs'
// v2.6.12：动词表与 mode 判据只此一份（副机 lib/worker/maintenance.js）。
// Host 侧原来自己也硬编码了一份 ['version','status','config','logs'] —— 两份表迟早对不上。
import { MAINTENANCE_VERBS, parseMaintenanceGoal, sanitizeUrl } from './worker/maintenance.js'
// v2.10.3（SEC-03/SEC-18）：trace 脱敏复用 worker 日志的同一份内置凭证模式库。
import { SECRET_PATTERNS } from './worker/log.js'
// v2.7.0（W4）：运行中版本号的唯一来源（lib/worker/version.js）。
// doctor 的 config-restart-pending 要拿它和 package.json 的 version 对一下。
import { VERSION as WORKER_VERSION } from './worker/version.js'
import { isMaintMode } from './dispatch-filter.js'
// v2.6.0：worker 半边并进同一个包（同一插件行，workerMode 决定是否启用）。
import { apply as workerApply } from './worker/index.js'
// v2.9.5：探测本机 DSH agent 通道在线模型清单，随 caps.agentModels 上报到板子。
import { probeAgentModelEntries } from './worker/agent-runner.js'
// v2.8.0（FIX-02）：节点操作（重启/升级）自证状态机 —— 纯逻辑，单测不需要板子。
import { createNodeOpStore } from './node-ops.js'
// v2.7.4：团队顶层键也要能进 worker（子块优先、顶层兜底）——见 lib/worker/config.js 的 mergeWorkerPayload 注释。
import { buildWorkerPayload, maintWriteWarning, normalizeConfig as normalizeWorkerConfig } from './worker/config.js'
// v2.7.3：安装清单校验（识别「装了一半」的混合树，见 lib/install-manifest.js 头注释）。
import { verifyInstall, ensureManifest } from './install-manifest.js'
// v2.8.0（A3）：doctor 的清单诊断项抽成纯模块 —— 单测可注入假校验器，且不必在 handler 里重复 import。
import { buildManifestCheck } from './manifest-check.js'
// v2.8.0（A1）：副机应急命令（启动 DSH / 看重启日志 / 回滚上一版）——纯函数，面板原样转给用户复制。
import { getEmergencyCommands, sanitizeMachineName, sanitizeProfileName } from './emergency-commands.js'
import { listLanAddresses } from './board-net.js'
// v2.9.2（R1/R3/R9）：agent/* 事件统一走 root，worker restrict 成功后再补只读 shell 工具。
import { subscribeEvent, onAgentRestricted } from './event-ctx.js'
import {
  buildPayload as buildPairPayload,
  createPairCode,
  isLoopbackOrUnspecifiedHost,
  payloadToQrSvg,
  runBoardPairCli,
} from './board-pairing.js'

export { runBoardPairCli }

/**
 * 判定看板上已认领的任务是否确实由当前 Host 实例持有（LOG-02）。
 * - 若板上有结构化 `holder`：必须严格等于本实例的 `INSTANCE_HOLDER`，不把 worker 认领（`taker` 空、`holder=worker`）误当本机。
 * - 若板上 `holder` 为空：不把空 `taker` 当作自己（走正常 take）；仅当 `taker` 明确等于本机时保留 v1.2.x legacy 兜底。
 */
export function isResumeClaimOwner(task, instanceHolder, machine, aliasFn) {
  const t = task && typeof task === 'object' ? task : {}
  const holder = String(t.holder || '').trim()
  const meHolder = String(instanceHolder || '').trim()
  if (holder) {
    return Boolean(meHolder) && holder === meHolder
  }
  // v1.2.x legacy 兼容兜底：老版板子 do_take 未写 holder 仅写 taker 时，才按 taker 匹配本机；
  // taker 也为空时不得误认作本机，必须走正常 /api/take 流程。
  const taker = String(t.taker || '').trim()
  const myMachine = String(machine || '').trim()
  if (!taker || !myMachine) return false
  const norm = typeof aliasFn === 'function' ? aliasFn : (v) => String(v || '').trim().toLowerCase()
  return norm(taker) === norm(myMachine)
}

/** 包根目录：用来定位随包发布的资源（assets/pet.png），不依赖用户机器上的绝对路径。 */
const PKG_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

// v2.5.0：探测脚本要用绝对路径的 pwsh，避免 cwd 里同名 exe 劫持；找不到就用 PATH。
const PWSH_EXE = (() => {
  const cands = [
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'PowerShell', '7', 'pwsh.exe'),
  ]
  for (const p of cands) { try { if (p && fs.existsSync(p)) return p } catch {} }
  return 'pwsh'
})()

function defaultExec(taskName = 'DSHRescueStart', timeout = 5000) {
  const escapedTaskName = String(taskName).replace(/'/g, "''")
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$taskName = '${escapedTaskName}'`,
    'try {',
    '  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop',
    '  $info = Get-ScheduledTaskInfo -TaskName $taskName -ErrorAction Stop',
    '  $result = @{ exists = $true; state = [string]$task.State; lastResult = [long]$info.LastTaskResult; lastRun = [string]$info.LastRunTime; nextRun = [string]$info.NextRunTime }',
    '  ConvertTo-Json -InputObject $result -Compress',
    '} catch {',
    "  if ($_.FullyQualifiedErrorId -match 'NoMatchingTask|TaskNotFound') {",
    "    ConvertTo-Json -InputObject @{ exists = $false } -Compress",
    '  } else { throw }',
    '}',
  ].join('; ')
  return execFileSync(PWSH_EXE, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  })
}

/** doctor 的看门狗诊断；exec 可注入，避免单测依赖 Windows 任务计划程序。 */
export function buildRescueTaskCheck({ exec = defaultExec, taskName = 'DSHRescueStart' } = {}) {
  const hint = '运行 scripts/deploy/arm-rescue.ps1 布置看门狗任务'
  try {
    const output = exec(taskName)
    const result = typeof output === 'string' || Buffer.isBuffer(output)
      ? JSON.parse(String(output).trim())
      : output
    if (!result || result.exists !== true) {
      return { id: 'rescue-task', level: 'info', message: '看门狗任务未布置', hint }
    }
    const state = String(result.state || 'unknown')
    if (state === 'Disabled') {
      return { id: 'rescue-task', level: 'error', message: '看门狗任务已禁用（state=Disabled）', hint }
    }
    const lastResult = result.lastResult
    if (Number(lastResult) === 267011) {
      return {
        id: 'rescue-task',
        level: 'info',
        message: `看门狗任务已布置，尚未首次运行（state=${state} nextRun=${result.nextRun || 'unknown'}）`,
        hint: '',
      }
    }
    if (lastResult != null && Number(lastResult) !== 0) {
      return {
        id: 'rescue-task',
        level: 'warn',
        message: `看门狗任务最近运行异常（state=${state} lastResult=${lastResult}）`,
        hint,
      }
    }
    return {
      id: 'rescue-task',
      level: 'info',
      message: `看门狗任务状态：state=${state} lastRun=${result.lastRun || 'unknown'}`,
      hint: '',
    }
  } catch (e) {
    const reason = String((e && e.message) || e).replace(/[\r\n]+/g, ' ').slice(0, 180)
    return { id: 'rescue-task', level: 'info', message: `无法查询看门狗任务（${reason}）`, hint }
  }
}

/** 跑探测脚本。超时必须杀掉整棵进程树：ffmpeg 是 pwsh 拉起的孙进程，只杀 pwsh 会留下孤儿。 */
function runWorkloadProbe(id, timeoutMs = 240000) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(PWSH_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(PKG_DIR, 'scripts', 'probe-workload.ps1'), '-Workload', id],
      { windowsHide: true, cwd: PKG_DIR })
    } catch (e) {
      resolve({ ok: false, error: String((e && e.message) || e), stdout: '', stderr: '' })
      return
    }
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v) }
    const timer = setTimeout(() => {
      try { spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true }).on('error', () => {}) } catch {}
      finish({ ok: false, timedOut: true, stdout, stderr })
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => {
      stdout += d
      if (stdout.length > 4 * 1024 * 1024) { try { child.kill() } catch {} }
    })
    // v2.6.19：stderr 也加上限（探测脚本往 stderr 吐大段输出同样能打满内存）
    child.stderr.on('data', (d) => {
      stderr += d
      if (stderr.length > 4 * 1024 * 1024) { try { child.kill() } catch {} }
    })
    child.on('error', (e) => finish({ ok: false, error: String((e && e.message) || e), stdout, stderr }))
    child.on('close', (code) => finish({ ok: code === 0, code, stdout, stderr }))
  })
}

/** 插件版本：doctor 与日志用；读不到就空串，不影响功能。 */
function readPluginVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')).version || '')
  } catch {
    return ''
  }
}
const PLUGIN_VERSION = readPluginVersion()

/**
 * profile 目录（放 cordis.patch.yml 的那层）：与 lib/worker/index.js 的推导同源。
 * v2.7.0（W4）：doctor 判断「配置改了没重启」要 stat 这个目录里的 patch 文件。
 */
function resolveProfileDir(config) {
  const derived = path.basename(path.dirname(path.dirname(PKG_DIR))) === 'node_modules'
    ? path.dirname(path.dirname(path.dirname(PKG_DIR)))
    : path.dirname(path.dirname(PKG_DIR))
  return String((config && config.profileDir) || process.env.DSH_PROFILE_DIR || derived || '').trim()
}


// v2.5.8：更新检查改读 GitHub 标签（npm 渠道未发布，查 registry 永远 404）；10 分钟缓存，失败不打扰用户。
let updateCache = { at: 0, latest: '', error: '' }
let updateInflight = null
async function latestReleaseVersion() {
  const ttl = updateCache.error ? 60 * 1000 : 10 * 60 * 1000
  if (Date.now() - updateCache.at < ttl) return updateCache
  if (updateInflight) return updateInflight
  updateInflight = (async () => {
    try {
      const r = await fetch('https://api.github.com/repos/shaot92-del/dsh-job-board/tags?per_page=100', {
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-job-board' },
      })
      if (!r.ok) throw new Error('github HTTP ' + r.status)
      const arr = await r.json()
      const vers = (Array.isArray(arr) ? arr : [])
        .map((t) => String((t && t.name) || '').replace(/^v/i, ''))
        .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
        .sort((a, b) => {
          const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
          const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
          for (let i = 0; i < 3; i++) { if (pa[i] !== pb[i]) return pa[i] - pb[i] }
          return 0
        })
      const latest = vers.length ? vers[vers.length - 1] : ''
      updateCache = { at: Date.now(), latest, error: latest ? '' : 'no-tags' }
    } catch (e) {
      updateCache = { at: Date.now(), latest: updateCache.latest || '', error: 'update-check failed' }
      trace('update-check failed: ' + String((e && e.message) || e))
    } finally {
      updateInflight = null
    }
    return updateCache
  })()
  return updateInflight
}
function versionNewer(a, b) {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0)
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true
    if ((pa[i] || 0) < (pb[i] || 0)) return false
  }
  return false
}

/** 装载自检日志：没有日志口子的环境里，用它确认「到底加载没加载」。 */
function defaultPetImage() {
  const bundled = path.join(PKG_DIR, 'assets', 'pet.png')
  if (fs.existsSync(bundled)) return bundled
  // 不写任何本机绝对路径：缺立绘就返回空，由路由给出可读的 404。
  return ''
}

export function sanitizeTraceLine(line) {
  let out = String(line ?? '')
  try {
    const home = os.homedir ? os.homedir().replace(/[\\/]+$/, '') : ''
    const pkg = String(PKG_DIR || '').replace(/[\\/]+$/, '')
    for (const [raw, ph] of [[pkg, '<pkg>'], [home, '<home>']]) {
      if (!raw) continue
      const bs = raw.replace(/\//g, '\\')
      const sl = raw.replace(/\\/g, '/')
      for (const v of [...new Set([bs.replace(/\\/g, '\\\\'), bs, sl, raw])].sort((a, b) => b.length - a.length)) {
        const esc = v.replace(/[.*+?^${}()|[\]\\]/g, (ch) => '\\' + ch)
        out = out.replace(new RegExp(esc, 'gi'), ph)
      }
    }
    // v2.10.3（SEC-18/SEC-03）：cookie 整行优先；随后用与 worker 日志同源的
    // SECRET_PATTERNS 覆盖 Authorization/Bearer/JWT/AWS/URL userinfo/通用键值。
    // Authorization 规则在数组最前，先整体替换再跑通用规则，避免只吃掉 Bearer。
    out = out.replace(/\b((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi, '$1<redacted>')
    for (const pattern of SECRET_PATTERNS) {
      pattern.lastIndex = 0
      out = out.replace(pattern, '<redacted>')
    }
    out = out
      // 兜底保留 v2.10.2 原有通用头/键与短 Bearer 规则（覆盖任意非标准 scheme 与短令牌）。
      .replace(/(?:authorization|x-board-token|x-board-ui-session|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, (m) => m.replace(/([:=]\s*).+$/, '$1<redacted>'))
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer <redacted>')
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|[0-9a-f]{40,128})\b/gi, '<redacted>')
  } catch { /* ignore */ }
  return out
}
function trace(line) {
  try {
    const file = path.join(PKG_DIR, '_runtime.log')
    try {
      if (fs.statSync(file).size > 8 * 1024 * 1024) {
        try {
          // v2.6.9：归档名带 pid + 时间戳，避免多个 host 进程互相 unlink 对方的日志。
          const archived = `${file}.${Date.now()}-${process.pid}`
          fs.renameSync(file, archived)
          try {
            const olds = fs.readdirSync(PKG_DIR).filter((n) => n.startsWith('_runtime.log.'))
              .map((n) => path.join(PKG_DIR, n)).sort((a, b) => Number(fs.statSync(a).mtimeMs) - Number(fs.statSync(b).mtimeMs))
            while (olds.length > 3) { try { fs.unlinkSync(olds.shift()) } catch { break } }
          } catch { /* 清理失败不影响写日志 */ }
        } catch {
          /* 轮转失败仍然继续写，只是不滚 */
        }
      }
    } catch {
      /* 文件还不存在 */
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${sanitizeTraceLine(line)}\n`)
  } catch {
    /* 诊断失败不影响主流程 */
  }
}

trace('module imported')

export const name = '@wfcj/dsh-job-board'

// 不导出 Config：dsh-ffmpeg 等原生插件同样不导出，loader 直接把 patch 行里的
// config 原样传给 apply()，我们按需读取并兜默认值，避免 schema 校验这层额外风险。
// （原实现 import @deepseek-ai/schemastery 在 profile 之外的安装布局下解析不到，
//   会让整个 Host 半边 import 失败、插件静默不装载。）

const TERMINAL = new Set(['done', 'blocked', 'failed', 'superseded', 'cancelled'])

// 展示顺序：进行中 → 待办 → 卡住 → 完成/被取代
const STATUS_RANK = { running: 0, claimed: 1, queued: 2, blocked: 3, failed: 4, done: 8, superseded: 9, cancelled: 9 }
const rank = (status) => (STATUS_RANK[status] ?? 7)

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function humanAge(epochSec) {
  if (!epochSec) return '—'
  const d = Math.max(0, nowSec() - epochSec)
  if (d < 60) return `${d} 秒前`
  if (d < 3600) return `${Math.round(d / 60)} 分钟前`
  if (d < 86400) return `${(d / 3600).toFixed(1)} 小时前`
  return `${Math.round(d / 86400)} 天前`
}

function clip(text, max = 120) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/* ───────────── F1：能力知晓 / 适配分 / 历史 P50 ETA（纯函数，可单测） ───────────── */

function f1NumOrNull(v, opts) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean' || typeof v === 'object') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  const allowZero = Boolean(opts && opts.allowZero)
  if (allowZero ? n < 0 : n <= 0) return null
  return opts && opts.int ? Math.round(n) : Math.round(n * 10) / 10
}

function f1ToolBool(caps, key) {
  if (!caps || typeof caps !== 'object') return null
  const checkVal = (v) => {
    if (v === null || v === undefined) return null
    if (typeof v === 'boolean') return v
    if (typeof v === 'string') return v.trim().length > 0
    if (typeof v === 'object') {
      if (typeof v.available === 'boolean') return v.available
      if (typeof v.ok === 'boolean') return v.ok
      if (typeof v.version === 'string' && v.version.trim()) return true
      if (typeof v.path === 'string' && v.path.trim()) return true
      if (Array.isArray(v.encoders) && v.encoders.length > 0) return true
      return false
    }
    return null
  }
  const direct = checkVal(caps[key])
  if (direct !== null) return direct
  if (caps.tools && typeof caps.tools === 'object') {
    const fromTools = checkVal(caps.tools[key])
    if (fromTools !== null) return fromTools
  }
  if (caps.features && typeof caps.features === 'object' && Object.prototype.hasOwnProperty.call(caps.features, key)) {
    const fromFeat = checkVal(caps.features[key])
    if (fromFeat !== null) return fromFeat
  }
  return null
}

function f1LookupNodeModels(nodeModels, machineId) {
  if (!nodeModels || typeof nodeModels !== 'object') return null
  const low = String(machineId || '').trim().toLowerCase()
  if (!low) return null
  if (Object.prototype.hasOwnProperty.call(nodeModels, low)) return nodeModels[low]
  for (const k of Object.keys(nodeModels)) {
    if (String(k).toLowerCase() === low) return nodeModels[k]
  }
  return null
}

/**
 * F1-1：从单台机器的 caps / live / nodeModels 提取精简 perf 字段。
 * 缺失字段一律返回 null，绝不伪造 0；不携带原始 caps 副本。
 */
export function extractMachinePerf(machine, nodeModels = null) {
  const m = machine && typeof machine === 'object' ? machine : {}
  const caps = m.caps && typeof m.caps === 'object' ? m.caps : null
  const live = m.live && typeof m.live === 'object' ? m.live : null
  const id = String(m.id || m.machine || m.name || '')

  const cores =
    f1NumOrNull(live && live.cores, { int: true }) ??
    f1NumOrNull(caps && caps.cores, { int: true }) ??
    f1NumOrNull(caps && caps.identity && caps.identity.cores, { int: true }) ??
    (caps && caps.cpu && typeof caps.cpu === 'object' ? f1NumOrNull(caps.cpu.cores, { int: true }) : null)

  const memTotalGb =
    f1NumOrNull(live && live.memTotalGB) ??
    f1NumOrNull(caps && caps.memGB) ??
    f1NumOrNull(caps && caps.identity && caps.identity.ramGB) ??
    (caps && caps.mem && typeof caps.mem === 'object'
      ? (f1NumOrNull(caps.mem.totalGb) ?? f1NumOrNull(caps.mem.totalGB))
      : null)

  let memFreeGb = null
  const liveMemTotal = f1NumOrNull(live && live.memTotalGB)
  const liveMemUsed = f1NumOrNull(live && live.memUsedGB, { allowZero: true })
  if (liveMemTotal !== null && liveMemUsed !== null) {
    memFreeGb = Math.round(Math.max(0, liveMemTotal - liveMemUsed) * 10) / 10
  } else {
    memFreeGb =
      f1NumOrNull(live && live.memFreeGB, { allowZero: true }) ??
      (caps && caps.mem && typeof caps.mem === 'object'
        ? (f1NumOrNull(caps.mem.freeGb, { allowZero: true }) ?? f1NumOrNull(caps.mem.freeGB, { allowZero: true }))
        : null) ??
      f1NumOrNull(caps && caps.memFreeGB, { allowZero: true }) ??
      f1NumOrNull(caps && caps.freeMemGB, { allowZero: true })
  }

  let diskFreeGb = null
  if (live && (f1NumOrNull(live.diskTotalGB) !== null || f1NumOrNull(live.freeDiskGB) !== null)) {
    diskFreeGb = f1NumOrNull(live.freeDiskGB, { allowZero: true })
  } else {
    diskFreeGb =
      f1NumOrNull(caps && caps.freeDiskGB) ??
      (caps && caps.disk && typeof caps.disk === 'object'
        ? (f1NumOrNull(caps.disk.freeGb, { allowZero: true }) ?? f1NumOrNull(caps.disk.freeGB, { allowZero: true }))
        : null)
  }

  let gpu = null
  if (caps && Array.isArray(caps.gpu)) {
    const names = caps.gpu
      .map((g) => (typeof g === 'string' ? g.trim() : (g && typeof g === 'object' ? String(g.name || '').trim() : '')))
      .filter(Boolean)
    if (names.length > 0) gpu = names.slice(0, 2).join(', ')
  } else if (caps && typeof caps.gpu === 'string' && caps.gpu.trim()) {
    gpu = caps.gpu.trim()
  } else if (caps && caps.features && typeof caps.features.gpu === 'string' && caps.features.gpu.trim()) {
    gpu = caps.features.gpu.trim().split(',')[0].trim()
  } else if (caps && caps.features && caps.features.gpu === true) {
    gpu = 'GPU'
  }

  let models = null
  const nmEntry = f1LookupNodeModels(nodeModels, id)
  if (nmEntry && Array.isArray(nmEntry.models)) {
    models = nmEntry.models.length
  } else if (caps && Array.isArray(caps.models)) {
    models = caps.models.length
  }

  const ffmpeg = f1ToolBool(caps, 'ffmpeg')
  const pwsh = f1ToolBool(caps, 'pwsh')

  return { cores, memFreeGb, memTotalGb, diskFreeGb, gpu, models, ffmpeg, pwsh }
}

function f1CollectModelKeys(machine, nodeModels) {
  const m = machine && typeof machine === 'object' ? machine : {}
  const id = String(m.id || m.machine || m.name || '')
  const full = new Set()
  const bare = new Set()
  let hasList = false
  const addItem = (item) => {
    if (!item) return
    if (typeof item === 'string') {
      const s = item.trim().toLowerCase()
      if (!s) return
      full.add(s)
      const slash = s.indexOf('/')
      bare.add(slash >= 0 ? s.slice(slash + 1) : s)
      return
    }
    if (typeof item === 'object') {
      const mid = String(item.model || item.id || '').trim().toLowerCase()
      const pid = String(item.provider || '').trim().toLowerCase()
      if (!mid) return
      bare.add(mid)
      full.add(pid ? pid + '/' + mid : mid)
    }
  }
  if (Array.isArray(m.availableModels)) {
    hasList = true
    for (const x of m.availableModels) addItem(x)
  }
  const nmEntry = f1LookupNodeModels(nodeModels, id)
  if (nmEntry && Array.isArray(nmEntry.models)) {
    hasList = true
    for (const x of nmEntry.models) addItem(x)
  }
  if (m.caps && Array.isArray(m.caps.models)) {
    hasList = true
    for (const x of m.caps.models) addItem(x)
  }
  return { hasList, full, bare }
}

/**
 * F1-2：确定性、可解释的机器适配分纯函数。
 * 权重：busy(35) + memFreeGb(25, 32G饱和) + cores(20, 16核饱和) + diskFreeGb(20, 200G饱和) = 100。
 * 缺失性能指标按该维度 50% 中性基线计分（不伪造 0）。
 */
export function fit(taskProfile, machine, nodeModels = null) {
  const profile = taskProfile && typeof taskProfile === 'object' ? taskProfile : {}
  const m = machine && typeof machine === 'object' ? machine : {}
  const machineId = String(m.id || m.machine || m.name || '')
  if (m.online !== true) {
    return { machine: machineId, score: 0, reasons: ['离线'] }
  }
  const perf = m.perf && typeof m.perf === 'object' ? m.perf : extractMachinePerf(m, nodeModels)
  const mode = String(profile.mode || 'agent').trim().toLowerCase()
  const wantModel = String(profile.model || '').trim()
  const blockers = []

  if (wantModel && mode !== 'exec' && mode !== 'maint') {
    const mk = f1CollectModelKeys(m, nodeModels)
    const wantLow = wantModel.toLowerCase()
    const matched = wantLow.includes('/') ? mk.full.has(wantLow) : (mk.bare.has(wantLow) || mk.full.has(wantLow))
    if (!matched) {
      blockers.push(mk.hasList ? ('无此模型（' + wantModel + '）') : ('无此模型（未上报模型清单）'))
    }
  }
  if (profile.needGpu === true && !perf.gpu) blockers.push('缺少 GPU')
  if (profile.needFfmpeg === true && perf.ffmpeg !== true) blockers.push('缺少 ffmpeg')
  if (profile.needPwsh === true && perf.pwsh !== true) blockers.push('缺少 pwsh')
  if (profile.needNode === true && m.caps && m.caps.features && m.caps.features.node === false) blockers.push('缺少 Node')

  if (blockers.length > 0) {
    return { machine: machineId, score: 0, reasons: blockers }
  }

  const busy = typeof m.busy === 'number' && Number.isFinite(m.busy) && m.busy >= 0 ? Math.floor(m.busy) : 0
  const busyScore = busy === 0 ? 35 : busy === 1 ? 20 : busy === 2 ? 10 : 0
  const memScore = perf.memFreeGb !== null && perf.memFreeGb !== undefined
    ? Math.min(1, Math.max(0, Number(perf.memFreeGb)) / 32) * 25
    : 12.5
  const coreScore = perf.cores !== null && perf.cores !== undefined
    ? Math.min(1, Math.max(0, Number(perf.cores)) / 16) * 20
    : 10
  const diskScore = perf.diskFreeGb !== null && perf.diskFreeGb !== undefined
    ? Math.min(1, Math.max(0, Number(perf.diskFreeGb)) / 200) * 20
    : 10

  const score = Math.max(0, Math.min(100, Math.round(busyScore + memScore + coreScore + diskScore)))
  const reasons = []
  const hw = []
  if (perf.cores !== null && perf.cores !== undefined) hw.push(perf.cores + ' 核')
  if (perf.memFreeGb !== null && perf.memFreeGb !== undefined) hw.push('内存余 ' + perf.memFreeGb + 'G')
  else if (perf.memTotalGb !== null && perf.memTotalGb !== undefined) hw.push('内存总量 ' + perf.memTotalGb + 'G（余量未知）')
  if (perf.diskFreeGb !== null && perf.diskFreeGb !== undefined) hw.push('磁盘余 ' + perf.diskFreeGb + 'G')
  if (perf.gpu) hw.push('GPU ' + String(perf.gpu).replace(/^NVIDIA GeForce\s+/i, ''))
  reasons.push(hw.length > 0 ? hw.join(' / ') : '硬件指标未知（按中性基线评估）')
  reasons.push(busy > 0 ? ('正在跑 ' + busy + ' 个任务 ⇒ 排后') : '当前空闲')
  if (wantModel && mode !== 'exec' && mode !== 'maint') reasons.push('具备模型 ' + wantModel)
  if (profile.needGpu === true) reasons.push('满足 GPU 要求')
  if (profile.needFfmpeg === true) reasons.push('支持 ffmpeg')
  if (profile.needPwsh === true) reasons.push('支持 pwsh')

  return { machine: machineId, score, reasons }
}

export { fit as computeMachineFit }

export function rankMachinesForTask(taskProfile, machines, nodeModels = null) {
  const list = Array.isArray(machines) ? machines : []
  return list
    .map((m) => {
      const res = fit(taskProfile, m, nodeModels)
      const busy = typeof (m && m.busy) === 'number' && Number.isFinite(m.busy) ? Math.floor(m.busy) : 0
      return Object.assign({}, res, { busy, online: Boolean(m && m.online) })
    })
    .sort((a, b) => b.score - a.score || a.busy - b.busy || String(a.machine).toLowerCase().localeCompare(String(b.machine).toLowerCase()))
}

/* ───────────── F1-3：历史耗时 P50 → ETA（服务端纯函数） ───────────── */

export function makeEtaKey(machine, mode, model) {
  return [
    String(machine || '').trim().toLowerCase(),
    String(mode || '').trim().toLowerCase(),
    String(model || '').trim().toLowerCase(),
  ].join('|')
}

function f1TaskDurationSec(task) {
  if (!task || typeof task !== 'object') return null
  const c = Number(task.created_at ?? task.createdAt)
  const f = Number(task.finished_at ?? task.finishedAt)
  if (!Number.isFinite(c) || !Number.isFinite(f) || c <= 0 || f <= c) return null
  let diff = f - c
  if (c > 1e12 && f > 1e12) diff = diff / 1000
  return diff > 0 ? diff : null
}

function f1MedianSec(sortedNums) {
  if (!Array.isArray(sortedNums) || sortedNums.length < 3) return null
  const mid = Math.floor(sortedNums.length / 2)
  const raw = sortedNums.length % 2 === 1 ? sortedNums[mid] : (sortedNums[mid - 1] + sortedNums[mid]) / 2
  return Math.round(raw)
}

/**
 * F1-3：从历史 tasks 筛「同 mode + 同 model + 同 machine + status=done」的耗时 P50（秒）。
 * 样本 < 3 返回 null；机器名/模式/模型一律 toLowerCase 比较。
 */
export function computeHistoryP50(tasks, filter = {}) {
  const list = Array.isArray(tasks) ? tasks : []
  const wantMachine = String((filter && filter.machine) || '').trim().toLowerCase()
  const wantMode = String((filter && filter.mode) || '').trim().toLowerCase()
  const wantModel = String((filter && filter.model) || '').trim().toLowerCase()
  if (!wantMachine) return null
  const durs = []
  for (const t of list) {
    if (!t || typeof t !== 'object') continue
    if (String(t.status || '').trim().toLowerCase() !== 'done') continue
    if (String(t.machine || '').trim().toLowerCase() !== wantMachine) continue
    if (String(t.mode || '').trim().toLowerCase() !== wantMode) continue
    if (String(t.model || '').trim().toLowerCase() !== wantModel) continue
    const sec = f1TaskDurationSec(t)
    if (sec !== null) durs.push(sec)
  }
  if (durs.length < 3) return null
  durs.sort((a, b) => a - b)
  return f1MedianSec(durs)
}

/**
 * 一次性 O(N) 构建全部 (machine, mode, model) 桶的 P50 索引（仅保留样本 >= 3 的桶）。
 */
export function buildEtaIndex(tasks) {
  const list = Array.isArray(tasks) ? tasks : []
  const buckets = Object.create(null)
  for (const t of list) {
    if (!t || typeof t !== 'object') continue
    if (String(t.status || '').trim().toLowerCase() !== 'done') continue
    const mk = String(t.machine || '').trim().toLowerCase()
    if (!mk) continue
    const sec = f1TaskDurationSec(t)
    if (sec === null) continue
    const key = makeEtaKey(mk, t.mode, t.model)
    if (!Object.prototype.hasOwnProperty.call(buckets, key)) buckets[key] = []
    buckets[key].push(sec)
  }
  const index = Object.create(null)
  for (const key of Object.keys(buckets)) {
    const arr = buckets[key]
    if (arr.length < 3) continue
    arr.sort((a, b) => a - b)
    index[key] = { p50Sec: f1MedianSec(arr), samples: arr.length }
  }
  return index
}

export function lookupEta(etaByKey, filter = {}) {
  if (!etaByKey || typeof etaByKey !== 'object') return null
  const key = makeEtaKey(filter && filter.machine, filter && filter.mode, filter && filter.model)
  if (!Object.prototype.hasOwnProperty.call(etaByKey, key)) return null
  const hit = etaByKey[key]
  if (!hit || typeof hit.p50Sec !== 'number' || !Number.isFinite(hit.p50Sec)) return null
  return hit
}

/**
 * 机器名：优先用宿主 hostname 映射，避免每台机器手填 config.machine。
 * 板子上的规范名是 host / worker-1 / worker-2 / worker-3。
 */
export function machineHostnameMap(env = process.env, warn = console.warn) {
  // P3-08：与 Python 侧对齐 —— DSH 变量空白时才回退旧变量；DSH 显式坏 JSON
  // 仍然 fail-closed，不静默拿旧映射继续跑。
  const dshRaw = String((env && env.DSH_MACHINE_HOSTNAMES) || '').trim()
  const raw = dshRaw || String((env && env.GP_BOARD_ALIASES_JSON) || '').trim()
  const empty = () => Object.freeze(Object.create(null))
  if (!raw) return empty()
  const report = (message) => {
    try { warn(`[dsh-job-board] 机器名映射 ${message}`) } catch { /* logger 不可用 */ }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    report('JSON 无效；映射已停用')
    return empty()
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    report('必须是 JSON 对象；映射已停用')
    return empty()
  }
  const out = Object.create(null)
  for (const [hostRaw, machineRaw] of Object.entries(parsed)) {
    const host = String(hostRaw).trim()
    const hostKey = host.toUpperCase().replace(/[^A-Z0-9]/g, '')
    const machine = typeof machineRaw === 'string' ? machineRaw.trim().toLowerCase() : ''
    if (!/^[A-Za-z0-9._-]{1,255}$/.test(host) || !hostKey
      || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(machine)) {
      report('包含非法映射项；已跳过该项')
      continue
    }
    if (Object.prototype.hasOwnProperty.call(out, hostKey)) {
      report('包含归一化键冲突；已跳过后续重复项')
      continue
    }
    out[hostKey] = machine
  }
  return Object.freeze(out)
}

const MACHINE_BY_HOSTNAME = machineHostnameMap()

export function detectMachine(hostname = os.hostname(), machineMap = MACHINE_BY_HOSTNAME) {
  const host = String(hostname || '').trim()
  const key = host.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (machineMap && Object.prototype.hasOwnProperty.call(machineMap, key) && machineMap[key]) return machineMap[key]
  // 不再硬编码特定机器前缀；副机请配置 DSH_MACHINE_HOSTNAMES 或显式 machine。
  if (/^DESKTOP-/i.test(host) || /^DESKTOP2/i.test(host)) return 'host'
  return host ? host.toLowerCase() : ''
}

export function mapNodeIdToMachine(nodeId, machineMap = MACHINE_BY_HOSTNAME) {
  const id = String(nodeId || '').trim()
  if (!id) return ''
  // 实例 id 形如 worker-1/25200-d9cc：board 的 _canon_machine 只看基础机器名；
  // 映射表也按基础名查，避免实例后缀让已配置的主机映射失效。
  const base = id.split(/[\\/]/)[0]
  const key = base.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return machineMap && Object.prototype.hasOwnProperty.call(machineMap, key)
    ? String(machineMap[key]).toLowerCase()
    : base.toLowerCase()
}

/** 日志里的配置：密钥类字段打码，别把 token 落进 _runtime.log。 */
function redactConfig(config) {
  try {
    const seen = new WeakSet()
    const walk = (value, depth) => {
      if (depth > 6) return '[deep]'
      if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1))
      if (!value || typeof value !== 'object') return value
      if (seen.has(value)) return '[circular]'
      seen.add(value)
      const out = {}
      for (const k of Object.keys(value)) {
        out[k] = /token|secret|passw|apikey|api_key|authorization|cookie|envpassthrough|passenv|privatekey|publickey|maintauth/i.test(k)
          ? '***'
          : walk(value[k], depth + 1)
      }
      return out
    }
    return JSON.stringify(walk(config || {}, 0))
  } catch {
    return '(config 不可序列化)'
  }
}

/**
 * 面板版本探测的 note 解析（v2.7.25，安全审计 BLOCKER-2）。
 *
 * worker 的 note 写的是 `inst:<id>`（见 lib/worker/worker.js:103-104），面板以前
 * 只按 `inst=` 匹配 ⇒ before/after.inst 恒空、重启自证永远 false（用户被告知
 * 「实例号未变」）。两种分隔符都认，老日志继续兼容。纯函数，导出给单测。
 */
export function parseNodeNote(note) {
  const s = String(note || '')
  const inst = (s.match(/\binst[:=](\S+)/) || [])[1] || ''
  const plugin = (s.match(/\bplugin=(\S+)/) || [])[1] || ''
  const version = (s.match(/已安装 v([0-9][0-9.]*)/) || [])[1] || ''
  return { inst, plugin, version }
}

const MAINT_SHARE_DEFAULT = String(process.env.DSH_MAINT_SHARE_DEFAULT || '').trim()
const PKG_DIR_HINT_UNSET =
  '先配 maintenancePkgDir（Host 配置 → 维护通道），或在副机直接跑 scripts/deploy/upgrade-worker.ps1；'
  + '目录里需要 wfcj-dsh-job-board-<版本>.tgz。'
function extractMaintTicketTaskId(ticketB64) {
  const s = String(ticketB64 || '').trim()
  if (!s) return ''
  try {
    const obj = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'))
    const tid = String((obj && obj.taskId) || '').trim()
    return /^[A-Za-z0-9._:@-]{1,128}$/.test(tid) ? tid : ''
  } catch {
    return ''
  }
}
const PKG_DIR_HINT_EMPTY =
  '用 npm pack 生成 wfcj-dsh-job-board-<版本>.tgz 放进该目录，或核对路径是否指到真正的安装包目录。'
// v2.10.3（SEC-12）：升级包输入上限 128 MiB —— 先 stat 拒绝超大文件，再 readFileSync，
// 避免共享盘里的 4GB tgz 把 Host/worker 进程直接 OOM。
const MAX_UPGRADE_TGZ_BYTES = 128 * 1024 * 1024
export function pickLatestTarball(dirRaw, trustedPackages, opts = {}) {
  const configuredDir = String(dirRaw || '').trim() || MAINT_SHARE_DEFAULT
  if (!configuredDir) {
    return {
      ok: false,
      error: 'pkg-dir-unset',
      message: '没有配置 maintenancePkgDir（安装包目录）。',
      hint: PKG_DIR_HINT_UNSET,
      dir: '',
    }
  }
  let dir = ''
  let names = []
  try {
    dir = fs.realpathSync(configuredDir)
    names = fs.readdirSync(dir).filter((n) => /^wfcj-dsh-job-board-\d+\.\d+\.\d+\.tgz$/.test(n))
  } catch {
    return { ok: false, error: 'pkg-dir-unreadable', message: '安装包目录不可读。', hint: '检查目录是否存在、当前用户是否有读权限（网络盘先确认已挂载）。' }
  }
  if (!names.length) return { ok: false, error: 'pkg-missing', message: '目录里找不到 wfcj-dsh-job-board-*.tgz', hint: PKG_DIR_HINT_EMPTY }
  const ver = (n) => n.match(/-(\d+)\.(\d+)\.(\d+)\.tgz$/).slice(1).map(Number)
  names.sort((a, b) => { const x = ver(a); const y = ver(b); for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return y[i] - x[i]; return 0 })
  const file = names[0]
  const candidate = path.join(dir, file)
  let realFile = ''
  let sha = ''
  try {
    const stat = fs.lstatSync(candidate)
    if (stat.isSymbolicLink()) return { ok: false, error: 'pkg-symlink', message: '安装包不能是符号链接。', file }
    if (!stat.isFile()) return { ok: false, error: 'pkg-not-file', message: '安装包不是普通文件。', file }
    if (stat.size > MAX_UPGRADE_TGZ_BYTES) {
      return { ok: false, error: 'pkg-too-large', message: `安装包超过 ${Math.round(MAX_UPGRADE_TGZ_BYTES / 1024 / 1024)} MiB 上限，拒绝读取。`, file }
    }
    realFile = fs.realpathSync(candidate)
    const rel = path.relative(dir, realFile)
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      return { ok: false, error: 'pkg-outside-dir', message: '安装包实际路径不在配置目录内。', file }
    }
    let fd = -1
    try {
      fd = fs.openSync(realFile, 'r')
      const fdStat = fs.fstatSync(fd)
      if (!fdStat.isFile()) return { ok: false, error: 'pkg-not-file', message: '安装包不是普通文件。', file }
      // 打开后再核一次大小（防止 lstat 后被替换成更大的文件）。
      if (fdStat.size > MAX_UPGRADE_TGZ_BYTES) {
        return { ok: false, error: 'pkg-too-large', message: `安装包超过 ${Math.round(MAX_UPGRADE_TGZ_BYTES / 1024 / 1024)} MiB 上限，拒绝读取。`, file }
      }
      sha = createHash('sha256').update(fs.readFileSync(fd)).digest('hex')
    } finally {
      if (fd >= 0) try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  } catch {
    return { ok: false, error: 'pkg-unreadable', message: '安装包不可读。', hint: '检查权限、占用状态与网络盘连接。', file }
  }
  const version = file.match(/-(\d+\.\d+\.\d+)\.tgz$/)[1]
  // v2.10.0（外审 P0-02）：升级包信任**默认 fail-closed**。
  // 未配置 trustedPackages（undefined/null/空对象）且未显式开启 allowUntrustedPackages 时拒绝；
  // 白名单里命中该版本后，再比对 sha256。allowUntrustedPackages 仅作为兼容旧行为的显式逃生口。
  const allowUntrusted = !!(opts && opts.allowUntrustedPackages === true)
  const table = trustedPackages && typeof trustedPackages === 'object' && !Array.isArray(trustedPackages)
    ? trustedPackages
    : {}
  if (!allowUntrusted) {
    if (!Object.keys(table).length) {
      return {
        ok: false,
        error: 'pkg-trust-unset',
        message: '未配置 trustedPackages 白名单，拒绝升级',
        hint: '在 worker: 块加 trustedPackages: {"<版本>":"<sha256>"}；不推荐但可显式开启 allowUntrustedPackages: true',
        file,
        version,
        sha,
      }
    }
    const want = table[version]
    if (!want) {
      return { ok: false, error: 'pkg-untrusted', message: `版本 ${version} 不在 trustedPackages 白名单内`, file, version, sha }
    }
    if (String(want).toLowerCase() !== String(sha).toLowerCase()) {
      return { ok: false, error: 'pkg-sha-mismatch', message: `版本 ${version} 的 sha256 与 trustedPackages 不符`, file, version, sha }
    }
  }
  return { ok: true, dir, file, sha, version }
}

export const LOCAL_MODEL_PORTS = [8080, 8088, 11434, 1234]
const MAX_LOCAL_MODELS_RESPONSE_BYTES = 1024 * 1024

/**
 * 按 caps-apply 规则归一化模型的 location（local < lan < cloud，只允许往更贵方向覆盖）。
 */
function normalizeModelLocation(endpoint, rawLocation) {
  let host = ''
  try { host = new URL(String(endpoint || '')).hostname } catch { host = '' }
  host = host.replace(/^\[|\]$/g, '').toLowerCase()
  const rank = { local: 0, lan: 1, cloud: 2 }
  const bodyLoc = ['local', 'lan', 'cloud'].includes(String(rawLocation)) ? String(rawLocation) : ''
  if (!host) return 'cloud'
  let auto = 'cloud'
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') auto = 'local'
  else if (net.isIPv4(host)) {
    const o = host.split('.').map(Number)
    auto = (o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168)) ? 'lan' : 'cloud'
  } else if (net.isIPv6(host)) {
    const h0 = parseInt(host.split(':')[0], 16)
    if (!Number.isNaN(h0) && ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xfe00) === 0xfc00)) auto = 'lan'
  }
  return bodyLoc && rank[bodyLoc] > rank[auto] ? bodyLoc : auto
}

function cleanPreservedModelEntry(pm) {
  const id = String((pm && pm.id) || '').trim().slice(0, 120)
  const endpoint = String((pm && pm.endpoint) || '').trim().slice(0, 300)
  if (!id || !endpoint) return null
  const location = normalizeModelLocation(endpoint, pm && pm.location)
  let provider = String((pm && pm.provider) || '').slice(0, 80)
  if (!provider) provider = location === 'local' ? 'local' : (location === 'lan' ? 'lan' : '')
  const ctx = pm && Number.isFinite(Number(pm.ctx)) && Number(pm.ctx) > 0 ? Number(pm.ctx) : null
  let modalities = ['text']
  if (Array.isArray(pm && pm.modalities)) {
    const cleanedMods = pm.modalities.slice(0, 6).map((x) => String(x).trim().slice(0, 24)).filter(Boolean)
    if (cleanedMods.length > 0) modalities = cleanedMods
  }
  const tags = Array.isArray(pm && pm.tags)
    ? pm.tags.slice(0, 12).map((x) => String(x).trim().slice(0, 24)).filter(Boolean)
    : []
  const source = ['bench', 'declared', 'guessed'].includes(String(pm && pm.source)) ? String(pm.source) : 'guessed'
  const loaded = !!(pm && pm.loaded)
  return {
    id,
    endpoint,
    location,
    provider,
    ctx,
    modalities,
    tags,
    source,
    loaded,
  }
}

/**
 * v2.9.8：轻量扫描本机 127.0.0.1 常用模型端点（8080/8088/11434/1234）的 /v1/models。
 * 规则对齐 scripts/probe-caps.ps1:113-141：只扫 127.0.0.1、单端口超时约 800ms、
 * 只接受 JSON data:[{id,...}]（响应体 ≤ 1 MiB）、按 endpoint|id 去重、最多 80 条、全部失败不抛错。
 */
export async function probeLocalModels({ fetchImpl = globalThis.fetch, timeoutMs = 800, ports = LOCAL_MODEL_PORTS } = {}) {
  if (typeof fetchImpl !== 'function') return []
  const portList = Array.isArray(ports) ? ports : LOCAL_MODEL_PORTS
  const perPort = await Promise.all(
    portList.map(async (port) => {
      const p = Number(port)
      if (!Number.isInteger(p) || p <= 0 || p > 65535) return []
      const endpoint = `http://127.0.0.1:${p}/v1`
      const url = `${endpoint}/models`
      try {
        const init = {
          method: 'GET',
          redirect: 'manual',
          headers: { accept: 'application/json' },
        }
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && timeoutMs > 0) {
          init.signal = AbortSignal.timeout(timeoutMs)
        }
        const res = await fetchImpl(url, init)
        if (!res || !res.ok) return []
        const clHeader = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null
        if (clHeader != null && clHeader !== '') {
          const cl = Number(clHeader)
          if (Number.isFinite(cl) && cl > MAX_LOCAL_MODELS_RESPONSE_BYTES) {
            if (res.body && typeof res.body.cancel === 'function') {
              await res.body.cancel().catch(() => {})
            }
            return []
          }
        }
        let body = null
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader()
          const chunks = []
          let totalBytes = 0
          let exceeded = false
          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              if (value == null) continue
              const chunkBuf = typeof value === 'string'
                ? Buffer.from(value, 'utf8')
                : (value instanceof Uint8Array ? value : Buffer.from(value))
              totalBytes += chunkBuf.byteLength
              if (totalBytes > MAX_LOCAL_MODELS_RESPONSE_BYTES) {
                exceeded = true
                await reader.cancel().catch(() => {})
                break
              }
              chunks.push(chunkBuf)
            }
          } finally {
            try { reader.releaseLock() } catch {}
          }
          if (exceeded) return []
          body = JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8'))
        } else if (typeof res.text === 'function') {
          const rawText = await res.text()
          if (typeof rawText !== 'string') return []
          if (Buffer.byteLength(rawText, 'utf8') > MAX_LOCAL_MODELS_RESPONSE_BYTES) {
            return []
          }
          body = JSON.parse(rawText)
        } else if (typeof res.json === 'function') {
          body = await res.json()
        }
        if (!body || typeof body !== 'object' || !Array.isArray(body.data)) return []
        return body.data.map((m) => ({ endpoint, raw: m }))
      } catch {
        return []
      }
    }),
  )
  const models = []
  const seen = new Set()
  for (const list of perPort) {
    for (const item of list) {
      if (models.length >= 80) break
      const raw = item && item.raw
      const rawId = raw && typeof raw === 'object' && raw.id != null ? String(raw.id).trim() : ''
      if (!rawId) continue
      const id = rawId.slice(0, 120)
      const key = `${item.endpoint}|${id}`
      if (seen.has(key)) continue
      seen.add(key)
      models.push({
        id,
        endpoint: item.endpoint,
        location: 'local',
        provider: 'local',
        ctx: null,
        modalities: ['text'],
        tags: [],
        source: 'guessed',
        loaded: false,
      })
    }
    if (models.length >= 80) break
  }
  return models
}

/**
 * v2.9.8：将本次扫描得到的本机 models 与板子旧 caps.models 合并：
 * - 对同 endpoint + id 条目保留人工编辑的 tags/modalities/source/loaded/ctx；
 * - 属于本次扫描四端口但未扫到的本机旧条目移除；
 * - 非扫描端口或非 local（LAN/云端/其他本机端口）的旧条目按 caps-apply 形状清洗后原样保留并追加在后。
 */
export function mergeLocalModels(scannedModels, prevModels, { scannedPorts = LOCAL_MODEL_PORTS } = {}) {
  const scanned = Array.isArray(scannedModels) ? scannedModels : []
  const prev = Array.isArray(prevModels) ? prevModels : []
  const portList = Array.isArray(scannedPorts) ? scannedPorts : LOCAL_MODEL_PORTS
  const scannedEndpoints = new Set(
    portList
      .map((p) => Number(p))
      .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535)
      .map((p) => `http://127.0.0.1:${p}/v1`),
  )
  const prevByKey = new Map()
  for (const pm of prev) {
    if (!pm || typeof pm !== 'object') continue
    const ep = String(pm.endpoint || '').trim().slice(0, 300)
    const id = String(pm.id || '').trim().slice(0, 120)
    if (!ep || !id) continue
    const key = `${ep}|${id}`
    if (!prevByKey.has(key)) prevByKey.set(key, pm)
  }
  const merged = []
  const seen = new Set()
  for (const m of scanned) {
    if (merged.length >= 80) break
    const ep = String((m && m.endpoint) || '').trim().slice(0, 300)
    const id = String((m && m.id) || '').trim().slice(0, 120)
    if (!ep || !id) continue
    const key = `${ep}|${id}`
    if (seen.has(key)) continue
    seen.add(key)
    const old = prevByKey.get(key)
    let tags = []
    let modalities = ['text']
    let source = 'guessed'
    let loaded = false
    const ctx = old && Number.isFinite(Number(old.ctx)) && Number(old.ctx) > 0 ? Number(old.ctx) : null
    if (old) {
      if (Array.isArray(old.tags)) {
        tags = old.tags.slice(0, 12).map((x) => String(x).trim().slice(0, 24)).filter(Boolean)
      }
      if (Array.isArray(old.modalities)) {
        const cleanedMods = old.modalities.slice(0, 6).map((x) => String(x).trim().slice(0, 24)).filter(Boolean)
        if (cleanedMods.length > 0) modalities = cleanedMods
      }
      if (old.source === 'bench' || old.source === 'declared') {
        source = old.source
      }
      if (old.loaded === true) {
        loaded = true
      }
    }
    merged.push({
      id,
      endpoint: ep,
      location: 'local',
      provider: 'local',
      ctx,
      modalities,
      tags,
      source,
      loaded,
    })
  }
  for (const pm of prev) {
    if (merged.length >= 80) break
    if (!pm || typeof pm !== 'object') continue
    const cleaned = cleanPreservedModelEntry(pm)
    if (!cleaned) continue
    const key = `${cleaned.endpoint}|${cleaned.id}`
    if (seen.has(key)) continue
    // 仅属于本次扫描四端口且 location 为 local 的旧条目在未扫到时移除；其余（LAN/云端/非四端口本机）保留
    if (scannedEndpoints.has(cleaned.endpoint) && cleaned.location === 'local') continue
    seen.add(key)
    merged.push(cleaned)
  }
  return merged
}

export function apply(ctx, config = {}) {
  trace(`apply start pid=${process.pid} config=${redactConfig(config)}`)
  // v2.7.3：安装完整性自检（半覆盖安装的混合树会让插件加载失败、表现为 DSH 起不来）。
  // 只告警、不抛错 —— 安装问题不该把宿主一起拖死，但要在日志里点名「装了一半」。
  let installOk = false
  try {
    const chk = verifyInstall({ dir: PKG_DIR, fsImpl: fs, packageVersion: PLUGIN_VERSION })
    installOk = Boolean(chk && chk.ok === true)
    if (chk.problems && chk.problems.length) {
      trace(`install-manifest: ${chk.ok ? 'warn' : 'BROKEN'} ${chk.problems.join(' | ')}`)
      // eslint-disable-next-line no-console
      console.warn(`[dsh-job-board] 安装完整性告警：${chk.problems.join('；')}`)
    } else {
      trace(`install-manifest: ok checked=${chk.checked}`)
    }
  } catch (e) {
    trace(`install-manifest: skip (${e && e.message})`)
  }
  // v2.8.10（外审 A P2-4）：清单自愈只在安装自检通过后触发，且只补缺失（版本不符/损坏一律 kept），
  // 避免把半覆盖的混合树「洗白」。失败不影响启动。
  if (installOk) {
    try {
      const em = ensureManifest({ dir: PKG_DIR, fsImpl: fs, version: PLUGIN_VERSION, log: ctx && ctx.logger })
      trace(`ensureManifest: ok=${Boolean(em && em.ok)} action=${(em && em.action) || 'kept'} reason=${(em && em.reason) || ''}`)
    } catch (e) {
      trace(`ensureManifest: skip (${e && e.message})`)
    }
  }
  const cfg = {
    // 留空 = 自动探测（见 baseUrl）。写死 127.0.0.1 在副机上必然指错机器，
    // 而 profile 的 cordis.patch.yml 会被宿主改写、手写的 config 行会丢，所以默认值必须能自愈。
    boardUrl: config.boardUrl || '',
    machine: (config.machine || detectMachine()).toLowerCase(),
    // 桌宠立绘：面板顶部那张状态卡用它。换图只改这一项，不用动客户端。
    petImage: config.petImage || defaultPetImage(),
    token: config.token || '',
    timeoutMs: Number(config.timeoutMs) || 8000,
    // sh_* 的根目录白名单：本体工具和 agent 层工具必须读同一份，否则 agent 层拿到
    // 空数组就等于“不限制目录”（2026-10-30 复核发现的老 bug，见 #1）。
    allowedRoots: Array.isArray(config.allowedRoots) ? config.allowedRoots.filter(Boolean) : [],
    // v2.0.3（复核 H3）：这两个开关以前只在 shell.js 里读，插件两处注册都没传，
    // 写进 cordis.patch.yml 也不生效。现在作为正式配置项，并进第二层存档。
    allowAllRoots: config.allowAllRoots === true,
    envPassthrough: Array.isArray(config.envPassthrough) ? config.envPassthrough.map(String) : [],
    // 复核（v2.0.6，P2-11）：uiGuard 一直在读 cfg.uiAllowedHosts，但这里从来没复制过，
    // 写进 patch 的白名单永远不生效（内网打开面板一律 403）。
    uiAllowedHosts: Array.isArray(config.uiAllowedHosts) ? config.uiAllowedHosts.map(String).filter(Boolean) : [],
    shellTimeoutMs: Number(config.shellTimeoutMs) || 120000,
    maxOutputBytes: Number(config.maxOutputBytes) || 200000,
    // v2.7.25（安全审计 BLOCKER-3）：维护通道的主机侧配置。
    // 以前 cfg 是显式白名单、没有这几项 —— 写进 cordis.patch.yml 也不生效：
    //   · maintenancePkgDir 永远退回硬编码私盘（pickLatestTarball 读作者的 L 盘）；
    //   · maintAuthKeyFile 永远退回 ~/.dsh/maint/maint-key.json；
    //   · doctor 永远报「写通道未开」（cfg.maintenanceWriteEnabled 恒 undefined）。
    // 注意与 worker 侧的区别：worker 的 `worker:` 子块优先，这里只做主机侧落点。
    maintenanceEnabled: config.maintenanceEnabled !== false,
    maintenanceWriteEnabled: config.maintenanceWriteEnabled === true,
    // v2.8.0（FIX-03）：也接受 worker.maintenancePkgDir —— 两台机器常把维护配置写在
    // `worker:` 子块里（副机视角），host 面板不该因为顶层没写就报「未配置」。
    maintenancePkgDir: String(config.maintenancePkgDir || (config.worker && config.worker.maintenancePkgDir) || '').trim(),
    trustedPackages: config.trustedPackages !== undefined ? config.trustedPackages : (config.worker && config.worker.trustedPackages),
    // v2.10.0（外审 P0-02）：显式逃生口（顶层或 worker 子块均可），默认 false（fail-closed）。
    allowUntrustedPackages: config.allowUntrustedPackages === true || !!(config.worker && config.worker.allowUntrustedPackages === true),
    maintAuthKeyFile: String(config.maintAuthKeyFile || '').trim(),
    // v2.10.4（Issue #10-2）：v2.9.5 起已移除 Host→remote-agent 自动派工，调度所有权归
    // 各机内置 Worker（workerMode: 'on' 认领任务）。旧 profile 里的 autoDispatch /
    // dispatchRole 已无对应行为：读取时不报错、不注入 cfg，只在启动时给一条迁移提示；
    // 不再有 owner / observer 调度角色，doctor 的 role 固定为 'worker-pull'。
    // 派发时的审批策略（v1.1.2）：remote-agent 的 exec 任务默认 manual（挂起等批准），
    // 自动调度场景必须显式 auto，否则任务永远卡在 pending_approval。
    dispatchApproval: config.dispatchApproval === 'manual' ? 'manual' : 'auto',
    // v2.1.0：派工时的默认模型（空 = 跟随副机默认）。看板任务自带 model 时优先用任务的。
    defaultModel: String(config.defaultModel || '').trim(),
    // v2.1.0：显示名（可改），身份仍是 cfg.machine（电脑名，稳定）。
    machineAlias: cleanAlias(config.machineAlias).slice(0, 32),
    // v2.1.0：对话派工（board_dispatch）在机器/模型没选全时，先返回 needSelection 让调用方
    // 用提问卡问人；后台自动派工不走这个工具，不受影响。
    dispatchAsk: config.dispatchAsk !== false,
    // v2.6.0：单包双角色。off = 只做 Host/面板（默认）；on = 同一进程里再跑 worker 的
    // 认领→执行→回写循环；drain = 启动工具但暂不认领（升级窗口）。看板契约不变。
    workerMode: (() => {
      const m = String(config.workerMode || '').trim().toLowerCase()
      return m === 'on' || m === 'drain' ? m : 'off'
    })(),
    // v2.10.4（Issue #10-2 · 异构设备混跑）：本机内置 solo 板（无独立 boardUrl 时）的协议门。
    // undefined = 交给 solo-board 读环境变量 / 默认（allowLegacyWorkers 默认 true，平滑升级）；
    // 显式 false 或 minWorkerProtocol: 2 才切严格模式，详见 docs/operator-playbook.md。
    allowLegacyWorkers: (() => {
      const raw = config.allowLegacyWorkers !== undefined
        ? config.allowLegacyWorkers
        : (config.worker && config.worker.allowLegacyWorkers)
      if (typeof raw === 'boolean') return raw
      const s = String(raw == null ? '' : raw).trim().toLowerCase()
      if (!s) return undefined
      return !(s === '0' || s === 'false' || s === 'off' || s === 'no')
    })(),
    minWorkerProtocol: (() => {
      const raw = config.minWorkerProtocol !== undefined
        ? config.minWorkerProtocol
        : (config.worker && config.worker.minWorkerProtocol)
      if (raw === undefined || raw === null || raw === '') return undefined
      const n = Number(raw)
      return Number.isInteger(n) && n >= 0 ? n : undefined
    })(),
    // 原样交给 lib/worker/normalizeConfig：嵌套块优先，扁平键兜底。
    workerConfig: config.worker && typeof config.worker === 'object' && !Array.isArray(config.worker) ? config.worker : {},
    // v1.2.0：调度节拍与"结果未知"的观察窗口。写成配置项是为了让恢复流程能在
    // 隔离 harness 里跑（真实部署用默认值：4s / 30s）。
    // v1.3.3（复核 💭）：?? 而不是 ||，否则显式传 0 会被换成默认值。
    dispatchTickMs: (() => {
      const n = Number(config.dispatchTickMs)
      return Number.isFinite(n) ? Math.max(200, n) : 4000
    })(),
    // 注意用 ?? 而不是 ||：0 是合法值（"立即可判"），v1.2.1 复核发现 || 会把 0 吃掉。
    unknownGraceMs: config.unknownGraceMs === undefined
      ? 30000
      : Math.max(0, Number(config.unknownGraceMs) || 0),
    // 写路径超时：默认 max(timeoutMs, 20s)，仅测试需要压小。
    writeTimeoutMs: Number(config.writeTimeoutMs) || 0,
    // v2.7.0（W4）：doctor 探测 hub /nodes 时，如果失败原因是「webServer 还没 listen」，
    // 等这么久再重试一次（宿主没有就绪事件时的降级路径）。测试里压到几十毫秒。
    doctorHubRetryMs: (() => {
      const n = Number(config.doctorHubRetryMs)
      return Number.isFinite(n) && n >= 0 ? n : 3000
    })(),
  }
  // ── 第二层配置（v1.4.1）：profile 的 cordis.patch.yml 会被宿主/设置页整份重写，
  // 2026-11-09 一天之内丢了两次 `- id: team` 与 `- id: remote-agent` 整块，结果
  // token 全空、hub 退回只听 127.0.0.1。这里把关键字段另存到状态目录：
  //   · loader 给了值 → 以 loader 为准，并回写存档（用户改配置仍然生效）
  //   · loader 没给   → 用存档兜底（patch 被重写后仍能工作）
  // remote-agent 有同构机制（instance.json），这里补齐 team 这一半。
  const TEAM_STATE_DIR = (() => {
    const override = String(process.env.DSH_TEAM_STATE_DIR || '').trim()
    return override ? path.resolve(override) : path.join(os.homedir(), '.dsh', 'dsh-team')
  })()
  const TEAM_CONFIG_FILE = path.join(TEAM_STATE_DIR, 'config.json')
  const TEAM_CONFIG_KEYS = [
    'token', 'boardUrl', 'machine', 'allowedRoots',
    'allowAllRoots', 'envPassthrough', 'uiAllowedHosts',
    'dispatchApproval', 'timeoutMs', 'shellTimeoutMs', 'maxOutputBytes',
    'defaultModel', 'dispatchAsk', 'machineAlias',
  ]
  const savedTeamConfig = (() => {
    try {
      const j = JSON.parse(fs.readFileSync(TEAM_CONFIG_FILE, 'utf8'))
      return j && typeof j === 'object' ? j : {}
    } catch {
      return {}
    }
  })()
  const cfgFromSaved = new Set()
  const cfgExplicit = (k) => Object.prototype.hasOwnProperty.call(config, k) && config[k] !== '' && config[k] != null
  for (const k of TEAM_CONFIG_KEYS) {
    if (cfgExplicit(k)) continue
    const v = savedTeamConfig[k]
    if (v === undefined || v === '') continue
    if (k === 'allowedRoots') {
      if (Array.isArray(v) && v.length) { cfg.allowedRoots = v.filter(Boolean); cfgFromSaved.add(k) }
    } else if (k === 'allowAllRoots') {
      if (v === true) { cfg.allowAllRoots = true; cfgFromSaved.add(k) }
    } else if (k === 'envPassthrough') {
      if (Array.isArray(v) && v.length) { cfg.envPassthrough = v.map(String); cfgFromSaved.add(k) }
    } else if (k === 'uiAllowedHosts') {
      // v2.0.6 复审：数组存档（包括空数组）就是权威 —— 显式写 [] 或删掉这一项即可撤销白名单，
      // 否则「删键」会被下一次启动又把旧白名单合回来。
      if (Array.isArray(v)) { cfg.uiAllowedHosts = v.map(String).filter(Boolean); cfgFromSaved.add(k) }
    } else if (k === 'machineAlias') {
      cfg.machineAlias = cleanAlias(v).slice(0, 32); cfgFromSaved.add(k)
    } else if (k === 'machine') {
      cfg.machine = String(v).toLowerCase(); cfgFromSaved.add(k)
    } else if (k === 'dispatchApproval') {
      cfg.dispatchApproval = v === 'manual' ? 'manual' : 'auto'; cfgFromSaved.add(k)
    } else if (k === 'dispatchAsk') {
      if (v === true || v === false) { cfg.dispatchAsk = v; cfgFromSaved.add(k) }
    } else if (k === 'timeoutMs' || k === 'shellTimeoutMs' || k === 'maxOutputBytes') {
      const n = Number(v)
      if (Number.isFinite(n) && n > 0) { cfg[k] = n; cfgFromSaved.add(k) }
    } else if (typeof v === 'string') {
      cfg[k] = v; cfgFromSaved.add(k)
    }
  }
  // v2.0.3（复核 H1/H2）：solo 的「意图」必须先于第一次 persist 算出来。
  // v2.0.2 把 persistTeamConfig() 放在 solo 启动之前，而 snap.solo = !!soloBoard
  // 此刻恒为 false —— 只要这次启动没等到 listen（失败、DSH_TEAM_SOLO=0、进程被杀），
  // 存档就被改成 solo:false + 上一进程的死地址，此后永远不再自举。
  const savedSoloFlag = savedTeamConfig.solo
  const savedBoardUrl = String(savedTeamConfig.boardUrl || '')
  const savedLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(savedBoardUrl)
  // 2.0.1 的存档只有 token + 回环 boardUrl、没有 solo 键（那时还不写这个键）。
  // 这类老存档同样视为自举用户，否则升级后就带着死端口启动、且永不自愈。
  const legacySolo = savedSoloFlag === undefined && !!savedTeamConfig.token && savedLoopback
  const soloIntent = savedSoloFlag === true || legacySolo
  const soloExplicit = cfgExplicit('token') || cfgExplicit('boardUrl')
  const soloDisabledByConfig = process.env.DSH_TEAM_SOLO === '0' || config.solo === false
  const soloRequested =
    !soloExplicit && (soloIntent || (!cfg.token && !cfg.boardUrl)) && !soloDisabledByConfig
  let soloBoard = null
  const persistTeamConfig = () => {
    try {
      const snap = {}
      for (const k of TEAM_CONFIG_KEYS) snap[k] = cfg[k]
      // 只有「用户显式改成真实板子」才清掉自举标记；临时关闭 / 启动失败都要保留，
      // 否则下次启动不会再试（这正是 v2.0.2 的失联路径）。
      snap.solo = soloExplicit ? false : (!!soloBoard || soloIntent || soloRequested)
      fs.mkdirSync(TEAM_STATE_DIR, { recursive: true })
      const tmp = `${TEAM_CONFIG_FILE}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(snap, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(tmp, TEAM_CONFIG_FILE)
      return true
    } catch (e) {
      trace(`team config 持久化失败：${e && e.message ? e.message : e}`)
      return false
    }
  }
  persistTeamConfig()
  if (cfgFromSaved.size) trace(`config 兜底来自 ${TEAM_CONFIG_FILE}：${[...cfgFromSaved].join(',')}`)
  // ── 板子地址：显式配置优先；没有配置才探测（宿主改写配置文件时也不至于失联）──
  // 探测名单不做硬编码：默认只试本机，内网/远程地址用 DSH_TEAM_BOARD_CANDIDATES
  // （逗号分隔）或 DSH_BOARD_URL 指定，避免把作者的局域网地址带进公开包。
  const BOARD_CANDIDATES = [
    process.env.DSH_BOARD_URL,
    ...String(process.env.DSH_TEAM_BOARD_CANDIDATES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    'http://127.0.0.1:8965',
  ].filter(Boolean)
  let boardBase = cfg.boardUrl ? cfg.boardUrl.replace(/\/+$/, '') : ''
  // ── Solo 自举（v1.5.0，v2.0.2 修重启）──────────────────────────────────
  // 第一次启用的用户没有板子进程、也没有 token（市场安装不带配置），过去只能看到
  // 401 空面板。这里在 127.0.0.1 上起一个随包的最小板子，token 随机生成，写进
  // 第二层配置；用户什么都不用填。显式配了 token/boardUrl 的用户完全不受影响。
  //
  // v2.0.2：solo 的端口是 port:0 随机分配的，存档里的 boardUrl 重启后就是死地址。
  // 存档带 solo:true（或 2.0.1 的回环老存档）时视为「自举用户」，即使读回了
  // token/boardUrl 也要重新起板子，并把新地址写回去（token 沿用存档，任务记录在
  // solo-board.json 里不会丢）。意图变量已在上面算好（v2.0.3，先于第一次写盘）。
  let soloReady = null
  // 复核（v2.0.6，P2-10）：apply 还没 listen 完就被 cleanup 时，回调不能再赋值/持久化。
  let soloAbandoned = false
  if (soloRequested) {
    try {
      soloReady = startSoloBoard({
        stateDir: TEAM_STATE_DIR,
        host: '127.0.0.1',
        port: 0,
        token: soloIntent ? savedTeamConfig.token : undefined,
        allowLegacyWorkers: cfg.allowLegacyWorkers,
        minWorkerProtocol: cfg.minWorkerProtocol,
      })
        .then((b) => {
          if (soloAbandoned) {
            try { b.close() } catch { /* 已经卸载，关掉就行 */ }
            return null
          }
          soloBoard = b
          cfg.token = b.token
          cfg.boardUrl = b.url
          boardBase = b.url
          persistTeamConfig()
          trace(`solo 板子已启动 ${b.url}（仅 127.0.0.1，token ${soloIntent ? '沿用存档' : '自动生成'}）`)
          return b
        })
        .catch((e) => {
          // 启动失败不改写 solo 标记：下次启动还会再试（v2.0.3）。
          trace(`solo 板子启动失败：${e && e.message ? e.message : e}`)
          return null
        })
    } catch (e) {
      // startSoloBoard 的 mkdirSync 等在返回 Promise 之前执行，同步抛错不能掀掉 apply()。
      trace(`solo 板子启动失败（同步）：${e && e.message ? e.message : e}`)
      soloReady = null
    }
  }
  async function probeBoard(c) {
    try {
      const r = await fetch(`${c}/api/health`, { signal: AbortSignal.timeout(1500), redirect: 'error' })
      return r.ok
    } catch {
      return false
    }
  }
  async function baseUrl() {
    // solo 自举是异步 listen：第一次访问板子前先等它就绪（之后置空，不再重复 await）。
    if (soloReady) {
      try {
        await soloReady
      } catch {
        /* 启动失败已 trace，回落到自动探测 */
      }
      soloReady = null
    }
    if (boardBase) {
      // v2.0.4：来自 config.boardUrl 的值不能盲信 —— 测试/旧实例可能把它写成一个死地址，
      // 盲信就会让整个插件永远连不上板子（doctor 只报 fetch failed，看不出是配置问题）。
      if (await probeBoard(boardBase)) return boardBase
      // 复核（v2.0.6，P1-3）：显式配置的板子地址是用户的意图，不能"探测失败就换一块板" ——
      // 换板后 call() 仍会带同一枚 token，等于把凭据发给另一台主机，也会把任务写到错的板上。
      // 显式地址不可达就让它以不可达失败（doctor/日志会显示），只有自动探测出来的地址才重探。
      const explicitBoard = cfgExplicit('boardUrl') && !soloBoard
      if (explicitBoard && process.env.DSH_TEAM_BOARD_REPIN !== '1') {
        trace(`board 显式地址 ${boardBase} 不可达：不自动换板（修配置或恢复该地址后重试）`)
        return boardBase
      }
      trace(`board config url ${boardBase} 不可达，重新探测`)
      boardBase = ''
    }
    // v1.3.11（复核 M4）：自动探测只在第一次做，成功后 pin 到状态目录。以前每次启动都
    // 按候选名单广播式发问，同网段任何人都能抢先应答 —— 拿到的就是我们的 board token。
    const pinned = readBoardPin()
    if (pinned && process.env.DSH_TEAM_BOARD_REPIN !== '1') {
      if (await probeBoard(pinned)) {
        boardBase = pinned
        trace(`board pinned ${pinned}`)
        return pinned
      }
      trace(`board pin ${pinned} 不可达，重新探测`)
    }
    for (const raw of BOARD_CANDIDATES) {
      const c = raw.replace(/\/+$/, '')
      if (await probeBoard(c)) {
        boardBase = c
        if (c !== pinned) writeBoardPin(c)
        trace(`board auto-detected ${c}${c !== pinned ? '（已 pin）' : ''}`)
        return c
      }
    }
    boardBase = 'http://127.0.0.1:8965'
    trace(`board auto-detect failed, fallback ${boardBase}`)
    return boardBase
  }
  const endpoint = (path) => `${boardBase.replace(/\/+$/, '')}${path}`

  // 资源回收清单：apply 里注册的每一样东西（工具、路由、事件订阅）都要能摘掉。
  // 声明放在 apply 顶部，是因为最早的注册点（sh_* 工具）在第 160 行就要往里塞。
  const disposers = []

  // ── sh_* 命令与文件工具（原 dsh-shell，合并进本包）────────────────────────
  // 副机 worker 会话默认没有 pwsh / read / write，靠这四个工具把能力补上。
  // 用转发对象收 disposer：registerShellTools 内部只认 ctx.tools.register，
  // 不收返回值的话这 4 个工具在 cleanup 之后还留在工具表里（reload-smoke A5 用例暴露）。
  // 注意不能写成 Object.create(ctx) —— cordis 的 ctx 是带服务 setter 的代理，
  // 在派生对象上赋值 `tools` 会触发 "cannot set property in multiple fibers" 并让整个 apply 失败
  // （v1.1.11 首版就这么翻的，重启后 entry 直接 failed）。这里只传它真正需要的那一个能力。
  const shellCtx = {
    tools: {
      register(tool) {
        const dispose = ctx.tools.register(tool)
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
    },
  }
  try {
    registerShellTools(shellCtx, {
      allowedRoots: cfg.allowedRoots,
      allowAllRoots: cfg.allowAllRoots,
      envPassthrough: cfg.envPassthrough,
      timeoutMs: cfg.shellTimeoutMs,
      maxOutputBytes: cfg.maxOutputBytes,
    })
    trace('shell tools registered (4)')
  } catch (err) {
    trace('shell tools register failed ' + String(err && err.message ? err.message : err))
  }

  // v1.2.0：派工写路径的独立超时（#10-1 / v1.1.13 遗留）。板子写路径实测 6.1s
  // （/api/caps）、/api/board 6–7s，与 cfg.timeoutMs=8s 贴边。抬到 20s 只是"多等一会"，
  // 不改变"结果是否已知"——超时后到底发没发出去，由 dispatchJournal 的状态机裁决。
  // writeTimeoutMs 可配：隔离 harness 需要把 20s 压到几百毫秒才能验证"结果未知"分支。
  const WRITE_TIMEOUT_MS = Number(cfg.writeTimeoutMs) > 0
    ? Number(cfg.writeTimeoutMs)
    : Math.max(Number(cfg.timeoutMs) || 8000, 20000)

  // v2.6.17：看板响应正文的尺寸上限。以前 `await res.text()` 无上限，被劫持 /
  // 被替换的看板回 200 + 80 MiB 正文就能把宿主内存打满（v2.6.16 审计实测可读 80 MiB）。
  // 正常快照是几百 KB 量级，8 MiB 足够宽松；按流读，不信任 content-length。
  const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
  const readTextCapped = async (res, limit = MAX_RESPONSE_BYTES) => {
    const declared = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN)
    const tooLarge = (n) => `响应过大（${n > 0 ? n + ' 字节' : '正文'}，上限 ${limit} 字节）`
    if (Number.isFinite(declared) && declared > limit) throw new Error(tooLarge(declared))
    const body = res.body
    if (!body || typeof body.getReader !== 'function') {
      // v2.6.28（安全审计 S-16）：fallback 也走流式/限长——旧实现先 `await res.text()`
      // 读全量再判大小，被劫持板子可打满宿主内存。这里用数组缓冲分块读，累计判上限。
      const chunks = []
      let total = 0
      const reader = body && typeof body[Symbol.asyncIterator] === 'function'
        ? body
        : null
      if (reader) {
        try {
          for await (const value of reader) {
            const buf = Buffer.from(value)
            total += buf.length
            if (total > limit) throw new Error(tooLarge(total))
            chunks.push(buf)
          }
          return Buffer.concat(chunks).toString('utf8')
        } catch (err) {
          if (err instanceof Error && err.message.startsWith('响应过大')) throw err
          // 流式读失败（不完整/已取消）：退回 text() 兜底，但 text() 仍可能读全量——
          // 这是最后手段，只在流迭代器不可用或抛非尺寸错误时走。
        }
      }
      const t = await res.text()
      const size = Buffer.byteLength(t, 'utf8')
      if (size > limit) throw new Error(tooLarge(size))
      return t
    }
    const reader = body.getReader()
    const chunks = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value)
        total += buf.length
        if (total > limit) throw new Error(tooLarge(total))
        chunks.push(buf)
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        /* 已读完 / 已取消 */
      }
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  const call = async (method, path, body, opts) => {
    await baseUrl()
    // 单次调用可覆盖超时：板子写路径（/api/caps、release…）比读路径慢得多，
    // 共用 cfg.timeoutMs=8s 时会在启动瞬间贴边超时（2026-11-08 实测 /api/caps 6111ms）。
    // v1.2.0：写路径默认走 WRITE_TIMEOUT_MS，不再逐点传 opts —— 漏传一处就等于
    // 那处又回到 8s 贴边。读路径（/api/board 快照）保持 cfg.timeoutMs，调度 tick 不能被拖长。
    const timeoutMs = (opts && opts.timeoutMs) || (method === 'POST' ? WRITE_TIMEOUT_MS : cfg.timeoutMs)
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const headers = { accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (cfg.token) headers['x-board-token'] = cfg.token
    try {
      // v2.6.17：redirect:'error' —— fetch 默认跟随 302，undici 只剥
      // Authorization/Cookie，自定义 x-board-token 会跟到新 origin（审计已实测：
      // 恶意看板回 302 即可拿到 token）。看板端点不需要重定向。
      const res = await fetch(endpoint(path), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ac.signal,
        redirect: 'error',
      })
      const text = await readTextCapped(res)
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = { raw: text.slice(0, 400) }
      }
      if (!res.ok) {
        // body 里还有板子给的细节（例如 untake 409 的 { error:'不是你占的', taker }）。
        // 以前只留 error 字符串，需要判分支的调用方就拿不到 taker/holder 了。
        return {
          ok: false,
          status: res.status,
          error: (data && (data.error || data.message)) || text.slice(0, 300) || `HTTP ${res.status}`,
          body: data && typeof data === 'object' ? data : null,
        }
      }
      return { ok: true, status: res.status, data }
    } catch (err) {
      const aborted = err && err.name === 'AbortError'
      return {
        ok: false,
        status: 0,
        error: aborted ? `板子无响应（${timeoutMs} 毫秒超时）` : String((err && err.message) || err),
        hint: '确认 board_server.py 在跑：http://127.0.0.1:8965/api/health',
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * v1.2.0（#10-1）：这次调用的**结果是否已知**。
   *
   * - 拿到 2xx/4xx：结果已知（4xx 明确"没做成"，可以重派）。
   * - 超时 / 连接被断 / 5xx：远端可能已经执行了 —— 结果未知，绝不能直接重派，
   *   否则副机上会跑两遍同一条任务。
   */
  function isUnknownOutcome(res) {
    if (!res) return true
    if (res.ok) return false
    const status = Number(res.status || 0)
    if (!status) return true          // 超时 / fetch 直接失败
    return status >= 500              // 5xx：网关/上游可能已受理
  }

  /* ───────────── R4：身份与工作能力评估 ───────────── */

  // v1.3.8：身份文件允许用环境变量改位置 —— 验收必须能在干净的"未评估"状态下跑，
  // 否则本机有 identity.json 就会掩盖 CI 里 caps 根本不上报这件事（v1.3.6 CI 红）。
  const IDENTITY_DIR = process.env.DSH_TEAM_IDENTITY_DIR
    ? path.resolve(process.env.DSH_TEAM_IDENTITY_DIR)
    : path.join(os.homedir(), '.dsh-board')
  const IDENTITY_FILE = path.join(IDENTITY_DIR, 'identity.json')

  function readIdentity() {
    try {
      const raw = fs.readFileSync(IDENTITY_FILE, 'utf8')
      const o = JSON.parse(raw)
      if (o && typeof o === 'object' && o.machine) return o
      return null
    } catch {
      return null
    }
  }

  function saveIdentity(caps) {
    try {
      fs.mkdirSync(IDENTITY_DIR, { recursive: true })
      const rec = { machine: cfg.machine, assessedAt: Date.now(), caps: caps || null }
      fs.writeFileSync(IDENTITY_FILE, JSON.stringify(rec, null, 2), 'utf8')
      return rec
    } catch (err) {
      trace('identity save failed ' + String(err && err.message))
      return null
    }
  }

  // 初次加载后是否需要先问用户“要不要做一次环境评估”
  function identityState() {
    const rec = readIdentity()
    const same = !!(rec && String(rec.machine) === String(cfg.machine))
    return {
      machine: cfg.machine,
      assessed: same && !!rec.assessedAt,
      assessedAt: same ? rec.assessedAt : 0,
      needsAssessment: !same,
    }
  }

  /* ───────────── R4：节点配置清单 ───────────── */

  // 旧实现用 spawnSync 串行探 5 个命令，最坏阻塞 15 秒（复核报告 #17）。
  // 现在：异步 execFile + 5 路并发 + 10 分钟 TTL 缓存。
  const execFileP = promisify(execFile)
  const CAPS_PROBE_TTL = 10 * 60 * 1000
  let capsProbeCache = null

  async function probe(cmd, args) {
    try {
      const r = await execFileP(cmd, args, { timeout: 3000, windowsHide: true, encoding: 'utf8' })
      const out = String((r && r.stdout) || (r && r.stderr) || '')
      return out.trim().split(/\r?\n/)[0].trim()
    } catch {
      return ''
    }
  }

  async function probeVersions() {
    const t = Date.now()
    if (capsProbeCache && t - capsProbeCache.at < CAPS_PROBE_TTL) return capsProbeCache.value
    const [pwsh, ps5, ff, py, gpuLine] = await Promise.all([
      probe('pwsh', ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']),
      probe('powershell', ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']),
      probe('ffmpeg', ['-version']),
      probe('python', ['--version']),
      probe('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader']),
    ])
    const value = { pwsh, ps5, ff, py, gpuLine }
    capsProbeCache = { at: t, value }
    return value
  }

  async function collectCaps() {
    const cpus = os.cpus() || []
    const totalGB = +(os.totalmem() / 1073741824).toFixed(1)
    let freeGB = 0
    try {
      const st = fs.statfsSync('D:/')
      freeGB = +((st.bavail * st.bsize) / 1073741824).toFixed(1)
    } catch {
      try {
        const st = fs.statfsSync('C:/')
        freeGB = +((st.bavail * st.bsize) / 1073741824).toFixed(1)
      } catch {
        freeGB = 0
      }
    }
    const rel = String(os.release() || '')
    const build = Number(rel.split('.')[2] || '0')
    const osName = /^10\./.test(rel)
      ? 'Windows ' + (build >= 22000 ? '11' : '10') + ' (' + rel + ')'
      : os.type() + ' ' + rel
    async function readPrevCapsModels() {
      try {
        const sn = await snapshot(0)
        if (!sn || !sn.ok) return { known: false, models: [] }
        const me = String(cfg.machine || '').toLowerCase()
        const all = Object.values((sn && sn.machines) || {})
        const mine = all.find((m) => String((m && m.id) || '').toLowerCase() === me) ||
          all.find((m) => String((m && m.caps && m.caps.identity && m.caps.identity.machine) || '').toLowerCase() === me)
        const prevModels = (mine && mine.caps && Array.isArray(mine.caps.models)) ? mine.caps.models : []
        return { known: true, models: prevModels }
      } catch {
        return { known: false, models: [] }
      }
    }
    const [v, scannedModels, prevModelsState] = await Promise.all([
      probeVersions(),
      probeLocalModels().catch(() => []),
      readPrevCapsModels(),
    ])
    const localModels = prevModelsState.known
      ? mergeLocalModels(scannedModels, prevModelsState.models)
      : null
    const pwsh = v.pwsh
    const ps5 = v.ps5
    const ff = v.ff
    const py = v.py
    const gpuLine = v.gpuLine
    const wCfg = cfg.workerConfig && typeof cfg.workerConfig === 'object' ? cfg.workerConfig : {}
    const agentEnabled = Boolean(
      wCfg.agentEnabled !== undefined ? wCfg.agentEnabled : config.agentEnabled,
    )
    const agentCapable = cfg.workerMode !== 'off' && agentEnabled
    const agentProv = agentCapable ? String(wCfg.agentProvider || config.agentProvider || '').trim() : ''
    const agentMod = agentCapable ? String(wCfg.agentModel || config.agentModel || '').trim() : ''
    let agentModels = null
    if (agentCapable) {
      try {
        agentModels = await probeAgentModelEntries(ctx, agentProv)
      } catch {
        agentModels = null
      }
    }
    const caps = {
      machine: cfg.machine,
      alias: cfg.machineAlias,
      workerMode: cfg.workerMode,
      os: osName,
      arch: process.arch,
      cpu: (cpus[0] && cpus[0].model ? cpus[0].model : '').replace(/\s+/g, ' ').trim(),
      cores: cpus.length,
      memGB: totalGB,
      freeDiskGB: freeGB,
      node: process.version,
      features: {
        shell: !!pwsh || !!ps5,
        pwsh: pwsh,
        powershell: ps5,
        ffmpeg: (ff.match(/ffmpeg version (\S+)/) || [])[1] || '',
        python: (py.match(/Python ([\d.]+)/) || [])[1] || '',
        gpu: gpuLine,
        board: true,
      },
      ...(Array.isArray(localModels) ? { models: localModels } : {}),
      ...(agentCapable && Array.isArray(agentModels) ? { agentModels } : {}),
      ...(agentCapable && (agentProv || agentMod) ? { agentDefaultModel: { provider: agentProv, model: agentMod } } : {}),
      at: Date.now(),
    }
    // 7000B 预算裁剪：优先丢自动探测的本机 local 条目（source 非 bench/declared），
    // 保留用户人工 bench/declared 与 LAN/云端等旧条目；仍超限时再从尾部裁剪。
    while (Array.isArray(caps.models) && caps.models.length > 0 && Buffer.byteLength(JSON.stringify(caps), 'utf8') > 7000) {
      let dropIdx = -1
      for (let i = caps.models.length - 1; i >= 0; i -= 1) {
        const m = caps.models[i]
        if (m && m.location === 'local' && m.source !== 'bench' && m.source !== 'declared') {
          dropIdx = i
          break
        }
      }
      if (dropIdx >= 0) {
        caps.models.splice(dropIdx, 1)
      } else {
        caps.models.pop()
      }
    }
    while (Array.isArray(caps.agentModels) && caps.agentModels.length > 0 && Buffer.byteLength(JSON.stringify(caps), 'utf8') > 7000) {
      caps.agentModels.pop()
    }
    return caps
  }

  let capsCache = null
  async function reportCaps(opts) {
    try {
      const force = !!(opts && opts.force)
      if (!force && !identityState().assessed) {
        trace('caps skip: 本机尚未确认身份/评估')
        return { ok: false, skipped: true, reason: 'needs-assessment' }
      }
      const caps = await collectCaps()
      capsCache = caps
      // caps 是"整机配置清单"写入，payload 由板子落盘，比读路径慢得多
      // （2026-11-08 实测 /api/caps 用 6111 ms）。给它独立的宽松超时，别和读共用 8s。
      const capsTimeoutMs = Math.max(cfg.timeoutMs, 20000)
      const started = Date.now()
      const res = await call('POST', '/api/caps', { machine: cfg.machine, caps: caps }, { timeoutMs: capsTimeoutMs })
      const tookMs = Date.now() - started
      if (force) saveIdentity(caps)
      // 失败时把 status / error 一起打出来：否则只看到 ok=false，
      // 分不清是超时（status=0）、板子 4xx 还是 5xx，只能回头手工复现。
      const why = res.ok ? '' : ' status=' + (res.status || 0) + ' error=' + String(res.error || '').slice(0, 160)
      trace('caps reported ok=' + res.ok + ' machine=' + cfg.machine + ' shell=' + caps.features.shell + ' took=' + tookMs + 'ms' + (force ? ' (assessed)' : '') + why)
      return Object.assign({ caps: caps }, res)
    } catch (err) {
      trace('caps report failed ' + String(err && err.message))
      return { ok: false, error: String(err && err.message) }
    }
  }

  /* ───────────── 实时指标（内存/CPU/磁盘/运行时长） ───────────── */

  let livePrev = null

  function collectLive() {
    const total = os.totalmem()
    const free = os.freemem()
    const cpus = os.cpus() || []
    let idle = 0
    let busy = 0
    for (const c of cpus) {
      if (!c || !c.times) continue
      idle += c.times.idle || 0
      busy += (c.times.user || 0) + (c.times.nice || 0) + (c.times.sys || 0)
    }
    let cpuPct = -1
    if (livePrev) {
      const dIdle = idle - livePrev.idle
      const dBusy = busy - livePrev.busy
      const dTot = dIdle + dBusy
      if (dTot > 0) cpuPct = Math.max(0, Math.min(100, Math.round((dBusy / dTot) * 100)))
    }
    livePrev = { idle: idle, busy: busy }
    let freeDiskGB = 0
    let diskTotalGB = 0
    for (const root of ['D:/', 'C:/']) {
      try {
        const st = fs.statfsSync(root)
        freeDiskGB = +((st.bavail * st.bsize) / 1073741824).toFixed(1)
        diskTotalGB = +((st.blocks * st.bsize) / 1073741824).toFixed(1)
        break
      } catch {
        continue
      }
    }
    return {
      memUsedGB: +((total - free) / 1073741824).toFixed(1),
      memTotalGB: +(total / 1073741824).toFixed(1),
      memPct: total > 0 ? Math.round(((total - free) / total) * 100) : 0,
      cpuPct: cpuPct,
      cores: cpus.length,
      freeDiskGB: freeDiskGB,
      diskTotalGB: diskTotalGB,
      diskPct: diskTotalGB > 0 ? Math.round(((diskTotalGB - freeDiskGB) / diskTotalGB) * 100) : 0,
      uptimeH: +(os.uptime() / 3600).toFixed(1),
      load1: +(os.loadavg()[0] || 0).toFixed(2),
      at: Date.now(),
    }
  }

  async function reportLive() {
    try {
      if (!identityState().assessed) return { ok: false, skipped: true }
      const live = collectLive()
      const res = await call('POST', '/api/metrics', { machine: cfg.machine, live: live })
      return Object.assign({ live: live }, res)
    } catch (err) {
      trace('metrics failed ' + String(err && err.message))
      return { ok: false, error: String(err && err.message) }
    }
  }

  async function assess(force) {
    const rec = readIdentity()
    const before = rec && rec.caps ? rec.caps : null
    const out = await reportCaps({ force: true })
    const after = out && out.caps ? out.caps : null
    const diff = []
    if (before && after) {
      const bf = before.features || {}
      const af = after.features || {}
      for (const k of Object.keys(af)) {
        if (String(bf[k] || '') !== String(af[k] || '')) diff.push(k + ': ' + (String(bf[k] || '无')).slice(0, 24) + ' → ' + String(af[k] || '无').slice(0, 24))
      }
      for (const k of ['cores', 'memGB', 'cpu', 'os', 'arch']) {
        if (String(before[k] || '') !== String(after[k] || '')) diff.push(k + ': ' + before[k] + ' → ' + after[k])
      }
    }
    return {
      ok: !!out.ok,
      machine: cfg.machine,
      firstTime: !before,
      changed: diff,
      caps: after,
      summary: (before ? '已重新评估 ' : '首次评估完成 ') + cfg.machine + '；' + (diff.length ? '变化 ' + diff.length + ' 项：' + diff.join('；') : '与上次一致') + (out.ok ? '' : '（上报失败：' + (out.error || 'unknown') + '）'),
    }
  }

  /* ───────────── 快照：给工具和面板共用 ───────────── */

  async function snapshot(limit = 40) {
    const res = await call('GET', '/api/board')
    if (!res.ok) return { ok: false, error: res.error, hint: res.hint }
    const d = res.data || {}
    // 板子可能用 HTTP 200 回 {ok:false}（例如内部错误）；把它也当失败，避免调用方
    // 把「读不到」误当成「板子上没有任务/机器」。
    if (d && d.ok === false) return { ok: false, error: String(d.error || 'board-not-ok') }
    const counts = d.counts || {}
    // 板子的 machines / tasks 都是「字典」（id → 对象），不是数组
    const machinesObj = d.machines && typeof d.machines === 'object' ? d.machines : {}
    const machines = Object.keys(machinesObj).map((id) => Object.assign({ id }, machinesObj[id]))
    const tasksObj = d.tasks && typeof d.tasks === 'object' ? d.tasks : {}
    const tasks = Object.keys(tasksObj).map((id) => Object.assign({ id }, tasksObj[id]))
    const busyByMachine = Object.create(null)
    for (const t of tasks) {
      if (t && (t.status === 'running' || t.status === 'claimed') && t.machine) {
        const mk = String(t.machine).trim().toLowerCase()
        if (mk) busyByMachine[mk] = (busyByMachine[mk] || 0) + 1
      }
    }
    const etaByKey = buildEtaIndex(tasks)
    const age = d.updated ? Math.max(0, nowSec() - d.updated) : null
    return {
      ok: true,
      board: sanitizeUrl(boardBase) || '(auto)',
      updatedAgeSec: age,
      updatedText: humanAge(d.updated),
      counts: {
        queued: counts.queued || 0,
        running: (counts.claimed || 0) + (counts.running || 0),
        done: counts.done || 0,
        bad: (counts.blocked || 0) + (counts.failed || 0),
        stale: counts.stale || 0,
      },
      machines: machines.map((m) => ({
        id: m.id,
        // 显示名：用户改过的别名优先，没有就退回身份键。
        name: (m.caps && m.caps.alias) ? String(m.caps.alias) : m.id,
        online: !!m.online,
        busy: busyByMachine[String(m.id || '').trim().toLowerCase()] || 0,
        status: m.status || '',
        current: m.current || '',
        lastSeen: humanAge(m.last_seen),
        caps: m.caps && typeof m.caps === 'object' ? m.caps : null,
        capsAt: m.caps_at || 0,
        live: m.live && typeof m.live === 'object' ? m.live : null,
        liveAt: m.live_at || 0,
      })),
      tasks: tasks
        .slice()
        .sort((a, b) => rank(a.status) - rank(b.status) || (b.updated_at || 0) - (a.updated_at || 0))
        .slice(0, limit > 0 ? limit : Number.MAX_SAFE_INTEGER)
        .map((t) => ({
          id: t.id,
          // 板子上确实存了 title（board_server.py: "title": title or goal[:60]）。
          // 之前这里用 note 顶替 title，导致没备注的任务恒显示"(无标题)"、备注被当标题重复显示。
          title: clip(t.title || t.note || t.artifact || '', 120),
          status: t.status || 'queued',
          machine: t.machine || '',
          agent: t.agent || '',
          priority: t.priority ?? 5,
          progress: t.progress || 0,
          note: clip(t.note || '', 120),
          // 2.8.18：note 只有 120 字，回答常被截掉；单独抽出来给面板详情渲染。
          answer: clip(extractAgentAnswer(t.note), 300),
          artifact: clip(t.artifact || '', 300),
          ...(t.result && typeof t.result === 'object' ? { result: t.result } : {}),
          // 派工要用原文（板子允许 300 字）；只裁给工具看的那份会污染真正发给副机的 goal。
          goal: String(t.goal || ''),
          dispatch: t.dispatch || '',
          mode: t.mode || '',
          // v2.1.0：任务级模型必须在快照里透出，否则调度器读不到（专家复审 P1）
          model: String(t.model || ''),
          workspace: String(t.workspace || ''),
          taker: String(t.taker || ''),
          remote: t.remote_id || '',
          // v1.3.4（复核 🟡 snapshot 不映射 holder/lease）：同机双实例判定、租约剩余时间
          // 都要看这两个字段，以前面板/工具一律看不到。
          holder: String(t.holder || ''),
          leaseUntil: Number(t.lease_until || 0),
          updated: humanAge(t.updated_at),
          // 只读补充：「已完成」视图要按完成时间倒序排，而 updated 给人看的
          // "3 分钟前"没法排序。这里带上原始 epoch，不影响任何写路径。
          updatedAt: t.updated_at || 0,
          claimable: (t.status || 'queued') === 'queued' && !t.machine,
        })),
      etaByKey,
      events: (Array.isArray(d.events) ? d.events : [])
        .slice(-8)
        .reverse()
        .map((e) => `${humanAge(e.t)} · ${e.machine || '—'} · ${e.kind || ''}${e.task ? ` · ${e.task}` : ''}${e.text ? ` · ${clip(e.text, 80)}` : ''}`),
    }
  }

  /* ───────────── Host 侧统一派工（复核报告 #6） ───────────── */
  // 原先派发和终态回写都在浏览器里：关掉页面就停、开两个页面就重复派、
  // mark 的读改写也不原子。现在 Host 自己当调度器，浏览器只负责建单和展示。

  const DISPATCH_TICK_MS = cfg.dispatchTickMs
  // v1.3.0：回写节拍也做成配置项 —— 隔离 harness 要能在几百毫秒内跑到一轮，
  // 否则 R19（跨 Host 收敛）得等 6 秒才有机会观察到是否误写。
  // v1.3.3（复核 💭）：Number(0) || 6000 会把显式的 0 换成 6 秒，改用有限性判断。
  const REMOTE_SYNC_MS = (() => {
    const n = Number(config.remoteSyncMs)
    return Number.isFinite(n) ? Math.max(200, n) : 6000
  })()
  // inFlight：当前这一轮里"已经认领、还没回绑完"的条数。暂停接口要等它归零才敢回
  // ok，否则调用方以为停了，实际还有一条在 take→dispatch 的路上（复核 #8）。
  // v1.3.6（复核 B1）：派工与同步各用一个闸门。以前共用一个 busy，语义还是「忙就丢弃」——
  // dispatchTickMs === remoteSyncMs 时两个定时器落在同一 timers phase，dispatch 在第一个 await
  // 让出时 busy 仍为 true，sync 回调直接 return，远端终态永远不回写。
  const dispatchState = { dispatching: false, syncing: false, lastError: '', dispatched: 0, synced: 0, pausedUntil: 0, inFlight: 0, lastTickAt: 0, lastSyncAt: 0, localWorkerDrained: false, localResumeTimer: null }
  // v1.3.3（复核 🟡4）：observer 每轮都 return，别每 4 秒打一行同样的日志。
  let observerRoleTraced = false
  // 复核 #7：热重载/卸载后旧实例的异步循环还会接着跑，dispose 里只清定时器不够。
  let disposed = false

  /**
   * 从板子机器快照提取 agent 通道在线模型清单（v2.9.5）。
   * 只读 caps.agentModels / caps.agentDefaultModel，绝不把 caps.models（本机探测清单）当 agent 通道清单。
   */
  function extractMachineAgentModels(m) {
    const caps = (m && m.caps && typeof m.caps === 'object') ? m.caps : null
    const rawList = caps && Array.isArray(caps.agentModels) ? caps.agentModels : []
    const models = []
    const seen = new Set()
    for (const item of rawList.slice(0, 60)) {
      let provider = ''
      let model = ''
      let name = ''
      if (typeof item === 'string') {
        const s = item.trim()
        const slash = s.indexOf('/')
        if (slash > 0) {
          provider = s.slice(0, slash).trim()
          model = s.slice(slash + 1).trim()
        } else {
          model = s
        }
        name = model
      } else if (item && typeof item === 'object') {
        provider = String(item.provider || '').trim()
        model = String(item.id || item.model || '').trim()
        name = String(item.name || model).trim()
      }
      if (!model) continue
      const key = (provider ? provider + '/' + model : model).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      models.push({ provider, model, name })
    }
    const dm = caps && caps.agentDefaultModel && typeof caps.agentDefaultModel === 'object' ? caps.agentDefaultModel : null
    const defaultModel = dm && (dm.provider || dm.model)
      ? { provider: String(dm.provider || '').trim(), model: String(dm.model || '').trim() }
      : null
    return { models, defaultModel }
  }

  /** 板子上的机器名规范化：host 统一小写，其余原样保留。 */
  function boardMachineName(name) {
    const key = String(name || '').toLowerCase()
    if (key === 'host') return 'host'
    return name
  }

  /**
   * 重派失败 / 被打回 / 已取消的任务：复制原任务的 goal、标题、机器、模式、模型与工作目录，
   * 新建一条排队任务。建单必须显式 `dispatch: 'auto'`，否则调度器不会认领（v2.3.1 B1）。
   * @param {string} taskId
   * @returns {Promise<{ok:boolean,status?:number,error?:string,task_id?:string,from?:string,machine?:string,model?:string,hint?:string}>}
   */
  async function retryBoardTask(taskId) {
    const id = String(taskId || '').trim()
    if (!id) return { ok: false, status: 400, error: 'task_id 必填' }
    const snap = await snapshot(0)
    if (!snap.ok) return { ok: false, status: 502, error: '板子不可读：' + (snap.error || '未知') }
    const list = snap.tasks || []
    const t = list.find((x) => String(x.id) === id)
    if (!t) return { ok: false, status: 404, error: '任务不存在：' + id }
    if (!['failed', 'blocked', 'superseded'].includes(String(t.status))) {
      return { ok: false, status: 409, error: '任务状态是 ' + t.status + '，只有 failed / blocked / superseded 可以重派' }
    }
    // v2.6.20：维护写动词的票据是**一次性**的（绑 payload 哈希 + 有 nonce 记录 + 短有效期），
    // 重派只会复制 goal、复制不了票据，到副机必然 maint-ticket-invalid。这里提前挡下并说清出路，
    // 别让用户等一轮轮询才发现失败。只读动词（version/status/config/logs）照旧可以重派。
    if (isMaintMode(String(t.mode || ''))) {
      let writeVerb = ''
      try {
        const obj = JSON.parse(String(t.goal || ''))
        if (obj && typeof obj === 'object') writeVerb = String(obj.verb || '')
      } catch { writeVerb = '' }
      if (writeVerb === 'upgrade' || writeVerb === 'config-set' || writeVerb === 'restart') {
        return {
          ok: false,
          status: 400,
          error: `维护写动词「${writeVerb}」的票据是一次性的，重派无法复用（票据绑 payload 哈希、有 nonce 记录、有效期很短）`,
          hint: '用 board_dispatch 重新派一次并带新签发的 ticket（scripts/maint-ticket.mjs sign --payload …）；'
            + '只读动词 version / status / config / logs 不受影响，可以直接重派。',
        }
      }
    }
    // 去重：同一个原任务已有活跃副本时不再建单。note 是板子可见的关联键（会被 _txt 裁剪）。
    const dup = list.find((x) => ['queued', 'claimed', 'running', 'stale'].includes(String(x.status))
      && String(x.note || '').trim() === '重派自 ' + id)
    if (dup) return { ok: false, status: 409, error: '这个任务已经重派过，新任务 ' + dup.id + ' 还没结束' }
    let machine = String(t.machine || '')
    if (machine) {
      const nm = await normalizeBoardMachine(machine)
      if (!nm.ok) {
        return {
          ok: false,
          status: /板子连不上/.test(String(nm.error)) ? 502 : 400,
          error: nm.error,
          hint: nm.hint,
        }
      }
      machine = nm.machine || machine
    }
    const newId = 'rt' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
    const out = await call('POST', '/api/create', {
      task_id: newId,
      goal: t.goal,
      title: t.title,
      machine,
      mode: t.mode || 'agent',
      model: t.model || '',
      workspace: t.workspace || '',
      dispatch: 'auto',
      note: '重派自 ' + id,
    })
    if (!out.ok) return { ok: false, status: Number(out.status) || 502, error: '建单失败：' + (out.error || out.status) }
    return { ok: true, task_id: newId, from: id, machine, model: t.model || '', taskStatus: 'queued' }
  }

  /**
   * v2.1.0 复审 B1：任何入口（工具、面板路由）在把 machine 写进板子之前都先归一。
   * 显示名只作查找键；认不出来的值一律失败，绝不落库 —— 否则 attach 会造出 ghost 机器，
   * 任务卡 running / 永远 queued。
   */
  async function normalizeBoardMachine(input) {
    const raw = String(input == null ? '' : input).trim()
    if (!raw) return { ok: true, machine: '' }
    const s = await snapshot(0)
    if (!s.ok) {
      return {
        ok: false,
        error: '板子连不上，无法确认机器身份：' + (s.error || '未知错误'),
        hint: '等板子恢复后重试；或改用身份主机名。',
      }
    }
    const list = Array.isArray(s.machines) ? s.machines : []
    const low = raw.toLowerCase()
    const hit = list.find((m) => String(m.id || '').toLowerCase() === low) ||
      list.find((m) => String(m.name || '').toLowerCase() === low)
    if (!hit) {
      return {
        ok: false,
        error: '板子上没有这台机器：' + raw,
        hint: '用 board_options 查可用机器；显示名只作查找键，未上报过的机器请先上报 caps。',
      }
    }
    return { ok: true, machine: String(hit.id) }
  }

  /**
   * 显示名清洗（身份键绝不经过这里）。
   * v2.1.0 复审：C0/DEL 之外还要去掉 C1、零宽、bidi 控制符 —— 它们能在面板里
   * 伪造出和另一台机器一样的外观；非字符串（对象/数字）一律当空，避免 [object Object]。
   */
  function cleanAlias(value) {
    if (typeof value !== 'string') return ''
    return value
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  const pendingAttachDir = (() => {
    const override = String(process.env.DSH_TEAM_STATE_DIR || '').trim()
    return override ? path.resolve(override) : path.join(os.homedir(), '.dsh', 'dsh-team')
  })()
  const pendingAttachKey = String(cfg.machine || os.hostname() || 'host')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .slice(0, 40)
  const INSTANCE_HOLDER = `${pendingAttachKey || 'host'}#${process.pid}-${Math.random().toString(36).slice(2, 8)}`

  // v1.3.11（复核 M4）：自动探测出来的板子地址要 pin 住（文件在状态目录，不写进 profile 配置）。
  // 要重新探测就设 DSH_TEAM_BOARD_REPIN=1 启动一次。
  function boardPinFile() {
    return path.join(pendingAttachDir, 'board-url.json')
  }
  function readBoardPin() {
    try {
      const j = JSON.parse(fs.readFileSync(boardPinFile(), 'utf8'))
      return j && typeof j.url === 'string' ? j.url.replace(/\/+$/, '') : ''
    } catch {
      return ''
    }
  }
  function writeBoardPin(url) {
    try {
      fs.mkdirSync(pendingAttachDir, { recursive: true })
      fs.writeFileSync(boardPinFile(), JSON.stringify({ url, pinnedAt: new Date().toISOString() }, null, 2))
    } catch (err) {
      trace('board pin 写入失败 ' + String((err && err.message) || err))
    }
  }

  /* ───────────── 工具 ───────────── */

  const tools = [
    {
      name: 'board_metrics',
      description: '看各机器的实时指标：内存占用、CPU、磁盘余量、运行时长。不传 machine 就全部。',
      parameters: {
        type: 'object',
        properties: { machine: { type: 'string', description: '机器名，如 worker-1；不传返回全部' } },
      },
      output: { schema: { type: 'object' }, render: null },
      execute: async (args) => {
        const s2 = await snapshot()
        if (!s2.ok) return { ok: false, error: s2.error || '板子不可达', hint: s2.hint }
        const want = args && args.machine ? String(args.machine).toLowerCase() : ''
        const rows = (s2.machines || [])
          .filter((m) => !want || String(m.id).toLowerCase() === want)
          .map((m) => ({ machine: m.id, online: !!m.online, live: m.live || null, liveAt: m.liveAt || 0 }))
        return {
          ok: true,
          machines: rows,
          summary: rows.length
            ? rows.map((r) => '· ' + r.machine + (r.live ? ' 内存 ' + r.live.memUsedGB + '/' + r.live.memTotalGB + 'G (' + r.live.memPct + '%) CPU ' + (r.live.cpuPct >= 0 ? r.live.cpuPct + '%' : '测量中') + ' 磁盘余 ' + r.live.freeDiskGB + 'G 开机 ' + r.live.uptimeH + 'h' : ' 无实时数据')).join('\n')
            : '没有匹配的机器',
        }
      },
    },
    {
      name: 'board_assess',
      description: '本机工作能力评估（R4）：测 CPU/内存/磁盘/系统/pwsh/powershell/ffmpeg/python/GPU，写身份文件并上报作业板。force=true 时无论是否评估过都重测（配置变了用它）。',
      parameters: {
        type: 'object',
        properties: {
          force: { type: 'boolean', description: '强制重新评估（默认 false：只返回当前评估状态）' },
        },
      },
      output: { schema: { type: 'object' }, render: null },
      execute: async (args) => {
        // v2.10.0（外审 P1-09）：旧判断 `!args || args.force` 在无参调用时也强制重测，
        // 与描述「默认 false：只返回当前评估状态」相反。只有显式 force === true 才重评。
        if (args && args.force === true) return await assess(true)
        const st = identityState()
        const rec = readIdentity()
        return {
          ok: true,
          machine: st.machine,
          assessed: st.assessed,
          assessedAt: st.assessedAt,
          needsAssessment: st.needsAssessment,
          caps: rec && rec.caps ? rec.caps : null,
          summary: st.assessed ? st.machine + ' 已于 ' + new Date(st.assessedAt).toLocaleString() + ' 评估过；要重测请传 force=true' : st.machine + ' 还没做过工作能力评估',
        }
      },
    },
    {
      name: 'board_options',
      description: '列可派工的机器与每台机器上报的模型清单（派工前让用户选"机器 + 模型"时先调它）。',
      parameters: {
        type: 'object',
        properties: { machine: { type: 'string', description: '只看某台机器（可选）' } },
        required: [],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const s = await snapshot(0)
        if (!s.ok) return { ok: false, error: '板子不可读：' + (s.error || '未知'), hint: s.hint }
        const want = args.machine ? String(args.machine).trim().toLowerCase() : ''
        const machines = (s.machines || [])
          .filter((m) => !want || String(m.id || '').toLowerCase() === want || String(m.name || '').toLowerCase() === want)
          .map((m) => {
            const info = extractMachineAgentModels(m)
            return {
              machine: m.id,
              name: m.name || m.id,
              online: !!m.online,
              current: String(m.current || ''),
              models: info.models,
              defaultModel: info.defaultModel,
            }
          })
        return {
          ok: true,
          machines,
          teamDefaultModel: cfg.defaultModel || '',
          warnings: [],
          hint: 'model 可写 "provider/model"、"auto"（跟随副机默认）或裸模型名；exec 模式忽略 model。',
        }
      },
    },
    {
      name: 'board_caps',
      description: '看某台电脑上报的工作能力清单（配置清单）。不传 machine 就返回全部机器。',
      parameters: {
        type: 'object',
        properties: { machine: { type: 'string', description: '机器名，如 worker-1；不传返回全部' } },
      },
      output: { schema: { type: 'object' }, render: null },
      execute: async (args) => {
        const s2 = await snapshot()
        if (!s2.ok) return { ok: false, error: s2.error || '板子不可达', hint: s2.hint }
        const want = args && args.machine ? String(args.machine).toLowerCase() : ''
        const rows = (s2.machines || [])
          .filter((m) => !want || String(m.id).toLowerCase() === want)
          .map((m) => ({
            machine: m.id,
            online: !!m.online,
            reported: !!m.caps,
            capsAt: m.capsAt || 0,
            os: m.caps ? m.caps.os : '',
            cores: m.caps ? m.caps.cores : 0,
            memGB: m.caps ? m.caps.memGB : 0,
            freeDiskGB: m.caps ? m.caps.freeDiskGB : 0,
            features: m.caps ? m.caps.features : null,
          }))
        return {
          ok: true,
          machines: rows,
          summary: rows.length
            ? rows.map((r) => '· ' + r.machine + ' ' + (r.reported ? (r.online ? '在线' : '离线') + ' ' + r.os + ' ' + r.cores + 'C/' + r.memGB + 'G' : '未上报配置')).join('\n')
            : '没有匹配的机器',
        }
      },
    },
  {
    name: 'board_dispatch',
    description:
      '派工：把一条任务排到指定副机的队列（dispatch=auto，建单入队后由各机内置 worker 认领执行）。'
      + 'dispatchAsk 打开时（默认）先返回 needSelection + 候选，需用 ask_user_question 让用户选机器与模型后带 machine/model 重调；'
      + 'model 写 "auto" 表示跟随副机默认；exec 模式忽略模型。'
      + 'maint=维护通道（v2.6.12 只读 / v2.6.20 起支持签名写动作）：只读动词 goal 写 version / status / config / logs；'
      + '写动词 goal 写 payload JSON 并另传 ticket（升级 / 改配置 / 重启），票据由 scripts/maint-ticket.mjs 签发、一次性、绑机器与 payload 哈希；'
      + '副机不 spawn 任意进程、不读任意路径 —— 它是「副机开着 worker 时仍能取回版本/生效配置/日志尾部」的唯一通道。'
      + 'exec 模式的 goal 须为 JSON（{"scriptPath":"<绝对路径.ps1>","args":[],"timeoutMs":60000}）或纯绝对 .ps1 路径，且脚本须在副机 allowlist / execAutoAllowlist 内；默认禁止内联命令（inline-command-not-allowed）。goal 不得超过 300 字符。',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', maxLength: 300, description: '任务目标（≤300 字）：agent 写任务书；exec 写 {"scriptPath":"<绝对路径.ps1>","args":[]} 或绝对 .ps1 路径；maint 写只读动词或写动词 JSON' },
        ticket: {
          type: 'string',
          description: '维护写票据（仅 mode=maint 的写动词用）：由 scripts/maint-ticket.mjs 签发的一行 base64url。'
            + '票据走板子的独立字段 maint_ticket，不占 goal 的 300 字额度；副机侧会拼回「payload + 末行 ticket=」。'
            + 'goal 写 payload JSON（单行），这里写票据本体（不含 "ticket=" 前缀）。',
        },
        machine: { type: 'string', description: '目标机器名（由 board_options 获取）；dispatchAsk 打开时必填' },
        title: { type: 'string', description: '板子上显示的短标题，省略取 goal 前 60 字' },
        mode: { type: 'string', enum: ['agent', 'exec', 'maint'], description: 'agent=副机起独立会话（默认）；exec=直接跑命令；maint=维护通道（只读动词 version/status/config/logs 直接写 goal；写动词 upgrade/config-set/restart 要 payload JSON + ticket，不执行任意命令、不需要模型）' },
        workspace: { type: 'string', description: '副机上的工作区绝对路径（可选）' },
        note: { type: 'string', description: '板子备注（可选）' },
        requires: {
          type: 'array',
          items: { type: 'string' },
          description: '能力要求（R4）：如 shell / ffmpeg / python / gpu / pwsh。只有上报了这些能力的机器才会被选中',
        },
        model: { type: 'string', description: '模型（provider/model 或裸名）；不写且该机有清单时会返回 needSelection；写 auto=跟随副机默认。exec 忽略' },
        taskKind: { type: 'string', description: '工作大类（transcode / interp / render，或 video.transcode 这类 id）；给了它和 size 才会按能力 ETA 选机' },
        size: { type: 'number', description: '任务量（帧数）；配合 taskKind 估算 ETA，缺省不参与排序' },
        dryRun: { type: 'boolean', description: '只预览选机与派发参数，不建单' },
      },
      required: ['goal'],
      additionalProperties: false,
    },
    async execute(args = {}) {
      const goal = String(args.goal || '').trim()
      if (!goal) return { ok: false, error: 'goal 必填' }
      // v1.1.3：板子那边是 goal[:300] 截断（board_server.py），exec 命令被截成半句
      // 会直接跑挂、报一串看不懂的 ParserError。宁可在这里拦下，把字数与出路讲清楚。
      if (goal.length > 300) {
        return {
          ok: false,
          error: `goal 有 ${goal.length} 字，超过板子的 300 字上限；超出的部分会被截掉，命令会变成半句`,
          hint: '把长逻辑写成共享盘上的脚本（如 DSH_SHARE_DIR\\xxx.ps1），这里只传一句调用；或者把 goal 压到 300 字以内',
        }
      }
      const s = await snapshot(200)
      if (!s.ok) return { ok: false, error: '板子不可读：' + (s.error || '未知') }

      const busy = {}
      for (const t of s.tasks) {
        if (t.status === 'running' || t.status === 'claimed') {
          const m = String(t.machine || '').toLowerCase()
          if (m) busy[m] = (busy[m] || 0) + 1
        }
      }
      const online = s.machines.filter((m) => m.online && String(m.id).toLowerCase() !== 'host')

      // v2.1.0：对话派工先让用户选机器 + 模型。工具自己弹不了卡片，就返回候选让调用方
      // 用 ask_user_question 问；后台调度器不经过这里，不会被挡住。
      // v2.1.0 复审 F1：允许传显示名，但**只把它当查找键**，落到板子上的永远是身份 id。
      // 否则改名后（或别名撞上别机身份名）任务会卡在 queued / 派错机器。
      const resolveBoardMachine = (v) => {
        const key = String(v == null ? '' : v).trim().toLowerCase()
        if (!key) return ''
        const byId = s.machines.find((m) => String(m.id || '').toLowerCase() === key)
        if (byId) return String(byId.id)
        const byName = s.machines.find((m) => String(m.name || '').toLowerCase() === key)
        return byName ? String(byName.id) : String(v).trim()
      }
      const rawMachine = resolveBoardMachine(args.machine)
      if (rawMachine && String(rawMachine).toLowerCase() === 'host') {
        const hostEntry = (s.machines || []).find((m) => String(m.id || '').toLowerCase() === 'host')
        const hostHasWorker = cfg.workerMode === 'on' || Boolean(hostEntry && hostEntry.caps && hostEntry.caps.workerMode === 'on')
        if (!hostHasWorker) {
          return { ok: false, error: 'host 是主控自己，未开启 workerMode=on，派了会永远排队', hint: '去掉 machine（自动选最闲）或选一台副机。' }
        }
      }
      const modelRaw = args.model === undefined || args.model === null ? '' : String(args.model).trim().slice(0, 160)
      const autoModel = modelRaw.toLowerCase() === 'auto'
      const modelArg = autoModel ? '' : modelRaw
      const modeRaw = String(args.mode || '').replace(/^\uFEFF/, '').trim().toLowerCase()
      const modeArg = modeRaw === 'exec' ? 'exec' : isMaintMode(modeRaw) ? 'maint' : 'agent'
      // maint 只读通道（v2.6.12）：goal 只能是那四个动词之一。校验**与副机同一份**
      // （parseMaintenanceGoal）—— 只对 verb 名做比对会让 `lines: 12.7` 这种坏 goal
      // 在本机放行、到副机才 blocked，白跑一趟（审计 P3）。
      // v2.6.20：写动词的票据走独立字段（goal 300 字上限塞不下票据），校验前先按
      // 副机 task-spec 的同款拼法拼回去，否则这里会一律判「缺票据」。
      const ticketRaw = args.ticket === undefined || args.ticket === null ? '' : String(args.ticket).trim()
      if (ticketRaw) {
        if (modeArg !== 'maint') {
          return { ok: false, error: 'ticket 只能用于 mode=maint 的任务', hint: 'agent/exec 任务不需要票据；写动作只在维护通道里支持。' }
        }
        if (!/^[A-Za-z0-9_-]{16,900}$/.test(ticketRaw)) {
          return { ok: false, error: `ticket 不是合法的 base64url 串（${ticketRaw.length} 字符）`, hint: '用 scripts/maint-ticket.mjs 的 sign 命令签发，直接取输出里的票据本体（不含 "ticket=" 前缀）。' }
        }
      }
      if (modeArg === 'maint') {
        const maintGoalText = ticketRaw
          ? String(args.goal || '').replace(/\s+$/, '') + '\nticket=' + ticketRaw
          : args.goal
        const parsed = parseMaintenanceGoal(maintGoalText)
        if (!parsed.ok) {
          return {
            ok: false,
            error: `maintenance 的 goal 不合法：${parsed.error}`,
            hint: `合法形态：${MAINTENANCE_VERBS.join(' / ')}，或 {"verb":"logs","lines":80}（lines 只收 1..200 的整数）。维护通道是只读的：只回本机版本、worker 状态、生效配置、日志尾部；不执行任何命令，也不需要模型。`,
          }
        }
      }
      const warnings = []
      // exec 的 goal 会被 remote-agent 再包进 PowerShell 脚本执行：换行、$、cmd 语法、
      // 嵌套 powershell 都可能被吃掉或解析失败（2026-11-14 远端执行器报告）。这里只告警不拦截。
      if (modeArg === 'exec') {
        const g = String(args.goal || '')
        // 推荐的写法本身就是「& 'pwsh.exe' -NoProfile -File 'x.ps1'」，不能反手警告自己。
        const safeScript = /^\s*&\s*'[^']*pwsh(?:\.exe)?'\s+-NoProfile\s+-File\s+'[^']+\.ps1'\s*$/i.test(g.trim())
        const risks = []
        if (!safeScript) {
          if (/[\r\n]/.test(g)) risks.push('换行')
          if (g.includes('$')) risks.push('$ 变量')
          if (/[&|><]/.test(g)) risks.push('& | > <')
          if (/(^|[\s;])cd\s/i.test(g)) risks.push('cd')
          if (/\b(powershell|pwsh)(\.exe)?\b/i.test(g)) risks.push('powershell/pwsh')
          if (/\b(dir|echo|if exist|copy|del|set|type)\b\s/i.test(g)) risks.push('cmd 语法')
          if (g.length > 300) risks.push('超 300 字')
        }
        if (risks.length) {
          warnings.push('exec goal 含 ' + Array.from(new Set(risks)).join('、')
            + '：远端会把 goal 包进 PowerShell 脚本执行，这些写法可能被吃掉或解析失败。'
            + '建议把逻辑写成 .ps1 放共享盘，goal 只写 & \'<pwsh 绝对路径>\' -NoProfile -File \'<脚本>\'。')
        }
      }
      // 给了具体模型 + 指定机器：先核对该机是否上报过它（与 dispatchAsk 无关，拼错不该到副机才炸）。
      if (rawMachine && modelArg && modeArg === 'agent') {
        const targetM = (s.machines || []).find((m) => String(m.id || '').trim().toLowerCase() === rawMachine.toLowerCase())
        const info = extractMachineAgentModels(targetM)
        const models = info.models.map((m) => (m.provider ? m.provider + '/' + m.model : m.model)).filter(Boolean)
        if (models.length > 0) {
          const norm = (x) => String(x || '').trim().toLowerCase()
          const inputRaw = String(modelArg || '').trim()
          const hasProv = inputRaw.includes('/')
          let hit = false
          if (hasProv) {
            // 带 provider 就必须精确匹配：`wrongprovider/qwen3:8b` 不能蹭 `local/qwen3:8b` 的清单。
            hit = models.some((v) => norm(v) === norm(inputRaw))
          } else {
            const matches = models.filter((v) => {
              const n = norm(v)
              const i = n.lastIndexOf('/')
              return (i >= 0 ? n.slice(i + 1) : n) === norm(inputRaw)
            })
            if (matches.length > 1) {
              return {
                ok: false,
                error: '模型名「' + modelArg + '」在多个 provider 下都存在',
                available: models,
                hint: '用 provider/model 指定，避免派到不支持的实现。',
              }
            }
            hit = matches.length === 1
          }
          if (!hit) {
            return {
              ok: false,
              error: '这台机器没有上报模型「' + modelArg + '」',
              available: models,
              hint: '从 available 里选一个，或写 model: "auto" 跟随副机默认。',
            }
          }
        } else {
          // 复审 F3：清单拿不到时不能装作核对过 —— 明确告警，让调用方/日志能看见。
          warnings.push('这台机器没有上报模型清单，无法核对「' + modelArg + '」；会原样发给副机。')
        }
      }
      if (cfg.dispatchAsk && !args.dryRun) {
        // 选机器不再是“可选优化”：只要走对话派工，就必须先明确机器（选了模型更必须）。
        let needMachine = !rawMachine
        let needModel = false
        let options = []
        let machineModels = []
        if (needMachine || !modelArg) {
          const modelsOf = {}
          for (const m of (s.machines || [])) {
            const id = String((m && m.id) || '').trim().toLowerCase()
            if (!id) continue
            const info = extractMachineAgentModels(m)
            modelsOf[id] = info.models.map((x) => (x.provider ? x.provider + '/' + x.model : x.model)).filter(Boolean)
          }
          options = online.map((m) => ({ machine: m.id, models: modelsOf[String(m.id).trim().toLowerCase()] || [] }))
          const anyModels = options.some((o) => o.models.length > 0)
          // 指定了机器就只看那台的清单：把“别的机器有模型”当成这台也有会误拦。
          machineModels = rawMachine ? (modelsOf[rawMachine.toLowerCase()] || []) : []
          const machineHasModels = rawMachine ? machineModels.length > 0 : anyModels
          // exec 模式跟模型无关，不要求选模型；model: "auto" 表示让副机自己选。
          needModel = modeArg === 'agent' && !modelRaw && machineHasModels
        }
        if (needMachine || needModel) {
          return {
            // v2.1.0：这不是失败，是“需要用户选一下”。用 ok:true 避免调用方按失败处理。
            ok: true,
            needSelection: true,
            error: needMachine ? '还没有决定派给哪台机器' : '这台机器上报了模型清单，但还没选模型',
            options,
            teamDefaultModel: cfg.defaultModel || '',
            warnings,
            hint: '用 ask_user_question 让用户选「机器 + 模型」，再带 machine 与 model 重调 board_dispatch；'
              + 'model 写 "auto" 表示跟随副机默认；想跳过这一步可在配置里写 dispatchAsk: false。',
          }
        }
      }

      // ── R4 能力协商：按配置清单过滤，并给出一张“能力匹配/不匹配”的方案表 ──
      const req = (Array.isArray(args.requires) ? args.requires : []).map((x) => String(x).toLowerCase()).filter(Boolean)
      const capsOf = (id) => {
        const m = s.machines.find((x) => String(x.id).toLowerCase() === String(id).toLowerCase())
        return m && m.caps && typeof m.caps === 'object' ? m.caps : null
      }
      const judge = (id) => {
        const caps = capsOf(id)
        if (!caps) return { reported: false, ok: req.length === 0, matched: [], missing: req }
        const f = caps.features && typeof caps.features === 'object' ? caps.features : {}
        const matched = []
        const missing = []
        for (const r of req) {
          if (r === 'shell') {
            if (f.shell) matched.push('shell:' + (f.pwsh || f.powershell || 'yes'))
            else missing.push('shell')
          } else if (r === 'gpu') {
            if (f.gpu) matched.push('gpu:' + String(f.gpu).slice(0, 40))
            else missing.push('gpu')
          } else if (r === 'ffmpeg') {
            if (f.ffmpeg) matched.push('ffmpeg:' + f.ffmpeg)
            else missing.push('ffmpeg')
          } else if (r === 'python') {
            if (f.python) matched.push('python:' + f.python)
            else missing.push('python')
          } else if (r === 'pwsh') {
            if (f.pwsh) matched.push('pwsh:' + f.pwsh)
            else missing.push('pwsh')
          } else {
            const v = f[r]
            if (v) matched.push(r + ':' + String(v).slice(0, 30))
            else missing.push(r)
          }
        }
        return { reported: true, ok: missing.length === 0, matched: matched, missing: missing }
      }
      const planRows = online.map((m) => {
        const j = judge(m.id)
        const caps = capsOf(m.id) || {}
        return {
          machine: m.id,
          caps: caps.os ? (caps.os + ' · ' + (caps.cores || '?') + 'C · ' + (caps.memGB || '?') + 'G') : '未上报',
          match: j.reported ? (j.ok ? '匹配' : '不匹配') : '未上报',
          matched: j.matched,
          missing: j.missing,
        }
      })
      const eligible = online.filter((m) => judge(m.id).ok)
      // v2.5.0：工作大类 → workload；有实测能力且给了 size 时按 ETA 选机。
      const kindKey = String(args.taskKind || '').trim().toLowerCase()
      const workloadId = WORKLOAD_OF_KIND.get(kindKey) || (WORKLOAD_BY_ID.has(kindKey) ? kindKey : '')
      const sizeArg = Number(args.size) || 0
      const etaOf = (id) => {
        if (!workloadId || !(sizeArg > 0)) return null
        const caps = capsOf(id)
        const list = caps && Array.isArray(caps.workloads) ? caps.workloads : []
        const w = list.find((x) => String(x && x.id) === workloadId && String(x.confidence) === 'measured')
        if (!w) return null
        // 读侧也校验：worker 自报 Infinity/1e308 或错误 unit 时不能牵引路由。
        const v = Number(w.value)
        if (!Number.isFinite(v) || v <= 0 || v > 1e6) return null
        const cat = WORKLOAD_BY_ID.get(workloadId)
        if (cat && cat.unit && w.unit && String(w.unit) !== cat.unit) return null
        return Math.round((sizeArg / v + ETA_OVERHEAD_SEC) * 10) / 10
      }
      const anyEta = workloadId && sizeArg > 0 && eligible.some((m) => Number.isFinite(etaOf(m.id)))
      let target = ''
      let reason = ''
      if (rawMachine) {
        const want = String(rawMachine).trim().toLowerCase()
        const j = judge(want)
        if (req.length && !j.ok) {
          return {
            ok: false,
            error: String(args.machine) + ' 不满足能力要求：' + (j.missing.join(',') || '未上报配置清单'),
            hint: '换一台，或先让该节点重启 DSH 让它上报配置清单（/api/caps）',
            plan: planRows,
          }
        }
        const hit = s.machines.find((m) => String(m.id).toLowerCase() === want)
        if (!hit) return { ok: false, error: '板子上没有这台机器：' + args.machine, machines: s.machines.map((m) => m.id) }
        if (!hit.online) return { ok: false, error: hit.id + ' 当前不在线', hint: '先确认它的 DSH 在跑、worker 已上线' }
        target = hit.id
        reason = '显式指定'
      } else {
        if (!online.length) return { ok: false, error: '没有在线且可派工的副机', machines: s.machines }
        if (!eligible.length) {
          return {
            ok: false,
            error: '没有满足能力要求的副机：' + req.join(', '),
            hint: '让缺能力的节点先装好工具并重启 DSH，或在面板里改派别台',
            plan: planRows,
          }
        }
        let picked = false
        if (anyEta) {
          const etas = eligible.map((m) => ({ id: m.id, eta: etaOf(m.id) })).filter((x) => Number.isFinite(x.eta))
          if (etas.length) {
            etas.sort((a, b) => a.eta - b.eta || (busy[String(a.id).toLowerCase()] || 0) - (busy[String(b.id).toLowerCase()] || 0) || String(a.id).localeCompare(String(b.id)))
            // 15% 容差：两台 ETA 接近时不换机，优先更闲的；<2s 的任务不跨机（见 v2.5 设计稿）。
            let pick = etas[0]
            const near = etas.filter((x) => x.eta <= pick.eta * 1.15)
            if (near.length > 1) {
              near.sort((a, b) => (busy[String(a.id).toLowerCase()] || 0) - (busy[String(b.id).toLowerCase()] || 0) || a.eta - b.eta || String(a.id).localeCompare(String(b.id)))
              pick = near[0]
            }
            // <2s 的任务不跨机：etaOf 已含 ETA_OVERHEAD_SEC，比较时必须扣掉它，
            // 否则阈值 2 永远不可达（旧实现是死分支）。保持 ETA 最短的机器，不再为“更闲”换机。
            if (pick.eta - ETA_OVERHEAD_SEC < 2) {
              // 不跨机 = 保持 ETA 最短的机器；上面 near-set 可能按 busy 换过，这里必须钉回去。
              pick = etas[0]
              reason = '任务计算时间 <2s，不跨机，保持 ETA 最短的 ' + pick.id + '（≈' + Math.round(pick.eta) + 's）'
            } else {
              reason = '按能力 ETA 选机：' + workloadId + ' ' + sizeArg + ' 帧 ≈ ' + Math.round(pick.eta) + 's'
            }
            target = pick.id
            picked = true
          }
        }
        if (!picked) {
          const sorted = eligible.slice().sort((a, b) => (busy[String(a.id).toLowerCase()] || 0) - (busy[String(b.id).toLowerCase()] || 0) || String(a.id).localeCompare(String(b.id)))
          target = sorted[0].id
          reason = '自动选最闲（在跑 ' + (busy[String(target).toLowerCase()] || 0) + ' 条）'
        }
      }

      // 只用毫秒时间戳后 6 位，同一毫秒派两条就撞 ID（板子对重复 id 回 409）。
      // 加 4 位随机后缀：可读性不变，碰撞概率降到可忽略。
      // 若为维护写通道并带签名票据，则沿用票据内绑定的 taskId，避免副机验票报 maint-ticket-task-mismatch。
      const ticketTaskId = modeArg === 'maint' && ticketRaw ? extractMaintTicketTaskId(ticketRaw) : ''
      const taskId = ticketTaskId || ('bd-' + Date.now().toString(36).slice(-6) + '-' + randomUUID().slice(0, 4))
      if (args.dryRun) {
        return {
          ok: true,
          dryRun: true,
          taskId: taskId,
          machine: target,
          reason: reason,
          requires: req,
          ...(workloadId ? { workload: workloadId, size: sizeArg || undefined, etaSeconds: Number.isFinite(etaOf(target)) ? etaOf(target) : undefined } : {}),
          candidates: planRows,
          ...(warnings.length ? { warnings } : {}),
          summary: '[预览] 会建单 ' + taskId + ' → ' + target + '（' + reason + '），建单入队后由各机内置 worker 认领；不写板子',
        }
      }
      // dispatch=auto：建单即入队，由 Host 侧调度器统一认领与派发（复核报告 #6）。
      // 旧的"下一步用 remote_task 真派"已废弃 —— 浏览器/对话不再持有派发权。
      const res = await call('POST', '/api/create', {
        task_id: taskId,
        goal: goal,
        machine: target,
        title: args.title || goal.slice(0, 60),
        note: args.note || '',
        dispatch: 'auto',
        mode: modeArg,
        workspace: args.workspace ? String(args.workspace) : '',
        model: modeArg === 'agent' ? modelArg : '',
        // v2.6.20：票据单独落板（goal 300 字上限塞不下票据），副机 task-spec 会拼回。
        ...(ticketRaw ? { maint_ticket: ticketRaw } : {}),
      })
      if (!res.ok) return { ok: false, error: '建单失败：' + (res.error || '未知') }
      return {
        ok: true,
        taskId: taskId,
        machine: target,
        model: modeArg === 'agent' ? (modelArg || cfg.defaultModel || '') : '',
        reason: reason,
        requires: req,
        ...(workloadId ? { workload: workloadId, size: sizeArg || undefined, etaSeconds: Number.isFinite(etaOf(target)) ? etaOf(target) : undefined } : {}),
        candidates: planRows,
        ...(warnings.length ? { warnings } : {}),
        summary: '已排入板子队列 ' + taskId + ' → ' + target + '（' + reason + '）'
          + (modeArg === 'agent' ? '，模型 ' + (modelArg || cfg.defaultModel || '副机默认') : '')
          + (modeArg === 'maint'
            ? '；目标机器上的 worker 会在下一次轮询时认领并就地采集（不起会话、不执行命令）'
            : '；目标机器的 worker 会在下一次轮询时认领并执行'),
        hint: modeArg === 'maint'
          ? 'dispatch=auto：目标机器的 worker 认领后直接回写结果。前提是那台机器的 worker 在跑（workerMode=on），否则任务会停在 queued。'
          : 'dispatch=auto：目标机器的 worker（workerMode=on）会认领、执行并直接回写终态与结果。',
      }
    },
  },
  {
    name: 'board_retry',
    description: '重派失败/被打回/已取消的任务：复制原任务的 goal、标题、机器、模式、模型与工作目录，新建一条排队任务，由调度器按原参数再次派发。执行中的任务不能重派。',
    parameters: {
      type: 'object',
      properties: { task_id: { type: 'string', description: '要重派的任务 id' } },
      required: ['task_id'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: null },
    async execute(args = {}) {
      const r = await retryBoardTask(args.task_id)
      if (!r.ok) return { ok: false, error: r.error, ...(r.hint ? { hint: r.hint } : {}) }
      return { ok: true, task_id: r.task_id, from: r.from, machine: r.machine, model: r.model, taskStatus: 'queued' }
    },
  },
  {
    name: 'board_attach',
    description: '把 remote_task 返回的远程任务号绑到板子任务上：状态转 running，租约默认 240 分钟。',
    parameters: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: '板子任务号（board_dispatch 返回的 taskId）' },
        remote_id: { type: 'string', description: 'remote_task 返回的 taskId' },
        machine: { type: 'string', description: '机器身份 id（可选，默认沿用建单时那台；显示名会自动归一）' },
        minutes: { type: 'number', description: '租约分钟数，默认 240' },
      },
      required: ['task_id', 'remote_id'],
      additionalProperties: false,
    },
    async execute(args = {}) {
      const nm = await normalizeBoardMachine(args.machine)
      if (!nm.ok) return { ok: false, error: nm.error, hint: nm.hint }
      const res = await call('POST', '/api/attach', {
        task_id: args.task_id,
        remote_id: args.remote_id,
        machine: nm.machine,
        minutes: Number(args.minutes) || 240,
      })
      if (!res.ok) return res
      return { ok: true, summary: args.task_id + ' 已绑定 ' + args.remote_id + '（running）', task_id: args.task_id, remote_id: args.remote_id }
    },
  },
    {
      name: 'board_status',
      description:
        '查看作业板总览：队列/进行/完成/打回计数、四台机器在线状态、最近事件、以及最新更新的时间。排查“任务有没有人接”时先调这个。',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      async execute() {
        const s = await snapshot(12)
        if (!s.ok) return s
        return {
          ok: true,
          summary: `待办 ${s.counts.queued} · 进行 ${s.counts.running} · 完成 ${s.counts.done} · 打回 ${s.counts.bad} · 状态更新于 ${s.updatedText}`,
          counts: s.counts,
          machines: s.machines,
          activeTasks: s.tasks.filter((t) => !TERMINAL.has(t.status)).slice(0, 10),
          recentTasks: s.tasks.slice(0, 6),
          events: s.events,
          hint: s.updatedAgeSec != null && s.updatedAgeSec > 1800 ? '板子状态文件超过 30 分钟没写，可能没人动过板，也可能是守护进程没在跑' : undefined,
        }
      },
    },
    {
      name: 'board_list',
      description: '列作业板任务，可按状态或机器过滤。返回紧凑列表（id/标题/状态/机器/进度/备注）。',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'queued / claimed / running / done / blocked / failed / superseded；留空为全部' },
          machine: { type: 'string', description: 'host / worker-1 / worker-3 / worker-2；留空不过滤' },
          limit: { type: 'number', description: '最多返回几条，默认 30' },
        },
        required: [],
        additionalProperties: false,
      },
      async execute(args = {}) {
        // limit=0 = 取全量：先过滤再切，否则 >200 条时 done/superseded 会被切掉、total 也封顶（复核报告 #12）
        const s = await snapshot(0)
        if (!s.ok) return s
        let list = s.tasks
        if (args.status) list = list.filter((t) => t.status === args.status)
        if (args.machine) list = list.filter((t) => (t.machine || '').toLowerCase() === String(args.machine).toLowerCase())
        const limit = Math.min(500, Math.max(1, Number(args.limit) || 30))
        return { ok: true, total: list.length, tasks: list.slice(0, limit) }
      },
    },
    {
      name: 'board_claim',
      description: '认领一个待办任务（把任务挂到本机名下）。认领成功后要定期 board_beat 续租，否则租约会过期。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务 id' },
          note: { type: 'string', description: '认领备注（可选）' },
          minutes: { type: 'number', description: '租约分钟数，默认沿用板子默认值' },
        },
        required: ['task_id'],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const body = { task_id: args.task_id, machine: cfg.machine, holder: INSTANCE_HOLDER, agent: 'dsh-board' }
        if (args.note) body.note = args.note
        if (args.minutes) body.minutes = Number(args.minutes)
        const res = await call('POST', '/api/claim', body)
        return res.ok ? { ok: true, task_id: args.task_id, machine: cfg.machine, note: clip(args.note || '', 120) } : res
      },
    },
    {
      name: 'board_beat',
      description: '给认领中的任务续租（心跳），顺带更新进度备注。长任务每隔几分钟调一次。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务 id' },
          minutes: { type: 'number', description: '再续几分钟' },
          note: { type: 'string', description: '进度备注' },
        },
        required: ['task_id'],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const body = { task_id: args.task_id, machine: cfg.machine, holder: INSTANCE_HOLDER }
        if (args.minutes) body.minutes = Number(args.minutes)
        if (args.note) body.note = args.note
        const res = await call('POST', '/api/beat', body)
        return res.ok ? { ok: true, task_id: args.task_id, note: clip(args.note || '', 120) } : res
      },
    },
    {
      name: 'board_done',
      description: '交付任务：把任务标记完成，可附产物路径（artifact）与备注。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务 id' },
          artifact: { type: 'string', description: '产物路径或标识（可选）' },
          note: { type: 'string', description: '交付说明（可选）' },
        },
        required: ['task_id'],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const body = { task_id: args.task_id, machine: cfg.machine, status: 'done', holder: INSTANCE_HOLDER }
        if (args.artifact) body.artifact = args.artifact
        if (args.note) body.note = args.note
        const res = await call('POST', '/api/release', body)
        return res.ok ? { ok: true, task_id: args.task_id, status: 'done', artifact: clip(args.artifact || '', 120) } : res
      },
    },
    {
      name: 'board_fail',
      description: '打回或标记失败：任务交不出去时用（status=blocked 表示卡住待处理，failed 表示失败），务必写清原因。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务 id' },
          note: { type: 'string', description: '为什么交不出去（必填）' },
          status: { type: 'string', description: 'blocked（默认）或 failed' },
        },
        required: ['task_id', 'note'],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const status = args.status === 'failed' ? 'failed' : 'blocked'
        const body = { task_id: args.task_id, machine: cfg.machine, status, note: args.note, holder: INSTANCE_HOLDER }
        const res = await call('POST', '/api/release', body)
        return res.ok ? { ok: true, task_id: args.task_id, status } : res
      },
    },
    {
      name: 'board_say',
      description: '往作业板事件流里发一条播报（给人看的短消息）。',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '要播报的内容' } },
        required: ['text'],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const res = await call('POST', '/api/say', { machine: cfg.machine, text: args.text })
        return res.ok ? { ok: true, text: clip(args.text, 200) } : res
      },
    },
  ]

  let toolCount = 0

  // 工具结果渲染契约：DSH 只接受「内容块数组」（[{ type: 'text', text }]）。
  // 直接返回裸字符串数组时，DeepSeek Messages 适配器取到的块类型是 undefined，
  // 会抛 UNSUPPORTED_CONTENT（"cannot represent user/tool-result content undefined"），
  // 而该工具结果已经写进会话历史，于是此后每一轮请求都失败（会话被毒化）。
  const toTextBlocks = (lines) =>
    (Array.isArray(lines) ? lines : [lines]).map((text) => ({ type: 'text', text: String(text ?? '') }))

  const renderLines = (name, value) => {
    try {
      if (value === undefined || value === null) return ['（无返回）']
      if (typeof value === 'string') return [value]
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (value.ok === false) return [`${name} 失败：${value.error || value.message || '未知错误'}`]
        if (typeof value.summary === 'string') return [value.summary]
        if (Array.isArray(value.tasks)) {
          return value.tasks.slice(0, 12).map((x) => `· ${x.id || '?'} ${x.status || '?'} ${x.machine || ''}`.trim())
        }
      }
      return [JSON.stringify(value).slice(0, 400)]
    } catch (err) {
      return [`${name} 返回渲染失败：${(err && err.message) || err}`]
    }
  }
  // 逐个注册、逐个兜底：一个工具的参数格式不被接受，不该连累其它工具和面板路由。
  for (const t of tools) {
    try {
      disposers.push(
        ctx.tools.register({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
          // DSH 要求 output 必须带 { schema, render }：render 决定工具结果在对话里
          // 怎么显示。返回值必须是内容块数组（[{ type: 'text', text }]），
          // 裸字符串数组会被适配器判成非法内容块（见上方 toTextBlocks 的说明）。
          output: {
            schema: { type: 'object', properties: {}, additionalProperties: true },
            render: (_args, value) => toTextBlocks(renderLines(t.name, value)),
          },
          // DSH 会校验返回值必须是无损 JSON（undefined / NaN / 类实例都会被判非法）。
          // 这里统一过一次 JSON 往返：undefined 键被丢掉，其余都是纯数据。
          execute: async (args) => {
            const out = await t.execute(args)
            if (out === undefined) return null
            try {
              return JSON.parse(JSON.stringify(out))
            } catch {
              return { ok: false, error: '工具返回值不是合法 JSON' }
            }
          },
        }),
      )
      toolCount++
    } catch (err) {
      trace(`tool FAILED ${t.name}: ${(err && err.message) || err}`)
    }
  }
  trace(`tools registered ${toolCount}`)

  // ── 关键：把同一批工具注册进「每个 agent 自己的层」─────────────────────────
  // 实测现象：只注册到全局层时，会话/子代理里调用 sh_run、board_status 一律报
  // `unknown tool`（工具名单里根本没有它们），而 dsh-ffmpeg 等同样用
  // ctx.tools.register 的插件却是可见的。DSH 的模型可见工具面按 agent 的 layer
  // 解析（own layer 覆盖同名全局项），所以这里在每个 agent 创建时再注册一遍。
  const registerBoardToolsOn = (targetCtx, label) => {
    if (!targetCtx || !targetCtx.tools || typeof targetCtx.tools.register !== 'function') return 0
    let n = 0
    for (const t of tools) {
      try {
        const dispose = targetCtx.tools.register({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
          output: {
            schema: { type: 'object', properties: {}, additionalProperties: true },
            render: (_args, value) => toTextBlocks(renderLines(t.name, value)),
          },
          execute: async (args) => {
            const out = await t.execute(args)
            if (out === undefined) return null
            try {
              return JSON.parse(JSON.stringify(out))
            } catch {
              return { ok: false, error: '工具返回值不是合法 JSON' }
            }
          },
        })
        if (typeof dispose === 'function') disposers.push(dispose)
        n++
      } catch (err) {
        trace(`tool FAILED ${label}/${t.name}: ${(err && err.message) || err}`)
      }
    }
    trace(`tools registered ${n} (${label})`)
    return n
  }

  const portedAgents = new Set()
  // #13：ctx.on 的返回值要留着，否则插件重载时订阅会叠加、成对泄漏。
  let agentUnsub = null
  // v2.9.2（R1/R9）：doctor 与状态要能看出监听到底挂在哪一层。
  let agentListenerCtx = 'none'
  let agentListenerError = ''
  const shellOpts = {
    // 之前这里读的是 cfg 上不存在的键，赋值成 undefined，registerShellTools
    // 再去兜默认值 —— 正好兜成「不限根目录」。现在 cfg 里有这三个键。
    allowedRoots: cfg.allowedRoots,
    allowAllRoots: cfg.allowAllRoots,
    envPassthrough: cfg.envPassthrough,
    timeoutMs: cfg.shellTimeoutMs,
    maxOutputBytes: cfg.maxOutputBytes,
  }
  const registerAgentShellTools = (actx, id, opts = {}) => {
    // worker-* 会话在 worker 半边 restrict 成功后才补只读 shell；即使 restrict 的
    // deny 列表将来漏项，这里也绝不注册 sh_run / sh_write（纵深防御）。
    const readOnly = opts.readOnly === true
    const target = readOnly
      ? {
          tools: {
            register(def) {
              if (def && (def.name === 'sh_run' || def.name === 'sh_write')) return () => {}
              return actx.tools.register(def)
            },
          },
        }
      : actx
    try {
      registerShellTools(target, shellOpts)
      trace(`agent shell tools registered (${readOnly ? 2 : 4}) for ${id}`)
    } catch (err) {
      trace('agent shell tools FAILED for ' + id + ': ' + ((err && err.message) || err))
    }
  }
  try {
    // v2.9.1（DSH 0.3.0 兼容）：agent/created 自 0.3.0 起按 agent 作用域派发，插件 ctx
    // 与 agent 载体是兄弟，收不到该事件。v2.9.2 起统一交给 lib/event-ctx.js：
    // 优先 root，root 读取/`.on` 抛错时回退插件 ctx 并留可见的 trace（R9）。
    const bound = subscribeEvent(
      ctx,
      'agent/created',
      (event) => {
        try {
          const agent = event && event.agent
          const id = agent && agent.id
          const sid = (agent && agent.session && agent.session.id)
            || (event && event.session && event.session.id)
            || (event && event.sessionId)
            || ''
          const key = id || sid
          if (!key || portedAgents.has(key)) return
          const actx = agent && agent.ctx
          if (!actx || !actx.tools) {
            trace('agent/created fired but no agent.ctx tools id=' + key)
            return
          }
          portedAgents.add(key)
          // v2.8.0（FIX-13）：会话集合封顶 —— agent/created 每个会话一条，长跑 Host 只增不减。
          if (portedAgents.size > 2000) {
            const oldest = portedAgents.values().next().value
            if (oldest !== undefined) portedAgents.delete(oldest)
          }
          registerBoardToolsOn(actx, 'agent:' + key)
          if (/^worker-/.test(String(id || '')) || /^worker-/.test(String(sid))) {
            // 纵深防御（R1）：worker 会话先不拿 sh_*；等 worker 半边 restrict 成功后再补
            // sh_read / sh_list。restrict 永远不成功时这里什么都不会注册。
            onAgentRestricted(actx, () => registerAgentShellTools(actx, key, { readOnly: true }))
            trace('agent shell tools deferred for worker session ' + key)
          } else {
            registerAgentShellTools(actx, key)
          }
        } catch (err) {
          trace('agent/created hook FAILED: ' + ((err && err.message) || err))
        }
      },
      { trace },
    )
    agentUnsub = bound.unsub
    agentListenerCtx = bound.kind
    agentListenerError = bound.error
    if (bound.kind === 'root') trace('agent/created listener bound on root ctx')
    else trace('agent/created listener bound on ' + bound.kind + ' ctx' + (bound.error ? '：' + bound.error : ''))
    trace('agent/created 订阅完成')
  } catch (err) {
    agentListenerError = (err && err.message) || String(err)
    trace('agent/created 订阅失败: ' + agentListenerError)
  }

  /* ───────────── GUI 路由（面板跑在浏览器里） ───────────── */

  const readJson = (req) =>
    new Promise((resolve) => {
      let size = 0
      let settled = false
      const done = (v) => {
        if (settled) return
        settled = true
        resolve(v)
      }
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        if (size > 64 * 1024) {
          req.destroy()
          done(null)
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        if (!text) return done({})
        try {
          done(JSON.parse(text))
        } catch {
          done(null)
        }
      })
      req.on('error', () => done(null))
      req.on('aborted', () => done(null))
      req.on('close', () => done(null))
    })

  const send = (res, status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(payload))
  }

  // v1.4.0：热重载时旧实例的路由可能还没回收。以前第一条撞名就把整个插件 rollback，
  // 结果是「工具没了、面板没了、调度器半死」，只能整机重启。现在逐条降级：
  // 撞 duplicate 的只跳过并记下来（doctor 红条会指出来），其余照常装载。
  const degradedRoutes = []
  let capsProbeTask = null
  let capsProbeResult = { at: 0, caps: null }

// ── v2.5.0 工作大类（能力路由的最小目录） ─────────────────────────────
// 首版只开放 video.transcode / video.interp / video.render 三类的探测；
// 其余五类先在目录里占位（enabled:false），v2.5.1 接探测脚本后再开。
const WORKLOAD_CATALOG = [
  { id: 'video.transcode', name: '视频转码 / 压制', unit: 'fps', enabled: true, estSec: 20, workload: { width: 1920, height: 1080, fpsIn: 30, secondsIn: 10 } },
  { id: 'video.interp', name: '视频补帧', unit: 'fps', enabled: true, estSec: 60, workload: { width: 1920, height: 1080, fpsIn: 30, fpsOut: 48, secondsIn: 2 } },
  { id: 'video.render', name: '合成 / 渲染', unit: 'fps', enabled: true, estSec: 30, workload: { width: 1920, height: 1080, frames: 240 } },
  { id: 'image.generate', name: '图像生成', unit: 'img/min', enabled: false, estSec: 60 },
  { id: 'audio.tts', name: '语音合成', unit: 'char/s', enabled: false, estSec: 30 },
  { id: 'llm.text', name: '文本 / 代码对话', unit: 'tok/s', enabled: false, estSec: 60 },
  { id: 'llm.vision', name: '视觉理解', unit: 'img/min', enabled: false, estSec: 60 },
  { id: 'io.copy', name: '数据搬运 / 磁盘', unit: 'MB/s', enabled: false, estSec: 30 },
]
const WORKLOAD_BY_ID = new Map(WORKLOAD_CATALOG.map((w) => [w.id, w]))
const WORKLOAD_OF_KIND = new Map([['transcode', 'video.transcode'], ['interp', 'video.interp'], ['interpolation', 'video.interp'], ['render', 'video.render']])
// 预计耗时里的固定开销（启动 ffmpeg / 建任务 / 收尾）；v2.5.0 先固定，后续可进配置。
const ETA_OVERHEAD_SEC = 8
function cleanWorkload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = String(raw.id || '').trim()
  const cat = WORKLOAD_BY_ID.get(id)
  if (!cat) return null
  if (typeof raw.value !== 'number' || !Number.isFinite(raw.value) || raw.value <= 0 || raw.value > 1e6) return null
  const value = raw.value
  const samples = typeof raw.samples === 'number' ? Math.max(1, Math.min(50, Math.round(raw.samples))) : 1
  const conf = ['measured', 'inferred', 'declared'].includes(String(raw.confidence)) ? String(raw.confidence) : 'inferred'
  const wl = {}
  if (raw.workload && typeof raw.workload === 'object' && !Array.isArray(raw.workload)) {
    for (const k of ['width', 'height', 'fpsIn', 'fpsOut', 'frames', 'secondsIn', 'codec', 'kind', 'streams']) {
      const v = raw.workload[k]
      if (v === undefined || v === null) continue
      wl[k] = typeof v === 'number' ? v : String(v).slice(0, 40)
    }
  }
  let at = Number(raw.measuredAt) || Date.parse(String(raw.measuredAt || '')) || 0
  if (!Number.isFinite(at) || at <= 0 || at >= 8.64e15) at = 0
  const out = {
    id, unit: String(raw.unit || cat.unit).slice(0, 16), value: Math.round(value * 100) / 100,
    samples, confidence: conf, workload: wl,
    measuredAt: at > 0 ? new Date(at).toISOString() : new Date().toISOString(),
    benchVersion: Math.max(1, Math.round(Number(raw.benchVersion) || 1)),
  }
  // v2.5.2：并发吞吐。单流 value 用于单个任务，aggregate 用于批处理/并行拆分估 wall。
  const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi) ? Math.round(v * 100) / 100 : undefined
  const agg = num(raw.aggregate, 0.01, 1e6)
  const per = num(raw.perStream, 0.01, 1e6)
  const maxS = num(raw.maxStreams, 2, 64)
  // 交叉一致性：每流不可能大于合计；合计不可能超过 单流 × 路数（留 5% 抖动）。
  // 今天只影响面板，v2.5.3 起 aggregate 会参与批处理 ETA，脏数据必须先挡在写入边界。
  const consistent = agg !== undefined && maxS !== undefined &&
    agg <= value * Math.round(maxS) * 1.05 &&
    (per === undefined || per <= agg * 1.01)
  if (consistent) {
    out.aggregate = agg
    if (per !== undefined) out.perStream = per
    out.maxStreams = Math.round(maxS)
  }
  return out
}
function mergeWorkloads(prev, next) {
  const out = new Map()
  for (const one of (Array.isArray(prev) ? prev : [])) {
    const c = cleanWorkload(one)
    if (c) out.set(c.id, c)
  }
  for (const one of (Array.isArray(next) ? next : [])) {
    const c = cleanWorkload(one)
    if (c) out.set(c.id, c)
  }
  return Array.from(out.values()).slice(-16)
}
let workloadProbeBusy = ''

// v2.5.3 稳定性：只收聚合计数，不接收事件正文/路径/用户名。
function cleanStability(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!raw.events || typeof raw.events !== 'object' || Array.isArray(raw.events)) return null
  const n = (v, hi = 1e5) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(hi, Math.round(v)) : 0)
  const ev = raw.events && typeof raw.events === 'object' && !Array.isArray(raw.events) ? raw.events : {}
  const events = {
    kernelPower: n(ev.kernelPower), kernelPower7: n(ev.kernelPower7),
    bugcheck: n(ev.bugcheck), bugcheck7: n(ev.bugcheck7),
    unexpectedShutdown: n(ev.unexpectedShutdown),
    whea: n(ev.whea), whea7: n(ev.whea7),
    tdr: n(ev.tdr), tdr7: n(ev.tdr7),
    nvlddmkm: n(ev.nvlddmkm), disk: n(ev.disk), ntfs: n(ev.ntfs),
    appCrash: n(ev.appCrash), serviceCrash: n(ev.serviceCrash), thermal: n(ev.thermal),
  }
  const level = ['good', 'watch', 'risky', 'unknown'].includes(String(raw.level)) ? String(raw.level) : 'good'
  const gpu = raw.gpu && typeof raw.gpu === 'object' && !Array.isArray(raw.gpu) ? raw.gpu : {}
  let lastBurnIn = null
  const cleanReason = (x) => String(x || '')
    .replace(/[A-Za-z]:[\\/][^\s"']*/g, '<path>')
    .replace(/(?:Users|home)[\\/][^\s"']*/gi, '<user>')
    .slice(0, 40)
  const lb = raw.evidence && raw.evidence.lastBurnIn
  if (lb && typeof lb === 'object' && !Array.isArray(lb)) {
    const at = Number(lb.at) || Date.parse(String(lb.at || '')) || 0
    lastBurnIn = {
      at: at > 0 && at < 8.64e15 ? new Date(at).toISOString() : null,
      mode: ['quick', 'standard', 'deep'].includes(String(lb.mode)) ? String(lb.mode) : '',
      ok: lb.ok === true,
      maxTempC: typeof lb.maxTempC === 'number' && Number.isFinite(lb.maxTempC) ? Math.round(lb.maxTempC) : null,
      driftPct: typeof lb.driftPct === 'number' && Number.isFinite(lb.driftPct) ? Math.round(lb.driftPct * 10) / 10 : null,
      reasons: Array.isArray(lb.reasons) ? lb.reasons.slice(0, 6).map(cleanReason) : [],
    }
  }
  return {
    windowDays: Math.max(1, Math.min(90, Math.round(Number(raw.windowDays) || 30))),
    events, level,
    readFailed: raw.readFailed === true,
    confidence: ['measured', 'inferred'].includes(String(raw.confidence)) ? String(raw.confidence) : 'inferred',
    uptimeHours: typeof raw.uptimeHours === 'number' && Number.isFinite(raw.uptimeHours) && raw.uptimeHours >= 0 ? Math.round(raw.uptimeHours * 10) / 10 : null,
    pendingReboot: raw.pendingReboot === true,
    gpu: {
      name: String(gpu.name || '').slice(0, 80),
      driver: String(gpu.driver || '').slice(0, 40),
      tempC: typeof gpu.tempC === 'number' && Number.isFinite(gpu.tempC) && gpu.tempC >= 0 && gpu.tempC <= 150 ? Math.round(gpu.tempC) : null,
    },
    detectedAt: (() => {
      const at = Number(raw.detectedAt) || Date.parse(String(raw.detectedAt || '')) || 0
      return at > 0 && at < 8.64e15 ? new Date(at).toISOString() : new Date().toISOString()
    })(),
    ...(lastBurnIn ? { evidence: { lastBurnIn } } : {}),
  }
}

// 等级只由事件计数决定（与 probe-stability.ps1 同口径），避免旧卡/新卡级别的语义漂移。
function stabilityLevelOf(events, readFailed) {
  const ev = events || {}
  const pos = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  if (readFailed) return 'unknown'
  if (pos(ev.tdr7) > 0 || pos(ev.whea7) > 0 || pos(ev.bugcheck7) > 0 || pos(ev.kernelPower) >= 2 || pos(ev.disk) > 0 || pos(ev.ntfs) > 0) return 'risky'
  if (pos(ev.kernelPower) === 1 || pos(ev.unexpectedShutdown) > 0 || pos(ev.appCrash) > 5 || pos(ev.serviceCrash) > 5) return 'watch'
  return 'good'
}

// 面板“保存能力卡”回传的是探测快照（不含压测证据）；必须与旧卡合并，
// 否则一次保存就会把 lastBurnIn 抹掉，或把没带的历史事件清零。
function mergeStability(prev, next) {
  if (!prev) return next || null
  if (!next) return prev
  const events = {}
  for (const k of new Set([...Object.keys(prev.events || {}), ...Object.keys(next.events || {})])) {
    events[k] = Math.max(Number((prev.events || {})[k]) || 0, Number((next.events || {})[k]) || 0)
  }
  const readFailed = next && next.confidence === 'measured' ? next.readFailed === true : !!(prev.readFailed || (next && next.readFailed))
  const a = prev.evidence && prev.evidence.lastBurnIn
  const b = next.evidence && next.evidence.lastBurnIn
  let lastBurnIn = a || null
  if (b) {
    if (!lastBurnIn) lastBurnIn = b
    else if ((Date.parse(b.at || '') || 0) >= (Date.parse(lastBurnIn.at || '') || 0)) lastBurnIn = b
  }
  const out = Object.assign({}, next, {
    events,
    readFailed,
    level: stabilityLevelOf(events, readFailed),
    confidence: readFailed ? 'inferred' : (next.confidence || prev.confidence || 'inferred'),
  })
  if (lastBurnIn) out.evidence = { lastBurnIn }
  return out
}
async function probeStability() {
  const script = path.join(PKG_DIR, 'scripts', 'probe-stability.ps1')
  if (!fs.existsSync(script)) return null
  const r = await execFileP(PWSH_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
    timeout: 20000, windowsHide: true, cwd: PKG_DIR, encoding: 'utf8', maxBuffer: 1024 * 1024,
  })
  const line = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop()
  if (!line) return null
  return cleanStability(JSON.parse(line))
}

// v2.5.3：可选压测。用 spawn 保留 pid，超时/取消都能杀掉整棵进程树（ffmpeg 孙进程）。
let stressJob = null
const STRESS_LIMIT_SEC = { quick: 240, standard: 720, deep: 3700 }

function runStress(mode) {
  return new Promise((resolve) => {
    const script = path.join(PKG_DIR, 'scripts', 'stress-test.ps1')
    if (!fs.existsSync(script)) return resolve({ ok: false, error: 'stress script missing' })
    const child = spawn(PWSH_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Mode', mode], {
      windowsHide: true, cwd: PKG_DIR, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    let done = false
    let settled = false
    const limit = (STRESS_LIMIT_SEC[mode] || 720) * 1000
    const killTree = () => {
      // 先按进程树 taskkill /F /T 再兜底 SIGKILL，避免先杀父进程破坏树关系导致孙进程残留。
      const pid = child && child.pid
      if (!pid) { try { child.kill('SIGKILL') } catch { /* 已退出 */ } return }
      let killed = false
      const fallback = () => {
        if (killed) return
        killed = true
        try { child.kill('SIGKILL') } catch { /* 已退出 */ }
      }
      const tkTimer = setTimeout(fallback, 3000)
      tkTimer.unref?.()
      try {
        execFile(
          path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/F', '/T', '/PID', String(pid)],
          { windowsHide: true },
          () => { clearTimeout(tkTimer); fallback() },
        )
      } catch {
        clearTimeout(tkTimer)
        fallback()
      }
    }
    const timer = setTimeout(() => { if (!done) killTree() }, limit)
    timer.unref?.()
    // 兜底：进程被驱动挂死、close 永不触发时，也必须让 stressJob 释放，不能永久 409。
    const hard = setTimeout(() => {
      if (!done) killTree()
      finish({ ok: false, error: 'stress-timeout', result: null })
    }, limit + 20000)
    hard.unref?.()
    function finish(v) {
      if (settled) return
      settled = true
      done = true
      clearTimeout(timer)
      clearTimeout(hard)
      if (stressJob && stressJob.cancelTimer) {
        clearTimeout(stressJob.cancelTimer)
        stressJob.cancelTimer = null
      }
      // 取消是“用户中断”，不是“压测失败”：把标记带出 Promise，路由才能回 200 + cancelled。
      if (stressJob && stressJob.cancelled) v = Object.assign({}, v, { cancelled: true })
      resolve(v)
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d; if (out.length > 4 * 1024 * 1024) out = out.slice(-2 * 1024 * 1024) })
    child.stderr.on('data', (d) => { err += d; if (err.length > 1024 * 1024) err = err.slice(-512 * 1024) })
    child.on('close', (code) => {
      const line = out.trim().split(/\r?\n/).filter(Boolean).pop()
      let result = null
      try { result = line ? JSON.parse(line) : null } catch { result = null }
      // stderr 可能带脚本路径/用户名：500 响应只回常量，别把原始文本透给面板。
      if (!result && err) trace('stress stderr: ' + clip(err, 120).replace(/[A-Za-z]:\\[^\r\n"']*/g, '<path>'))
      finish({ ok: !!(result && result.ok === true), code, result, error: result ? undefined : 'stress-failed' })
    })
    child.on('error', () => finish({ ok: false, error: 'stress-failed' }))
    stressJob = { mode, pid: child.pid, startedAt: Date.now(), child, kill: killTree, cancelled: false, cancelTimer: null, settle: (v) => finish(v || { ok: false, error: 'stress-failed' }) }
  })
}

  // v2.6.26：主控签名密钥（写通道信任锚）。缺省 ~/.dsh/maint/maint-key.json，
  // 可用 worker.maintAuthKeyFile 或 DSH_MAINT_KEY_FILE 覆盖；只在只读路由被访问时惰性生成。
  const maintKeyFileDefault = path.join(os.homedir(), '.dsh', 'maint', 'maint-key.json')
  function ensureMaintKeyPair() {
    const file = String((cfg && cfg.maintAuthKeyFile) || process.env.DSH_MAINT_KEY_FILE || maintKeyFileDefault).trim() || maintKeyFileDefault
    // v2.7.20：读取/生成策略下沉到 lib/worker/maint-key-store.js —— 两种历史格式都认，
    // 文件存在但不可用时只报错、绝不覆盖（旧实现在这里静默轮换过主机私钥，见 2026-11-24 事故）。
    return ensureMaintKeyPairAt({ file })
  }

  // v2.7.18/19：主机侧「点一下升级/重启副机」——宿主签一次性票据，投 maint 任务到板子。
  // 注意：JS 单引号字符串里反斜杠是转义符，Windows 路径必须写双反斜杠或正斜杠，否则 \云→云。
  // v2.7.25（安全审计 BLOCKER-3）：这里以前写死了作者的共享盘路径，等于把「安装更新」
  // 绑到一台机器上；没配 maintenancePkgDir 时必须显式报错，而不是静默读私盘。
  // v2.8.0（FIX-03）：只保留调试用环境变量（DSH_MAINT_SHARE_DEFAULT），默认仍为空；
  // 每个失败分支都带 hint，面板据此告诉用户下一步做什么。
  function signMaintTicketB64({ machine, verb, payloadText, taskId }) {
    const k = ensureMaintKeyPair()
    if (!k.ok) throw new Error('maint-key-failed: ' + String(k.error || ''))
    // v2.7.20：两种历史 key 格式都支持（host: publicKey/privateKey；CLI: publicKeyB64/privateKeyB64）。
    const key = loadMaintPrivateKey(k.file)
    const now = Date.now()
    const fields = {
      v: 1,
      taskId: String(taskId || ('maint-' + now.toString(36) + '-' + randomBytes(3).toString('hex'))),
      machine: String(machine || '').trim().toLowerCase(),
      verb: String(verb || ''),
      payloadHash: createHash('sha256').update(payloadText, 'utf8').digest('hex'),
      notBefore: now - 60000,
      notAfter: now + 900000,
      nonce: randomBytes(12).toString('base64url'),
    }
    return { taskId: fields.taskId, ticketB64: Buffer.from(JSON.stringify(signTicket(fields, key)), 'utf8').toString('base64url') }
  }
  async function postBoardCreate(body) {
    if (!String((cfg && cfg.boardUrl) || '').trim()) throw new Error('boardUrl 为空（本机是 owner 但没有板子地址）')
    // v2.7.25（安全审计 BLOCKER-4）：统一走 call() —— 自带 redirect:'error'、超时和
    // readTextCapped。以前的裸 fetch 会跟随 302 把 x-board-token 带去新 origin，且没有
    // 超时/响应上限（一个卡住的板子能把主控路由挂死）。
    const r = await call('POST', '/api/create', body)
    if (!r.ok) throw new Error('板子拒绝（' + (r.status || 0) + '）：' + String(r.error || '').slice(0, 200))
    return r.data && typeof r.data === 'object' ? r.data : {}
  }
  async function dispatchMaint(machineRaw, verb, payloadObj, title) {
    const machine = String(machineRaw || '').trim().toLowerCase()
    if (!machine) return { ok: false, error: 'machine-required' }
    if (machine === String((cfg && cfg.machine) || '').toLowerCase()) return { ok: false, error: 'machine-is-self', message: '不能对本机派维护任务', hint: '请在本机终端执行 worker_control action=approve，或将任务派给副机' }
    const payloadText = JSON.stringify(payloadObj)
    let signed = null
    try { signed = signMaintTicketB64({ machine, verb, payloadText }) } catch (e) {
      return { ok: false, error: 'sign-failed', message: String((e && e.message) || e) }
    }
    try {
      const data = await postBoardCreate({
        task_id: signed.taskId, goal: payloadText, machine, title: String(title || '').slice(0, 80),
        note: '按面板请求派发', mode: 'maint', dispatch: 'auto', maint_ticket: signed.ticketB64,
      })
      return { ok: true, taskId: signed.taskId, board: data }
    } catch (e) {
      return { ok: false, error: 'board-failed', message: String((e && e.message) || e) }
    }
  }
  // v2.7.21：派发后「自证」——不再只报 spawn 成功，而是回查任务终态 + 实例号/版本，
  // 把「真重启 / 未生效」写进回执。用户 2026-11-24 反馈：旧实现只回「已排入」，
  // 而 helper 在旧版本里静默失败 ⇒ 面板显示成功、进程其实没换（假重启）。
  const NODE_TASK_TERMINAL = new Set(['done', 'blocked', 'failed', 'superseded'])
  function nodeOneLine(s, max) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
    return t.length > max ? t.slice(0, max) + '…' : t
  }
  function nodeParseNote(note) {
    return parseNodeNote(note)
  }
  async function readBoardSnapshot(opts) {
    if (!String((cfg && cfg.boardUrl) || '').trim()) throw new Error('boardUrl 为空')
    // 同一个 call()：redirect:'error' + 超时 + 响应上限（审计 BLOCKER-4）。
    const r = await call('GET', '/api/board', undefined, opts)
    if (!r.ok) throw new Error('board ' + (r.status || 0))
    return r.data
  }
  async function waitBoardTask(taskId, timeoutMs) {
    const t0 = Date.now()
    const deadline = t0 + Math.max(1000, timeoutMs || 15000)
    while (Date.now() < deadline) {
      const remain = Math.max(500, deadline - Date.now())
      try {
        // v2.8.0（FIX-07）：单次请求不能超过总 deadline —— 否则最后一次快照会
        // 独自跑满 8s 默认超时，把 25s 的等待拖成 33s。
        const snap = await readBoardSnapshot({ timeoutMs: Math.min(remain, 8000) })
        const t = snap && snap.tasks && snap.tasks[String(taskId)]
        if (t && NODE_TASK_TERMINAL.has(String(t.status || ''))) return t
      } catch { /* 板子抖动：继续等 */ }
      const nap = Math.min(1200, Math.max(0, deadline - Date.now()))
      if (nap > 0) await new Promise((r) => setTimeout(r, nap))
    }
    return null
  }
  // 读动词不需要票据；每次探测用唯一 task_id，等它 done 后从 note 里取 inst/plugin。
  async function probeNodeVersion(machineRaw, timeoutMs) {
    const machine = String(machineRaw || '').trim().toLowerCase()
    const tid = 'probe-ui-' + Date.now().toString(36) + '-' + randomBytes(2).toString('hex')
    try {
      await postBoardCreate({
        task_id: tid, goal: JSON.stringify({ verb: 'version' }), machine,
        title: '面板版本探测', note: '节点操作自证', mode: 'maint', dispatch: 'auto',
      })
    } catch (e) {
      return { ok: false, error: 'probe-failed', message: String((e && e.message) || e) }
    }
    const t = await waitBoardTask(tid, timeoutMs || 12000)
    const parsed = nodeParseNote(t && t.note)
    return { ok: !!t && String(t.status) === 'done', status: (t && t.status) || 'timeout', machine, ...parsed, note: (t && t.note) || '' }
  }
  // v2.8.0（FIX-02）：重启/升级自证抽成显式状态机（lib/node-ops.js）。
  // 旧实现是「后台 while + Map」——功能等价但没法单测，也没有 opId 给面板引用；
  // 现在面板拿到 opId 后 GET /api/board/ui/node-op?opId= 按 3s 推进，
  // 结论只有 verified / pending-restart / failed（最长 8 分钟）。
  const watchKey = (m) => String(m || '').trim().toLowerCase()
  let nodeOps = null
  function nodeOpsStore() {
    if (!nodeOps) {
      nodeOps = createNodeOpStore({
        probe: (machine, timeoutMs) => probeNodeVersion(machine, timeoutMs),
        waitTask: (taskId, timeoutMs) => waitBoardTask(taskId, timeoutMs),
      })
    }
    return nodeOps
  }
  let capsProbeFailedAt = 0
  // v2.6.29（U-3）：面板的 dryRun 预览。写动词模块是可选交付（A2 未装上时文件不存在），
  // 面板不能因为缺模块就整页报错，所以这里懒加载；加载失败一律按 maint-write-disabled 回。
  // profileDir 与副机 worker 的推导同源（lib/worker/index.js），保证预览读的是同一份
  // cordis.patch.yml —— 否则预览结果会与实际派工写盘的位置对不上。
  let diffVerbs = null
  let diffVerbsTried = false
  async function getDiffVerbs() {
    if (diffVerbsTried) return diffVerbs
    diffVerbsTried = true
    try {
      const mod = await import('./worker/maint-verbs.js')
      if (typeof mod.createMaintVerbs !== 'function') return null
      const derivedProfileDir = path.basename(path.dirname(path.dirname(PKG_DIR))) === 'node_modules'
        ? path.dirname(path.dirname(path.dirname(PKG_DIR)))
        : path.dirname(path.dirname(PKG_DIR))
      const profileDir = String(config.profileDir || process.env.DSH_PROFILE_DIR || derivedProfileDir || '').trim()
      diffVerbs = mod.createMaintVerbs({ config: { profileDir } })
    } catch {
      diffVerbs = null
    }
    return diffVerbs
  }

  const routes = [
    {
      // 只读：把本机签名公钥给出去，供副机安装器一次性信任（公钥公开无害；私钥不出本机）。
      path: '/api/board/ui/maint-key',
      handler: async (req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'method', message: '只支持 GET' })
        const k = ensureMaintKeyPair()
        if (!k.ok) return send(res, 500, { ok: false, error: 'maint-key-failed', message: '维护公钥不可用' })
        return send(res, 200, { ok: true, publicKey: k.publicKey, fingerprint: k.fingerprint, keyFile: path.basename(k.file), created: k.created })
      },
    },
    {
      // R-01（2.8.24，P1）：每进程 UI 会话令牌的引导端点（仅 loopback、GET、无 CORS 头）。
      // 同源面板加载后取一次即带上；写请求必须携带。剩余风险：本机任意进程也能读此端点，
      // 这是「无宿主注入点」下的已知降级（见 operator-playbook），peer 回环已挡远端。
      // 安全修复（P2）：令牌下发仅限「本机回环 peer」。此前只要 Host 为回环或被 uiAllowedHosts
      //   放行就下发 token —— 一旦放开内网访问（uiAllowedHosts 命中内网 Host），内网客户端也能
      //   GET 到该令牌，即可伪造写请求。现改为按**请求 peer**判定：仅当 peer 为本机回环
      //   （127.0.0.1 / ::1 / ::ffff:127.0.0.1 / 无 socket 的进程内直调）才返回 token；
      //   非回环 peer 一律不返回令牌（回 ok:false），即便其 Host 被 uiAllowedHosts 放行也拿不到
      //   token。本机面板（回环）不受影响，仍能正常拿到令牌。
      path: '/api/board/ui/session',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'GET') {
          return send(res, 405, { ok: false, error: 'method', message: '只支持 GET' })
        }
        // 与 uiGuard / `/api/board/ui/pair` 保持同一套 peer 判定口径；无 socket 视为回环，
        // 避免误杀进程内直调（测试/内部复用）。
        const ra = req && req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : ''
        const peerLoop = !ra || ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1'
        if (!peerLoop) {
          // 非回环 peer：不返回令牌（不泄 token）。返回 ok:false 便于客户端识别为“拿不到会话”。
          return send(res, 200, { ok: false, error: 'forbidden', why: 'loopback-only', hint: 'UI 会话令牌仅限本机回环获取' })
        }
        return send(res, 200, { ok: true, token: UI_SESSION_TOKEN })
      },
    },
    {
      // 只读：给面板一台副机的「本地应急命令」（启动 / 看日志 / 回滚）。
      // 这些命令要在**那台机器**的登录桌面里跑，宿主只能生成文本，不能代跑。
      path: '/api/board/ui/emergency-commands',
      handler: async (req, res) => {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'method', message: '只支持 GET' })
        let machine = ''
        let profile = 'desktop'
        try {
          const u = new URL(String(req.url || ''), 'http://127.0.0.1')
          machine = String(u.searchParams.get('machine') || '').trim()
          profile = String(u.searchParams.get('profile') || 'desktop').trim() || 'desktop'
        } catch { /* 保持默认 */ }
        if (!machine) return send(res, 400, { ok: false, error: 'machine-required', message: '缺少 machine 参数' })
        // 回显与命令生成复用同一净化规则：防止把带换行的原始 machine 回给面板
        machine = sanitizeMachineName(machine)
        // v2.10.0（外审 P0-04）：profile 同样白名单化后再拼进 PowerShell 路径与回显
        profile = sanitizeProfileName(profile)
        return send(res, 200, { ok: true, machine, profile, commands: getEmergencyCommands(machine, profile) })
      },
    },
    {      // v1.4.0：把"跑起来之后没人看着"变成面板上的一条红条。
      // 只读，不修任何东西；error 会挡住"一切正常"的错觉，warn 只提示。
      path: '/api/board/ui/doctor',
      handler: async (req, res) => {
        if (soloReady) {
          try {
            await soloReady
          } catch {
            /* 启动失败已 trace；下面按无 token 报错 */
          }
        }
        const checks = []
        const add = (id, level, message, hint) => checks.push({ id, level, message, hint: hint || '' })
        // 本地同步任务计划查询设为 1.2s 上限，且缓存 20s，避免频繁同步 execFileSync 阻塞事件循环。
        const nowMs = Date.now()
        if (!doctorRescueCache.value || nowMs - doctorRescueCache.at >= 20000) {
          doctorRescueCache.value = buildRescueTaskCheck({
            exec: (taskName) => defaultExec(taskName, 1200),
          })
          doctorRescueCache.at = nowMs
        }
        const rescueTaskCheck = doctorRescueCache.value
        add(rescueTaskCheck.id, rescueTaskCheck.level, rescueTaskCheck.message, rescueTaskCheck.hint)
        // v2.8.0（A3）：混合树（装了一半）在 doctor 里显式报红 —— 以前只有启动日志一行 warn。
        const manifestCheck = buildManifestCheck({ dir: PKG_DIR, fsImpl: fs, version: PLUGIN_VERSION })
        add(manifestCheck.id, manifestCheck.level, manifestCheck.message, manifestCheck.hint)
        // v2.9.2（R9）：agent/created 监听目标必须可诊断 —— root 缺失或 `.on` 抛错时
        // 会静默退到插件 ctx，0.3.0 下新会话就看不到 board_*/sh_* 工具。
        add(
          'agent-listener',
          agentListenerCtx === 'root' ? 'info' : 'warn',
          agentListenerCtx === 'root'
            ? 'agent/created 监听已挂根上下文（0.3.0 作用域派发下覆盖所有 agent）'
            : `agent/created 监听落在 ${agentListenerCtx} ctx；0.3.0 下新会话可能拿不到 board_*/sh_* 工具`
              + (agentListenerError ? `（${agentListenerError}）` : ''),
          '检查 Cordis 版本与 Symbol.for(\'cordis.root\')；worker-* 会话会因 restrict 无法确认而停止认领（lib/event-ctx.js）',
        )
        if (!cfg.token && !soloBoard) {
          add('config-token', 'error', '没有配置板子 token',
            '在 profile 的 team 块补 token；若刚被别的插件重写，从 cordis-patch-good-*.yml 取回那两块')
        }
        if (soloBoard) {
          add('solo', 'info', '本机板子已启动：' + soloBoard.url + '（仅本机可访问）',
            '要接入团队：在配置里填主机的 boardUrl 和 token 后重启；solo 状态在 ' + TEAM_STATE_DIR)
        }
        if (!cfg.machine) add('config-machine', 'info', 'machine 为空，按主机名自动映射', '')
        if (cfgFromSaved.size) {
          add('config-saved', 'info',
            '配置兜底自本地存档：' + [...cfgFromSaved].join(','),
            'profile 的 team 块又缺了这几项；存档在 ' + TEAM_CONFIG_FILE)
        }
        // v2.7.0（S-5）：agent 闸门的两个「放宽项」是设计选择，不改行为，只在 doctor 里提示。
        // allowedPresets 为空＝不限制 preset；matchAll=true＝放行一切 agent 任务。
        const workerCfg = cfg.workerConfig || {}
        const agentToolsRaw = (workerCfg.agentTools && typeof workerCfg.agentTools === 'object' && !Array.isArray(workerCfg.agentTools))
          ? workerCfg.agentTools
          : (config.agentTools && typeof config.agentTools === 'object' && !Array.isArray(config.agentTools) ? config.agentTools : {})
        const hasExplicitAllowed = Array.isArray(agentToolsRaw.allowedPresets) && agentToolsRaw.allowedPresets.filter(Boolean).length > 0
        const allowedPresets = hasExplicitAllowed
          ? Array.from(new Set(agentToolsRaw.allowedPresets.map((p) => String(p).trim()).filter(Boolean)))
          : ['standard']
        if (!hasExplicitAllowed) {
          add('agent-preset-default', 'info',
            'allowedPresets 未配置，已按 [standard] 执行',
            '如需使用其它 preset，请在 worker.agentTools.allowedPresets 显式配置')
        }
        const agentEnabled = Boolean(
          workerCfg.agentEnabled !== undefined ? workerCfg.agentEnabled : config.agentEnabled,
        )
        if (agentEnabled) {
          const rawPreset = String(
            workerCfg.agentPreset !== undefined ? workerCfg.agentPreset : (config.agentPreset ?? ''),
          ).trim()
          const curPreset = (!hasExplicitAllowed && rawPreset.toLowerCase() === 'default') ? 'standard' : rawPreset
          if (curPreset && !allowedPresets.some((p) => p.toLowerCase() === curPreset.toLowerCase())) {
            add(
              'preset-not-allowlisted',
              'error',
              `worker.agentPreset (${curPreset}) 不在 allowedPresets 白名单 [${allowedPresets.join(', ')}] 内`,
              '把 worker.agentPreset 改成 allowedPresets 之一，或把该 preset 加进 worker.agentTools.allowedPresets',
            )
          }
        }
        const allowRaw = Array.isArray(workerCfg.agentAllowlist)
          ? workerCfg.agentAllowlist
          : (Array.isArray(config.agentAllowlist) ? config.agentAllowlist : [])
        const matchAllIds = allowRaw
          .filter((x) => x && typeof x === 'object' && !Array.isArray(x) && x.matchAll === true)
          .map((x) => String(x.id || '(无 id)'))
        if (matchAllIds.length) {
          add('gate-match-all', 'warn',
            'worker.agentAllowlist 有 matchAll=true（' + matchAllIds.join(', ') + '）：放行所有 agent 任务，建议只在受控机器使用',
            '改用 titlePrefix / modelPrefix / goalPrefix 精确匹配')
        }
        let snap = null
        try {
          snap = await snapshot(0)
        } catch (e) {
          add('board', 'error', '读板子异常：' + String((e && e.message) || e), '检查板子进程和防火墙')
        }
        if (snap && !snap.ok) {
          add('board', 'error', '板子连不上：' + String(snap.error || ''),
            String(snap.hint || '启动板子：pwsh scripts/install-board.ps1'))
        }
        if (snap && snap.ok) {
          const machines = Array.isArray(snap.machines) ? snap.machines : []
          const online = machines.filter((m) => m && m.online)
          if (!online.length) {
            // 首装/solo 尚未接入副机时降级为 info，避免开屏红条误导新手以为插件故障；
            // 已有注册机器但全部离线时仍按 error 提示。
            const workersLevel = (soloBoard || !machines.length) ? 'info' : 'error'
            const workersHint = (soloBoard || !machines.length)
              ? '想让本机接单请设 workerMode: on；多机场景在副机安装本插件并配 boardUrl / machine / token'
              : '请检查副机 DSH 是否在线，并确认 remoteSyncMs 与网络连接'
            add('workers', workersLevel, '板子上没有任何机器在线', workersHint)
          }
          else if (online.length < machines.length) add('workers', 'info', online.length + '/' + machines.length + ' 台在线', '')
          // v2.10.4（Issue #10-2 · 异构设备混跑）：旧 Worker 不上报 protocol（按 0）→ 板端只做
          // holder-scoped 兼容、没有 lease_epoch fencing 保护。绝不能让用户误以为「在线即受保护」：
          // doctor 明确点名每一台未上报 fencing 能力的在线 Worker，并给出滚动升级顺序。
          const legacyWorkers = machines.filter((m) => m && m.online && m.caps
            && String(m.caps.workerMode || '').trim().toLowerCase() === 'on'
            && !(Number(m.caps.protocol) >= 2 && m.caps.fencing === true))
          if (legacyWorkers.length) {
            add(
              'worker-legacy-protocol',
              'warn',
              `旧协议 Worker（未上报 fencing 能力，不具备 lease_epoch 保护）：${legacyWorkers.map((m) => m.name || m.id).join('、')}`,
              '滚动升级：先逐台升级副机 Worker 到本版本并重启 DSH，确认 doctor 不再报旧协议；全部升级后再切严格模式'
                + '（solo 板在配置设 allowLegacyWorkers: false 或 minWorkerProtocol: 2；独立板设 GP_BOARD_ALLOW_LEGACY_WORKERS=0 或 GP_BOARD_MIN_WORKER_PROTOCOL=2）',
            )
          }
          if (snap.updatedAgeSec != null && snap.updatedAgeSec > 120) {
            add('board-stale', 'warn', '板子 ' + snap.updatedAgeSec + 's 没有更新', '检查板子进程是否卡住')
          }
          if (!soloBoard) {
            try {
              const healthRes = await call('GET', '/api/health')
              if (healthRes && healthRes.ok && healthRes.data && healthRes.data.legacyAppTokensActive === true) {
                add(
                  'legacy-app-tokens-deprecated',
                  'warn',
                  '板子启用了已弃用（deprecated）的静态派生应用令牌（GP_BOARD_LEGACY_APP_TOKENS=1）',
                  '请改用 /api/pair 签发的每设备随机令牌（可单设备 /api/revoke 吊销），并移除 GP_BOARD_LEGACY_APP_TOKENS',
                )
              }
            } catch {
              /* 忽略 health 探测异常，不阻断其它自检项 */
            }
          }
        }
        if (degradedRoutes.length) {
          add('routes', 'error', degradedRoutes.length + ' 条 UI 路由被上一个实例占着（本次降级加载）',
            '面板可能仍由旧实例应答；重启 DSH 才能彻底恢复：' + degradedRoutes.slice(0, 3).join(', '))
        }
        if (dispatchState.pausedUntil > Date.now()) {
          add('dispatch-paused', 'warn', '调度器被面板暂停到 ' + new Date(dispatchState.pausedUntil).toLocaleTimeString(), '')
        }
        if (dispatchState.lastError) {
          add('dispatch-error', 'warn', '上一轮调度报错：' + clip(dispatchState.lastError, 160), '')
        }
        // v2.7.4：维护写通道没开 ⇒ 远程 upgrade / config-set 一律 maint-write-disabled。
        // 真机踩过：副机装完 2.7.3 后配置被回滚到更早的 .bak，写通道悄悄关掉，
        // 只有等用户某天点「升级」才会失败。这里提前在面板上报出来，并带上实际 profile 路径
        // （多 profile 的机器最容易「改了一份、加载另一份」）。
        try {
          if (cfg.maintenanceEnabled !== false && cfg.maintenanceWriteEnabled !== true) {
            let profilePath = ''
            try {
              profilePath = path.join(resolveProfileDir(config), 'cordis.patch.yml')
            } catch {
              profilePath = ''
            }
            add('maint-write-off', 'warn', '维护写通道未开：远程升级 / config-set 会被拒（maint-write-disabled）',
              '在副机跑 scripts/enable-maint-write.ps1 -PublicKey <主控公钥> 后重启 DSH' +
              (profilePath ? '；本机加载的配置：' + profilePath : ''))
          }
        } catch {
          /* 只读探测，失败不报 */
        }
        if (cfg.maintenancePkgDir && cfg.allowUntrustedPackages !== true
          && (!cfg.trustedPackages || typeof cfg.trustedPackages !== 'object' || !Object.keys(cfg.trustedPackages).length)) {
          add(
            'pkg-trust-unset',
            'warn',
            '配置了维护包目录但没有 trustedPackages 白名单：远程升级会被拒（pkg-trust-unset）',
            '在 worker: 块加 trustedPackages: {"<版本>":"<sha256>"}；生成：Get-FileHash <tgz> -Algorithm SHA256（或显式开启 allowUntrustedPackages: true，不推荐）',
          )
        }
        const diskVersion = readPluginVersion()
        if (diskVersion && diskVersion !== PLUGIN_VERSION) {
          add('version-skew', 'warn', '运行 v' + PLUGIN_VERSION + '，磁盘已安装 v' + diskVersion,
            '重启 DSH 后新版本才会生效（面板、评估、移除等改动都在新版本里）')
        }
        // v2.7.0（W4）：配置/版本改过但没重启。两件事分开看：
        //   · 版本：version-skew 已经报过「运行 vs 磁盘」就不再重复，这里只补
        //     「package.json 与运行中 VERSION（lib/worker/version.js）不一致」；
        //   · 配置：cordis.patch.yml 的 mtime 晚于本进程启动时间 ⇒ 宿主读的还是启动时那份。
        // 1 秒余量：避免把「刚启动就写完 patch」的正常情况误报进来。
        const startedAt = Date.now() - Math.round(process.uptime() * 1000)
        if (!checks.some((c) => c.id === 'version-skew') && diskVersion && WORKER_VERSION && diskVersion !== WORKER_VERSION) {
          add('config-restart-pending', 'warn', '运行 v' + WORKER_VERSION + '，package.json 是 v' + diskVersion,
            '重启 DSH 后以磁盘版本为准')
        }
        try {
          const patchFile = path.join(resolveProfileDir(config), 'cordis.patch.yml')
          const st = fs.statSync(patchFile)
          if (st.mtimeMs > startedAt + 1000) {
            add('config-restart-pending', 'warn',
              '配置在 DSH 启动后改过（cordis.patch.yml ' + new Date(st.mtimeMs).toLocaleString() + '）：面板/工具可能还是旧配置',
              '重启 DSH 后新配置才生效')
          }
        } catch {
          /* 没有 patch 文件（手工部署 / 非 profile 目录）不报 */
        }
        const up = await latestReleaseVersion()
        if (up.latest && versionNewer(up.latest, PLUGIN_VERSION)) {
          add('update', 'info', '有新版本 v' + up.latest + '（当前 v' + PLUGIN_VERSION + '）',
            '在插件市场（或从 GitHub Releases 下载离线包）升级后重启 DSH')
        }
        const bad = checks.filter((c) => c.level === 'error').length
        const lanForDoctor = listLanAddresses()
        const pairingInfo = soloBoard
          ? {
              available: false,
              reason: 'solo-board',
              hint: '当前为 solo 本机板（127.0.0.1），不支持手机扫码接入；请先配置主机局域网板子与 admin token',
            }
          : !cfg.token
            ? {
                available: false,
                reason: 'no-admin-token',
                hint: '未配置 admin token，无法生成手机配对码',
              }
            : !lanForDoctor.length
              ? {
                  available: false,
                  reason: 'no-lan-address',
                  hint: '未检测到可用局域网 IPv4 地址（已过滤回环与虚拟网卡），无法生成手机可访问的二维码',
                }
              : {
                  available: true,
                  reason: '',
                  hint: '',
                }
        send(res, 200, {
          ok: bad === 0,
          version: PLUGIN_VERSION,
          installedVersion: diskVersion,
          latestVersion: up.latest || '',
          updateError: up.error || '',
          updateAvailable: !!up.latest && versionNewer(up.latest, PLUGIN_VERSION),
          // 旧 owner/observer 调度角色已随 Host 自动派工移除（Issue #10-2）；调度固定为各机 Worker 认领。
          role: 'worker-pull',
          machine: cfg.machine,
          board: snap && snap.ok ? sanitizeUrl(snap.board) : sanitizeUrl(cfg.boardUrl || ''),
          configSource: cfgFromSaved.size ? 'saved' : 'patch',
          solo: !!soloBoard,
          pairing: pairingInfo,
          checks,
          checkedAt: Date.now(),
        })
      },
    },
    {
      // v2.5.0：工作大类目录（GET）与可选探测（POST）。首版只开放视频三类。
      path: '/api/board/ui/workload-catalog',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'GET') {
          return send(res, 405, { ok: false, error: 'method not allowed' })
        }
        send(res, 200, {
          ok: true,
          catalog: WORKLOAD_CATALOG,
          note: 'v2.5.0 只开放视频三类探测；其余类别在 v2.5.1 接入。',
        })
      },
    },
    {
      path: '/api/board/ui/workload-probe',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: 'method not allowed' })
        }
        if (process.platform !== 'win32') {
          return send(res, 400, { ok: false, error: '能力探测目前只支持 Windows 主机' })
        }
        try {
          const body = await readJson(req)
          const id = String((body && body.workload) || '').trim()
          const cat = WORKLOAD_BY_ID.get(id)
          if (!cat || !cat.enabled) {
            return send(res, 400, { ok: false, error: '这个工作大类还没有开放探测', enabled: WORKLOAD_CATALOG.filter((w) => w.enabled).map((w) => w.id) })
          }
          if (workloadProbeBusy) {
            return send(res, 409, { ok: false, error: '已经有一项探测在跑：' + workloadProbeBusy, running: workloadProbeBusy })
          }
          const myMachine = String(cfg.machine || '').trim()
          if (!myMachine) return send(res, 400, { ok: false, error: '本机 machine 未配置，无法写能力卡' })
          workloadProbeBusy = id
          const startedAt = Date.now()
          try {
            const run = await runWorkloadProbe(id)
            if (run.timedOut) {
              return send(res, 504, { ok: false, error: '探测超时（已终止 ffmpeg 进程树）', workload: id, elapsedMs: Date.now() - startedAt })
            }
            let parsed = null
            let probeErr = String((run && (run.error || run.stderr)) || '').trim().slice(0, 300)
            // 脚本约定“先输出 JSON 再 exit 1”，所以失败时也要从 stdout 里把 JSON 捞回来，
            // 否则 ffmpeg 未找到这类可读错误会被子进程失败信息盖掉。
            const lines = String((run && run.stdout) || '').trim().split(/\r?\n/).filter(Boolean)
            const raw = lines[lines.length - 1] || ''
            if (raw) { try { parsed = JSON.parse(raw) } catch {} }
            if (!parsed || parsed.ok !== true) {
              return send(res, 500, { ok: false, error: String((parsed && parsed.error) || probeErr || '探测失败').slice(0, 300), workload: id, elapsedMs: Date.now() - startedAt })
            }
            const workload = cleanWorkload(parsed)
            if (!workload) return send(res, 500, { ok: false, error: '探测结果无法解析', raw: String(JSON.stringify(parsed)).slice(0, 300) })
            let prevCaps = null
            let prevKnown = false
            try {
              const sn = await snapshot(0)
              if (!sn || !sn.ok) throw new Error('snapshot-failed')
              const me = myMachine.toLowerCase()
              const all = Object.values((sn && sn.machines) || {})
              const mine = all.find((m) => String((m && m.id) || '').toLowerCase() === me) ||
                all.find((m) => String((m && m.caps && m.caps.identity && m.caps.identity.machine) || '').toLowerCase() === me)
              prevCaps = (mine && mine.caps && typeof mine.caps === 'object') ? mine.caps : null
              prevKnown = true
            } catch (e) {
              trace('workload-probe 读旧卡失败：' + String((e && e.message) || e).slice(0, 300))
            }
            // 读不到旧卡就不写：板子对 caps 是浅合并，发一条只有 workloads 的卡会整体覆盖 identity/其它类。
            if (!prevKnown) {
              return send(res, 503, { ok: false, error: '本机能力卡暂时读不到，未写入；稍后重试', workload, elapsedMs: Date.now() - startedAt })
            }
            const caps = Object.assign({}, prevCaps || {}, {
              schema: 2.1,
              identity: Object.assign({}, (prevCaps && prevCaps.identity) || {}, { machine: myMachine }),
              workloads: mergeWorkloads(prevCaps && prevCaps.workloads, [workload]),
              capsAt: Date.now(),
              capsSource: 'probe',
            })
            // 板子 do_caps 是浅合并：不发 models 就完整保留旧模型清单。
            // 之前把 models 一起发再按 7KB 从尾部删，会在满卡机器上静默丢模型。
            delete caps.models
            if (Buffer.byteLength(JSON.stringify(caps), 'utf8') > 7000) {
              return send(res, 413, { ok: false, error: '能力卡超过板子预算（7KB），探测结果未写入', workload: id })
            }
            const out = await call('POST', '/api/caps', { machine: myMachine, caps })
            if (!out.ok) return send(res, 502, { ok: false, error: String(out.error || '板子写入失败'), workload })
            return send(res, 200, { ok: true, workload, saved: true, machine: myMachine, elapsedMs: Date.now() - startedAt })
          } finally {
            workloadProbeBusy = ''
          }
        } catch (err) {
          send(res, 500, { ok: false, error: String((err && err.message) || err).slice(0, 300) })
        }
      },
    },
    {
      path: '/api/board/ui/stress-test',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: 'method not allowed' })
        }
        if (process.platform !== 'win32') return send(res, 400, { ok: false, error: '压测目前只支持 Windows' })
        let body = {}
        try { body = await readJson(req) } catch { return send(res, 400, { ok: false, error: 'invalid json' }) }
        const mode = ['quick', 'standard', 'deep'].includes(String(body && body.mode)) ? String(body.mode) : ''
        if (!mode) return send(res, 400, { ok: false, error: 'mode 必须是 quick / standard / deep' })
        if (stressJob) {
          return send(res, 409, { ok: false, error: '已有压测在跑', mode: stressJob.mode, startedAt: stressJob.startedAt })
        }
        try {
          const r = await runStress(mode)
          const result = r.result || null
          const cancelled = !!(r && r.cancelled)
          let saved = false
          // 把这次压测作为 evidence.lastBurnIn 写回能力卡；不动历史事件计数与等级（等级由事件决定）。
          if (result && !cancelled && !result.error) {
            try {
              const sn = await snapshot(0)
              const me = String(cfg.machine).toLowerCase()
              const all = Object.values((sn && sn.machines) || {})
              const mine = all.find((m) => String((m && m.id) || '').toLowerCase() === me) ||
                all.find((m) => String((m && m.caps && m.caps.identity && m.caps.identity.machine) || '').toLowerCase() === me)
              let st = cleanStability(mine && mine.caps && mine.caps.stability)
              if (!st) { try { st = await probeStability() } catch { st = null } }
              if (st) {
                // 隐私硬约束：脚本异常文本可能带临时目录/用户名，写卡前必须和 cleanStability 同款裁剪。
                const safeReason = (x) => clip(String(x || '')
                  .replace(/[A-Za-z]:\\[^\s"']*/g, '<path>')
                  .replace(/\b(?:Users|home)\\[^\s"']*/gi, '<user>'), 40)
                st.evidence = Object.assign({}, st.evidence || {}, {
                  lastBurnIn: {
                    at: new Date().toISOString(),
                    mode,
                    ok: result.ok === true,
                    maxTempC: result.maxTempC == null ? null : (Number.isFinite(Number(result.maxTempC)) ? Math.round(Number(result.maxTempC)) : null),
                    driftPct: Number.isFinite(Number(result.driftPct)) ? Math.round(Number(result.driftPct) * 10) / 10 : null,
                    reasons: (Array.isArray(result.reasons) ? result.reasons : []).slice(0, 6).map(safeReason),
                  },
                })
                const w = await call('POST', '/api/caps', { machine: cfg.machine, caps: { stability: st } })
                saved = !!(w && w.ok)
              }
            } catch (e) {
              trace('stress evidence save failed: ' + clip(String((e && e.message) || e), 200))
            }
          }
          const ok = cancelled ? true : !!r.ok
          send(res, ok ? 200 : 500, { ok, cancelled, mode, result, saved, ...(r.error ? { error: r.error } : {}), ...(result && result.error ? { error: String(result.error) } : {}) })
        } catch (e) {
          trace('stress route failed: ' + clip(String((e && e.message) || e).replace(/[A-Za-z]:\\[^\r\n"']*/g, '<path>'), 160))
          send(res, 500, { ok: false, error: 'stress-failed' })
        } finally {
          stressJob = null
        }
      },
    },
    {
      path: '/api/board/ui/stress-cancel',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: 'method not allowed' })
        }
        if (!stressJob) return send(res, 409, { ok: false, error: '没有正在跑的压测' })
        const job = stressJob
        job.cancelled = true
        try { job.kill() } catch { /* 已退出 */ }
        // kill 也可能失败（驱动挂死）；10 秒后直接结算，别让面板等满 deep 档的硬超时。
        if (job.cancelTimer) clearTimeout(job.cancelTimer)
        job.cancelTimer = setTimeout(() => {
          job.cancelTimer = null
          try { job.kill() } catch { /* 已退出 */ }
          try { if (job.settle) job.settle({ ok: false, error: 'cancelled' }) } catch { /* 已结算 */ }
        }, 10000)
        job.cancelTimer.unref?.()
        send(res, 200, { ok: true, cancelled: true, mode: job.mode, pid: job.pid })
      },
    },
    {
      // v2.4.0：能力卡自检。只在本机跑只读探测脚本，结果原样返回；不直接写板子。
      // 强制 POST（否则任意网页可用 <img> GET 触发本机 pwsh 进程）；60 秒缓存 + 单飞。
      path: '/api/board/ui/caps-probe',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: 'method not allowed' })
        }
        if (process.platform !== 'win32') {
          return send(res, 400, { ok: false, error: '能力自检目前只支持 Windows' })
        }
        try {
          if (!capsProbeResult.caps && capsProbeFailedAt && Date.now() - capsProbeFailedAt < 10 * 1000) {
            return send(res, 500, { ok: false, error: '能力自检刚刚失败，请 10 秒后重试' })
          }
          if (capsProbeResult.caps && Date.now() - capsProbeResult.at < 60 * 1000) {
            return send(res, 200, { ok: true, machine: cfg.machine, caps: capsProbeResult.caps, cached: true })
          }
          if (!capsProbeTask) {
            const script = path.join(PKG_DIR, 'scripts', 'probe-caps.ps1')
            if (!fs.existsSync(script)) return send(res, 404, { ok: false, error: 'probe script missing' })
            capsProbeTask = execFileP(PWSH_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
              timeout: 45000,
              windowsHide: true,
              cwd: PKG_DIR,
              encoding: 'utf8',
              maxBuffer: 2 * 1024 * 1024,
            }).then(async (r) => {
              const caps = JSON.parse(String(r.stdout || '').trim())
              // v2.5.3：自检时顺带收稳定性摘要（只读、约 2 秒）；失败不影响能力探测。
              try {
                const st = await probeStability()
                if (st) caps.stability = st
              } catch (e) {
                trace('stability probe failed: ' + clip(String((e && (e.stderr || e.message)) || e), 200))
              }
              // 重测时只保留用户已填的标签，硬件/模型清单与 source/location 都用本次实测。
              try {
                const snap = await snapshot(0)
                // P2-3：先按机器 id 精确匹配；identity.machine 是自报字段，只在本机卡缺失时兜底，
                // 且不能命中别人（否则重测会读到别人的标签）。
                const me = String(cfg.machine).toLowerCase()
                const all = Object.values((snap && snap.machines) || {})
                const mine = all.find((m) => String((m && m.id) || '').toLowerCase() === me) ||
                  all.find((m) => String((m && m.caps && m.caps.identity && m.caps.identity.machine) || '').toLowerCase() === me)
                const oldModels = (mine && mine.caps && Array.isArray(mine.caps.models)) ? mine.caps.models : []
                const byId = Object.create(null)
                for (const om of oldModels) {
                  const k = String((om && (om.id || om.model)) || '').toLowerCase()
                  const pv = String((om && om.provider) || '').toLowerCase()
                  if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue
                  byId[k] = om
                  // 有 provider 时也建 “provider/id” 键，避免同名模型跨 provider 取到别人的标签。
                  if (pv) byId[pv + '/' + k] = om
                }
                caps.models = (caps.models || []).map((mm) => {
                  const kk = String((mm && (mm.id || mm.model)) || '').toLowerCase()
                  const pv = String((mm && mm.provider) || '').toLowerCase()
                  const bad = !kk || kk === '__proto__' || kk === 'constructor' || kk === 'prototype'
                  const hit = bad ? null :
                    (pv && Object.prototype.hasOwnProperty.call(byId, pv + '/' + kk) ? byId[pv + '/' + kk] : null) ||
                    (Object.prototype.hasOwnProperty.call(byId, kk) ? byId[kk] : null)
                  if (!hit) return mm
                  // 只保留用户填过的标签与 provider；source/location 用本次探测值（旧值会掩盖新实测）。
                  return Object.assign({}, mm, {
                    tags: Array.isArray(hit.tags) && hit.tags.length ? hit.tags : mm.tags,
                    provider: String(mm.provider || hit.provider || ''),
                  })
                })
              } catch { /* 没有旧卡就按探测结果 */ }
              capsProbeResult = { at: Date.now(), caps }
              return caps
            }).finally(() => {
              capsProbeTask = null
            })
          }
          const caps = await capsProbeTask
          send(res, 200, { ok: true, machine: cfg.machine, caps, cached: false })
        } catch (err) {
          capsProbeFailedAt = Date.now()
          // 先成功过、之后失败时，旧缓存会盖住冷却条件；这里直接作废旧结果。
          capsProbeResult = { at: 0, caps: null }
          trace('caps probe failed: ' + clip(String((err && (err.stderr || err.message)) || err), 300))
          send(res, 500, { ok: false, error: '能力自检失败（详情见插件日志）' })
        }
      },
    },
    {
      // 把探测结果 + 用户确认的角色/限制写到板子。身份用 cfg.machine，绝不信 body 里的 machine。
      path: '/api/board/ui/caps-apply',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: 'method not allowed' })
        }
        try {
          const body = await readJson(req)
          const caps = body && body.caps
          if (!caps || typeof caps !== 'object' || Array.isArray(caps)) return send(res, 400, { ok: false, error: 'caps required' })
          const roleRaw = String((body && body.role) || '')
          if (!['primary', 'secondary', 'secondary-if-idle', 'none'].includes(roleRaw)) {
            return send(res, 400, { ok: false, error: 'role 必须是 primary / secondary / secondary-if-idle / none' })
          }
          const role = roleRaw
          // 面板保存只带 schema2 的字段；旧卡里的 features/os/cores/memGB 是 requires 过滤与能力摘要的事实源，
          // 板子 do_caps 是 merge 但第一次由面板保存的卡会缺它们 —— 先读旧卡补回。
          const myMachine = String(cfg.machine || '').trim()
          if (!myMachine) return send(res, 400, { ok: false, error: '本机 machine 未配置，无法写能力卡' })
          let prevCaps = null
          let prevKnown = false
          try {
            const sn = await snapshot(0)
            // snapshot() 读失败只回 ok:false，不 throw；这里必须显式失败，否则 prevKnown 恒 true，
            // 面板保存会在板子读超时时用空数组把该机 models/workloads 整体覆盖。
            if (!sn || !sn.ok) throw new Error('snapshot-failed')
            const me = String(cfg.machine).toLowerCase()
            const all = Object.values((sn && sn.machines) || {})
            const mine = all.find((m) => String((m && m.id) || '').toLowerCase() === me) ||
              all.find((m) => String((m && m.caps && m.caps.identity && m.caps.identity.machine) || '').toLowerCase() === me)
            prevCaps = (mine && mine.caps && typeof mine.caps === 'object') ? mine.caps : null
            prevKnown = true
          } catch (e) {
            trace('caps-apply 读旧卡失败：' + String((e && e.message) || e).slice(0, 300))
          }
          const srcModels = Array.isArray(body.models) ? body.models : (Array.isArray(caps.models) ? caps.models : [])
          const srcWorkloads = Array.isArray(body.workloads) ? body.workloads : (Array.isArray(caps.workloads) ? caps.workloads : [])
          const workloads = mergeWorkloads(prevCaps && prevCaps.workloads, srcWorkloads)
          const droppedByCap = Math.max(0, srcModels.length - 80)
          const models = srcModels.slice(0, 80).map((m) => ({
            id: String((m && m.id) || '').slice(0, 120),
            provider: String((m && m.provider) || '').slice(0, 80),
            endpoint: String((m && m.endpoint) || '').slice(0, 300),
            location: (function () {
              // P2-2：位置以 endpoint 的事实为准；主机名必须先剥 [::1] 的括号、私网段只按 IPv4 八位组判断，
              // 不能用 hostname 前缀（10.example.com / 172.16.evil.com 会被正则误判成局域网）。
              let host = ''
              try { host = new URL(String((m && m.endpoint) || '')).hostname } catch { host = '' }
              host = host.replace(/^\[|\]$/g, '').toLowerCase()
              const rank = { local: 0, lan: 1, cloud: 2 }
              const bodyLoc = ['local', 'lan', 'cloud'].includes(String(m && m.location)) ? String(m.location) : ''
              // 观察：URL 不可解析时不能信任 body 的 local（那等于允许把未知端点标成免费），一律按 cloud。
              if (!host) return 'cloud'
              let auto = 'cloud'
              if (host === '127.0.0.1' || host === 'localhost' || host === '::1') auto = 'local'
              else if (net.isIPv4(host)) {
                const o = host.split('.').map(Number)
                auto = (o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168)) ? 'lan' : 'cloud'
              } else if (net.isIPv6(host)) {
                // P2-2 补：只对真正的 IPv6 文本判断；fc2.com 这类主机名不能被前缀正则误伤。
                const h0 = parseInt(host.split(':')[0], 16)
                if (!Number.isNaN(h0) && ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xfe00) === 0xfc00)) auto = 'lan'
              }
              // P2-1：只允许往更贵的方向覆盖（local<lan<cloud），防止把云端端点标成“免费”。
              return bodyLoc && rank[bodyLoc] > rank[auto] ? bodyLoc : auto
            })(),
            ctx: Number(m && m.ctx) || null,
            modalities: Array.isArray(m && m.modalities) ? m.modalities.slice(0, 6).map((x) => String(x).trim().slice(0, 24)).filter(Boolean) : ['text'],
            tags: Array.isArray(m && m.tags) ? m.tags.slice(0, 12).map((x) => String(x).trim().slice(0, 24)).filter(Boolean) : [],
            source: ['bench', 'declared', 'guessed'].includes(String(m && m.source)) ? String(m.source) : 'guessed',
            loaded: !!(m && m.loaded),
          }))
          // 观察/复核：自检产生的模型没有 provider；按位置补一个类别值（local/lan），
          // 让 capOf 的「类别」守卫对纯自检卡也生效（云端仍留空，避免把云模型标成本地）。
          for (const mm of models) {
            if (!mm.provider) mm.provider = mm.location === 'local' ? 'local' : (mm.location === 'lan' ? 'lan' : '')
          }
          const cleanFeatures = (f) => {
            const out = {}
            if (!f || typeof f !== 'object') return out
            for (const k of ['shell', 'pwsh', 'powershell', 'ffmpeg', 'ffmpegHw', 'gpu', 'browsers', 'python', 'node']) {
              if (!Object.prototype.hasOwnProperty.call(f, k)) continue
              out[k] = typeof f[k] === 'boolean' ? f[k] : String(f[k]).slice(0, 240)
            }
            return out
          }
          const base = {
            identity: Object.assign({}, caps.identity && typeof caps.identity === 'object' ? caps.identity : {}, { machine: myMachine }),
            gpu: Array.isArray(caps.gpu) ? caps.gpu.slice(0, 8) : [],
            tools: caps.tools && typeof caps.tools === 'object' ? caps.tools : {},
            limits: caps.limits && typeof caps.limits === 'object' ? caps.limits : {},
            gaps: Array.isArray(caps.gaps) ? caps.gaps.slice(0, 20) : [],
            detectedAt: Number(caps.detectedAt) || null,
          }
          const bodyFeatures = cleanFeatures(caps.features)
          if (Object.keys(bodyFeatures).length) base.features = bodyFeatures
          if (caps.os) base.os = String(caps.os).slice(0, 80)
          if (Number(caps.cores) > 0) base.cores = Number(caps.cores)
          if (Number(caps.memGB) > 0) base.memGB = Number(caps.memGB)
          if (prevCaps) {
            // 只补本次没带、但 requires/摘要依赖的旧字段；新探测值优先。
            if (!base.features) {
              const oldFeatures = cleanFeatures(prevCaps.features)
              if (Object.keys(oldFeatures).length) base.features = oldFeatures
            }
            if (!base.os && prevCaps.os) base.os = String(prevCaps.os).slice(0, 80)
            if (!(Number(base.cores) > 0) && Number(prevCaps.cores) > 0) base.cores = Number(prevCaps.cores)
            if (!(Number(base.memGB) > 0) && Number(prevCaps.memGB) > 0) base.memGB = Number(prevCaps.memGB)
            if ((!Array.isArray(base.gpu) || !base.gpu.length) && Array.isArray(prevCaps.gpu)) base.gpu = prevCaps.gpu.slice(0, 8)
          }
          // 读不到旧卡时，绝不能发空数组覆盖已有的 models / workloads（板子是浅合并）。
          const workloadsKnown = prevKnown || srcWorkloads.length > 0
          const modelsKnown = prevKnown || srcModels.length > 0
          // v2.5.3：稳定性摘要随能力卡一起保存；没带就沿用旧卡，绝不发空对象覆盖。
          const stabilityNext = cleanStability(body.stability || (caps && caps.stability))
          const stabilityPrev = prevCaps ? cleanStability(prevCaps.stability) : null
          const stability = mergeStability(stabilityPrev, stabilityNext)
          const build = () => {
            const out = Object.assign({}, base, {
              schema: 2.1,
              roles: [{ id: role, level: role, at: Date.now() }],
              allowUnverifiedHighRisk: body.allowUnverifiedHighRisk === true,
              capsAt: Date.now(),
              capsSource: 'probe',
            })
            if (modelsKnown) out.models = models
            if (workloadsKnown) out.workloads = workloads
            if (stability) out.stability = stability
            // 读不到旧卡时，空数组/空对象也会被板子浅合并整体覆盖。只删“空且未由本次提交”的键。
            if (!prevKnown) {
              for (const k of ['gpu', 'gaps']) if (Array.isArray(out[k]) && !out[k].length) delete out[k]
              for (const k of ['tools', 'limits']) if (out[k] && typeof out[k] === 'object' && !Object.keys(out[k]).length) delete out[k]
              if (out.detectedAt == null) delete out.detectedAt
              if (out.identity && Object.keys(out.identity).length <= 1) delete out.identity
            }
            return out
          }
          // 板子对整张 caps 限 8KB（按字节）。板子侧是 json.dumps(ensure_ascii=False)，
          // 默认分隔符比 JSON.stringify 多出空格（实测 9.3%–10.8%，短字段越密越高），
          // 所以按 7.0KB 预算留足余量；模型多了从尾部丢，否则会稳定被板子 413。

          let payload = build()
          let dropped = droppedByCap
          while (Buffer.byteLength(JSON.stringify(payload), 'utf8') > 7000 && models.length > 0) {
            models.pop()
            dropped += 1
            payload = build()
          }
          const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
          if (bytes > 7000) return send(res, 413, { ok: false, error: '能力卡太大（板子上限 8KB）', bytes })
          const out = await call('POST', '/api/caps', { machine: myMachine, caps: payload })
          if (!out.ok) return send(res, 502, { ok: false, error: String(out.error || '板子写入失败'), status: out.status })
          // 中④：保存成功后 60s 缓存必须失效，否则紧接着再自检会拿回旧标签，再保存就把刚填的覆盖掉。
          capsProbeResult = { at: 0, caps: null }
          send(res, 200, { ok: true, machine: myMachine, role, models: modelsKnown ? models.length : null, modelsDropped: dropped, workloads: workloadsKnown ? workloads.length : null, stability: !!stability, bytes })
        } catch (err) {
          send(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      path: '/api/board/ui/summary',
      handler: async (req, res) => {
        try {
          // 以前只取 60 条：板子上 112 条时，74 条已完成里有一大半根本到不了面板，
          // 「已完成」视图就永远是残缺的。面板要能翻全部历史，这里取全量。
          const snap = await snapshot(0)
          // 面板要按"hub 节点号 → 板子机器名"归一，否则 host-b 和 worker-2
          // 会显示成两台机器（复核 #3 的界面侧）。
          if (snap && snap.ok) {
            try {
              // v2.9.5：直接从板子机器 caps.agentModels 构建 nodeModels（不再调 /api/remote-agent/ui/nodes）。
              // P2-1：使用 null-proto，避免原型键污染 Object.prototype。
              const nodeModels = Object.create(null)
              // v2.4.1：把板子能力卡里的 location/tags/source 并进模型清单，面板按 云/局域网/本机 分组。
              const capsIndex = Object.create(null)
              const BAD_KEY = function (k) { return k === '__proto__' || k === 'constructor' || k === 'prototype' }
              for (const bm of Object.values((snap && snap.machines) || {})) {
                const own = Object.create(null)
                for (const cm of ((bm && bm.caps && bm.caps.models) || [])) {
                  const mid = String((cm && (cm.id || cm.model)) || '')
                  if (!mid) continue
                  const pid = String(cm.provider || '')
                  const keys = [mid.toLowerCase()]
                  if (pid) keys.unshift((pid + '/' + mid).toLowerCase())
                  for (const k of keys) {
                    if (!BAD_KEY(k) && !Object.prototype.hasOwnProperty.call(own, k)) own[k] = cm
                  }
                }
                const bk = String((bm && bm.id) || '').toLowerCase()
                if (bk && !BAD_KEY(bk)) capsIndex[bk] = own
              }
              const providerKindOf = (x) => {
                const v = String(x || '').toLowerCase()
                if (!v) return ''
                if (/(local|ollama|llama|lmstudio|vllm|kobold)/.test(v)) return 'local'
                if (/(deepseek|openai|anthropic|gemini|google|qwen|dashscope|moonshot|zhipu|minimax|agnes|siliconflow|openrouter|azure|groq|xai|mistral|together|fireworks|perplexity|cohere)/.test(v)) return 'cloud'
                return ''
              }
              const capOf = (machine, provider, model) => {
                const own = capsIndex[String(machine || '').toLowerCase()]
                if (!own) return null
                const pid = String(provider || '')
                const mid = String(model || '')
                const k1 = (pid + '/' + mid).toLowerCase()
                const k2 = mid.toLowerCase()
                if (pid && Object.prototype.hasOwnProperty.call(own, k1)) return own[k1]
                const hit = Object.prototype.hasOwnProperty.call(own, k2) ? own[k2] : null
                if (hit) {
                  const loc = String(hit.location || '').toLowerCase()
                  const kind = providerKindOf(pid) || providerKindOf(hit.provider)
                  if (kind && ['local', 'lan', 'cloud'].includes(loc)) {
                    const bad = kind === 'cloud' ? loc !== 'cloud' : loc === 'cloud'
                    if (bad) return null
                  }
                }
                return hit
              }
              for (const bm of Object.values((snap && snap.machines) || {})) {
                const name = String((bm && bm.id) || '').trim()
                const nk = name.toLowerCase()
                if (!nk || BAD_KEY(nk)) continue
                const info = extractMachineAgentModels(bm)
                if (!info.models.length && !info.defaultModel) continue
                const bucket = Object.prototype.hasOwnProperty.call(nodeModels, nk)
                  ? nodeModels[nk]
                  : (nodeModels[nk] = { models: [], defaultModel: null })
                if (info.defaultModel) bucket.defaultModel = info.defaultModel
                for (const m of info.models) {
                  const one = { provider: m.provider, model: m.model, name: m.name }
                  const hit = capOf(name, m.provider, m.model)
                  if (hit) {
                    one.location = String(hit.location || '')
                    one.source = String(hit.source || '')
                    one.tags = Array.isArray(hit.tags) ? hit.tags.map((x) => String(x).trim().slice(0, 24)).filter(Boolean).slice(0, 12) : []
                  }
                  if (!one.location) {
                    const pk = providerKindOf(m.provider)
                    if (pk === 'cloud') one.location = 'cloud'
                    else if (pk === 'local') one.location = 'local'
                  }
                  const v = one.provider ? one.provider + '/' + one.model : one.model
                  if (v && !bucket.models.some((x) => (x.provider ? x.provider + '/' + x.model : x.model) === v)) bucket.models.push(one)
                }
              }
              snap.nodeMap = {}
              snap.nodeModels = nodeModels
              snap.defaultModel = cfg.defaultModel
              snap.dispatchAsk = cfg.dispatchAsk
            } catch {
              snap.nodeMap = {}
              snap.nodeModels = snap.nodeModels || {}
              snap.defaultModel = cfg.defaultModel
              snap.dispatchAsk = cfg.dispatchAsk
            }
            // F1：为每台机器挂载精简 perf、默认适配分 fit、历史 P50 预计耗时 etaSec（不塞原始 caps 副本）。
            const etaMap = snap.etaByKey && typeof snap.etaByKey === 'object' ? snap.etaByKey : Object.create(null)
            for (const m of (Array.isArray(snap.machines) ? snap.machines : [])) {
              m.perf = extractMachinePerf(m, snap.nodeModels)
              m.fit = fit({ mode: 'agent', model: '' }, m, snap.nodeModels)
              const etaHit =
                (snap.defaultModel ? lookupEta(etaMap, { machine: m.id, mode: 'agent', model: snap.defaultModel }) : null) ||
                lookupEta(etaMap, { machine: m.id, mode: 'agent', model: '' })
              m.etaSec = etaHit ? etaHit.p50Sec : null
              m.etaSamples = etaHit ? etaHit.samples : 0
            }
          }
          send(res, 200, snap)
        } catch (err) {
          send(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      path: '/api/board/ui/eta',
      handler: async (req, res) => {
        try {
          const snap = await snapshot(0)
          if (!snap || !snap.ok) return send(res, 502, { ok: false, error: String((snap && snap.error) || 'board-unavailable') })
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          const machine = String(u.searchParams.get('machine') || '').trim()
          const mode = String(u.searchParams.get('mode') || 'agent').trim()
          const model = String(u.searchParams.get('model') || '').trim()
          const etaMap = snap.etaByKey || Object.create(null)
          if (!machine) return send(res, 200, { ok: true, etaByKey: etaMap })
          const hit = lookupEta(etaMap, { machine, mode, model })
          send(res, 200, {
            ok: true,
            machine: machine.toLowerCase(),
            mode: mode.toLowerCase(),
            model: model.toLowerCase(),
            p50Sec: hit ? hit.p50Sec : null,
            samples: hit ? hit.samples : 0,
          })
        } catch (err) {
          send(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      path: '/api/board/ui/claim',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || !body.task_id) return send(res, 400, { ok: false, error: '需要 task_id' })
        const out = await call('POST', '/api/claim', { task_id: String(body.task_id), machine: cfg.machine, holder: INSTANCE_HOLDER, agent: 'dsh-board-ui' })
        send(res, out.ok ? 200 : 502, out)
      },
    },
    {
      // 面板「清理」前先让 Host 调度器停手几秒：清理是"读快照 → 逐条归档"，
      // 这段时间里若调度器把某条 queued 任务 take 走并派到副机，随后 release 成
      // superseded 就会把正在跑的任务作废（幽灵任务）。任务的 untake 只在它已带
      // taker 时才有用，挡不住"快照还是 queued、下一秒被 take"的窗口。
      // ms 上限 10 分钟且自然过期：面板崩了也不会把派工永久停掉。
      path: '/api/board/ui/dispatch-pause',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        const raw = Number(body && body.ms)
        const ms = Number.isFinite(raw) ? Math.max(0, Math.min(Math.round(raw), 10 * 60 * 1000)) : 0
        dispatchState.pausedUntil = ms > 0 ? Date.now() + ms : 0
        trace('dispatch paused for ' + ms + 'ms')
        // v2.10.0（外审 P1-04）：派工现在是 worker 拉取模式 —— dispatchState.pausedUntil 只停宿主侧，
        // 远端 worker 不受影响。本机内嵌 worker 在这里同步 drain()，到期或 ms=0 时恢复，
        // 并在响应体如实回报 mode / remoteWorkersPaused，避免调用方误以为远端已停。
        if (ms > 0) {
          if (workerRuntime && workerRuntime.worker && typeof workerRuntime.worker.drain === 'function') {
            try {
              await workerRuntime.worker.drain({ timeoutMs: 0 })
              dispatchState.localWorkerDrained = true
            } catch (err) {
              trace('dispatch-pause drain failed: ' + String((err && err.message) || err))
            }
          }
          if (dispatchState.localWorkerDrained) {
            if (dispatchState.localResumeTimer) clearTimeout(dispatchState.localResumeTimer)
            dispatchState.localResumeTimer = setTimeout(function () {
              dispatchState.localResumeTimer = null
              if (disposed) return
              if (dispatchState.localWorkerDrained && workerRuntime && workerRuntime.worker && typeof workerRuntime.worker.resume === 'function') {
                try { workerRuntime.worker.resume() } catch (err) { trace('dispatch-pause resume failed: ' + String((err && err.message) || err)) }
              }
              dispatchState.localWorkerDrained = false
            }, ms + 200)
            if (dispatchState.localResumeTimer && typeof dispatchState.localResumeTimer.unref === 'function') {
              dispatchState.localResumeTimer.unref()
            }
          }
        } else if (dispatchState.localWorkerDrained) {
          if (dispatchState.localResumeTimer) {
            clearTimeout(dispatchState.localResumeTimer)
            dispatchState.localResumeTimer = null
          }
          if (workerRuntime && workerRuntime.worker && typeof workerRuntime.worker.resume === 'function') {
            try { workerRuntime.worker.resume() } catch (err) { trace('dispatch-pause resume failed: ' + String((err && err.message) || err)) }
          }
          dispatchState.localWorkerDrained = false
        }
        // 复核 #8：只设 pausedUntil 不等于"已经停手"——本轮 tick 可能正卡在 take/dispatch
        // 之间。这里等 inFlight 归零（最多 3 秒）再回 ok，调用方拿到 paused=true 就能
        // 安全读快照并归档；新一轮 tick 入口与本轮每条任务前也都会重新检查暂停。
        let waitedMs = 0
        if (ms > 0) {
          const deadline = Date.now() + 3000
          while (dispatchState.inFlight > 0 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 50))
            waitedMs += 50
          }
        }
        if (waitedMs > 0) trace('dispatch paused after waiting ' + waitedMs + 'ms for in-flight take')
        // v1.2.3（复核 S1）：`paused` 以前只要 ms>0 就是 true，可 inFlight 里可能正卡着
        // 一个 20 秒的写请求 —— 面板据此把 queued 条目 release 成 superseded，会把在途任务
        // 直接作废。现在 `paused` 只表示"此刻确实停手了"（inFlight 归零）。
        const stopped = dispatchState.inFlight === 0
        send(res, 200, {
          ok: true,
          ms,
          pausedUntil: dispatchState.pausedUntil,
          paused: ms > 0 && stopped,
          stopped,
          inFlight: dispatchState.inFlight,
          waitedMs,
          mode: 'worker-pull',
          remoteWorkersPaused: false,
          localWorkerDrained: !!dispatchState.localWorkerDrained,
        })
      },
    },
    {
      path: '/api/board/ui/release',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || !body.task_id) return send(res, 400, { ok: false, error: '需要 task_id' })
        // 面板「清理」是把历史任务归档成 superseded。以前白名单只有 done/blocked/failed，
        // 任何别的值都会被静默改写成 done —— 那会把失败任务伪造成"完成"，所以放开 superseded。
        const RELEASE_STATUS = ['done', 'blocked', 'failed', 'superseded']
        const status = RELEASE_STATUS.includes(body.status) ? body.status : 'done'
        // 板子对 superseded 强制要求 note，缺了就 400；这里给个默认值兜底。
        const note = body.note ? String(body.note) : status === 'superseded' ? 'GUI 清理' : undefined
        const out = await call('POST', '/api/release', {
          task_id: String(body.task_id),
          // 终态要记到真实执行机头上：以前这里写死 cfg.machine（本机），
          // 面板替别台机器交付时归属就错了。
          machine: body.machine ? String(body.machine) : cfg.machine,
          holder: body.holder ? String(body.holder) : INSTANCE_HOLDER,
          status,
          note,
          artifact: body.artifact ? String(body.artifact) : undefined,
        })
        send(res, out.ok ? 200 : 502, out)
      },
    },
    {
      // v2.5.8：更新检查（只读 GitHub 标签，不自动安装）。
      path: '/api/board/ui/update-check',
      handler: async (req, res) => {
        const up = await latestReleaseVersion()
        send(res, 200, {
          ok: true,
          current: PLUGIN_VERSION,
          latest: up.latest || '',
          updateAvailable: !!up.latest && versionNewer(up.latest, PLUGIN_VERSION),
          error: up.error || '',
        })
      },
    },
    {
      // v2.3.0：重派失败/打回的任务。面板只发 task_id，服务端复制原参数重新建单，
      // 调度器会在下一轮按原机器/模型再派一次；执行中的任务一律拒绝。
      path: '/api/board/ui/retry',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        const r = await retryBoardTask(body && body.task_id)
        if (!r.ok) return send(res, r.status || 502, { ok: false, error: r.error, ...(r.hint ? { hint: r.hint } : {}) })
        send(res, 200, { ok: true, task_id: r.task_id, from: r.from, taskStatus: r.taskStatus })
      },
    },
    {
      // 面板清理时的「先退占位、再归档」：queued 任务可能在用户点清理之后被 Host 调度器
      // 认领（taker 有值）并派到副机；这时直接 release 成 superseded，会在副机还在跑的情况下
      // 把任务作废（幽灵任务）。所以先把板子的 /api/untake 原样转出去。
      // 注意板子比的是 taker 字段（不是 machine），所以 machine 必须是任务自己的 taker 值。
      // 板子非 200 时把状态码与 body 透传：前端要靠 409 的 { error:'不是你占的', taker } 判分支，
      // 吞成 502 无信息就没法区分"被别人抢走了"和真正的故障。
      path: '/api/board/ui/untake',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || !body.task_id) return send(res, 400, { ok: false, error: '需要 task_id' })
        const machine = body.machine ? String(body.machine) : ''
        if (!machine) {
          return send(res, 400, {
            ok: false,
            error: '需要 machine：板子要求 task_id 与 machine 都必填，且这里要传任务自身的 taker 值',
          })
        }
        const out = await call('POST', '/api/untake', { task_id: String(body.task_id), machine, holder: INSTANCE_HOLDER })
        if (out.ok) return send(res, 200, { ok: true, data: out.data })
        const status = Number(out.status) || 502
        const raw = out.body && typeof out.body === 'object' ? out.body : null
        send(res, status, {
          ok: false,
          status,
          error: out.error || '板子拒绝了退占位',
          // 透传板子给的 taker / holder，前端用它说明"被谁认领了"
          taker: (raw && (raw.taker || raw.holder)) || undefined,
          holder: (raw && (raw.holder || raw.taker)) || undefined,
          body: raw,
        })
      },
    },
    {
      // 面板派工的第一步：先在板子上建单。
      // 之前客户端直接 POST 这个不存在的路由，结果远程真派了、板子却没记录，
      // 面板还显示"已派工"（复核 #4）。
      path: '/api/board/ui/create',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || !body.task_id) return send(res, 400, { ok: false, error: '需要 task_id' })
        const goal = String(body.goal || '').trim()
        if (!goal) return send(res, 400, { ok: false, error: '需要 goal' })
        if (goal.length > 300) {
          return send(res, 400, {
            ok: false,
            error: `goal 有 ${goal.length} 字，超过板子的 300 字上限；超出的部分会被截掉，命令会变成半句`,
            hint: '把长逻辑写成共享盘上的脚本（如 DSH_SHARE_DIR\\xxx.ps1），这里只传一句调用；或者把 goal 压到 300 字以内',
          })
        }
        // v2.1.0 复审 F1：面板可能拿显示名当选择值 —— 这里统一归一成身份 id，
        // 认不出来就 400，绝不把别名写进 task.machine（否则调度器认不出、任务静默卡住）。
        let machine = body.machine ? String(body.machine).trim() : ''
        if (machine) {
          const sm = await snapshot(0)
          if (!sm.ok) {
            return send(res, 502, {
              ok: false,
              error: '板子连不上，无法确认机器身份：' + (sm.error || '未知错误'),
              hint: '等板子恢复后重试；不能盲写 machine，否则任务会卡在 queued。',
            })
          }
          const list = Array.isArray(sm.machines) ? sm.machines : []
          const low = machine.toLowerCase()
          const hit = list.find((m) => String(m.id || '').toLowerCase() === low) ||
            list.find((m) => String(m.name || '').toLowerCase() === low)
          if (hit) {
            machine = String(hit.id)
          } else {
            return send(res, 400, {
              ok: false,
              error: '板子上没有这台机器：' + machine,
              hint: '用 board_options 查可用机器；显示名可以改，但派工只认身份名。',
            })
          }
        }
        // 面板建单走的是同一张板子，maint 的 goal 也要过同一道校验：否则坏 goal 在这里建单
        // 成功、到副机才 blocked/maint-spec-invalid，白跑一趟（三轮审计 P3）。
        let modeOut = body.mode ? String(body.mode) : 'agent'
        // v2.6.27（盘古审计 P0）：维护写通道的票据必须能随面板建单一起下去。
        // 旧版完全不看 maint_ticket ⇒ 面板用户永远打不出去写动词。
        let maintTicket = String(body.maint_ticket || '').trim()
        if (maintTicket && !/^[A-Za-z0-9_-]{16,900}$/.test(maintTicket)) {
          return send(res, 400, { ok: false, error: 'maint_ticket 形态不对（需 16..900 位 base64url 字符）' })
        }
        if (isMaintMode(modeOut)) {
          if (maintTicket) {
            // 与 board_dispatch 同款拼法：把票据接到 goal 末尾再校验，规则只有一份。
            const composed = String(goal).replace(/\s+$/, '') + '\nticket=' + maintTicket
            const parsedMaint = parseMaintenanceGoal(composed)
          if (!parsedMaint.ok) {
            return send(res, 400, {
              ok: false,
              error: `maintenance 的 goal 不合法：${parsedMaint.error}`,
              hint: `合法形态：${MAINTENANCE_VERBS.join(' / ')}，或 {"verb":"logs","lines":80}（lines 只收 1..200 的整数）`,
            })
          }
            modeOut = 'maint'
          } else {
            const parsedReadOnly = parseMaintenanceGoal(goal)
            if (!parsedReadOnly.ok) {
              return send(res, 400, {
                ok: false,
                error: `maintenance 的 goal 不合法：${parsedReadOnly.error}`,
                hint: `合法形态：${MAINTENANCE_VERBS.join(' / ')}，或 {"verb":"logs","lines":80}（lines 只收 1..200 的整数）；写动词（upgrade / config-set / restart / approve）必须带 maint_ticket`,
              })
            }
            modeOut = 'maint'
          }
        }
        const ticketTaskId = modeOut === 'maint' && maintTicket ? extractMaintTicketTaskId(maintTicket) : ''
        const createTaskId = ticketTaskId || String(body.task_id)
        const out = await call('POST', '/api/create', {
          task_id: createTaskId,
          goal,
          machine,
          title: body.title ? String(body.title) : goal.slice(0, 60),
          note: body.note ? String(body.note) : '',
          // 面板派工也走 Host 调度器：建单即入队，浏览器不再自己 fetch remote-agent。
          dispatch: body.dispatch === undefined ? 'auto' : String(body.dispatch),
          mode: modeOut,
          workspace: body.workspace ? String(body.workspace) : '',
          // v2.1.0：exec 与模型无关，面板在 exec 模式下也不要把下拉值带进任务。
          // maint 同样不需要模型（Host 的 board_dispatch 也是这么做的）。
          model: modeOut === 'exec' || modeOut === 'maint'
            ? undefined
            : (body.model ? String(body.model).trim().slice(0, 160) : undefined),
          // 票据是板子的独立字段（不进 goal，300 字上限塞不下）
          ...(modeOut === 'maint' && maintTicket ? { maint_ticket: maintTicket } : {}),
        })
        send(res, out.ok ? 200 : 502, out.ok ? { ...out, task_id: createTaskId } : out)
      },
    },
    {
      // 客户端派工后回绑：板子任务号 + 远程任务号
      path: '/api/board/ui/attach',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || !body.task_id || !body.remote_id) return send(res, 400, { ok: false, error: '需要 task_id 与 remote_id' })
        const nm = await normalizeBoardMachine(body.machine)
        if (!nm.ok) return send(res, 400, { ok: false, error: nm.error, hint: nm.hint })
        const out = await call('POST', '/api/attach', {
          task_id: String(body.task_id),
          remote_id: String(body.remote_id),
          machine: nm.machine || undefined,
          minutes: typeof body.minutes === 'number' ? body.minutes : undefined,
        })
        send(res, out.ok ? 200 : 502, out)
      },
    },
    {
      // 清/设派发标记：派出去后必须立刻清 pending，否则后台循环会重复派
      path: '/api/board/ui/mark',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || !body.task_id) return send(res, 400, { ok: false, error: '需要 task_id' })
        const out = await call('POST', '/api/mark', {
          task_id: String(body.task_id),
          dispatch: body.dispatch === undefined ? undefined : String(body.dispatch),
          status: body.status ? String(body.status) : undefined,
          remote_id: body.remote_id === undefined ? undefined : String(body.remote_id),
          machine: body.machine ? String(body.machine) : undefined,
          holder: body.holder ? String(body.holder) : INSTANCE_HOLDER,
        })
        send(res, out.ok ? 200 : 502, out)
      },
    },
    {
      // 留言：写一条板子事件（调试用）
      path: '/api/board/ui/say',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        const out = await call('POST', '/api/say', {
          machine: cfg.machine,
          text: String((body && body.text) || '').slice(0, 300),
        })
        send(res, out.ok ? 200 : 502, out)
      },
    },
    {
      // 本机身份与评估状态：面板用它决定是否弹“要不要先做一次评估”
      path: '/api/board/ui/identity',
      handler: async (req, res) => {
        const st = identityState()
        const rec = readIdentity()
        send(res, 200, {
          ok: true,
          machine: st.machine,
          assessed: st.assessed,
          assessedAt: st.assessedAt,
          needsAssessment: st.needsAssessment,
          caps: rec && rec.caps ? rec.caps : null,
        })
      },
    },
    {
      // v2.1.0：给本机起一个显示名（身份 cfg.machine 不变，避免改坏任务归属/账本）。
      path: '/api/board/ui/alias',
      handler: async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
        const body = await readJson(req)
        if (!body) return send(res, 400, { ok: false, error: '需要 JSON：{ alias }' })
        const raw = body.alias == null ? '' : body.alias
        if (typeof raw !== 'string') return send(res, 400, { ok: false, error: '显示名必须是字符串' })
        const alias = cleanAlias(raw)
        if (raw.trim() && !alias) return send(res, 400, { ok: false, error: '显示名不能只包含控制字符或空白' })
        if (alias.length > 32) return send(res, 400, { ok: false, error: '显示名最多 32 个字符' })
        // 唯一性：不能和别的机器的身份名或显示名撞（撞了会让人误派出错机器）。
        let unique = 'unverified'
        if (alias) {
          const sm = await snapshot(0)
          if (sm.ok && Array.isArray(sm.machines)) {
            unique = 'verified'
            const low = alias.toLowerCase()
            const clash = sm.machines.find((m) =>
              String(m.id || '').toLowerCase() !== String(cfg.machine || '').toLowerCase() &&
              (String(m.id || '').toLowerCase() === low || String(m.name || '').toLowerCase() === low))
            if (clash) {
              return send(res, 409, { ok: false, error: '这个显示名已被 ' + (clash.name || clash.id) + ' 使用', conflict: clash.id })
            }
          }
        }
        const prevAlias = cfg.machineAlias
        cfg.machineAlias = alias
        if (!persistTeamConfig()) {
          cfg.machineAlias = prevAlias
          return send(res, 500, { ok: false, error: '显示名没有生效：写进存档失败', alias })
        }
        // 板子是显示名的权威源：立即推一次，撞名就回滚本地，避免“本地成功、板子失败”的分叉。
        let pushed = 'async'
        if (cfg.machine) {
          const out = await call('POST', '/api/alias', { machine: cfg.machine, alias })
          if (out.ok) pushed = 'immediate'
          else if (out.status === 409) {
            cfg.machineAlias = prevAlias
            persistTeamConfig()
            return send(res, 409, { ok: false, error: out.error || '显示名已被使用', conflict: out.body && out.body.conflict })
          }
        }
        reportCaps({ force: true }).catch(() => {})
        send(res, 200, {
          ok: true, machine: cfg.machine, alias, persisted: true, reported: pushed, unique,
          ...(unique === 'unverified' ? { warning: '板子暂时连不上，无法确认显示名是否唯一；恢复后会自动上报' } : {}),
        })
      },
    },
    {
      // 改别人的显示名：板子侧写 caps.alias，身份键不动
      path: '/api/board/ui/machine-alias',
      handler: async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
        const body = await readJson(req)
        if (!body) return send(res, 400, { ok: false, error: '需要 JSON：{ machine, alias }' })
        const wanted = String(body.machine == null ? '' : body.machine).trim()
        if (!wanted) return send(res, 400, { ok: false, error: '需要 machine（身份名或显示名）' })
        const raw = body.alias == null ? '' : body.alias
        if (typeof raw !== 'string') return send(res, 400, { ok: false, error: '显示名必须是字符串' })
        if (raw.trim() && !cleanAlias(raw)) return send(res, 400, { ok: false, error: '显示名不能只包含控制字符或空白' })
        const alias = cleanAlias(raw)
        if (alias.length > 32) return send(res, 400, { ok: false, error: '显示名最多 32 个字符' })
        const nm = await normalizeBoardMachine(wanted)
        if (!nm.ok) return send(res, 400, { ok: false, error: nm.error, hint: nm.hint })
        const out = await call('POST', '/api/alias', { machine: nm.machine, alias })
        if (!out.ok) {
          const code = out.status === 404 ? 404 : out.status === 409 ? 409 : (out.status === 401 || out.status === 403) ? out.status : 502
          return send(res, code, { ok: false, error: out.error, conflict: out.body && out.body.conflict })
        }
        send(res, 200, { ok: true, machine: nm.machine, alias })
      },
    },
    {
      // 移除不在线的机器（在线需要 force）
      path: '/api/board/ui/forget-machine',
      handler: async (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
        const body = await readJson(req)
        if (!body) return send(res, 400, { ok: false, error: '需要 JSON：{ machine }' })
        const wanted = String(body.machine == null ? '' : body.machine).trim()
        if (!wanted) return send(res, 400, { ok: false, error: '需要 machine（身份名或显示名）' })
        const nm = await normalizeBoardMachine(wanted)
        if (!nm.ok) return send(res, 400, { ok: false, error: nm.error, hint: nm.hint })
        const out = await call('POST', '/api/forget-machine', { machine: nm.machine, force: body.force === true })
        if (!out.ok) {
          const code = out.status === 404 ? 404 : out.status === 409 ? 409 : 502
          return send(res, code, { ok: false, error: out.error, hint: out.body && out.body.hint })
        }
        send(res, 200, { ok: true, machine: nm.machine, forgotten: true })
      },
    },
    {
      // 重新评估工作能力（配置变了自己点）
      path: '/api/board/ui/assess',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const out = await assess(true)
        send(res, out.ok ? 200 : 502, out)
      },
    },
    {
      // v2.6.29（U-3）：维护派工的 dryRun 预览。只算差异、不建任务、不写盘、不落 nonce。
      // 入参与 /api/board/ui/create 同口径；goal 的拼法与副机一致（去尾空白 + ticket 行）。
      path: '/api/board/ui/config-diff',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: '需要 JSON：{ goal, ticket, machine }' })
        const goal = String(body.goal || '').trim()
        if (!goal) return send(res, 400, { ok: false, error: '需要 goal' })
        const ticket = String(body.ticket || '').trim()
        const composed = goal.replace(/\s+$/, '') + '\nticket=' + ticket
        let parsed = parseMaintenanceGoal(composed)
        if (!parsed.ok && !ticket) {
          // 预览不验签、不写盘、不落 nonce：没贴票据时用占位票过「写动词必须带票据」
          // 的解析闸，只为拿到 JSON payload（票据不参与差异计算）。
          parsed = parseMaintenanceGoal(goal.replace(/\s+$/, '') + '\nticket=preview')
        }
        if (!parsed.ok) {
          return send(res, 400, { ok: false, error: `maintenance 的 goal 不合法：${parsed.error}` })
        }
        const verb = String((parsed.spec && parsed.spec.verb) || '').toLowerCase()
        if (verb !== 'config-set') return send(res, 200, { ok: false, error: '仅支持 config-set' })
        // v2.7.0（复审 P1）：预览在 Host 进程内算，读的是 Host 的 cordis.patch.yml；
        // 目标副机的配置可能与 Host 不同。多机场景下如实告知，不拿本机 diff 冒充目标机结果。
        const targetMachine = String(body.machine || '').trim()
        const selfMachine = String(cfg.machine || '').trim()
        if (targetMachine && selfMachine && targetMachine.toLowerCase() !== selfMachine.toLowerCase()) {
          return send(res, 200, {
            ok: true,
            remote: true,
            target: targetMachine,
            self: selfMachine,
            changesList: [],
            note: `预览只反映本机（${selfMachine}）的 cordis.patch.yml；实际 config-set 写的是 ${targetMachine} 的配置。请在副机上本机预览，或按目标机实际配置核对后再派工。`,
          })
        }
        const verbs = await getDiffVerbs()
        if (!verbs) return send(res, 200, { ok: false, error: 'maint-write-disabled' })
        let out
        try {
          out = await verbs.run('config-set', { ...(parsed.spec.payload || {}), verb: 'config-set', dryRun: true }, { taskId: 'ui-config-diff' })
        } catch (err) {
          return send(res, 200, { ok: false, error: `预览失败：${(err && err.message) || err}` })
        }
        if (!out || out.ok !== true) {
          return send(res, 200, { ok: false, error: (out && (out.reason || out.error)) || 'config-diff-failed', note: out && out.note })
        }
        return send(res, 200, { ok: true, changesList: Array.isArray(out.changesList) ? out.changesList : [], note: out.note })
      },
    },
    {
      // 面板批准 agent 任务：指纹由副机从可信看板任务原文重算，Host 不接受调用方自报 fp。
      path: '/api/board/ui/agent-approve',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
        const body = await readJson(req)
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { ok: false, error: 'invalid json' })
        if (Object.keys(body).some((key) => key !== 'machine' && key !== 'taskId')) {
          return send(res, 400, { ok: false, error: 'approve-fields-invalid' })
        }
        const machine = String(body.machine || '').trim().toLowerCase()
        if (!machine) return send(res, 400, { ok: false, error: 'machine-required' })
        if (/[\s\x00-\x1f\x7f]/.test(machine)) return send(res, 400, { ok: false, error: 'machine-invalid' })
        const taskId = typeof body.taskId === 'string' ? body.taskId : ''
        if (!taskId || taskId.length > 80 || /[\s\x00-\x1f\x7f]/.test(taskId)) {
          return send(res, 400, { ok: false, error: 'task-id-invalid' })
        }
        if (machine === String((cfg && cfg.machine) || '').trim().toLowerCase()) {
          return send(res, 400, { ok: false, error: 'machine-is-self', message: '不能对本机派维护任务' })
        }

        // v2.8.17（G-01/P3-3）：派发前先确认目标任务确实属于这台机器且可审批，
        // 不把跨机/不存在的 taskId 白派成一条 maint 任务再等 25 秒。
        let target = null
        try {
          const snap = await readBoardSnapshot({ timeoutMs: 8000 })
          target = snap && snap.tasks && snap.tasks[taskId]
        } catch {
          return send(res, 502, {
            ok: false,
            confirmed: false,
            error: 'board-read-failed',
            message: '读取看板失败，未派发批准任务',
            machine,
          })
        }
        if (!target || typeof target !== 'object') {
          return send(res, 400, { ok: false, confirmed: false, error: 'approve-task-not-found', machine, taskId })
        }
        if (String(target.mode || '') !== 'agent') {
          return send(res, 400, { ok: false, confirmed: false, error: 'approve-not-agent', machine, taskId })
        }
        if (String(target.machine || '').trim().toLowerCase() !== machine) {
          return send(res, 400, { ok: false, confirmed: false, error: 'approve-machine-mismatch', machine, taskId })
        }
        const targetStatus = String(target.status || '')
        if (targetStatus !== 'queued' && targetStatus !== 'blocked') {
          return send(res, 400, { ok: false, confirmed: false, error: 'approve-task-terminal', status: targetStatus, machine, taskId })
        }
        const targetReasons = target.result && Array.isArray(target.result.reasons) ? target.result.reasons : []
        if (String(target.reason || '') !== 'agent-approval-required' && !targetReasons.includes('agent-approval-required')) {
          return send(res, 400, { ok: false, confirmed: false, error: 'approve-not-required', machine, taskId })
        }

        trace(`agent approval request source=panel machine=${machine} taskId=${taskId}`)
        const out = await dispatchMaint(machine, 'approve', { verb: 'approve', taskId }, '批准 agent 任务')
        if (out.ok === false) return send(res, 200, { ok: false, confirmed: false, ...out })
        const task = await waitBoardTask(out.taskId, 25000)
        const status = String((task && task.status) || 'timeout')
        const note = String((task && task.note) || '')
        if (!task) {
          return send(res, 200, {
            ok: false,
            confirmed: false,
            taskId: out.taskId,
            status: 'timeout',
            message: '已派发但未确认，请到板上查看任务状态',
            machine,
          })
        }
        if (status !== 'done') {
          return send(res, 200, {
            ok: false,
            confirmed: false,
            error: String(task.error || status),
            message: note || `批准维护任务未完成（${status}）`,
            taskId: out.taskId,
            status,
            note,
            machine,
          })
        }
        const receipt = /(?:^|\s)approval-persisted\b([^\r\n]*)/.exec(note)
        const receiptTaskId = receipt && /\btaskId=([^\s]+)/.exec(receipt[1])
        if (task.maint_receipt_verified !== true
          || !receipt || !receiptTaskId || receiptTaskId[1] !== taskId) {
          return send(res, 200, {
            ok: false,
            confirmed: false,
            error: 'approve-unconfirmed',
            taskId: out.taskId,
            status: 'unconfirmed',
            message: '维护任务已完成，但回执未确认审批记录落盘；请到板上检查任务回执',
            note,
            machine,
          })
        }
        return send(res, 200, {
          ok: true,
          confirmed: true,
          taskId: out.taskId,
          status: 'done',
          note,
          machine,
        })
      },
    },
    {
      // v2.7.18：面板机器卡「安装更新」——宿主凭本机私钥签票，把 upgrade 任务投到板子。
      path: '/api/board/ui/node-upgrade',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
        let body = {}
        try { body = await readJson(req) } catch { return send(res, 400, { ok: false, error: 'invalid json' }) }
        const machine = String((body && body.machine) || '').trim()
        if (!machine) return send(res, 400, { ok: false, error: 'machine-required' })
        const picked = pickLatestTarball((cfg && cfg.maintenancePkgDir) || '', (cfg && cfg.trustedPackages), { allowUntrustedPackages: !!(cfg && cfg.allowUntrustedPackages === true) })
        if (!picked.ok) return send(res, 200, { ok: false, error: picked.error, message: picked.message, hint: picked.hint || '', dir: picked.dir })
        // v2.8.0（FIX-02）：先记升级前的实例号 —— 自证信号是「实例号变了」，必须在派发前取。
        const before = await probeNodeVersion(machine, 12000)
        const out = await dispatchMaint(machine, 'upgrade', { verb: 'upgrade', file: picked.file, sha256: picked.sha }, `安装 ${picked.version}`)
        if (out.ok === false) return send(res, 200, { ok: false, ...out, version: picked.version, file: picked.file, sha256: picked.sha })
        // v2.7.21：等任务终态，再读一次运行版本，把「已装待重启 / 装失败」讲清楚。
        const task = await waitBoardTask(out.taskId, 25000)
        const parsed = nodeParseNote(task && task.note)
        const probe = await probeNodeVersion(machine, 12000)
        const installed = parsed.version || ''
        const running = probe.plugin || parsed.plugin || ''
        const note = !task
          ? '已派发但 25 秒内未见终态（副机可能不在线），请稍后看任务列表 / 按 opId 复查'
          : String(task.status) !== 'done'
            ? `安装未成功（${task.status}）：${nodeOneLine(parsed.note || (task && task.note) || '', 180)}`
            : installed
              ? `已装 v${installed}，${running ? `当前仍跑 v${running}` : '运行版本暂不可达'}（实例 ${probe.inst || '?'}）`
              : `安装脚本已回报完成，但没读到版本（实例 ${probe.inst || '?'}）`
        // v2.8.0（FIX-02）：升级也交给 op 状态机自证。旧实现只做一次 25 秒快照：
        // 「装好了、还没重启」这种最常见的中间态只能靠一次性 pendingRestart 猜，
        // 面板也不会继续复查。现在返回 opId，面板按它轮询到 verified / pending-restart。
        const store = nodeOpsStore()
        const op = store.start({
          kind: 'upgrade', machine, taskId: out.taskId, before, installed, note: '升级已派发',
        })
        const view = await store.advance(op.opId)
        const taskFailed = Boolean(task && (task.status === 'failed' || task.status === 'blocked'))
        return send(res, 200, {
          ok: !taskFailed, ...out, version: picked.version, file: picked.file, sha256: picked.sha,
          taskStatus: (task && task.status) || 'timeout', installed, running, inst: probe.inst || '',
          opId: op.opId, verified: !!view.verified,
          pendingRestart: !!view.pendingRestart, watching: !view.done, phase: view.phase,
          after: view.after || null, probes: view.probes,
          note: view.note ? `${note}；${view.note}` : note,
        })
      },
    },
    {
      // v2.7.18：面板机器卡「重启 DSH」。
      path: '/api/board/ui/node-restart',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
        let body = {}
        try { body = await readJson(req) } catch { return send(res, 400, { ok: false, error: 'invalid json' }) }
        const machine = String((body && body.machine) || '').trim()
        if (!machine) return send(res, 400, { ok: false, error: 'machine-required' })
        // v2.7.21：先记下重启前的实例号，派发后等终态、再探测，回执里直接说「真换了没有」。
        const before = await probeNodeVersion(machine, 12000)
        const out = await dispatchMaint(machine, 'restart', { verb: 'restart' }, '重启 DSH')
        if (out.ok === false) return send(res, 200, { ok: false, ...out, before })
        const task = await waitBoardTask(out.taskId, 25000)
        const status = String((task && task.status) || 'timeout')
        const store = nodeOpsStore()
        const op = store.start({ kind: 'restart', machine, taskId: out.taskId, before, note: '重启已派发' })
        // 助手明确回报失败（没排上）：不必继续探测，直接把原因说清楚。
        if (task && status !== 'done') {
          const failed = await store.advance(op.opId)
          return send(res, 200, {
            ok: false, verified: false, watching: false, opId: op.opId, before,
            taskStatus: status, error: status === 'blocked' ? 'restart-blocked' : 'restart-not-run',
            note: failed.note,
          })
        }
        // 推进一次：任务已 done ⇒ 进入 probing 并做第一次实例号探测（≤10s）。
        const view = await store.advance(op.opId)
        return send(res, 200, {
          ok: true, ...out, opId: op.opId, verified: !!view.verified, pendingRestart: !!view.pendingRestart,
          watching: !view.done, phase: view.phase, before, after: view.after || null,
          probes: view.probes, taskStatus: status,
          note: view.note || `重启已派发（实例 ${(before && before.inst) || '?'}），DSH 冷启动通常 1–6 分钟；面板会按 opId 继续复查`,
        })
      },
    },
    {
      // v2.7.25：重启后台观察的进度（只读）。面板在 node-restart 之后轮询它。
      path: '/api/board/ui/node-restart-status',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'GET') return send(res, 405, { ok: false, error: '只支持 GET' })
        let m = ''
        try {
          m = new URL(String(req.url || ''), 'http://127.0.0.1').searchParams.get('machine') || ''
        } catch { m = '' }
        const key = watchKey(m)
        if (!key) return send(res, 400, { ok: false, error: 'machine-required' })
        const e = nodeOpsStore().latest(key)
        if (!e) return send(res, 200, { ok: true, watching: false, verified: false, phase: 'none', note: '' })
        // SEC-24-03 / v2.10.0（外审 P1-05）：只有带面板自定义头（x-dsh-team-ui: 1）
        // 且携带每进程会话令牌（x-board-ui-session）的面板请求、或进程内直调才推进状态机；
        // 仅凭 x-dsh-team-ui 不够（可被本机非面板页面/恶意扩展伪造）。无头 GET 仅返回只读快照。
        const canAdvance = !(req && req.socket && req.socket.remoteAddress)
          || (String((req.headers && req.headers['x-dsh-team-ui']) || '') === '1'
            && uiSessionMatches(req.headers && req.headers['x-board-ui-session']))
        const v = canAdvance ? await nodeOpsStore().advance(e.opId) : e
        return send(res, 200, {
          ok: true,
          opId: v.opId,
          watching: !v.done,
          verified: !!v.verified,
          pendingRestart: !!v.pendingRestart,
          phase: v.phase,
          before: v.before || null,
          after: v.after || null,
          probes: v.probes || 0,
          elapsedMs: v.elapsedMs,
          note: v.note || '',
        })
      },
    },
    {
      // v2.8.0（FIX-02）：按 opId 推进/查询节点操作（重启、升级、探测）。
      // 面板拿到 opId 后每 3s 调一次；服务端每次调用推进一小步（≤10s），
      // 因此 HTTP 始终快速返回，长任务（DSH 冷启动 1–6 分钟）靠轮询完成。
      path: '/api/board/ui/node-op',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'GET') return send(res, 405, { ok: false, error: '只支持 GET' })
        let opId = ''
        let machine = ''
        try {
          const u = new URL(String(req.url || ''), 'http://127.0.0.1')
          opId = u.searchParams.get('opId') || ''
          machine = u.searchParams.get('machine') || ''
        } catch { /* 保持空串 */ }
        const store = nodeOpsStore()
        let op = opId ? store.get(opId) : store.latest(machine)
        if (!op) return send(res, 404, { ok: false, error: 'op-not-found', hint: '操作记录已过期（10 分钟）或 opId 不对' })
        // SEC-24-03 / v2.10.0（外审 P1-05）：同上，须同时带面板头与会话令牌才推进状态机。
        const canAdvance = !(req && req.socket && req.socket.remoteAddress)
          || (String((req.headers && req.headers['x-dsh-team-ui']) || '') === '1'
            && uiSessionMatches(req.headers && req.headers['x-board-ui-session']))
        const view = canAdvance ? await store.advance(op.opId) : op
        return send(res, 200, { ok: true, ...view })
      },
    },
    {
      // v2.7.18：机器卡「刷新版本」——读动词不需要票据。
      // v2.8.0（FIX-02）：以前只建单就返回 board 数据，面板拿不到版本 —— 现在真探测。
      path: '/api/board/ui/node-version',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') return send(res, 405, { ok: false, error: '只支持 POST' })
        let body = {}
        try { body = await readJson(req) } catch { return send(res, 400, { ok: false, error: 'invalid json' }) }
        const machine = String((body && body.machine) || '').trim()
        if (!machine) return send(res, 400, { ok: false, error: 'machine-required' })
        const out = await probeNodeVersion(machine, 12000)
        return send(res, 200, {
          ok: !!out.ok,
          machine,
          inst: out.inst || '',
          plugin: out.plugin || '',
          version: out.version || '',
          status: out.status || 'timeout',
          note: out.note || '',
          ...(out.ok ? {} : { error: out.error || 'probe-failed', message: out.message || '' }),
        })
      },
    },    {
      // v2.6.29（U-4）：本机 worker 的运行状态（面板小卡的数据源）。只读。
      path: '/api/board/ui/worker-status',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'GET') {
          return send(res, 405, { ok: false, error: '只支持 GET' })
        }
        const workerMode = cfg.workerMode
        // workerMode=off 或装配失败：面板整卡不渲染（enabled:false），不报错。
        if (workerMode === 'off' || !workerRuntime || !workerRuntime.worker) {
          return send(res, 200, { ok: true, enabled: false, workerMode })
        }
        let raw = {}
        try {
          raw = workerRuntime.status() || {}
        } catch {
          raw = {}
        }
        const jobs = Array.isArray(raw.jobs) ? raw.jobs : []
        const first = jobs[0] || null
        const pollMs = Number(raw.pollMs) || 0
        const lastTickAt = Number(raw.lastTickAt) || 0
        const nowMs = Number(raw.now) || Date.now()
        const nextPollMs = lastTickAt ? Math.max(0, pollMs - (nowMs - lastTickAt)) : pollMs
        return send(res, 200, {
          ok: true,
          enabled: true,
          workerMode,
          status: {
            mode: raw.mode || workerMode,
            running: Boolean(raw.running),
            currentTask: first
              ? { taskId: first.taskId, title: first.title || '', mode: first.mode || '', elapsedMs: Number(first.elapsedMs) || 0 }
              : null,
            nextPollMs,
            lastError: String(raw.lastError || ''),
          },
        })
      },
    },
    {
      // v2.6.29（U-4）：drain / resume。只做 UI 接出，不改 worker 的语义。
      path: '/api/board/ui/worker-control',
      handler: async (req, res) => {
        if (String(req.method || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const body = await readJson(req)
        if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: '需要 JSON：{ action }' })
        const action = String(body.action || '')
        if (action !== 'drain' && action !== 'resume') {
          return send(res, 400, { ok: false, error: 'action 只允许 drain / resume' })
        }
        if (!workerRuntime || !workerRuntime.worker) {
          return send(res, 200, { ok: false, error: 'worker 未初始化' })
        }
        // v2.7.0（P-2 关联）：tools.restrict 失效时审批门已不可信，与 worker_control 工具同口径
        // 一律拒绝控制类动作（否则面板可以绕过「会话自批」那条 P1 的封堵）。
        try {
          const st = typeof workerRuntime.status === 'function' ? workerRuntime.status() : {}
          if (st && st.agentRestrictBroken) {
            return send(res, 403, {
              ok: false,
              error: 'agent-restrict-broken',
              reason: 'approval gate unavailable; restart the plugin/DSH after fixing tools.restrict',
            })
          }
        } catch {
          /* status() 不可读时按未失效继续，避免控制按钮整体不可用 */
        }
        try {
          if (action === 'drain') {
            const timeoutMs = Number(body.timeoutMs)
            const out = await workerRuntime.worker.drain(Number.isFinite(timeoutMs) ? { timeoutMs: Math.max(0, timeoutMs) } : {})
            return send(res, 200, out)
          }
          return send(res, 200, workerRuntime.worker.resume())
        } catch (err) {
          return send(res, 200, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      path: '/api/board/ui/pair',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'POST') {
          return send(res, 405, { ok: false, error: '只支持 POST' })
        }
        const stripHostPort = (h) => {
          const s = String(h || '').trim().toLowerCase()
          const br = s.match(/^(\[[^\]]+\])(?::\d+)?$/)
          if (br) return br[1]
          const v4 = s.match(/^([^:]+):\d+$/)
          if (v4) return v4[1]
          return s
        }
        const hName = stripHostPort((req && req.headers && req.headers.host) || '')
        const hLoop = !hName || hName === '127.0.0.1' || hName === 'localhost' || hName === '[::1]' || hName === '::1'
        const ra = req && req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : ''
        const pLoop = !ra || ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1'
        if (!hLoop || !pLoop) {
          return send(res, 403, { ok: false, error: 'forbidden', why: 'loopback-only', hint: '扫码配对接口仅允许本机回环访问' })
        }
        if (soloReady) {
          try {
            await soloReady
          } catch { /* ignore */ }
        }
        if (soloBoard) {
          return send(res, 400, {
            ok: false,
            error: 'solo-board',
            hint: '当前为 solo 本机板（127.0.0.1），不支持手机扫码接入；请先配置主机局域网板子与 admin token',
          })
        }
        if (!cfg.token) {
          return send(res, 400, {
            ok: false,
            error: 'no-admin-token',
            hint: '未配置 admin token，无法生成手机配对码',
          })
        }
        const lan = listLanAddresses()
        if (!lan.length) {
          return send(res, 400, {
            ok: false,
            error: 'no-lan-address',
            hint: '未检测到可用局域网 IPv4 地址（已过滤回环与虚拟网卡），无法生成手机可访问的二维码',
          })
        }
        const body = (await readJson(req)) || {}
        const role = String(body.role || 'operator').trim()
        if (role !== 'operator' && role !== 'viewer') {
          return send(res, 400, { ok: false, error: 'invalid-role', hint: 'role 仅支持 operator 或 viewer' })
        }
        const targetBoard = String((await baseUrl()) || '').trim().replace(/\/+$/, '')
        if (!targetBoard) {
          return send(res, 502, { ok: false, error: 'board-unreachable', hint: '找不到可用板子地址' })
        }
        let issued
        try {
          issued = await createPairCode({
            boardUrl: targetBoard,
            token: cfg.token,
            role,
            timeoutMs: cfg.timeoutMs,
          })
        } catch (err) {
          const st = Number(err && err.status) || 502
          const msg = (err && err.body && (err.body.hint || err.body.error)) || (err && err.message) || '生成配对码失败'
          return send(res, st, {
            ok: false,
            error: (err && err.body && err.body.error) || 'pair-code-failed',
            hint: st === 403 ? '当前配置的 token 不是 admin token，无法生成手机配对码' : msg,
          })
        }
        let proto = 'http:'
        let port = '8965'
        try {
          const u = new URL(targetBoard)
          proto = u.protocol
          port = u.port || (u.protocol === 'https:' ? '443' : '80')
        } catch { /* fallback */ }
        const lanUrls = lan.map((item) => ({
          iface: item.iface,
          ip: item.ip,
          label: item.label,
          url: `${proto}//${item.ip}:${port}`,
        }))
        const reqIp = String(body.lan_ip || '').trim()
        const matchedLan = reqIp ? lanUrls.find((x) => x.ip === reqIp) : null
        let targetIsLoop = false
        try {
          targetIsLoop = isLoopbackOrUnspecifiedHost(new URL(targetBoard).hostname)
        } catch {
          targetIsLoop = true
        }
        const chosenUrl = matchedLan
          ? matchedLan.url
          : (!targetIsLoop ? targetBoard.replace(/\/+$/, '') : lanUrls[0].url)
        const boardName = String(cfg.machineAlias || cfg.machine || os.hostname() || 'host').trim().slice(0, 32)
        const payload = buildPairPayload({
          url: chosenUrl,
          code: issued.code,
          role: issued.role || role,
          name: boardName,
        })
        const svg = payloadToQrSvg(payload)
        const warnings = []
        if (cfg.workerMode !== 'on') {
          // v2.10.4（Issue #10-2）：不再提示打开已失效的 autoDispatch 开关。任务由各机内置
          // Worker 认领：本机不是 Worker 时，只提醒「需要至少一台机器开启 workerMode: on」。
          warnings.push('当前主机未开启本机 Worker（workerMode 不是 on）：手机建单后进入 queued，由任一开启 workerMode: on 的机器认领；任务没人领时可把本机设 workerMode: on 或在副机启用 Worker')
        }
        if (lanUrls.length > 1) {
          warnings.push('检测到多个局域网地址，如手机无法连通可切换下方地址重试')
        }
        return send(res, 200, {
          ok: true,
          code: issued.code,
          expires_at: issued.expires_at,
          ttl: issued.ttl || 120,
          role: issued.role || role,
          payload,
          svg,
          lan_urls: lanUrls,
          board_name: boardName,
          warnings,
        })
      },
    },
    {
      path: '/api/board/ui/pet.png',
      handler: async (req, res) => {
        const m = String((req && req.method) || 'GET').toUpperCase()
        if (m !== 'GET' && m !== 'HEAD') {
          send(res, 405, { ok: false, error: '只支持 GET/HEAD' })
          return
        }
        if (!cfg.petImage) {
          send(res, 404, {
            ok: false,
            error: '没有桌宠立绘（请检查插件资源或配置）',
          })
          return
        }
        const petPathStr = String(cfg.petImage)
        if (/^[\\/]{2}/.test(petPathStr) || /^\\\\[.?]\\/.test(petPathStr)) {
          send(res, 404, { ok: false, error: '没有桌宠立绘（不支持 UNC/设备路径）' })
          return
        }
        const MAX_PET_IMAGE_BYTES = 8 * 1024 * 1024
        if (!/\.(png|jpg|jpeg|webp)$/i.test(petPathStr)) {
          send(res, 404, { ok: false, error: '没有桌宠立绘（不支持的文件格式）' })
          return
        }
        const detectPetMime = (b) => {
          if (!Buffer.isBuffer(b) || b.length < 4) return ''
          if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
              b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png'
          if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
          if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' &&
              b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
          return ''
        }
        let fh = null
        try {
          const lst = await fs.promises.lstat(cfg.petImage)
          if (lst.isSymbolicLink() || !lst.isFile() || lst.size <= 0 || lst.size > MAX_PET_IMAGE_BYTES) {
            send(res, 404, { ok: false, error: '没有桌宠立绘（文件不可用或超过大小上限）' })
            return
          }
          const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
          fh = await fs.promises.open(cfg.petImage, openFlags)
          const fst = await fh.stat()
          if (!fst.isFile() || fst.size <= 0 || fst.size > MAX_PET_IMAGE_BYTES) {
            send(res, 404, { ok: false, error: '没有桌宠立绘（文件不可用或超过大小上限）' })
            return
          }
          const buf = await fh.readFile()
          const contentType = detectPetMime(buf)
          if (!contentType) {
            send(res, 404, { ok: false, error: '没有桌宠立绘（文件内容不是受支持的图片格式）' })
            return
          }
          res.writeHead(200, {
            'content-type': contentType,
            'cache-control': 'no-cache',
            'content-length': buf.length,
            'x-content-type-options': 'nosniff',
          })
          res.end(m === 'HEAD' ? undefined : buf)
        } catch {
          trace('pet.png read failed: ' + String(cfg.petImage))
          send(res, 404, { ok: false, error: '没有桌宠立绘（请检查插件资源或配置）' })
        } finally {
          if (fh) { try { await fh.close() } catch { /* ignore */ } }
        }
      },
    },
  ]

  // v1.3.7（三方复审 安全 F1）：这 12 条路由挂在 DSH 的 webserver 上，宿主只做了登录态，
  // 而它们是**同一台机器上的执行入口**：POST /create 可以带 mode=exec + dispatch=auto，
  // 调度器随后就会让 worker 跑任意 PowerShell。以前既不看 Origin 也不看 Host、更不要求
  // JSON，任意网页一个 simple POST 就能借道 —— 未鉴权 CSRF → RCE。
  //
  // 三道闸门（都不需要新密码，也不会把浏览器里的正常操作挡掉）：
  //   1) Host 必须是回环（可用 uiAllowedHosts 白名单放开内网访问），挡 DNS rebinding；
  //   2) 带 Origin 的请求必须与 Host 同源（跨站请求一律拒绝）；
  //   3) 写操作必须带自定义头 x-dsh-team-ui: 1 —— 浏览器对跨站请求不能加自定义头，
  //      没有预检就发不出去；同时要求 content-type: application/json。
  const uiAllowedHosts = new Set(
    (Array.isArray(cfg.uiAllowedHosts) ? cfg.uiAllowedHosts : [])
      .map((x) => String(x || '').trim().toLowerCase())
      .filter(Boolean),
  )
  let lastUiDenyTrace = 0
  const doctorRescueCache = { at: 0, value: null }
  // v2.8.0（FIX-14）：写型路由清单仍在一处声明，但注册时把 `write` 元数据带给宿主
  // （webServer.register 的 route 对象）——测试因此可以「从实际注册的路由」推导清单，
  // 不必再手抄一份（旧测试手抄两份，漏一条就永远是绿的）。
  const UI_WRITE_ROUTES = Object.freeze([
    '/api/board/ui/assess',
    '/api/board/ui/dispatch-pause',
    '/api/board/ui/say',
    '/api/board/ui/claim',
    '/api/board/ui/release',
    '/api/board/ui/retry',
    '/api/board/ui/untake',
    '/api/board/ui/create',
    '/api/board/ui/attach',
    '/api/board/ui/mark',
    '/api/board/ui/alias',
    '/api/board/ui/machine-alias',
    '/api/board/ui/forget-machine',
    '/api/board/ui/caps-apply',
    '/api/board/ui/stress-test',
    '/api/board/ui/stress-cancel',
    '/api/board/ui/config-diff',
    '/api/board/ui/worker-control',
    '/api/board/ui/agent-approve',
    // v2.7.25（安全审计 BLOCKER-4）：这 5 条是写型/建单型路由，以前漏在表外 ——
    // GET 不经方法闸，只靠 handler 各自 405（少一道纵深，且 <img> 型 CSRF 可打）。
    '/api/board/ui/node-upgrade',
    '/api/board/ui/node-restart',
    '/api/board/ui/node-version',
    '/api/board/ui/caps-probe',
    '/api/board/ui/workload-probe',
    '/api/board/ui/pair',
  ])
  const UI_WRITE_PATHS = new Set(UI_WRITE_ROUTES)
  // FIX-01（2.8.24，P1）：每进程会话令牌。由宿主在渲染面板页时注入 window.__DSH_UI_SESSION__
  // （或运维设 DSH_UI_SESSION_TOKEN），服务端在此读取并要求写请求携带；不落盘。
  const UI_SESSION_TOKEN = String(process.env.DSH_UI_SESSION_TOKEN || '').trim() || randomBytes(16).toString('hex')
  // v2.10.0（外审 P1-05）：会话令牌用常量时间比对（长度不同直接 false）。
  function uiSessionMatches(value) {
    const got = String(value || '')
    if (!UI_SESSION_TOKEN) return false
    try {
      const a = Buffer.from(got, 'utf8')
      const b = Buffer.from(UI_SESSION_TOKEN, 'utf8')
      return a.length === b.length && timingSafeEqual(a, b)
    } catch {
      return false
    }
  }
  function uiGuard(req) {
    const headers = (req && req.headers) || {}
    const method = String((req && req.method) || 'GET').toUpperCase()
    const host = String(headers.host || '').toLowerCase()
    const brHost = host.match(/^(\[[^\]]+\])(?::\d+)?$/)
    const v4Host = host.match(/^([^:]+):\d+$/)
    const hostName = brHost ? brHost[1] : (v4Host ? v4Host[1] : host)
    const loopback = hostName === '127.0.0.1' || hostName === 'localhost' || hostName === '[::1]' || hostName === '::1'
    if (!loopback && !uiAllowedHosts.has(host) && !uiAllowedHosts.has(hostName)) return 'host'
    const origin = String(headers.origin || '')
    if (origin) {
      let oHost = ''
      try {
        oHost = new URL(origin).host.toLowerCase()
      } catch {
        return 'origin'
      }
      if (oHost !== host) return 'origin'
    }
    // FIX-01（2.8.24，P1）：真实 HTTP 请求（有 socket）时：
    //   · 当 Host 声明为回环地址时，socket 对端也必须是回环，挡住远端/DNS-rebinding 伪装 Host；
    //   · 当 Host 显式命中 uiAllowedHosts 时，允许内网对端访问（写请求仍需 session + token + Origin）；
    //   · 写请求一律校验每进程会话令牌（注意：当未通过宿主注入而启用 /session 引导时，本机回环进程
    //     与宿主同处本机信任边界内，令牌主要用于防跨站/远端浏览器滥用，而非隔离本机同用户进程）。
    // 无 socket 的进程内直调（测试/内部复用）保持旧行为，不误杀。
    const rsock = req && req.socket
    if (rsock !== undefined) {
      if (!rsock || !rsock.remoteAddress) return 'peer'
      const ra = String(rsock.remoteAddress)
      const peerLoop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1'
      const hostExplicitlyAllowed = !loopback && (uiAllowedHosts.has(host) || uiAllowedHosts.has(hostName))
      if (!peerLoop && !hostExplicitlyAllowed) return 'peer'
      if (UI_SESSION_TOKEN && method !== 'GET' && method !== 'HEAD') {
        if (!uiSessionMatches(headers['x-board-ui-session'])) return 'session'
      }
    }
    let pathname = ''
  try {
    pathname = new URL(String((req && req.url) || '/'), 'http://x').pathname
  } catch {
    pathname = '/'
  }
    if ((method === 'GET' || method === 'HEAD') && UI_WRITE_PATHS.has(pathname)) return 'method'
    if (method !== 'GET' && method !== 'HEAD') {
      if (String(headers['x-dsh-team-ui'] || '') !== '1') return 'token'
      const ct = String(headers['content-type'] || '').toLowerCase()
      if (!ct.includes('application/json')) return 'content-type'
    }
    return ''
  }

  // 集中兜底：任何 UI 路由 handler 的同步抛错或异步 rejection 都不得冒泡成
  // unhandledRejection（Node 22 默认 --unhandled-rejections=throw 会终止宿主进程）。
  // 这里是唯一收口点，避免逐个 handler 各写一套 try/catch（拆东墙补西墙）。
  function replyHandlerError(req, res, err) {
    try {
      trace('ui handler error ' + String((req && req.method) || '') + ' '
        + String((req && req.url) || '') + '：' + String((err && (err.stack || err.message)) || err))
    } catch {
      /* 日志失败不影响收尾 */
    }
    try {
      if (!res.headersSent) send(res, 500, { ok: false, error: 'internal' })
      else if (!res.writableEnded) res.end()
    } catch {
      /* 连接已销毁 */
    }
  }

  try {
    for (const r of routes) {
      const handler = (req, res) => {
        const deny = uiGuard(req)
        if (deny) {
          if (Date.now() - lastUiDenyTrace > 60000) {
            lastUiDenyTrace = Date.now()
            trace('ui guard 拒绝 ' + String((req && req.method) || '') + ' ' + String((req && req.url) || '')
              + '：' + deny + '（Host=' + String((req && req.headers && req.headers.host) || '')
              + ' Origin=' + String((req && req.headers && req.headers.origin) || '') + '）')
          }
          res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: false, error: 'forbidden', why: deny }))
          return
        }
        let out
        try {
          out = r.handler(req, res)
        } catch (err) {
          replyHandlerError(req, res, err)
          return
        }
        // handler 是 async 时返回 Promise：挂 catch 后返回**已处理**的链，
        // 避免把原始 rejected promise 交回宿主形成二次 unhandledRejection。
        if (out && typeof out.then === 'function') {
          return out.catch((err) => replyHandlerError(req, res, err))
        }
        return out
      }
      try {
        // v2.8.0（FIX-14）：route 对象带 write 元数据，宿主/测试都能读到真实清单。
        disposers.push(ctx.webServer.register({ kind: 'exact', path: r.path, write: UI_WRITE_PATHS.has(r.path), handler }))
        trace(`route registered ${r.path}`)
      } catch (err) {
        const msg = String((err && err.message) || err)
        if (!/duplicate .* route/i.test(msg)) throw err
        degradedRoutes.push(r.path)
        trace(`route SKIPPED ${r.path}：${msg}（旧实例没回收，本实例降级加载）`)
        // 占位：回滚时不需要释放（这条本来就没注册成功）
        disposers.push(() => {})
      }
    }
  } catch (err) {
    // 半装载必须整体回滚：否则这次 apply 虽然失败了，已经注册的工具/路由还挂在宿主上，
    // 下一次装载会撞上自己上次留下的东西（2026-11-07 面板重载实测：上一实例的路由没回收，
    // 新实例第一条路由就 throw，插件面板直接 failed，只能重启 DSH）。
    soloAbandoned = true
    if (soloBoard) {
      try { soloBoard.close() } catch { /* 已关闭 */ }
      soloBoard = null
    }
    trace(`route register FAILED: ${(err && err.message) || err}`)
    trace(`apply aborted before ready, rolling back ${disposers.length} resource(s)`)
    for (const d of disposers) {
      try {
        if (typeof d === 'function') d()
      } catch {
        /* 已释放 */
      }
    }
    disposers.length = 0
    // 事件订阅同样要退订：它比路由注册得早，回滚范围必须覆盖到
    try {
      if (typeof agentUnsub === 'function') agentUnsub()
    } catch {
      /* 已释放 */
    }
    agentUnsub = null
    portedAgents.clear()
    if (err && /duplicate .* route/.test(String(err.message || ''))) {
      trace('提示：/api/board/ui/* 上还有上一个实例没回收的路由 —— 宿主这次卸载没有调用本插件的 cleanup，'
        + '热重载不安全，需要重启 DSH 才能装回 dsh-team。')
    }
    throw err
  }

  if (degradedRoutes.length) {
    trace(`degraded: ${degradedRoutes.length}/${routes.length} 条路由被旧实例占用 —— 工具与调度器已按新代码运行，`
      + '面板可能仍由旧实例应答；重启 DSH 可彻底恢复')
  }
  trace('ready')
  // R4：开机先上报一次配置清单，之后每 10 分钟刷新一次
  reportCaps()
  const capsTimer = setInterval(reportCaps, 10 * 60 * 1000)
  if (capsTimer && typeof capsTimer.unref === 'function') capsTimer.unref()

  // 实时指标：评估过才上报，15 秒一次（内存占用/CPU/磁盘余量）
  reportLive()
  const liveTimer = setInterval(reportLive, 15 * 1000)
  if (liveTimer && typeof liveTimer.unref === 'function') liveTimer.unref()

  // v2.9.5：原 Host→remote-agent 自动派发/同步循环已移除；dispatch=auto 任务由各机内置 worker（workerMode=on）直接认领并回写。
  // v2.10.4（Issue #10-2）：autoDispatch / dispatchRole 旧键彻底失效。旧 profile 仍带这些键时
  // 兼容加载、不崩，但不再静默假装生效——启动时给一条明确的迁移指引。
  const legacySchedKeys = ['autoDispatch', 'dispatchRole'].filter((k) => Object.prototype.hasOwnProperty.call(config, k))
  if (legacySchedKeys.length) {
    trace(`${legacySchedKeys.join('/')} 已不再生效：Host 不自动派工，也没有 owner/observer 调度角色；任务由各机内置 Worker 认领（在需要接单的机器配置 workerMode: on 并重启 DSH）`)
  }

  // v2.6.0：worker 半边。失败只降级、不拖垮 Host 半边与面板。
  // boardUrl 必须用宿主解析后的地址（显式配置 → 自动探测 → solo），不能把空串交给
  // worker 自己猜：旧 dsh-job-worker 会在非 host 机器上回落到作者的内网地址。
  let workerRuntime = null
  const startWorker = async () => {
    try {
      // off 不探测：避免没开 worker 的机器也被 health 探测带进 solo/回环选择。
      if (disposed || cfg.workerMode === 'off') return
      const resolved = String(cfg.boardUrl || '').trim() || (await baseUrl())
      if (disposed) return
      // v2.7.4（治本）：顶层与子块合并转发，避免「写在 team 顶层 worker 读不到」的死锁。
      const workerPayload = buildWorkerPayload(config, {
        boardUrl: resolved || '',
        machine: cfg.machine,
        token: cfg.token,
        timeoutMs: cfg.timeoutMs,
        workerMode: cfg.workerMode,
      })
      // v2.7.4：把 worker 实际生效的写通道/agent 值打进日志（真机上曾出现
      // 「配置文件写着 true、worker 里是 false」而没人发现的情况）。
      try {
        const eff = normalizeWorkerConfig(workerPayload).config
        if (cfg.workerMode !== 'off') {
          const patchPath = path.join(resolveProfileDir(config), 'cordis.patch.yml')
          const warnMsg = maintWriteWarning(eff, patchPath)
          if (warnMsg) trace(warnMsg)
        }
      } catch (err) {
        trace('worker 生效值自检失败：' + String((err && err.message) || err))
      }
      workerRuntime = workerApply(ctx, workerPayload)
      trace('worker mode=' + cfg.workerMode + ' applied board=' + (resolved || '(unresolved)'))
    } catch (err) {
      trace('worker apply FAILED: ' + String((err && err.message) || err))
    }
  }
  // 异步启动：等宿主把 boardUrl 探出来再装配；失败只留日志。
  Promise.resolve().then(startWorker).catch((err) => trace('worker start failed: ' + String((err && err.message) || err)))

  const registerCliCommand = (cliSvc, ownerCtx) => {
    if (!cliSvc || typeof cliSvc.register !== 'function') return
    try {
      const cliDisp = cliSvc.register({
        name: 'board pair',
        description: '生成手机扫码配对二维码',
        run: (args = []) => runBoardPairCli(args, {
          boardUrl: boardBase || cfg.boardUrl,
          token: cfg.token,
          name: cfg.machineAlias || cfg.machine,
          solo: !!soloBoard,
        }),
      })
      if (typeof cliDisp === 'function') {
        if (ownerCtx && typeof ownerCtx.effect === 'function') {
          try {
            ownerCtx.effect(() => cliDisp)
            return
          } catch { /* fallback to disposers */ }
        }
        disposers.push(cliDisp)
      }
    } catch { /* ignore cli register mismatch */ }
  }
  if (ctx) {
    if (typeof ctx.inject === 'function') {
      // DSH 0.3.0-rc.2（Cordis 4.2）：直接读未声明 inject 的 ctx.cli 会抛
      // `cannot get property "cli" without inject`；可选服务按官方 practices
      // 走 ctx.inject(['cli'], ...) 子 fiber，无 cli 服务时静默待机、有则注册。
      try {
        const cliFiber = ctx.inject(['cli'], (cliCtx) => {
          registerCliCommand(cliCtx && cliCtx.cli, cliCtx)
        })
        if (cliFiber && typeof cliFiber.dispose === 'function') {
          disposers.push(() => {
            try { cliFiber.dispose() } catch { /* 已释放 */ }
          })
        } else if (typeof cliFiber === 'function') {
          disposers.push(cliFiber)
        }
      } catch { /* ignore optional cli inject failure */ }
    } else {
      let cliSvc = null
      try {
        cliSvc = typeof ctx.get === 'function' ? ctx.get('cli') : undefined
      } catch {
        cliSvc = null
      }
      if (!cliSvc) {
        try {
          cliSvc = ctx.cli
        } catch {
          cliSvc = null
        }
      }
      registerCliCommand(cliSvc, null)
    }
  }

  try {
    ctx.logger?.info?.('dsh-board ready', { board: boardBase || '(auto)', machine: cfg.machine, tools: tools.length, dispatch: 'worker-pull', workerMode: cfg.workerMode })
  } catch { /* ignore logger access mismatch */ }

  const cleanup = () => {
    // v2.9.2（R4）：Cordis 自动卸载与手动调用返回值可能同时发生，清理必须幂等。
    if (disposed) {
      trace('dispose skipped (already disposed)')
      return
    }
    // 卸载路径必须有日志：2026-11-07 面板"禁用→启用"后的排障里，日志只有 apply 没有 dispose，
    // 看不出到底有没有人调过 cleanup（实际上是宿主没调），只能靠猜。
    trace(`dispose start resources=${disposers.length}`)
    // 复核 #7：先立 disposed 标志 —— 只清定时器的话，已经在飞的那一轮 dispatch/sync
    // 还会继续跑，把任务派出去或者回写板子。
    disposed = true
    soloAbandoned = true
    // v1.3.3（复核 🟡2）：卸载路径上每一步都必须自己兜住异常 —— 以前只要保存状态那一步
    // 抛出来，后面的 disposers、定时器、agent 订阅就全跳过（禁用后旧定时器继续跑）。
    // 现在按"每一段一个 try"，并把失败写进日志（trace 本身也包一层，别让日志再中断清理）。
    const safeStep = (name, fn) => {
      try {
        fn()
      } catch (err) {
        try {
          trace('dispose step failed: ' + name + ' ' + String((err && err.code) || '') + ' ' + String((err && err.message) || err))
        } catch {
          /* 日志都写不了就别再往下拖 */
        }
      }
    }
    safeStep('localResumeTimer', () => {
      if (dispatchState.localResumeTimer) {
        clearTimeout(dispatchState.localResumeTimer)
        dispatchState.localResumeTimer = null
      }
    })
    safeStep('stressJob', () => {
      if (stressJob) {
        const job = stressJob
        stressJob = null
        job.cancelled = true
        if (job.cancelTimer) {
          clearTimeout(job.cancelTimer)
          job.cancelTimer = null
        }
        try { job.kill() } catch { /* 已退出 */ }
        try { job.settle?.({ ok: false, error: 'disposed' }) } catch { /* 已结算 */ }
      }
    })
    // v1.5.0：solo 板子随插件启停；关掉监听，状态文件留在磁盘上下次接着用。
    safeStep('soloBoard', () => {
      if (soloBoard) {
        soloBoard.close()
        soloBoard = null
      }
    })
    // v2.6.0：worker 的 dispose 正常由它自己注册的 ctx.effect 调；这里再兜一层，
    // 防止 worker apply 在注册 effect 之前出错导致主循环没人停。
    safeStep('workerRuntime', () => {
      // 先走 worker 自己的 dispose（摘工具 + 停主循环 + 收 agent 订阅），再兜底 stop。
      if (workerRuntime && typeof workerRuntime.dispose === 'function') {
        workerRuntime.dispose()
      }
      if (workerRuntime && workerRuntime.worker && typeof workerRuntime.worker.stop === 'function') {
        workerRuntime.worker.stop({ waitMs: 2000 }).catch(() => {})
      }
    })
    for (const d of disposers) {
      try {
        if (typeof d === 'function') d()
      } catch {
        /* 已释放 */
      }
    }
    trace(`dispose released resources=${disposers.length}`)
    // #13：定时器和 agent 订阅原先都没人收，重载一次就多一套
    for (const t of [capsTimer, liveTimer]) {
      try {
        if (t) clearInterval(t)
      } catch {
        /* 已释放 */
      }
    }
    safeStep('agentUnsub', () => {
      if (typeof agentUnsub === 'function') agentUnsub()
    })
    agentUnsub = null
    portedAgents.clear()
    trace('dispose done')
  }

  // v2.9.2（R4）：2.9.1 只 return cleanup，宿主不会自动调用；root 上的 agent 监听
  // 生命周期比插件 fiber 更长，重载一次就叠加一份。这里把 cleanup 交给 Cordis：
  // 有 ctx.effect 时由 fiber 托管；没有时退回 dispose 事件。返回值仍保留，兼容
  // plugcheck / reload-smoke 的手动调用（cleanup 已做幂等）。
  try {
    if (typeof ctx.effect === 'function') {
      try {
        ctx.effect(() => cleanup)
      } catch (err) {
        trace('ctx.effect 注册失败，改挂 dispose 事件: ' + String((err && err.message) || err))
        if (typeof ctx.on === 'function') ctx.on('dispose', cleanup)
      }
    } else if (typeof ctx.on === 'function') {
      ctx.on('dispose', cleanup)
    }
  } catch (err) {
    trace('dispose hook register failed: ' + String((err && err.message) || err))
  }
  return cleanup
}

export const shortHelp = () => `${os.hostname()} → board`

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args[0] === 'board' && args[1] === 'pair') {
    runBoardPairCli(args.slice(2))
      .then((code) => process.exit(code))
      .catch((err) => {
        console.error(err && err.message ? err.message : String(err))
        process.exit(1)
      })
  }
}
