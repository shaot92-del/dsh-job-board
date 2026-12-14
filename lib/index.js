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
import { randomUUID, createHash, generateKeyPairSync, createPrivateKey, randomBytes } from 'node:crypto'
import { ensureMaintKeyPair as ensureMaintKeyPairAt, loadPrivateKey as loadMaintPrivateKey } from './worker/maint-key-store.js'
import { signTicket } from './worker/maint-ticket.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerShellTools } from './shell.js'
// 2.8.18：note 截断前先抠出 agent 回答，快照单独下发（否则面板看不到答案）。
import { extractAgentAnswer } from './worker/agent-answer.js'
import { startSoloBoard } from './solo-board.mjs'
import { sleepSync, writeStateJson, withFileLock } from './state-file.mjs'
// v2.6.12：动词表与 mode 判据只此一份（副机 lib/worker/maintenance.js）。
// Host 侧原来自己也硬编码了一份 ['version','status','config','logs'] —— 两份表迟早对不上。
import { MAINTENANCE_VERBS, parseMaintenanceGoal } from './worker/maintenance.js'
// v2.7.0（W4）：运行中版本号的唯一来源（lib/worker/version.js）。
// doctor 的 config-restart-pending 要拿它和 package.json 的 version 对一下。
import { VERSION as WORKER_VERSION } from './worker/version.js'
// v2.6.12：派工判定抽成纯函数（原本内联在 dispatchOnce 里、零断言 —— 审计 P2）
import { canDispatchRemote, isMaintMode, shouldAutoDispatch } from './dispatch-filter.js'
// v2.6.0：worker 半边并进同一个包（同一插件行，workerMode 决定是否启用）。
import { apply as workerApply } from './worker/index.js'
// v2.8.0（FIX-02）：节点操作（重启/升级）自证状态机 —— 纯逻辑，单测不需要板子。
import { createNodeOpStore } from './node-ops.js'
// v2.7.4：团队顶层键也要能进 worker（子块优先、顶层兜底）——见 lib/worker/config.js 的 mergeWorkerPayload 注释。
import { buildWorkerPayload, maintWriteWarning, normalizeConfig as normalizeWorkerConfig } from './worker/config.js'
// v2.7.3：安装清单校验（识别「装了一半」的混合树，见 lib/install-manifest.js 头注释）。
import { verifyInstall, ensureManifest } from './install-manifest.js'
// v2.8.0（A3）：doctor 的清单诊断项抽成纯模块 —— 单测可注入假校验器，且不必在 handler 里重复 import。
import { buildManifestCheck } from './manifest-check.js'
// v2.8.0（A2）：按 taskId 长驻的 Map 必须有界，否则失败任务会把内存只涨不缩。
import { rememberBounded } from './bounded-map.js'
// v2.7.7：远端 stdout 回板路径打码（2.7.6 定向复审 §6 记录的 Host 侧同类缺陷）。
import { maskDetailText, maskReasons } from './worker/result.js'
// v2.8.0（A1）：副机应急命令（启动 DSH / 看重启日志 / 回滚上一版）——纯函数，面板原样转给用户复制。
import { getEmergencyCommands, sanitizeMachineName } from './emergency-commands.js'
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

