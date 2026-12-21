/**
 * 建单核心服务（v2.10.4 Issue #10）。
 *
 * 单一事实源：Host 的 board_dispatch 工具、/api/board/ui/create 路由、以及重派
 * 共用这里的机器归一/别名解析/maint 票据规则/模型核对/能力与 ETA 选机/参数组装。
 * 纯逻辑不碰文件系统与网络：snapshot 与 call 由调用方注入（便于单测与跨板复用）。
 */
import { MAINTENANCE_VERBS, parseMaintenanceGoal } from './worker/maintenance.js'
import { isMaintMode } from './dispatch-filter.js'
import { buildMachineIdentityIndex, cleanAlias, normalizeMachineToken, machineIdKey } from './machine-identity.js'
import { randomUUID } from 'node:crypto'

export { cleanAlias }

// ── 工作大类目录（能力路由/ETA 估算共用）────────────────────────────────
export const WORKLOAD_CATALOG = [
  { id: 'video.transcode', name: '视频转码 / 压制', unit: 'fps', enabled: true, estSec: 20, workload: { width: 1920, height: 1080, fpsIn: 30, secondsIn: 10 } },
  { id: 'video.interp', name: '视频补帧', unit: 'fps', enabled: true, estSec: 60, workload: { width: 1920, height: 1080, fpsIn: 30, fpsOut: 48, secondsIn: 2 } },
  { id: 'video.render', name: '合成 / 渲染', unit: 'fps', enabled: true, estSec: 30, workload: { width: 1920, height: 1080, frames: 240 } },
  { id: 'image.generate', name: '图像生成', unit: 'img/min', enabled: false, estSec: 60 },
  { id: 'audio.tts', name: '语音合成', unit: 'char/s', enabled: false, estSec: 30 },
  { id: 'llm.text', name: '文本 / 代码对话', unit: 'tok/s', enabled: false, estSec: 60 },
  { id: 'llm.vision', name: '视觉理解', unit: 'img/min', enabled: false, estSec: 60 },
  { id: 'io.copy', name: '数据搬运 / 磁盘', unit: 'MB/s', enabled: false, estSec: 30 },
]
export const WORKLOAD_BY_ID = new Map(WORKLOAD_CATALOG.map((w) => [w.id, w]))
export const WORKLOAD_OF_KIND = new Map([['transcode', 'video.transcode'], ['interp', 'video.interp'], ['interpolation', 'video.interp'], ['render', 'video.render']])
// 预计耗时里的固定开销（启动 ffmpeg / 建任务 / 收尾）。
export const ETA_OVERHEAD_SEC = 8

export const GOAL_MAX_CHARS = 300
export const GOAL_TOO_LONG_HINT = '把长逻辑写成共享盘上的脚本（如 DSH_SHARE_DIR\\xxx.ps1），这里只传一句调用；或者把 goal 压到 300 字以内'
export const TICKET_RE = /^[A-Za-z0-9_-]{16,900}$/

/** 从机器 caps.agentModels 提取模型清单（兼容字符串/对象两种形态）。 */
export function extractMachineAgentModels(m) {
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

/** 从维护票据（base64url JSON）里取绑定的 taskId；坏票据返回 ''。 */
export function extractMaintTicketTaskId(ticketB64) {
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

/** 统一 goal 校验（工具与面板共用）。 */
export function normalizeGoal(raw) {
  const goal = String(raw || '').trim()
  if (!goal) return { ok: false, status: 400, error: '需要 goal' }
  if (goal.length > GOAL_MAX_CHARS) {
    return {
      ok: false,
      status: 400,
      error: `goal 有 ${goal.length} 字，超过板子的 ${GOAL_MAX_CHARS} 字上限；超出的部分会被截掉，命令会变成半句`,
      hint: GOAL_TOO_LONG_HINT,
    }
  }
  return { ok: true, goal }
}

/** 按显示名/别名把用户输入解析为板子上的规范机器 id；找不到原样返回（工具路径）。 */
export function resolveMachineLoose(machines, value) {
  const raw = cleanAlias(value)
  if (!raw) return ''
  const index = buildMachineIdentityIndex(machines)
  const key = index.resolveInput(raw)
  if (key) return index.idOf(key) || raw
  return String(value == null ? '' : value).trim()
}

/** 严格解析：认不出返回 ''（面板/重派路径必须拒绝未知机器）。 */
export function resolveMachineStrict(machines, value) {
  const raw = cleanAlias(value)
  if (!raw) return ''
  const index = buildMachineIdentityIndex(machines)
  const key = index.resolveInput(raw)
  return key ? (index.idOf(key) || '') : ''
}

/** 归一 mode：只认 exec / maint（含别名）/ 其他 → agent。 */
export function normalizeDispatchMode(raw) {
  const modeRaw = String(raw || '').replace(/^\uFEFF/, '').trim().toLowerCase()
  return modeRaw === 'exec' ? 'exec' : isMaintMode(modeRaw) ? 'maint' : 'agent'
}

/**
 * 建单参数组装（唯一出口）：所有调用方都通过这里生成 POST /api/create 的 body。
 * - exec/maint 不带 model（与模型无关）；
 * - agent 的 model 由调用方决定是否给（工具给 ''，面板缺省则省略）；
 * - maint 票据独立字段，不占 goal 300 字。
 */
export function buildBoardCreatePayload(input = {}) {
  const mode = normalizeDispatchMode(input.mode)
  const goal = String(input.goal == null ? '' : input.goal)
  const token = String(input.taskId == null ? '' : input.taskId)
  const ticket = String(input.maintTicket == null ? '' : input.maintTicket).trim()
  const ticketTaskId = mode === 'maint' && ticket ? extractMaintTicketTaskId(ticket) : ''
  const taskId = ticketTaskId || token
  const payload = {
    task_id: taskId,
    goal,
    machine: String(input.machine == null ? '' : input.machine),
    title: input.title !== undefined && input.title !== null && String(input.title) ? String(input.title) : goal.slice(0, 60),
    note: input.note ? String(input.note) : '',
    dispatch: input.dispatch === undefined ? 'auto' : String(input.dispatch),
    mode,
    workspace: input.workspace ? String(input.workspace) : '',
  }
  // 工具旧合同始终带 model 字段（非 agent 为 ''）；面板旧实现会省略。统一为始终携带：
  // agent 带模型字符串（auto/缺省为 ''），exec/maint 恒为 ''（不得把模型写进非 agent 任务）。
  payload.model = mode === 'agent' ? String(input.model == null ? '' : input.model) : ''
  if (mode === 'maint' && ticket) payload.maint_ticket = ticket
  return { ok: true, taskId, ticketTaskId, mode, payload }
}

/** 当前在跑任务计数（按规范机器键；与客户端共享规则）。 */
export function computeBusyByMachine(machines, tasks) {
  const busy = Object.create(null)
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || (t.status !== 'running' && t.status !== 'claimed')) continue
    const raw = String(t.machine || '').trim()
    if (!raw) continue
    // 只认机器 id（小写、去实例后缀）；显示名/alias 不参与计数身份（SEC-24-01）。与客户端共享同一键函数。
    const key = machineIdKey(raw)
    if (!key) continue
    busy[key] = (busy[key] || 0) + 1
  }
  return busy
}

/** 机器是否具备内置 Worker（host 主控也可自派，但必须 workerMode=on）。 */
export function hostHasWorker(snap, cfg) {
  const hostEntry = ((snap && snap.machines) || []).find((m) => String(m.id || '').toLowerCase() === 'host')
  return cfg.workerMode === 'on' || Boolean(hostEntry && hostEntry.caps && hostEntry.caps.workerMode === 'on')
}