async function localRemoteAgentRole() {
  try {
    const fp = path.join(os.homedir(), '.dsh-remote-agent', 'instance.json')
    const j = JSON.parse(fs.readFileSync(fp, 'utf8'))
    const r = String((j && j.role) || '').toLowerCase()
    if (r === 'hub' || r === 'both') return r
    if (r === 'worker') return 'worker'
    return ''
  } catch (e) {
    return ''
  }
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
// v2.5.8 结果契约：任务脚本最后打印一行 `DSH_RESULT {"ok":true,"expected":30,"actual":30}`，
// 副机 stdout 会随任务回传到板子；ok=false 或 actual<expected 在面板上看得出，不再只凭"命令返回了"。
function parseDshResult(text, maskOpts = {}) {
  const src = String(text || '')
  const at = src.lastIndexOf('DSH_RESULT')
  if (at < 0) return null
  const open = src.indexOf('{', at + 10)
  if (open < 0) return null
  // 括号配平：值里的 { } 与字符串内的括号都不能提前收尾（同一行后面还有 {} 也能取对）
  let depth = 0
  let inStr = false
  let esc = false
  let end = -1
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) { end = i + 1; break }
    }
  }
  if (end < 0) return null
  try {
    const j = JSON.parse(src.slice(open, end))
    if (!j || typeof j !== 'object' || typeof j.ok !== 'boolean') return null
    const out = { ok: j.ok }
    for (const k of ['expected', 'actual']) {
      const raw = j[k]
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
      if (raw >= 0 && raw <= 1e12) out[k] = raw
    }
    if (Array.isArray(j.reasons)) {
      // v2.7.7：先 mask 再截 120（顺序反了就会把跨边界 token 切成残片）
      out.reasons = maskReasons(j.reasons, { ...maskOpts, max: 5, chars: 120 })
    }
    return out
  } catch (e) {
    return null
  }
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
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`)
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
 * 板子上的规范名是 host / GT14 / MB14 / PC2。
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
  // 与 worker/config.js 的 startsWith 口径一致：xGT14 不是 GT14，避免同一主机在
  // Host 与 worker 上变成两个身份。
  if (/^GT14/i.test(host)) return 'GT14'
  if (/^MB14/i.test(host)) return 'MB14'
  if (/^PC2/i.test(host)) return 'PC2'
  if (/^DESKTOP-/i.test(host) || /^DESKTOP2/i.test(host)) return 'host'
  return host ? host.toLowerCase() : ''
}

export function mapNodeIdToMachine(nodeId, machineMap = MACHINE_BY_HOSTNAME) {
  const id = String(nodeId || '').trim()
  if (!id) return ''
  // 实例 id 形如 gt14/25200-d9cc：board 的 _canon_machine 只看基础机器名；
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
export function pickLatestTarball(dirRaw, trustedPackages) {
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
    realFile = fs.realpathSync(candidate)
    const rel = path.relative(dir, realFile)
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      return { ok: false, error: 'pkg-outside-dir', message: '安装包实际路径不在配置目录内。', file }
    }
    let fd = -1
    try {
      fd = fs.openSync(realFile, 'r')
      if (!fs.fstatSync(fd).isFile()) return { ok: false, error: 'pkg-not-file', message: '安装包不是普通文件。', file }
      sha = createHash('sha256').update(fs.readFileSync(fd)).digest('hex')
    } finally {
      if (fd >= 0) try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  } catch {
    return { ok: false, error: 'pkg-unreadable', message: '安装包不可读。', hint: '检查权限、占用状态与网络盘连接。', file }
  }
  const version = file.match(/-(\d+\.\d+\.\d+)\.tgz$/)[1]
  // R-05（FIX-06，P2）：配置了 trustedPackages 时，要求该版本 sha256 命中白名单，否则拒绝升级。
  // 未配置（undefined/null）= 兼容旧行为；显式传对象（含空对象）即启用——空对象表示「无白名单」→ 拒绝。
  if (trustedPackages !== undefined && trustedPackages !== null) {
    const table = typeof trustedPackages === 'object' ? trustedPackages : {}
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
    maintAuthKeyFile: String(config.maintAuthKeyFile || '').trim(),
    // Host 侧调度器（v2.7.0 P-1）：默认**关**。
    // 旧行为是默认开——装完就自动 take 任务并派给 remote-agent，出厂即无人确认；
    // 盘古审计把它列成 P1（「不经人确认就派工」）。现在要显式 autoDispatch: true 才开，
    // 关掉时看板仍可人工认领/派工，只是不再自动抢队列。
    autoDispatch: config.autoDispatch === true,
    // v1.3.0（#10-2 · 调度所有权）：同一块板子上可能有好几台 Host 都在跑调度器，
    // 谁都可能去 take / untake 同一条任务。约定：只有 owner 派工；observer 只建单、
    // 只读，不 take、不 untake、不代别人改写板子（它自己历史上派出去的任务仍会收尾）。
    // v1.3.3（复核 🟡8）：以前只认严格的 'observer'，写成 Observer / observer 带空格 /
    // readonly 一律静默变 owner —— 一台本想"只建单"的机器会悄悄开始派工。这里做归一化，
    // 拼错的值按 owner 处理但在 ready 前打一行可见的日志（见下方 dispatchRoleNote）。
    dispatchRole: (() => {
      const raw = String(config.dispatchRole == null ? '' : config.dispatchRole).trim().toLowerCase()
      if (!raw || raw === 'owner') return 'owner'
      if (raw === 'observer') return 'observer'
      return 'owner'
    })(),
    // 拼错时的原值，仅供下面那行日志用。
    dispatchRoleRaw: config.dispatchRole == null ? '' : String(config.dispatchRole),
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
    'token', 'boardUrl', 'machine', 'dispatchRole', 'allowedRoots',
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
    } else if (k === 'dispatchRole') {
      cfg.dispatchRole = String(v).toLowerCase() === 'observer' ? 'observer' : 'owner'; cfgFromSaved.add(k)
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
      const r = await fetch(`${c}/api/health`, { signal: AbortSignal.timeout(1500) })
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
    const v = await probeVersions()
    const pwsh = v.pwsh
    const ps5 = v.ps5
    const ff = v.ff
    const py = v.py
    const gpuLine = v.gpuLine
    return {
      machine: cfg.machine,
      alias: cfg.machineAlias,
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
      at: Date.now(),
    }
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
      board: boardBase || '(auto)',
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
  const dispatchState = { dispatching: false, syncing: false, lastError: '', dispatched: 0, synced: 0, pausedUntil: 0, inFlight: 0, lastTickAt: 0, lastSyncAt: 0 }
  // v1.3.3（复核 🟡4）：observer 每轮都 return，别每 4 秒打一行同样的日志。
  let observerRoleTraced = false
  // 复核 #7：热重载/卸载后旧实例的异步循环还会接着跑，dispose 里只清定时器不够。
  let disposed = false
  // 复核 #4：/dispatch 已经成功、/api/attach 失败时先把绑定记在这张表里，
  // 下一轮 tick 重试同一次 attach（不能重新 dispatch，否则远程任务会重复执行）。
  const pendingAttach = new Map()
  // v1.3.3（复核 🟡3）：补绑到 20 次以后若 mark blocked 一直失败，以前每 4 秒打一次
  // /api/mark + 一行 trace（tries 不再增长，tries % 20 === 0 恒真）。这里给每条记一个
  // 下次可试时间，跟 journal 的 blockRetryAt 同一套纪律。
  const pendingAttachRetryAt = new Map()
  // v1.3.7（复核 F9）：retryPendingAttach 成功后会把条目从 pendingAttach 移走，
  // escalateExpiredJournal 里那条「补绑正在进行」的护栏随即失效 —— 同一 tick 里
  // 刚补绑成功的任务会被判成"未澄清"并标 blocked。这里记下这一轮补绑成功的任务号。
  const attachedThisRound = new Set()

  function remoteUiBase() {
    try {
      const ws = ctx.webServer
      const origin = typeof ws?.getOrigin === 'function' ? ws.getOrigin() : ''
      if (typeof origin === 'string' && origin) return origin.replace(/\/+$/, '')
    } catch {
      /* listen 完成前 getOrigin() 会抛 */
    }
    return ''
  }

  // 宿主的 Web 接口在浏览器鉴权围栏后面：remote-agent 的 UI 路由每请求都问
  // connection.requestRejection()，后台进程直接 fetch 一定 401（v1.1.0 就卡在这）。
  // connection.authenticatedUrl() 能把本进程的 launch token 拼进 URL，访问一次就会
  // 种下会话 cookie —— 之后照常带 cookie 请求即可，不需要伪造任何凭据。
  let sessionCookie = ''
  let sessionCookieAt = 0
  // 兜底：面板请求进来时顺手记下浏览器带的 cookie，换不到会话时就用它。
  let browserCookie = ''
  const SESSION_COOKIE_TTL = 10 * 60 * 1000

  async function ensureSessionCookie(force) {
    if (!force && sessionCookie && Date.now() - sessionCookieAt < SESSION_COOKIE_TTL) return sessionCookie
    const base = remoteUiBase()
    if (!base) return ''
    let connection
    try {
      connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
    } catch {
      connection = undefined
    }
    if (typeof connection?.authenticatedUrl !== 'function') {
      trace('web session: connection.authenticatedUrl 不可用，无法换 cookie')
      return sessionCookie
    }
    try {
      const url = connection.authenticatedUrl(base + '/')
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(cfg.timeoutMs) })
      const hdrs = res && res.headers
      const raw = hdrs && typeof hdrs.getSetCookie === 'function' ? hdrs.getSetCookie() : []
      const single = hdrs && typeof hdrs.get === 'function' ? hdrs.get('set-cookie') : ''
      const list = raw.length ? raw : [single || '']
      const cookie = list.map((c) => String(c || '').split(';')[0].trim()).filter(Boolean).join('; ')
      if (cookie) {
        sessionCookie = cookie
        sessionCookieAt = Date.now()
        trace('web session: cookie acquired (status ' + res.status + ')')
      } else {
        trace('web session: no set-cookie (status ' + res.status + ')')
      }
    } catch (err) {
      trace('web session: mint failed ' + String((err && err.message) || err))
    }
    if (!sessionCookie && browserCookie) {
      sessionCookie = browserCookie
      sessionCookieAt = Date.now()
      trace('web session: 用面板请求带来的 cookie 兜底')
    }
    return sessionCookie
  }

  async function remoteUi(pathname, payload, retried, opts) {
    const base = remoteUiBase()
    if (!base) return { ok: false, error: 'webServer.getOrigin() 不可用（Host 还没 listen）' }
    // v1.2.0：写类请求（POST /dispatch）与板子写路径同一条 20s 线；读类保持 cfg.timeoutMs。
    const timeoutMs = (opts && opts.timeoutMs) || (payload ? WRITE_TIMEOUT_MS : cfg.timeoutMs)
    const cookie = await ensureSessionCookie()
    const headers = payload
      ? { 'content-type': 'application/json', accept: 'application/json' }
      : { accept: 'application/json' }
    if (cookie) headers.cookie = cookie
    try {
      const res = await fetch(base + '/api/remote-agent/ui' + pathname, {
        method: payload ? 'POST' : 'GET',
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status === 401 && !retried) {
        await ensureSessionCookie(true)
        return remoteUi(pathname, payload, true, opts)
      }
      // v2.6.19：以前 `res.json()` 无上限（本机 remote-agent 回超大正文同样能 OOM）。
      // 走同一套流式上限；非 JSON 仍按 null 处理（与旧行为一致）。
      let data = null
      try {
        const text = await readTextCapped(res)
        data = text ? JSON.parse(text) : null
      } catch (err) {
        if (/响应过大/.test(String((err && err.message) || err))) {
          return { ok: false, status: res.status, error: String(err.message) }
        }
        data = null
      }
      if (!res.ok) {
        return { ok: false, status: res.status, error: (data && (data.error || data.message)) || 'HTTP ' + res.status, data }
      }
      return { ok: true, data }
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError')
      return {
        ok: false,
        status: 0,
        error: aborted ? `remote-agent 无响应（${timeoutMs} 毫秒超时）` : String((err && err.message) || err),
      }
    }
  }

  // ── v2.7.0（W4）：hub /nodes 探测时序 ──────────────────────────────────────
  // DSH 刚启动时宿主 webServer 还没 listen，getOrigin() 会抛；doctor 于是每刷新一次就报
  // 一条 error（「hub /nodes 不可用：webServer.getOrigin() 不可用」），几秒后又自己消失。
  // 功能本身没坏，只是探测早于 listen。这里把「本插件 webServer 已就绪」记下来，
  // 探测失败时按需等一下再重试一次。
  let webReady = false
  const webReadyWaiters = new Set()
  function markWebReady() {
    if (webReady) return
    webReady = true
    for (const fn of [...webReadyWaiters]) {
      try {
        fn()
      } catch {
        /* 单个等待者失败不影响其他 */
      }
    }
    webReadyWaiters.clear()
  }
  /** 等到本插件 webServer 能给出 origin（或超时）。返回是否已经拿到。 */
  function waitWebOrigin(timeoutMs) {
    if (remoteUiBase()) return Promise.resolve(true)
    const ms = Number(timeoutMs)
    if (!(ms > 0)) return Promise.resolve(false)
    return new Promise((resolve) => {
      let settled = false
      let timer = null
      const finish = (ok) => {
        if (settled) return
        settled = true
        webReadyWaiters.delete(onReady)
        try {
          if (timer) clearTimeout(timer)
        } catch {
          /* 定时器已触发 */
        }
        resolve(Boolean(ok))
      }
      const onReady = () => finish(Boolean(remoteUiBase()))
      timer = setTimeout(() => finish(false), ms)
      webReadyWaiters.add(onReady)
    })
  }
  disposers.push(() => {
    for (const fn of [...webReadyWaiters]) {
      try {
        fn()
      } catch {
        /* 单个等待者清理失败不影响其他 */
      }
    }
    webReadyWaiters.clear()
  })
  // 两种就绪信号都挂上：宿主有 'ready' 事件就走事件，没有就退化为 server.listening。
  // 两者都拿不到时，waitWebOrigin 到点返回 false，由 doctor 侧「首次失败后重试一次」兜底。
  try {
    if (typeof ctx.on === 'function') {
      const unsub = ctx.on('ready', () => markWebReady())
      if (typeof unsub === 'function') disposers.push(unsub)
    }
  } catch {
    /* 宿主没有这个事件：留在 listening / 超时重试路径 */
  }
  try {
    const server = ctx.webServer && ctx.webServer.server
    if (server && server.listening) markWebReady()
    if (server && typeof server.on === 'function') {
      const onListen = () => markWebReady()
      server.on('listening', onListen)
      if (typeof server.removeListener === 'function') {
        disposers.push(() => {
          try {
            server.removeListener('listening', onListen)
          } catch {
            /* 已卸载 */
          }
        })
      }
    }
  } catch {
    /* 拿不到 server 句柄：同上 */
  }
  const ORIGIN_PENDING_RE = /getOrigin\(\) 不可用/
  /** hub /nodes：首次因「还没 listen」失败 → 等就绪后重试一次；其他失败原样返回。 */
  async function probeHubNodes() {
    const first = await remoteUi('/nodes')
    const pending = !!first && first.ok !== true && ORIGIN_PENDING_RE.test(String(first.error || ''))
    if (!pending) return first
    await waitWebOrigin(cfg.doctorHubRetryMs)
    if (!remoteUiBase()) return first
    return remoteUi('/nodes')
  }

  /**
   * 把 remote-agent 的 nodeId 折成板子上的机器名：nodeId 通常是 Windows 计算机名，
   * 板子用别名，两边靠 DSH_MACHINE_HOSTNAMES 对齐。
   */
  function nodeMachine(node) {
    return mapNodeIdToMachine((node && node.nodeId) || '', MACHINE_BY_HOSTNAME)
  }

  /** 板子上的机器名大小写固定（host / GT14 / MB14 / PC2），回执时折回规范写法。 */
  function boardMachineName(name) {
    const key = String(name || '').toLowerCase()
    if (key === 'gt14') return 'GT14'
    if (key === 'mb14') return 'MB14'
    if (key === 'pc2') return 'PC2'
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

  let nodesToldOnce = false
  let lastNoNodeTrace = 0
  // 暂停打断本轮的日志节流（复核 #8）
  let lastPausedTrace = 0
  // v1.3.4（复核 🟡）：板子鉴权失败（401/403）本来完全静默 —— take 被归为"已知失败"、
  // 只退避不记日志，板上零痕迹。这条时间戳给告警做 60 秒节流。
  let lastAuthWarnAt = 0
  // v1.1.12：dispatchOnce 里两条「静默 return」的节流时间戳。
  // 它们原先一句话都不记，于是 hub 掉线 / 板子读不到时，板上只表现为
  // 任务永远 queued —— 2026-11-07 那次卡了两条任务整整 8 小时才被发现。
  let lastHubEmptyTrace = 0
  let lastSnapFailTrace = 0

  /** 把一个可能是 nodeId、也可能是板子别名的字符串，折成板子机器名（小写）。 */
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

  function machineAlias(name) {
    const raw = String(name || '').trim()
    return raw ? nodeMachine({ nodeId: raw }) : ''
  }

  /**
   * v2.6.12：maint 判据在 lib/dispatch-filter.js（import 进来的 isMaintMode）——
   * 板子截 mode、BOM、大小写这些坑都收在那里，Host 与副机共用一套规则。
   */

  /**
   * v1.2.3（复核 D2）：派工反查靠 goal 做键，但两边的 goal 来历不同 ——
   * 板子上存的是建单时写的原文，remote-agent 那边（hub/ui-routes.js）会先
   * `body.goal.trim()` 再落库，中间还可能经过一次 JSON 往返。只要首尾有空白、
   * 或换行/制表符写法不同，全等比较就会判"远端没有这条任务"，把已经在跑的任务
   * untake 后重派一份（探针里 4 秒造出 7 条同名任务）。
   * 所以反查一律用归一化后的 goal：合并所有空白、去首尾。空 goal 返回空串。
   */
  function normGoal(goal) {
    return String(goal == null ? '' : goal).replace(/\s+/g, ' ').trim()
  }

  /**
   * 按机器名找副机。machine 既可能是 nodeId（host-b）也可能是板子别名
   * （MB14），两边都归一后再比（复核 #3：以前只归一 node 一侧，任务里写原始
   * nodeId 或写别名都可能选不中）。
   * 任务没指定机器时，在多台在线副机里挑"在跑任务最少"的那台（复核 #2：以前
   * 只在恰好一台在线时兜底，两台在线时自动派工永远留在 queued）。
   */
  function pickNode(online, machine, load) {
    if (!nodesToldOnce && online.length) {
      nodesToldOnce = true
      trace('remote nodes: ' + online.map((n) => String(n.nodeId) + '→' + nodeMachine(n)).join(', '))
    }
    const want = machineAlias(machine)
    if (want) {
      for (const n of online) {
        if (nodeMachine(n) === want) return n
      }
      return null
    }
    const others = online.filter((n) => nodeMachine(n) !== String(cfg.machine || '').toLowerCase())
    if (!others.length) return null
    const loadOf = (n) => {
      const k = nodeMachine(n)
      const v = load && typeof load.get === 'function' ? load.get(k) : 0
      return Number.isFinite(v) ? v : 0
    }
    return others
      .slice()
      .sort((a, b) => loadOf(a) - loadOf(b) || String(a.nodeId).localeCompare(String(b.nodeId)))[0]
  }

  // 复核 #4（v1.1.8）：待回绑记录不能只活在内存里 —— 热重载/dispose 之后新实例就拿不到
  // "板子任务号 → 远程任务号"的映射，板上那条会永远卡在 claimed、远程任务也再没人跟踪。
  // 落到用户级状态文件，apply 时读回，由 retryPendingAttach() 补绑（只补绑，绝不重派）。
  // 复核 #9（v1.1.10）：文件按「本机身份 + 板子地址」隔离。同一系统用户下可能同时跑
  // 多个 Host/profile，共用一个文件时谁也看不见谁的记录，而且各自用内存快照整文件覆盖，
  // 另一个实例补绑成功就会把本实例尚未恢复的记录抹掉。
  const PENDING_ATTACH_TTL_MS = 6 * 60 * 60 * 1000
  // v1.3.3（复核 🟡7）：状态目录以前写死 ~/.dsh/dsh-team，验收脚本在本机跑"假板子"时
  // 仍会读写真实状态（甚至对真实任务 take/untake）。允许用环境变量指到临时目录，
  // CI 与隔离 harness 都靠它。
  const pendingAttachDir = (() => {
    const override = String(process.env.DSH_TEAM_STATE_DIR || '').trim()
    return override ? path.resolve(override) : path.join(os.homedir(), '.dsh', 'dsh-team')
  })()
  const pendingAttachKey = String(cfg.machine || os.hostname() || 'host')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .slice(0, 40)
  // v1.3.3（复核 F1 · 同机双派）：板子 do_take 对「同一个 machine」是幂等续租
  // （200 + reentrant），于是同一台机器上的第二个 DSH 进程会把第一个的占位当成
  // 自己的重入，两边都往下 /dispatch —— 同一条板上任务在副机上跑两遍。
  // 这里给每个进程一个身份，take 时一起上报；板子发现同名机器但 holder 不同就回 409。
  const INSTANCE_HOLDER = `${pendingAttachKey || 'host'}#${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  // v1.3.4（复核 🔴-1/F4）：journal 文件是同机多实例共用的（按 machine + boardUrl 命名）。
  // 条目带 holder 之后，别人实例的记录默认不动；只有它超过这个时长没更新（多半已经崩了）
  // 才允许接管 —— 否则两个进程会各自把同一条任务派一遍。
  const INSTANCE_TAKEOVER_MS = 90000
  // 板子地址只取配置值（自动探测会变，写成随机 tag 会让同一台机器读不到自己上次的记录）。
  const pendingAttachBoardTag = createHash('sha1')
    .update(String(cfg.boardUrl || 'auto'))
    .digest('hex')
    .slice(0, 8)
  const pendingAttachRemoved = new Set()

  // v1.3.11（复核 M4）：自动探测出来的板子地址要 pin 住（文件在状态目录，不写进 profile
  // 配置 —— 那份文件会被 profile 管理插件整份重写）。要重新探测就设
  // DSH_TEAM_BOARD_REPIN=1 启动一次。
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

  // v1.3.11（复核 D6）：journal 在 attach 成功后就 drop 了，里面存的 remoteId 活不到
  // syncRemote。所以要一份独立的"本机绑过哪条远端任务"账本，活到任务写回终态为止
  // （12 小时 TTL 兜底，防止长期堆积）。板上的 remote_id 变了 = 别的 Host 重派过，
  // 本机不再回写。
  const remoteOwners = new Map()
  function remoteOwnersFile() {
    return path.join(pendingAttachDir, `remote-owners-${pendingAttachKey}.json`)
  }
  function loadRemoteOwners() {
    try {
      const rows = JSON.parse(fs.readFileSync(remoteOwnersFile(), 'utf8'))
      for (const r of Array.isArray(rows) ? rows : []) {
        if (r && r.taskId && r.remoteId) remoteOwners.set(String(r.taskId), {
          taskId: String(r.taskId), remoteId: String(r.remoteId),
          machine: String(r.machine || ''), at: Number(r.at || 0),
        })
      }
    } catch {
      /* 不存在是正常情况 */
    }
  }
  function saveRemoteOwners() {
    try {
      const cutoff = Date.now() - 12 * 3600 * 1000
      const rows = Array.from(remoteOwners.values()).filter((r) => Number(r.at || 0) >= cutoff)
      fs.mkdirSync(pendingAttachDir, { recursive: true })
      const file = remoteOwnersFile()
      const tmp = `${file}.tmp-${process.pid}`
      fs.writeFileSync(tmp, JSON.stringify(rows, null, 2))
      fs.renameSync(tmp, file)
    } catch (err) {
      trace('remote owners 写入失败 ' + String((err && err.message) || err))
    }
  }
  function rememberRemoteOwner(taskId, remoteId, machineName) {
    if (!taskId || !remoteId) return
    // v2.8.0（A2）：长跑只涨不缩 —— 容量满时 FIFO 淘汰最老的归属记录。
    rememberBounded(remoteOwners, String(taskId), {
      taskId: String(taskId), remoteId: String(remoteId),
      machine: String(machineName || ''), at: Date.now(),
    }, 2000)
    saveRemoteOwners()
  }
  function forgetRemoteOwner(taskId) {
    if (remoteOwners.delete(String(taskId))) saveRemoteOwners()
  }

  function pendingAttachFile() {
    return path.join(pendingAttachDir, `pending-attach-${pendingAttachKey}-${pendingAttachBoardTag}.json`)
  }

  /** 读一条记录数组；文件不存在是正常情况（从没失败过）。 */
  function readPendingAttachRows(file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      // 兼容两种落盘形态：savePendingAttach() 写的是数组，但手工编辑/旧格式可能是单个对象，
      // 静默忽略会让"记录明明在、却一条也没补绑"，所以统一归一成数组。
      const rows = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : [])
      return rows.filter((r) => r && r.taskId && r.remoteId)
    } catch (err) {
      const code = String((err && err.code) || '')
      if (code !== 'ENOENT') trace('pending attach load failed: ' + file + ' ' + String((err && err.message) || err))
      return []
    }
  }


  function loadPendingAttach() {
    try {
      // 复核 #9：新文件按身份隔离；首次升级时回退读旧的全用户共享文件，别把 v1.1.9 的记录丢掉。
      const file = pendingAttachFile()
      let rows = readPendingAttachRows(file)
      if (!rows.length) {
        const legacy = path.join(pendingAttachDir, 'pending-attach.json')
        if (legacy !== file) {
          rows = readPendingAttachRows(legacy)
          if (rows.length) trace('pending attach migrated from legacy file: ' + legacy)
        }
      } else {
        trace('pending attach file: ' + path.basename(file))
      }
      const now = Date.now()
      let n = 0
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !r.taskId || !r.remoteId) continue
        // 超过 TTL 的记录不再补绑：远程任务早结束了，再 attach 只会写脏数据。
        if (now - Number(r.at || 0) > PENDING_ATTACH_TTL_MS) continue
        pendingAttach.set(String(r.taskId), {
          remoteId: String(r.remoteId),
          machine: String(r.machine || ''),
          tries: Number(r.tries || 0),
          at: Number(r.at || now),
        })
        n += 1
      }
      if (n) trace('pending attach restored: ' + n + ' 条待补绑')
    } catch (err) {
      // 文件不存在是正常情况（从没失败过就没有记录）；其它错误要留痕，
      // 否则"记录明明在、却一条都没补绑"会变成一个查不出来的静默 bug。
      const code = String((err && err.code) || '')
      if (code !== 'ENOENT') trace('pending attach load failed: ' + String((err && err.message) || err))
    }
  }

  /**
   * 落盘状态文件：临时文件名带进程号 + 覆盖失败重试。
   * v1.2.2（复核 H6/H7）：以前所有实例共用 `<file>.tmp`，两个 Host 同时写会互相
   * 覆盖临时文件，Windows 上还会因为目标句柄没放而 `EPERM`（实测过一次）——而那个
   * 失败只留下一行 trace，在途派工状态就这么丢了。
   */
  // v1.3.1：sleepSync / writeStateJson 移到 lib/state-file.mjs —— 那边还有跨进程锁，
  // 一起被 scripts/state-file-smoke.mjs 用例覆盖。

  function savePendingAttach() {
    const file = pendingAttachFile()
    // v1.3.1（复核「多实例并发写」）：读-合并-写整段加跨进程锁，否则两台 Host
    // 同时读、各自合并、后写的那个会把别人的记录整文件覆盖掉。
    const lock = withFileLock(file, () => {
      try {
        const now = Date.now()
        // 复核 #9：先读回磁盘再合并（同一 taskId 以本实例内存为准），过期的丢掉，
        // 再原子写入。这样另一个实例刚写进去、本实例内存里没有的记录不会被整文件覆盖掉。
        const merged = new Map()
        for (const r of readPendingAttachRows(file)) {
          if (now - Number(r.at || 0) > PENDING_ATTACH_TTL_MS) continue
          merged.set(String(r.taskId), r)
        }
        for (const [taskId, v] of pendingAttach.entries()) {
          merged.set(String(taskId), {
            taskId,
            remoteId: v.remoteId,
            machine: v.machine,
            boardUrl: String(boardBase || cfg.boardUrl || ''),
            tries: v.tries || 0,
            at: v.at || now,
          })
        }
        // 本实例刚补绑成功的条目必须真的从盘上消失，否则下次合并会把它"复活"。
        for (const taskId of pendingAttachRemoved) merged.delete(String(taskId))
        const rows = Array.from(merged.values())
        writeStateJson(file, rows)
        // v1.2.3（复核 D5）：墓碑在**写盘成功之后**才清 —— 先清再写，失败一次就会让
        // 已经补绑成功的记录在下次合并时复活，然后一直被重试。
        pendingAttachRemoved.clear()
      } catch (err) {
        // v1.2.2（复核 H7）：写盘失败以前只有一行 "save failed"，读的人没法判断
        // 是该重试还是该担心状态丢了。这里带上文件与错误码，并说明后果。
        trace('pending attach save failed: ' + file + ' '
          + String((err && err.code) || '') + ' ' + String((err && err.message) || err)
          + '（内存里仍有 ' + pendingAttach.size + ' 条待补绑，下一次状态变化会再试）')
      }
    })
    if (!lock.ok) {
      // v1.3.3（复核 🟡2）：withFileLock 现在不抛异常，失败原因从 lock 里带回来 ——
      // 区分「被别人占着」和「真的拿不到（建目录失败/锁是目录）」两种，否则排障时只知道"推迟"。
      trace('pending attach save 推迟：'
        + (lock.busy ? '状态文件被另一个实例锁着（' + file + '.lock）' : '拿不到互斥锁（' + (lock.error || 'unknown') + '）')
        + '，内存里仍有 ' + pendingAttach.size + ' 条待补绑，下一个状态变化再试')
    }
  }

  loadPendingAttach()

  /* ── v1.2.0（#10-1）：派工恢复日志 ────────────────────────────────
   *
   * 板子上一条任务的派工要跨三步：take（认领）→ POST /dispatch（真正派出）→
   * attach（回绑）。每一步都可能"已经发出去、但没收到回执"。以前任何一步失败都
   * untake 后下一轮重来 —— 对 /dispatch 是错的：超时那一刻副机上可能已经开跑，
   * 重派就是同一条任务跑两遍。
   *
   * 所以把在途状态持久化下来，只留三个相位：
   *   claimed —— 板子已认领，**dispatch 一次都没发出过**（崩在这里：下轮直接补发，不重新 take）
   *   unknown —— dispatch 可能已经发出（可能正在飞、可能已建任务、可能根本没送达）。
   *              sentAt 记的是"发出那一刻"，不是"放弃那一刻"：v1.2.1 复核发现用放弃
   *              时刻减去固定 5s 当反查下界，在 20s 写超时下必然查不到 → 重复派工。
   *              下轮**先查询**：远端有同 goal 且创建时间落在 [sentAt-skew, at+skew]
   *              的任务就认领它、只补绑定；确认没有才放回队列，且 attempts 有上限。
   *   （attach 失败的那一支不在这里，交给 pendingAttach，只重试 attach）
   */
  const DISPATCH_JOURNAL_TTL_MS = 2 * 60 * 60 * 1000
  const UNKNOWN_GRACE_MS = Number(cfg.unknownGraceMs) >= 0 ? Number(cfg.unknownGraceMs) : 30 * 1000
  // 反查窗口：远端建任务的时刻必然在 [sentAt, at] 之间，两边各留一点时钟/取整余量。
  const SEND_SKEW_MS = 5000
  // hub 的 /tasks 只回最近 200 条（updatedAt 倒序）。返回条数打满 200 时，"查不到"不能
  // 当成"远端没有"—— 只有窗口确实覆盖到发出时刻才算证据。v1.3.9（复核 D1/D5）：这个常量
  // 以前只定义在 reconcile 的 IIFE 里，escalateExpiredJournal 引用它直接 ReferenceError，
  // 每个 tick 一句 dispatch loop error、整轮派工中止；两处判据也因此各写一份、行为不一致。
  const HUB_TASKS_LIMIT = 200
  function hubWindowCoversTime(rows, since) {
    if (!Array.isArray(rows)) return false
    if (rows.length < HUB_TASKS_LIMIT) return true
    let oldest = Infinity
    for (const x of rows) {
      const ts = Number((x && (x.updatedAt || x.createdAt)) || 0)
      if (ts > 0 && ts < oldest) oldest = ts
    }
    if (!Number.isFinite(oldest)) return false
    return oldest <= since
  }

  /**
   * v2.0.7（审阅 P1-5）：恢复/升级共用的远端匹配。
   * 以前 escalateExpiredJournal 只用 goal + 时间下界做 rows.find —— 同 goal 的新任务、
   * 或已经被别的板任务占用的远端记录都会被误认领，让"从未完成的任务"借用别人的执行
   * 结果变成假完成。窗口必须同时有下界与上界，候选必须唯一且未被占用。
   */
  function dispatchMatchWindow(rec) {
    const sentAtMs = Number(rec.sentAt || 0) || Number(rec.at || 0)
    return { sentAtMs, since: sentAtMs - SEND_SKEW_MS, until: Number(rec.at || 0) + SEND_SKEW_MS }
  }
  function matchRemoteCandidates(rows, rec, matched = new Set(), occupied = new Set()) {
    const goal = normGoal(rec.goal)
    const { since, until } = dispatchMatchWindow(rec)
    const candidates = (Array.isArray(rows) ? rows : []).filter((x) => {
      if (!x) return false
      if (normGoal(x.goal) !== goal) return false
      const createdAt = Number(x.createdAt || 0)
      if (createdAt < since || createdAt > until) return false
      const rid = String(x.taskId || '')
      return !matched.has(rid) && !occupied.has(rid)
    })
    return { candidates, since, until, absenceProvable: hubWindowCoversTime(rows, since) }
  }
  // 同一条任务最多重派几次。到顶不再 untake（否则"建单成功但回执丢失"会无限循环），
  // 改成把板子任务标 blocked 让人看见 —— 对应验收标准 E1-3（有界）与 E1-7（未决要升级）。
  const MAX_DISPATCH_ATTEMPTS = 3
  const dispatchJournal = new Map()
  // v1.2.3（复核 D3 的连带）：reconcile 现在跑在快照之后，而它会改板子（attach / untake /
  // mark blocked）。改完必须重取一次快照，否则后面的 queue 还是按旧状态挑任务 —— 探针里
  // 被标成 blocked 的任务仍在队列里，又被派了一遍。
  let reconcileTouchedBoard = false
  // 只在本次进程内给"被别的机器占着"的条目各留一行日志，避免每 4 秒刷一次。
  const heldTraced = new Set()
  // v1.3.0（#10-2 · 跨 Host 收敛）：任务被别的机器重新认领后，本机不再回写 ——
  // 同样每台各留一行日志。
  const revokedTraced = new Set()
  // v1.2.3（复核 S2）：明确的失败（4xx / 没节点 / 认领被拒）要退避，不能每 4 秒重来。
  // 探针实测永久 4xx 时 6 秒内 take/untake/dispatch 各打了 29 次。
  // key = 板子任务 id，value = { until, fails, why }。
  const dispatchBackoff = new Map()