/** 选机计划（R4 + ETA）。返回 {ok:true,target,reason,req,planRows,workloadId,sizeArg,etaSeconds} 或 {ok:false,...}。 */
export function planMachine({ snap, args = {}, rawMachine = '', busy = {} }) {
  const machines = Array.isArray(snap && snap.machines) ? snap.machines : []
  const online = machines.filter((m) => m.online && String(m.id).toLowerCase() !== 'host')
  const req = (Array.isArray(args.requires) ? args.requires : []).map((x) => String(x).toLowerCase()).filter(Boolean)
  const capsOf = (id) => {
    const m = machines.find((x) => String(x.id).toLowerCase() === String(id).toLowerCase())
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
  const busyOf = (id) => busy[String(id).toLowerCase()] || 0
  let target = ''
  let reason = ''
  const base = { req, planRows, workloadId, sizeArg }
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
    const hit = machines.find((m) => String(m.id).toLowerCase() === want)
    if (!hit) return { ok: false, error: '板子上没有这台机器：' + args.machine, machines: machines.map((m) => m.id) }
    if (!hit.online) return { ok: false, error: hit.id + ' 当前不在线', hint: '先确认它的 DSH 在跑、worker 已上线' }
    target = hit.id
    reason = '显式指定'
  } else {
    if (!online.length) return { ok: false, error: '没有在线且可派工的副机', machines }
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
        etas.sort((a, b) => a.eta - b.eta || busyOf(a.id) - busyOf(b.id) || String(a.id).localeCompare(String(b.id)))
        // 15% 容差：两台 ETA 接近时不换机，优先更闲的；<2s 的任务不跨机。
        let pick = etas[0]
        const near = etas.filter((x) => x.eta <= pick.eta * 1.15)
        if (near.length > 1) {
          near.sort((a, b) => busyOf(a.id) - busyOf(b.id) || a.eta - b.eta || String(a.id).localeCompare(String(b.id)))
          pick = near[0]
        }
        // <2s 的任务不跨机：保持 ETA 最短的机器，不再为“更闲”换机。
        if (pick.eta - ETA_OVERHEAD_SEC < 2) {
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
      const sorted = eligible.slice().sort((a, b) => busyOf(a.id) - busyOf(b.id) || String(a.id).localeCompare(String(b.id)))
      target = sorted[0].id
      reason = '自动选最闲（在跑 ' + busyOf(target) + ' 条）'
    }
  }
  const eta = etaOf(target)
  return {
    ok: true,
    target,
    reason,
    ...base,
    ...(workloadId ? { workload: workloadId, size: sizeArg || undefined, etaSeconds: Number.isFinite(eta) ? eta : undefined } : {}),
  }
}

/**
 * Host board_dispatch 工具核心。返回结构与历史版本逐字段兼容。
 * @param {{args?:object, snapshot:(ttl:number)=>Promise<object>, call:(method:string,path:string,body:object)=>Promise<object>, cfg?:object}} deps
 */
export async function dispatchTask({ args = {}, snapshot, call, cfg = {} }) {
  const goal = String(args.goal || '').trim()
  if (!goal) return { ok: false, error: 'goal 必填' }
  const goalCheck = normalizeGoal(goal)
  if (!goalCheck.ok) return { ok: false, error: goalCheck.error, hint: goalCheck.hint }
  const s = await snapshot(200)
  if (!s.ok) return { ok: false, error: '板子不可读：' + (s.error || '未知') }
  const machines = Array.isArray(s.machines) ? s.machines : []
  const busy = computeBusyByMachine(machines, s.tasks)
  const online = machines.filter((m) => m.online && String(m.id).toLowerCase() !== 'host')
  const rawMachine = resolveMachineLoose(machines, args.machine)
  if (rawMachine && String(rawMachine).toLowerCase() === 'host' && !hostHasWorker(s, cfg)) {
    return { ok: false, error: 'host 是主控自己，未开启 workerMode=on，派了会永远排队', hint: '去掉 machine（自动选最闲）或选一台副机；派出去的任务由目标机器上的内置 Worker（workerMode=on）认领执行。' }
  }
  const modelRaw = args.model === undefined || args.model === null ? '' : String(args.model).trim().slice(0, 160)
  const autoModel = modelRaw.toLowerCase() === 'auto'
  const modelArg = autoModel ? '' : modelRaw
  const modeArg = normalizeDispatchMode(args.mode)
  const ticketRaw = args.ticket === undefined || args.ticket === null ? '' : String(args.ticket).trim()
  if (ticketRaw) {
    if (modeArg !== 'maint') {
      return { ok: false, error: 'ticket 只能用于 mode=maint 的任务', hint: 'agent/exec 任务不需要票据；写动作只在维护通道里支持。' }
    }
    if (!TICKET_RE.test(ticketRaw)) {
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
  if (modeArg === 'exec') {
    const g = String(args.goal || '')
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
    const targetM = machines.find((m) => String(m.id || '').trim().toLowerCase() === rawMachine.toLowerCase())
    const info = extractMachineAgentModels(targetM)
    const models = info.models.map((m) => (m.provider ? m.provider + '/' + m.model : m.model)).filter(Boolean)
    if (models.length > 0) {
      const norm = (x) => String(x || '').trim().toLowerCase()
      const inputRaw = String(modelArg || '').trim()
      const hasProv = inputRaw.includes('/')
      let hit = false
      if (hasProv) {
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
      warnings.push('这台机器没有上报模型清单，无法核对「' + modelArg + '」；会原样发给副机。')
    }
  }
  if (cfg.dispatchAsk && !args.dryRun) {
    const needMachine = !rawMachine
    let needModel = false
    let options = []
    let machineModels = []
    if (needMachine || !modelArg) {
      const modelsOf = Object.create(null)
      for (const m of machines) {
        const id = String((m && m.id) || '').trim().toLowerCase()
        if (!id) continue
        const info = extractMachineAgentModels(m)
        modelsOf[id] = info.models.map((x) => (x.provider ? x.provider + '/' + x.model : x.model)).filter(Boolean)
      }
      options = online.map((m) => ({ machine: m.id, models: modelsOf[String(m.id).trim().toLowerCase()] || [] }))
      const anyModels = options.some((o) => o.models.length > 0)
      machineModels = rawMachine ? (modelsOf[rawMachine.toLowerCase()] || []) : []
      const machineHasModels = rawMachine ? machineModels.length > 0 : anyModels
      needModel = modeArg === 'agent' && !modelRaw && machineHasModels
    }
    if (needMachine || needModel) {
      return {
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
  const plan = planMachine({ snap: s, args, rawMachine, busy })
  if (!plan.ok) return plan
  const target = plan.target
  const reason = plan.reason
  const taskId = 'bd-' + Date.now().toString(36).slice(-6) + '-' + randomUUID().slice(0, 4)
  const etaPart = plan.workloadId
    ? { workload: plan.workload, size: plan.size, ...(plan.etaSeconds !== undefined ? { etaSeconds: plan.etaSeconds } : {}) }
    : {}
  if (args.dryRun) {
    return {
      ok: true,
      dryRun: true,
      taskId,
      machine: target,
      reason,
      requires: plan.req,
      ...etaPart,
      candidates: plan.planRows,
      ...(warnings.length ? { warnings } : {}),
      summary: '[预览] 会建单 ' + taskId + ' → ' + target + '（' + reason + '），建单入队后由各机内置 worker 认领；不写板子',
    }
  }
  const built = buildBoardCreatePayload({
    taskId,
    goal,
    machine: target,
    title: args.title || goal.slice(0, 60),
    note: args.note || '',
    dispatch: 'auto',
    mode: modeArg,
    workspace: args.workspace ? String(args.workspace) : '',
    model: modeArg === 'agent' ? modelArg : undefined,
    maintTicket: ticketRaw,
  })
  const res = await call('POST', '/api/create', built.payload)
  if (!res.ok) return { ok: false, error: '建单失败：' + (res.error || '未知') }
  return {
    ok: true,
    taskId: built.taskId,
    machine: target,
    model: modeArg === 'agent' ? (modelArg || cfg.defaultModel || '') : '',
    reason,
    requires: plan.req,
    ...etaPart,
    candidates: plan.planRows,
    ...(warnings.length ? { warnings } : {}),
    summary: '已排入板子队列 ' + built.taskId + ' → ' + target + '（' + reason + '）'
      + (modeArg === 'agent' ? '，模型 ' + (modelArg || cfg.defaultModel || '副机默认') : '')
      + (modeArg === 'maint'
        ? '；目标机器上的 worker 会在下一次轮询时认领并就地采集（不起会话、不执行命令）'
        : '；目标机器的 worker 会在下一次轮询时认领并执行'),
    hint: modeArg === 'maint'
      ? 'dispatch=auto：目标机器的 worker 认领后直接回写结果。前提是那台机器的 worker 在跑（workerMode=on），否则任务会停在 queued。'
      : 'dispatch=auto：目标机器的 worker（workerMode=on）会认领、执行并直接回写终态与结果。',
  }
}

/**
 * 建单请求校验 + 组装（纯函数，唯一校验入口）。
 * - 面板 /api/board/ui/create（uiCreateTask）与 solo 本机板 /api/create（actions.create）都调用这里；
 *   Host board_dispatch 工具在前置选机/模型核对后也复用同一 buildBoardCreatePayload 出口。
 * - machines 为板子快照里的机器数组（{id,name,online,caps}）。machine 非空时必须能在其中解析到
 *   已知身份（id/显示名/别名），否则 400 unknown：不允许把任务派给不存在的幽灵机器。
 * 返回 { ok:true, built, machine, mode } 或 { ok:false, status, body }。
 */
export function validateCreateRequest(body, machines = []) {
  // 保持旧路由/旧 solo 行为：非对象 body 视为空对象 → 统一报「需要 task_id」。
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  if (!input.task_id) return { ok: false, status: 400, body: { ok: false, error: '需要 task_id' } }
  if (!input.goal) return { ok: false, status: 400, body: { ok: false, error: '需要 goal' } }
  const goalCheck = normalizeGoal(input.goal)
  if (!goalCheck.ok) {
    return { ok: false, status: goalCheck.status, body: { ok: false, error: goalCheck.error, ...(goalCheck.hint ? { hint: goalCheck.hint } : {}) } }
  }
  const goal = goalCheck.goal
  let machine = input.machine ? String(input.machine).trim() : ''
  if (machine) {
    const resolved = resolveMachineStrict(Array.isArray(machines) ? machines : [], machine)
    if (!resolved) {
      return {
        ok: false,
        status: 400,
        body: {
          ok: false,
          error: '板子上没有这台机器：' + machine,
          hint: '用 board_options 查可用机器；显示名可以改，但派工只认身份名。',
        },
      }
    }
    machine = resolved
  }
  let modeOut = input.mode ? String(input.mode) : 'agent'
  const maintTicket = String(input.maint_ticket || '').trim()
  if (maintTicket && !TICKET_RE.test(maintTicket)) {
    return { ok: false, status: 400, body: { ok: false, error: 'maint_ticket 形态不对（需 16..900 位 base64url 字符）' } }
  }
  if (isMaintMode(modeOut)) {
    const composed = maintTicket ? String(goal).replace(/\s+$/, '') + '\nticket=' + maintTicket : goal
    const parsedMaint = parseMaintenanceGoal(composed)
    if (!parsedMaint.ok) {
      const hint = maintTicket
        ? `合法形态：${MAINTENANCE_VERBS.join(' / ')}，或 {"verb":"logs","lines":80}（lines 只收 1..200 的整数）`
        : `合法形态：${MAINTENANCE_VERBS.join(' / ')}，或 {"verb":"logs","lines":80}（lines 只收 1..200 的整数）；写动词（upgrade / config-set / restart / approve）必须带 maint_ticket`
      return { ok: false, status: 400, body: { ok: false, error: `maintenance 的 goal 不合法：${parsedMaint.error}`, hint } }
    }
    modeOut = 'maint'
  }
  const built = buildBoardCreatePayload({
    taskId: String(input.task_id),
    goal,
    machine,
    title: input.title ? String(input.title) : undefined,
    note: input.note,
    dispatch: input.dispatch,
    mode: modeOut,
    workspace: input.workspace,
    model: input.model ? String(input.model).trim().slice(0, 160) : undefined,
    maintTicket,
  })
  return { ok: true, built, machine, mode: built.mode }
}

/**
 * 面板 /api/board/ui/create 的核心：与工具走同一套规则（goal/ticket/mode/machine/payload）。
 * 返回 { status, body }，路由只负责 send。
 */
export async function uiCreateTask({ body, snapshot, call }) {
  let machines = []
  if (body && typeof body === 'object' && body.machine && String(body.machine).trim()) {
    const sm = await snapshot(0)
    if (!sm.ok) {
      return {
        status: 502,
        body: {
          ok: false,
          error: '板子连不上，无法确认机器身份：' + (sm.error || '未知错误'),
          hint: '等板子恢复后重试；不能盲写 machine，否则任务会卡在 queued。',
        },
      }
    }
    machines = Array.isArray(sm.machines) ? sm.machines : []
  }
  const v = validateCreateRequest(body, machines)
  if (!v.ok) return { status: v.status, body: v.body }
  const built = v.built
  const out = await call('POST', '/api/create', built.payload)
  return { status: out.ok ? 200 : 502, body: out.ok ? { ...out, task_id: built.taskId } : out }
}

export { normalizeMachineToken }