// v2.7.2：带 model 的任务被远程桥跳过时只记一次 trace，别每 4 秒刷一行。
const modelSkipTraced = new Set()
  /**
   * 明确的失败要退避（复核 S2）：永久 4xx / 没节点时，4 秒一轮会把板子和副机刷爆
   * （探针实测 6 秒打了 29 次）。退避按失败次数翻倍，封顶 5 分钟。
   */
  function bumpBackoff(taskId, why) {
    const key = String(taskId)
    const prev = dispatchBackoff.get(key) || {}
    const fails = Number(prev.fails || 0) + 1
    // v1.3.3（复核 💭）：指数上限原来是 4 → 最长 240 秒，和注释写的"封顶 5 分钟"对不上。
    const wait = Math.min(5 * 60 * 1000, 15000 * Math.pow(2, Math.min(5, fails - 1)))
    dispatchBackoff.set(key, { fails, until: Date.now() + wait, why: String(why || '') })
    // v2.8.0（FIX-13）：成功的任务会 delete，但长期失败的任务只增不减。封顶按插入顺序淘汰。
    if (dispatchBackoff.size > 2000) {
      let excess = dispatchBackoff.size - 2000
      for (const old of dispatchBackoff.keys()) {
        dispatchBackoff.delete(old)
        excess -= 1
        if (excess <= 0) break
      }
    }
    return wait
  }
  /**
   * v1.3.3（复核 💭）：这些"只记一行日志"的集合以前只增不减 —— 一天几百条任务，
   * 长期运行的 Host 会一直长。封顶后按插入顺序淘汰最老的。
   */
  function rememberOnce(set, key, cap = 2000) {
    const k = String(key)
    if (set.has(k)) return false
    set.add(k)
    if (set.size > cap) {
      let excess = set.size - cap
      for (const old of set) {
        set.delete(old)
        excess -= 1
        if (excess <= 0) break
      }
    }
    return true
  }
  // 超过 TTL 还没澄清的条目：不能静默丢（E1-7），要升级成板子上的 blocked 再清。
  const expiredJournal = new Map()
  // v1.2.2（复核 H6）：本实例删掉的条目要留墓碑，否则"读回磁盘再合并"会把它复活
  // —— 与 savePendingAttach 的 pendingAttachRemoved 同一套纪律。
  const journalRemoved = new Set()
  let lastReconcileTrace = 0

  function dispatchJournalFile() {
    return path.join(pendingAttachDir, `dispatch-journal-${pendingAttachKey}-${pendingAttachBoardTag}.json`)
  }

  function loadDispatchJournal() {
    try {
      const parsed = JSON.parse(fs.readFileSync(dispatchJournalFile(), 'utf8'))
      const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? Object.values(parsed) : []
      const now = Date.now()
      let n = 0
      for (const r of rows) {
        const phaseOk = r && (r.phase === 'claimed' || r.phase === 'taking' || r.phase === 'unknown' || r.phase === 'released')
        if (!r || !r.taskId || !phaseOk) continue
        // v1.2.3（复核 D1）：TTL 从**第一次尝试**算起（firstAt），不能从最近一次状态刷新算 ——
        // released 相位每次放回都会刷新 at，用 at 的话 2 小时 TTL 永远不会到期。
        const ageFrom = Number(r.firstAt || 0) || Number(r.at || 0)
        if (now - ageFrom > DISPATCH_JOURNAL_TTL_MS) {
          expiredJournal.set(String(r.taskId), r)
          continue
        }
        // v1.2.0 的旧条目：claimed 且没有 attempts —— 那个版本是"先写 claimed 再发
        // dispatch"，崩在 POST 中间时盘上就是这个样子。保守起见升级成 unknown，
        // 让下一轮先查远端，而不是直接补发（复核 B1）。
        if (r.phase === 'claimed' && !Number(r.attempts || 0)) {
          r.phase = 'unknown'
          r.sentAt = Math.max(0, Number(r.at || 0) - 20000)
          trace('dispatch journal migrate ' + r.taskId + '：旧版 claimed 无发出时间，按结果未知处理')
        }
        dispatchJournal.set(String(r.taskId), r)
        n += 1
      }
      if (n) trace('dispatch journal restored: ' + n + ' 条在途（' + Array.from(dispatchJournal.values()).map((r) => r.phase).join('/') + '）')
    } catch (err) {
      const code = String((err && err.code) || '')
      if (code !== 'ENOENT') trace('dispatch journal load failed: ' + String((err && err.message) || err))
    }
  }

  function saveDispatchJournal() {
    const file = dispatchJournalFile()
    // v1.3.1（复核「多实例并发写」）：读-合并-写整段加跨进程锁。没有锁的时候两台
    // Host 会各自读到同一份旧盘、各自合并、后写的把前一个的新增条目抹掉。
    const lock = withFileLock(file, () => {
    const now = Date.now()
    // v1.2.2（复核 H6）：先读回磁盘再合并 —— 同一台机器上可能有第二个 Host 实例
    // 也在写这个文件（同 machine、同 boardTag），整文件覆盖会把对方的在途条目抹掉。
    const merged = new Map()
    let diskRows = []
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      diskRows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? Object.values(parsed) : []
    } catch (err) {
      const code = String((err && err.code) || '')
      if (code !== 'ENOENT') {
        trace('dispatch journal read-merge failed: ' + String((err && err.message) || err)
          + '（本轮按内存写，可能漏掉别的实例的条目）')
      }
    }
    for (const r of diskRows) {
      if (!r || !r.taskId) continue
      if (journalRemoved.has(String(r.taskId))) continue
      const ageFrom = Number(r.firstAt || 0) || Number(r.at || 0)
      if (now - ageFrom > DISPATCH_JOURNAL_TTL_MS) {
        // v1.3.3（复核 🟡6）：过期条目**先留在盘上**（打 expired 标记），等 escalate 真的
        // 把它标成 blocked（或反查命中、补绑成功）之后再删。以前在这里直接 continue 剔掉，
        // 万一随后崩溃，板上停在 claimed 而本地一条凭据都不剩。
        expiredJournal.set(String(r.taskId), r)
        merged.set(String(r.taskId), { ...r, expired: true })
        continue
      }
      // 盘上条目为底，内存覆盖：本实例看得更新。
      merged.set(String(r.taskId), r)
    }
    for (const [taskId, v] of dispatchJournal.entries()) {
      if (journalRemoved.has(String(taskId))) continue
      const ageFrom = Number(v.firstAt || 0) || Number(v.at || 0)
      if (now - ageFrom > DISPATCH_JOURNAL_TTL_MS) {
        // v1.3.3（复核 🟡6）：同盘上分支 —— 过期条目留在盘上打标记，升级成功后再删。
        expiredJournal.set(taskId, v)
        dispatchJournal.delete(taskId)
        merged.set(String(taskId), { ...v, expired: true })
        continue
      }
      merged.set(String(taskId), {
        taskId,
        nodeId: String(v.nodeId || ''),
        machine: String(v.machine || ''),
        goal: String(v.goal || '').slice(0, 500),
        mode: String(v.mode || ''),
        workspace: String(v.workspace || ''),
        phase: String(v.phase || ''),
        at: Number(v.at || now),
        firstAt: Number(v.firstAt || 0) || Number(v.at || now),
        sentAt: Number(v.sentAt || 0),
        attempts: Number(v.attempts || 0),
        holder: String(v.holder || ''),
        releasedAt: Number(v.releasedAt || 0),
        blockRetryAt: Number(v.blockRetryAt || 0),
        lastError: String(v.lastError || '').slice(0, 200),
      })
    }
    // v1.2.3（复核 D5）：墓碑必须在**写盘成功之后**才能清。以前先 clear 再写，
    // 一旦写失败，磁盘上那几条已删记录会在下次"读回-合并"时复活，重启后又被反查/untake。
    try {
      writeStateJson(file, Array.from(merged.values()))
      journalRemoved.clear()
      return true
    } catch (err) {
      // v1.2.2（复核 H7）：这里失败意味着"在途派工状态没落盘"，重启后会当没发生过
      // 而重派。必须打全：文件、错误码、内存里还有几条。
      trace('dispatch journal save failed: ' + file + ' ' + String((err && err.code) || '') + ' '
        + String((err && err.message) || err) + '（内存里仍有 ' + dispatchJournal.size + ' 条在途，墓碑保留，下一次状态变化会再试）')
      return false
    }
    })
    if (!lock.ok) {
      trace('dispatch journal save 推迟：'
        + (lock.busy ? '状态文件被另一个实例锁着（' + file + '.lock）' : '拿不到互斥锁（' + (lock.error || 'unknown') + '）')
        + '，内存里仍有 ' + dispatchJournal.size + ' 条在途，墓碑保留，下一次状态变化再试')
      return false
    }
    return lock.value === true
  }

  /** 删除一条在途记录，并留下墓碑（避免读-合并把它从盘上复活）。 */
  function journalDrop(taskId) {
    const key = String(taskId)
    const rec = dispatchJournal.get(key)
    const holder = String((rec && rec.holder) || '')
    // v1.3.4（复核 🔴-1/F4）：不能删别的实例写的记录 —— 它还要靠这条记录做恢复。
    // 以前 take 409 之后照删不误，把 A 实例的 unknown 凭据一并抹掉。
    // v1.3.6（复核 F2）：**接管**之后必须能删。以前这里死认 rec.holder，接管者
    // 依 holderUsable 拿到的处理权在这里被否掉 —— 记录一直留到 TTL，之后每一轮
    // 都命中远端并重新 attach，板上 done 被翻回 running、lease 无限续期。
    if (holder && holder !== INSTANCE_HOLDER) {
      const ageMs = Date.now() - Number(rec.at || 0)
      if (ageMs < INSTANCE_TAKEOVER_MS) {
        trace('dispatch journal drop 跳过 ' + key + '：在途记录属于另一个实例（' + holder + '），不动它')
        return false
      }
      trace('dispatch journal drop 接管 ' + key + '：原实例 ' + holder + ' 已 '
        + Math.round(ageMs / 1000) + ' 秒没更新，按崩溃处理、删除这条记录')
    }
    dispatchJournal.delete(key)
    journalRemoved.add(key)
    return saveDispatchJournal()
  }

  /**
   * 写一条在途记录。返回 false 表示**落盘失败** —— 调用方在"发出请求之前"必须检查，
   * 否则会出现"远端建了任务、本地没有记录"的孤儿（复核 S3）。
   */
  function journalSet(taskId, fields) {
    const key = String(taskId)
    const prev = dispatchJournal.get(key) || {}
    // firstAt 是 TTL 的基准，只在第一次写入时定，后续状态变化不再刷新它。
    const firstAt = Number(prev.firstAt || 0) || Date.now()
    // v1.3.4（复核 🔴-1/F4）：同机两个 Host 共用一份 journal 文件。条目必须记住是谁写的，
    // 否则 B 实例会把 A 的 unknown 覆盖成自己的 taking，take 409 之后再 journalDrop 掉
    // **A 的记录** —— A 崩在 dispatch/attach 之间时，板上 claimed、本地无凭据。
    const holder = String(fields.holder || prev.holder || INSTANCE_HOLDER)
    dispatchJournal.set(key, { ...prev, ...fields, holder, firstAt, at: Date.now() })
    return saveDispatchJournal()
  }

  loadDispatchJournal()
  loadRemoteOwners()

  /**
   * 这条在途记录能不能由本实例处理（v1.3.4 复核 🔴-1/F4）。
   * 空 holder = 旧版记录，按「无人持有」放行；别人持有且新鲜的记录不许动（resume 直接补发、
   * 不经过 /api/take，没有板子那层护栏）；超过 INSTANCE_TAKEOVER_MS 没更新才视为原实例已崩。
   */
  function holderUsable(rec, boardId) {
    const holder = String((rec && rec.holder) || '')
    if (!holder || holder === INSTANCE_HOLDER) return true
    const ageMs = Date.now() - Number((rec && rec.at) || 0)
    if (ageMs < INSTANCE_TAKEOVER_MS) {
      if (rememberOnce(heldTraced, 'holder:' + boardId)) {
        trace('dispatch journal hold ' + boardId + '：在途记录属于另一个实例（' + holder + '），不补发')
      }
      return false
    }
    trace('dispatch journal takeover ' + boardId + '：原实例 ' + holder + ' 已 '
      + Math.round(ageMs / 1000) + ' 秒没更新，按崩溃处理、接管这条记录')
    return true
  }

  /**
   * 超过 TTL 仍未澄清的条目：不能像 v1.2.0 那样静默删除（板上会永远停在 claimed，
   * 且没有任何人知道）。这里按 E1-7 升级成板子上的 blocked，再清掉本地记录。
   */
  async function escalateExpiredJournal() {
    if (!expiredJournal.size) return
    for (const [taskId, rec] of Array.from(expiredJournal.entries())) {
      if (disposed) return
      // v1.3.7（复核 F9）：这一轮刚补绑成功 → 已经有 remote_id 了，不能再判"未澄清"。
      if (attachedThisRound.has(String(taskId))) {
        expiredJournal.delete(taskId)
        continue
      }
      if (Number(rec.blockRetryAt || 0) > Date.now()) continue
      // v1.3.4（复核 🔴‑2）：补绑正在进行的不许抢先标 blocked —— 否则上一轮刚 attach 成功，
      // 同一 tick 里被这里标成 blocked，出现"板上 blocked、远端任务还在跑"。
      if (pendingAttach.has(taskId)) continue
      // v1.3.4（复核 🟡 released 2h 后被无条件标 blocked）：released 已放回队列、由队列正常重派，
      // 这里的条目只是为了记住 attempts。到 TTL 直接清账，不升级 blocked。
      if (rec.phase === 'released') {
        expiredJournal.delete(taskId)
        journalDrop(taskId)
        trace('dispatch journal expired ' + taskId + '：released 条目超过 TTL，清账（attempts=' + Number(rec.attempts || 0) + '）')
        continue
      }
      // v1.2.3（复核 S5）：标 blocked 之前先查一次远端 —— "回执丢了、任务其实建好了"
      // 在 TTL 边缘是真实存在的。直接标 blocked 会把一条正在跑的任务从 syncRemote 的
      // watched 里摘掉（blocked 不在 watched），结果没人再回写它的终态。
      if (rec.nodeId) {
        const res = await remoteUi('/tasks?node=' + encodeURIComponent(String(rec.nodeId)))
        if (res.ok) {
          const rows = res.data && Array.isArray(res.data.tasks) ? res.data.tasks : []
          // v2.0.7（审阅 P1-5）：读板子快照 —— 本任务已经回绑就只清账；别的任务占用的
          // remote 一律不从候选里认领，防止"借别人的执行结果"。
          const bsnap = await call('GET', '/api/board')
          if (disposed) return
          if (!bsnap.ok) {
            // 读不到板子就不知道哪些 remote 已被占用 —— 宁可不认领，也不能猜。
            rec.blockRetryAt = Date.now() + 60000
            trace('dispatch journal expired ' + taskId + '：读板子快照失败（'
              + (bsnap.error || bsnap.status) + '），无法确认占用，推迟 60 秒再判')
            continue
          }
          const occupied = new Set()
          let ownRemote = ''
          const bt = bsnap.ok && bsnap.data ? bsnap.data.tasks : null
          const bRows = Array.isArray(bt)
            ? bt
            : (bt && typeof bt === 'object' ? Object.entries(bt).map(([id, t]) => Object.assign({ id }, t)) : [])
          {
            for (const t of bRows) {
              const rid = String((t && (t.remote || t.remote_id)) || '')
              if (!rid) continue
              if (String(t.id) === String(taskId)) ownRemote = rid
              else occupied.add(rid)
            }
          }
          if (ownRemote) {
            expiredJournal.delete(taskId)
            journalDrop(taskId)
            trace('dispatch journal expired ' + taskId + '：板上已回绑 remote=' + ownRemote + '，只清账')
            continue
          }
          const { candidates, absenceProvable } = matchRemoteCandidates(rows, rec, new Set(), occupied)
          if (!candidates.length && !absenceProvable) {
            rec.blockRetryAt = Date.now() + 60000
            trace('dispatch journal expired ' + taskId + '：反查列表被截断（' + rows.length
              + ' 条），不能判定"远端没有"，推迟 60 秒再判')
            continue
          }
          if (candidates.length > 1) {
            rec.blockRetryAt = Date.now() + 60000
            trace('dispatch journal expired ' + taskId + '：有 ' + candidates.length
              + ' 个同目标候选，无法唯一关联，不自动绑定（推迟 60 秒再判）')
            continue
          }
          const hit = candidates.length === 1 ? candidates[0] : null
          if (hit) {
            const machine = rec.machine || boardMachineName(nodeMachine({ nodeId: rec.nodeId }) || rec.nodeId)
            const out = await attachTask(taskId, String(hit.taskId), machine)
            reconcileTouchedBoard = true
            expiredJournal.delete(taskId)
            journalDrop(taskId)
            trace('dispatch journal expired ' + taskId + '：远端其实有这条任务（' + hit.taskId
              + '），只补绑不标 blocked' + (out.ok ? '' : '，但 attach 失败已转 pendingAttach'))
            continue
          }
        } else {
          // v1.3.4（复核 N1）：查不到远端就**不能**断言"没有" —— 以前 res 失败也往下走
          // 标 blocked，hub 一抖就把可能在跑的任务判死（blocked 不在 syncRemote 的 watched 里）。
          rec.blockRetryAt = Date.now() + 60000
          trace('dispatch journal expired ' + taskId + '：hub 查询失败（'
            + (res.error || res.status || 'unknown') + '），不能断言远端没有，推迟 60 秒再判')
          continue
        }
      }
      const marked = await call('POST', '/api/mark', {
        task_id: taskId,
        status: 'blocked',
        note: '派工结果未知超过 ' + Math.round(DISPATCH_JOURNAL_TTL_MS / 60000) + ' 分钟仍未澄清（已尝试 '
          + Number(rec.attempts || 0) + ' 次），已停止自动重派；请人工确认副机上是否已有这条任务',
      })
      reconcileTouchedBoard = true
      if (marked.ok) {
        expiredJournal.delete(taskId)
        // v1.3.3（复核 💭）：以前只从内存表里删，盘上那条（v1.3.3 起会带 expired 标记留着）
        // 会在下一轮读回合并时重新回到 expiredJournal，然后被反复标 blocked。
        journalDrop(taskId)
        trace('dispatch journal expired ' + taskId + '：超过 TTL 未澄清，已标 blocked')
      } else {
        // v1.2.3（复核 D6）：mark 失败时**不能**丢掉这条凭据 —— 丢了以后板上永远停在
        // claimed，既没人重派也没人升级。保留条目，60 秒后再试。
        rec.blockRetryAt = Date.now() + 60000
        trace('dispatch journal expired ' + taskId + '：标 blocked 失败（'
          + (marked.error || marked.status) + '），保留条目 60 秒后重试')
      }
    }
  }

  /**
   * 把"结果未知"的派工查清楚（#10-1 的核心）：远端任务列表里若存在同 goal、
   * 且创建时间晚于本次派发尝试的任务，就是它 —— 直接 attach，绝不重派。
   * 只有确认远端**没有**这条任务（超过 UNKNOWN_GRACE_MS 仍查不到）才放回队列。
   */
  /**
   * 把「结果不确定」的任务有界地升级成板子上的 blocked —— 有界（不再自动重派），
   * 且必须让人看见（E1-3 / E1-7）。标成功才删 journal；失败保留并 60 s 后重试
   * （复核 D6：删了凭据会让板上永远停在 claimed，没人再碰）。
   */
  async function escalateUnknownToBlocked(taskId, attempts, why) {
    const marked = await call('POST', '/api/mark', {
      task_id: taskId,
      status: 'blocked',
      note: '派工结果不确定：' + why + '已尝试 ' + attempts + ' 次，已停止自动重派；'
        + '请人工确认副机上是否有同名任务，确认后手动放回队列',
    })
    reconcileTouchedBoard = true
    if (marked.ok) {
      journalDrop(taskId)
      trace('dispatch unknown 达上限 ' + taskId + '（attempts=' + attempts + '）已标 blocked：' + why)
      return 'dropped'
    }
    journalSet(taskId, { blockRetryAt: Date.now() + 60000 })
    trace('dispatch unknown 达上限 ' + taskId + '（attempts=' + attempts + '）标 blocked 失败，保留条目稍后重试: '
      + (marked.error || marked.status))
    return 'retry'
  }

  async function reconcileUnknownDispatches(snap) {
    let adopted = 0
    // 本轮已经认领回来的远端任务：两条板子任务同 goal 时，避免都绑到同一条远端任务
    // （那样第二条会"假完成"）。
    const matched = new Set()
    // v1.2.3（复核 D3/D4）：板子上**已经被别的任务引用**的 remote_id 不能再被认领，
    // 否则两条板子任务会指向同一条远端任务，其中一条从未执行却被标成完成。
    const occupied = new Set()
    const snapById = new Map()
    for (const t of Array.isArray(snap && snap.tasks) ? snap.tasks : []) {
      snapById.set(String(t.id), t)
      if (t.remote) occupied.add(String(t.remote))
    }
    // v1.2.2（复核 中）：同一个节点的多条 unknown 只查一次 /tasks，失败结果也缓存
    // —— 以前每个条目各打一次请求（写超时 20 s 时可能把整轮 busy 拖满）。
    const tasksCache = new Map()
    for (const [taskId, rec] of Array.from(dispatchJournal.entries())) {
      if (disposed) return adopted
      if (rec.phase !== 'unknown') continue
      // v1.3.6（复核 F1）：同机双实例共用一份 journal —— 别人新鲜持有的条目不许动。
      // 这里的 untake 以前不带 holder，板子那层的 holder 校验因缺省放行，会把 A 实例
      // 正在飞的任务放回队列、再派一条。归属判断要放在所有写操作之前。
      if (!holderUsable(rec, taskId)) continue
      // mark 失败过的条目退避 60 s 再试，别每个 tick 都打一次板子。
      if (Number(rec.blockRetryAt || 0) > Date.now()) continue
      // 暂停期间不碰远端状态：查询之后的 untake 与面板的"读快照 → 归档"是同一类竞态。
      if (Date.now() < dispatchState.pausedUntil) {
        if (Date.now() - lastPausedTrace > 30000) {
          lastPausedTrace = Date.now()
          trace('dispatch reconcile paused，停在 ' + taskId)
        }
        break
      }
      const boardTask = snapById.get(String(taskId))
      // v1.2.3（复核 D3）：板上已经回绑 remote 却还留着 journal（崩在 attach 与删除之间），
      // 说明这条任务正在副机上跑。**绝不能 untake** —— 那会把一条 running 任务放回队列
      // 再派一条，而且 untake 后 syncRemote 不再看它，旧任务的结果永远回不来。
      if (boardTask && boardTask.remote) {
        journalDrop(taskId)
        trace('dispatch journal drop ' + taskId + '：板上已有 remote=' + boardTask.remote + '（只清账，不动板子）')
        continue
      }
      const ageMs = Date.now() - Number(rec.at || 0)
      const cacheKey = String(rec.nodeId || '')
      let res = tasksCache.get(cacheKey)
      if (!res) {
        const q = '/tasks' + (rec.nodeId ? '?node=' + encodeURIComponent(String(rec.nodeId)) : '')
        res = await remoteUi(q)
        tasksCache.set(cacheKey, res)
      }
      if (!res.ok) {
        if (Date.now() - lastReconcileTrace > 60000) {
          lastReconcileTrace = Date.now()
          trace('dispatch reconcile: 查不了远端任务列表（' + (res.error || res.status) + '），' + taskId + ' 保持结果未知，先不重派')
        }
        continue
      }
      const rows = res.data && Array.isArray(res.data.tasks) ? res.data.tasks : []
      const { candidates, absenceProvable } = matchRemoteCandidates(rows, rec, matched, occupied)
      // 多个候选说明这个窗口里同 goal 的任务不止一条，无法确定哪条是本任务的 ——
      // 宁可继续等（或最终升级 blocked），也不能随便认领一条造成"假完成"。
      // 复核（v2.0.6，P1-2）：更不能再往下走 untake —— 一旦放过占位，下一轮就会
      // 重新派一条，而远端可能已经有两条在跑（重复执行）。多候选只保留/升级。
      if (candidates.length > 1) {
        const ambiguous = Number(rec.ambiguous || 0) + 1
        if (ambiguous >= MAX_DISPATCH_ATTEMPTS) {
          await escalateUnknownToBlocked(taskId, Math.max(Number(rec.attempts || 0), ambiguous),
            '远端有 ' + candidates.length + ' 条同目标任务，无法唯一关联；')
        } else {
          journalSet(taskId, {
            ambiguous,
            lastError: '远端有 ' + candidates.length + ' 条同目标任务，无法唯一关联（第 ' + ambiguous + '/' + MAX_DISPATCH_ATTEMPTS + ' 次）',
          })
          if (Date.now() - lastReconcileTrace > 60000) {
            lastReconcileTrace = Date.now()
            trace('dispatch reconcile: ' + taskId + ' 有 ' + candidates.length + ' 个候选，无法唯一确定；保持占位、不 untake、不重派')
          }
        }
        continue
      }
      const hit = candidates.length === 1 ? candidates[0] : null
      if (hit) {
        matched.add(String(hit.taskId || ''))
        const machine = rec.machine || boardMachineName(nodeMachine({ nodeId: rec.nodeId }) || rec.nodeId)
        const out = await attachTask(taskId, String(hit.taskId), machine)
        reconcileTouchedBoard = true
        // attach 成功或失败都把 journal 清掉：失败那一路已经由 attachTask 写进
        // pendingAttach，继续留着只会每轮重复 attach。
        journalDrop(taskId)
        if (out.ok) {
          occupied.add(String(hit.taskId))
          dispatchState.dispatched += 1
          adopted += 1
          trace('dispatch recovered ' + taskId + ' remote=' + hit.taskId + '（结果未知 → 远端确有此任务，只补绑不重派）')
        } else {
          trace('dispatch recovered ' + taskId + ' remote=' + hit.taskId + ' 但 attach 失败，转 pendingAttach: ' + String(out.error || out.status))
        }
        continue
      }
      // v1.2.3（复核 D3）：板上 running 说明副机上确实在跑（多半是 remote 字段还没回写）。
      // 此时 untake 会把正在执行的任务作废，一律不动，等它自己结束。
      if (boardTask && boardTask.status === 'running') {
        if (Date.now() - lastReconcileTrace > 60000) {
          lastReconcileTrace = Date.now()
          trace('dispatch reconcile: ' + taskId + ' 板上 running，不 untake（等它结束）')
        }
        continue
      }
      if (ageMs > UNKNOWN_GRACE_MS) {
        const attempts = Number(rec.attempts || 0)
        // v1.2.4：反查窗口被截断时，"查不到"不能当成"远端没有"。宁可停在结果未知，
        // 也不能 untake 重派 —— 重派的代价是副机上多跑一条，而多等一会儿只是慢。
        // 反复确认不了（默认 3 轮）就升级 blocked，把这件事交给人看。
        if (!absenceProvable) {
          const unresolved = Number(rec.unresolved || 0) + 1
          if (unresolved >= MAX_DISPATCH_ATTEMPTS) {
            await escalateUnknownToBlocked(taskId, Math.max(attempts, unresolved),
              '远端任务列表被截断（/tasks 只回 ' + rows.length + ' 条，hub 上限），无法确认那条任务是否存在；')
            continue
          }
          journalSet(taskId, {
            unresolved,
            lastError: '反查列表被截断（' + rows.length + ' 条），无法确认远端有没有这条任务',
          })
          if (Date.now() - lastReconcileTrace > 60000) {
            lastReconcileTrace = Date.now()
            trace('dispatch unknown ' + taskId + '：/tasks 只回了 ' + rows.length + ' 条（hub 上限）且都比发出时刻新，'
              + '不能判定"远端没有"，先保持结果未知（第 ' + unresolved + '/' + MAX_DISPATCH_ATTEMPTS + ' 次）')
          }
          continue
        }
        if (attempts >= MAX_DISPATCH_ATTEMPTS) {
          // 有界：不能再 untake 了，否则"远端建单成功但回执总丢"会无限重派。
          // 升级成 blocked 让人看见（E1-3 有界 + E1-7 未决要升级）。
          await escalateUnknownToBlocked(taskId, attempts, '已尝试 ' + attempts + ' 次仍未在远端找到这条任务，')
          continue
        }
        // 远端确实没有 → 这次派发没落地。把板子上的占位放掉，下一轮正常重派。
        const released = await call('POST', '/api/untake', {
          task_id: taskId,
          machine: cfg.machine,
          holder: INSTANCE_HOLDER,
          note: '派工结果未知已澄清：远端没有这条任务，放回队列',
        })
        reconcileTouchedBoard = true
        // 放回成功、或板子明确说"不是你占的"（409）才可以清条目；超时/5xx 属于
        // 结果未知 —— 条目保留，否则板上永远停在 claimed 且没人再碰它。
        if (released.ok || Number(released.status) === 409) {
          // v1.2.3（复核 D1）：这里不能删条目 —— 删了 attempts 就归零，上限与 TTL
          // 永远不会到达，结果就是"永远重派"。改成 released 相位：保留 attempts，
          // 下一轮重新 take 时继续累加。
          journalSet(taskId, { phase: 'released', releasedAt: Date.now(), lastError: '' })
          trace('dispatch unknown 已澄清 ' + taskId + '（远端无此任务，' + ageMs + 'ms，attempts='
            + (attempts + 1) + '）' + (released.ok ? '，已放回队列' : '，放回时板子说已不归本机（409）'))
        } else {
          trace('dispatch unknown 澄清后放回失败 ' + taskId + '，保留日志下一轮重试: ' + (released.error || released.status))
        }
      }
    }
    return adopted
  }

  /**
   * v1.3.0（#10-2 · 复核「attach 不校验远端仍在」）：attach 之前先问 hub 这条远程任务
   * 是否还在。远端任务可能已被回收（/purge、hub 重启），也可能压根没建出来 —— 两种
   * 情况下把 remote_id 写进板子都是错的：板上显示"正在跑"，syncRemote 却永远等不到
   * 终态，最后变成一条谁也不敢动的 stale。
   * 返回 { known: true|false|null }：null = 查不清（超时/5xx），不阻拦，保持旧容错行为。
   */
  async function probeRemoteTask(remoteId) {
    if (!remoteId) return { known: false }
    const res = await remoteUi('/task?taskId=' + encodeURIComponent(String(remoteId)))
    if (res.ok && res.data && res.data.task) return { known: true, task: res.data.task }
    // v1.3.3（复核 🟡4 / F4）：以前任何 404 都当「任务不存在」，随后把板子任务标 failed。
    // 但 404 也可能来自旧版 hub、反代或路由前缀变化 —— 那种情况下任务其实在跑，标 failed
    // 等于把一条正常任务判死。只有 hub 明确回答 error=task-unknown 才认定不存在。
    if (res.status === 404) {
      const code = String((res.data && (res.data.error || res.data.code || res.data.message)) || '')
      if (/task[-_]?unknown/i.test(code)) return { known: false }
      return { known: null, error: code || '404' }
    }
    return { known: null, error: res.error || res.status }
  }

  /** 回绑板子；失败就把"板子任务号 → 远程任务号"记下来，下一轮重试（复核 #4）。 */
  async function attachTask(taskId, remoteId, machineName) {
    // v1.3.0：绑一条不存在的远端任务 = 让板子永远停在"进行中"，所以先核实。
    const probe = await probeRemoteTask(remoteId)
    if (probe.known === false) {
      const marked = await call('POST', '/api/mark', {
        task_id: taskId,
        // v1.3.9（复核 D2）：板子 do_mark 比的是**执行机**（do_attach 写入的 t.machine），
        // 这里以前传调度器名 cfg.machine，多机部署下必 409「不是你占的」。
        machine: machineName,
        holder: INSTANCE_HOLDER,
        status: 'failed',
        note: '远端任务不存在（hub 上查不到 ' + remoteId + '），没有写入 remote_id；'
          + '副机上这条任务可能已被回收或从未建出来，请重新建单派发',
      })
      trace('attach skipped ' + taskId + ': 远端任务 ' + remoteId + ' 不存在'
        + (marked.ok ? '，已把板子任务标 failed' : '，标 failed 失败: ' + (marked.error || marked.status)))
      return { ok: false, status: 404, error: 'remote-missing' }
    }
    const out = await call('POST', '/api/attach', { task_id: taskId, remote_id: remoteId, machine: machineName })
    if (out.ok) {
      // v1.3.11（复核 D6）：记进本机账本 —— syncRemote 用它判断板上的 remote_id
      // 是否还是本机当初绑的那条（被别人重派过就不再回写）。
      rememberRemoteOwner(taskId, remoteId, machineName)
      // 记进 removed：save 时把这条从磁盘合并结果里剔掉，避免"补绑成功又被盘上旧记录复活"。
      pendingAttachRemoved.add(String(taskId))
      pendingAttach.delete(taskId)
      savePendingAttach()
      return out
    }
    const prev = pendingAttach.get(taskId)
    pendingAttach.set(taskId, {
      remoteId,
      machine: machineName,
      tries: ((prev && prev.tries) || 0) + 1,
      // at 只记第一次失败的时间：TTL 从"开始等补绑"算，不在重试时刷新
      at: (prev && prev.at) || Date.now(),
    })
    savePendingAttach()
    return out
  }

  /** 重试上一轮没绑上的 attach —— 只重试 attach，绝不重新 dispatch（否则远程会跑两遍）。 */
  async function retryPendingAttach() {
    if (!pendingAttach.size) return
    for (const [taskId, info] of Array.from(pendingAttach.entries())) {
      if (disposed) return
      // v1.3.3（复核 🟡3）：上一轮标 blocked 失败过 → 60 秒内不再碰它。
      const retryAt = Number(pendingAttachRetryAt.get(String(taskId)) || 0)
      if (retryAt > Date.now()) continue
      const tries = Number(info.tries || 0)
      // v1.2.3（复核 S4）：以前无限重试（4 秒一次、约 5400 次），失败得再多也不告警。
      // 超过上限就升级成 blocked 让人看见；只有标记成功才丢弃待补绑记录。
      if (tries >= 20) {
        const marked = await call('POST', '/api/mark', {
          task_id: taskId,
          // v1.3.9（复核 D2）：同上 —— 归属校验按执行机，不按调度器。
          machine: info.machine || cfg.machine,
          holder: INSTANCE_HOLDER,
          status: 'blocked',
          note: '派工已发出（remote=' + info.remoteId + '）但回绑失败超过 ' + tries + ' 次，已停止自动重试；'
            + '副机上这条任务可能已经跑完，请人工核对后归档',
        })
        if (marked.ok) {
          pendingAttach.delete(String(taskId))
          pendingAttachRetryAt.delete(String(taskId))
          pendingAttachRemoved.add(String(taskId))
          savePendingAttach()
          trace('attach retry 放弃 ' + taskId + ' remote=' + info.remoteId + '：回绑失败 ' + tries + ' 次，已标 blocked')
        } else {
          // 失败也要退避：tries 已经停在 20，不分次数的话下一 tick 又会打一次。
          // v2.8.0（A2）：退避表同样有界。
          rememberBounded(pendingAttachRetryAt, String(taskId), Date.now() + 60000, 2000)
          trace('attach retry 已达上限但标 blocked 失败 ' + taskId + ': ' + (marked.error || marked.status) + '（60 秒后再试）')
        }
        continue
      }
      const out = await attachTask(taskId, info.remoteId, info.machine)
      if (out.ok) {
        dispatchState.dispatched += 1
        // v1.3.7（复核 F9）：记下这一轮补绑成功的任务 —— escalate 跳过它，别把刚绑好的
        // 任务再判成"未澄清"并标 blocked。
        attachedThisRound.add(String(taskId))
        pendingAttachRetryAt.delete(String(taskId))
        trace('attach retried ok ' + taskId + ' remote=' + info.remoteId)
      } else if (out.error === 'remote-missing') {
        // v1.3.0：远端任务已经不存在了，再重试也没有意义 —— 板子那侧已经标了 failed，
        // 这里把待补绑记录清掉，别让它每小时再报一次错。
        pendingAttach.delete(String(taskId))
        pendingAttachRetryAt.delete(String(taskId))
        pendingAttachRemoved.add(String(taskId))
        savePendingAttach()
        trace('attach retry 停止 ' + taskId + ' remote=' + info.remoteId + '：远端任务不存在，已清理待补绑记录')
      } else {
        const n = (pendingAttach.get(taskId) || {}).tries || 1
        if (n % 5 === 1) trace('attach retry ' + taskId + ' #' + n + ' 仍未成功: ' + (out.error || out.status))
      }
    }
  }

  async function dispatchOnce() {
    if (disposed || dispatchState.dispatching) return 0
    dispatchState.dispatching = true
    dispatchState.lastTickAt = Date.now()
    let launched = 0
    try {
      // v1.3.7（复核 F9）：每一轮重新记账 —— 上一轮补绑成功的任务不该影响这一轮的判定。
      attachedThisRound.clear()
      // v1.3.3（复核 🟡4 / F7）：在途收尾（补绑、TTL 升级）对**所有角色**都要跑。
      // 以前 observer 闸门在第一行，连这两步都跳过 —— 一台从 owner 切成 observer 的
      // Host 手里可能还有已认领/待补绑的任务，切完就永远没人收尾，而且一行日志都没有。
      await retryPendingAttach()
      if (disposed) return launched
      await escalateExpiredJournal()
      if (disposed) return launched
      // v1.3.0（#10-2 · 调度所有权）：observer 只建单、不派工 —— 也不做 reconcile/untake，
      // 否则两台 Host 会互相把对方在跑的任务放回队列。
      if (cfg.dispatchRole === 'observer') {
        if (!observerRoleTraced) {
          observerRoleTraced = true
          trace('dispatch role=observer：本轮只做在途收尾（补绑 / 超期升级），不认领新任务')
        }
        return launched
      }
      // 面板清理期间暂停认领：清理是"读快照 → 逐条归档"，这几秒里若调度器把某条
      // queued 任务 take 走并派到副机，随后的 release 会把正在跑的任务作废。
      // pausedUntil 由 /api/board/ui/dispatch-pause 设置，且有上限、会自然过期。
      // 注意它只挡"认领新任务"：上面的在途收尾照跑，否则暂停 2 分钟里补绑也停了。
      if (Date.now() < dispatchState.pausedUntil) return launched
      // v1.2.3（复核 D3）：快照必须提到 reconcile **之前** —— 反查要拿到两样板上事实：
      // 这条任务是否已经回绑了 remote（说明副机上正跑着，绝不能 untake），
      // 以及哪些 remote 已被别的任务占用（避免两条板子任务绑同一条远端任务）。
      // 以前快照在后面，rc 完全看不见板上状态，崩在 attach 与删 journal 之间就会
      // 把正在跑的任务放回队列再派一条。
      let snap = await snapshot(0)
      if (!snap.ok) {
        // 板子读不到 = 这一轮什么都干不了，以前是静默 return 0（板上看不出任何异常）。
        if (Date.now() - lastSnapFailTrace > 60000) {
          lastSnapFailTrace = Date.now()
          trace('dispatch idle: 读板子失败 ' + (snap.error || snap.status || '') + (snap.hint ? '（' + snap.hint + '）' : ''))
        }
        return 0
      }
      if (disposed) return launched
      // v1.2.0（#10-1）：先把"结果未知"的在途派工查清楚 —— 它们可能已经在副机上跑了。
      // 这一步必须在挑新任务之前，也不能因为 queue 为空就跳过（否则未知记录永远悬着）。
      // v1.2.2（复核 中）：reconcile 里也有远端写（untake / mark），必须计入 inFlight，
      // 否则 dispatch-pause 会在它还没结束时声称"已经停手"。
      dispatchState.inFlight += 1
      reconcileTouchedBoard = false
      try {
        launched += await reconcileUnknownDispatches(snap)
      } finally {
        dispatchState.inFlight -= 1
      }
      if (disposed) return launched
      // reconcile 改过板子（补绑 / 放回 / 标 blocked）→ 快照已过期，重取一次再挑任务。
      if (reconcileTouchedBoard) {
        reconcileTouchedBoard = false
        const fresh = await snapshot(0)
        if (fresh.ok) snap = fresh
        if (disposed) return launched
      }
      // 复核存疑（v1.2.3）：stale 也可能是"别的机器认领后失联、但 remote 已经绑上"的任务，
      // 那种再派一遍就是双跑 —— 已绑 remote 的一律不进队列。
      // v2.6.12：maintenance 任务只由副机 worker 认领 —— 它没有命令面、也不该起 agent 会话。
      // 不过滤的话会被当成 agent 任务派给 remote-agent，等于让一个会话去「读版本号」。
      // 判定抽在 lib/dispatch-filter.js（纯函数，有单测）。
      const queue = snap.tasks.filter((t) => shouldAutoDispatch(t))
      // v1.2.0（#10-1）：上一轮"已认领但没发出"的任务在板上是 claimed/running，不在 queue 里。
      // 单独捞出来补发；板上已经没有这条、或已经绑过 remote_id 的，就把日志条目丢掉。
      const byIdAll = new Map(snap.tasks.map((t) => [String(t.id), t]))
      const resume = []
      for (const [boardId, rec] of Array.from(dispatchJournal.entries())) {
        // v1.2.3（复核 D1）：released = "结果未知已澄清、已放回队列"。它留在 journal 里的
        // 唯一目的是**记住 attempts**（否则上限与 TTL 永远到不了）；任务本身会从 queue 正常进入
        // worklist，这里不补发，只做清理。
        if (rec.phase === 'released') {
          const rt = byIdAll.get(String(boardId))
          if (!rt || rt.remote) {
            journalDrop(boardId)
            trace('dispatch journal drop ' + boardId + '：' + (rt ? '板上已回绑' : '板上已无此任务') + '（released 清账）')
          }
          continue
        }
        // taking = take 已经发出但还没确认，语义与 claimed 相同（都表示"dispatch 一次没发过"）。
        if (rec.phase !== 'claimed' && rec.phase !== 'taking') continue
        // v1.3.4（复核 🔴-1/F4）：别人实例的在途记录不补发 —— resume 不过 /api/take，
        // 没有 holder 护栏的话 B 读到 A 的 taking 就直接 /dispatch，同一条任务跑两遍。
        if (!holderUsable(rec, boardId)) continue
        const t = byIdAll.get(String(boardId))
        // 复核 B3（v1.2.1）：snapshot() 映射后的字段叫 remote，不是 remote_id；
        // 写错字段名会让这条 drop 分支永远不成立，残留 claimed 会被直接补发 → 双跑。
        if (!t || t.remote) {
          journalDrop(boardId)
          trace('dispatch journal drop ' + boardId + '：' + (t ? '板上已回绑' : '板上已无此任务'))
          continue
        }
        // v1.2.1 复核（中）：板上由**别的机器或同机 worker**占着时，这不是"本机已认领未发出"，
        // 而是别人正在跑 —— 既不补发也不 take，留着条目等板子自己收敛（或 TTL 升级）。
        const holderIsUs = isResumeClaimOwner(t, INSTANCE_HOLDER, cfg.machine, machineAlias)
        if (!holderIsUs) {
          if (rememberOnce(heldTraced, boardId)) {
            trace('dispatch journal hold ' + boardId + '：板上由 ' + (t.holder || t.taker || '未知占位') + ' 占着（不是本实例），不补发')
          }
          continue
        }
        if (!queue.some((q) => String(q.id) === String(boardId))) resume.push(t)
      }
      // v2.6.12：resume 这一支也必须过同一道 maint 过滤 —— 正常路径进不来（maint 不会被
      // 派出去，也就没有 journal 记录），但 /api/board/ui/attach 能手工给 maint 任务写
      // remote_id，重启后 journal 恢复就会把它当 agent 续派。
      const worklist = resume.filter((t) => !isMaintMode(t.mode)).concat(queue)
      if (!worklist.length) return 0
      // 板子上 running 的任务数就是"这台机器在跑几条"，自动派工按它挑最闲的。
      const load = new Map()
      for (const t of snap.tasks) {
        if (t.status !== 'running' || !t.machine) continue
        const k = machineAlias(t.machine)
        if (k) load.set(k, (load.get(k) || 0) + 1)
      }
      const nodesRes = await remoteUi('/nodes')
      if (disposed) return launched
      const nodes = nodesRes.ok && nodesRes.data && Array.isArray(nodesRes.data.nodes) ? nodesRes.data.nodes : []
      if (!nodes.length) {
        // v1.1.12 观测补齐：remote-agent hub 没加载 / worker 全掉线时，这里曾一句话不留地
        // return 0。板上只能看到"任务一直 queued"，没有任何线索指向 hub —— 2026-11-07 的
        // 事故就是这样（profile 重建把 remote-agent 行丢了，19387 根本没有监听）。
        if (Date.now() - lastHubEmptyTrace > 60000) {
          lastHubEmptyTrace = Date.now()
          const why = !nodesRes.ok
            ? 'nodes 请求失败: ' + (nodesRes.error || nodesRes.status || 'unknown')
            : 'nodes=0'
          trace('dispatch idle: remote-agent 没有在线节点（' + why + '），检查 hub 是否加载、19387 是否在听、worker 是否连上')
        }
        return 0
      }
      const online = nodes.filter((n) => n && n.online !== false)
      for (const t of worklist) {
        if (disposed) break
        // 复核 #8：暂停可能在本轮 tick 中途才设置 —— 每条开始前重新确认，否则调用方
        // 收到 paused=true 之后，这一轮还会继续 take/dispatch（清理的竞态窗口没关上）。
        if (Date.now() < dispatchState.pausedUntil) {
          if (Date.now() - lastPausedTrace > 30000) {
            lastPausedTrace = Date.now()
            trace('dispatch paused mid-round, stop before ' + t.id)
          }
          break
        }
        const boardId = String(t.id)
        const journalRec = dispatchJournal.get(boardId)
        // v1.3.4（复核 🔴-1/F4）：这条任务如果在另一个实例手里还新鲜，本实例不认领。
        if (journalRec && !holderUsable(journalRec, boardId)) continue
        // v1.2.3（复核 D6）：升级 blocked 失败过的条目先歇 60 秒，别每个 tick 打一次板子。
        if (journalRec && Number(journalRec.blockRetryAt || 0) > Date.now()) continue
        // v1.2.3（复核 S2）：明确的失败先退避，别 4 秒一次地重试。
        const backoff = dispatchBackoff.get(boardId)
        if (backoff && Number(backoff.until || 0) > Date.now()) continue
        // v2.7.2：带 model 的 agent 任务不进远程桥 —— headless 后端固定用副机默认模型，
        // 任何显式 model 都会被它拒绝（实测「远程 failed：headless 后端不支持指定模型」）。
        // 这类任务留给副机自己的 worker 认领（worker 支持 model），否则「选模型」必失败。
        if (!canDispatchRemote(t)) {
          // v2.8.0（FIX-13）：以前这里直接 add 无上界 —— 一天几百条任务，长跑进程会一直长。
          if (rememberOnce(modelSkipTraced, boardId)) {
            trace('dispatch skip ' + boardId + ': 带 model 的 agent 任务留给副机 worker（远程桥 headless 不支持指定模型）')
          }
          continue
        }
        const node = pickNode(online, t.machine, load)
        if (!node) {
          if (Date.now() - lastNoNodeTrace > 60000) {
            lastNoNodeTrace = Date.now()
            trace('dispatch skip ' + t.id + ': 没有匹配的在线节点（要 ' + (t.machine || '任意') + '）')
          }
          continue
        }
        const target = String(node.nodeId || '')
        // 认领/回执写板子时要用**机器名**（mb14），不是 nodeId（host-b）——
        // 否则看板的 machine 列会被 nodeId 覆盖，和 /api/boot 上报的 MB14 对不上。
        const machineName = boardMachineName(nodeMachine(node) || target)
        const goal = String(t.goal || t.title || '')
        const mode = t.mode === 'exec' ? 'exec' : 'agent'
        const workspace = String(t.workspace || '')
        // v1.2.0（#10-1）：上一轮已经认领、且板子上确实还由本机占着 —— 直接补发，不再 take。
        // 判据用板上现状（status/taker）而不是日志条目本身：journal 里写着 claimed、板上却
        // 还是 queued，说明那次 take 根本没落地（例如超时但没送达），必须重新认领。
        // v1.2.1 复核（中）：不校验认领归属会抢别人的单 —— 板上 taker 是另一台机器时
        // 只是"别人占着"，不是"本机已认领未发出"。
        // LOG-02：判据改为结构化 holder === INSTANCE_HOLDER（holder 为空时仅 taker 明确等于本机才作 legacy 兜底，
        // 绝不再把「holder=worker、taker 空」误判为本机而补发重派）。
        const ownerIsUs = isResumeClaimOwner(t, INSTANCE_HOLDER, cfg.machine, machineAlias)
        const resumeClaimed =
          Boolean(journalRec && (journalRec.phase === 'claimed' || journalRec.phase === 'taking')) &&
          ownerIsUs &&
          (t.status === 'claimed' || t.status === 'running' || Boolean(t.holder) || Boolean(t.taker))
        // v1.2.3（复核 D1）：attempts 有上限。到顶不再派，升级 blocked 让人看见；标记失败
        // 就留着条目退避重试 —— 绝不能既标不上又不留凭据。
        if (!resumeClaimed && Number((journalRec || {}).attempts || 0) >= MAX_DISPATCH_ATTEMPTS) {
          const marked = await call('POST', '/api/mark', {
            task_id: boardId,
            status: 'blocked',
            note: '派工结果不确定：已尝试 ' + Number(journalRec.attempts || 0) + ' 次仍未落地，已停止自动重派；'
              + '请人工确认副机上是否有同名任务，确认后手动放回队列',
          })
          if (marked.ok) {
            journalDrop(boardId)
            trace('dispatch unknown 达上限 ' + boardId + '（attempts=' + Number(journalRec.attempts || 0) + '），已标 blocked')
          } else {
            journalSet(boardId, { blockRetryAt: Date.now() + 60000 })
            trace('dispatch unknown 达上限 ' + boardId + '，标 blocked 失败（' + (marked.error || marked.status) + '），保留条目 60 秒后重试')
          }
          continue
        }
        // inFlight 包住 take→dispatch→attach：暂停接口要等它归零才能确认"已经停手"。
        dispatchState.inFlight += 1
        try {
        if (resumeClaimed) {
          trace('dispatch resume ' + boardId + ': 上一轮已认领未发出，直接补发（不重新 take）')
        } else {
          // v1.2.3（复核 S7）：take 之前先落一条 taking。崩在"take 成功、claimed 还没写"
          // 之间时，板上是本机 claimed、journal 里却什么都没有 —— queue 只收 queued/stale、
          // resume 只遍历 journal，这条任务就成孤儿，谁也管不到它。
          if (!journalSet(boardId, { nodeId: target, machine: machineName, goal, mode, workspace, phase: 'taking' })) {
            trace('dispatch hold ' + boardId + ': 状态落盘失败，本轮不认领（否则崩溃后会在副机上重复执行）')
            continue
          }
          const take = await call('POST', '/api/take', {
            task_id: boardId,
            machine: cfg.machine,
            minutes: 10,
            // v1.3.3（复核 F1）：同机可能有两个 DSH 进程，板子只看 machine 会把别人的
            // 占位当成自己的重入 —— 带上实例身份，第二个进程会收到 409 而不是继续派工。
            holder: INSTANCE_HOLDER,
          })
          if (!take.ok) {
            // v1.3.4（复核 🟡）：token 配错时 take 恒 401/403，被 isUnknownOutcome 归为
            // 「已知失败」后只退避，板子上一点痕迹都没有，看起来就是"永远不派工"。
            if ((take.status === 401 || take.status === 403) && Date.now() - lastAuthWarnAt > 60000) {
              lastAuthWarnAt = Date.now()
              trace('dispatch 认领被拒（HTTP ' + take.status + '）：板子鉴权不通过，检查本机 token 与板子 authTokens'
                + '（' + boardBase + '）')
            }
            if (isUnknownOutcome(take)) {
              // 认领结果未知：不能当成功往下派（可能没占上），也不能当失败重来 ——
              // 记 claimed，下一轮按板上 taker/status 判定到底占没占上。
              journalSet(boardId, {
                nodeId: target, machine: machineName, goal, mode, workspace,
                phase: 'claimed', lastError: 'take 结果未知：' + String(take.error || take.status),
              })
              trace('take unknown ' + boardId + ': ' + String(take.error || take.status) + '（下一轮按板上 taker 判定，不盲目重来）')
            } else {
              // 明确的拒绝（4xx / 已被人抢走）：退避后再试，别每 4 秒打一次。
              const wait = bumpBackoff(boardId, take.error || take.status)
              journalDrop(boardId)
              trace('take skip ' + boardId + ': ' + (take.error || take.status) + '（' + Math.round(wait / 1000) + ' 秒后再试）')
            }
            continue
          }
        }
        if (disposed) {
          // 已经认领但插件被卸载：把板子上的占位放掉，别留一条永远 running 的任务。
          await call('POST', '/api/untake', { task_id: boardId, machine: cfg.machine, holder: INSTANCE_HOLDER, note: '插件已卸载，未派发' }).catch(() => {})
          break
        }
        // 认领已确认，先把"已认领"落盘 —— 从这里到 dispatch 返回之间崩溃，下一轮还能补发。
        journalSet(boardId, { nodeId: target, machine: machineName, goal, mode, workspace, phase: 'claimed' })
        // v1.2.1（复核 B1）：真正发出之前就把相位改成 unknown 并记下 sentAt。
        // claimed 只允许表示"一次都没发出"；否则 POST 在飞时崩溃，下一轮会把
        // "可能已在副机上跑"的任务又补发一遍。
        const prevAttempts = Number((dispatchJournal.get(boardId) || {}).attempts || 0)
        // v1.2.3（复核 S3）：这条"结果未知"必须先落盘成功才允许发请求。写盘失败还发的话，
        // 崩在请求之后就是"副机上建了任务、本地一点记录都没有"，永远查不回来。
        const wroteUnknown = journalSet(boardId, {
          nodeId: target, machine: machineName, goal, mode, workspace,
          phase: 'unknown', sentAt: Date.now(), attempts: prevAttempts + 1, lastError: '',
        })
        if (!wroteUnknown) {
          await call('POST', '/api/untake', {
            task_id: boardId, machine: cfg.machine, holder: INSTANCE_HOLDER, note: '状态落盘失败，本轮不派发',
          }).catch(() => {})
          journalDrop(boardId)
          trace('dispatch hold ' + boardId + ': 结果未知相位写盘失败，本轮不派发（避免远端建单而本地无记录）')
          continue
        }
        const sent = await remoteUi('/dispatch', {
          goal,
          node: target,
          mode,
          // 复核 #21（v1.1.2）：remote-agent 对 exec 任务的默认审批是 manual ——
          // 不显式传 auto 的话，命令任务会静默挂在 pending_approval 等 30 分钟，
          // 板上却显示 running（syncRemote 只认终态）。默认 auto，可用
          // config.dispatchApproval: 'manual' 改回人工审批。
          approval: cfg.dispatchApproval,
          workspace: workspace || undefined,
          // v2.7.2：远程桥（headless）只认副机默认模型 —— 传 model 必被拒
          // （「headless 后端不支持指定模型」）。带 model 的 agent 任务已在上面
          // 用 canDispatchRemote() 挡掉；这里再兜一层，连 cfg.defaultModel 也不塞，
          // 免得「没选模型」的任务照样被 host 的默认模型推进同一个坑。
          model: undefined,
        })
        if (!sent.ok) {
          if (isUnknownOutcome(sent)) {
            // v1.2.0（#10-1）核心：结果未知时**不 untake、不重派**。
            // 副机上这一刻可能已经在跑了，重派就是同一条任务跑两遍；下一轮由
            // reconcileUnknownDispatches() 拿 goal+创建时间反查，确认存在就只补绑。
            const why = String(sent.error || sent.status || 'unknown')
            journalSet(boardId, { nodeId: target, machine: machineName, goal, mode, workspace, phase: 'unknown', lastError: why })
            dispatchState.lastError = 'dispatch 结果未知：' + why
            trace('dispatch unknown ' + boardId + ' → ' + target + ': ' + why + '（先查远端再决定，不重派）')
            continue
          }
          dispatchState.lastError = String(sent.error || 'dispatch failed')
          // 明确的失败（hub 4xx 之类）：放回板子并退避，别每 4 秒重来一遍。
          const wait = bumpBackoff(boardId, dispatchState.lastError)
          journalDrop(boardId)
          await call('POST', '/api/untake', { task_id: boardId, machine: cfg.machine, holder: INSTANCE_HOLDER, note: '派发失败：' + dispatchState.lastError })
          trace('dispatch failed ' + boardId + ': ' + dispatchState.lastError + '（' + Math.round(wait / 1000) + ' 秒后再试）')
          continue
        }
        const taskId = String((sent.data && sent.data.taskId) || '')
        if (!taskId) {
          // 远程回 2xx 却没给 taskId：任务可能已经建了，同样属于"结果未知"，
          // 以前这里直接 untake 重来 = 可能派两遍。改成走查询。
          journalSet(boardId, { nodeId: target, machine: machineName, goal, mode, workspace, phase: 'unknown', lastError: 'dispatch 没有返回 taskId' })
          dispatchState.lastError = 'dispatch 没有返回 taskId'
          trace('dispatch unknown ' + boardId + ' → ' + target + ': 远程没有返回 taskId（先查远端再决定，不重派）')
          continue
        }
        // 复核 H3（v1.2.1）：journal 条目要活到 attach 有结论为止。以前先删条目再
        // attach，崩在中间的话板上任务 claimed、无 remote_id、无 pendingAttach、无
        // journal —— 没人再碰它，租约过期后被重派 → 双跑。
        const loadKey = machineAlias(machineName) || machineAlias(target)
        if (loadKey) load.set(loadKey, (load.get(loadKey) || 0) + 1)
        const attached = await attachTask(boardId, taskId, machineName)
        // attach 成功 → 绑定完成；失败 → attachTask 已写进 pendingAttach（只重试回绑）。
        // 两条路都不需要 journal 了。
        journalDrop(boardId)
        if (attached.ok) {
          dispatchState.dispatched += 1
          launched += 1
          dispatchBackoff.delete(boardId)
          trace('dispatched ' + boardId + ' → ' + target + ' remote=' + taskId)
        } else {
          // 复核 #4：远程已经在跑了，只是回绑失败 —— 记下来下轮只重试 attach。
          dispatchState.lastError = 'attach 失败：' + String(attached.error || attached.status)
          trace('attach failed ' + boardId + ' remote=' + taskId + '（下一轮重试回绑）: ' + String(attached.error || attached.status))
        }
        } finally {
          dispatchState.inFlight -= 1
        }
      }
    } catch (err) {
      dispatchState.lastError = String((err && err.message) || err)
      trace('dispatch loop error ' + dispatchState.lastError)
    } finally {
      dispatchState.dispatching = false
    }
    return launched
  }

  // 终态不止 completed/failed：aborted/interrupted/rejected 也是结束，
  // 旧前端只认前两个，这些任务永远停在 running（复核报告漏掉的一半）。
  const REMOTE_FINAL = { completed: 'done', failed: 'failed', aborted: 'failed', interrupted: 'failed', rejected: 'failed' }
  // 已在板上标注过"等待审批"的任务（避免每 6 秒重复写一次 note）。
  const pendingNoted = new Set()

  async function syncRemote() {
    if (disposed || dispatchState.syncing) return 0
    dispatchState.syncing = true
    dispatchState.lastSyncAt = Date.now()
    let changed = 0
    try {
      const snap = await snapshot(0)
      // 复核 #7（v1.1.8）：dispose 之后旧实例的 await 还会回来 —— 每次等待回来都要
      // 重新确认自己还活着，否则卸载瞬间挂起的请求返回后照样往板子上写。
      if (disposed) return 0
      if (!snap.ok) return 0
      // v1.4.0（D6 尾巴）：板上已经终态的任务不会再进 watched，插件也不会再回写它 ——
      // 账本条目这时已经没用了（板子自己的 reconcile 常常先一步标 done）。顺手清掉，
      // 否则要等下一次写入的 12h TTL 才过期。
      for (const t of snap.tasks) {
        if (!t.remote) continue
        if (t.status === 'done' || t.status === 'failed' || t.status === 'blocked' || t.status === 'superseded') {
          if (remoteOwners.has(String(t.id))) forgetRemoteOwner(t.id)
        }
      }
      const watched = snap.tasks.filter((t) => t.remote && (t.status === 'running' || t.status === 'claimed' || t.status === 'stale'))
      if (!watched.length) return 0
      const res = await remoteUi('/tasks')
      if (disposed) return 0
      const list = res.ok && res.data && Array.isArray(res.data.tasks) ? res.data.tasks : []
      const byId = new Map(list.map((x) => [String(x.taskId || ''), x]))
      // v2.0.7（审阅 P2-9）：hub /tasks 只回最近 200 条。已知 remote_id 的任务若被挤出
      // 窗口，以前直接 continue，板上永远 running。这里对缺失项做有限并发（4）的单条查询，
      // 区分"任务确实不存在"与"暂时查不到"。
      const missing = watched.filter((t) => !byId.has(String(t.remote)))
      const probed = new Map()
      if (missing.length) {
        const queue = missing.slice()
        const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
          while (queue.length && !disposed) {
            const t = queue.shift()
            const p = await probeRemoteTask(t.remote)
            probed.set(String(t.id), p)
          }
        })
        await Promise.all(workers)
        if (disposed) return 0
      }
      for (const t of watched) {
        if (disposed) break
        // v1.3.11（复核 D6）：用账本里当初绑定的 remote_id 对账；板上的 remote_id 变了
        // 说明已被别的 Host 重派过，本机不再回写。
        const own = remoteOwners.get(String(t.id))
        const mine = own && own.remoteId ? String(own.remoteId) : ''
        if (mine && t.remote && mine !== String(t.remote)) {
          if (rememberOnce(revokedTraced, t.id)) {
            trace('remote sync skip ' + t.id + ': 板上 remote_id 已变成 ' + t.remote
              + '（本机记的是 ' + mine + '），不再回写')
          }
          continue
        }
        // 复核（v2.0.6，P1-1）：终态/审批回写必须带执行机身份。
        const execMachine = String((own && own.machine) || t.machine || '')
        let r = byId.get(String(t.remote))
        if (!r) {
          const p = probed.get(String(t.id))
          if (p && p.known === true && p.task) {
            r = p.task
          } else if (p && p.known === false) {
            // 远端单条查询明确说 task-unknown：任务被回收/从未建出。板上标 failed，
            // 别让它永远挂在 running（这一步本身就是可见的结论，不需要人工再猜）。
            const gone = await call('POST', '/api/mark', {
              task_id: t.id,
              status: 'failed',
              note: '远端任务 ' + t.remote + ' 已不存在（hub 单条查询也查不到，可能被回收或从未建出）',
              remote_id: t.remote,
              ...(execMachine ? { machine: execMachine } : {}),
              holder: INSTANCE_HOLDER,
            })
            if (gone.ok) {
              changed += 1
              forgetRemoteOwner(t.id)
              trace('remote sync ' + t.id + '：远端 ' + t.remote + ' 已不存在，板上标 failed')
            }
            continue
          } else {
            continue
          }
        }
        const st = String(r.status || '')
        // 副机在等审批（remote-agent 对 exec 默认 manual）：板上标一次，别让
        // 用户看着 running 猜为什么没动静。
        if (st === 'pending_approval') {
          // 复核 #6：只有写成功才记"已标注"，否则一次网络抖动就会让这条任务
          // 永远不再尝试写 note（板上永远看不出它在等审批）。
          if (!pendingNoted.has(String(t.id))) {
            const noted = await call('POST', '/api/mark', {
              task_id: t.id,
              note: '等待副机审批（remote-agent 的 exec 任务默认 manual；给 Host 调度器配 dispatchApproval=auto 可跳过）',
              ...(execMachine ? { machine: execMachine } : {}),
              holder: INSTANCE_HOLDER,
            })
            if (noted.ok) {
              rememberOnce(pendingNoted, t.id)
              trace('remote task pending approval ' + t.id + ' remote=' + t.remote)
            } else {
              trace('pending approval note failed ' + t.id + ': ' + (noted.error || noted.status))
            }
          }
          continue
        }
        // 复核（v2.0.5）：REMOTE_FINAL 是普通对象，st 又是远端可控字符串 ——
        // 取 'constructor'/'toString' 会拿到函数真值，绕过 !final 检查。必须自带键判断。
        const final = Object.prototype.hasOwnProperty.call(REMOTE_FINAL, st) ? REMOTE_FINAL[st] : ''
        if (!final) continue
        // v1.1.3：把副机最后一条 stdout 带进 note —— 板上直接能看到命令输出，
        // 不用再去共享盘翻任务 JSON。没有 stdout 就退回错误/摘要。
        const logs = Array.isArray(r.logs) ? r.logs : []
        let lastOut = ''
        let resultLine = ''
        for (let i = logs.length - 1; i >= 0; i -= 1) {
          const line = String((logs[i] && logs[i].line) || '')
          if (!line.startsWith('[stdout] ')) continue
          const v = line.slice(9).trim()
          if (!lastOut) lastOut = v
          if (v.includes('DSH_RESULT')) { resultLine = v; break }
        }
        const parsedResult = parseDshResult(resultLine, { secrets: [cfg.token], home: os.homedir() })
        if (parsedResult && lastOut === resultLine) lastOut = ''
        const errText = typeof r.error === 'string'
          ? r.error
          : (r.error && (r.error.message || r.error.code)) || ''
        // v2.7.7：副机 stdout/错误文本进 note 前先打码（同 §6 记录）。
        const detail = maskDetailText(errText || lastOut || r.summaryText || r.summary || r.message || '', { secrets: [cfg.token], home: os.homedir(), max: 200 })
        const modelHint = /no api key|no key for provider|transport failed|\bTRANSPORT\b|\bLLM\b.*(auth|api key)/i.test(detail)
          ? '｜该副机模型不可用（未登录/未配置，或网络不通）：在那台机器上登录账号、检查代理后重试'
          : ''
        const note = ('远程 ' + st + (detail ? '：' + detail : '') + modelHint).slice(0, 400)
        const marked = await call('POST', '/api/mark', { task_id: t.id, status: final, note: note, remote_id: t.remote, ...(execMachine ? { machine: execMachine } : {}), holder: INSTANCE_HOLDER, result: parsedResult })
        if (marked.ok) {
          changed += 1
          dispatchState.synced += 1
          forgetRemoteOwner(t.id)
        }
      }
    } catch (err) {
      trace('remote sync error ' + String((err && err.message) || err))
    } finally {
      dispatchState.syncing = false
    }
    return changed
  }

  /* ───────────── 工具 ───────────── */

  const tools = [
    {
      name: 'board_metrics',
      description: '看各机器的实时指标：内存占用、CPU、磁盘余量、运行时长。不传 machine 就全部。',
      parameters: {
        type: 'object',
        properties: { machine: { type: 'string', description: '机器名，如 GT14；不传返回全部' } },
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
        if (!args || args.force) return await assess(true)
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
        const nr = await remoteUi('/nodes')
        const nodesOk = nr.ok && nr.data && Array.isArray(nr.data.nodes)
        const list = nodesOk ? nr.data.nodes : []
        const byName = {}
        for (const n of list) {
          const name = boardMachineName(nodeMachine(n) || n.nodeId)
          if (!name) continue
          byName[String(name).toLowerCase()] = {
            online: n.online !== false,
            models: Array.isArray(n.models)
              ? n.models.map((m) => ({ provider: String((m && m.provider) || ''), model: String((m && (m.id || m.model)) || ''), name: String((m && m.name) || (m && (m.id || m.model)) || '') })).filter((m) => m.model)
              : [],
            defaultModel: n.defaultModel ? { provider: String(n.defaultModel.provider || ''), model: String(n.defaultModel.model || '') } : null,
          }
        }
        const want = args.machine ? String(args.machine).trim().toLowerCase() : ''
        const machines = (s.machines || [])
          .filter((m) => !want || String(m.id || '').toLowerCase() === want || String(m.name || '').toLowerCase() === want)
          .map((m) => {
            const o = byName[String(m.id).toLowerCase()] || {}
            return {
              machine: m.id,
              name: m.name || m.id,
              online: !!m.online,
              current: String(m.current || ''),
              models: Array.isArray(o.models) ? o.models : [],
              defaultModel: o.defaultModel || null,
            }
          })
        return {
          ok: true,
          nodesOk,
          machines,
          teamDefaultModel: cfg.defaultModel || '',
          warnings: nodesOk ? [] : ['hub /nodes 不可用：模型清单可能为空，不代表机器没配模型。'],
          hint: 'model 可写 "provider/model"、"auto"（跟随副机默认）或裸模型名；exec 模式忽略 model。',
        }
      },
    },
    {
      name: 'board_caps',
      description: '看某台电脑上报的工作能力清单（配置清单）。不传 machine 就返回全部机器。',
      parameters: {
        type: 'object',
        properties: { machine: { type: 'string', description: '机器名，如 GT14；不传返回全部' } },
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
      '派工：把一条任务排到指定副机的队列（dispatch=auto，由 Host 调度器派发）。'
      + 'dispatchAsk 打开时（默认）先返回 needSelection + 候选，需用 ask_user_question 让用户选机器与模型后带 machine/model 重调；'
      + 'model 写 "auto" 表示跟随副机默认；exec 模式忽略模型。'
      + 'maint=维护通道（v2.6.12 只读 / v2.6.20 起支持签名写动作）：只读动词 goal 写 version / status / config / logs；'
      + '写动词 goal 写 payload JSON 并另传 ticket（升级 / 改配置 / 重启），票据由 scripts/maint-ticket.mjs 签发、一次性、绑机器与 payload 哈希；'
      + '副机不 spawn 任意进程、不读任意路径 —— 它是「副机开着 worker 时仍能取回版本/生效配置/日志尾部」的唯一通道。'
      + 'exec 的 goal 会被远端包进 PowerShell 脚本执行：含换行、$、cmd 语法或嵌套 powershell 时会返回 warnings，建议改为 & \'<pwsh 绝对路径>\' -NoProfile -File \'<共享盘脚本>\'。',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: '任务目标（给副机 agent 的任务书，或 exec 模式下的命令）' },
        ticket: {
          type: 'string',
          description: '维护写票据（仅 mode=maint 的写动词用）：由 scripts/maint-ticket.mjs 签发的一行 base64url。'
            + '票据走板子的独立字段 maint_ticket，不占 goal 的 300 字额度；副机侧会拼回「payload + 末行 ticket=」。'
            + 'goal 写 payload JSON（单行），这里写票据本体（不含 "ticket=" 前缀）。',
        },
        machine: { type: 'string', description: '指定机器（GT14 / MB14 / PC2）；dispatchAsk 打开时必填' },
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
        // v2.1.0 复审 M3：host 自己一般不在 hub 的节点列表里，派了会永远排队。
        // 但单机/验收环境可以把 host 也挂成 worker —— 所以按 hub 实际节点判断，而不是一律拒绝。
        const hv = await remoteUi('/nodes')
        const hl = hv.ok && hv.data && Array.isArray(hv.data.nodes) ? hv.data.nodes : []
        const hasHost = hl.some((n) => String(nodeMachine(n) || (n && n.nodeId) || '').toLowerCase() === 'host')
        if (!hasHost) {
          return { ok: false, error: 'host 是主控自己，hub 节点列表里没有它，派了会永远排队', hint: '去掉 machine（自动选最闲）或选一台副机。' }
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
        const nv = await remoteUi('/nodes')
        const nl = nv.ok && nv.data && Array.isArray(nv.data.nodes) ? nv.data.nodes : []
        const models = []
        for (const n of nl) {
          const name = boardMachineName(nodeMachine(n) || n.nodeId)
          if (!name || String(name).trim().toLowerCase() !== rawMachine.toLowerCase()) continue
          for (const m of (Array.isArray(n.models) ? n.models : [])) {
            const id = String((m && (m.id || m.model)) || '')
            const prov = String((m && m.provider) || '')
            if (id) models.push(prov ? prov + '/' + id : id)
          }
        }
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
          const nr2 = await remoteUi('/nodes')
          const nodesOk = nr2.ok && nr2.data && Array.isArray(nr2.data.nodes)
          if (!nodesOk) warnings.push('hub /nodes 不可用，无法确认模型清单；本次将跟随副机默认。')
          const list2 = nodesOk ? nr2.data.nodes : []
          const modelsOf = {}
          for (const n of list2) {
            const name = boardMachineName(nodeMachine(n) || n.nodeId)
            if (name) modelsOf[String(name).trim().toLowerCase()] = Array.isArray(n.models)
              ? n.models.map((m) => {
                const id = String((m && (m.id || m.model)) || '')
                const prov = String((m && m.provider) || '')
                return id ? (prov ? prov + '/' + id : id) : ''
              }).filter(Boolean)
              : []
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
        if (!hit.online) return { ok: false, error: hit.id + ' 当前不在线', hint: '先确认它的 DSH 在跑、remote-agent 已连上主机' }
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
          summary: '[预览] 会建单 ' + taskId + ' → ' + target + '（' + reason + '），并交给 Host 调度器派发；不写板子',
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
        summary: '已排入 Host 调度队列 ' + taskId + ' → ' + target + '（' + reason + '）'
          + (modeArg === 'agent' ? '，模型 ' + (modelArg || cfg.defaultModel || '副机默认') : '')
          // v2.6.12：maint 不经过 remote-agent —— 它由目标机器上的 worker 自己认领并就地采集，
          // 说「派给 remote-agent」是假话（排查时按字面理解会找错地方）。
          + (modeArg === 'maint'
            ? '；目标机器上的 worker 会在下一次轮询时认领并就地采集（不起会话、不执行命令）'
            : '；Host 会在几秒内自己派给 remote-agent'),
        hint: modeArg === 'maint'
          ? 'dispatch=auto：目标机器的 worker 认领后直接回写结果；Host 不会把它派给 remote-agent。'
            + '前提是那台机器的 worker 在跑（workerMode=on），否则任务会停在 queued。'
          : 'dispatch=auto：Host 每 4 秒扫一次队列，派完自动把 remote_id attach 回板子；终态也由 Host 回写，不用再调 remote_task。',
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
          machine: { type: 'string', description: 'host / gt14 / pc2 / mb14；留空不过滤' },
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
          const id = event && event.agent && event.agent.id
          if (!id || portedAgents.has(id)) return
          const actx = event.agent && event.agent.ctx
          if (!actx || !actx.tools) {
            trace('agent/created fired but no agent.ctx tools id=' + id)
            return
          }
          portedAgents.add(id)
          // v2.8.0（FIX-13）：会话集合封顶 —— agent/created 每个会话一条，长跑 Host 只增不减。
          if (portedAgents.size > 2000) {
            const oldest = portedAgents.values().next().value
            if (oldest !== undefined) portedAgents.delete(oldest)
          }
          registerBoardToolsOn(actx, 'agent:' + id)
          if (/^worker-/.test(String(id))) {
            // 纵深防御（R1）：worker 会话先不拿 sh_*；等 worker 半边 restrict 成功后再补
            // sh_read / sh_list。restrict 永远不成功时这里什么都不会注册。
            onAgentRestricted(actx, () => registerAgentShellTools(actx, id, { readOnly: true }))
            trace('agent shell tools deferred for worker session ' + id)
          } else {
            registerAgentShellTools(actx, id)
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
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        if (size > 64 * 1024) {
          req.destroy()
          resolve(null)
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        if (!text) return resolve({})
        try {
          resolve(JSON.parse(text))
        } catch {
          resolve(null)
        }
      })
      req.on('error', () => resolve(null))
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
      // taskkill 必须带 callback：没有 callback 的 execFile 连失败都吞掉，用户会以为“已取消”而 GPU 还在跑。
      try { child.kill('SIGKILL') } catch { /* 已退出 */ }
      try {
        execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/F', '/T', '/PID', String(child.pid)],
          { windowsHide: true },
          (e2) => { if (e2) { try { child.kill('SIGKILL') } catch { /* 不可杀 */ } } })
      } catch { /* 已退出 */ }
    }
    const timer = setTimeout(() => { if (!done) killTree() }, limit)
    // 兜底：进程被驱动挂死、close 永不触发时，也必须让 stressJob 释放，不能永久 409。
    const hard = setTimeout(() => {
      if (!done) killTree()
      finish({ ok: false, error: 'stress-timeout', result: null })
    }, limit + 20000)
    function finish(v) {
      if (settled) return
      settled = true
      done = true
      clearTimeout(timer)
      clearTimeout(hard)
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
    stressJob = { mode, pid: child.pid, startedAt: Date.now(), child, kill: killTree, cancelled: false, settle: (v) => finish(v || { ok: false, error: 'stress-failed' }) }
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
      path: '/api/board/ui/session',
      handler: async (req, res) => {
        if (String((req && req.method) || '').toUpperCase() !== 'GET') {
          return send(res, 405, { ok: false, error: 'method', message: '只支持 GET' })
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
        // 本地同步任务计划查询设为 1.2s 上限，避免 doctor 被不可用的 pwsh 拖住。
        const rescueTaskCheck = buildRescueTaskCheck({
          exec: (taskName) => defaultExec(taskName, 1200),
        })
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
        // hub：一个 worker 都没连上时，队列会永远排着；这类事故日志里只有一行 queued。
        try {
          // v2.7.0（W4）：probeHubNodes 会在「还没 listen」时等就绪后重试一次。
          const nr = await probeHubNodes()
          const list = nr && nr.ok && nr.data && Array.isArray(nr.data.nodes) ? nr.data.nodes : []
          if (!nr || !nr.ok) {
            const remoteRole = await localRemoteAgentRole()
            const is404 = Number(nr && nr.status) === 404
            // 重试后仍是 getOrigin 不可用 ⇒ 不是 hub 坏了，只是探测早于 listen。
            const originPending = ORIGIN_PENDING_RE.test(String((nr && nr.error) || ''))
            if (is404 && remoteRole === 'worker') {
              // 副机只跑 remote-agent worker，本机没有 hub 的 /nodes 路由；这不是故障。
              add('hub-nodes', 'info', '本机 remote-agent 是 worker，跳过 /nodes 检查', 'hub 由 hub 机器提供')
            } else if (is404 && (remoteRole === 'hub' || remoteRole === 'both')) {
              add('hub-nodes', 'error', '本机是 hub，但 /nodes 路由不存在（remote-agent 没挂上）',
                '检查 profile 的 - id: remote-agent 是否被重写吃掉；重启 DSH 后复验 19387')
            } else if (originPending) {
              // 降级为 info：启动早期的一次误报不值得把面板染红。
              add('hub-nodes', 'info', 'hub /nodes 暂不可用：' + String((nr && (nr.error || nr.status)) || ''),
                '启动早期探测，可忽略；若持续出现再看 hub 配置')
            } else if (!is404) {
              add('hub-nodes', 'error', 'hub /nodes 不可用：' + String((nr && (nr.error || nr.status)) || ''),
                '确认 19387 在监听、remote-agent 行没被 patch 重写吃掉')
            } else {
              add('hub-nodes', 'warn', 'hub /nodes 不存在：' + String((nr && (nr.error || nr.status)) || ''),
                '若本机是 worker 可忽略；若本机应是 hub，检查 remote-agent 是否加载、19387 是否在监听')
            }
          } else if (!list.length) {
            add('hub-nodes', 'error', 'hub 上一个 worker 都没连上', '副机 DSH 重启后才会重连；先看 19387 的 Established')
          }
        } catch (e) {
          add('hub-nodes', 'error', 'hub 查询异常：' + String((e && e.message) || e), '')
        }
        if (degradedRoutes.length) {
          add('routes', 'error', degradedRoutes.length + ' 条 UI 路由被上一个实例占着（本次降级加载）',
            '面板可能仍由旧实例应答；重启 DSH 才能彻底恢复：' + degradedRoutes.slice(0, 3).join(', '))
        }
        if (cfg.dispatchRole === 'owner') {
          const age = dispatchState.lastTickAt ? Date.now() - dispatchState.lastTickAt : -1
          if (age < 0) add('dispatch', 'warn', '调度器还没跑过第一轮', '刚启动可忽略')
          else if (age > Math.max(30000, cfg.dispatchTickMs * 5)) {
            add('dispatch', 'error', '调度器 ' + Math.round(age / 1000) + 's 没跑过（可能半死）',
              '热重载不安全；重启 DSH 后确认日志出现 host dispatcher started')
          }
          if (dispatchState.pausedUntil > Date.now()) {
            add('dispatch-paused', 'warn', '调度器被面板暂停到 ' + new Date(dispatchState.pausedUntil).toLocaleTimeString(), '')
          }
          if (dispatchState.lastError) add('dispatch-error', 'warn', '上一轮调度报错：' + clip(dispatchState.lastError, 160), '')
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
        if (cfg.maintenancePkgDir && (cfg.trustedPackages === undefined || cfg.trustedPackages === null)) {
          add(
            'pkg-trust-unset',
            'warn',
            '配置了维护包目录但没有 trustedPackages 白名单：远程升级只校验可读性，不校验来源',
            '在 worker: 块加 trustedPackages: {"2.8.24":"<sha256>"}；生成：Get-FileHash <tgz> -Algorithm SHA256',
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
          role: cfg.dispatchRole,
          machine: cfg.machine,
          board: snap && snap.ok ? snap.board : (cfg.boardUrl || ''),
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
        setTimeout(() => { try { job.kill() } catch { /* 已退出 */ } try { if (job.settle) job.settle({ ok: false, error: 'cancelled' }) } catch { /* 已结算 */ } }, 10000)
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
          // 面板要按"hub 节点号 → 板子机器名"归一，否则 host-b 和 MB14
          // 会显示成两台机器（复核 #3 的界面侧）。
          if (snap && snap.ok) {
            try {
              const nr = await remoteUi('/nodes')
              const list = nr.ok && nr.data && Array.isArray(nr.data.nodes) ? nr.data.nodes : []
              const map = Object.create(null)
              // P2-1：普通对象遇 nodeId='__proto__' 会把 defaultModel 写进 Object.prototype；
              // 这里必须用 null-proto，原型键只会成为普通 own 键。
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
                capsIndex[String((bm && bm.id) || '').toLowerCase()] = own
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
                // 低7/P2：裸名兜底按「provider 类别 vs 卡上 location」判断，不按 provider 字符串死比
                // （local 卡对 ollama 节点是同一类，不能因此丢标签；未知 provider 不拦，避免误伤自建网关）。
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
              for (const n of list) {
                const id = String((n && n.nodeId) || '')
                if (!id) continue
                const name = boardMachineName(nodeMachine(n) || id)
                map[id] = name
                if (name && Array.isArray(n.models)) {
                  // 键统一小写：client 按 pick.toLowerCase() 查，大小写不一致会静默取不到（专家复审 P2）
                  // ⑥ 同名节点（同一台机器多个 hub 连接）合并模型，后者不再覆盖前者。
                  const nk = String(name).toLowerCase()
                  const bucket = Object.prototype.hasOwnProperty.call(nodeModels, nk)
                    ? nodeModels[nk]
                    : (nodeModels[nk] = { models: [], defaultModel: null })
                  if (n.defaultModel) bucket.defaultModel = { provider: String(n.defaultModel.provider || ''), model: String(n.defaultModel.model || '') }
                  const mapped = n.models.slice(0, 60).map((m) => {
                      const provider = String((m && m.provider) || '')
                      const model = String((m && (m.id || m.model)) || '')
                      const one = { provider, model, name: String((m && m.name) || (m && (m.id || m.model)) || '') }
                      const hit = capOf(name, provider, model)
                      if (hit) {
                        one.location = String(hit.location || '')
                        one.source = String(hit.source || '')
                        one.tags = Array.isArray(hit.tags) ? hit.tags.map((x) => String(x).trim().slice(0, 24)).filter(Boolean).slice(0, 12) : []
                      }
                      if (!one.location) {
                        const pk = providerKindOf(provider)
                        if (pk === 'cloud') one.location = 'cloud'
                        else if (pk === 'local') one.location = 'local'
                      }
                      return one
                    })
                  for (const one of mapped) {
                    const v = one.provider ? one.provider + '/' + one.model : one.model
                    if (v && !bucket.models.some((x) => (x.provider ? x.provider + '/' + x.model : x.model) === v)) bucket.models.push(one)
                  }
                }
              }
              snap.nodeMap = map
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
            // 板子还没收到某台机器的 caps，但 hub 已经连着它：按 hub 身份接受，别误报 400。
            const nv = await remoteUi('/nodes')
            const nl = nv.ok && nv.data && Array.isArray(nv.data.nodes) ? nv.data.nodes : []
            const nm = nl.find((n) => {
              const id = String((n && n.nodeId) || '').toLowerCase()
              const host = String(nodeMachine(n) || '').toLowerCase()
              return id === low || host === low
            })
            if (!nm) {
              return send(res, 400, {
                ok: false,
                error: '板子和 hub 都没有这台机器：' + machine,
                hint: '用 board_options 查可用机器；显示名可以改，但派工只认身份名。',
              })
            }
            machine = String(nodeMachine(nm) || nm.nodeId || '')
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
        const selfMachine = String(config.machine || '').trim()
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
        const picked = pickLatestTarball((cfg && cfg.maintenancePkgDir) || '', (cfg && cfg.trustedPackages))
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
        return send(res, 200, {
          ok: true, ...out, version: picked.version, file: picked.file, sha256: picked.sha,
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
        // SEC-24-03：只有带面板自定义头（x-dsh-team-ui: 1）或进程内直调才推进状态机，
        // 阻止跨站 <img> 触发 GET 副作用；无头 GET 仅返回当前只读快照。
        const canAdvance = !(req && req.socket && req.socket.remoteAddress)
          || String((req.headers && req.headers['x-dsh-team-ui']) || '') === '1'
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
        // SEC-24-03：同上，跨站无头 GET 不推进状态机，只返回当前视图。
        const canAdvance = !(req && req.socket && req.socket.remoteAddress)
          || String((req.headers && req.headers['x-dsh-team-ui']) || '') === '1'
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
        const hName = String((req && req.headers && req.headers.host) || '').toLowerCase().replace(/:\d+$/, '')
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
        if (!cfg.autoDispatch) {
          warnings.push('当前主机 autoDispatch=false：手机建单后会处于 queued，需面板手动派工或开启 autoDispatch')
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
        if (!cfg.petImage) {
          send(res, 404, {
            ok: false,
            error: '没有桌宠立绘（请检查插件资源或配置）',
          })
          return
        }
        try {
          const buf = await fs.promises.readFile(cfg.petImage)
          res.writeHead(200, {
            'content-type': 'image/png',
            'cache-control': 'no-cache',
            'content-length': buf.length,
          })
          res.end(buf)
        } catch {
          trace('pet.png read failed: ' + String(cfg.petImage))
          send(res, 404, { ok: false, error: '没有桌宠立绘（请检查插件资源或配置）' })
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
  function uiGuard(req) {
    const headers = (req && req.headers) || {}
    const method = String((req && req.method) || 'GET').toUpperCase()
    const host = String(headers.host || '').toLowerCase()
    const hostName = host.replace(/:\d+$/, '')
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
    if (rsock && rsock.remoteAddress) {
      const ra = String(rsock.remoteAddress)
      const peerLoop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1'
      const hostExplicitlyAllowed = !loopback && (uiAllowedHosts.has(host) || uiAllowedHosts.has(hostName))
      if (!peerLoop && !hostExplicitlyAllowed) return 'peer'
      if (UI_SESSION_TOKEN && method !== 'GET' && method !== 'HEAD') {
        if (String(headers['x-board-ui-session'] || '') !== UI_SESSION_TOKEN) return 'session'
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
        try {
          const c = req && req.headers && req.headers.cookie
          if (c && !browserCookie) browserCookie = String(c)
        } catch {
          /* 记 cookie 只是兜底，失败不影响请求 */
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

  // Host 调度器：认领 dispatch=auto 的队列并派发（#6）；另一个循环回写终态。
  // 都 unref：DSH 退出时不挡进程。
  let dispatchTimer = null
  let syncTimer = null
  if (cfg.autoDispatch) {
    // v1.3.3（复核 🟡8）：配置拼错时以前静默变 owner —— 一台本想"只建单"的机器会
    // 悄悄开始派工。这里把原值与归一化结果一起打出来，至少在日志里看得见。
    const rawRole = String(cfg.dispatchRoleRaw || '').trim().toLowerCase()
    if (rawRole && rawRole !== 'owner' && rawRole !== 'observer') {
      trace('dispatch role 配置值无法识别: "' + cfg.dispatchRoleRaw + '"，按 owner 运行（可选值只有 owner / observer）')
    }
    if (cfg.dispatchRole === 'observer') {
      // v1.3.0（#10-2）：observer 照旧回写自己派出去过的任务终态，但不派新工。
      trace('dispatch role=observer（这台 Host 只建单、不派工；派工交给 owner 那台）')
    }
    dispatchTimer = setInterval(() => {
      dispatchOnce().catch(() => {})
    }, DISPATCH_TICK_MS)
    if (dispatchTimer && typeof dispatchTimer.unref === 'function') dispatchTimer.unref()
    syncTimer = setInterval(() => {
      syncRemote().catch(() => {})
    }, REMOTE_SYNC_MS)
    if (syncTimer && typeof syncTimer.unref === 'function') syncTimer.unref()
    trace('host dispatcher started tick=' + DISPATCH_TICK_MS + 'ms sync=' + REMOTE_SYNC_MS + 'ms')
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
    ctx.logger?.info?.('dsh-board ready', { board: boardBase || '(auto)', machine: cfg.machine, tools: tools.length, autoDispatch: cfg.autoDispatch, workerMode: cfg.workerMode })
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
    // 复核 #4：待回绑记录必须留在磁盘上 —— 新实例 apply 时 loadPendingAttach() 读回来接着补绑。
    safeStep('savePendingAttach', () => savePendingAttach())
    // v1.2.0（#10-1）：在途派工同理 —— 已认领/结果未知的条目留下，新实例接着收尾。
    safeStep('saveDispatchJournal', () => saveDispatchJournal())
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
    for (const t of [capsTimer, liveTimer, dispatchTimer, syncTimer]) {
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
