/**
 * dsh-team —— Client 半边（浏览器静态 bundle，多机调度台 + 桌宠）。
 *
 * 只做 GUI：侧栏一个图标 + 主面板一张任务表。
 * 所有数据都走 Host 半边注册的 /api/board/ui/*，浏览器不直接跨网访问板子。
 *
 * 打包约定（与 dsh-remote-agent / imagegen 一致）：
 *   window.__ModuleLoader__.load({ id, factory(require) { ... return { inject, apply } } })
 * 只能 require('react')，不能 import 任何 @deepseek-ai/*。
 */
window.__ModuleLoader__.load({
  // v2.0.2：改名后这里必须跟着包名走。loader 用 id 把静态 bundle 挂到插件注册表上，
  // 留在 'dsh-team' 会让客户端找不到这个模块 —— 表现为 DSH 启动后界面起不来。
  id: '@wfcj/dsh-job-board',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    // v2.7.1：任何来自接口/状态的文本，落到渲染树之前统一转字符串。
    // 直接渲染对象会触发 React #31（Objects are not valid as a React child）；
    // 服务端有若干分支会把 out.reason / out.error 原样透传，这里做一次兜底归一。
    /**
     * 归一化 /summary 回包，防止畸形字段（非数组 tasks/machines、null 项、畸形 nodeModels）
     * 在 Panel 更新渲染中途抛错导致 hooks 数量变化（React #300/#321）。
     */
    // v2.10.3（UI 合并版）：畸形 payload 的标量字段、原型键（__proto__/constructor）、
    // 重复/缺失 id 都要在这里消化掉：渲染层只接触字符串/数字/布尔/已净化的对象，
    // 不允许 React 子树里出现裸对象（#31）或因为 null 字段 TypeError 整页降级。
    function isPlainObj(v) {
      return !!(v && typeof v === 'object' && !Array.isArray(v))
    }
    function setOwn(obj, key, value) {
      Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
    }
    function cleanSummaryTask(t, index) {
      let bad = false
      const o = Object.assign({}, t)
      const scalarFields = ['title', 'goal', 'status', 'machine', 'model', 'updated', 'note', 'artifact', 'answer', 'mode', 'dispatch', 'remote', 'taker', 'holder']
      for (const f of scalarFields) {
        const v = o[f]
        if (v === undefined || v === null || v === '') continue
        if (typeof v === 'string') continue
        if (typeof v === 'number' || typeof v === 'boolean') { o[f] = String(v); continue }
        o[f] = ''
        bad = true
      }
      if (typeof o.id !== 'string' && typeof o.id !== 'number') {
        o.id = 'anon-' + (index + 1)
        bad = true
      } else {
        o.id = String(o.id)
        if (o.id === '') { o.id = 'anon-' + (index + 1); bad = true }
      }
      if (o.updatedAt !== undefined && o.updatedAt !== null) {
        const n = Number(o.updatedAt)
        if (Number.isFinite(n)) o.updatedAt = n
        else { o.updatedAt = 0; bad = true }
      }
      if (o.progress !== undefined && o.progress !== null && typeof o.progress !== 'string' && typeof o.progress !== 'number' && typeof o.progress !== 'boolean') {
        o.progress = ''
        bad = true
      }
      if (o.parentNode !== undefined && o.parentNode !== null && typeof o.parentNode !== 'string') {
        o.parentNode = ''
        bad = true
      }
      if (o.claimable !== undefined && typeof o.claimable !== 'boolean') {
        o.claimable = Boolean(o.claimable)
        bad = true
      }
      if (o.result !== undefined && o.result !== null) {
        if (isPlainObj(o.result)) {
          const r = Object.assign({}, o.result)
          if (Array.isArray(r.reasons)) r.reasons = r.reasons.map((x) => asText(x, '')).filter((x) => x !== '')
          else if (r.reasons !== undefined && r.reasons !== null) { r.reasons = []; bad = true }
          for (const f of ['actual', 'expected', 'error']) {
            const v = r[f]
            if (v !== undefined && v !== null && typeof v === 'object') { r[f] = asText(v, ''); bad = true }
          }
          o.result = r
        } else {
          o.result = null
          bad = true
        }
      }
      return { task: o, bad }
    }
    function cleanSummaryMachine(m, index) {
      let bad = false
      const o = Object.assign({}, m)
      if (typeof o.id !== 'string' && typeof o.id !== 'number') {
        o.id = 'anon-m' + (index + 1)
        bad = true
      } else {
        o.id = String(o.id)
        if (o.id === '') { o.id = 'anon-m' + (index + 1); bad = true }
      }
      for (const f of ['name', 'machine', 'lastSeen', 'location']) {
        const v = o[f]
        if (v === undefined || v === null || typeof v === 'string') continue
        if (typeof v === 'number' || typeof v === 'boolean') o[f] = String(v)
        else { o[f] = ''; bad = true }
      }
      if (o.online !== undefined && typeof o.online !== 'boolean') { o.online = o.online === true; bad = true }
      if (o.liveAt !== undefined && o.liveAt !== null) {
        const n = Number(o.liveAt)
        if (Number.isFinite(n)) o.liveAt = n
        else { o.liveAt = 0; bad = true }
      }
      if (o.tags !== undefined && !Array.isArray(o.tags)) { o.tags = []; bad = true }
      if (Array.isArray(o.tags)) o.tags = o.tags.filter((x) => typeof x === 'string' || typeof x === 'number').map(String)
      if (o.caps !== undefined && o.caps !== null && !isPlainObj(o.caps)) { o.caps = {}; bad = true }
      if (isPlainObj(o.caps)) {
        const c = Object.assign({}, o.caps)
        for (const f of ['gpu', 'models', 'gaps', 'roles']) {
          if (c[f] !== undefined && c[f] !== null && !Array.isArray(c[f])) { c[f] = []; bad = true }
        }
        if (c.identity !== undefined && c.identity !== null && !isPlainObj(c.identity)) { c.identity = {}; bad = true }
        if (c.tools !== undefined && c.tools !== null && !isPlainObj(c.tools)) { c.tools = {}; bad = true }
        if (c.stability !== undefined && c.stability !== null && !isPlainObj(c.stability)) { c.stability = null; bad = true }
        for (const f of ['os', 'machine', 'alias']) {
          if (c[f] !== undefined && c[f] !== null && typeof c[f] === 'object') { c[f] = asText(c[f], ''); bad = true }
        }
        o.caps = c
      }
      if (o.perf !== undefined && o.perf !== null && !isPlainObj(o.perf)) { o.perf = null; bad = true }
      if (o.fit !== undefined && o.fit !== null && !isPlainObj(o.fit)) { o.fit = null; bad = true }
      if (o.live !== undefined && o.live !== null) {
        if (!isPlainObj(o.live)) { o.live = null; bad = true }
        else {
          const lv = Object.assign({}, o.live)
          for (const f of ['memUsedGB', 'memTotalGB', 'memPct', 'cpuPct', 'cores', 'freeDiskGB', 'diskPct', 'uptimeH']) {
            if (lv[f] === undefined || lv[f] === null) continue
            const n = Number(lv[f])
            if (Number.isFinite(n)) lv[f] = n
            else { lv[f] = 0; bad = true }
          }
          o.live = lv
        }
      }
      return { machine: o, bad }
    }
    function normalizeSummaryPayload(raw) {
      if (!isPlainObj(raw)) {
        return { data: { ok: true, tasks: [], machines: [], nodeModels: {}, counts: { queued: 0, running: 0, done: 0, bad: 0, stale: 0 } }, degraded: true }
      }
      let degraded = false
      let tasks = []
      if (raw.tasks !== undefined && raw.tasks !== null) {
        if (Array.isArray(raw.tasks)) {
          raw.tasks.forEach((t, i) => {
            if (!isPlainObj(t)) { degraded = true; return }
            const r = cleanSummaryTask(t, i)
            if (r.bad) degraded = true
            tasks.push(r.task)
          })
        } else {
          degraded = true
        }
      }
      let machines = []
      if (raw.machines !== undefined && raw.machines !== null) {
        if (Array.isArray(raw.machines)) {
          raw.machines.forEach((m, i) => {
            if (!isPlainObj(m)) { degraded = true; return }
            const r = cleanSummaryMachine(m, i)
            if (r.bad) degraded = true
            machines.push(r.machine)
          })
        } else {
          degraded = true
        }
      }
      // 用 null 原型 + defineProperty 存 key：`__proto__`/`constructor` 必须成为普通自有键，
      // 不能被 `cleanNm[k] = ...` 写成原型链篡改或从 Object.prototype 读到假模型。
      let nodeModels = Object.create(null)
      if (raw.nodeModels !== undefined && raw.nodeModels !== null) {
        if (isPlainObj(raw.nodeModels)) {
          const cleanNm = Object.create(null)
          for (const k of Object.keys(raw.nodeModels)) {
            const entry = raw.nodeModels[k]
            if (!isPlainObj(entry)) {
              degraded = true
              continue
            }
            if (entry.models !== undefined && entry.models !== null) {
              if (Array.isArray(entry.models)) {
                const cleanModels = []
                for (const m of entry.models) {
                  if (!isPlainObj(m)) { degraded = true; continue }
                  const mo = Object.assign({}, m)
                  for (const f of ['model', 'provider', 'label', 'id']) {
                    const v = mo[f]
                    if (v === undefined || v === null) continue
                    if (typeof v === 'string') continue
                    if (typeof v === 'number' || typeof v === 'boolean') { mo[f] = String(v); continue }
                    mo[f] = ''
                    degraded = true
                  }
                  cleanModels.push(mo)
                }
                const copy = Object.assign({}, entry, { models: cleanModels })
                setOwn(cleanNm, k, copy)
              } else {
                degraded = true
                setOwn(cleanNm, k, Object.assign({}, entry, { models: [] }))
              }
            } else {
              setOwn(cleanNm, k, Object.assign({}, entry))
            }
          }
          nodeModels = cleanNm
        } else {
          degraded = true
        }
      }
      const baseCounts = { queued: 0, running: 0, done: 0, bad: 0, stale: 0 }
      let counts = baseCounts
      if (isPlainObj(raw.counts)) {
        counts = Object.assign({}, raw.counts)
        for (const k of ['queued', 'running', 'done', 'bad', 'stale']) {
          const v = raw.counts[k]
          const n = Number(v)
          if (v === undefined || v === null) counts[k] = 0
          else if (Number.isFinite(n) && n >= 0) counts[k] = n
          else { counts[k] = 0; degraded = true }
        }
      } else if (raw.counts !== undefined && raw.counts !== null) {
        degraded = true
      }
      return {
        data: Object.assign({}, raw, { tasks, machines, nodeModels, counts }),
        degraded,
      }
    }

    function asText(value, fallback) {
      const fb = fallback === undefined ? '' : String(fallback)
      if (value === null || value === undefined || value === '') return fb
      if (typeof value === 'string') return value
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      try {
        return JSON.stringify(value)
      } catch {
        return String(value)
      }
    }

    // F1：耗时格式化与纯展示辅助（不读 state.json、不在浏览器算历史 P50 桶）
    function fmtEta(sec) {
      if (sec === null || sec === undefined || sec === '') return '约 ?'
      const n = Number(sec)
      if (!Number.isFinite(n) || n <= 0) return '约 ?'
      const s = Math.round(n)
      if (s < 60) return '约 ' + s + ' 秒'
      if (s < 3600) {
        const m = Math.floor(s / 60)
        const r = s % 60
        return '约 ' + m + ' 分' + (r ? ' ' + r + ' 秒' : '')
      }
      const hr = Math.floor(s / 3600)
      const m = Math.floor((s % 3600) / 60)
      return '约 ' + hr + ' 小时' + (m ? ' ' + m + ' 分' : '')
    }

    function f1PerfOf(m) {
      const p = m && m.perf && typeof m.perf === 'object' ? m.perf : null
      if (!p) {
        return { cores: null, memFreeGb: null, memTotalGb: null, diskFreeGb: null, gpu: null, models: null, ffmpeg: null, pwsh: null }
      }
      return {
        cores: p.cores === null || p.cores === undefined ? null : p.cores,
        memFreeGb: p.memFreeGb === null || p.memFreeGb === undefined ? null : p.memFreeGb,
        memTotalGb: p.memTotalGb === null || p.memTotalGb === undefined ? null : p.memTotalGb,
        diskFreeGb: p.diskFreeGb === null || p.diskFreeGb === undefined ? null : p.diskFreeGb,
        gpu: p.gpu ? String(p.gpu) : null,
        models: p.models === null || p.models === undefined ? null : p.models,
        ffmpeg: typeof p.ffmpeg === 'boolean' ? p.ffmpeg : null,
        pwsh: typeof p.pwsh === 'boolean' ? p.pwsh : null,
      }
    }

    function f1LookupNodeModels(nm, machineId) {
      if (!nm || typeof nm !== 'object') return null
      const low = String(machineId || '').trim().toLowerCase()
      if (!low) return null
      if (Object.prototype.hasOwnProperty.call(nm, low)) return nm[low]
      for (const k of Object.keys(nm)) {
        if (String(k).toLowerCase() === low) return nm[k]
      }
      return null
    }

    function f1Fit(profile, m, nodeModels, busyOverride) {
      const pf = profile && typeof profile === 'object' ? profile : {}
      const mm = m && typeof m === 'object' ? m : {}
      const id = String(mm.id || mm.machine || mm.name || '')
      const mode = String(pf.mode || 'agent').trim().toLowerCase()
      const wantModel = String(pf.model || '').trim()
      const busy = typeof busyOverride === 'number' && Number.isFinite(busyOverride)
        ? Math.max(0, Math.floor(busyOverride))
        : (typeof mm.busy === 'number' && Number.isFinite(mm.busy) ? Math.max(0, Math.floor(mm.busy)) : 0)

      if (
        !wantModel &&
        !pf.needGpu &&
        !pf.needFfmpeg &&
        !pf.needPwsh &&
        mm.fit &&
        typeof mm.fit === 'object' &&
        typeof mm.fit.score === 'number' &&
        Array.isArray(mm.fit.reasons) &&
        (mm.busy === undefined || mm.busy === null || mm.busy === busy)
      ) {
        return mm.fit
      }
      if (mm.online !== true) return { machine: id, score: 0, reasons: ['离线'] }
      const perf = f1PerfOf(mm)
      const blockers = []
      if (wantModel && mode !== 'exec' && mode !== 'maint') {
        const full = new Set()
        const bare = new Set()
        let hasList = false
        const addItem = (item) => {
          if (!item) return
          if (typeof item === 'string') {
            const s = item.trim().toLowerCase()
            if (!s) return
            full.add(s)
            const idx = s.indexOf('/')
            bare.add(idx >= 0 ? s.slice(idx + 1) : s)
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
        const nmEntry = f1LookupNodeModels(nodeModels, id)
        if (nmEntry && Array.isArray(nmEntry.models)) {
          hasList = true
          for (const x of nmEntry.models) addItem(x)
        }
        if (mm.caps && Array.isArray(mm.caps.models)) {
          hasList = true
          for (const x of mm.caps.models) addItem(x)
        }
        const wantLow = wantModel.toLowerCase()
        const ok = wantLow.indexOf('/') >= 0 ? full.has(wantLow) : (bare.has(wantLow) || full.has(wantLow))
        if (!ok) blockers.push(hasList ? ('无此模型（' + wantModel + '）') : '无此模型（未上报模型清单）')
      }
      if (pf.needGpu === true && !perf.gpu) blockers.push('缺少 GPU')
      if (pf.needFfmpeg === true && perf.ffmpeg !== true) blockers.push('缺少 ffmpeg')
      if (pf.needPwsh === true && perf.pwsh !== true) blockers.push('缺少 pwsh')
      if (blockers.length > 0) return { machine: id, score: 0, reasons: blockers }

      const busyScore = busy === 0 ? 35 : busy === 1 ? 20 : busy === 2 ? 10 : 0
      const memScore = perf.memFreeGb !== null ? Math.min(1, Math.max(0, Number(perf.memFreeGb)) / 32) * 25 : 12.5
      const coreScore = perf.cores !== null ? Math.min(1, Math.max(0, Number(perf.cores)) / 16) * 20 : 10
      const diskScore = perf.diskFreeGb !== null ? Math.min(1, Math.max(0, Number(perf.diskFreeGb)) / 200) * 20 : 10
      const score = Math.max(0, Math.min(100, Math.round(busyScore + memScore + coreScore + diskScore)))
      const reasons = []
      const hw = []
      if (perf.cores !== null) hw.push(perf.cores + ' 核')
      if (perf.memFreeGb !== null) hw.push('内存余 ' + perf.memFreeGb + 'G')
      else if (perf.memTotalGb !== null) hw.push('内存总量 ' + perf.memTotalGb + 'G（余量未知）')
      if (perf.diskFreeGb !== null) hw.push('磁盘余 ' + perf.diskFreeGb + 'G')
      if (perf.gpu) hw.push('GPU ' + String(perf.gpu).replace(/^NVIDIA GeForce\s+/i, ''))
      reasons.push(hw.length > 0 ? hw.join(' / ') : '硬件指标未知（按中性基线评估）')
      reasons.push(busy > 0 ? ('正在跑 ' + busy + ' 个任务 ⇒ 排后') : '当前空闲')
      if (wantModel && mode !== 'exec' && mode !== 'maint') reasons.push('具备模型 ' + wantModel)
      return { machine: id, score, reasons }
    }

    function f1LookupEtaSec(data, m, mode, model) {
      const etaMap = data && data.etaByKey && typeof data.etaByKey === 'object' ? data.etaByKey : null
      const mk = String((m && (m.id || m.machine)) || '').trim().toLowerCase()
      const mo = String(mode || 'agent').trim().toLowerCase()
      const md = String(model || '').trim().toLowerCase()
      if (etaMap && mk) {
        const k1 = mk + '|' + mo + '|' + md
        if (Object.prototype.hasOwnProperty.call(etaMap, k1) && etaMap[k1] && typeof etaMap[k1].p50Sec === 'number') {
          return etaMap[k1].p50Sec
        }
        if (!md) {
          const defMd = String((data && data.defaultModel) || '').trim().toLowerCase()
          if (defMd) {
            const kDef = mk + '|' + mo + '|' + defMd
            if (Object.prototype.hasOwnProperty.call(etaMap, kDef) && etaMap[kDef] && typeof etaMap[kDef].p50Sec === 'number') {
              return etaMap[kDef].p50Sec
            }
          }
        }
      }
      if (mo === 'agent' && !md && m && typeof m.etaSec === 'number' && Number.isFinite(m.etaSec) && m.etaSec > 0) {
        return m.etaSec
      }
      return null
    }

    const API = '/api/board/ui'
    const PANEL_KEY = 'dsh-board'
    const PACKAGE_NAME = '@wfcj/dsh-job-board'
    // v2.10.6（TODO-2104-07）：可选宿主能力 pluginNavigation（DSH 0.4.0-rc.1+，需要授权）。
    // 旧宿主 / 测试桩没有 ctx.get 或没有 openBundle 时一律安全降级为 null，不阻塞本地自检反馈与文档路径。
    let hostCtx = null
    function getPluginNavigation() {
      try {
        const c = hostCtx
        if (!c || typeof c.get !== 'function') return null
        const nav = c.get('pluginNavigation')
        if (nav && typeof nav.openBundle === 'function') return nav
      } catch (e) { /* 宿主能力不可用时降级 */ }
      return null
    }
    // v2.8.17：审批 UI 只认执行侧写下的结构化 reason。note/error 是提交者或日志
    // 可写的展示字段，不再参与按钮判定；POST 载荷也只有 machine/taskId。
    function approvalRequiredFor(task) {
      if (!task || typeof task !== 'object') return false
      if (task.mode && String(task.mode) !== 'agent') return false
      if (String(task.reason || '') === 'agent-approval-required') return true
      return Boolean(task.result && Array.isArray(task.result.reasons)
        && task.result.reasons.includes('agent-approval-required'))
    }
    function approvalPayloadFor(task) {
      return { machine: String((task && task.machine) || ''), taskId: String((task && task.id) || '') }
    }
    function approvalConfirmText(task) {
      const goal = String((task && task.goal) || '')
      const machine = String((task && task.machine) || '(未知)')
      const model = String((task && task.model) || '(默认)')
      return '批准该 agent 任务？\n机器：' + machine + '\n模型：' + model
        + '\n目标（共 ' + goal.length + ' 字，完整显示）：\n' + goal
    }
    async function runApprovalAction(task, deps = {}) {
      const taskId = String((task && task.id) || '')
      const lock = deps.lock || {}
      if (!deps.confirm(approvalConfirmText(task))) return { kind: 'cancelled' }
      if (!taskId || lock[taskId]) return { kind: 'ignored' }
      lock[taskId] = true
      if (typeof deps.setBusy === 'function') deps.setBusy(true)
      try {
        const fetchImpl = deps.fetchImpl || fetch
        // v2.10.0（外审 P1-01）：注入的 fetch 若就是浏览器全局 fetch，仍走浏览器会话路径
        // （原判断一律 false → 403 session 时不重试，令牌过期后批准按钮永久失败）。
        const useBrowserSession = !deps.fetchImpl || deps.fetchImpl === fetch
        if (useBrowserSession && !UI_HEADERS['x-board-ui-session']) await sessionReady
        const postOnce = () => fetchImpl('/api/board/ui/agent-approve', {
          method: 'POST',
          credentials: 'same-origin',
          headers: Object.assign({ 'content-type': 'application/json' }, UI_HEADERS),
          body: JSON.stringify(approvalPayloadFor(task)),
        })
        let r = await postOnce()
        let d = await r.json().catch(() => ({}))
        if (useBrowserSession && r.status === 403 && d && d.why === 'session') {
          await refreshUiSession()
          if (UI_HEADERS['x-board-ui-session']) {
            r = await postOnce()
            d = await r.json().catch(() => ({}))
          }
        }
        let result
        if (r.ok && d && d.ok === true && d.confirmed === true) {
          result = { kind: 'success', notice: '已批准（任务 ' + taskId + '，24h 内有效）。请在板上点重试/重新派发。' }
        } else if (d && (d.status === 'timeout' || d.status === 'unconfirmed')) {
          result = { kind: 'pending', notice: '已派发未确认：' + (d.message || '请到板上查看任务状态') }
        } else {
          result = { kind: 'failure', notice: '批准失败：' + ((d && (d.message || d.error)) || ('HTTP ' + r.status)) }
        }
        if (typeof deps.setNotice === 'function') deps.setNotice(result.notice)
        return result
      } catch (e) {
        const result = { kind: 'failure', notice: '批准失败：' + String((e && e.message) || e) }
        if (typeof deps.setNotice === 'function') deps.setNotice(result.notice)
        return result
      } finally {
        delete lock[taskId]
        if (typeof deps.setBusy === 'function') deps.setBusy(false)
        if (typeof deps.refresh === 'function') deps.refresh()
      }
    }
    // v2.6.13：面板标题旁的常显版本号。
    // 以前版本号只出现在「自检横幅」里，而横幅只在 checks 有 warn/error 时才渲染
    // （lib/client.js 的 doctorIssues 只收 warn/error）——doctor 全绿时用户永远看不到
    // 自己在跑哪个版本，只能去翻 package.json。这里用 doctor 未返回时的兜底常量。
    // 改版本号时三处同步：package.json / lib/worker/version.js / 这里；
    // scripts/plugcheck.mjs 会断言这三处一致，漏改会卡 gate。
const CLIENT_VERSION = '2.10.5'

    const CSS = [
      '.dsb-root{container-type:inline-size;--dsb-bg:var(--dsw-alias-bg-base,#161b22);--dsb-bg1:var(--dsw-alias-bg-layer-1,#0d1117);--dsb-bg2:var(--dsw-alias-bg-layer-2,#21262d);--dsb-bd:var(--dsw-alias-border-l1,#30363d);--dsb-bd2:var(--dsw-alias-border-l2,#3d444d);--dsb-fg:var(--dsw-alias-label-primary,#e6edf3);--dsb-fg2:var(--dsw-alias-label-secondary,#adbac7);--dsb-accent:#58a6ff;--dsb-ok:#3fb950;--dsb-warn:#d29922;--dsb-bad:#f85149;--dsb-accent-rgb:88,166,255;--dsb-ok-rgb:63,185,80;--dsb-warn-rgb:210,153,34;--dsb-bad-rgb:248,81,73;display:flex;flex-direction:column;height:100%;min-height:0;overflow-y:auto;overflow-x:hidden;background:var(--dsb-bg);color:var(--dsb-fg);--dsb-fs:16px;font-size:var(--dsb-fs)}',
  '.dsb-root[data-theme="dark"]{--dsb-bg:#161b22;--dsb-bg1:#0d1117;--dsb-bg2:#21262d;--dsb-bd:#30363d;--dsb-bd2:#3d444d;--dsb-fg:#e6edf3;--dsb-fg2:#adbac7;--dsb-accent:#58a6ff;--dsb-ok:#3fb950;--dsb-warn:#d29922;--dsb-bad:#f85149;--dsb-accent-rgb:88,166,255;--dsb-ok-rgb:63,185,80;--dsb-warn-rgb:210,153,34;--dsb-bad-rgb:248,81,73}',
  '.dsb-root[data-theme="light"]{--dsb-bg:#f6f8fa;--dsb-bg1:#ffffff;--dsb-bg2:#eaeef2;--dsb-bd:#d0d7de;--dsb-bd2:#afb8c1;--dsb-fg:#1f2328;--dsb-fg2:#656d76;--dsb-accent:#0969da;--dsb-ok:#1a7f37;--dsb-warn:#7a4f00;--dsb-bad:#a40e26;--dsb-accent-rgb:9,105,218;--dsb-ok-rgb:26,127,55;--dsb-warn-rgb:154,103,0;--dsb-bad-rgb:207,34,46}',
      '.dsb-head{display:flex;align-items:center;gap:10px;padding:12px 18px;border-bottom:1px solid var(--dsw-alias-border-l1, var(--dsb-bd));flex:0 0 auto;flex-wrap:wrap}',
      '.dsb-title{font-weight:600;font-size:calc(var(--dsb-fs) + 3px);margin:0}',
      '.dsb-sp{flex:1}',
      '.dsb-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;border:1px solid var(--dsb-bd2);background:var(--dsb-bg2);font-size:calc(var(--dsb-fs) - 1px);font-weight:700;white-space:nowrap;color:var(--dsb-fg)}',
      '.dsb-pill b{font-weight:600}',
      // ==== 头部收容（14 寸屏 / 窄栏）：三组各管一行，宽度不够时整组换行，而不是逐个按钮乱折 ====
      '.dsb-brand{display:flex;align-items:center;gap:10px;min-width:0;flex:0 1 auto}',
      '.dsb-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:0 1 auto;font-size:calc(var(--dsb-fs) - 4px);opacity:.78}',
      '.dsb-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;flex:0 1 auto}',
      '.dsb-head>.dsb-acts{flex:0 1 auto;flex-wrap:wrap;margin-left:auto}',
      '@media (max-width:1240px){.dsb-head{gap:6px 10px;padding:10px 12px}.dsb-head .dsb-btn{padding:4px 9px}.dsb-head .dsb-pill{padding:3px 9px}}',
      '@media (max-width:980px){.dsb-head .dsb-brand{flex:1 1 auto}.dsb-head .dsb-sub{display:none}.dsb-head>.dsb-acts{margin-left:0;width:100%;justify-content:flex-end}}',
      // v2.7.0（W4）：窄屏收敛。不做横向滚动条兜底 —— 必须靠布局自己收敛。
      // 1100px：机器卡改单列纵向（机器卡 → 任务列表），容器一律 100% 宽；
      //         不压字号，先把「右侧内存/磁盘被裁」这件事从布局上消掉。
      // 900px：任务行只留 状态/机器/时间/进度/操作，次要列（序号）直接 display:none。
      //         标题允许省略号收缩，避免行高翻倍、一屏只看得到三条。
      '@media (max-width:1100px){/* v2.7.25（安全审计 B-5）：窄屏改成整页滚动。机器卡单列纵向堆叠后高度不可控，旧规则只改了 mach-grid，.dsb-main 的 flex:1 被挤成 0 高 —— 1024/800/375 宽下任务列表完全不可见（实测）。这里让 root 自己滚动、主区按内容撑开。 */.dsb-root{display:block;height:100%;overflow-y:auto;overflow-x:hidden}.dsb-head,.dsb-filt{flex:none}.dsb-main{flex:none;min-height:0;overflow:visible}.dsb-mach-grid{flex-direction:column;max-height:none!important;overflow:visible!important;width:100%;max-width:100%}.dsb-mach-grid>.dsb-mach{flex:1 1 auto!important;width:100%!important;min-width:0!important}.dsb-main,.dsb-filt{width:100%;max-width:100%}.dsb-root>.dsb-head:first-child{position:sticky;top:0;z-index:6;background:var(--dsb-bg)}}',
      '@media (max-width:900px){.dsb-col-id{display:none}.dsb-row{gap:8px;padding:10px 12px}.dsb-row .dsb-name{flex:1 1 60%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsb-line1{gap:6px}.dsb-main{padding-bottom:24px}.dsbp{display:none!important}}',
      // v2.7.25（B-5）：手机宽度下弹窗不能居中溢出（375 宽实测 top 为负、确认按钮在视口外）。
      '@media (max-width:640px){.dsb-modal{align-items:flex-start;padding:8px}.dsb-card{width:100%;max-height:calc(100vh - 16px);padding:12px;overflow:auto}.dsb-row{padding:10px 8px}.dsb-acts{flex-wrap:wrap}.dsb-root>.dsb-head:first-child{position:static}}',
      '@container (max-width:1100px){.dsb-root{display:block;height:100%;overflow-y:auto;overflow-x:hidden}.dsb-head,.dsb-filt{flex:none}.dsb-main{flex:none;min-height:0;overflow:visible}.dsb-mach-grid{flex-direction:column;max-height:none!important;overflow:visible!important;width:100%;max-width:100%}.dsb-mach-grid>.dsb-mach{flex:1 1 auto!important;width:100%!important;min-width:0!important}.dsb-main,.dsb-filt{width:100%;max-width:100%}}',
      '@container (max-width:980px){.dsb-head .dsb-brand{flex:1 1 auto}.dsb-head .dsb-sub{display:none}.dsb-head>.dsb-acts{margin-left:0;width:100%;justify-content:flex-end}}',
      '@container (max-width:900px){.dsb-col-id{display:none}.dsb-row{gap:8px;padding:10px 12px}.dsb-row .dsb-name{flex:1 1 60%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsb-line1{gap:6px}.dsb-main{padding-bottom:24px}.dsbp{display:none!important}}',
      '@container (max-width:640px){.dsb-col-id{display:none}.dsb-row{padding:10px 8px;flex-wrap:wrap}.dsb-acts{flex-wrap:wrap}}',
      '.dsb-v{font-variant-numeric:tabular-nums;letter-spacing:.2px}',
      // v2.10.6（TODO-2104-07）：版本徽标自检的本地反馈（文字 + 边框/下划线/按压位移，不只靠颜色）。
      '.dsb-selfcheck{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;font-size:calc(var(--dsb-fs) - 3px);font-weight:600;line-height:1.4;white-space:nowrap;color:var(--dsb-fg2)}',
      '.dsb-selfcheck:empty{display:none}',
      '.dsb-selfcheck-ok{color:var(--dsb-ok)}',
      '.dsb-selfcheck-offline,.dsb-selfcheck-fail{color:var(--dsb-bad)}',
      '.dsb-spin{display:inline-block;width:10px;height:10px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:dsb-spin .8s linear infinite}',
      '@keyframes dsb-spin{to{transform:rotate(360deg)}}',
      'button.dsb-v{appearance:none;font:inherit;color:inherit;cursor:pointer;transition:background-color .15s ease,border-color .15s ease,transform .08s ease}',
      'button.dsb-v:hover{background:var(--dsb-bg1);border-color:var(--dsb-accent);text-decoration:underline;text-underline-offset:2px}',
      'button.dsb-v:active{background:var(--dsb-bg);border-color:var(--dsb-accent);box-shadow:inset 0 1px 2px rgba(0,0,0,.35);transform:translateY(1px)}',
      'button.dsb-v[aria-busy="true"]{cursor:progress;border-color:var(--dsb-accent)}',
      '@media (prefers-reduced-motion:reduce){.dsb-spin{animation:none;border-right-color:currentColor;opacity:.75}button.dsb-v{transition:none}button.dsb-v:active{transform:none}}',
      '.dsb-v-skew{color:var(--dsb-warn);font-weight:700}',
      '.dsb-v-new{color:var(--dsb-accent);font-weight:700}',
      '.dsb-q{background:#4a3a0f;border-color:#d8a53a;color:#ffd479}',
      '.dsb-r{background:#0d3550;border-color:#4aa3e0;color:#a8dbff}',
      '.dsb-d{background:#0f3a20;border-color:#3fbf6a;color:#a5f0bf}',
      '.dsb-b{background:#4a1410;border-color:#e0554a;color:#ffb8b0}',
      '.dsb-root[data-theme="light"] .dsb-q{background:#fff8c5;border-color:#d4a72c;color:#633c01}',
      '.dsb-root[data-theme="light"] .dsb-r{background:#ddf4ff;border-color:#54aeff;color:#0550ae}',
      '.dsb-root[data-theme="light"] .dsb-d{background:#dafbe1;border-color:#4ac26b;color:#116329}',
      '.dsb-root[data-theme="light"] .dsb-b{background:#ffebe9;border-color:#ff8182;color:#a40e26}',
      '.dsb-btn{appearance:none;border:1px solid var(--dsb-bd2);background:var(--dsb-bg1);color:var(--dsb-fg);border-radius:7px;padding:5px 13px;font-size:calc(var(--dsb-fs) - 1px);cursor:pointer;line-height:1.7;min-height:28px}',
      '.dsb-btn:hover{background:var(--dsb-bg2)}',
      '.dsb-btn[disabled]{opacity:.45;cursor:not-allowed}',
      // v2.7.25（B-5）：键盘可达性 —— 全站按钮/输入没有焦点环（审计实测 0 个 :focus-visible）。
      '.dsb-root :focus-visible{outline:2px solid var(--dsb-accent);outline-offset:2px}',
      // v2.10.3（UI 合并版）：面板交给宿主滚动，主区按内容撑开，并给底部桌宠留出安全区，
      // 避免 1366×768 等多视口下「自检横幅 + 升级指引」同时出现时主区被压成 0 高、任务行被桌宠盖住。
      '.dsb-main{flex:1 0 auto;min-height:240px;overflow:visible;padding-bottom:116px}',

  '.dsb-row{display:flex;gap:14px;align-items:flex-start;padding:13px 18px;border-bottom:1px solid var(--dsw-alias-border-l1, var(--dsb-bd))}',

  '.dsb-row:hover{background:var(--dsb-bg1)}',
      '.dsb-id{font-family:ui-monospace,Consolas,monospace;font-size:calc(var(--dsb-fs) - 4px);opacity:.78;flex:0 0 auto;padding-top:2px}',
      '.dsb-body{flex:1;min-width:0}',
      '.dsb-line1{display:flex;gap:10px;align-items:center;flex-wrap:wrap}',
      '.dsb-name{font-weight:600;font-size:var(--dsb-fs)}',
      '.dsb-tag{font-size:calc(var(--dsb-fs) - 3px);padding:2px 8px;border-radius:4px;border:1px solid var(--dsw-alias-border-l2, var(--dsb-bd2));opacity:.85}',
      '.dsb-note{font-size:calc(var(--dsb-fs) - 2px);line-height:1.65;opacity:.78;margin-top:4px;word-break:break-word}',
      '.dsb-acts{display:flex;gap:6px;flex:0 0 auto;align-items:center}',
      '.dsb-dot{width:auto;height:auto;border-radius:0;display:inline-block;font-weight:800;font-size:calc(var(--dsb-fs) - 1px);line-height:1}',
      '.dsb-dot.on{color:var(--dsb-ok)}.dsb-dot.off{color:var(--dsb-fg2)}',
      '.dsb-pill.off{opacity:1;color:var(--dsb-fg2)}',
      '.dsb-empty{padding:44px 18px;text-align:center;opacity:.8;font-size:var(--dsb-fs)}',
      // v2.10.3（U-02）：加载中 / 离线 / 空态不仅有不同文案，还给出可辨识的样式（加载=常规次要色，离线=错误色，空态=降权）。
      '.dsb-empty[data-state="loading"]{opacity:1;color:var(--dsb-fg2)}',
      '.dsb-empty[data-state="offline"]{opacity:1;color:var(--dsb-bad)}',
      '.dsb-empty[data-state="empty"]{opacity:.85}',
      '.dsb-err{padding:12px 18px;font-size:calc(var(--dsb-fs) - 2px);color:var(--dsb-bad);border-bottom:1px solid var(--dsw-alias-border-l1, var(--dsb-bd))}',
      '.dsb-filt{display:flex;gap:8px;padding:10px 18px;border-bottom:1px solid var(--dsw-alias-border-l1, var(--dsb-bd));flex:0 0 auto;flex-wrap:wrap}',
      '.dsb-input{flex:1 1 auto;min-width:170px;background:var(--dsb-bg1);color:var(--dsb-fg);border:1px solid var(--dsb-bd2);border-radius:6px;padding:5px 10px;font-size:calc(var(--dsb-fs) - 2px);outline:none}',
      '.dsb-input:focus{border-color:var(--dsw-alias-border-l2, var(--dsb-bd2));box-shadow:0 0 0 1px var(--dsw-alias-border-l2, var(--dsb-bd2))}',
      '.dsb-detail{margin-top:10px;padding:12px;border:1px solid var(--dsb-bd);border-radius:8px;display:flex;flex-direction:column;gap:8px;background:var(--dsb-bg1)}',
      '.dsb-kv{font-size:calc(var(--dsb-fs) - 2px);opacity:.82;word-break:break-all;line-height:1.6}',
      '.dsb-root,.dsb-root *{box-sizing:border-box}',
      '.dsb-root{color:var(--dsb-fg);background:var(--dsb-bg)}',

  '.dsb-row,.dsb-line1,.dsb-head{min-width:0}',
      // v2.10.3：桌宠的浮层在宿主 document.body 下（不在 .dsb-root 内），颜色全部变量化，
      // 浅色主题下气泡正文/次要文字与状态条都保持 >= 4.5:1 文本对比度。
      '.dsbp{--dsbp-strip-bg:#080a0d;--dsbp-strip-bd:#59636f;--dsbp-strip-fg:#ffffff;--dsbp-strip-q:#ffc94d;--dsbp-strip-r:#7cc8ff;--dsbp-strip-b:#ff7a70;--dsbp-strip-d:#6ff3a0;--dsbp-strip-x:#ff7a70;--dsbp-bubble-bg:var(--dsw-alias-bg-layer-2,#26262b);--dsbp-bubble-fg:var(--dsw-alias-label-primary,#e6e6e8);--dsbp-bubble-bd:var(--dsw-alias-border-l2,rgba(255,255,255,.18));--dsbp-bubble-shadow:0 8px 26px rgba(0,0,0,.45);position:fixed;z-index:9000;width:78px;height:104px;user-select:none;touch-action:none;cursor:grab;transition:opacity .35s ease}',
      '.dsbp[data-theme="light"]{--dsbp-strip-bg:#ffffff;--dsbp-strip-bd:#8c959f;--dsbp-strip-fg:#1f2328;--dsbp-strip-q:#633c01;--dsbp-strip-r:#0550ae;--dsbp-strip-b:#a40e26;--dsbp-strip-d:#116329;--dsbp-strip-x:#a40e26;--dsbp-bubble-bg:var(--dsw-alias-bg-layer-2,#ffffff);--dsbp-bubble-fg:var(--dsw-alias-label-primary,#1f2328);--dsbp-bubble-bd:var(--dsw-alias-border-l2,#d0d7de);--dsbp-bubble-shadow:0 8px 26px rgba(31,35,40,.18)}',
      '.dsbp.dragging{cursor:grabbing}',
      '.dsbp img{width:100%;height:100%;object-fit:contain;pointer-events:none;filter:drop-shadow(0 6px 14px rgba(0,0,0,.45))}',
      '.dsbp-ph{width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:54px}',
      '.dsbp-bubble{position:absolute;right:100%;bottom:18px;margin-right:8px;min-width:170px;max-width:250px;padding:8px 10px;border-radius:10px;border:1px solid var(--dsbp-bubble-bd);background:var(--dsbp-bubble-bg);color:var(--dsbp-bubble-fg);font-size:13px;line-height:1.6;box-shadow:var(--dsbp-bubble-shadow)}',
      '.dsbp-bubble h4{margin:0 0 4px;font-size:13px;font-weight:600}',
      '.dsbp-bubble .m{opacity:.85;font-size:12px;line-height:1.5}',
      '.dsbp-bubble .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;font-size:12px;opacity:.9}',
      '.dsbp-strip{position:absolute;left:50%;transform:translateX(-50%);bottom:-4px;display:flex;gap:6px;padding:2px 7px;border-radius:8px;background:var(--dsbp-strip-bg);border:1px solid var(--dsbp-strip-bd);color:var(--dsbp-strip-fg);white-space:nowrap;font-size:10px;font-weight:800;letter-spacing:0;box-shadow:0 3px 12px rgba(0,0,0,.35);pointer-events:none}',
      '.dsbp-strip span{color:var(--dsbp-strip-fg)}',
      '.dsbp-strip .q{color:var(--dsbp-strip-q)}.dsbp-strip .r{color:var(--dsbp-strip-r)}.dsbp-strip .b{color:var(--dsbp-strip-b)}.dsbp-strip .d{color:var(--dsbp-strip-d)}.dsbp-strip .x{color:var(--dsbp-strip-x)}',
      '.dsbp-bubble{font-size:14px;line-height:1.65}',
      '.dsbp-bubble h4{font-size:15px;font-weight:800}',
      '.dsbp-chip{display:inline-block;padding:2px 9px;border-radius:999px;font-weight:800;font-size:12px;border:1px solid}',
      '.dsbp-chip.q{background:#4a3a0f;border-color:#d8a53a;color:#ffd479}',
      '.dsbp-chip.r{background:#0d3550;border-color:#4aa3e0;color:#a8dbff}',
      '.dsbp-chip.b{background:#4a1410;border-color:#e0554a;color:#ffb8b0}',
      '.dsbp-chip.d{background:#0f3a20;border-color:#3fbf6a;color:#a5f0bf}',
      '.dsbp[data-theme="light"] .dsbp-bubble{background:var(--dsw-alias-bg-layer-2,#ffffff);color:var(--dsw-alias-label-primary,#1f2328);border-color:var(--dsw-alias-border-l2,#d0d7de);box-shadow:0 8px 26px rgba(31,35,40,.18)}',
      '.dsbp[data-theme="light"] .dsbp-chip.q{background:#fff8c5;border-color:#d4a72c;color:#633c01}',
      '.dsbp[data-theme="light"] .dsbp-chip.r{background:#ddf4ff;border-color:#54aeff;color:#0550ae}',
      '.dsbp[data-theme="light"] .dsbp-chip.b{background:#ffebe9;border-color:#ff8182;color:#a40e26}',
      '.dsbp[data-theme="light"] .dsbp-chip.d{background:#dafbe1;border-color:#4ac26b;color:#116329}',
      '.dsbp[data-theme="light"] .dsbp-bubble .m{opacity:1;color:var(--dsw-alias-label-secondary,#57606a)}',
      '.dsbp[data-theme="light"] .dsbp-bubble .row{opacity:1}',

      /* ── 视图 tab / 计数徽标 ──
         选中的 tab 以前是 disabled（全局规则把 disabled 压到 .45 透明），看起来像"点了
         没反应"的坏按钮。选中态改用蓝色底 + 左边竖条，并且不让 disabled 规则压暗它。 */
      '.dsb-btn.on{background:rgba(var(--dsb-accent-rgb),0.22);border-color:var(--dsb-accent);color:var(--dsb-fg);box-shadow:inset 3px 0 0 var(--dsb-accent)}',
      '.dsb-btn.on[disabled]{opacity:1;cursor:default}',
      '.dsb-n{display:inline-block;margin-left:6px;opacity:.78;font-weight:600;font-variant-numeric:tabular-nums}',
      '.dsb-btn.on .dsb-n{opacity:.95}',

      /* ── 清理入口（危险动作，但权重低于主操作） ── */
      '.dsb-btn.danger{border-color:rgba(var(--dsb-bad-rgb),.55);color:var(--dsb-bad)}',
      '.dsb-btn.danger:hover{background:rgba(224,85,74,0.16);border-color:#e0554a}',
      '.dsb-root[data-theme="light"] .dsb-btn.danger{color:#82071e;border-color:#a40e26}',
      '.dsb-root[data-theme="light"] .dsb-btn.danger:hover{background:rgba(164,14,38,.12);border-color:#82071e}',
      '.dsb-btn.danger[disabled]{border-color:var(--dsw-alias-border-l2, var(--dsb-bd2));color:inherit;opacity:.45}',
      '.dsb-btn.primary{border-color:var(--dsb-accent);background:rgba(var(--dsb-accent-rgb),.18);color:var(--dsb-fg)}',
      '.dsb-btn.primary:hover{background:rgba(var(--dsb-accent-rgb),.28)}',
      '.dsb-btn.warn{border-color:rgba(var(--dsb-warn-rgb),.65);color:var(--dsb-warn)}',
      '.dsb-btn.warn:hover{background:rgba(var(--dsb-warn-rgb),.16);border-color:var(--dsb-warn)}',

      /* ── 状态 tag 语义色（沿用既有 q/r/d/b 四色，色弱用户仍靠文字区分） ── */
      '.dsb-tag.st-ok{background:rgba(63,191,106,.15);border-color:#3fbf6a;color:#a5f0bf;opacity:1}',
      '.dsb-tag.st-run{background:rgba(74,163,224,.15);border-color:#4aa3e0;color:#a8dbff;opacity:1}',
      '.dsb-tag.st-q{background:rgba(216,165,58,.15);border-color:#d8a53a;color:#ffd479;opacity:1}',
      '.dsb-tag.st-bad{background:rgba(224,85,74,.15);border-color:#e0554a;color:#ffb8b0;opacity:1}',
      '.dsb-root[data-theme="light"] .dsb-tag.st-ok{background:rgba(17,99,41,.10);border-color:#116329;color:#116329}',
      '.dsb-root[data-theme="light"] .dsb-tag.st-run{background:rgba(5,80,174,.10);border-color:#0550ae;color:#0550ae}',
      '.dsb-root[data-theme="light"] .dsb-tag.st-q{background:rgba(122,79,0,.10);border-color:#7a4f00;color:#7a4f00}',
      '.dsb-root[data-theme="light"] .dsb-tag.st-bad{background:rgba(164,14,38,.10);border-color:#a40e26;color:#a40e26}',
      '.dsb-root[data-theme="light"] .dsb-note,.dsb-root[data-theme="light"] .dsb-lrow .s,.dsb-root[data-theme="light"] .dsb-empty,.dsb-root[data-theme="light"] .dsb-kv,.dsb-root[data-theme="light"] .dsb-id{opacity:1}',
      '.dsb-tag.st-off{opacity:1;color:var(--dsb-fg2)}',
      '.dsb-tag.time{font-variant-numeric:tabular-nums}',
      '.dsb-machine{font-family:ui-monospace,Consolas,monospace;opacity:.92;letter-spacing:.2px}',
      '.dsb-row.is-done .dsb-name{font-weight:500}',

      /* ── 通用模态框（清理确认；配色与派工弹窗一致） ── */
      '.dsb-modal{position:fixed;inset:0;background:rgba(0,0,0,.62);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px}',
      '.dsb-card{background:var(--dsb-bg);border:1px solid var(--dsb-bd2);border-radius:10px;padding:18px;width:560px;max-width:100%;max-height:calc(100vh - 32px);display:flex;flex-direction:column;gap:10px;color:var(--dsb-fg);box-shadow:0 18px 48px rgba(0,0,0,.55);overflow:auto}',
      // v2.8.0（FIX-05）：卡片内长串（任务 id/路径/票据）不得把卡片撑出视口。
      '.dsb-card,.dsb-card *{min-width:0}',
      '.dsb-warn,.dsb-name,.dsb-kv,.dsb-note{overflow-wrap:anywhere}',
      '.dsb-btn-sm{min-height:28px;padding:3px 8px;font-size:calc(var(--dsb-fs) - 3px)}',
      '.dsb-card h3{margin:0;font-size:calc(var(--dsb-fs) + 2px);font-weight:700;color:var(--dsb-fg)}',
      '.dsb-card p{margin:0;line-height:1.7;font-size:calc(var(--dsb-fs) - 1px);color:var(--dsb-fg2)}',
      '.dsb-card .muted{color:var(--dsb-fg2)}',
      '.dsb-warn{border-left:3px solid var(--dsb-warn);background:rgba(var(--dsb-warn-rgb),.07);border-radius:6px;padding:8px 10px;font-size:calc(var(--dsb-fs) - 2px);line-height:1.65;color:var(--dsb-warn)}',
      '.dsb-list{overflow:auto;max-height:264px;border:1px solid var(--dsb-bd2);border-radius:8px;background:var(--dsb-bg1)}',
      '.dsb-lrow{display:flex;gap:8px;align-items:baseline;padding:6px 10px;border-bottom:1px solid var(--dsb-bg2);font-size:calc(var(--dsb-fs) - 2px);color:var(--dsb-fg2)}',
      '.dsb-lrow:last-child{border-bottom:0}',
      '.dsb-lrow .i{font-family:ui-monospace,Consolas,monospace;flex:0 0 auto;color:var(--dsb-fg2)}',
      '.dsb-lrow .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsb-lrow .s{flex:0 0 auto;opacity:.8}',
      '.dsb-bar{height:6px;border-radius:3px;background:var(--dsb-bg2);overflow:hidden}',
      '.dsb-bar>i{display:block;height:100%;background:var(--dsb-accent);transition:width .2s ease}',
      '.dsb-acts.end{justify-content:flex-end}',
      '.dsb-fail{color:var(--dsb-bad)}',
      '.dsb-ok{color:var(--dsb-ok)}',
      // 「跳过」不是失败：琥珀色，跟红色失败清单明确分开
      '.dsb-skip{color:var(--dsb-warn);line-height:1.6}',
      '.dsb-trunc{margin:2px 0 8px;padding:7px 10px;border:1px solid rgba(var(--dsb-warn-rgb),.45);border-radius:6px;background:rgba(var(--dsb-warn-rgb),.07);color:var(--dsb-warn);font-size:calc(var(--dsb-fs) - 2px);line-height:1.6}',
      // v2.10.3（无障碍）：尊重系统「减少动态效果」设置，进度条/桌宠淡入淡出等全部瞬切。
      '@media (prefers-reduced-motion:reduce){.dsb-root *,.dsbp,.dsbp *{animation:none!important;transition:none!important;scroll-behavior:auto!important}}',
    ].join('\n')

    const STATUS_LABEL = {
      queued: '待办',
      claimed: '已认领',
      running: '进行中',
      stale: '超时',
      done: '完成',
      blocked: '卡住',
      failed: '失败',
      superseded: '被取代',
      cancelled: '已取消',
    }

    function ago(sec) {
      if (sec == null) return '—'
      if (sec < 60) return sec + ' 秒前'
      if (sec < 3600) return Math.round(sec / 60) + ' 分钟前'
      if (sec < 86400) return (sec / 3600).toFixed(1) + ' 小时前'
      return Math.round(sec / 86400) + ' 天前'
    }

    /* ───────────── 机器名归一（nodeId → 板子别名） ─────────────
       板子上同一台机器有三种写法：hub 的 nodeId（host-b）和板子别名
       （worker-2 / worker-1 / WORKER-1）。summary 里的 nodeMap 给出 nodeId → 别名的映射，
       剩下的大小写差异在这里抹平，保证"同一台机器只出现一个名字"。 */

    const squeezeKey = (s) => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '')

    /* v2.1.0：显示名以板子上的 machine.name（用户改的别名）为准，不再写死任何机器名。
       身份键（task.machine / remote-owners）不参与显示，只在找不到别名时兜底。 */
    /* v2.1.0：显示名以板子上的 machine.name（用户改的别名）为准，不再写死任何机器名。
       身份键（task.machine / remote-owners）不参与显示，只在找不到别名时兜底。
       v2.10.4 Issue #10：显示名映射不再用于在跑计数/身份判定（那两个只认 machineKey / m.busy），
       并修正「别名挤压到另一台机器的身份键」与空 label 造成的幽灵计数。 */
    function machineLabeler(nodeMap, machines) {
      // v2.10.3：机器名可能是 `__proto__`/`constructor`/`toString` 之类的原型键，
      // 普通对象查表会命中原型方法并返回一个对象（随后渲染层/比较器崩溃），这里统一用 null 原型表。
      const board = Object.create(null)
      const idKeys = Object.create(null)
      const list = Array.isArray(machines) ? machines : []
      for (const m of list) {
        const id = String((m && m.id) || '').trim()
        if (!id) continue
        const name = String((m && m.name) || '').trim() || String((m && m.caps && m.caps.alias) || '').trim() || id
        const k = squeezeKey(id)
        if (k) {
          board[k] = name
          idKeys[k] = true
        }
      }
      // 第二遍才登记 alias：只作显示查找，绝不覆盖已有规范 id 的键。
      for (const m of list) {
        const al = String((m && m.caps && m.caps.alias) || '').trim()
        const ak = squeezeKey(al)
        if (ak && !idKeys[ak] && !board[ak]) board[ak] = al
      }
      const src = nodeMap && typeof nodeMap === 'object' ? nodeMap : {}
      const byNode = Object.create(null)
      Object.keys(src).forEach((k) => {
        const v = src[k]
        if (!v) return
        const kk = squeezeKey(k)
        if (kk) byNode[kk] = String(v)
      })
      // 没见过的名字按"第一次看到的写法"定下来，免得同一次会话里 worker-1 / WORKER-1 两副面孔
      const seen = Object.create(null)
      return function label(value) {
        const s = String(value == null ? '' : value).trim()
        if (!s) return ''
        const k = squeezeKey(s)
        if (!k) return s
        const bm = board[k]
        if (bm) return bm
        const mapped = byNode[k]
        if (mapped) {
          const bm2 = board[squeezeKey(mapped)]
          if (bm2) return bm2
          const key = mapped.toLowerCase()
          if (!seen[key]) seen[key] = mapped
          return seen[key]
        }
        const key = s.toLowerCase()
        if (!seen[key]) seen[key] = s
        return seen[key]
      }
    }

    // v2.10.4 Issue #10：规范机器键（只认 id 小写、去实例后缀；不认 alias，防幽灵机器/重复计数）。
    function machineKeyOf(value) {
      const s = String(value == null ? '' : value).trim()
      if (!s) return ''
      return s.split(/[\\/]/)[0].trim().toLowerCase()
    }
    // 汇总当前 running/claimed 的真实归属计数：优先用服务端标注的 task.machineKey。
    function buildMachineLoads(tasks) {
      const load = Object.create(null)
      for (const t of Array.isArray(tasks) ? tasks : []) {
        if (!t || (t.status !== 'running' && t.status !== 'claimed')) continue
        const k = (typeof t.machineKey === 'string' && t.machineKey) ? t.machineKey : machineKeyOf(t.machine)
        if (k) load[k] = (load[k] || 0) + 1
      }
      return load
    }
    // 单机在跑数：优先用服务端标注的 m.busy，回落按规范键统计（不再用 mLabel 猜）。
    function machineBusyOf(tasks, m) {
      if (m && typeof m.busy === 'number' && Number.isFinite(m.busy) && typeof m.key === 'string' && m.key) return m.busy
      const key = machineKeyOf(m && (m.key || m.id))
      if (!key) return 0
      const load = buildMachineLoads(tasks)
      return load[key] || 0
    }
    function machineBusyFromLoad(load, m, fallbackId) {
      if (m && typeof m.busy === 'number' && Number.isFinite(m.busy) && typeof m.key === 'string' && m.key) return m.busy
      const key = machineKeyOf((m && (m.key || m.id)) || fallbackId)
      return key ? (load[key] || 0) : 0
    }

    const STATUS_TONE = {
      done: 'st-ok',
      running: 'st-run',
      claimed: 'st-run',
      queued: 'st-q',
      stale: 'st-q',
      blocked: 'st-bad',
      failed: 'st-bad',
      superseded: 'st-off',
      cancelled: 'st-off',
    }

    // 「清理」只碰这些历史态：running / claimed 永远不在名单里（双保险见 runCleanup）。
    const CLEANABLE = ['queued', 'stale', 'failed', 'blocked']
    const ARCHIVED = ['superseded', 'cancelled']
    const CLEAN_NOTE = 'GUI 清理：归档未完成的历史任务'

    /* ───────────── 桌宠状态（把工作区 pet 的判据搬到面板里） ─────────────
       桌宠是 C# 独立窗口（HWND 嵌不进网页），这里走方案 B：
       同一套判据 + 同一张立绘，在面板顶部重画一张状态卡。 */

    function petState(data, machines, counts) {
      if (!data || data.ok === false) {
        return {
          mood: 'down',
          head: '连不上调度台',
          detail: (data && data.error) || '检查 board_server.py 是否在跑',
        }
      }
      const off = machines.filter((m) => !m.online)
      if (counts.bad > 0) {
        return { mood: 'alert', head: '有 ' + counts.bad + ' 条被打回', detail: '去看看原因，别让它烂在板上' }
      }
      if (counts.running > 0) {
        const busy = machines.filter((m) => m.current).map((m) => petMachineText(m.id)).filter(Boolean)
        return { mood: 'busy', head: counts.running + ' 条在跑', detail: busy.length ? '忙：' + busy.join('、') : '正在干活…' }
      }
      if (counts.queued > 0) {
        return { mood: 'todo', head: counts.queued + ' 条等人认领', detail: '挑一条开工？' }
      }
      if (off.length) {
        return { mood: 'warn', head: off.length + ' 台没报到', detail: off.map((m) => petMachineText(m.id)).filter(Boolean).join('、') || '有机器离线' }
      }
      return {
        mood: 'idle',
        head: '一切正常',
        detail: data.updatedAgeSec != null ? '板子更新于 ' + ago(data.updatedAgeSec) : '板子在线',
      }
    }
    // v2.10.3：桌宠气泡/状态条直接读 /summary 原始回包（不经过 Panel 的 normalizeSummaryPayload），
    // 计数与机器 id 同样要按标量兜底，坏数据只显示 0/空串，不能把对象拼进文本或让定时器抛错。
    function petCount(data, key) {
      const c = data && data.counts && typeof data.counts === 'object' && !Array.isArray(data.counts) ? data.counts[key] : 0
      const n = Number(c)
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
    }
    function petCounts(data) {
      return { queued: petCount(data, 'queued'), running: petCount(data, 'running'), done: petCount(data, 'done'), bad: petCount(data, 'bad'), stale: petCount(data, 'stale') }
    }
    function petMachineText(v) {
      if (typeof v === 'string') return v
      if (typeof v === 'number' || typeof v === 'boolean') return String(v)
      return ''
    }

    // v1.3.7（安全 F1）：插件路由现在要求写操作带自定义头 —— 浏览器对跨站请求
    // 加不了自定义头（preflight 会先被拒），这是挡 CSRF 的那道闸门。
    // FIX-01（2.8.24，P1）：若宿主在页面注入了每进程会话令牌，则写请求一并带上。
    const UI_HEADERS = { 'x-dsh-team-ui': '1' }
    try {
      const injectedSession = typeof window !== 'undefined'
        && (window.__DSH_UI_SESSION__ || window.__dsbUiSession)
      if (injectedSession) UI_HEADERS['x-board-ui-session'] = String(injectedSession)
    } catch { /* 无 DOM 的 smoke 环境 */ }
    // R-01（2.8.24）：宿主未注入全局时，向本机 /session 端点（仅 loopback、GET）取每进程令牌，
    // 供后续写请求携带；保存 Promise 供写请求 await，避免首屏令牌尚未就绪就发 POST 撞 403。
    let sessionReady = Promise.resolve()
    function refreshUiSession() {
      if (typeof fetch !== 'function') return Promise.resolve()
      try {
        sessionReady = fetch(API + '/session', { cache: 'no-store', credentials: 'same-origin' })
          .then((r) => r.json())
          .then((d) => { if (d && d.token) UI_HEADERS['x-board-ui-session'] = String(d.token) })
          .catch(() => {})
      } catch {
        sessionReady = Promise.resolve()
      }
      return sessionReady
    }
    // v2.10.0（外审 P1-01）：面板卸载时清掉令牌与就绪 Promise，重挂时由 apply 重新获取。
    function resetUiSession() {
      delete UI_HEADERS['x-board-ui-session']
      sessionReady = Promise.resolve()
    }
    if (!UI_HEADERS['x-board-ui-session'] && typeof fetch === 'function') {
      refreshUiSession()
    }

    async function getJson(path, init) {
      const opts = Object.assign({ cache: 'no-store', credentials: 'same-origin' }, init || {})
      const method = String(opts.method || 'GET').toUpperCase()
      const isWrite = method !== 'GET' && method !== 'HEAD'
      if (isWrite) {
        if (!UI_HEADERS['x-board-ui-session']) await sessionReady
        // UI_HEADERS 放最后：防止调用方预先快照的旧 x-board-ui-session 覆盖最新令牌。
        opts.headers = Object.assign({ 'content-type': 'application/json' }, opts.headers || {}, UI_HEADERS)
      }
      let res = await fetch(path, opts)
      let text = await res.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = { ok: false, error: '返回不是 JSON：' + text.slice(0, 120) }
      }
      if (isWrite && res.status === 403 && data && data.why === 'session') {
        await refreshUiSession()
        if (UI_HEADERS['x-board-ui-session']) {
          opts.headers = Object.assign({ 'content-type': 'application/json' }, (init && init.headers) || {}, UI_HEADERS)
          res = await fetch(path, opts)
          text = await res.text()
          try {
            data = text ? JSON.parse(text) : null
          } catch {
            data = { ok: false, error: '返回不是 JSON：' + text.slice(0, 120) }
          }
        }
      }
      return data || { ok: false, error: 'HTTP ' + res.status }
    }

    /* ---------- v2.7.4（UI-1/UI-2）：评估卡四态 + 服务端写盘失败的本机兜底 ----------
     * 故障 A（2.7.3 挂死）：runAssess 裸 fetch 无超时（client.js:839），服务端 assess 卡住
     *   （index.js:1013 assess() → reportCaps({force:true})）⇒ assessing 永久 true，永久转圈。
     * 故障 B（2.7.3 反复重评）：评估成功与否只记在服务端磁盘；saveIdentity 写盘失败只 trace
     *   （index.js:817-827，825-826 行）⇒ identityState().needsAssessment = !same 恒 true
     *   （index.js:829-837）。面板重挂（切「对话」再回来）重新拉 /identity 就被拉回引导卡。
     *   客户端不能改服务端 ⇒ 在本机建第二事实源（localStorage）做降级。 */

    // v2.7.4（主控修订 MC-2）：超时从 8s 放宽到 15s —— 本机探测含 CPU/磁盘/GPU/PowerShell
    // 冷启动，实测慢机可到 8–12s；8s 会误杀「慢但成功」的响应（复核反证 2/P2）。
    const ASSESS_TIMEOUT_MS = 15000
    // v2.7.4（主控修订 MC-1）：本机兜底记录要过期时间 —— 否则服务端写盘长期失败时，
    // 客户端会永久压住服务端真实 needsAssessment（换硬件/环境变了也不再重评，复核反证 1/P1）。
    const ASSESS_DONE_TTL_MS = 7 * 24 * 60 * 60 * 1000
    const ASSESS_DONE_KEY = 'dsh-assess-done-v1'
    const ASSESS_DEGRADE_NOTIFIED_KEY = 'dsh-assess-degrade-notified-v1'
    // v2.9.9（P2-4）：评估请求的 AbortController / 取消标记 / 超时 timer 已改为 Panel 实例级 useRef
    // （见 runAssess 内的 assessAbortRef / assessCancelRef / assessTimerRef），不再使用模块级共享变量。

    function lsGet(key) {
      try {
        return window.localStorage.getItem(key)
      } catch (e) {
        return null
      }
    }
    function lsSet(key, val) {
      try {
        window.localStorage.setItem(key, val)
        return true
      } catch (e) {
        return false
      }
    }
    function lsDel(key) {
      try {
        window.localStorage.removeItem(key)
      } catch (e) {
        /* 无 localStorage 时兜底不可用，退化为 2.7.3 原行为 */
      }
    }
    // v2.7.4（MC-1）：能力摘要 —— 用来判断「同一台机器的硬件/环境有没有变」。
    // 只做轻量散列，不落任何敏感字段；caps 变了视为兜底记录失效，强制重新评估。
    function capsDigest(caps) {
      if (!caps || typeof caps !== 'object') return ''
      let s = ''
      try {
        s = JSON.stringify(caps)
      } catch (e) {
        return ''
      }
      let h = 5381
      for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
      return h.toString(16)
    }
    // 读本机评估兜底记录；machine 不匹配（换机/改名）时视为不存在
    // v2.7.4（MC-1）：加 TTL（默认 7 天）与 caps 摘要比对 —— 过期或硬件变了都视为不存在，
    // 避免「服务端写盘一直失败 ⇒ 客户端永久压住 needsAssessment」。
    function readLocalAssess(machine, digest) {
      const raw = lsGet(ASSESS_DONE_KEY)
      if (!raw) return null
      try {
        const rec = JSON.parse(raw)
        if (!rec || !(rec.assessedAt > 0)) return null
        if (String(rec.machine) !== String(machine)) return null
        if (Date.now() - rec.assessedAt > ASSESS_DONE_TTL_MS) return null
        if (rec.capsDigest && digest && rec.capsDigest !== digest) return null
        return rec
      } catch (e) {
        /* 坏 JSON 同样视为不存在 */
      }
      return null
    }

    /* ---------- in-page draggable pet (plain DOM, no slot) ---------- */

    function mountPet() {
      if (typeof document === 'undefined' || typeof window === 'undefined') return null
      const POS_KEY = 'dsh-board-pet-pos'
      const HID_KEY = 'dsh-board-pet-hidden-v2'
      const COL_KEY = 'dsh-board-pet-collapsed'
      const SIZES = [[96, 128], [134, 180], [176, 236]]
      let sizeIdx = 1
      try {
        const rawSize = localStorage.getItem('dsh-board-pet-size')
        if (rawSize !== null) sizeIdx = Math.max(0, Math.min(2, parseInt(rawSize, 10) || 0))
      } catch { sizeIdx = 1 }
      let W = SIZES[sizeIdx][0]
      let H = SIZES[sizeIdx][1]
      const GAP = 12
      let hidden = false
      try { hidden = localStorage.getItem(HID_KEY) === '1' } catch { hidden = false }
      let collapsed = false
      try { collapsed = localStorage.getItem(COL_KEY) === '1' } catch { collapsed = false }

      try {
        const stale = document.querySelectorAll('#dsb-pet-root, .dsbp, img[src*="/api/board/ui/pet.png"]')
        for (let i = 0; i < stale.length; i++) {
          const n = stale[i]
          const t = (n.closest && n.closest('.dsbp')) || n
          if (t && t.parentNode) t.parentNode.removeChild(t)
        }
      } catch { /* ignore */ }
      const el = document.createElement('div')
      el.id = 'dsb-pet-root'
      el.className = 'dsbp'
      el.style.position = 'fixed'
      el.style.width = W + 'px'
      el.style.height = H + 'px'
      el.style.zIndex = '9000'
      el.style.userSelect = 'none'
      el.style.touchAction = 'none'
      el.style.cursor = 'grab'
      el.title = '\u5927\u80a5\u9c7c\uff1a\u62d6\u52a8\u6362\u4f4d\u7f6e\uff0c\u70b9\u4e00\u4e0b\u770b\u72b6\u6001\uff0c\u53f3\u952e\u6536\u8d77/\u5c55\u5f00'
      el.setAttribute('role', 'button')
      el.tabIndex = 0
      el.setAttribute('aria-label', '\u5927\u80a5\u9c7c\u684c\u5ba0\uff1a\u56de\u8f66\u6216\u7a7a\u683c\u5207\u6362\u72b6\u6001\u6c14\u6ce1\uff0cEsc \u6536\u8d77')
      function resolvePetTheme() {
        try {
          const saved = localStorage.getItem('dsh-board-theme')
          if (saved === 'light' || saved === 'dark') return saved
          if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) return 'light'
        } catch { /* ignore */ }
        return 'dark'
      }
      el.setAttribute('data-theme', resolvePetTheme())
      function onThemeChange(ev) {
        const next = (ev && ev.detail && (ev.detail === 'light' || ev.detail === 'dark')) ? ev.detail : resolvePetTheme()
        el.setAttribute('data-theme', next)
      }
      window.addEventListener('dsh-board-theme-change', onThemeChange)
      function onKeyDown(ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault()
          try {
            if (collapsed) applyCollapsed(false)
            else if (typeof showBubble === 'function') showBubble(bubble.style.display === 'none')
          } catch { /* ignore */ }
        } else if (ev.key === 'Escape') {
          try { if (typeof showBubble === 'function') showBubble(false) } catch { /* ignore */ }
        }
      }
      el.addEventListener('keydown', onKeyDown)
      const img = document.createElement('img')
      img.src = API + '/pet.png'
      img.alt = '\u5927\u80a5\u9c7c'
      img.style.width = '100%'
      img.style.height = '100%'
      img.style.objectFit = 'contain'
      img.style.display = 'block'
      img.style.pointerEvents = 'none'
      img.draggable = false
      const ph = document.createElement('div')
      ph.className = 'dsbp-ph'
      ph.textContent = '\u{1F41F}'
      ph.style.display = 'none'
      img.addEventListener('error', function () {
        img.style.display = 'none'
        ph.style.display = 'flex'
      })
      el.appendChild(img)
      el.appendChild(ph)

      const bubble = document.createElement('div')
      bubble.className = 'dsbp-bubble'
      bubble.style.position = 'absolute'
      bubble.style.zIndex = '2'
      bubble.style.right = '100%'
      bubble.style.bottom = '18px'
      bubble.style.marginRight = '8px'
      bubble.style.minWidth = '170px'
      bubble.style.maxWidth = '250px'
      bubble.style.padding = '8px 10px'
      bubble.style.borderRadius = '10px'
      bubble.style.fontSize = '14px'
      bubble.style.lineHeight = '1.6'
      bubble.style.whiteSpace = 'normal'
      bubble.style.display = 'none'
      el.appendChild(bubble)

      function clampX(v) { return Math.max(-W * 0.4, Math.min(v, window.innerWidth - W * 0.6)) }
      function clampY(v) { return Math.max(0, Math.min(v, window.innerHeight - H * 0.5)) }

      let pos = { left: window.innerWidth - W - 18, top: window.innerHeight - H - 18 }
      try {
        const raw = localStorage.getItem(POS_KEY)
        if (raw) {
          const o = JSON.parse(raw)
          if (o && typeof o.left === 'number' && typeof o.top === 'number') pos = { left: o.left, top: o.top }
        }
      } catch { /* keep default */ }
      el.style.left = clampX(pos.left) + 'px'
      el.style.top = clampY(pos.top) + 'px'
      el.style.display = hidden ? 'none' : 'block'
      el.style.opacity = '0'
      document.body.appendChild(el)
      requestAnimationFrame(function () { el.style.opacity = '1' })

      function save() {
        try { localStorage.setItem(POS_KEY, JSON.stringify({ left: parseInt(el.style.left, 10) || 0, top: parseInt(el.style.top, 10) || 0 })) } catch { /* ignore */ }
      }
      function setHidden(v) {
        hidden = v
        el.style.display = v ? 'none' : 'block'
        try { localStorage.setItem(HID_KEY, v ? '1' : '0') } catch { /* ignore */ }
        if (v) showBubble(false)
        else updateStrip()
      }

      const strip = document.createElement('div')
      strip.className = 'dsbp-strip'
      strip.style.position = 'absolute'
      strip.style.zIndex = '2'
      strip.style.left = '50%'
      strip.style.transform = 'translateX(-50%)'
      strip.style.bottom = '-4px'
      strip.style.display = 'flex'
      strip.style.gap = '6px'
      strip.style.padding = '2px 7px'
      strip.style.borderRadius = '8px'
      strip.style.fontSize = '12px'
      strip.style.fontWeight = '800'
      strip.style.whiteSpace = 'nowrap'
      strip.style.pointerEvents = 'none'
      strip.style.display = 'none'
      el.appendChild(strip)

      function paintStrip(data) {
        const counts = petCounts(data)
        const machines = (Array.isArray(data && data.machines) ? data.machines : []).filter(function (m) { return m && typeof m === 'object' })
        const off = machines.filter(function (m) { return !m.online })
        strip.textContent = ''
        const parts = [
          ['\u5f85\u529e', counts.queued, 'q'],
          ['\u8fdb\u884c', counts.running, 'r'],
          ['\u6253\u56de', counts.bad, 'b'],
        ]
        parts.forEach(function (it) {
          const sp = document.createElement('span')
          sp.className = it[2]
          sp.textContent = it[0] + ' ' + it[1]
          strip.appendChild(sp)
        })
        if (off.length) {
          const sp = document.createElement('span')
          sp.className = 'x'
          sp.textContent = '\u79bb\u7ebf ' + off.length
          strip.appendChild(sp)
        }
        if (!collapsed) strip.style.display = 'flex'
      }
      async function updateStrip() {
        if (hidden || collapsed || (typeof document !== 'undefined' && document.hidden)) return
        try { paintStrip(await getJson(API + '/summary')) } catch { /* ignore */ }
      }
      let poll = null
      let stripTimer = null
      let petDisposed = false
      async function refreshBubble() {
        if (petDisposed || (typeof document !== 'undefined' && document.hidden)) return
        bubble.textContent = '\u67e5\u8be2\u4e2d\u2026'
        let data = null
        try {
          data = await getJson(API + '/summary')
        } catch (e) {
          if (petDisposed || bubble.style.display === 'none') return
          bubble.textContent = '\u67e5\u8be2\u5931\u8d25\uff1a' + String((e && e.message) || e)
          return
        }
        if (petDisposed || bubble.style.display === 'none') return
        const counts = petCounts(data)
        const machines = (Array.isArray(data && data.machines) ? data.machines : []).filter(function (m) { return m && typeof m === 'object' })
        const pet = petState(data, machines, counts)
        bubble.textContent = ''
        const h4 = document.createElement('h4')
        h4.textContent = pet.head
        const m1 = document.createElement('div')
        m1.className = 'm'
        m1.textContent = pet.detail
        const row = document.createElement('div')
        row.className = 'row'
        const bits = [
          ['\u5f85\u529e ', counts.queued, 'q'],
          ['\u8fdb\u884c ', counts.running, 'r'],
          ['\u6253\u56de ', counts.bad, 'b'],
          ['\u5b8c\u6210 ', counts.done, 'd'],
        ]
        bits.forEach(function (it) {
          const sp = document.createElement('span')
          sp.className = 'dsbp-chip ' + it[2]
          sp.textContent = it[0] + it[1]
          sp.style.display = 'inline-block'
          sp.style.padding = '2px 9px'
          sp.style.borderRadius = '999px'
          sp.style.fontWeight = '800'
          sp.style.fontSize = '12px'
          row.appendChild(sp)
        })
        bubble.appendChild(h4)
        bubble.appendChild(m1)
        bubble.appendChild(row)
        if (data && data.updatedAgeSec != null) {
          const m2 = document.createElement('div')
          m2.className = 'm'
          m2.textContent = '\u677f\u5b50\u66f4\u65b0\u4e8e ' + ago(data.updatedAgeSec)
          bubble.appendChild(m2)
        }
      }
      function showBubble(on) {
        bubble.style.display = on ? 'block' : 'none'
        if (on) {
          const curLeft = parseInt(el.style.left, 10) || 0
          if (curLeft < 270) {
            bubble.style.right = 'auto'
            bubble.style.left = '100%'
            bubble.style.marginRight = '0'
            bubble.style.marginLeft = '8px'
          } else {
            bubble.style.left = 'auto'
            bubble.style.right = '100%'
            bubble.style.marginLeft = '0'
            bubble.style.marginRight = '8px'
          }
          refreshBubble()
          if (!poll) poll = setInterval(refreshBubble, 15000)
        } else if (poll) {
          clearInterval(poll)
          poll = null
        }
      }

      function applySize(idx) {
        sizeIdx = Math.max(0, Math.min(2, idx))
        W = SIZES[sizeIdx][0]
        H = SIZES[sizeIdx][1]
        try { localStorage.setItem('dsh-board-pet-size', String(sizeIdx)) } catch { /* ignore */ }
        if (!collapsed) {
          el.style.width = W + 'px'
          el.style.height = H + 'px'
          el.style.left = clampX(parseInt(el.style.left, 10) || 0) + 'px'
          el.style.top = clampY(parseInt(el.style.top, 10) || 0) + 'px'
        }
      }

      let dragging = false
      let moved = 0
      let sx = 0
      let sy = 0
      let ox = 0
      let oy = 0
      function onDown(ev) {
        if (ev.button !== 0) return
        dragging = true
        moved = 0
        sx = ev.clientX
        sy = ev.clientY
        ox = parseInt(el.style.left, 10) || 0
        oy = parseInt(el.style.top, 10) || 0
        el.classList.add('dragging')
        try { el.setPointerCapture(ev.pointerId) } catch { /* ignore */ }
        ev.preventDefault()
      }
      function onMove(ev) {
        if (!dragging) return
        const dx = ev.clientX - sx
        const dy = ev.clientY - sy
        moved = Math.max(moved, Math.abs(dx) + Math.abs(dy))
        el.style.left = clampX(ox + dx) + 'px'
        el.style.top = clampY(oy + dy) + 'px'
      }
      function onUp(ev) {
        if (!dragging) return
        dragging = false
        el.classList.remove('dragging')
        try { el.releasePointerCapture(ev.pointerId) } catch { /* ignore */ }
        if (moved < 6) {
          if (collapsed) applyCollapsed(false)
          else showBubble(bubble.style.display === 'none')
        } else save()
      }
      function applyCollapsed(v) {
        collapsed = !!v
        try { localStorage.setItem(COL_KEY, collapsed ? '1' : '0') } catch { /* ignore */ }
        if (collapsed) {
          el.style.width = '26px'
          el.style.height = '34px'
          el.style.opacity = '0.75'
          strip.style.display = 'none'
          showBubble(false)
        } else {
          el.style.width = W + 'px'
          el.style.height = H + 'px'
          el.style.opacity = '1'
          strip.style.display = 'flex'
          el.style.left = clampX(parseInt(el.style.left, 10) || 0) + 'px'
          el.style.top = clampY(parseInt(el.style.top, 10) || 0) + 'px'
          updateStrip()
        }
      }
      function onCtx(ev) {
        ev.preventDefault()
        applyCollapsed(!collapsed)
      }
      function onResize() {
        el.style.left = clampX(parseInt(el.style.left, 10) || 0) + 'px'
        el.style.top = clampY(parseInt(el.style.top, 10) || 0) + 'px'
      }
      function onToggle() { setHidden(!hidden) }

      function onEnter() {
        el.style.outline = '1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,.65))'
        el.style.outlineOffset = '2px'
        el.style.cursor = 'grab'
      }
      function onLeave() {
        el.style.outline = 'none'
      }
      function onDbl() { applySize((sizeIdx + 1) % 3) }

      el.addEventListener('pointerdown', onDown)
      el.addEventListener('mouseenter', onEnter)
      el.addEventListener('mouseleave', onLeave)
      el.addEventListener('dblclick', onDbl)
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      el.addEventListener('contextmenu', onCtx)
      window.addEventListener('resize', onResize)
      window.addEventListener('dsh-board-pet-toggle', onToggle)

      updateStrip()
      stripTimer = setInterval(updateStrip, 12000)
      applyCollapsed(collapsed)

      return {
        toggle: onToggle,
        dispose: function () {
          petDisposed = true
          if (poll) clearInterval(poll)
          if (stripTimer) clearInterval(stripTimer)
          el.removeEventListener('keydown', onKeyDown)
          el.removeEventListener('pointerdown', onDown)
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          el.removeEventListener('contextmenu', onCtx)
          el.removeEventListener('mouseenter', onEnter)
          el.removeEventListener('mouseleave', onLeave)
          el.removeEventListener('dblclick', onDbl)
          window.removeEventListener('resize', onResize)
          window.removeEventListener('dsh-board-pet-toggle', onToggle)
          window.removeEventListener('dsh-board-theme-change', onThemeChange)
          if (el.parentNode) el.parentNode.removeChild(el)
        },
      }
    }

    /* ───────────── 侧栏图标 ───────────── */

    function Icon() {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 },
        h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2 }),
        h('path', { d: 'M1.5 6h13' }),
        h('path', { d: 'M6 6v7.5' }),
        h('path', { d: 'M2.5 9.2h3' }),
        h('path', { d: 'M9 9.2h3.6' }),
      )
    }

    /* ───────────── 主面板 ───────────── */

    function Panel() {
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      // 与 error 分开记：降级提示（数据格式异常但已归一化渲染）不是离线，不能把空态/样式误标成 offline
      const [degraded, setDegraded] = React.useState(false)
      const [busy, setBusy] = React.useState('')
      const [filter, setFilter] = React.useState('active')
      const [tick, setTick] = React.useState(0)
      // 字号三档：读和写必须是同一组值，否则刷新后回档到 16（复核 #20）。
      const cycles = [16, 18, 20]
      const [fs, setFs] = React.useState(function () {
        try {
          const v = parseInt(localStorage.getItem('dsh-board-fs') || '', 10)
          if (cycles.indexOf(v) >= 0) return v
        } catch {}
        return 16
      })
  // __R3_MERGE_UI__ 省一行开关（默认开）
  const [mergeOnState, setMergeOnState] = React.useState(function () {
    try { return localStorage.getItem('dsh-board-merge-entry') !== '0' } catch (e) { return true }
  })
  const [petVisible, setPetVisible] = React.useState(function () {
    try { return localStorage.getItem('dsh-board-pet-hidden-v2') !== '1' } catch (e) { return true }
  })
      const [theme, setTheme] = React.useState(function () {
        try {
          const saved = localStorage.getItem('dsh-board-theme')
          if (saved === 'light' || saved === 'dark') return saved
          if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) return 'light'
        } catch (e) { /* ignore */ }
        return 'dark'
      })
      const toggleTheme = () => {
        setTheme((prev) => {
          const next = prev === 'light' ? 'dark' : 'light'
          try { localStorage.setItem('dsh-board-theme', next) } catch (e) { /* 忽略 */ }
          try { window.dispatchEvent(new CustomEvent('dsh-board-theme-change', { detail: next })) } catch (e) { /* 忽略 */ }
          return next
        })
      }
      const bump = () => {
        const i = cycles.indexOf(fs) < 0 ? 0 : cycles.indexOf(fs)
        const next = cycles[(i + 1) % cycles.length]
        setFs(next)
        try { localStorage.setItem('dsh-board-fs', String(next)) } catch {}
      }
      const [q, setQ] = React.useState('')
      const [openId, setOpenId] = React.useState('')
      const [artText, setArtText] = React.useState('')
      const [noteText, setNoteText] = React.useState('')
      const [actErr, setActErr] = React.useState('')
      const [visibleLimit, setVisibleLimit] = React.useState(100)
      // __R3_TEAM__ 远程同事（同页）
      const [goal, setGoal] = React.useState('')
      const [pick, setPick] = React.useState('')
  // v2.7.5（GLM 可用性 S1/S2）：记住选中的机器是否离线，确认按钮据此禁用
  const [pickOff, setPickOff] = React.useState(false)
      // v2.1.0：派工前选模型（空 = 跟随副机默认）
      const [model, setModel] = React.useState('')
      // v2.6.27（盘古审计 P0）：维护通道的 mode 与票据。
      // 旧版只有 window.__dsbTaskMode 的读取点、没有任何写入点 ⇒ mode=maint 在面板上不可达；
      // 票据也没有入口 —— 写动词等于只能靠 API 手搓。
      const [taskMode, setTaskMode] = React.useState('agent')
      const [ticket, setTicket] = React.useState('')
      // v2.6.29（U-3）：维护派工 dryRun 预览的结果与忙碌态。
      const [diffBusy, setDiffBusy] = React.useState(false)
      const [diffRes, setDiffRes] = React.useState(null)
      // v2.7.25（B-4）：写通道第一次使用要先在副机信任主控公钥，但面板上没有任何入口
      // 能拿到那串公钥（只有 /api/board/ui/maint-key 路由）。这里给一个按钮 + 兜底文本框。
      const [maintKeyState, setMaintKeyState] = React.useState({ busy: false, text: '', fp: '', copied: false, error: '' })
      const copyMaintKey = async () => {
        setMaintKeyState({ busy: true, text: '', fp: '', copied: false, error: '' })
        try {
          const r = await getJson(API + '/maint-key')
          if (!panelAliveRef.current) return
          const pk = String((r && r.publicKey) || '')
          if (!pk) throw new Error(String((r && (r.message || r.error)) || '宿主没有返回公钥'))
          let copied = false
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(pk)
              copied = true
            }
          } catch { /* 非 https / 无权限：退回显示文本框，让用户手动复制 */ }
          if (!panelAliveRef.current) return
          setMaintKeyState({ busy: false, text: pk, fp: String((r && r.fingerprint) || ''), copied, error: '' })
        } catch (e) {
          if (!panelAliveRef.current) return
          setMaintKeyState({ busy: false, text: '', fp: '', copied: false, error: String((e && e.message) || e) })
        }
      }
      // v2.1.0：本机显示名（身份 machine 不变）
      const [renaming, setRenaming] = React.useState(false)
      const [aliasDraft, setAliasDraft] = React.useState('')
      // v2.10.3（UI 合并版）：旧版在这里监听 data/pick/model，机器清单变化、轮询刷新或切机器时
      // 静默 setModel('')，重连或切机器回来后用户已选好的模型被清空。现在保留选择，由派工弹窗内
      // 的「所选模型在当前目标可用性」提示（#dsb-model-warn）显式告知，不静默清空也不藏起失效选择。
      const [netErr, setNetErr] = React.useState('')
      const [ident, setIdent] = React.useState(null)
      // v2.7.4（UI-1）：评估卡四态 —— 原 assessing 布尔只有「转圈/不转圈」，没有超时与失败出口
      const [assessPhase, setAssessPhase] = React.useState('idle')
      const [assessErr, setAssessErr] = React.useState('')
      // v2.7.4（UI-2）：「稍后」按机器记一轮；否则 15s 轮询把 needsAssessment 翻回来又弹卡（原有缺陷顺带修）
      const [assessLater, setAssessLater] = React.useState('')
      const [notice, setNotice] = React.useState('')
      // v1.4.0：自检结果（配置/token/板子/hub/worker/调度器/版本），红条数据源
      const [doctor, setDoctor] = React.useState(null)
      // v2.10.6（TODO-2104-07）：版本徽标「重新自检」的本地反馈状态。
      // phase: idle | pending | ok | offline | fail；selfCheckPendingRef 为在途请求序号（0=无在途），
      // 仅与本次自检对应的 effect 响应序号一致时才落结果，旧/错序响应不得覆盖新状态。
      const [selfCheck, setSelfCheck] = React.useState({ phase: 'idle', text: '', detail: '' })
      const selfCheckSeqRef = React.useRef(0)
      const selfCheckPendingRef = React.useRef(0)
      // v2.7.5（U1）：自检报警横幅收缩开关 —— 笔记本小屏上报警条常驻太多行，挡住任务列表。
      // 默认展开（不丢报警）；用户收一次即记住（localStorage 键 dsh-doctor-collapsed-v1，'1'=收缩）。
      // 仅 doctorOffline（自检不可用：doctor.ok===false 且无 version）强制展开，不受折叠记忆影响；
      // 自检可达但含 error 级检查项（有 version 且 ok===false）仍允许收起。
      const [doctorOpen, setDoctorOpen] = React.useState(function () {
        try {
          const v = window.localStorage.getItem('dsh-doctor-collapsed-v1')
          if (v === '1') return false
          if (v === '0') return true
          // v2.8.0（FIX-05 5.2）：小屏（<900）默认收起报警条，把首屏让给任务列表；
          // doctorOffline（自检不可用）时渲染层仍强制展开（见下方 doctorIssues 条件）。
          // 拿不到 innerWidth（旧宿主/测试桩）按桌面处理，保持「默认展开」的旧语义。
          const w = Number(window.innerWidth) || 0
          return w === 0 || w >= 900
        } catch (e) {
          return true
        }
      })
      const toggleDoctor = function () {
        setDoctorOpen(function (v) {
          try {
            window.localStorage.setItem('dsh-doctor-collapsed-v1', v ? '1' : '0')
          } catch (e) {
            /* 记不住就不记忆，本会话内功能仍可用 */
          }
          return !v
        })
      }
      // v2.2.0：评估卡收起来、卡片改名/移除、任务详情复制
      const [assessHidden, setAssessHidden] = React.useState(false)
      // v2.7.4（MC-4）：评估结果里的 caps 单独留一份 —— ident 还没刷新回来时能力条仍有数据可渲染
      const [assessCaps, setAssessCaps] = React.useState(null)
      const [cardRenameId, setCardRenameId] = React.useState('')
      const [cardRenameDraft, setCardRenameDraft] = React.useState('')
      const [capsProbe, setCapsProbe] = React.useState(null)
      const [capsBusy, setCapsBusy] = React.useState('')
      const [capsShowAll, setCapsShowAll] = React.useState(false)
  const [machinesCollapsed, setMachinesCollapsed] = React.useState(function () {
    try {
      const v = window.localStorage.getItem('dsh-board-machines-collapsed')
      if (v === '1') return true
      if (v === '0') return false
      return window.innerWidth < 1100
    } catch (e) { return false }
  })
  const [machineDetail, setMachineDetail] = React.useState(null)
      // v2.6.29（U-4）：本机 worker 状态小卡（enabled=false 时整卡不渲染）。
      const [workerStat, setWorkerStat] = React.useState(null)
      const [workerBusy, setWorkerBusy] = React.useState('')
      const [workerErr, setWorkerErr] = React.useState('')

      // v2.5.0：能力探测独立入口（与机器卡的能力卡配置分开）
      const [wlOpen, setWlOpen] = React.useState(false)
      const [wlCatalog, setWlCatalog] = React.useState([])
      const [wlSel, setWlSel] = React.useState({})
      const [wlRun, setWlRun] = React.useState({ busy: false, current: '', done: {} })
      const [wlNote, setWlNote] = React.useState('')
      // v2.5.3：可选压测（默认不做；老硬件由用户自己决定）。
      const [stressOpen, setStressOpen] = React.useState(false)
      const [stressMode, setStressMode] = React.useState('quick')
      const [stressBusy, setStressBusy] = React.useState('')
      const [stressRes, setStressRes] = React.useState(null)
  const stressActive = !!stressBusy || !!(stressRes && String(stressRes.error || '').indexOf('已有压测在跑') === 0)
      // 标签输入草稿：输入过程中不归一，失焦/保存时才拆词，避免逗号空格被受控回写吞掉。
      const [tagDraft, setTagDraft] = React.useState({})
      const [capsBase, setCapsBase] = React.useState('')
      const [cardBusy, setCardBusy] = React.useState({})
        const [nodeBusy, setNodeBusy] = React.useState({})
        const nodeLock = React.useRef({})
        const [approvalBusy, setApprovalBusy] = React.useState({})
        const approvalLock = React.useRef({})
        // v2.7.25：重启后台复查的轮询代次 —— 同机重复派工时旧轮询必须停。
        const nodePollGen = React.useRef({})
        const [nodeMsg, setNodeMsg] = React.useState({})
      // __CLEAN__ 清理未完成历史任务（归档为 superseded）
      const [cleanOpen, setCleanOpen] = React.useState(false)
      const [cleanBusy, setCleanBusy] = React.useState(false)
      const [cleanNote, setCleanNote] = React.useState('')
      const [cleanProg, setCleanProg] = React.useState({ i: 0, n: 0 })
      const [cleanRes, setCleanRes] = React.useState(null)
      // 打开弹窗时重新拉的 summary：避免用 30 秒前的快照算条数，也给"被认领"判断提供最新状态
      const [cleanSnap, setCleanSnap] = React.useState(null)
      const [cleanLoading, setCleanLoading] = React.useState(false)
      // v2.8.28：手机扫码配对弹窗状态
      const [pairOpen, setPairOpen] = React.useState(false)
      const [updateGuideOpen, setUpdateGuideOpen] = React.useState(false)
      const [updateCopyNotice, setUpdateCopyNotice] = React.useState('')
      const [pairRole, setPairRole] = React.useState('operator')
      const [pairLanIp, setPairLanIp] = React.useState('')
      const [pairBusy, setPairBusy] = React.useState(false)
      const [pairErr, setPairErr] = React.useState('')
      const [pairData, setPairData] = React.useState(null)
      const [pairNowSec, setPairNowSec] = React.useState(() => Math.floor(Date.now() / 1000))
      const [pairNotice, setPairNotice] = React.useState('')
      const pairSeqRef = React.useRef(0)
      // v2.9.2（R2）：当前二维码实际使用的局域网 IP —— 复用判断与 role 一起比较，
      // 不再依赖「调用参数是不是 undefined」（2.9.1 的复用分支因此永远不可达）。
      const pairIpRef = React.useRef('')
      // 关弹窗会清 UI 上的 pairData（UI-09），但有效码仍要能在「关掉再打开」时复用；
      // 这里单独留一份最近成功签发的快照，避免重开 5 次耗尽板子活跃码。
      const pairCacheRef = React.useRef(null)

      React.useEffect(() => {
        if (!pairOpen || !pairData || !pairData.expires_at) return undefined
        const id = setInterval(() => setPairNowSec(Math.floor(Date.now() / 1000)), 1000)
        return () => clearInterval(id)
      }, [pairOpen, pairData])

      const requestPairCode = async (nextRole, nextLanIp) => {
        const useRole = nextRole || pairRole || 'operator'
        const useIp = nextLanIp !== undefined ? nextLanIp : pairLanIp
        // v2.9.2（R2）：角色/IP 没变且当前码还没过期时直接复用，不再申请新码 ——
        // 板子同时最多 5 个活跃码、每 IP 每分钟 5 次，连点「换一张」会撞 429。
        // 比较的是「当前已展示码的 role + 实际 IP」与本次目标，而不是参数是否为 undefined。
        const nowSec = Math.floor(Date.now() / 1000)
        const cur = (pairData && pairData.code) ? pairData : pairCacheRef.current
        const curRole = cur && typeof cur.role === 'string' ? cur.role : ''
        const curIp = String(pairIpRef.current || '')
        const targetIp = String(useIp || '')
        if (cur && cur.code && cur.expires_at && curRole && useRole === curRole
          && targetIp === curIp && Number(cur.expires_at) - nowSec > 3) {
          if (pairData && pairData.code === cur.code) {
            /* 当前 UI 已经是这张码 */
          } else {
            setPairData(cur)
          }
          setPairNowSec(nowSec)
          setPairErr('')
          setPairNotice('当前二维码仍有效（剩余 ' + Math.max(0, Number(cur.expires_at) - nowSec) + ' 秒），无需重新生成')
          return
        }
        const seq = ++pairSeqRef.current
        // v2.9.2（R2）：不在请求前清空旧码 —— 429/网络失败时保留有效期内仍可扫的二维码，
        // 把错误叠在下面（2.9.1 先清空会把用户唯一可用的码藏掉）。
        setPairBusy(true)
        setPairErr('')
        setPairNotice('')
        try {
          const r = await getJson(API + '/pair', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ role: useRole, lan_ip: useIp }),
          })
          if (seq !== pairSeqRef.current) return
          if (!r || !r.ok) {
            // 红线复审：只有界面上确实还有「未过期的旧码」时才提示旧码仍显示；
            // 失败时把选择器拨回旧码的角色/IP，避免下拉框与实际二维码错位。
            const alive = !!(pairData && pairData.code && Number(pairData.expires_at) - Math.floor(Date.now() / 1000) > 0)
            setPairErr(String((r && (r.hint || r.error)) || '生成配对二维码失败')
              + (alive ? '；当前显示的仍是上一次生成的二维码（未重新生成）' : ''))
            if (alive) {
              setPairRole(pairData.role || pairRole)
              setPairLanIp(pairIpRef.current || pairLanIp)
            }
          } else {
            setPairData(r)
            pairCacheRef.current = r
            const firstLanIp = Array.isArray(r.lan_urls) && r.lan_urls[0] && r.lan_urls[0].ip ? r.lan_urls[0].ip : ''
            pairIpRef.current = String(useIp || firstLanIp || '')
            setPairNowSec(Math.floor(Date.now() / 1000))
            if (!useIp && Array.isArray(r.lan_urls) && r.lan_urls[0] && r.lan_urls[0].ip) {
              setPairLanIp(r.lan_urls[0].ip)
            }
          }
        } catch (e) {
          if (seq !== pairSeqRef.current) return
          const alive = !!(pairData && pairData.code && Number(pairData.expires_at) - Math.floor(Date.now() / 1000) > 0)
          setPairErr(String((e && e.message) || e)
            + (alive ? '；当前显示的仍是上一次生成的二维码（未重新生成）' : ''))
          if (alive) {
            setPairRole(pairData.role || pairRole)
            setPairLanIp(pairIpRef.current || pairLanIp)
          }
        } finally {
          if (seq === pairSeqRef.current) setPairBusy(false)
        }
      }

      const closePairModal = () => {
        pairSeqRef.current += 1
        setPairOpen(false)
        setPairData(null)
        setPairErr('')
        setPairNotice('')
        setPairBusy(false)
      }

      const openPairModal = () => {
        setPairOpen(true)
        requestPairCode(pairRole, pairLanIp)
      }

      // UI-02：扫码 / 能力探测 / 压测三弹窗局部无障碍辅助（初始焦点 + Tab 焦点陷阱 + Esc 关闭）
      const wlDialogRef = React.useRef(null)
      const stressDialogRef = React.useRef(null)
      const pairDialogRef = React.useRef(null)
      const updateDialogRef = React.useRef(null)
      const updateTriggerRef = React.useRef(null)
      const openUpdateGuide = (triggerEl) => {
        if (triggerEl && typeof triggerEl.focus === 'function') updateTriggerRef.current = triggerEl
        setUpdateCopyNotice('')
        setUpdateGuideOpen(true)
      }
      const closeUpdateGuide = () => {
        setUpdateGuideOpen(false)
        setUpdateCopyNotice('')
      }
      // v2.9.9（P2-2 / P3）：清理、机器详情、派工三个弹窗各配专属 ref —— 不再靠 querySelector('[role="dialog"]')
      const cleanDialogRef = React.useRef(null)
      const machineDetailRef = React.useRef(null)
      const askDialogRef = React.useRef(null)
      const DIALOG_FOCUSABLE_SEL = 'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      const getDialogFocusables = (card) => {
        if (!card || typeof card.querySelectorAll !== 'function') return []
        return Array.prototype.slice.call(card.querySelectorAll(DIALOG_FOCUSABLE_SEL)).filter((el) => el && !el.disabled)
      }
      const focusFirstInDialog = (ref) => {
        const card = ref && ref.current
        if (!card) return
        const items = getDialogFocusables(card)
        const target = items.length ? items[0] : card
        if (target && typeof target.focus === 'function') target.focus()
      }
      const makeDialogKeyHandler = (ref, onClose) => (e) => {
        if (!e) return
        if (e.key === 'Escape') {
          if (typeof e.preventDefault === 'function') e.preventDefault()
          if (typeof e.stopPropagation === 'function') e.stopPropagation()
          onClose()
          return
        }
        if (e.key !== 'Tab') return
        const card = ref && ref.current
        const items = getDialogFocusables(card)
        if (!items.length) {
          if (card && typeof card.focus === 'function') {
            if (typeof e.preventDefault === 'function') e.preventDefault()
            card.focus()
          }
          return
        }
        const active = typeof document !== 'undefined' ? document.activeElement : null
        const idx = items.indexOf(active)
        if (e.shiftKey) {
          if (idx <= 0) {
            if (typeof e.preventDefault === 'function') e.preventDefault()
            items[items.length - 1].focus()
          }
        } else if (idx === -1 || idx >= items.length - 1) {
          if (typeof e.preventDefault === 'function') e.preventDefault()
          items[0].focus()
        }
      }

      React.useEffect(() => {
        if (!wlOpen) return undefined
        const prev = (typeof document !== 'undefined') ? document.activeElement : null
        focusFirstInDialog(wlDialogRef)
        return () => { try { if (prev && typeof prev.focus === 'function') prev.focus() } catch {} }
      }, [wlOpen])
      React.useEffect(() => {
        if (!stressOpen) return undefined
        const prev = (typeof document !== 'undefined') ? document.activeElement : null
        focusFirstInDialog(stressDialogRef)
        return () => { try { if (prev && typeof prev.focus === 'function') prev.focus() } catch {} }
      }, [stressOpen])
      React.useEffect(() => {
        if (!pairOpen) return undefined
        const prev = (typeof document !== 'undefined') ? document.activeElement : null
        focusFirstInDialog(pairDialogRef)
        return () => { try { if (prev && typeof prev.focus === 'function') prev.focus() } catch {} }
      }, [pairOpen])
      React.useEffect(() => {
        if (!updateGuideOpen) return undefined
        const prev = updateTriggerRef.current || ((typeof document !== 'undefined') ? document.activeElement : null)
        focusFirstInDialog(updateDialogRef)
        return () => {
          try { if (prev && typeof prev.focus === 'function') prev.focus() } catch {}
          updateTriggerRef.current = null
        }
      }, [updateGuideOpen])
      // v2.9.9（P2-2）：清理弹窗 / 机器详情弹窗补齐「打开聚焦首个可聚焦元素 + 关闭还原触发按钮焦点」
      React.useEffect(() => {
        if (!cleanOpen) return undefined
        const prev = (typeof document !== 'undefined') ? document.activeElement : null
        focusFirstInDialog(cleanDialogRef)
        return () => {
          try {
            if (prev && typeof prev.focus === 'function') prev.focus()
          } catch (e) {
            /* ignore */
          }
        }
      }, [cleanOpen])
      React.useEffect(() => {
        if (!machineDetail) return undefined
        const prev = (typeof document !== 'undefined') ? document.activeElement : null
        focusFirstInDialog(machineDetailRef)
        return () => {
          try {
            if (prev && typeof prev.focus === 'function') prev.focus()
          } catch (e) {
            /* ignore */
          }
        }
      }, [machineDetail])

      React.useEffect(() => {
        let alive = true
        const load = () =>
          fetch(API + '/identity', { cache: 'no-store', credentials: 'same-origin' })
            .then((r) => r.json())
            .then((d) => {
              if (!alive || !d || !d.ok) return
              // v2.7.4（UI-2）：服务端写盘失败降级 —— needsAssessment=true 但本机有兜底记录
              // ⇒ 合并为已评估；降级提示只弹一次（之后不重复弹，见 docs/ui-2.7.4/design.md §2.2）
              if (d.needsAssessment) {
                const fb = readLocalAssess(d.machine, capsDigest(d.caps))
                if (fb) {
                  if (!lsGet(ASSESS_DEGRADE_NOTIFIED_KEY)) {
                    lsSet(ASSESS_DEGRADE_NOTIFIED_KEY, JSON.stringify({ machine: d.machine, at: Date.now() }))
                    setNotice('提示：上次评估没能写进服务端档案（identity 写盘失败），本面板先用本机记录代替，不再重复弹出；需要时点「评估」重测并重写档案。')
                  }
                  setIdent(Object.assign({}, d, { needsAssessment: false, assessed: true, assessedAt: fb.assessedAt }))
                  return
                }
              } else {
                // 服务端档案恢复正常 ⇒ 清掉「已提示」标记；下次写盘再失败还能提示一次
                lsDel(ASSESS_DEGRADE_NOTIFIED_KEY)
              }
              setIdent(d)
            })
            .catch(() => {})
        load()
        const t = setInterval(load, 15000)
        return () => {
          alive = false
          clearInterval(t)
        }
      }, [])

      // v2.7.4（UI-2）：渲染期派生（兜底双保险）—— /identity 轮询合并是主路径，这里保证
      // 即使轮询还没回来/标记丢失，渲染结果也正确（数据翻转 needsAssessment true→false→true 不再弹回卡）
      const assessLocal = ident ? readLocalAssess(ident.machine, capsDigest(ident.caps)) : null
      const needsAssessEff = !!(ident && ident.needsAssessment && !assessHidden && assessLater !== ident.machine && !assessLocal)
      const assessedEff = !!(ident && (ident.assessed || assessLocal) && !assessHidden)
      const assessAtShown = (ident && ident.assessedAt) || (assessLocal && assessLocal.assessedAt) || 0
      // v2.7.4（UI-1）：四态渲染派生 —— success 与「已评估」共用能力条（success 是评估刚落定的过渡态）
      // v2.7.4（MC-4）：success 态不再依赖 ident —— /identity 还没回来时也要显示能力条（复核反证 6/P2）
      const showAssessBar = assessedEff || assessPhase === 'success'
      // v2.7.4（MC-4 补强）：ident 可能为 null（identity.json 缺失/读取失败）。此时用本次评估返回的 caps 兜底；
      // 两者都没有就显示占位文案，绝不能让渲染体直接摸 ident.caps（会 TypeError 被 PanelSafe 降级）。
      const capsForBar = (ident && ident.caps) || assessCaps || null

      // v2.9.9（P2-4）：评估链的 AbortController / 超时 timer / 取消标记 / 并发锁全部下沉到实例级 useRef。
      // 旧版模块级共享变量（assessAbortCtl / assessCancelRequested）会被多面板实例互相 abort；
      // 且 state 版 phase 判断在重渲染前挡不住极快双击，两个请求共用同一个控制器。
      const assessAbortRef = React.useRef(null)
      const assessTimerRef = React.useRef(null)
      const assessCancelRef = React.useRef(false)
      const assessRunLockRef = React.useRef(false)
      const clearAssessTimer = function () {
        if (assessTimerRef.current) {
          clearTimeout(assessTimerRef.current)
          assessTimerRef.current = null
        }
      }
      // v2.7.4（UI-1）：评估请求带 15s 客户端超时（AbortController）。任何路径都不会永久转圈：
      // 成功 → success；服务端拒绝/网络错 → error；15s 超时 → error（提示可重试）；点「取消」→ 回 idle。
      const runAssess = function () {
        // P2-4：ref 同步锁防并发双击（assessPhase 是 state，连点两次第二次在重渲染前读到的仍是旧值）。
        if (assessRunLockRef.current || assessPhase === 'loading') return
        assessRunLockRef.current = true
        setAssessPhase('loading')
        setAssessErr('')
        setNotice('正在测本机能力（CPU/内存/磁盘/PowerShell/ffmpeg/Python/GPU）…')
        assessCancelRef.current = false
        assessAbortRef.current = typeof AbortController === 'function' ? new AbortController() : null
        const timer = setTimeout(() => {
          if (assessAbortRef.current) {
            try {
              assessAbortRef.current.abort()
            } catch (e) {
              /* 已中止 */
            }
          }
        }, ASSESS_TIMEOUT_MS)
        assessTimerRef.current = timer
        Promise.resolve(UI_HEADERS['x-board-ui-session'] ? null : sessionReady)
          .then(() => {
            const postAssess = () => fetch(API + '/assess', {
              method: 'POST',
              credentials: 'same-origin',
              headers: Object.assign({ 'content-type': 'application/json' }, UI_HEADERS),
              body: '{}',
              signal: assessAbortRef.current ? assessAbortRef.current.signal : undefined,
            })
            return postAssess().then((r) => r.json().then((d) => ({ r, d }))).then(({ r, d }) => {
              if (r.status === 403 && d && d.why === 'session') {
                return refreshUiSession().then(() => (UI_HEADERS['x-board-ui-session'] ? postAssess().then((r2) => r2.json()) : d))
              }
              return d
            })
          })
          .then((d) => {
            // P2-4：组件已卸载则不再落任何 state（否则 setState on unmounted）
            if (!panelAliveRef.current) return null
            if (d && d.ok === false) {
              setAssessPhase('error')
              setAssessErr('评估未完成：' + ((d && d.error) || '后端返回失败') + '（可点「重试」）')
              setAssessHidden(false)
              return null
            }
            setAssessPhase('success')
            setAssessCaps((d && d.caps) || null)
            setNotice((d && d.summary) || '评估完成')
            // v2.7.4（UI-2）：评估成功 ⇒ 写本机兜底记录（服务端写盘失败时面板据此降级）
            // v2.7.4（MC-1）：一并记 caps 摘要，供 readLocalAssess 判断硬件是否变过
            if (d && d.machine)
              lsSet(ASSESS_DONE_KEY, JSON.stringify({ machine: d.machine, assessedAt: Date.now(), capsDigest: capsDigest(d.caps) }))
            setAssessHidden(true)
            // v2.7.4（MC-3）：二段 /identity 刷新与「评估是否成功」解耦 —— 它失败不能把
            // success 态覆盖成 error 卡（复核反证 3/P1）。失败只让本次 ident 刷新作废。
            return fetch(API + '/identity', { cache: 'no-store', credentials: 'same-origin' })
              .then((r) => r.json())
              .catch(() => null)
          })
          .then((i) => {
            if (!panelAliveRef.current) return
            if (i && i.ok) {
              if (!i.needsAssessment) lsDel(ASSESS_DEGRADE_NOTIFIED_KEY)
              setIdent(i)
            }
            setTick((t) => t + 1)
          })
          .catch((e) => {
            if (!panelAliveRef.current) return
            const msg = String((e && e.message) || e)
            const aborted = !!(e && (e.name === 'AbortError' || msg.indexOf('abort') >= 0))
            if (aborted && assessCancelRef.current) {
              // 用户主动取消：静默回 idle，不进错误卡（cancelAssess 已置 phase=idle）
              return
            }
            setAssessPhase('error')
            setNotice('')
            setAssessErr(
              aborted
                ? '评估超时（' + Math.round(ASSESS_TIMEOUT_MS / 1000) + ' 秒），本机探测或服务端响应卡住了 —— 可点「重试」再试一次'
                : '评估失败：' + msg + '（可点「重试」）',
            )
          })
          .then(() => {
            clearAssessTimer()
            assessAbortRef.current = null
            assessRunLockRef.current = false
          })
      }
      const cancelAssess = function () {
        assessCancelRef.current = true
        if (assessAbortRef.current) {
          try {
            assessAbortRef.current.abort()
          } catch (e) {
            /* 无需处理 */
          }
        }
        assessAbortRef.current = null
        clearAssessTimer()
        setAssessPhase('idle')
        setAssessErr('')
        setNotice('')
      }
      const [sending, setSending] = React.useState(false)
      // v2.8.0（FIX-11）：sending 是 state，连点两次时第二次读到的仍是 false —— 会发两次派工。
      // 同步锁用 ref，进函数立刻置位、finally 复位。
      const dispatchLock = React.useRef(false)
      // v2.10.3：sending 的同步镜像 —— 全局 keydown / 遮罩点击不随焦点 effect 重建闭包，读 ref 防竞态。
      const sendingRef = React.useRef(false)
      // v2.9.9（P3）：重活操作（能力自检 / 工作负载探测 / 压测）用 ref 同步锁防双击 ——
      // 这三处过去只用 state 版 busy 判断，极快双击在重渲染前会重复触发。
      const capsProbeLockRef = React.useRef(false)
      const wlRunLockRef = React.useRef(false)
      const stressRunLockRef = React.useRef(false)
      // v2.9.9（P3）：任务动作 / 配置差异预览同样用 ref 同步锁防双击（过去只有 state 版 busy）
      // v2.9.9（P3 复核）：任务动作锁由全局单键改为按 `${task.id}:${kind}` 分键 ——
      // 同一任务同一动作仍防重复，不同任务/不同动作互不阻塞（避免短暂拦住并发动作）。
      const actLockRef = React.useRef(new Set())
      const previewLockRef = React.useRef(false)
      const [ask, setAsk] = React.useState(false)
      // v2.10.3：派工弹窗内的具体失败原因（建单失败 / 校验失败 / 异常），不再只留在弹窗背后的全局条。
      const [askErr, setAskErr] = React.useState('')
    // v2.8.7（外审 F-08）：弹窗刚挂载时焦点还在面板上，外层 onKeyDown 收不到 Esc。
    // 打开期间挂 window keydown，并在渲染后尝试把焦点给对话框。
    React.useEffect(() => {
      if (!ask) return undefined
      const prev = (typeof document !== 'undefined') ? document.activeElement : null
      const onKey = (e) => { if (e && e.key === 'Escape' && !sendingRef.current && !dispatchLock.current) setAsk(false) }
      try { if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('keydown', onKey) } catch (err) { /* 无 DOM 的 smoke 环境 */ }
      // v2.9.9（P3）：用派工弹窗的专属 ref 聚焦，不再 querySelector('[role="dialog"]')（多弹窗时脆弱）
      try { focusFirstInDialog(askDialogRef) } catch (err) { /* ignore */ }
      return () => {
        try { if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('keydown', onKey) } catch (err) { /* ignore */ }
        try { if (prev && typeof prev.focus === 'function') prev.focus() } catch (err) { /* ignore */ }
      }
    }, [ask])

      React.useEffect(() => {
        return () => {
          // 卸载时终止所有正在进行的 node-op 后台轮询，防止空跑 9 分钟
          const cur = nodePollGen.current || {}
          for (const k of Object.keys(cur)) cur[k] = (cur[k] || 0) + 1
        }
      }, [])

      React.useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const out = await getJson(API + '/summary')
            if (!alive) return
            if (out && out.ok) {
              const norm = normalizeSummaryPayload(out)
              setData(norm.data)
              setDegraded(!!norm.degraded)
              setError(norm.degraded ? '数据格式异常：部分字段已自动降级忽略，未影响面板使用' : '')
            } else {
              setDegraded(false)
              setError((out && (out.error || out.hint)) || '取不到板子')
            }
          } catch (e) {
            if (!alive) return
            setDegraded(false)
            setError('连接板子失败：' + String((e && e.message) || e || '网络异常'))
          }
        }
        load()
        const timer = setInterval(load, 8000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [tick])

      // v1.4.0：doctor 30 秒一轮；不抢 summary 的 8 秒节奏。
      // v2.10.6（TODO-2104-07）：每次 tick 重建 effect 时记录在途自检序号；清理后 alive=false，
      // 旧响应不再 setDoctor / 改自检状态。只有本次真实 /doctor 回包 ok===true 且有 checkedAt 才算成功。
      const formatSelfCheckTime = function (ms) {
        try {
          const t = Number(ms)
          if (!Number.isFinite(t) || t <= 0) return ''
          const d = new Date(t)
          if (!Number.isFinite(d.getTime())) return ''
          return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
        } catch (e) { return '' }
      }
      const settleSelfCheck = function (seq, d) {
        if (!seq || !selfCheckPendingRef.current || selfCheckPendingRef.current !== seq) return
        selfCheckPendingRef.current = 0
        if (!panelAliveRef.current) return
        const checkedAt = d && d.checkedAt != null ? Number(d.checkedAt) : 0
        if (d && d.ok === true && Number.isFinite(checkedAt) && checkedAt > 0) {
          setSelfCheck({ phase: 'ok', text: '已自检 · ' + formatSelfCheckTime(checkedAt), detail: '' })
          return
        }
        if (!d || (d.ok === false && !d.version)) {
          setSelfCheck({ phase: 'offline', text: '自检离线 · 点击重试', detail: d && d.error ? String(d.error) : '' })
          return
        }
        setSelfCheck({ phase: 'fail', text: '自检失败 · 点击重试', detail: d && d.error ? String(d.error) : '' })
      }
      const startSelfCheck = function () {
        if (selfCheckPendingRef.current) return
        const seq = selfCheckSeqRef.current + 1
        selfCheckSeqRef.current = seq
        selfCheckPendingRef.current = seq
        setSelfCheck({ phase: 'pending', text: '自检中…', detail: '' })
        setTick((t) => t + 1)
      }
      React.useEffect(() => {
        let alive = true
        const selfCheckSeq = selfCheckPendingRef.current
        const applyDoctor = (d) => {
          if (!alive) return
          // 已有更新的自检在途时，旧 effect 的响应不得覆盖
          if (selfCheckPendingRef.current && selfCheckPendingRef.current !== selfCheckSeq) return
          if (d) setDoctor(d)
          else setDoctor({ ok: false, error: '自检接口返回空', checks: [] })
          settleSelfCheck(selfCheckSeq, d)
        }
        const load = async () => {
          try {
            const d = await getJson(API + '/doctor')
            if (alive) applyDoctor(d)
          } catch (e) {
            if (alive) applyDoctor({ ok: false, error: String((e && e.message) || e || '自检接口不可达'), checks: [] })
          }
        }
        load()
        const timer = setInterval(load, 30000)
        return () => { alive = false; clearInterval(timer) }
      }, [tick])


      // 面板只建单并标 dispatch=auto，目标机器的 worker（workerMode=on）会直接认领并回写结果。
      const doDispatch = async (target, g, modelStr) => {
        const bid = 'bd-' + Date.now().toString(36).slice(-6) + '-' + Math.random().toString(36).slice(2, 6)
        const cre = await getJson(API + '/create', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            task_id: bid,
            goal: g,
            title: g.slice(0, 40),
            machine: target || '',
            model: String(modelStr || ''),
            dispatch: 'auto',
            mode: taskMode,
            maint_ticket: taskMode === 'maint' ? (String(ticket || '').trim() || undefined) : undefined,
            workspace: window.__dsbWorkspace || '',
          }),
        })
        if (!cre || !cre.ok) {
          const msg = '建单失败：' + asText(cre && (cre.error || cre.message), '未知')
          setActErr(msg)
          setNetErr(msg)
          setAskErr(msg)
          return false
        }
        setActErr('')
        setNetErr('')
        setAskErr('')
        setTick((t) => t + 1)
        return (cre && cre.task_id) ? String(cre.task_id) : bid
      }

      // v2.8.8：建单成功后盯 12 秒 —— 副机启动 agent 失败时任务几十毫秒内就变成 failed，
      // 旧版只弹一句「已派发」就关窗，用户看到的是「任务直接消失了」。
      const watchDispatch = async (bid) => {
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 1200))
          // v2.9.9（P2-5）：面板卸载后停止盯单，不再对已卸载组件 setNetErr
          if (!panelAliveRef.current) return
          let snap = null
          try { snap = await getJson(API + '/summary') } catch (e) { snap = null }
          if (!panelAliveRef.current) return
          const list = (snap && Array.isArray(snap.tasks)) ? snap.tasks : []
          const t = list.find((x) => x && String(x.id || '') === bid)
          if (!t) continue
          if (t.status === 'failed' || t.status === 'blocked') {
            const note = String(t.note || '')
            const m = note.match(/error=([\s\S]*)$/)
            const why = (m ? m[1] : note).trim()
            const msg = '派工失败（' + (STATUS_LABEL[t.status] || t.status) + '）：' + asText(why, '副机没有返回原因').slice(0, 220)
            setNetErr(msg)
            setActErr(msg)
            return
          }
          if (t.status === 'running' || t.status === 'done') { setNetErr(''); return }
        }
      }

      const openDispatchModal = () => {
        // v2.8.0（FIX-11）：每次打开都从干净状态开始 —— 上一轮选的机器可能已离线/改名，
        // 旧 pick 留着会让「确认派工」发给一台不在线的机器。
        setPick('')
        setPickOff(false)
        setDiffRes(null)
        setAskErr('')
        const list = Array.isArray(data && data.machines) ? data.machines : []
        const allTasks = Array.isArray(data && data.tasks) ? data.tasks : []
        const load = buildMachineLoads(allTasks)
        const nm = (data && data.nodeModels) || null
        const cands = list
          .filter((m) => m && m.online && String(m.id || '').toLowerCase() !== 'host')
          .map((m) => {
            const b = machineBusyFromLoad(load, m, m.id)
            return { id: String(m.id), busyN: b, fit: f1Fit({ mode: taskMode, model }, m, nm, b) }
          })
          .filter((c) => c.fit.score > 0)
          .sort((a, b) => b.fit.score - a.fit.score || a.busyN - b.busyN || a.id.toLowerCase().localeCompare(b.id.toLowerCase()))
        if (cands.length > 0) {
          setPick(cands[0].id)
          setPickOff(false)
        } else {
          // v2.8.0（FIX-15）：pickOff 以前只有 state 没有写入点 —— 「没有在线副机」时
          // 确认键仍可点（只是 disabled 依赖 !pick && onlineSub.length===0，口径不一致）。
          setPickOff(true)
        }
        setAsk(true)
      }

      // __R3_TEAM__ 弹窗确认
      const confirmDispatch = async () => {
        // v2.8.0（FIX-11）：同步锁 + 派工前按最新快照复核机器仍在线。
        if (dispatchLock.current) return
        const g = goal.trim()
        if (g === '') {
          const msg = '请先填写任务目标（在顶部「一句话派工」输入框写好后再打开派工弹窗）'
          setAskErr(msg)
          setNetErr(msg)
          return
        }
        if (taskMode === 'maint' && String(ticket || '').trim() === '' && /"(upgrade|config-set|restart)"/.test(g)) {
          // 写动词需要票据；前端先拦一次，省得建单后到副机才被拒。
          const msg = '写动词需要票据：先用 scripts/maint-ticket.mjs 签发，把 ticket= 后面那串贴进来'
          setAskErr(msg)
          setNetErr(msg)
          return
        }
        const list = Array.isArray(data && data.machines) ? data.machines : []
        const picked = String(pick || '').trim()
        const stillOnline = picked !== '' && list.some((m) => m && m.online && String(m.id || '').toLowerCase() === picked.toLowerCase())
        if (picked !== '' && !stillOnline) {
          setPick('')
          setPickOff(list.some((m) => m && m.online && String(m.id || '').toLowerCase() !== 'host') ? false : true)
          const msg = '选中的机器已不在线，已清空选择；请重新选一台在线副机'
          setAskErr(msg)
          setNetErr(msg)
          return
        }
        dispatchLock.current = true
        sendingRef.current = true
        setSending(true)
        try {
          const bid = await doDispatch(pick, g, model)
          if (bid) {
            if (panelAliveRef.current) setNotice('已派发：' + bid + ' → ' + (pick ? mLabel(pick) : '自动选机') + '（已建单；正在盯 12 秒内是否被副机拉起）')
            setGoal('')
            setAsk(false)
            setModel('')
            void watchDispatch(bid)
          }
        } catch (e) {
          const msg = '派工异常：' + String((e && e.message) || e)
          if (panelAliveRef.current) setAskErr(msg)
          setNetErr(msg)
        } finally {
          dispatchLock.current = false
          sendingRef.current = false
          if (panelAliveRef.current) setSending(false)
        }
      }

      // v2.6.29（U-3）：maint 派工前的 dryRun 预览。只算差异，不建任务、不写盘。
      const previewDiff = async () => {
        // v2.9.9（P3/P2-5）：ref 同步锁防双击；await 后加 panelAliveRef 守卫
        if (previewLockRef.current || diffBusy) return
        previewLockRef.current = true
        setDiffBusy(true)
        setDiffRes(null)
        try {
          const out = await getJson(API + '/config-diff', {
            method: 'POST',
            body: JSON.stringify({
              goal: String(goal || '').trim(),
              ticket: String(ticket || '').trim(),
              machine: pick || '',
            }),
          })
          if (!panelAliveRef.current) return
          setDiffRes(out || { ok: false, error: '无响应' })
        } catch (e) {
          if (!panelAliveRef.current) return
          setDiffRes({ ok: false, error: String((e && e.message) || e) })
        } finally {
          previewLockRef.current = false
          if (panelAliveRef.current) setDiffBusy(false)
        }
      }

      // v2.6.29（U-4）：worker 状态卡的数据源 + drain/resume。
      const workerControlTimerRef = React.useRef(null)
      const panelAliveRef = React.useRef(true)
      React.useEffect(() => {
        panelAliveRef.current = true
        return () => {
          panelAliveRef.current = false
          // v2.10.6（TODO-2104-07）：卸载时作废在途自检序号，晚到响应不得再改状态/触碰已卸载组件
          selfCheckPendingRef.current = 0
          selfCheckSeqRef.current += 1
          if (workerControlTimerRef.current) {
            clearTimeout(workerControlTimerRef.current)
            workerControlTimerRef.current = null
          }
          // v2.9.9（P2-4）：卸载时中止进行中的评估请求并清掉 15s 超时 timer，避免对已卸载组件 setState
          if (assessAbortRef.current) {
            try { assessAbortRef.current.abort() } catch (e) { /* 已中止 */ }
            assessAbortRef.current = null
          }
          clearAssessTimer()
        }
      }, [])
      const loadWorkerStatus = async () => {
        const d = await getJson(API + '/worker-status')
        if (panelAliveRef.current && d) setWorkerStat(d)
      }
      React.useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const d = await getJson(API + '/worker-status')
            if (alive && d) setWorkerStat(d)
          } catch (e) {
            /* worker 卡自己挂了不该影响面板 */
          }
        }
        load()
        const timer = setInterval(load, 15000)
        return () => { alive = false; clearInterval(timer) }
      }, [tick])
      const workerControl = async (action) => {
        if (workerBusy) return
        setWorkerBusy(action)
        setWorkerErr('')
        try {
          const out = await getJson(API + '/worker-control', { method: 'POST', body: JSON.stringify({ action }) })
          if (!panelAliveRef.current) return
          if (!out || out.ok === false) {
            setWorkerErr(asText(out && (out.error || out.reason), '操作失败'))
            return
          }
          // 操作成功后 8 秒再刷一次状态（drain/resume 生效有延迟）。
          if (workerControlTimerRef.current) clearTimeout(workerControlTimerRef.current)
          workerControlTimerRef.current = setTimeout(() => {
            workerControlTimerRef.current = null
            if (!panelAliveRef.current) return
            loadWorkerStatus().catch(() => {})
          }, 8000)
        } catch (e) {
          if (panelAliveRef.current) setWorkerErr(String((e && e.message) || e))
        } finally {
          if (panelAliveRef.current) setWorkerBusy('')
        }
      }

      // 待派任务的自动派工只走 Host 侧后台循环（apply 里的 bgDispatch）：
      // 面板里再写一份会在 resolveNodeId 未定义时抛错（复核 #11），且浏览器一关就停。

      const act = async (kind, task, extra) => {
        const ex = extra || {}
        if (kind === 'blocked' && !String(ex.note !== undefined ? ex.note : noteText).trim()) {
          setActErr('打回必须填写原因')
          setNetErr('打回必须填写原因')
          return
        }
        // v2.9.9：ref 同步锁按任务+动作分键防双击；await 后加 panelAliveRef 守卫
        const actKey = task.id + ':' + kind
        if (actLockRef.current.has(actKey)) return
        actLockRef.current.add(actKey)
        setBusy(task.id + ':' + kind)
        setActErr('')
        setNetErr('')
        try {
          let out = null
          if (kind === 'claim') out = await getJson(API + '/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task_id: task.id }) })
          if (kind === 'done')
            out = await getJson(API + '/release', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ task_id: task.id, status: 'done', artifact: ex.artifact || '', note: ex.note || '', machine: task.machine || undefined, holder: task.holder || undefined }),
            })
          if (kind === 'retry')
            out = await getJson(API + '/retry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task_id: task.id }) })
          if (!panelAliveRef.current) return
          if (kind === 'blocked')
            out = await getJson(API + '/release', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              // 复核 #5：带上 task.machine，避免 Host 误释放别人的占位。
              body: JSON.stringify({ task_id: task.id, status: 'blocked', note: String(ex.note !== undefined ? ex.note : noteText).trim(), machine: task.machine || undefined, holder: task.holder || undefined }),
            })
          if (!panelAliveRef.current) return
          // 板子回 409（已被人认领等）时必须提示，不能看起来像成功。
          if (out && out.ok === false) {
            const msg = '操作失败：' + asText(out.error || out.message, '未知') + (out.hint ? '　' + asText(out.hint, '') : '')
            setActErr(msg)
            setNetErr(msg)
          } else if (out && out.ok) {
            const doneMsg = { retry: '已重派：' + task.id + ' → ' + asText(out.task_id, '新任务'), claim: '已认领：' + task.id, done: '已交付：' + task.id + '（done）', blocked: '已打回：' + task.id + '（blocked）' }[kind]
            if (doneMsg) setNotice(doneMsg)
          }
        } catch (e) {
          if (!panelAliveRef.current) return
          const msg = '操作异常：' + String((e && e.message) || e) + (e && e.hint ? '　' + asText(e.hint, '') : '')
          setActErr(msg)
          setNetErr(msg)
        } finally {
          actLockRef.current.delete(actKey)
          if (panelAliveRef.current) {
            setBusy('')
            setTick((t) => t + 1)
          }
        }
      }

      // v2.3.0：失败原因归类。只做提示，不改变任务状态。
      const failureHint = function (note) {
        const n = String(note || '')
        if (/no api key|no key for provider|unauthorized|401/i.test(n)) return '模型未登录或凭据无效：到那台机器登录账号后重派'
        if (/exceeds the available context|context (size|length)|too many tokens/i.test(n)) return '上下文超限：换更小的任务或换成大上下文模型'
        if (/workspace (not reachable|outside)|allowed roots/i.test(n)) return '工作目录不可达或不在白名单：检查 Z: 映射与 allowedRoots'
        if (/timeout|timed out|超时/i.test(n)) return '执行超时：提高 timeoutMs，或把任务拆小'
        if (/transport failed|ECONNREFUSED|ENOTFOUND|fetch failed/i.test(n)) return '网络/服务不可达：检查副机在线与 19387 连接'
        // v2.6.27（盘古审计 P1）：闸门类 reason 之前没有文案，用户只看到一串 reason 名。
        if (/agent-not-allowlisted/.test(n)) return '不在本机 agent 白名单：去那台机器的 worker.agentAllowlist 里加一条（goalPrefix 要匹配任务开头）'
        if (/agent-misconfigured|agent-cwd-unset/.test(n)) return 'agent 配置不全：agentEnabled / agentPreset / agentCwdRoot 三件都要在 worker: 块里'
        if (/agent-prompt-denied/.test(n)) return '被提示词闸门拦下：任务描述命中了本机配置的拦截规则'
        if (/(?:^|[\s:=,;])agent-approval-required(?:$|[\s,;.:])/.test(n)) return '需要本机人工批准：点击任务卡中的「批准并执行」，或在那台机器执行 worker_control action=approve'
        if (/agent-budget-exceeded/.test(n)) return '当日 agent 额度用完：等明天或调 worker.agentBudgetMaxPerDay'
        if (/cwd-root-unset|execCwdRoot/.test(n)) return '没配执行根目录：worker.execCwdRoot 必填（或显式 allowUnscopedCwd=true 恢复旧行为）'
        // v2.8.0（FIX-12）：票据/写通道细分 reason 的下一步各不相同，笼统一句「票据问题」运维仍要翻文档。
        if (/maint-ticket-bad|bad signature|badsig|签名/.test(n)) return '票据验签失败：确认主机 maintAuthKeyFile 与副机 enable-maint-write.ps1 装的是同一对密钥，再重签一张票'
        if (/maint-ticket-expired|expired/.test(n)) return '票据过期：重新签发（TTL：CLI 默认 10 分钟 / 600s，面板自动签发 15 分钟 / 900s，过期票不可复用）'
        if (/maint-ticket-replayed|replayed/.test(n)) return '票据已被用过：每张票只能执行一次，重新签发'
        if (/maint-ticket-(task|verb)-mismatch/.test(n)) return '票据绑定的任务/动词对不上：票必须与本次派工的单号和动词一致，重新签发'
        if (/maint-ticket-payload|payload-mismatch/.test(n)) return '票据绑定的 payload 对不上（票据随任务书一起签发，改一个字符就失效）'
        if (/maint-ticket-machine|wrong machine|wrongmachine/.test(n)) return '票据不是发给这台机器的：按目标机器重新签'
        if (/maint-config-key-denied/.test(n)) return '该配置键不允许远程改：改用本地 config-set，或人工改 cordis.patch.yml 后重启'
        if (/maint-config-write-failed|config-write-failed/.test(n)) return '配置写盘复核失败：已自动回滚，检查磁盘权限与可用空间后重试'
        if (/maint-pkg-missing|pkg-dir-unset|pkg-missing/.test(n)) return '升级包目录不可用：主机配 maintenancePkgDir 指向含 wfcj-dsh-job-board-<版本>.tgz 的目录；或在副机直接跑 scripts/deploy/upgrade-worker.ps1'
        if (/spawn-failed|start-failed/.test(n)) return 'DSH 进程拉不起来：到那台机器手动启动 DSH（开始菜单），再跑 scripts/deploy/enable-agent-dispatch.ps1 -Force 恢复 worker'
        if (/maint-write-disabled/.test(n)) return '写通道没开：在副机跑 scripts/enable-maint-write.ps1 -PublicKey <主控公钥> 并重启 DSH'
        if (/maint-ticket|票据/.test(n)) return '票据问题：重新签发（票据一次性、绑任务/动词/payload 与机器）'
        return ''
      }
      const counts = (data && data.counts && typeof data.counts === 'object' && !Array.isArray(data.counts)) ? data.counts : { queued: 0, running: 0, done: 0, bad: 0, stale: 0 }
      const machines = (Array.isArray(data && data.machines) ? data.machines : []).filter(function (m) { return m && typeof m === 'object' && String(m.id || '') !== '?' })
  // v2.7.5（S1）：在线副机（host 自己不算派工目标）
  const onlineSub = machines.filter(function (m) { return m && m.online && String(m.id || '').toLowerCase() !== 'host' })
      const tasks = (Array.isArray(data && data.tasks) ? data.tasks : []).filter(function (t) { return t && typeof t === 'object' })
      // 所有地方显示机器名都走它：nodeId → 板子别名，大小写一并抹平
      const mLabel = machineLabeler(data && data.nodeMap, data && data.machines)
      // 本机身份牌（/identity 的 machine 可能是 nodeId，跟任务列保持同一套别名）
      const meLabel = ident && ident.machine ? mLabel(ident.machine) : ''
      const machineRisk = (machines || []).some(function (m) { const st = (m.caps || {}).stability || {}; return st.level === 'risky' })
      const mCollapsed = machinesCollapsed && !machineRisk
      // v2.6.29（U-3）：只有 maint 且 goal 是合法 config-set JSON 才显示「预览改动」。
      const diffPayload = (function () {
        if (taskMode !== 'maint') return null
        const t = String(goal || '').trim()
        if (!t || t.charAt(0) !== '{') return null
        try {
          const obj = JSON.parse(t)
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
          return String(obj.verb || '').toLowerCase() === 'config-set' ? obj : null
        } catch (e) {
          return null
        }
      })()
      // v2.6.29（U-4）：worker 卡只在 status.enabled 时渲染。
      const workerSt = (workerStat && workerStat.status) || {}
      const workerOn = !!(workerStat && workerStat.ok !== false && workerStat.enabled)
      const fmtDiffValue = function (v) {
        if (v === null || v === undefined) return '（无）'
        return typeof v === 'string' ? v : JSON.stringify(v)
      }

      const isArchived = (t) => ARCHIVED.indexOf(t.status) >= 0
      // 「已完成」按完成时间倒序：后端只给了相对时间（3 分钟前），排序靠 updatedAt
      const doneList = tasks
        .filter((t) => t.status === 'done')
        .slice()
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      const activeList = tasks.filter((t) => t.status !== 'done' && !isArchived(t))
      const badList = tasks.filter((t) => t.status === 'blocked' || t.status === 'failed')

      // 宿主插件还没重载时 summary 仍按 60 条截断（板子实际 74 条 done）。有缺口就说出来，
      // 不要让用户以为"已完成"只有这么几条——重载宿主后这条提示自动消失。
      const doneTotal = Number((data && data.counts && data.counts.done) || 0)
      const doneGap = doneTotal > doneList.length ? doneTotal - doneList.length : 0

      // 三个老视图语义不变：未完成=除 done/归档外全部，全部=一条不漏，打回=blocked+failed
      const shown =
        filter === 'all'
          ? tasks
          : filter === 'done'
            ? doneList
            : filter === 'bad'
              ? badList
              : activeList

      const kw = q.trim().toLowerCase()
      const filtered = kw
        ? shown.filter((t) =>
            [t.id, t.title, t.note, t.machine, mLabel(t.machine), t.progress]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
              .includes(kw),
          )
        : shown

      // 清理候选：只含历史态，running / claimed 永远进不来。
      // 弹窗打开后会重新拉一次 summary 覆盖 cleanSnap —— 30 秒前的快照可能已经过期。
      const cleanBase = cleanSnap || tasks
      const cleanList = cleanBase.filter((t) => CLEANABLE.indexOf(t.status) >= 0)
      // 已被认领的 queued 任务：归档前必须先退占位，否则副机还在跑就会被作废
      const cleanClaimed = cleanList.filter((t) => t.status === 'queued' && t.taker).length
      const archivedN = cleanBase.filter(isArchived).length

      // 拉一次全量任务（null = 拉不到，调用方退回现有快照）
      const fetchTasks = async () => {
        try {
          const d = await getJson(API + '/summary')
          return d && d.ok && Array.isArray(d.tasks) ? d.tasks : null
        } catch {
          return null
        }
      }

      const closeClean = () => {
        if (cleanBusy) return
        setCleanOpen(false)
        setCleanSnap(null)
      }

      // 点「清理」：先把最新状态拉到眼前，再让用户确认（条数、被认领数都以此为准）
      const openClean = async () => {
        setCleanRes(null)
        setCleanOpen(true)
        setCleanLoading(true)
        const fresh = await fetchTasks()
        // v2.9.9（P2-5）：拉取期间弹窗被关/面板卸载则不再 setState
        if (!panelAliveRef.current) return
        setCleanSnap(fresh)
        setCleanLoading(false)
      }

      // 面板清理期间让 Host 调度器停手：清理是"读快照 → 逐条归档"，这几秒里
      // 若调度器把某条 queued 任务 take 走并派到副机，随后的 release 会把正在跑的
      // 任务作废。ms=0 表示立刻恢复；宿主侧有上限并会自然过期，不存在永久暂停。
      const pauseDispatch = async (ms) => {
        try {
          return await getJson(API + '/dispatch-pause', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ms }),
          })
        } catch (e) {
          return null
        }
      }

      // 板子 /api/untake 要求 task_id + machine 都必填，且比的是任务的 taker 字段
      const untakeOne = async (taskId, taker) => {
        let out = null
        try {
          out = await getJson(API + '/untake', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ task_id: taskId, machine: taker }),
          })
        } catch (e) {
          out = { ok: false, error: String((e && e.message) || e) }
        }
        return out || { ok: false, error: '没有返回' }
      }

      // 单条任务在动手前的判定：能归档 → {task}；该跳过 → {skip}；真失败 → {fail}
      const prepareClean = async (cur0) => {
        let cur = cur0
        // running / claimed 一律不碰（CLEANABLE 已排除，这里再挡一次）
        if (cur.status === 'running' || cur.status === 'claimed') {
          return { skip: '正在跑（' + (cur.taker ? mLabel(cur.taker) : '已认领') + '），不动' }
        }
        if (CLEANABLE.indexOf(cur.status) < 0) {
          return { skip: '状态已变：' + (STATUS_LABEL[cur.status] || cur.status) }
        }
        // queued 且已被认领 → 先退占位再归档
        if (cur.status !== 'queued' || !cur.taker) return { task: cur }
        const u = await untakeOne(cur.id, cur.taker)
        if (u && u.ok) return { task: Object.assign({}, cur, { taker: '' }) }
        const st = Number(u && u.status) || 0
        if (st !== 409) {
          const msg = (u && (u.error || u.message)) || '未知错误'
          // 宿主插件还没重载时这条路由不存在，报错会是一坨 HTML —— 翻成人话
          const why = /返回不是 JSON|HTTP 404|Cannot POST/.test(msg)
            ? '宿主没有 /api/board/ui/untake 接口（插件可能未重载）'
            : msg
          return { fail: '退占位失败：' + why }
        }
        // 409「不是你占的」：可能刚被另一台认领并跑起来了 —— 取一次最新状态再判
        const now = await fetchTasks()
        if (now) setCleanSnap(now)
        const nt = now ? now.find((x) => x.id === cur.id) : null
        const holder = (u && (u.taker || u.holder)) || cur.taker
        if (nt && nt.status !== 'queued') {
          return {
            skip: '已被 ' + mLabel(holder) + ' 认领并开始执行（' + (STATUS_LABEL[nt.status] || nt.status) + '），跳过',
          }
        }
        if (nt && !nt.taker) return { task: Object.assign({}, nt, { taker: '' }) }
        return { skip: '已被 ' + mLabel(holder) + ' 认领，跳过，稍后再清理' }
      }

      const runCleanup = async () => {
        if (cleanBusy) return
        setCleanBusy(true)
        setCleanRes(null)
        let paused = false
        // v1.3.10（复核 D3/D4）：整段放进 try/finally —— ① 任何一步抛错都不能把 cleanBusy
        // 卡在 true（否则按钮永久变灰、pauseDispatch(0) 也不执行）；② 暂停失败必须**中止**，
        // 不能因为 pauseRes.ok 不为真就跳过判断继续归档 —— 那会在调度器没停手时把在途任务
        // release 成 superseded（副机在跑、板上作废，syncRemote 的 watched 也不含它）。
        try {
          // ⓪ 先让 Host 调度器停手（2 分钟上限，正常几秒就结束）
          const pauseRes = await pauseDispatch(120000)
          paused = !!(pauseRes && pauseRes.ok && pauseRes.paused)
          if (!paused) {
            // v1.2.3（复核 S1）：宿主回 paused=false 说明还有在途写（最长 20 秒）。再等一次，
            // 仍不停手就**不要动**。
            const again = await pauseDispatch(120000)
            paused = !!(again && again.ok && again.paused)
          }
          if (!paused) {
            setNotice('调度器没有停手（或暂停接口不可用），这次没有归档任何任务，请确认 DSH 在跑后再试')
            return
          }
        // ① 点确认到真正开跑之间也可能被认领：开跑前再拉一次，以最新状态为准
        const fresh = await fetchTasks()
        if (fresh) setCleanSnap(fresh)
        const base = fresh || cleanSnap || tasks
        const list = base.filter((t) => CLEANABLE.indexOf(t.status) >= 0)
        setCleanProg({ i: 0, n: list.length })
        if (!list.length) {
          if (paused) await pauseDispatch(0)
          setCleanBusy(false)
          setCleanRes({ ok: 0, skipped: [], failed: [] })
          return
        }
        const failed = []
        const skipped = []
        let okN = 0
        for (let i = 0; i < list.length; i++) {
          const t = list[i]
          setCleanProg({ i: i + 1, n: list.length })
          const prep = await prepareClean(t)
          if (prep.skip) {
            skipped.push({ id: t.id, title: t.title || '', why: prep.skip })
            continue
          }
          if (prep.fail) {
            failed.push({ id: t.id, title: t.title || '', error: prep.fail })
            continue
          }
          const cur = prep.task
          let out = null
          try {
            out = await getJson(API + '/release', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              // machine 必须原样回传任务自身的值：可能是别名（worker-2），也可能是 nodeId
              body: JSON.stringify({
                task_id: cur.id,
                status: 'superseded',
                machine: cur.machine || undefined,
                note: cleanNote.trim() || CLEAN_NOTE,
              }),
            })
          } catch (e) {
            out = { ok: false, error: String((e && e.message) || e) }
          }
          if (out && out.ok) okN += 1
          else failed.push({ id: cur.id, title: cur.title || '', error: (out && (out.error || out.message)) || '未知错误' })
        }
          setCleanRes({ ok: okN, skipped, failed })
          if (!failed.length && !skipped.length) {
            setCleanOpen(false)
            setCleanSnap(null)
            setNotice('已清理 ' + okN + ' 条未完成的历史任务（归档为「被取代」，记录仍可在「全部」里查到）')
          } else {
            setNotice(
              '清理完成 ' + okN + ' 条，跳过 ' + skipped.length + ' 条（被认领/正在跑），' + failed.length + ' 条失败（详情见弹窗）',
            )
          }
          setTick((t) => t + 1)
        } catch (e) {
          // v1.3.10（复核 D4）：网络抖动/接口异常时给出可读结论，未归档的任务保持原状。
          setNotice('清理中断：' + String((e && e.message) || e) + '（未完成的任务保持原状）')
          setCleanRes({ ok: 0, skipped: [], failed: [] })
        } finally {
          setCleanBusy(false)
          // 归档结束（或中途失败）都要把调度器放回去，别等 2 分钟自然过期。
          if (paused) {
            try { await pauseDispatch(0) } catch (e) { /* 网络抖动：暂停到期后自然恢复 */ }
          }
        }
      }

      const filtBtn = (key, label, n) =>
        h(
          'button',
          {
            className: 'dsb-btn' + (filter === key ? ' on' : ''),
            disabled: filter === key,
            'aria-pressed': filter === key,
            // 数字靠悬停补一句人话：视图切换不该只有一个后缀数字
            title:
              (filter === key ? '当前视图：' : '切到「') +
              label +
              '」' +
              (typeof n === 'number' ? '（' + n + ' 条）' : ''),
            onClick: () => setFilter(key),
          },
          label,
          typeof n === 'number' ? h('span', { className: 'dsb-n' }, n) : null,
        )

      const filteredEmptyText = kw
        ? '没有匹配「' + q.trim() + '」的任务'
        : filter === 'done'
          ? '还没有已完成的任务'
          : filter === 'bad'
            ? '没有被打回的任务'
            : '没有任务'
      // 离线（板子不可达）才算 offline；降级 payload 仍在线，空态按过滤条件给正常文案
      const boardOffline = !!error && !degraded
      const emptyText = error
        ? (degraded ? filteredEmptyText : '板子连不上')
        : data === null
          ? '加载中…'
          : filteredEmptyText

      const doctorIssues = (doctor && Array.isArray(doctor.checks) ? doctor.checks : [])
        .filter(function (c) { return c && (c.level === 'error' || c.level === 'warn') })
      const doctorHasError = doctorIssues.some(function (c) { return c.level === 'error' })
      // v2.7.5（U1）：收缩条计数 —— 错误数单独上色，不靠颜色单独传达（WCAG 1.4.1）
      const doctorErrN = doctorIssues.filter(function (c) { return c.level === 'error' }).length
      const doctorWarnN = doctorIssues.length - doctorErrN

      const savingAliasRef = React.useRef(false)
      const saveAlias = async () => {
        if (savingAliasRef.current) return
        savingAliasRef.current = true
        try {
          const j = await getJson(API + '/alias', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ alias: aliasDraft }),
          })
          if (!panelAliveRef.current) return
          if (!j || !j.ok) {
            setNotice('改名失败：' + ((j && j.error) || '未知'))
            return
          }
          setNotice(j.alias ? '本机显示名已改为「' + j.alias + '」' : '已恢复默认显示名（电脑名）')
          setRenaming(false)
          setTick((x) => x + 1)
        } catch (e) {
          if (!panelAliveRef.current) return
          setNotice('改名失败：' + ((e && e.message) || e))
        } finally {
          savingAliasRef.current = false
        }
      }

      // v2.7.19：机器卡上的「安装更新 / 重启 DSH」——都走宿主路由，由宿主签票派 maint 任务。
      // v2.7.21：宿主现在会等任务终态 + 回查实例号/版本，回执直接说「真重启 / 未生效」；
      //          面板按机器分别显示（nodeMsg 从单条字符串改成 {machine: text}）。
    const agentApprovalRequired = approvalRequiredFor
    const approveAgentTask = async (task) => {
      const taskId = String((task && task.id) || '')
      return runApprovalAction(task, {
        lock: approvalLock.current,
        confirm: (message) => window.confirm(message),
        setNotice,
        setBusy: (busy) => setApprovalBusy((s) => {
          const next = { ...s }
          if (busy) next[taskId] = true
          else delete next[taskId]
          return next
        }),
        refresh: () => setTick((t) => t + 1),
      })
    }
    const nodeOp = async (kind, id) => {
      const m = String(id)
      // v2.7.25（安全审计 B-5）：安装更新 / 重启 DSH 会中断该机正在跑的会话，
      // 以前点一下就派工。先二次确认（与「移除机器」同一套 window.confirm）。
      const verbText = kind === 'node-upgrade' ? '安装更新（会替换插件文件，需重启才生效）' : '重启 DSH（正在跑的会话会中断）'
      if (!window.confirm(`对「${mLabel(m)}」${verbText}，确定继续？`)) return
      // v2.7.19：setNodeBusy 是异步渲染，连点时第二次仍会进来 ⇒ 用同步 ref 锁挡住重复派工。
      if (nodeLock.current[m]) return
      nodeLock.current[m] = true
      setNodeBusy((s) => ({ ...s, [m]: kind }))
      setNodeMsg((s) => ({ ...s, [m]: '' }))
      let pollingStarted = false
      try {
        const d = await getJson('/api/board/ui/' + kind, {
          method: 'POST',
          credentials: 'same-origin',
          headers: Object.assign({}, UI_HEADERS, { 'content-type': 'application/json' }),
          body: JSON.stringify({ machine: m }),
        })
        if (!panelAliveRef.current) return
        let text = ''
        if (d && d.ok) {
          text = d.note || (kind === 'node-upgrade'
            ? `已派安装任务 ${d.taskId || ''}（v${d.version || '?'}）`
            : `已派重启任务 ${d.taskId || ''}`)
        } else {
          text = `失败：${(d && (d.message || d.error)) || '未知'}`
        }
        setNodeMsg((s) => ({ ...s, [m]: text }))
        // v2.8.0（FIX-02）：重启/升级都由宿主的状态机自证（opId）。
        // 按 opId 每 4s 推进一次，最长 9 分钟；超时给出明确结论，期间保持锁防重复派发。
        if (d && d.ok && d.opId && !d.verified) {
          pollingStarted = true
          const gen = (nodePollGen.current[m] || 0) + 1
          nodePollGen.current[m] = gen
          void (async () => {
            const t0 = Date.now()
            let finished = false
            try {
              while (Date.now() - t0 < 9 * 60 * 1000 && nodePollGen.current[m] === gen) {
                await new Promise((res) => setTimeout(res, 4000))
                if (nodePollGen.current[m] !== gen) return
                if (!panelAliveRef.current) return
                try {
                  const sj = await getJson('/api/board/ui/node-op?opId=' + encodeURIComponent(d.opId))
                  if (!sj || !sj.ok) continue
                  if (sj.verified || sj.pendingRestart || sj.done) {
                    finished = true
                    setNodeMsg((s) => ({ ...s, [m]: sj.note || (sj.verified ? '已生效' : '复查结束') }))
                    if (sj.verified) setTick((x) => x + 1)
                    return
                  }
                  setNodeMsg((s) => ({
                    ...s,
                    [m]: `${kind === 'node-upgrade' ? '安装' : '重启'}中… ${Math.round((Date.now() - t0) / 1000)}s`
                      + `（实例 ${(sj.before && sj.before.inst) || '?'}，已探测 ${sj.probes || 0} 次）`,
                  }))
                } catch { /* 网络抖动继续等 */ }
              }
              if (!finished && panelAliveRef.current && nodePollGen.current[m] === gen) {
                setNodeMsg((s) => ({
                  ...s,
                  [m]: `${kind === 'node-upgrade' ? '安装' : '重启'}复查超时（已等待 9 分钟）：未能确认生效，请刷新面板或手动检查副机状态`,
                }))
              }
            } finally {
              if (nodePollGen.current[m] === gen) {
                delete nodeLock.current[m]
                if (panelAliveRef.current) setNodeBusy((s) => { const n = { ...s }; delete n[m]; return n })
              }
            }
          })()
        }
      } catch (e) {
        if (panelAliveRef.current) setNodeMsg((s) => ({ ...s, [m]: '失败：' + String((e && e.message) || e) }))
      } finally {
        if (!pollingStarted) {
          delete nodeLock.current[m]
          if (panelAliveRef.current) setNodeBusy((s) => { const n = { ...s }; delete n[m]; return n })
        }
      }
    }
    const saveMachineAlias = async (id) => {
        setCardBusy((b) => Object.assign({}, b, { [String(id)]: true }))
        try {
          const j = await getJson(API + '/machine-alias', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ machine: id, alias: cardRenameDraft }),
          })
          if (!panelAliveRef.current) return
          if (!j || !j.ok) {
            setNotice('改名失败：' + ((j && j.error) || '未知'))
            return
          }
          setNotice(j.alias ? '「' + mLabel(id) + '」的显示名改为「' + j.alias + '」' : '已恢复「' + mLabel(id) + '」的默认显示名')
          setCardRenameId('')
          setTick((x) => x + 1)
        } catch (e) {
          if (!panelAliveRef.current) return
          setNotice('改名失败：' + ((e && e.message) || e))
        } finally {
          if (panelAliveRef.current) setCardBusy((b) => Object.assign({}, b, { [String(id)]: false }))
        }
      }

      const forgetMachine = async (id) => {
        if (!window.confirm('把「' + mLabel(id) + '」从看板移除？只移除机器卡片，任务记录保留；如果那台机器之后再次上报，它会重新出现。')) return
        setCardBusy((b) => Object.assign({}, b, { [String(id)]: true }))
        try {
          const j = await getJson(API + '/forget-machine', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ machine: id }),
          })
          if (!panelAliveRef.current) return
          if (!j || !j.ok) {
            setNotice('移除失败：' + ((j && j.error) || '未知') + (j && j.hint ? '　' + j.hint : ''))
            return
          }
          setNotice('已从看板移除「' + mLabel(id) + '」')
          setCardRenameId('')
          setCardRenameDraft('')
          setTick((x) => x + 1)
        } catch (e) {
          if (!panelAliveRef.current) return
          setNotice('移除失败：' + ((e && e.message) || e))
        } finally {
          if (panelAliveRef.current) setCardBusy((b) => Object.assign({}, b, { [String(id)]: false }))
        }
      }

      const parseTags = (raw) => String(raw == null ? '' : raw).split(/[,，\s]+/).map((x) => x.trim().slice(0, 24)).filter(Boolean).slice(0, 12)
      const runCapsProbe = async (id) => {
        // 中⑤：重测会整份替换探测结果，未保存的标签编辑先确认，避免静默丢失。
        if (capsProbe) {
          let dirty = true
          try { dirty = JSON.stringify({ caps: capsProbe.caps, role: capsProbe.role, allow: !!capsProbe.allowHighRisk }) !== capsBase } catch (e) { dirty = true }
          if (dirty) {
            let go = true
            try { go = window.confirm('重新自检会丢弃尚未保存的标签与角色编辑，继续？') } catch (e) { go = true }
            if (!go) return
          }
        }
        // v2.9.9（P3）：ref 同步锁防重复自检（state 版 capsBusy 在重渲染前挡不住双击）
        if (capsProbeLockRef.current) return
        capsProbeLockRef.current = true
        setCapsBusy(String(id))
        setCapsProbe(null)
        setTagDraft({})
        try {
          const j = await getJson(API + '/caps-probe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ machine: id }),
          })
          if (!panelAliveRef.current) return
          if (!j || !j.ok) {
            setNotice('能力自检失败：' + ((j && j.error) || '未知'))
            return
          }
          const role0 = (j.caps && Array.isArray(j.caps.roles) && j.caps.roles[0] && ['primary', 'secondary', 'secondary-if-idle', 'none'].includes(String(j.caps.roles[0].level))) ? String(j.caps.roles[0].level) : 'secondary'
          setCapsShowAll(false)
        setCapsProbe({ machine: id, caps: j.caps || {}, role: role0, allowHighRisk: false })
          setTagDraft({})
          try { setCapsBase(JSON.stringify({ caps: j.caps || {}, role: role0, allow: false })) } catch (e) {}
          setNotice('能力自检完成' + (j.cached ? '（60 秒内缓存）' : '') + '：确认角色后保存')
        } catch (e) {
          if (!panelAliveRef.current) return
          setNotice('能力自检失败：' + ((e && e.message) || e))
        } finally {
          capsProbeLockRef.current = false
          if (panelAliveRef.current) setCapsBusy('')
        }
      }

      // v2.8.0（A1）：把这台副机的三条本地应急命令拼好拷到剪贴板 —— 面板跑不了
      // 副机上的 pwsh，只能给用户可粘贴的文本（命令里已带目标机器名与前提说明）。
      const copyEmergency = async (id) => {
        const key = String(id)
        try {
          const j = await getJson(API + '/emergency-commands?machine=' + encodeURIComponent(key))
          if (!panelAliveRef.current) return
          if (!j || !j.ok || !Array.isArray(j.commands)) {
            setNotice('取应急命令失败：' + ((j && j.error) || '返回为空'))
            return
          }
          const text = j.commands.map((c, i) => `# ${i + 1}. ${c.label} —— ${c.desc}\n${c.cmd}`).join('\n\n')
          let copied = false
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); copied = true }
          } catch (e) { copied = false }
          const brief = j.commands.map((c) => '· ' + c.label).join(' ')
          const msg = copied
            ? `已复制 ${j.commands.length} 条应急命令（${brief}），到 ${key} 的登录桌面粘贴执行。`
            : `应急命令（${brief}）：\n${text.slice(0, 1200)}`
          if (!panelAliveRef.current) return
          setNodeMsg((s) => ({ ...(s && typeof s === 'object' ? s : {}), [key]: msg }))
        } catch (e) {
          if (!panelAliveRef.current) return
          setNotice('取应急命令失败：' + ((e && e.message) || e))
        }
      }

      const openWorkloadProbe = async () => {        // 保留上一轮结果：关闭再打开不该把刚跑完的实测值清空（关窗期间跑完的也在）。
        setWlOpen(true)
        setWlNote('')
        try {
          const r = await fetch(API + '/workload-catalog', { cache: 'no-store', credentials: 'same-origin' })
          const j = await r.json().catch(() => ({}))
          if (!panelAliveRef.current) return
          if (!r.ok || !j.ok) { setWlNote('读取工作大类失败：' + (j.error || ('HTTP ' + r.status))); return }
          const cat = Array.isArray(j.catalog) ? j.catalog : []
          setWlCatalog(cat)
          setWlSel(function (prev) {
            const next = Object.assign({}, prev)
            for (const w of cat) if (w.enabled && next[w.id] === undefined) next[w.id] = true
            return next
          })
        } catch (e) {
          if (!panelAliveRef.current) return
          setWlNote('读取工作大类失败：' + ((e && e.message) || e))
        }
      }
      const runWorkloadProbe = async () => {
        // v2.9.9（P2-5/P3）：ref 同步锁防双击；await 后加 panelAliveRef 守卫防卸载后 setState
        if (wlRunLockRef.current || wlRun.busy) return
        const list = (wlCatalog || []).filter((w) => w.enabled && wlSel[w.id])
        if (!list.length) { setWlNote('先勾选至少一项要测的工作'); return }
        wlRunLockRef.current = true
        setWlRun({ busy: true, current: '', done: {} })
        setWlNote('')
        try {
          for (const w of list) {
            if (!panelAliveRef.current) return
            setWlRun((prev) => Object.assign({}, prev, { current: w.id }))
            try {
              const j = await getJson(API + '/workload-probe', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ workload: w.id }),
              })
              if (!panelAliveRef.current) return
              setWlRun((prev) => {
                const done = Object.assign({}, prev.done)
                done[w.id] = { ok: !!(j && j.ok), value: j && j.workload ? j.workload.value : null, unit: j && j.workload ? j.workload.unit : w.unit, aggregate: j && j.workload ? j.workload.aggregate : null, maxStreams: j && j.workload ? j.workload.maxStreams : null, elapsedMs: (j && j.elapsedMs) || 0, error: (j && j.error) || '' }
                return Object.assign({}, prev, { done: done })
              })
            } catch (e) {
              if (!panelAliveRef.current) return
              setWlRun((prev) => {
                const done = Object.assign({}, prev.done)
                done[w.id] = { ok: false, error: String((e && e.message) || e) }
                return Object.assign({}, prev, { done: done })
              })
            }
          }
          setWlRun((prev) => Object.assign({}, prev, { busy: false, current: '' }))
          setTick((t) => t + 1)
          setNotice('能力探测结束；成功项已写入本机能力卡')
        } finally {
          wlRunLockRef.current = false
        }
      }

      // v2.5.3：可选压测。三档时长固定，用户可以随时取消（服务端杀整棵进程树）。
      const runStressNow = async () => {
        // v2.9.9（P2-5/P3）：ref 同步锁防双击；await 后加 panelAliveRef 守卫
        if (stressRunLockRef.current || stressBusy) return
        stressRunLockRef.current = true
        setStressBusy('run')
        setStressRes(null)
        setNotice('压测开始：' + ({ quick: '快速 3 分钟', standard: '标准 10 分钟', deep: '深度 60 分钟' })[stressMode])
        try {
          const j = await getJson(API + '/stress-test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mode: stressMode }),
          })
          if (!panelAliveRef.current) return
          setStressRes(j)
          if (j && j.cancelled) {
            setNotice('已取消压测（未写入能力卡）')
            return
          }
          setNotice(j && j.ok ? ('压测完成：' + (j.result && j.result.ok ? '通过' : '未通过') + (j.saved ? '，结果已写入能力卡' : '')) : ('压测失败：' + ((j && j.error) || '未知')))
          if (j && j.ok) setTick((t) => t + 1)
        } catch (e) {
          if (!panelAliveRef.current) return
          setNotice('压测失败：' + String((e && e.message) || e))
        } finally {
          stressRunLockRef.current = false
          if (panelAliveRef.current) setStressBusy('')
        }
      }

      const cancelStressNow = async () => {
        try {
          const j = await getJson(API + '/stress-cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          if (j && j.ok && j.cancelled) { setNotice('已请求取消压测'); setStressRes(null) }
          else if (j && j.ok) { setNotice('压测已自然结束'); setStressRes(null) }
          else setNotice('取消失败：' + ((j && j.error) || '未知'))
        } catch (e) {
          setNotice('取消失败：' + String((e && e.message) || e))
        }
      }

      const applyCaps = async () => {
        if (!capsProbe) return
        // v2.9.9（P2-5/P3）：ref 同步锁防双击；await 后加 panelAliveRef 守卫
        if (capsProbeLockRef.current) return
        capsProbeLockRef.current = true
        setCapsBusy('apply')
        try {
          const j = await getJson(API + '/caps-apply', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              caps: capsProbe.caps,
              role: capsProbe.role,
              models: (capsProbe.caps.models || []).map(function (mm, mi) {
                var raw = tagDraft[mi] !== undefined ? tagDraft[mi] : (mm.tags || []).join(', ')
                return Object.assign({}, mm, { tags: parseTags(raw) })
              }),
              allowUnverifiedHighRisk: !!capsProbe.allowHighRisk,
            }),
          })
          if (!panelAliveRef.current) return
          if (!j || !j.ok) {
            setNotice('保存能力卡失败：' + ((j && j.error) || '未知'))
            return
          }
          setNotice(j.modelsDropped > 0 ? ('能力卡已保存；超出上限（最多 80 条 / 约 7.0KB）的 ' + j.modelsDropped + ' 个模型（含标签）被截掉') : '能力卡已保存到看板')
          setCapsProbe(null)
          setTagDraft({})
          setCapsBase('')
          setTick((x) => x + 1)
        } catch (e) {
          if (!panelAliveRef.current) return
          setNotice('保存能力卡失败：' + ((e && e.message) || e))
        } finally {
          capsProbeLockRef.current = false
          if (panelAliveRef.current) setCapsBusy('')
        }
      }

      // v2.6.13：标题旁的版本 pill —— 常显，不依赖自检横幅是否渲染。
      //   · doctor 回来了就用它报的运行版本，没回来用 CLIENT_VERSION 兜底；
      //   · 磁盘版本与运行版本不同 ⇒ 追加黄色「→ 磁盘 vX」（说明要重启 DSH 才生效）；
      //   · 有更新 ⇒ 追加蓝色「↑ vX」；
      //   · 点一下 = 立刻重新拉一轮 doctor（不用等 30 秒轮询）。
      const doctorOffline = Boolean(doctor && doctor.ok === false && !doctor.version)
      const verRunning = (doctor && doctor.version) || CLIENT_VERSION
      const verDisk = doctor && doctor.installedVersion ? String(doctor.installedVersion) : ''
      const verLatest = doctor && doctor.updateAvailable && doctor.latestVersion ? String(doctor.latestVersion) : ''
      const verSkew = Boolean(verDisk) && verDisk !== verRunning
      const verTitle = [
        '插件 v' + verRunning + (doctorOffline ? '（自检离线）' : ''),
        verSkew ? '磁盘已安装 v' + verDisk + '（重启 DSH 后生效）' : '',
        verLatest ? '有新版本 v' + verLatest : '',
        doctor && doctor.role && doctor.role !== 'worker-pull' ? '角色 ' + doctor.role : '',
        verLatest ? '点击查看升级指引' : '点击重新自检',
      ]
        .filter(Boolean)
        .join('　·　')
      const onVersionPillAction = (e) => {
        if (verLatest) {
          openUpdateGuide(e && e.currentTarget)
        } else {
          startSelfCheck()
        }
      }
      const selfCheckBusy = selfCheck.phase === 'pending'
      const versionPill = h(
        'button',
        {
          type: 'button',
          className: 'dsb-pill dsb-v',
          'aria-label': verLatest
            ? ('插件 v' + verRunning + '，有新版本 v' + verLatest + '，点击查看升级指引')
            : ('插件 v' + verRunning + '，点击重新自检'),
          ...(verLatest ? { 'aria-expanded': updateGuideOpen ? 'true' : 'false', 'aria-controls': 'dsb-update-guide-panel' } : {}),
          ...(selfCheckBusy ? { 'aria-busy': 'true' } : {}),
          title: verTitle,
          onClick: onVersionPillAction,
          onKeyDown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onVersionPillAction(e)
            }
          },
        },
        '插件 v' + verRunning,
        doctorOffline ? h('span', { className: 'dsb-v-skew' }, '（自检离线）') : null,
        verSkew ? h('span', { className: 'dsb-v-skew' }, '→ 磁盘 v' + verDisk) : null,
        verLatest ? h('span', { className: 'dsb-v-new' }, '↑ v' + verLatest) : null,
      )

      return h(
        'div',
        { className: 'dsb-root', role: 'region', 'aria-label': '多机调度台', 'data-theme': theme, style: { ['--dsb-fs']: fs + 'px' } },
        h(
          'div',
          { className: 'dsb-head' },
          h(
            'div',
            { className: 'dsb-brand' },
            h('h1', { className: 'dsb-title' }, '多机调度台'),
            versionPill,
            h(
              'span',
              {
                className: 'dsb-selfcheck' + (selfCheck.phase && selfCheck.phase !== 'idle' ? ' dsb-selfcheck-' + selfCheck.phase : ''),
                role: 'status',
                'aria-live': 'polite',
                title: selfCheck.detail || undefined,
              },
              selfCheckBusy ? h('span', { className: 'dsb-spin', 'aria-hidden': 'true' }) : null,
              selfCheck.text || '',
            ),
            h('span', { className: 'dsb-sub' }, (data ? 'dsh-job-board · ' + ((Array.isArray(data.machines) ? data.machines : []).filter(function (m) { return m && m.online && String(m.id || '').toLowerCase() !== 'host' }).length) + ' 台副机在线' : 'dsh-job-board')),
          ),
          h(
            'div',
            { className: 'dsb-meta' },
          h('span', { className: 'dsb-pill dsb-q' }, '待办 ', h('b', null, counts.queued)),
          h('span', { className: 'dsb-pill dsb-r' }, '进行 ', h('b', null, counts.running)),
          h('span', { className: 'dsb-pill dsb-d' }, '完成 ', h('b', null, counts.done)),
          h('span', { className: 'dsb-pill dsb-b' }, '打回 ', h('b', null, counts.bad)),
          ),
          h(
            'div',
            { className: 'dsb-acts' },
          h('div', { className: 'dsb-sp' }),
          h(
            'span',
            { className: 'dsb-pill', title: data && data.board ? data.board : '' },
            data && data.updatedAgeSec != null ? '更新 ' + ago(data.updatedAgeSec) : '未连接',
          ),
          h('button', { className: 'dsb-btn', title: '切换深色 / 浅色主题', 'aria-label': '切换深色或浅色主题', 'aria-pressed': theme === 'light', onClick: toggleTheme }, theme === 'light' ? '☀' : '☾'),
          h('button', { className: 'dsb-btn', title: '字号：点一下换一档', 'aria-label': '调整字号', onClick: bump }, '字号+'),
                      h('button', {
              className: 'dsb-btn',
              title: '\u7701\u4e00\u884c\uff1a\u628a\u4fa7\u680f\u7684\u300c\u8fdc\u7a0b\u540c\u4e8b\u300d\u6536\u8d77\u6765\uff08\u529f\u80fd\u5df2\u5e76\u5165\u672c\u9875\uff09',
              'aria-pressed': mergeOnState,
              onClick: function () {
                const next = !mergeOnState
                setMergeOnState(next)
                try { if (window.__dsbMergeEntry) window.__dsbMergeEntry(next) } catch (e) { /* 忽略 */ }
              },
            }, mergeOnState ? '\u7701\u884c:\u5f00' : '\u7701\u884c:\u5173'),h('button', { className: 'dsb-btn', title: '\u663e\u793a/\u9690\u85cf\u684c\u5ba0', 'aria-label': '显示或隐藏桌宠', 'aria-pressed': petVisible, onClick: function () { setPetVisible(function (v) { return !v }); window.dispatchEvent(new CustomEvent('dsh-board-pet-toggle')) } }, '\u{1F41F}'),
          h('button', { className: 'dsb-btn', title: '测本机的工作能力（首版视频三类，约 40 秒）', onClick: openWorkloadProbe }, '能力探测'),
          h('button', { className: 'dsb-btn', title: '可选：给本机做一次带负载的稳定性压测（默认不做，可能让老硬件吃不消）', onClick: () => setStressOpen(true) }, '压测'),
          h('button', {
            className: 'dsb-btn',
            title: '给本机起一个显示名（只改显示，不改机器身份）',
            onClick: () => {
              setAliasDraft((meLabel && meLabel !== ident.machine) ? meLabel : '')
              setRenaming(!renaming)
            },
          }, '改名'),
          h('button', { className: 'dsb-btn', title: '重新打开工作能力评估', onClick: () => setAssessHidden(false) }, '评估'),
          h('button', {
            className: 'dsb-btn dsb-pair-btn',
            disabled: !!(doctor && (doctor.solo || (doctor.pairing && doctor.pairing.available === false))),
            title: (doctor && doctor.pairing && !doctor.pairing.available && doctor.pairing.hint)
              ? doctor.pairing.hint
              : (doctor && doctor.solo
                  ? '当前为 solo 本机板（127.0.0.1），不支持手机扫码接入'
                  : '手机扫码配对（生成一次性二维码）'),
            'aria-label': '手机扫码配对',
            onClick: openPairModal,
          }, '📱'),
          h('button', { className: 'dsb-btn', onClick: () => setTick((t) => t + 1) }, '刷新'),
          ),
        ),
        renaming
          ? h(
              'div',
              { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' } },
              h('span', { style: { opacity: 0.75 } }, '本机显示名（身份 ' + (ident && ident.machine ? ident.machine : '?') + ' 不变）'),
              h('input', {
                value: aliasDraft,
                maxLength: 32,
                placeholder: '留空 = 用电脑名',
                'aria-label': '本机显示名',
                onChange: (e) => setAliasDraft(e.target.value),
                style: { padding: '4px 8px', minWidth: 180, background: 'var(--dsb-bg1)', color: 'var(--dsb-fg)', border: '1px solid var(--dsb-bd)', borderRadius: 6 },
              }),
              h('button', { className: 'dsb-btn', onClick: saveAlias }, '保存'),
              h('button', { className: 'dsb-btn', onClick: () => setRenaming(false) }, '取消'),
            )
          : null,
        wlOpen
          ? h(
              'div',
              {
                className: 'dsb-modal',
                onKeyDown: makeDialogKeyHandler(wlDialogRef, () => setWlOpen(false)),
                onClick: () => setWlOpen(false),
              },
              h(
                'div',
                { className: 'dsb-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dsb-wl-title', ref: wlDialogRef, tabIndex: -1, onClick: (e) => e.stopPropagation() },
                h('h3', { id: 'dsb-wl-title' }, '能力探测（只测本机）'),
                h('p', null, '每类跑一个固定小样本，结果写进本机能力卡；派工时按这些实测值估算 ETA。补帧最慢（约 40–90 秒），其余几秒。'),
                (wlCatalog || []).filter((w) => w.enabled).map((w) =>
                  h(
                    'label',
                    { key: w.id, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '3px 0' } },
                    h('input', {
                      type: 'checkbox',
                      'aria-label': '选择探测项 ' + String(w.name || w.id || ''),
                      checked: !!wlSel[w.id],
                      disabled: wlRun.busy,
                      onChange: (e) => setWlSel(Object.assign({}, wlSel, { [w.id]: e.target.checked })),
                    }),
                    h('span', null, w.name),
                    h('span', { className: 'muted', style: { marginLeft: 'auto' } }, '约 ' + w.estSec + 's'),
                    wlRun.done[w.id]
                      ? h('span', { style: { minWidth: 150, textAlign: 'right', color: wlRun.done[w.id].ok ? 'var(--dsb-ok)' : 'var(--dsb-bad)' } },
                          wlRun.done[w.id].ok
                            ? (wlRun.done[w.id].value + ' ' + wlRun.done[w.id].unit +
                              (wlRun.done[w.id].maxStreams && wlRun.done[w.id].aggregate ? ' · ' + wlRun.done[w.id].maxStreams + ' 路 ' + wlRun.done[w.id].aggregate + ' ' + wlRun.done[w.id].unit : ''))
                            : '失败')
                      : h('span', { style: { minWidth: 92 } }),
                  ),
                ),
                Object.keys(wlRun.done || {}).map((id) => {
                  const d = wlRun.done[id]
                  return d.ok ? null : h('p', { key: 'err-' + id, style: { color: 'var(--dsb-bad)', margin: 0 } }, id + '：' + (d.error || '失败'))
                }),
                wlNote ? h('p', { className: 'muted' }, wlNote) : null,
                wlRun.busy ? h('p', null, '正在测：' + (wlRun.current || '…') + '（关掉窗口不影响，探测会继续跑完）') : null,
                (function () {
                  var entries = Object.keys(wlRun.done || {}).map(function (k) { return wlRun.done[k] })
                  var doneN = entries.length
                  var okN = entries.filter(function (d) { return d && d.ok === true }).length
                  var failedN = doneN - okN
                  var list = (wlCatalog || []).filter(function (w) { return w.enabled && wlSel[w.id] })
                  var pendingN = list.filter(function (w) { return !wlRun.done[w.id] }).length
                  var covered = list.length > 0 && pendingN === 0
                  var finished = doneN > 0 && !wlRun.busy && covered
                  var tone = failedN === 0 ? 'var(--dsb-ok)' : (okN === 0 ? 'var(--dsb-bad)' : 'var(--dsb-warn)')
                  var text = failedN === 0
                    ? '已完成，结果已写入本机能力卡'
                    : (okN === 0 ? '探测全部失败，未写入本机能力卡' : '已完成：' + okN + ' 项已写入，' + failedN + ' 项失败未写入')
                  if (!finished && !wlRun.busy && doneN > 0) {
                    tone = 'var(--dsb-warn)'
                    text = pendingN > 0
                      ? '上次结果仍保留；本次勾选还有 ' + pendingN + ' 项未测'
                      : '上次结果仍保留；当前未勾选任何项'
                  }
                  return h(
                    'div',
                    { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center', marginTop: 4 } },
                    (finished || (!wlRun.busy && doneN > 0)) ? h('span', { className: 'muted', style: { marginRight: 'auto', color: tone } }, text) : null,
                    h('button', { className: 'dsb-btn', onClick: () => setWlOpen(false) }, '关闭'),
                    (finished || wlRun.busy) ? h('button', { className: 'dsb-btn', disabled: wlRun.busy, onClick: runWorkloadProbe }, '重新探测') : null,
                    h(
                      'button',
                      { className: 'dsb-btn on', disabled: wlRun.busy, onClick: () => { if (finished) setWlOpen(false); else runWorkloadProbe() } },
                      wlRun.busy ? '探测中…' : (finished ? '完成' : '开始探测'),
                    ),
                  )
                })(),
              ),
            )
          : null,
        stressOpen
          ? h(
              'div',
              {
                className: 'dsb-modal',
                onKeyDown: makeDialogKeyHandler(stressDialogRef, () => setStressOpen(false)),
                onClick: () => setStressOpen(false),
              },
              h(
                'div',
                { className: 'dsb-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dsb-stress-title', ref: stressDialogRef, tabIndex: -1, onClick: (e) => e.stopPropagation() },
                h('h3', { id: 'dsb-stress-title' }, '稳定性压测（可选，只测本机）'),
                h('p', null, '会跑 NVENC 编码 + 多路补帧，观察温度、降频、吞吐漂移与新增硬件错误。老硬件可能吃不消；默认不做，随时可取消。'),
                h(
                  'div',
                  { style: { display: 'flex', gap: 14, flexWrap: 'wrap', margin: '6px 0' } },
                  [['quick', '快速 3 分钟'], ['standard', '标准 10 分钟'], ['deep', '深度 60 分钟']].map(([id, label]) =>
                    h('label', { key: id, style: { display: 'flex', gap: 6, alignItems: 'center' } },
                      h('input', { type: 'radio', name: 'stressmode', 'aria-label': label, checked: stressMode === id, disabled: stressActive, onChange: () => setStressMode(id) }),
                      h('span', null, label),
                    ),
                  ),
                ),
                stressRes
                  ? h('div', { style: { marginTop: 8, padding: 8, border: '1px solid var(--dsb-bd)', borderRadius: 8, background: 'var(--dsb-bg2)' } },
                      h('div', { style: { fontWeight: 600 } },
                        stressRes.cancelled ? '已取消' : (stressRes.result ? (stressRes.result.error ? String(stressRes.result.error) : (stressRes.ok && stressRes.result.ok ? '通过' : '未通过')) : String(stressRes.error || '没有拿到结果')),
                        stressRes.saved ? ' · 已写入能力卡' : '',
                      ),
                      stressRes.result
                        ? h('div', { className: 'muted', style: { marginTop: 4 } },
                            '最高温度 ' + (stressRes.result.maxTempC == null ? '—' : stressRes.result.maxTempC + '°C') +
                            ' · 吞吐漂移 ' + (stressRes.result.driftPct == null ? '—' : stressRes.result.driftPct + '%') +
                            (Array.isArray(stressRes.result.reasons) && stressRes.result.reasons.length ? ' · ' + stressRes.result.reasons.join('；') : ''),
                          )
                        : h('div', { className: 'muted', style: { marginTop: 4 } }, String(stressRes.error || '没有拿到结果')),
                    )
                  : null,
                stressActive
                  ? h('p', { className: 'muted' }, '压测进行中；可以关掉窗口，也可以点“取消压测”。')
                  : null,
                h(
                  'div',
                  { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 } },
                  h('button', { className: 'dsb-btn', onClick: () => setStressOpen(false) }, '关闭'),
                  stressActive ? h('button', { className: 'dsb-btn', onClick: cancelStressNow }, '取消压测') : null,
                  h('button', { className: 'dsb-btn on', disabled: stressActive, onClick: runStressNow }, stressActive ? '压测中…' : '开始压测'),
                ),
              ),
            )
          : null,
        pairOpen
          ? h(
              'div',
              {
                className: 'dsb-modal',
                onKeyDown: makeDialogKeyHandler(pairDialogRef, closePairModal),
                onClick: closePairModal,
              },
              h(
                'div',
                { className: 'dsb-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dsb-pair-title', ref: pairDialogRef, tabIndex: -1, onClick: (e) => e.stopPropagation() },
                h('h3', { id: 'dsb-pair-title' }, '手机扫码配对'),
                h('p', { className: 'muted' }, '使用 HarmonyOS App 扫描二维码即可直连板子，二维码内不含长期 token。'),
                h(
                  'div',
                  { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '8px 0' } },
                  h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                    h('span', null, '角色'),
                    h('select', {
                      'aria-label': '配对角色',
                      value: pairRole,
                      disabled: pairBusy,
                      onChange: (e) => {
                        const nr = e.target.value
                        setPairRole(nr)
                        requestPairCode(nr, pairLanIp)
                      },
                      style: { padding: '4px 8px', background: 'var(--dsb-bg1)', color: 'var(--dsb-fg)', border: '1px solid var(--dsb-bd)', borderRadius: 6 },
                    },
                      h('option', { value: 'operator' }, 'operator（读全板 + 建单）'),
                      h('option', { value: 'viewer' }, 'viewer（只读全板）'),
                    ),
                  ),
                  (pairData && Array.isArray(pairData.lan_urls) && pairData.lan_urls.length > 1)
                    ? h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                        h('span', null, '局域网地址'),
                        h('select', {
                          'aria-label': '局域网地址',
                          value: pairLanIp,
                          disabled: pairBusy,
                          onChange: (e) => {
                            const ni = e.target.value
                            setPairLanIp(ni)
                            requestPairCode(pairRole, ni)
                          },
                          style: { padding: '4px 8px', background: 'var(--dsb-bg1)', color: 'var(--dsb-fg)', border: '1px solid var(--dsb-bd)', borderRadius: 6 },
                        },
                          pairData.lan_urls.map((u) => h('option', { key: u.ip, value: u.ip }, asText(u.label))),
                        ),
                      )
                    : null,
                ),
                pairErr
                  ? h('div', { role: 'alert', 'aria-live': 'assertive', style: { padding: 8, border: '1px solid var(--dsb-bad)', borderRadius: 8, color: 'var(--dsb-bad)', marginBottom: 8 } }, pairErr)
                  : null,
                pairNotice
                  ? h('div', { className: 'muted', role: 'status', 'aria-live': 'polite', style: { marginBottom: 8 } }, pairNotice)
                  : null,
                (() => {
                  const rem = pairData ? Math.max(0, Number(pairData.expires_at || 0) - pairNowSec) : 0
                  // v2.9.2（R2）：倒计时归零后隐藏二维码，避免继续扫过期码。
                  if (!pairData || !pairData.svg) {
                    if (pairBusy) return h('p', { className: 'muted' }, '正在生成配对二维码…')
                    return pairErr ? h('p', { className: 'muted' }, '暂无可用二维码，请点「换一张」') : null
                  }
                  if (rem <= 0) return h('div', { className: 'muted', style: { margin: '8px 0' } }, '二维码已过期，请点击「换一张」')
                  return h(
                      'div',
                      { style: { display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', margin: '8px 0' } },
                      h('img', {
                        alt: '配对二维码',
                        src: 'data:image/svg+xml;utf8,' + encodeURIComponent(pairData.svg),
                        style: { width: 180, height: 180, background: '#ffffff', padding: 6, borderRadius: 8, border: '1px solid var(--dsb-bd)' },
                      }),
                      h(
                        'div',
                        { style: { flex: '1 1 200px', minWidth: 0 } },
                        h('div', { style: { marginBottom: 6 } }, h('span', { className: 'muted' }, '板子地址：'), h('code', null, asText(pairData.payload && pairData.payload.u ? pairData.payload.u : ''))),
                        h('div', { style: { marginBottom: 6 } }, h('span', { className: 'muted' }, '配对码：'), h('b', null, asText(pairData.code || ''))),
                        // v2.10.3：以前的只读密码框只是硬编码的 ****************（假密码框，读屏/浏览器还会提示"已保存密码"）。
                        // 改为一句如实的说明：明文凭据不在这里展示或回显。
                        h('div', { className: 'muted', style: { marginBottom: 6, fontSize: 'calc(var(--dsb-fs) - 3px)', lineHeight: 1.5 } },
                          '一次性设备令牌仅在手机扫码兑换成功后下发，此处不展示或保存明文凭据。'),
                        h('div', { className: 'muted' }, '有效倒计时：' + rem + ' 秒'),
                      ),
                    )
                })(),
                (pairData && Array.isArray(pairData.warnings) && pairData.warnings.length)
                  ? h('div', { style: { marginTop: 6, padding: 8, border: '1px solid var(--dsb-bd)', borderRadius: 8, background: 'var(--dsb-bg2)' } },
                      pairData.warnings.map((w) => h('div', { key: 'pw-' + String(w), className: 'muted' }, '• ' + w)),
                    )
                  : null,
                h(
                  'div',
                  { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 } },
                  h('button', { className: 'dsb-btn', onClick: closePairModal }, '关闭'),
                  h('button', { className: 'dsb-btn on', disabled: pairBusy, onClick: () => requestPairCode(pairRole, pairLanIp) }, pairBusy ? '生成中…' : '换一张'),
                ),
              ),
            )
          : null,
        // v2.7.4（UI-1）：评估卡四态 —— loading / error 两个态有专属卡片，任何路径都不会永久转圈
        assessPhase === 'loading'
          ? h(
              'div',
              {
                style: {
                  border: '1px solid var(--dsb-warn)',
                  background: 'rgba(var(--dsb-warn-rgb),0.10)',
                  borderRadius: 8,
                  padding: '10px 12px',
                  marginBottom: 10,
                },
              },
              h(
                'div',
                { style: { fontWeight: 600, marginBottom: 4 } },
                '正在评估本机工作能力…（最长 ' + Math.round(ASSESS_TIMEOUT_MS / 1000) + ' 秒，超时会自动停下并提示重试，不会一直转圈）',
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 8, marginTop: 10 } },
                h('button', { className: 'dsb-btn dsb-assess-cancel', onClick: cancelAssess }, '取消'),
              ),
            )
          : assessPhase === 'error'
          ? h(
              'div',
              {
                style: {
                  border: '1px solid var(--dsb-bad)',
                  background: 'rgba(var(--dsb-bad-rgb),0.08)',
                  borderRadius: 8,
                  padding: '10px 12px',
                  marginBottom: 10,
                },
              },
              h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '评估没有完成'),
              h(
                'div',
                { style: { opacity: 0.85, lineHeight: 1.7, fontSize: 'calc(var(--dsb-fs) - 1px)' } },
                assessErr,
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 8, marginTop: 10 } },
                h('button', { className: 'dsb-btn dsb-assess-retry', onClick: runAssess }, '重试'),
                h(
                  'button',
                  {
                    className: 'dsb-btn',
                    onClick: () => {
                      setAssessPhase('idle')
                      setAssessErr('')
                    },
                  },
                  '关闭',
                ),
              ),
            )
          : needsAssessEff && assessPhase === 'idle'
          ? h(
              'div',
              {
                style: {
                  border: '1px solid var(--dsb-warn)',
                  background: 'rgba(var(--dsb-warn-rgb),0.10)',
                  borderRadius: 8,
                  padding: '10px 12px',
                  marginBottom: 10,
                },
              },
              h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '这台机器（' + (meLabel || '?') + '）还没做过工作能力评估'),
              h(
                'div',
                { style: { opacity: 0.8, lineHeight: 1.7, fontSize: 'calc(var(--dsb-fs) - 1px)' } },
                '评估一次，主机就知道这台机器适合接什么活（CPU / 内存 / 磁盘 / PowerShell / ffmpeg / Python / GPU）。只测本机，不传文件。',
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 8, marginTop: 10 } },
                h('button', { className: 'dsb-btn', disabled: assessPhase === 'loading', onClick: runAssess }, assessPhase === 'loading' ? '评估中…' : '开始评估'),
                h(
                  'button',
                  {
                    className: 'dsb-btn',
                    // v2.7.4（UI-2）：「稍后」按机器记一轮，否则 15s 轮询立刻翻回引导卡（原有缺陷顺带修）
                    onClick: () => {
                      setAssessLater(ident.machine)
                      setIdent(Object.assign({}, ident, { needsAssessment: false }))
                    },
                  },
                  '稍后',
                ),
              ),
            )
          : showAssessBar
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                    border: '1px solid var(--dsb-bd)',
                    borderRadius: 8,
                    padding: '7px 10px',
                    marginBottom: 10,
                    fontSize: 'calc(var(--dsb-fs) - 1px)',
                  },
                },
                h('span', { style: { opacity: 0.75 } }, (meLabel || '本机') + ' · 工作能力'),
                h(
                  'span',
                  { style: { opacity: 0.95 } },
                  capsForBar
                    ? [
                        String(capsForBar.os || '').replace('Windows ', 'Win'),
                        (capsForBar.cores || '?') + ' 核',
                        (capsForBar.memGB || '?') + 'G 内存',
                        '余 ' + (capsForBar.freeDiskGB || '?') + 'G',
                        capsForBar.features && capsForBar.features.pwsh ? 'pwsh ' + capsForBar.features.pwsh : '无 pwsh',
                        capsForBar.features && capsForBar.features.ffmpeg ? 'ffmpeg' : '无 ffmpeg',
                        capsForBar.features && capsForBar.features.python ? 'Python ' + capsForBar.features.python : '',
                        capsForBar.features && capsForBar.features.gpu ? String(capsForBar.features.gpu).slice(0, 28) : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : ident
                      ? '（清单为空，点右按钮重测）'
                      : '评估完成，能力清单待 /identity 刷新',
                ),
                h('span', { style: { opacity: 0.78, marginLeft: 'auto' } }, assessAtShown ? '评估于 ' + new Date(assessAtShown).toLocaleString() : ''),
                h('button', { className: 'dsb-btn', disabled: assessPhase === 'loading', onClick: runAssess }, assessPhase === 'loading' ? '评估中…' : '重新评估'),
              )
            : null,
        (doctorIssues.length || (doctor && doctor.ok === false))
          ? !doctorOpen && !doctorOffline && doctorIssues.length
            ? // v2.7.5（U1）：收缩态 —— 单行摘要，整条可点展开；键盘 Enter/Space 同效（WCAG 2.1.1）
              h(
                'div',
                {
                  className: 'dsb-doctor-collapsed',
                  role: 'button',
                  tabIndex: 0,
                  'aria-expanded': 'false',
                  title: '点击展开自检详情',
                  style: {
                    borderLeft: '3px solid ' + (doctorHasError ? 'var(--dsb-bad)' : 'var(--dsb-warn)'),
                    background: doctorHasError ? 'rgba(var(--dsb-bad-rgb),0.08)' : 'rgba(var(--dsb-warn-rgb),0.08)',
                    padding: '4px 12px',
                    marginBottom: 10,
                    lineHeight: 1.7,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    fontSize: 'calc(var(--dsb-fs) - 1px)',
                  },
                  onClick: toggleDoctor,
                  onKeyDown: function (e) {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      toggleDoctor()
                    }
                  },
                },
                h('span', { style: { fontWeight: 600 } }, '▸ 自检：' + doctorIssues.length + ' 项待处理（'),
                h('span', { style: doctorErrN > 0 ? { fontWeight: 700, color: 'var(--dsb-bad)' } : null }, doctorErrN + ' 错误'),
                h('span', null, ' / ' + doctorWarnN + ' 警告）'),
                doctor && doctor.version ? h('span', { style: { opacity: 0.78 } }, '插件 v' + doctor.version) : null,
                h('span', { style: { marginLeft: 'auto', opacity: 0.78, fontSize: 'calc(var(--dsb-fs) - 2px)' } }, '点击展开'),
              )
            : h(
                'div',
                {
                  style: {
                    borderLeft: '3px solid ' + (doctorHasError ? 'var(--dsb-bad)' : 'var(--dsb-warn)'),
                    background: doctorHasError ? 'rgba(var(--dsb-bad-rgb),0.08)' : 'rgba(var(--dsb-warn-rgb),0.08)',
                    padding: '8px 12px',
                    marginBottom: 10,
                    lineHeight: 1.7,
                  },
                },
                h(
                  'div',
                  { style: { fontWeight: 700, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h(
                    'span',
                    { style: { flex: '0 1 auto' } },
                    '自检：' + (doctorHasError ? '有错误' : '有警告'),
                    doctor && doctor.version ? '　插件 v' + doctor.version : '',
                    doctor && doctor.installedVersion && doctor.installedVersion !== doctor.version
                      ? '　（磁盘已装 v' + doctor.installedVersion + '，重启后生效）'
                      : '',
                    doctor && doctor.role && doctor.role !== 'worker-pull' ? '　角色 ' + doctor.role : '',
                  ),
                  // v2.9.7：仅真正自检不可用（doctorOffline）或无明细可收时不允许收起；可达但含 error 级检查项仍可收起
                  !doctorOffline && doctorIssues.length
                    ? h('button', { className: 'dsb-btn', style: { marginLeft: 'auto', padding: '1px 8px' }, onClick: toggleDoctor, 'aria-expanded': 'true', title: '收起自检详情' }, '收起 ▴')
                    : null,
                ),
                doctorIssues.map(function (c) {
                  return h(
                    'div',
                    { key: c.id, style: { fontSize: 'calc(var(--dsb-fs) - 2px)' } },
                    (c.level === 'error' ? '\u2715 ' : '! ') + c.message + (c.hint ? '\u3000\u2192 ' + c.hint : ''),
                  )
                }),
                doctor && doctor.ok === false && !doctorIssues.length
                  ? h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 2px)' } }, '\u2715 自检不可用：' + (doctor.error || '后端返回异常') + '\u3000\u2192 检查插件是否已加载 / 重启 DSH')
                  : null,
              )
          : null,
        doctor && doctor.updateAvailable && doctor.latestVersion && doctor.version
          ? h(
              'div',
              {
                style: {
                  borderLeft: '3px solid var(--dsb-accent)',
                  background: 'rgba(var(--dsb-accent-rgb),0.08)',
                  padding: '6px 10px',
                  marginBottom: 10,
                  fontSize: 'calc(var(--dsb-fs) - 2px)',
                  lineHeight: 1.7,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  flex: '0 0 auto',
                },
              },
              h(
                'span',
                { style: { flex: '1 1 260px' } },
                '发现新版本 v' + doctor.latestVersion + '（当前运行 v' + doctor.version + '）：控制台不会自动覆盖安装，请按官方路径升级后重启 DSH。',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsb-btn',
                  style: { padding: '2px 10px', flex: '0 0 auto' },
                  'aria-expanded': updateGuideOpen ? 'true' : 'false',
                  'aria-controls': 'dsb-update-guide-panel',
                  onClick: (e) => openUpdateGuide(e && e.currentTarget),
                },
                '查看升级指引',
              ),
            )
          : null,
        updateGuideOpen && verLatest
          ? (() => {
              const upgradeCmd = 'dsh plugin --profile <你的profile> add @wfcj/dsh-job-board@' + verLatest
              const releaseUrl = 'https://github.com/shaot92-del/dsh-job-board/releases/tag/v' + encodeURIComponent(verLatest)
              const copyUpgradeCmd = () => {
                if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                  navigator.clipboard.writeText(upgradeCmd).then(
                    () => { if (panelAliveRef.current) setUpdateCopyNotice('已复制升级命令') },
                    (e) => { if (panelAliveRef.current) setUpdateCopyNotice('复制失败：' + ((e && e.message) || '浏览器拒绝')) },
                  )
                } else {
                  if (panelAliveRef.current) setUpdateCopyNotice('当前环境不支持剪贴板 API，请手动复制上方命令')
                }
              }
              return h(
                'div',
                {
                  id: 'dsb-update-guide-panel',
                  className: 'dsb-card',
                  role: 'region',
                  'aria-labelledby': 'dsb-update-guide-title',
                  ref: updateDialogRef,
                  tabIndex: -1,
                  style: {
                    flex: '0 0 auto',
                    maxHeight: 'none',
                    overflow: 'visible',
                    marginBottom: 10,
                    padding: '12px 16px',
                    gap: 8,
                    border: '1px solid var(--dsb-accent)',
                    width: '100%',
                    maxWidth: '100%',
                    boxSizing: 'border-box',
                    boxShadow: 'none',
                  },
                  // v2.10.3（WCAG 2.1.2）：升级指引是页内 region，不是模态对话框。
                  // 旧版用 makeDialogKeyHandler 把 Tab 拦截在面板内形成焦点陷阱；这里只处理 Escape 关闭，Tab 正常离开。
                  onKeyDown: (e) => {
                    if (e && e.key === 'Escape') {
                      if (typeof e.preventDefault === 'function') e.preventDefault()
                      if (typeof e.stopPropagation === 'function') e.stopPropagation()
                      closeUpdateGuide(e)
                    }
                  },
                },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('h3', { id: 'dsb-update-guide-title', style: { margin: 0, flex: '1 1 auto' } }, '插件升级指引'),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsb-btn',
                      style: { padding: '2px 10px' },
                      onClick: () => {
                        setTick((t) => t + 1)
                        setUpdateCopyNotice('已重新触发版本自检')
                      },
                    },
                    '重新检查更新',
                  ),
                  h('button', { type: 'button', className: 'dsb-btn', style: { padding: '2px 10px' }, onClick: closeUpdateGuide }, '关闭'),
                ),
                h(
                  'div',
                  { style: { fontSize: 'calc(var(--dsb-fs) - 2px)', lineHeight: 1.55 } },
                  h(
                    'span',
                    { style: { fontWeight: 600, marginRight: 10 } },
                    '当前运行版本：v' + verRunning + '　·　最新版本：v' + verLatest + (verSkew ? '　·　磁盘已安装：v' + verDisk + '（重启 DSH 后生效）' : ''),
                  ),
                  h(
                    'span',
                    { className: 'muted' },
                    '本控制台不提供一键自更新，也不会自动执行本机安装命令。请按以下官方路径升级后重启 DSH：',
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'calc(var(--dsb-fs) - 2px)', lineHeight: 1.5 } },
                  h(
                    'div',
                    null,
                    h('strong', null, '方式一：DSH 原生插件详情 / 插件市场（推荐，适用于 npm 在线安装）'),
                    h('div', { className: 'muted' }, '在 DSH「插件管理 → 插件详情 / 插件市场」中执行在线升级，完成后重启 DSH。若本机是以 file: / 本地 tgz 离线方式安装，DSH 原生详情页不会显示在线更新区，请使用方式二或方式三。'),
                    getPluginNavigation()
                      ? h(
                          'div',
                          { style: { marginTop: 6 } },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dsb-btn',
                              style: { padding: '2px 10px' },
                              onClick: () => {
                                const nav = getPluginNavigation()
                                if (!nav) {
                                  setUpdateCopyNotice('当前宿主未提供原生插件详情入口，请使用方式二或方式三')
                                  return
                                }
                                try {
                                  nav.openBundle(PACKAGE_NAME)
                                } catch (err) {
                                  setUpdateCopyNotice('打开原生插件详情失败，请使用方式二或方式三')
                                }
                              },
                            },
                            '打开原生插件详情',
                          ),
                        )
                      : null,
                  ),
                  h(
                    'div',
                    null,
                    h('strong', null, '方式二：CLI 在线安装 / 升级命令（桌面端 profile 通常为 desktop，Web 端为 web）'),
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 3 } },
                      h('code', { style: { padding: '3px 8px', borderRadius: 6, background: 'var(--dsb-bg1)', border: '1px solid var(--dsb-bd)', fontFamily: 'ui-monospace,Consolas,monospace', wordBreak: 'break-all' } }, upgradeCmd),
                      h('button', { type: 'button', className: 'dsb-btn', style: { padding: '2px 10px' }, onClick: copyUpgradeCmd }, '复制升级命令'),
                    ),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
                    h('strong', null, '方式三：GitHub Releases 离线包'),
                    h('a', { href: releaseUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--dsb-accent)', textDecoration: 'underline' } }, '打开 GitHub Releases (v' + verLatest + ')'),
                  ),
                ),
                updateCopyNotice
                  ? h('div', { className: 'muted', role: 'status', 'aria-live': 'polite', style: { fontSize: 'calc(var(--dsb-fs) - 2px)' } }, updateCopyNotice)
                  : null,
              )
            })()
          : null,
        notice
          ? h(
              'div',
              { className: 'dsb-notice', role: 'status', 'aria-live': 'polite', style: { borderLeft: '3px solid var(--dsb-accent)', padding: '6px 10px', marginBottom: 10, opacity: 0.9, lineHeight: 1.6 } },
              notice,
              h('button', { className: 'dsb-btn', style: { marginLeft: 10, padding: '1px 8px' }, onClick: () => setNotice('') }, '知道了'),
            )
          : null,
        machines.length
          ? h('div', { style: { marginBottom: 12 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap', padding: '0 18px' } },
                h('span', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78 } }, '机器 · ' + machines.length + ' 台'),
                mCollapsed
                  ? h('span', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.8 } },
                      machines.map(function (m) {
                        const st = (m.caps || {}).stability || {}
                        const busy = machineBusyOf(tasks, m)
                        const flag = st.level === 'risky' ? ' ⚠风险' : st.level === 'watch' ? ' !注意' : st.level === 'unknown' ? ' ?未知' : ''
                        return mLabel(m.id) + (m.online ? ' ✓' : ' ✗') + (busy ? (' 在跑' + busy) : '') + flag
                      }).join(' · '))
                  : null,
                machineRisk
                  ? h('span', { style: { fontSize: 'calc(var(--dsb-fs) - 4px)', color: 'var(--dsb-bad)' } }, '有机器稳定性风险，已展开')
                  : null,
                h('span', { style: { marginLeft: 'auto' } }),
                h('button', {
                  className: 'dsb-btn',
                  style: { padding: '1px 8px', fontSize: 'calc(var(--dsb-fs) - 4px)' },
                  onClick: function () {
                    const v = !machinesCollapsed
                    setMachinesCollapsed(v)
                    try { window.localStorage.setItem('dsh-board-machines-collapsed', v ? '1' : '0') } catch (e) {}
                  },
                }, mCollapsed ? '展开机器卡' : '收起机器卡'),
              ),
              mCollapsed ? null : h(
              'div',
              { className: 'dsb-mach-grid', style: { display: 'flex', flexWrap: 'wrap', gap: 10 } },
              machines.map((m, mi) => {
                const caps = m.caps
                const live = m.live
                const bar = (pct, color) =>
                  h(
                    'div',
                    { style: { height: 5, background: 'var(--dsb-bg2)', borderRadius: 3, overflow: 'hidden', marginTop: 3 } },
                    h('div', {
                      style: { width: Math.max(0, Math.min(100, pct || 0)) + '%', height: '100%', background: color },
                    }),
                  )
                const rows = []
                if (live) {
                  rows.push(
                    h(
                      'div',
                      { key: 'mem', style: { fontSize: 'calc(var(--dsb-fs) - 2px)', opacity: 0.9, marginTop: 2 } },
                      '内存 ' + live.memUsedGB + '/' + live.memTotalGB + 'G',
                      h('span', { style: { opacity: 0.78, marginLeft: 6 } }, live.memPct + '%'),
                    ),
                  )
                  rows.push(bar(live.memPct, live.memPct > 85 ? 'var(--dsb-bad)' : live.memPct > 65 ? 'var(--dsb-warn)' : 'var(--dsb-ok)'))
                  rows.push(
                    h(
                      'div',
                      { key: 'cpu', style: { fontSize: 'calc(var(--dsb-fs) - 2px)', opacity: 0.9, marginTop: 7 } },
                      'CPU',
                      h(
                        'span',
                        { style: { opacity: 0.78, marginLeft: 6 } },
                        live.cpuPct >= 0 ? live.cpuPct + '%' : '测量中…',
                      ),
                      live.cores ? h('span', { style: { opacity: 0.78, marginLeft: 6 } }, live.cores + ' 核') : null,
                    ),
                  )
                  rows.push(
                    bar(
                      live.cpuPct >= 0 ? live.cpuPct : 0,
                      live.cpuPct > 85 ? 'var(--dsb-bad)' : live.cpuPct > 60 ? 'var(--dsb-warn)' : 'var(--dsb-accent)',
                    ),
                  )
                  rows.push(
                    h(
                      'div',
                      { key: 'disk', style: { fontSize: 'calc(var(--dsb-fs) - 2px)', opacity: 0.9, marginTop: 7 } },
                      '磁盘余 ' + live.freeDiskGB + 'G',
                      live.diskPct ? h('span', { style: { opacity: 0.78, marginLeft: 6 } }, '已用 ' + live.diskPct + '%') : null,
                    ),
                  )
                  rows.push(bar(live.diskPct || 0, 'var(--dsb-fg2)'))
                  rows.push(
                    h(
                      'div',
                      { key: 'meta', style: { marginTop: 7, opacity: 0.78, fontSize: 'calc(var(--dsb-fs) - 3px)' } },
                      '开机 ' + live.uptimeH + 'h · ' +
                        (m.liveAt ? ago(Math.max(0, Math.round(Date.now() / 1000 - m.liveAt))) + '前更新' : ''),
                    ),
                  )
                } else {
                  rows.push(
                    h(
                      'div',
                      { key: 'none', style: { opacity: 0.78, fontSize: 'calc(var(--dsb-fs) - 2px)', marginTop: 6, lineHeight: 1.6 } },
                      caps ? '等待实时指标（该机重启 DSH 后开始上报）' : '还没做工作能力评估',
                    ),
                  )
                }
                if (caps && Number(caps.schema) >= 2) {
                  const idn = caps.identity || {}
                  const g0 = (caps.gpu || [])[0] || {}
                  const encArr = ((caps.tools || {}).ffmpeg || {}).encoders
                  const encN = Array.isArray(encArr) ? encArr.length : 0
                  const models = (Array.isArray(caps.models) ? caps.models : []).filter(function (x) { return x && typeof x === 'object' })
                  const role = caps.roles && caps.roles[0] ? caps.roles[0].id : ''
                  const roleText = ({ primary: '主职', secondary: '副职', 'secondary-if-idle': '仅空闲', none: '不接' })[role] || ''
                  rows.push(
                    h('div', {
                      key: 'capsv2',
                      style: { marginTop: 7, fontSize: 'calc(var(--dsb-fs) - 3px)', lineHeight: 1.7, opacity: 0.82, borderTop: '1px dashed var(--dsb-bd)', paddingTop: 6 },
                    },
                      (idn.cpu ? String(idn.cpu).replace(/\s*\((R|TM)\)/g, '').replace(/\s*CPU\b/g, '').slice(0, 34) : '—') +
                      (idn.ramGB ? ' · ' + idn.ramGB + 'G' : '') +
                      (g0.name ? ' · ' + String(g0.name).replace('NVIDIA GeForce ', '') : ''),
                    ),
                    h('div', {
                      key: 'capsv2b',
                      style: { marginTop: 3, fontSize: 'calc(var(--dsb-fs) - 3px)', lineHeight: 1.7, opacity: 0.78 },
                    },
                      (Array.isArray(encArr) ? (encN + ' 编码器') : '编码器未上报') + ' · ' + (Array.isArray(caps.models) ? models.length + ' 个模型' : '模型未上报') +
                      (roleText ? ' · ' + roleText : '') +
                      (caps.allowUnverifiedHighRisk ? ' · 允许未验证' : ''),
                    ),
                  )
                  if (caps.stability) {
                    const st = caps.stability
                    const ev = st.events || {}
                    const lb = st.evidence && st.evidence.lastBurnIn
                    const lv = ({ good: '稳定', watch: '注意', risky: '风险', unknown: '未知（读取失败）' })[st.level] || String(st.level || '')
                    const wd = Number(st.windowDays) > 0 ? Number(st.windowDays) : 30
                    const parts = ['稳定性 ' + lv, wd + '天 TDR ' + (ev.tdr || 0), '蓝屏 ' + (ev.bugcheck || 0)]
                    if ((Number(ev.disk) || 0) + (Number(ev.ntfs) || 0) > 0) parts.push('磁盘错误 ' + ((Number(ev.disk) || 0) + (Number(ev.ntfs) || 0)))
                    if (Number(ev.kernelPower) > 0) parts.push('异常关机 ' + Number(ev.kernelPower))
                    if (Number(ev.whea) > 0) parts.push('WHEA ' + Number(ev.whea))
                    parts.push(lb ? '上次压测 ' + (lb.ok ? '通过' : '未通过') : '未压测')
                    rows.push(h('div', {
                      key: 'capsst',
                      style: { marginTop: 3, fontSize: 'calc(var(--dsb-fs) - 3px)', lineHeight: 1.7, opacity: 0.78 },
                    }, parts.join(' · ')))
                  }
                }
                const mid = mLabel(m.id)
                const busyN = machineBusyOf(tasks, m)
                const mPerf = f1PerfOf(m)
                const mFit = f1Fit({ mode: 'agent', model: '' }, m, (data && data.nodeModels) || null, busyN)
                const mEtaSec = f1LookupEtaSec(data, m, 'agent', '')
                const mReasonsText = (Array.isArray(mFit.reasons) ? mFit.reasons : []).map((r) => asText(r)).filter(Boolean).join('；')
                const mFitTitle = mReasonsText + (mEtaSec === null ? '（历史样本不足）' : '')
                rows.unshift(
                  h(
                    'div',
                    {
                      key: 'f1fit',
                      className: 'dsb-fit-row',
                      title: mFitTitle,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        marginTop: 4,
                        marginBottom: 4,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: 'var(--dsb-bg2)',
                        fontSize: 'calc(var(--dsb-fs) - 2px)',
                      },
                    },
                    h('span', null, '适配 '),
                    h('b', { style: { color: mFit.score >= 70 ? 'var(--dsb-ok)' : mFit.score >= 40 ? 'var(--dsb-warn)' : 'var(--dsb-fg2)' } }, String(mFit.score)),
                    h('span', { style: { opacity: 0.85 } }, ' · ' + fmtEta(mEtaSec)),
                  ),
                  h(
                    'div',
                    {
                      key: 'f1perf',
                      className: 'dsb-perf-row',
                      style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78, lineHeight: 1.5, marginBottom: 4 },
                    },
                    'CPU ' + (mPerf.cores !== null ? (mPerf.cores + '核') : '未知') +
                      ' · 内存余 ' + (mPerf.memFreeGb !== null ? (mPerf.memFreeGb + 'G') : '未知') +
                      ' · 磁盘余 ' + (mPerf.diskFreeGb !== null ? (mPerf.diskFreeGb + 'G') : '未知') +
                      ' · GPU ' + (mPerf.gpu ? String(mPerf.gpu).replace(/^NVIDIA GeForce\s+/i, '') : '未知') +
                      ' · 模型 ' + (mPerf.models !== null ? String(mPerf.models) : '未知'),
                  ),
                )
                return h(
                  'div',
                  {
                    key: String(m.id) + '#' + mi,
                    className: 'dsb-mach',
                    style: {
                      minWidth: 208,
                      flex: '1 1 208px',
                      border: m.online ? '1px solid var(--dsb-bd)' : '1px dashed var(--dsb-bd2)',
                      borderRadius: 10,
                      padding: '10px 12px 12px',
                      background: m.online ? 'var(--dsb-bg1)' : 'transparent',
                      // v2.10.3：离线卡不再整卡 50% 透明（文字/移除按钮对比度被压到不可读），用虚线边框 + 状态标签区分。
                      opacity: 1,
                    },
                  },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 } },
                    h('span', { className: 'dsb-dot ' + (m.online ? 'on' : 'off') }, m.online ? '\u2713' : '\u2717'),
                    h('b', { style: { fontSize: 'calc(var(--dsb-fs) + 1px)' } }, mid),
                    caps && caps.os
                      ? h('span', { style: { opacity: 0.78, fontSize: 'calc(var(--dsb-fs) - 3px)' } }, String(caps.os).replace('Windows ', 'Win'))
                      : null,
                    busyN
                      ? h(
                          'span',
                          { style: { marginLeft: 'auto', color: 'var(--dsb-warn)', fontSize: 'calc(var(--dsb-fs) - 3px)' } },
                          '在跑 ' + busyN,
                        )
                      : null,
                  ),
                  rows,
                  h(
                    'div',
                    { style: { display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' } },
                    h('button', {
                      className: 'dsb-btn',
                      style: { fontSize: 'calc(var(--dsb-fs) - 3px)', padding: '1px 8px' },
                      onClick: () => {
                        if (String(m.id) === String((ident && ident.machine) || '')) {
                          setAliasDraft((mid && mid !== m.id) ? mid : '')
                          setRenaming(true)
                          setCardRenameId('')
                          return
                        }
                        if (cardRenameId === String(m.id)) { setCardRenameId(''); return }
                        setCardRenameId(String(m.id))
                        setCardRenameDraft((m.name && m.name !== m.id) ? String(m.name) : '')
                      },
                    }, '改名'),
                    h('button', {
                      className: 'dsb-btn',
                      style: { fontSize: 'calc(var(--dsb-fs) - 3px)', padding: '1px 8px' },
                      onClick: () => setMachineDetail(String(m.id)),
                    }, '详情'),
                    h('button', {
                      className: 'dsb-btn',
                      style: { fontSize: 'calc(var(--dsb-fs) - 3px)', padding: '1px 8px' },
                      title: '把这台机器上的应急命令（启动 DSH / 看重启日志 / 回滚上一版）拷到剪贴板，到那台机器粘贴执行',
                      onClick: () => copyEmergency(String(m.id)),
                    }, '应急命令'),
                    String(m.id).toLowerCase() === String((ident && ident.machine) || '').toLowerCase()
                      ? h('button', {
                          className: 'dsb-btn',
                          style: { fontSize: 'calc(var(--dsb-fs) - 3px)', padding: '1px 8px' },
                          disabled: !!capsBusy,
                          onClick: () => runCapsProbe(String(m.id)),
                        }, capsBusy === String(m.id) ? '自检中…' : '配置自检')
                      : null,
                    !m.online
                      ? h('button', {
                          className: 'dsb-btn danger',
                          style: { fontSize: 'calc(var(--dsb-fs) - 3px)', padding: '1px 8px' },
                          disabled: !!cardBusy[String(m.id)], onClick: () => forgetMachine(String(m.id)),
                        }, '移除')
                      : null,
                  ),
                  // v2.7.21：升级/重启从底部小按钮行里拿出来，单独一行、加大点击区域。
                  String(m.id).toLowerCase() !== String((ident && ident.machine) || '').toLowerCase() && m.online
                    ? h(
                        'div',
                        { style: { display: 'flex', gap: 8, marginTop: 10 } },
                        h('button', {
                          // v2.10.3：安装更新是运维动作，不是主 CTA —— 降级为普通按钮，不与任务主操作抢层级。
                          className: 'dsb-btn',
                          style: { flex: '1 1 auto', minHeight: 30, padding: '6px 12px', fontSize: 'calc(var(--dsb-fs) - 1px)' },
                          disabled: !!nodeBusy[String(m.id)],
                          title: '把共享盘里最新的 wfcj-dsh-job-board-*.tgz 装到这台副机（停 DSH → 装 → 拉起；装完会告诉你要不要手动重启）',
                          onClick: () => nodeOp('node-upgrade', String(m.id)),
                        }, nodeBusy[String(m.id)] === 'node-upgrade' ? '已派发，等待验证…（最长 9 分钟）' : '安装更新'),
                        h('button', {
                          className: 'dsb-btn warn',
                          style: { flex: '0 0 auto', minHeight: 30, padding: '6px 12px', fontSize: 'calc(var(--dsb-fs) - 1px)', fontWeight: 600 },
                          disabled: !!nodeBusy[String(m.id)],
                          title: '远程重启这台副机的 DSH；完成后会显示实例号变化，确认这次是真重启',
                          onClick: () => nodeOp('node-restart', String(m.id)),
                        }, nodeBusy[String(m.id)] === 'node-restart' ? '重启中…' : '重启 DSH'),
                      )
                    : null,
                  nodeMsg[String(m.id)]
                    ? h('div', {
                        className: 'dsb-note',
                        style: {
                          marginTop: 6, fontSize: 'calc(var(--dsb-fs) - 2px)', lineHeight: 1.45,
                          padding: '6px 8px', borderRadius: 6, background: 'var(--dsb-bg2)',
                          whiteSpace: 'normal', wordBreak: 'break-word',
                        },
                      }, nodeMsg[String(m.id)])
                    : null,
                  cardRenameId === String(m.id)
                    ? h(
                        'div',
                        { style: { display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' } },
                        h('input', {
                          className: 'dsb-input',
                          style: { flex: '1 1 120px', padding: '2px 6px' },
                          maxLength: 32,
                          placeholder: '显示名（留空=电脑名）',
                          'aria-label': '机器显示名',
                          value: cardRenameDraft,
                          onChange: (e) => setCardRenameDraft(e.target.value),
                          onKeyDown: (e) => {
                            if (e.key === 'Enter') { e.preventDefault(); saveMachineAlias(String(m.id)) }
                            else if (e.key === 'Escape') { setCardRenameId(''); setCardRenameDraft('') }
                          },
                        }),
                        h('button', { className: 'dsb-btn', disabled: !!cardBusy[String(m.id)], onClick: () => saveMachineAlias(String(m.id)) }, '保存'),
                      )
                    : null,
                )
              }),
            )
            )
          : null,
        // v2.6.29（U-4）：本机 worker 小卡。enabled=false（workerMode=off / 未初始化）时整卡不渲染。
        workerOn
          ? h(
              'div',
              {
                className: 'dsb-worker-card',
                style: { marginBottom: 12, border: '1px solid var(--dsb-bd)', borderRadius: 10, padding: '8px 12px', background: 'var(--dsb-bg1)' },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('b', { style: { fontSize: 'calc(var(--dsb-fs) - 2px)' } }, 'worker'),
                h('span', { className: 'dsb-tag ' + (workerSt.running ? 'st-ok' : 'st-q') },
                  (workerSt.mode || workerStat.workerMode || '?') + (workerSt.running ? ' · 运行中' : ' · 未运行')),
                h('span', { style: { marginLeft: 'auto' } }),
                h('button', {
                  className: 'dsb-btn dsb-worker-drain',
                  title: '暂停接单：当前任务跑完后不再认领新任务（原有任务不受影响）',
                  disabled: !!workerBusy,
                  onClick: () => workerControl('drain'),
                }, workerBusy === 'drain' ? '暂停中…' : '暂停接单'),
                h('button', {
                  className: 'dsb-btn dsb-worker-resume',
                  title: '恢复接单：立刻重新参与认领',
                  disabled: !!workerBusy,
                  onClick: () => workerControl('resume'),
                }, workerBusy === 'resume' ? '恢复中…' : '恢复接单'),
              ),
              h('div', { style: { marginTop: 4, fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.85 } },
                '当前任务：' + (workerSt.currentTask
                  ? ((workerSt.currentTask.title || workerSt.currentTask.taskId) + '（' + workerSt.currentTask.taskId + '）')
                  : '空闲')),
              h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78 } },
                '下轮轮询：' + (Number.isFinite(Number(workerSt.nextPollMs)) ? (Math.max(0, Number(workerSt.nextPollMs)) / 1000).toFixed(1) + ' 秒后' : '—')),
              workerSt.lastError
                ? h('div', { style: { marginTop: 4, fontSize: 'calc(var(--dsb-fs) - 4px)', color: 'var(--dsb-warn)' } }, '最近错误：' + workerSt.lastError)
                : null,
              workerErr
                ? h('div', { style: { marginTop: 4, fontSize: 'calc(var(--dsb-fs) - 4px)', color: 'var(--dsb-bad)' } }, workerErr)
                : null,
            )
          : null,
        capsProbe
          ? h(
              'div',
              { style: { border: '1px solid var(--dsb-accent)', borderRadius: 10, marginBottom: 12, background: 'rgba(var(--dsb-accent-rgb),0.06)', maxHeight: 'min(80vh, 760px)', display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', borderBottom: '1px solid var(--dsb-bd)', flex: '0 0 auto', flexWrap: 'wrap' } },
                h('b', null, '能力自检结果 · ' + mLabel(capsProbe.machine)),
                h('span', { className: 'dsb-tag ' + ((capsProbe.caps.gaps || []).length ? 'st-q' : 'st-ok') },
                  (capsProbe.caps.gaps || []).length ? ((capsProbe.caps.gaps || []).length + ' 项待修') : '全部通过'),
                h('span', { style: { marginLeft: 'auto' } }),
                h('button', { className: 'dsb-btn', disabled: capsBusy === String(capsProbe.machine), onClick: () => runCapsProbe(String(capsProbe.machine)) }, capsBusy === String(capsProbe.machine) ? '检测中…' : '重新检测'),
              ),
              h('div', { style: { padding: '12px 16px', overflow: 'auto', flex: '1 1 auto' } },
                h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', lineHeight: 1.8 } },
                  'CPU ' + ((capsProbe.caps.identity || {}).cpu || '—') + ' · ' + ((capsProbe.caps.identity || {}).ramGB || '—') + ' GB · ' +
                  'GPU ' + (((capsProbe.caps.gpu || [])[0] || {}).name || '未检测到'),
                ),
                h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', lineHeight: 1.8, opacity: 0.78 } },
                  '编码器 ' + ((((capsProbe.caps.tools || {}).ffmpeg || {}).encoders || []).length) + ' 个 · ' +
                  '浏览器 ' + (((capsProbe.caps.tools || {}).browsers || []).length) + ' 个 · ' +
                  '本地模型 ' + ((capsProbe.caps.models || []).length) + ' 个',
                ),
                (capsProbe.caps.gaps || []).length
                  ? h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 4px)', color: 'var(--dsb-warn)', marginTop: 4 } },
                      '待修：' + (capsProbe.caps.gaps || []).map((g) => g.tool || g.why).join('、'))
                  : null,
                (capsProbe.caps.models || []).length
                  ? h('div', { style: { marginTop: 12 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                        h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78 } }, '模型与用途 · ' + (capsProbe.caps.models || []).length + ' 个'),
                        h('span', { style: { marginLeft: 'auto' } }),
                        (capsProbe.caps.models || []).length > 3
                          ? h('button', { className: 'dsb-btn', style: { padding: '1px 8px', fontSize: 'calc(var(--dsb-fs) - 4px)' }, onClick: function () { setCapsShowAll(function (v) { return !v }) } },
                              capsShowAll ? '收起 ↑' : '展开全部 ↓')
                          : null,
                      ),
                      h('div', { style: { marginTop: 6, maxHeight: capsShowAll ? 264 : 120, overflow: capsShowAll ? 'auto' : 'hidden' } },
                        (capsProbe.caps.models || []).slice(0, capsShowAll ? 999 : 3).map(function (mm, mi) {
                          var src = mm.source === 'bench' ? '实测' : mm.source === 'declared' ? '已声明' : '按名称推测'
  return h('div', { key: 'cm' + mi, style: { display: 'grid', gridTemplateColumns: 'minmax(120px, 1.6fr) auto minmax(140px, 1fr) 72px', gap: 8, alignItems: 'center', minHeight: 32, padding: '2px 0', borderBottom: '1px dashed var(--dsb-bd)' } },
                            h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: String(mm.id || '') + (mm.ctx ? ' · ctx ' + mm.ctx : '') }, String(mm.id || mm.model || '')),
                            h('span', { style: { fontSize: 'calc(var(--dsb-fs) - 5px)', opacity: mm.source === 'guessed' ? 0.78 : 0.85, whiteSpace: 'nowrap' } }, src),
                            h('input', {
                              className: 'dsb-input',
                              style: { minWidth: 0, width: '100%' },
                              placeholder: '标签，如 代码审查, 通用对话',
                              'aria-label': '模型用途标签 ' + String(mm.id || mm.model || ''),
                              title: '逗号分隔；失焦后生效',
                              value: tagDraft[mi] !== undefined ? tagDraft[mi] : (mm.tags || []).join(', '),
                              onChange: function (e) {
                                var v = e.target.value
                                setTagDraft(function (d) { var n = Object.assign({}, d); n[mi] = v; return n })
                              },
                              onBlur: function (e) {
                                var tags = parseTags(e.target.value)
                                setTagDraft(function (d) { var n = Object.assign({}, d); n[mi] = tags.join(', '); return n })
                                setCapsProbe(function (prev) {
                                  if (!prev) return prev
                                  var caps = Object.assign({}, prev.caps)
                                  var arr = (caps.models || []).slice()
                                  arr[mi] = Object.assign({}, arr[mi], { tags: tags })
                                  caps.models = arr
                                  return Object.assign({}, prev, { caps: caps })
                                })
                              },
                            }),
                            h('select', {
                              className: 'dsb-input',
                              style: { minWidth: 0, width: '100%' },
                              value: String(mm.location || ''),
                              'aria-label': '模型部署位置 ' + String(mm.id || mm.model || ''),
                              title: '位置：本机/局域网进免费分组，云端按量计费；只能往更贵方向改',
                              onChange: function (e) {
                                var loc = e.target.value
                                setCapsProbe(function (prev) {
                                  if (!prev) return prev
                                  var caps = Object.assign({}, prev.caps)
                                  var arr = (caps.models || []).slice()
                                  arr[mi] = Object.assign({}, arr[mi], { location: loc })
                                  caps.models = arr
                                  return Object.assign({}, prev, { caps: caps })
                                })
                              },
                            },
                              h('option', { value: '' }, '未定'),
                              h('option', { value: 'local' }, '本机'),
                              h('option', { value: 'lan' }, '局域网'),
                              h('option', { value: 'cloud' }, '云端')),
                          )
                        }),
                      ),
                    )
                  : h('div', { style: { marginTop: 12, padding: '16px 0', textAlign: 'center', fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78 } }, '未发现本地模型（可跳过）'),
                h('div', { style: { display: 'flex', gap: 6, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' } },
                  h('span', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78 } }, '角色'),
                  ['primary', 'secondary', 'secondary-if-idle', 'none'].map((r) =>
                    h('button', {
                      key: r,
                      className: 'dsb-btn',
                      style: { padding: '1px 8px', fontSize: 'calc(var(--dsb-fs) - 3px)', borderColor: capsProbe.role === r ? 'var(--dsb-accent)' : '', color: capsProbe.role === r ? 'var(--dsb-accent)' : '' },
                      onClick: () => setCapsProbe((p) => Object.assign({}, p, { role: r })),
                    }, ({ primary: '主职', secondary: '副职', 'secondary-if-idle': '仅空闲', none: '不接' })[r]),
                  ),
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 5, marginLeft: 8, fontSize: 'calc(var(--dsb-fs) - 3px)' } },
                    h('input', {
                      type: 'checkbox',
                      'aria-label': '允许高风险任务使用未验证模型',
                      checked: !!capsProbe.allowHighRisk,
                      onChange: (e) => setCapsProbe((p) => Object.assign({}, p, { allowHighRisk: e.target.checked })),
                    }),
                    '允许高风险任务使用未验证模型',
                  ),
                ),
                ((capsProbe.caps.models || []).length > 3 && !capsShowAll)
                  ? h('div', { style: { marginTop: 8, fontSize: 'calc(var(--dsb-fs) - 4px)', opacity: 0.78 } },
                      '另有 ' + String((capsProbe.caps.models || []).length - 3) + ' 个模型未展示' +
                      (function () {
                        var hidden = (capsProbe.caps.models || []).slice(3)
                        var risky = hidden.filter(function (mm) { return mm && (mm.source === 'guessed' || mm.location === 'cloud') })
                        return risky.length ? ('（含 ' + risky.length + ' 个按名称推测/云端）') : ''
                      })() +
                      '；展开后还能调它们的标签与位置')
                  : null,
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', borderTop: '1px solid var(--dsb-bd)', flex: '0 0 auto', flexWrap: 'wrap' } },
                h('span', { className: 'muted', style: { fontSize: 'calc(var(--dsb-fs) - 4px)' } }, '确认角色与标签后保存；保存后仍可重测'),
                h('span', { style: { marginLeft: 'auto' } }),
                h('button', { className: 'dsb-btn', disabled: capsBusy === 'apply', onClick: () => setCapsProbe(null) }, '取消'),
                h('button', { className: 'dsb-btn on', disabled: capsBusy === 'apply', style: { minWidth: 108 }, onClick: applyCaps }, capsBusy === 'apply' ? '保存中…' : '保存能力卡'),
              ),
            )
          : null,

        // v2.10.3（UI-P1-1）：移除与机器卡/机器列表完全重复的「节点 X/Y + 每机胶囊」横条，
        // 把垂直空间让给自检/升级告警下的任务列表；netErr 改为独立可见的告警条（见下），不再挤在胶囊里。
        // __R3_TEAM__ 一句话派工
        h(
          'div',
          { className: 'dsb-filt' },
          h('input', {
            className: 'dsb-input',
            style: { flex: '1 1 320px' },
            placeholder: '一句话派工：写清目标，回车或点「派工」选机器',
            'aria-label': '一句话派工目标',
            value: goal,
            onChange: (e) => setGoal(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter' && goal.trim() !== '') openDispatchModal() },
          }),
          h('button', { className: 'dsb-btn', disabled: goal.trim() === '', onClick: openDispatchModal }, '派工'),
        ),
        h(
          'div',
          { className: 'dsb-filt' },
          filtBtn('active', '未完成', activeList.length),
          filtBtn('done', '已完成', doneList.length),
          filtBtn('all', '全部', tasks.length),
          filtBtn('bad', '打回', badList.length),
          h('input', {
            className: 'dsb-input',
            'aria-label': '搜索任务（标题 / 备注 / 机器）',
            placeholder: '搜标题 / 备注 / 机器',
            value: q,
            onChange: (e) => setQ(e.target.value),
          }),
          // 清理入口：只对历史态任务开口子，running 永远不会被算进 cleanList
          h(
            'button',
            {
              className: 'dsb-btn danger',
              disabled: cleanList.length === 0,
              title: cleanList.length
                ? '把 ' + cleanList.length + ' 条未完成的历史任务归档（' +
                  (cleanClaimed ? cleanClaimed + ' 条已被认领，会先退占位；' : '') +
                  'running 不会被处理）'
                : '没有需要清理的历史任务',
              onClick: openClean,
            },
            cleanList.length ? '清理 ' + cleanList.length : '清理',
          ),
        ),
        error
          ? h('div', { className: 'dsb-err', role: 'alert', 'aria-live': 'assertive', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('span', null, asText(error)),
              data !== null && !degraded
                ? h('span', { className: 'muted', style: { fontSize: 'calc(var(--dsb-fs) - 3px)' } }, '（当前显示的是上次成功获取的数据，可能已过期）')
                : null,
              h('button', { className: 'dsb-btn', style: { padding: '2px 10px' }, onClick: () => setTick((t) => t + 1) }, '重试'),
            )
          : null,
        netErr
          ? h('div', { className: 'dsb-err dsb-neterr', role: 'alert', 'aria-live': 'assertive', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('span', { style: { overflowWrap: 'anywhere', wordBreak: 'break-word', minWidth: 0 } }, asText(netErr)),
              h('button', { className: 'dsb-btn', style: { marginLeft: 'auto', padding: '1px 8px' }, onClick: () => setNetErr('') }, '知道了'),
            )
          : null,
        actErr
          ? h('div', { className: 'dsb-err', role: 'alert', 'aria-live': 'assertive', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('span', null, asText(actErr)),
              h('button', { className: 'dsb-btn', style: { marginLeft: 'auto', padding: '1px 8px' }, onClick: () => setActErr('') }, '知道了'),
            )
          : null,
        !machines.length && data !== null
          ? h('div', { style: { padding: '10px 18px', fontSize: 'calc(var(--dsb-fs) - 2px)', opacity: 0.78, borderBottom: '1px solid var(--dsb-bd)' } },
              '机器 · 0 台 —— 尚未检测到副机在线。单机接单可在配置里设 workerMode: on；多机请在副机安装 @wfcj/dsh-job-board 并配置 boardUrl / machine / token。')
          : null,
        filter === 'done' && doneGap
          ? h(
              'div',
              { className: 'dsb-trunc' },
              '板子共有 ' +
                doneTotal +
                ' 条已完成任务，面板当前显示 ' +
                doneList.length +
                ' 条（刷新面板可重新同步）。',
            )
          : null,
        h(
          'div',
          { className: 'dsb-main' },
          filtered.length
            ? [
              ...filtered.slice(0, visibleLimit).map((t) =>
                h(
                  'div',
                  { key: t.id, className: 'dsb-row' + (t.status === 'done' ? ' is-done' : '') },
                  h('div', { className: 'dsb-id dsb-col-id' }, t.id.replace(/^ui-/, '')),
                  h(
                    'div',
                    { className: 'dsb-body' },
                    h(
                      'div',
                      { className: 'dsb-line1' },
                      h(
                        'span',
                        {
                          className: 'dsb-name',
                          role: 'button',
                          tabIndex: 0,
                          'aria-expanded': openId === t.id,
                          style: { cursor: 'pointer' },
                          onClick: () => { setArtText(''); setNoteText(''); setOpenId(openId === t.id ? '' : t.id) },
                          onKeyDown: (e) => {
                            if (e && (e.key === 'Enter' || e.key === ' ')) {
                              if (typeof e.preventDefault === 'function') e.preventDefault()
                              setArtText(''); setNoteText(''); setOpenId(openId === t.id ? '' : t.id)
                            }
                          },
                        },
                        (openId === t.id ? '▾ ' : '▸ ') + (t.title || '(无标题)'),
                      ),
                      h('span', { className: 'dsb-tag ' + (STATUS_TONE[t.status] || '') }, STATUS_LABEL[t.status] || t.status),
                      // 机器一律显示别名（worker-2 / worker-1），原始 nodeId 只在悬停时露出来
                      t.machine
                        ? h(
                            'span',
                            {
                              className: 'dsb-tag dsb-machine',
                              title: mLabel(t.machine) !== t.machine ? '节点 ' + t.machine : undefined,
                            },
                            mLabel(t.machine),
                          )
                        : null,
                      h(
                        'span',
                        {
                          className: 'dsb-tag time',
                          title: t.updatedAt ? new Date(t.updatedAt * 1000).toLocaleString() : undefined,
                        },
                        (t.status === 'done' ? '完成于 ' : '更新 ') + (t.updated || '—'),
                      ),
                    ),
                    t.note
                ? h(
                  'div',
                  { className: 'dsb-note', title: asText(t.note) },
                  failureHint(t.note) ? '诊断：' + failureHint(t.note) + '（悬停看原始 reason）' : asText(t.note),
                )
                : null,
                    openId === t.id
                      ? h(
                          'div',
                          { className: 'dsb-detail' },
                          h('div', { className: 'dsb-kv' }, `状态 ${STATUS_LABEL[t.status] || t.status} · 机器 ${t.machine ? mLabel(t.machine) : '未指派'}${t.model ? ' · 模型 ' + t.model : ''}${['failed','blocked','superseded'].indexOf(t.status) >= 0 ? ' · 可重派' : ''} · ${t.status === 'done' ? '完成' : '更新'} ${t.updated || '—'}`),
                          t.result && typeof t.result === 'object'
                            ? h('div', { className: 'dsb-kv', style: { color: t.result.ok === true ? 'var(--dsb-ok)' : 'var(--dsb-warn)' } },
                                '结果：' + (t.result.ok === true ? '通过' : '不符') +
                                (t.result.expected !== undefined ? (' · ' + String(t.result.actual === undefined ? '?' : t.result.actual) + '/' + String(t.result.expected)) : '') +
                                (Array.isArray(t.result.reasons) && t.result.reasons.length ? (' · ' + t.result.reasons.join('；')) : ''))
                            : null,
                          t.answer ? h('div', { className: 'dsb-kv', style: { whiteSpace: 'pre-wrap' } }, '回答：' + t.answer) : null,
                          t.mode ? h('div', { className: 'dsb-kv' }, '模式：' + t.mode + (t.dispatch ? ' · ' + t.dispatch : '')) : null,
                          t.remote ? h('div', { className: 'dsb-kv' }, '远端任务：' + t.remote) : null,
                          (t.taker || t.holder) ? h('div', { className: 'dsb-kv' }, '占位：' + [t.taker, t.holder].filter(Boolean).join(' / ')) : null,
                          t.goal ? h('div', { className: 'dsb-kv', style: { whiteSpace: 'pre-wrap' } }, '目标：' + t.goal) : null,
                          t.progress ? h('div', { className: 'dsb-kv' }, '进度：' + t.progress) : null,
                          h('div', { className: 'dsb-kv' },
                            '产物：' + (t.artifact || '（无）'),
                            t.artifact ? h('button', { className: 'dsb-btn', style: { marginLeft: 8 }, onClick: function () {
                              try { navigator.clipboard.writeText(t.artifact).then(function () { setNotice('已复制产物路径') }, function (e) { setNotice('复制失败：' + ((e && e.message) || '浏览器拒绝')) }) } catch (e) { setNotice('复制失败：' + ((e && e.message) || '浏览器拒绝')) }
                            } }, '复制路径') : null,
                          ),
                          (t.status === 'failed' || t.status === 'blocked') && failureHint(t.note)
                            ? h('div', { className: 'dsb-kv', style: { color: 'var(--dsb-warn)' } }, '诊断：' + failureHint(t.note))
                            : null,
                          h('div', { className: 'dsb-line1' },
                            h('button', { className: 'dsb-btn', onClick: () => {
                              const txt = JSON.stringify(t, null, 2)
                              const fallback = function () {
                                const ta = document.createElement('textarea')
                                ta.value = txt
                                ta.style.position = 'fixed'
                                ta.style.opacity = '0'
                                document.body.appendChild(ta)
                                ta.select()
                                let ok = false
                                try { ok = document.execCommand('copy') } catch (e) { ok = false }
                                document.body.removeChild(ta)
                                return ok
                              }
                              const done = function () { setNotice('已复制任务 ' + t.id + ' 的详情（快照，字段可能截断）') }
                              const fail = function (msg) { setNotice('复制失败：' + msg + '（可选中详情文本手动复制）') }
                              try {
                                if (navigator.clipboard && navigator.clipboard.writeText) {
                                  navigator.clipboard.writeText(txt).then(done, function (e) { fail((e && e.message) || '浏览器拒绝') })
                                } else if (fallback()) { done() } else { fail('浏览器不允许访问剪贴板') }
                              } catch (e) { fail((e && e.message) || '浏览器拒绝') }
                            } }, '复制 JSON'),
                          ),
                          h('div', { className: 'dsb-line1' },
                            h('input', { className: 'dsb-input', 'aria-label': '产物路径（交付可空）', placeholder: '产物路径（交付可空）', value: artText, onChange: (e) => setArtText(e.target.value) }),
                            h('input', { className: 'dsb-input', 'aria-label': '打回原因（打回必填）', placeholder: '打回原因（打回必填，交付可空）', value: noteText, onChange: (e) => setNoteText(e.target.value) }),
                          ),
                          h('div', { className: 'dsb-acts' },
                            ['failed', 'blocked', 'superseded'].includes(t.status)
                              ? h('button', { className: 'dsb-btn', disabled: busy === t.id + ':retry', onClick: () => act('retry', t) }, '重派')
                              : null,
                            h('button', { className: 'dsb-btn', disabled: busy === t.id + ':done' || ['done', 'blocked', 'superseded', 'failed'].includes(t.status), title: t.status === 'failed' ? '失败任务请先重派' : (['done', 'blocked', 'superseded'].includes(t.status) ? '终态任务不能再交付' : ''), onClick: () => act('done', t, { artifact: artText, note: noteText }) }, '交付（带产物）'),
                            h('button', { className: 'dsb-btn', disabled: busy === t.id + ':blocked' || ['done', 'blocked', 'superseded', 'failed'].includes(t.status), title: t.status === 'failed' ? '失败任务请先重派' : (['done', 'blocked', 'superseded'].includes(t.status) ? '终态任务不能再打回' : ''), onClick: () => act('blocked', t, { note: noteText }) }, '打回并留原因'),
                          ),
                        )
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'dsb-acts' },
                    agentApprovalRequired(t)
                      ? h('button', {
                          className: 'dsb-btn',
                          disabled: !!approvalBusy[String(t.id)] || !!approvalLock.current[String(t.id)],
                          onClick: () => approveAgentTask(t),
                        }, approvalBusy[String(t.id)] ? '批准中…' : '批准并执行')
                      : null,
                    t.claimable
                      ? h(
                          'button',
                          { className: 'dsb-btn', disabled: busy === t.id + ':claim', onClick: () => act('claim', t) },
                          '认领',
                        )
                      : null,
                    t.status !== 'done' && t.status !== 'superseded' && t.status !== 'failed' && t.status !== 'blocked'
                      ? h(
                          'button',
                          {
                            className: 'dsb-btn',
                            disabled: busy === t.id + ':done',
                            title: '直接标记完成（无产物；如需附产物请展开点「交付（带产物）」）',
                            onClick: () => {
                              if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('确认直接标记完成（无产物）？如需附带产物路径，请展开详情点「交付（带产物）」。')) return
                              act('done', t)
                            },
                          },
                          '完成',
                        )
                      : null,
                    t.status !== 'done' && t.status !== 'blocked' && t.status !== 'superseded' && t.status !== 'failed'
                      ? h(
                          'button',
                          {
                            className: 'dsb-btn',
                            disabled: busy === t.id + ':blocked',
                            title: '打回任务并标记为 blocked',
                            onClick: () => {
                              if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('确认打回？任务会标记为 blocked 并停止执行')) return
                              // 只有当前展开的就是本任务时才复用 noteText，绝不把其他任务的草稿错挂到本任务；
                              // 折叠行或备注为空时弹窗要求填写原因，避免静默失败。
                              let reason = openId === t.id ? String(noteText || '').trim() : ''
                              if (!reason && typeof window !== 'undefined' && typeof window.prompt === 'function') {
                                const ans = window.prompt('请输入打回原因（必填）：', '')
                                if (ans === null) return
                                reason = String(ans).trim()
                              }
                              act('blocked', t, { note: reason })
                            },
                          },
                          '打回',
                        )
                      : null,
                  ),
                ),
              ),
              filtered.length > visibleLimit
                ? h('div', { key: '__more__', style: { padding: '12px 18px', textAlign: 'center', display: 'flex', justifyContent: 'center', gap: 10 } },
                    h('button', { className: 'dsb-btn', onClick: () => setVisibleLimit((n) => n + 100) }, '显示更多（已显示 ' + visibleLimit + ' / ' + filtered.length + '）'),
                    h('button', { className: 'dsb-btn', onClick: () => setVisibleLimit(filtered.length) }, '显示全部'),
                  )
                : null,
            ]
            : h('div', {
                className: 'dsb-empty',
                // v2.10.3：加载中 / 离线 / 空态用 data-state 区分（样式与 assitive tech 都能识别），不再共用一套灰字。
                'data-state': boardOffline ? 'offline' : data === null ? 'loading' : 'empty',
                role: 'status',
                'aria-live': 'polite',
                'aria-busy': (data === null && !boardOffline) ? 'true' : 'false',
              }, emptyText),
        ),
        // 清理确认：先把将发生的事讲清楚（清几条、按状态分布、running 不碰），再动手
        cleanOpen
          ? (function () {
              const byStatus = {}
              for (const t of cleanList) byStatus[t.status] = (byStatus[t.status] || 0) + 1
              const breakdown = CLEANABLE.filter((s) => byStatus[s])
                .map((s) => (STATUS_LABEL[s] || s) + ' ' + byStatus[s])
                .join(' · ')
              const pct = cleanProg.n ? Math.round((cleanProg.i / cleanProg.n) * 100) : 0
              const preview = cleanList.slice(0, 40)
              return h(
                'div',
                {
                  className: 'dsb-modal',
                  tabIndex: -1,
                  // v2.9.9（P2-2）：复用 makeDialogKeyHandler 做 Tab 焦点陷阱 + Esc 关闭（清理中 closeClean 自带 guard）
                  onKeyDown: makeDialogKeyHandler(cleanDialogRef, closeClean),
                  onMouseDown: (e) => {
                    if (!cleanBusy && e.target === e.currentTarget) closeClean()
                  },
                },
                h(
                  'div',
                  { className: 'dsb-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': '清理未完成的历史任务', ref: cleanDialogRef },
                  h('h3', {}, '清理未完成的历史任务'),
                  h(
                    'p',
                    {},
                    cleanLoading
                      ? '正在拉取最新任务状态…'
                      : cleanList.length
                        ? '将要清理 ' + cleanList.length + ' 条（' + breakdown + '）。' +
                          (cleanClaimed ? '其中 ' + cleanClaimed + ' 条已被认领，会先退占位再归档；' : '') +
                          'running 任务不会被处理。'
                        : '当前没有可清理的历史任务。',
                  ),
                  h(
                    'div',
                    { className: 'dsb-warn' },
                    '清理 = 归档为「被取代」，板子不支持物理删除：任务会离开「未完成」视图，记录仍可在「全部」里查到。' +
                      (archivedN ? '另有 ' + archivedN + ' 条已归档任务无需处理。' : ''),
                  ),
                  preview.length
                    ? h(
                        'div',
                        { className: 'dsb-list' },
                        preview.map((t) =>
                          h(
                            'div',
                            { key: t.id, className: 'dsb-lrow' },
                            h('span', { className: 'i' }, t.id.replace(/^ui-/, '')),
                            h('span', { className: 't', title: t.title || '' }, t.title || '(无标题)'),
                            h(
                              'span',
                              { className: 's' },
                              (STATUS_LABEL[t.status] || t.status) +
                                ' · ' +
                                (t.machine ? mLabel(t.machine) : '未指派') +
                                (t.status === 'queued' && t.taker ? ' · 被 ' + mLabel(t.taker) + ' 认领' : ''),
                            ),
                          ),
                        ),
                        cleanList.length > preview.length
                          ? h(
                              'div',
                              { className: 'dsb-lrow' },
                              h('span', { className: 'muted' }, '… 还有 ' + (cleanList.length - preview.length) + ' 条'),
                            )
                          : null,
                      )
                    : null,
                  h('input', {
                    className: 'dsb-input',
                    'aria-label': '清理备注',
                    placeholder: '清理备注（默认：' + CLEAN_NOTE + '）',
                    value: cleanNote,
                    disabled: cleanBusy,
                    onChange: (e) => setCleanNote(e.target.value),
                  }),
                  cleanBusy
                    ? h(
                        'div',
                        {},
                        h('div', { className: 'dsb-bar' }, h('i', { style: { width: pct + '%' } })),
                        h(
                          'div',
                          { className: 'muted', style: { fontSize: 'calc(var(--dsb-fs) - 3px)', marginTop: 4 } },
                          '正在清理 ' + cleanProg.i + ' / ' + cleanProg.n,
                        ),
                      )
                    : null,
                  cleanRes
                    ? h(
                        'div',
                        {},
                        h(
                          'div',
                          { className: cleanRes.failed.length ? 'dsb-fail' : 'dsb-ok' },
                          '成功 ' + cleanRes.ok + ' 条' +
                            (cleanRes.skipped.length ? '，跳过 ' + cleanRes.skipped.length + ' 条（被认领/正在跑）' : '') +
                            (cleanRes.failed.length ? '，失败 ' + cleanRes.failed.length + ' 条' : ''),
                        ),
                        cleanRes.skipped.length
                          ? h(
                              'div',
                              { className: 'dsb-skip' },
                              '已跳过 ' + cleanRes.skipped.length + ' 条（被认领/正在跑），这些任务原样保留，稍后可再清理：',
                            )
                          : null,
                        cleanRes.skipped.length
                          ? h(
                              'div',
                              { className: 'dsb-list', style: { maxHeight: 120 } },
                              cleanRes.skipped.slice(0, 20).map((s) =>
                                h(
                                  'div',
                                  { key: 's-' + s.id, className: 'dsb-lrow' },
                                  h('span', { className: 'i' }, s.id.replace(/^ui-/, '')),
                                  h('span', { className: 't', title: asText(s.why) }, asText(s.why)),
                                ),
                              ),
                            )
                          : null,
                        cleanRes.failed.length
                          ? h('div', { className: 'dsb-fail' }, '失败 ' + cleanRes.failed.length + ' 条（可重试）：')
                          : null,
                        cleanRes.failed.length
                          ? h(
                              'div',
                              { className: 'dsb-list', style: { maxHeight: 120 } },
                              cleanRes.failed.slice(0, 20).map((f) =>
                                h(
                                  'div',
                                  { key: 'f-' + f.id, className: 'dsb-lrow' },
                                  h('span', { className: 'i' }, f.id.replace(/^ui-/, '')),
                                  h('span', { className: 't', title: asText(f.error) }, asText(f.error)),
                                ),
                              ),
                            )
                          : null,
                      )
                    : null,
                  h(
                    'div',
                    { className: 'dsb-acts end' },
                    h('button', { className: 'dsb-btn', disabled: cleanBusy, onClick: closeClean }, '取消'),
                    h(
                      'button',
                      {
                        className: 'dsb-btn danger',
                        disabled: cleanBusy || cleanLoading || cleanList.length === 0,
                        onClick: runCleanup,
                      },
                      cleanBusy ? '清理中…' : '确认清理 ' + cleanList.length + ' 条',
                    ),
                  ),
                ),
              )
            })()
          : null,
        machineDetail
          ? (function () {
              const mm = machines.find((x) => String(x.id) === String(machineDetail))
              if (!mm) return null
              const caps = mm.caps || {}
              const idn = caps.identity || {}
              const encsRaw = (((caps.tools || {}).ffmpeg || {}).encoders)
              const encs = Array.isArray(encsRaw) ? encsRaw : []
              const models = Array.isArray(caps.models) ? caps.models : []
              const st = caps.stability || {}
              const ev = st.events || {}
              const lb = st.evidence && st.evidence.lastBurnIn
              return h('div', {
                style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
                tabIndex: -1,
                // v2.9.9（P2-2）：机器详情弹窗补焦点陷阱 + Esc 关闭
                onKeyDown: makeDialogKeyHandler(machineDetailRef, () => setMachineDetail(null)),
                onMouseDown: (e) => { if (e && e.target === e.currentTarget) setMachineDetail(null) },
              },
                h('div', { className: 'dsb-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': '机器详情', ref: machineDetailRef, style: { background: 'var(--dsb-bg)', border: '1px solid var(--dsb-bd)', borderRadius: 10, padding: 16, width: 'min(720px, 94vw)', maxHeight: '86vh', overflow: 'auto' } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
                    h('b', { style: { fontSize: 'calc(var(--dsb-fs) + 2px)' } }, mLabel(mm.id)),
                    h('span', { style: { opacity: 0.78, fontSize: 'calc(var(--dsb-fs) - 3px)' } }, String(idn.cpu || '')),
                    h('span', { style: { marginLeft: 'auto' } }),
                    h('button', { className: 'dsb-btn', onClick: () => setMachineDetail(null) }, '关闭')),
                  h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 2px)', lineHeight: 1.8 } },
                    ([
                      idn.ramGB ? ('内存 ' + idn.ramGB + 'G') : '',
                      (((caps.gpu || [])[0] || {}).name) ? ('GPU ' + String(((caps.gpu || [])[0] || {}).name)) : '',
                      caps.os ? String(caps.os) : '',
                    ].filter(Boolean).join(' · ') || '未上报硬件')),
                  h('div', { style: { marginTop: 10 } },
                    h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78 } }, '编码器 · ' + encs.length + ' 个'),
                    h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 4px)', lineHeight: 1.7, wordBreak: 'break-all' } }, encs.length ? encs.join(' · ') : '未上报')),
                  h('div', { style: { marginTop: 10 } },
                    h('div', { style: { fontSize: 'calc(var(--dsb-fs) - 3px)', opacity: 0.78 } }, '模型 · ' + models.length + ' 个'),
                    models.length
                      ? h('div', null, (() => {
                          const reserved = new Set()
                          const seenBase = new Set()
                          for (let ri = 0; ri < models.length; ri += 1) {
                            const rb = String((models[ri] && (models[ri].id || models[ri].model)) || '').trim()
                            if (rb) reserved.add('dm-id:' + rb)
                          }
                          const usedKeys = new Set()
                          return models.map((x, i) => {
                            const base = String((x && (x.id || x.model)) || '').trim()
                            let rowKey
                            if (!base) {
                              rowKey = 'dm-anon:' + i
                            } else if (!seenBase.has(base)) {
                              seenBase.add(base)
                              rowKey = 'dm-id:' + base
                            } else {
                              let dup = 2
                              let cand = 'dm-dup:' + base + '#' + dup
                              while (usedKeys.has(cand) || reserved.has(cand)) {
                                dup += 1
                                cand = 'dm-dup:' + base + '#' + dup
                              }
                              rowKey = cand
                            }
                            usedKeys.add(rowKey)
                            return h('div', { key: rowKey, style: { display: 'grid', gridTemplateColumns: 'minmax(140px, 1.4fr) auto minmax(80px, 1fr)', gap: 8, padding: '3px 0', borderBottom: '1px dashed var(--dsb-bd)', fontSize: 'calc(var(--dsb-fs) - 3px)' } },
                              h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: String(x.id || '') }, String(x.id || x.model || '')),
                              h('span', { style: { opacity: 0.78 } }, (x.source === 'bench' ? '实测' : x.source === 'declared' ? '已声明' : '推测') + (x.location ? (' · ' + x.location) : '')),
                              h('span', { style: { opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: (Array.isArray(x.tags) ? x.tags : []).join(', ') }, (Array.isArray(x.tags) ? x.tags : []).join(', ') || '—'))
                          })
                        })())
                      : h('div', { style: { opacity: 0.78, fontSize: 'calc(var(--dsb-fs) - 3px)' } }, '未上报')),
                  st.level
                    ? h('div', { style: { marginTop: 10, fontSize: 'calc(var(--dsb-fs) - 3px)', lineHeight: 1.8 } },
                        '稳定性 ' + (({ good: '稳定', watch: '注意', risky: '风险', unknown: '未知' })[st.level] || st.level) +
                        ' · ' + (Number(st.windowDays) || 30) + ' 天 TDR ' + (ev.tdr || 0) + ' · 蓝屏 ' + (ev.bugcheck || 0) +
                        (ev.whea ? (' · WHEA ' + ev.whea) : '') +
                        ' · ' + (lb ? ('上次压测 ' + (lb.ok ? '通过' : '未通过') + (lb.maxTempC ? (' · ' + lb.maxTempC + '°C') : '')) : '未压测'))
                    : null,
                ))
            })()
          : null,
        ask
          ? h(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  background: 'rgba(0,0,0,0.55)',
                  zIndex: 9999,
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'center',
                  // v2.7.25（B-5）：375 宽实测弹窗 top 为负、确认按钮在视口外。
                  // 顶部对齐 + 内边距 + 遮罩自己滚动，窄屏也能滚到按钮。
                  padding: '16px 8px',
                  overflow: 'auto',
                },
                // v2.8.0（FIX-05）：Esc 关闭（派发中不关，避免用户以为取消了实际仍在发）、点遮罩关闭。
                // v2.10.3：读同步 ref（sendingRef / dispatchLock），避免旧闭包在派发中把弹窗关掉。
                onKeyDown: makeDialogKeyHandler(askDialogRef, () => { if (!sendingRef.current && !dispatchLock.current) setAsk(false) }),
                onClick: (e) => { if (e.target === e.currentTarget && !sendingRef.current && !dispatchLock.current) setAsk(false) },
              },
              h(
                'div',
                {
                  className: 'dsb-card',
                  role: 'dialog',
                  'aria-modal': 'true',
                  // v2.9.9（P3）：给派工弹窗一个可访问名称（标题「派给谁？」关联），读屏不再只报「对话框」
                  'aria-labelledby': 'dsb-ask-title',
                  tabIndex: -1,
                  ref: askDialogRef,
                  onClick: (e) => e.stopPropagation(),
                  style: {
                    background: 'var(--dsb-bg)',
                    border: '1px solid var(--dsb-bd)',
                    borderRadius: 10,
                    padding: 18,
                    width: 'min(560px, 100%)',
                    minWidth: 0,
                    maxHeight: 'calc(100vh - 32px)',
                    overflow: 'auto',
                    margin: 'auto',
                  },
                },
                h('div', { id: 'dsb-ask-title', style: { fontSize: 'calc(var(--dsb-fs) + 2px)', fontWeight: 600, marginBottom: 6, color: 'var(--dsb-fg)' } }, '派给谁？'),
                h('div', { style: { color: 'var(--dsb-fg2)', marginBottom: 4, lineHeight: 1.6, overflowWrap: 'anywhere', wordBreak: 'break-word' } }, goal.trim().slice(0, 160)),
                h(
                  'div',
                  { style: { color: 'var(--dsb-fg2)', marginBottom: 14, fontSize: 'calc(var(--dsb-fs) - 1px)' } },
                  '点一张卡片选定；不选就是让主机自动挑最闲的那台。',
                ),
                (function () {
                  const load = buildMachineLoads(tasks)
                  // 复核 #3 的界面侧：hub 的节点号（host-b）和板子的机器名
                  // （worker-2）是同一台机器，以前会画成两张卡。这里按 summary 给的
                  // nodeMap 归一，同一台机器只出一张卡，标题用板子上的名字。
                  const nodeMap = (data && data.nodeMap) || {}
                  const low = (x) => String(x || '').toLowerCase()
                  const byKey = new Map()
                  const slot = (key, label) => {
                    if (!byKey.has(key)) byKey.set(key, { key, label, m: null, nodeIds: [] })
                    const e = byKey.get(key)
                    if (label && e.label === key) e.label = label
                    return e
                  }
                  for (const m of machines) {
                    // v2.10.4：卡片槽位按规范机器 id 归并（不同大小写/空 label/caps 别名变体都落到同一台），
                    // 显示名仍走 mLabel（仅展示）。
                    const rawId = String((m && m.id) || '').trim()
                    const key = machineKeyOf(rawId || (m && m.caps && m.caps.machine) || '')
                    if (!key || key === 'host') continue
                    const e = slot(key, mLabel(rawId) || rawId)
                    e.m = m
                  }
                  const nmForFit = (data && data.nodeModels) || null
                  const cards = [...byKey.values()].map((e) => {
                    const m = e.m
                    const caps = (m && m.caps) || null
                    const f = (caps && caps.features) || {}
                    const on = !!(m && m.online)
                    // 卡片标题也统一走别名表（worker-1 而不是 worker-1），key 保持归一后的值用于在跑计数
                    // v2.1.0 复审（阻断）：卡片的值必须是身份 id。显示名只用于展示 ——
                    // 把别名当 id 传给 /create，调度器 pickNode 认不出，任务会永远 queued。
                    const id = (m && m.id) ? String(m.id) : String((e.nodeIds || [])[0] || e.label)
                    const label = mLabel(id) || id
                    const busyN = machineBusyFromLoad(load, m, id)
                    const fitRes = f1Fit({ mode: taskMode, model }, m || { id, online: on, busy: busyN }, nmForFit, busyN)
                    const etaSec = f1LookupEtaSec(data, m || { id }, taskMode, model)
                    return { id, label, key: id.toLowerCase(), on, caps, f, busyN, last: (m && m.lastSeen) || '', nodeIds: e.nodeIds, fit: fitRes, etaSec }
                  })
                  cards.sort((a, b) => (b.on ? 1 : 0) - (a.on ? 1 : 0) || b.fit.score - a.fit.score || a.busyN - b.busyN || String(a.id).toLowerCase().localeCompare(String(b.id).toLowerCase()))
                  const best = cards.find((c) => c.on && c.fit.score > 0) || cards.find((c) => c.on) || null
                  const CARD_BASE = {
                    borderRadius: 8,
                    padding: '10px 12px',
                    marginBottom: 8,
                    cursor: 'pointer',
                    color: 'var(--dsb-fg)',
                    background: 'var(--dsb-bg1)',
                    border: '1px solid var(--dsb-bd2)',
                  }
                  const pickStyle = (sel, off) => {
                    if (off) {
                      return Object.assign({}, CARD_BASE, {
                        background: 'var(--dsb-bg2)',
                        border: '1px dashed var(--dsb-bd2)',
                        color: 'var(--dsb-fg2)',
                      })
                    }
                    if (!sel) return CARD_BASE
                    return Object.assign({}, CARD_BASE, {
                      background: 'rgba(var(--dsb-accent-rgb),0.22)',
                      border: '1px solid var(--dsb-accent)',
                      boxShadow: 'inset 3px 0 0 var(--dsb-accent)',
                    })
                  }
                  const MUTED = { color: 'var(--dsb-fg2)', fontSize: 'calc(var(--dsb-fs) - 2px)' }
                  const BADGE = {
                    fontSize: 'calc(var(--dsb-fs) - 3px)',
                    padding: '2px 8px',
                    border: '1px solid var(--dsb-bd2)',
                    borderRadius: 999,
                    color: 'var(--dsb-fg2)',
                    background: 'var(--dsb-bg2)',
                  }
                  const rows = [
                    h(
                      'div',
                      {
                        key: 'auto',
                        className: 'dsb-pick' + (pick === '' ? ' on' : ''),
                        // v2.9.9（P2-3）：卡片补键盘可达（Enter/Space 选中）+ aria-pressed
                        role: 'button',
                        tabIndex: 0,
                        'aria-pressed': pick === '',
                        // v2.10.3：切机器/切自动不再清空已选模型；若模型在新目标不可用会在下方显式提示。
                        onClick: () => { setPick(''); setPickOff(false); setAskErr('') },
                        onKeyDown: (e) => {
                          if (e && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) {
                            if (typeof e.preventDefault === 'function') e.preventDefault()
                            setPick('')
                            setPickOff(false)
                            setAskErr('')
                          }
                        },
                        style: pickStyle(pick === '', false),
                      },
                      h('div', { style: { fontWeight: 600, color: 'var(--dsb-fg)' } }, '自动（最闲的在线副机）'),
                      h('div', { style: Object.assign({ marginTop: 2 }, MUTED) }, best ? '会派给 ' + (best.label || best.id) + '（推荐 ' + best.fit.score + ' · 在跑 ' + best.busyN + ' 条）' : '当前没有在线副机'),
                    ),
                  ]
                  // v2.9.9（P2-3）：机器卡选择逻辑抽成函数，onClick 与键盘 Enter/Space 共用
                  const chooseCard = (c) => {
                    // v2.7.5（GLM 可用性 S2）：离线机器不能选，否则任务静默排队
                    if (!c.on) {
                      const msg = (c.label || c.id) + ' 当前离线，不能派工'
                      setAskErr(msg)
                      setNetErr(msg)
                      return
                    }
                    // v2.10.3：换机器不清空已选模型（不静默丢用户选择）；模型在当前目标是否可用由模型行显式提示。
                    setPick(c.id)
                    setPickOff(false)
                    setAskErr('')
                  }
                  for (const c of cards) {
                    const badges = []
                    if (c.caps) {
                      if (c.caps.os) badges.push(String(c.caps.os).replace('Windows ', 'Win'))
                      if (c.caps.cores) badges.push(c.caps.cores + 'C')
                      if (c.caps.memGB) badges.push(c.caps.memGB + 'G')
                      if (c.f.pwsh) badges.push('pwsh ' + c.f.pwsh)
                      badges.push(c.f.ffmpeg ? 'ffmpeg' : '无 ffmpeg')
                      if (c.f.gpu) badges.push('GPU')
                    } else {
                      badges.push('配置未上报')
                    }
                    rows.push(
                      h(
                        'div',
                        {
                          key: c.key,
                          className: 'dsb-pick' + (pick === c.id ? ' on' : ''),
                          title: (Array.isArray(c.fit && c.fit.reasons) ? c.fit.reasons : []).join('；'),
                          // v2.9.9（P2-3）：机器卡补键盘可达（Enter/Space 选中）+ aria-pressed
                          role: 'button',
                          tabIndex: 0,
                          'aria-pressed': pick === c.id,
                          onClick: () => chooseCard(c),
                          onKeyDown: (e) => {
                            if (e && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) {
                              if (typeof e.preventDefault === 'function') e.preventDefault()
                              chooseCard(c)
                            }
                          },
                          style: pickStyle(pick === c.id, !c.on),
                        },
                        h(
                          'div',
                          { style: { display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 } },
                          h('span', { className: 'dsb-dot ' + (c.on ? 'on' : 'off'), style: { fontSize: 'calc(var(--dsb-fs) - 1px)', color: c.on ? 'var(--dsb-ok)' : 'var(--dsb-bad)' } }, c.on ? '✓' : '✗'),
                          h('span', { style: { color: c.on ? 'var(--dsb-fg)' : 'var(--dsb-fg2)' } }, (c.label || c.id) + (best && best.key === c.key ? ('（推荐 ' + c.fit.score + '）') : '')),
                          h('span', { style: { fontWeight: 400, fontSize: 'calc(var(--dsb-fs) - 2px)', color: 'var(--dsb-fg2)' } }, '适配 ' + c.fit.score + ' · ' + fmtEta(c.etaSec)),
                          c.on ? null : h('span', { style: { color: 'var(--dsb-fg2)', fontWeight: 400, fontSize: 'calc(var(--dsb-fs) - 2px)' } }, '离线 · ' + c.last),
                          c.busyN
                            ? h('span', { style: { marginLeft: 'auto', fontWeight: 600, fontSize: 'calc(var(--dsb-fs) - 2px)', color: 'var(--dsb-warn)', background: 'rgba(var(--dsb-warn-rgb),0.14)', border: '1px solid rgba(var(--dsb-warn-rgb),0.45)', borderRadius: 999, padding: '1px 8px' } }, '在跑 ' + c.busyN)
                            : null,
                        ),
                        h(
                          'div',
                          { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 } },
                          badges.map((b, i) => h('span', { key: 'b' + i, style: BADGE }, b)),
                        ),
                      ),
                    )
                  }
                  const recReasonText = best
                    ? ('推荐理由：' + (best.label || best.id) + ' — ' + ((Array.isArray(best.fit && best.fit.reasons) ? best.fit.reasons : []).join('；') || '综合适配分最高'))
                    : '推荐理由：当前没有可用的在线副机'
                  return h(
                    'div',
                    null,
                    h('div', { style: { maxHeight: 320, overflowY: 'auto', paddingRight: 4 } }, rows),
                    h('div', { className: 'dsb-rec-reason', style: { marginTop: 6, color: 'var(--dsb-fg2)', fontSize: 'calc(var(--dsb-fs) - 2px)', lineHeight: 1.5 } }, recReasonText),
                  )
                })(),
                // v2.1.0：模型选择（机器上报了清单才显示；否则跟随副机默认/团队默认）
                (function () {
                  // v2.10.3（U-03 DOM 归一化 / 模型 key 稳定唯一）：
                  // 1) nodeModels 可能是 null/数组/字符串/含 __proto__、constructor 键的 JSON —— 一律只按自有属性读取，
                  //    所有中间映射用 Object.create(null)，避免原型键污染与重复 React key。
                  // 2) 模型项缺 provider/model/name、重复项、anon-N 等非字符串值都被归一化成稳定字符串。
                  // 3) 已选模型不在当前目标清单时不再静默显示为「跟随副机默认」，而是保留已选值并在下方显式告警。
                  const nmRaw = (data && data.nodeModels) || null
                  const nm = (nmRaw && typeof nmRaw === 'object' && !Array.isArray(nmRaw)) ? nmRaw : {}
                  const strOf = (v) => (typeof v === 'string' ? v : (typeof v === 'number' || typeof v === 'boolean') ? String(v) : '')
                  const valueOfModel = (m) => {
                    if (!m || typeof m !== 'object') return ''
                    const prov = strOf(m.provider)
                    const mid = strOf(m.model)
                    return prov ? (mid ? prov + '/' + mid : '') : mid
                  }
                  // 只看自有属性：先按小写键精确命中，再大小写不敏感扫一遍键名（与 f1LookupNodeModels 一致，
                  // 兼容 {"Worker-1":{models:[...]}} 这类大写机器键）；`__proto__`/`constructor` 只按普通键参与比较。
                  const nmKeys = Object.keys(nm)
                  const nmKeyFor = (key) => {
                    const k = String(key || '').trim().toLowerCase()
                    if (!k) return ''
                    if (Object.prototype.hasOwnProperty.call(nm, k)) return k
                    for (const nk of nmKeys) {
                      if (nk.toLowerCase() === k) return nk
                    }
                    return ''
                  }
                  const readEntry = (key) => {
                    const k = nmKeyFor(key)
                    if (!k) return null
                    const e = nm[k]
                    return (e && typeof e === 'object' && Array.isArray(e.models)) ? e : null
                  }
                  const pool = []
                  const seen = Object.create(null)
                  const meta = Object.create(null)
                  const absorb = (key) => {
                    const e = readEntry(key)
                    if (!e) return []
                    const out = []
                    for (const m of e.models) {
                      const value = valueOfModel(m)
                      if (!value) continue
                      if (!meta[value]) meta[value] = { label: strOf(m.name) || value, location: strOf(m.location), tags: Array.isArray(m.tags) ? m.tags : [] }
                      out.push(value)
                    }
                    return out
                  }
                  const pushModels = (key) => {
                    const e = readEntry(key)
                    if (!e) return
                    for (const m of e.models) {
                      const value = valueOfModel(m)
                      if (!value || seen[value] === true) continue
                      seen[value] = true
                      // 显示用 name；发给 worker 的必须是 provider/model（或裸 id）
                      const one = { value, label: strOf(m.name) || value, location: strOf(m.location), tags: Array.isArray(m.tags) ? m.tags : [] }
                      meta[value] = one
                      pool.push(one)
                    }
                  }
                  if (pick !== '') {
                    pushModels(pick)
                  } else {
                    // 选“自动”时只列所有在线副机的交集：并集里可能混着某台装不了的模型，
                    // 自动选机后派过去会直接失败。交集为空就只剩“跟随副机默认”。
                    // 只对“板子上在线、且不是 host”的机器求交集，和调度器的候选集合保持一致。
                    const allowed = Object.create(null)
                    for (const bm of (data && Array.isArray(data.machines) ? data.machines : [])) {
                      const id = String((bm && bm.id) || '')
                      if (id && bm.online && id.toLowerCase() !== 'host') allowed[id.toLowerCase()] = true
                    }
                    const expected = Object.keys(allowed).length
                    const allowedKeys = []
                    for (const id of Object.keys(allowed)) {
                      const nk = nmKeyFor(id)
                      if (nk && allowedKeys.indexOf(nk) < 0) allowedKeys.push(nk)
                    }
                    for (const k of allowedKeys) absorb(k)
                    const lists = allowedKeys
                      .map((k) => { const e = readEntry(k); return e ? e.models : [] })
                      .filter((arr) => arr.length > 0)
                      .map((arr) => arr.map(valueOfModel).filter(Boolean))
                    // 低13：有在线副机没上报模型清单时，不做跨机交集（否则可能挑到那台没有的模型）。
                    if (lists.length > 0 && lists.length === expected) {
                      const common = lists.reduce((acc, cur) => acc.filter((v) => cur.indexOf(v) >= 0))
                      for (const v of common) {
                        if (seen[v] === true) continue
                        seen[v] = true
                        // 中③：交集里也要带元数据，否则“自动”全落“其他”（location 为空）。
                        pool.push(Object.assign({ value: v, label: v, location: '', tags: [] }, meta[v] || {}))
                      }
                    }
                  }
                  const teamDefault = strOf(data && data.defaultModel)
                  // v2.7.1：自动档下把「各机专属模型」也列出来（交集之外的），按机器分组，
                  // 便于直接选某台机器的本地模型；交集本身仍单列，避免选到对方没有的模型。
                  const autoExtras = []
                  if (pick === '' && pool.length > 0) {
                    const usedVals = Object.create(null)
                    for (const o of pool) usedVals[o.value] = true
                    for (const k of Object.keys(nm)) {
                      const e = readEntry(k)
                      if (!e) continue
                      const items = []
                      for (const m of e.models) {
                        const value = valueOfModel(m)
                        if (!value || usedVals[value] === true) continue
                        usedVals[value] = true
                        const hit = meta[value] || {}
                        items.push({
                          value,
                          label: strOf(m.name) || value,
                          location: strOf(m.location) || strOf(hit.location),
                          tags: Array.isArray(m.tags) ? m.tags : (Array.isArray(hit.tags) ? hit.tags : []),
                        })
                      }
                      if (items.length) autoExtras.push({ name: String(k), items })
                    }
                  }
                  // 值的全集（用于判断已选模型是否在当前目标可用）
                  const optionSet = Object.create(null)
                  for (const o of pool) optionSet[o.value] = true
                  for (const grp of autoExtras) for (const o of grp.items) optionSet[o.value] = true
                  const modelMissing = model !== '' && optionSet[model] !== true
                  const noModels = pool.length === 0 && autoExtras.length === 0
                  // React key 唯一：同一 value 理论上已去重，仍用计数器兜底（重复 / '#' / '__proto__' 等都不撞 key）。
                  const keyCount = Object.create(null)
                  const nextKey = (v) => {
                    const base = 'mv:' + v
                    keyCount[base] = (keyCount[base] || 0) + 1
                    return keyCount[base] === 1 ? base : base + '#' + keyCount[base]
                  }
                  const modelOptions = [
                    h('option', { key: nextKey('__follow__'), value: '' }, teamDefault ? '跟随副机默认（团队默认 ' + teamDefault + '）' : '跟随副机默认'),
                  ]
                  if (modelMissing) {
                    modelOptions.push(h('option', { key: nextKey('__selected__:' + model), value: model }, '已选模型（当前目标未上报）：' + model))
                  }
                  // v2.7.1：没有可选模型时不再静默隐藏整行，而是给一个置灰占位，缺数据一眼可见。
                  // v2.10.3：占位 option 用独立 sentinel 值，避免与「跟随副机默认」的 value:'' 撞 key。
                  if (noModels) {
                    modelOptions.push(h('option', { key: nextKey('__none__'), value: '__dsb_no_models__', disabled: true }, '该机器未上报模型清单（跟随默认）'))
                  }
                  const groups = { cloud: [], lan: [], local: [], other: [] }
                  for (const o of pool) {
                    const g = (o.location === 'cloud' || o.location === 'lan' || o.location === 'local') ? o.location : 'other'
                    groups[g].push(o)
                  }
                  const titles = { cloud: '云端 · 按量计费', lan: '局域网 · 免费', local: '本机 · 免费', other: '其他 / 共有' }
                  for (const g of ['cloud', 'lan', 'local', 'other']) {
                    if (!groups[g].length) continue
                    modelOptions.push(h('optgroup', { key: 'mg:' + g, label: titles[g] },
                      groups[g].map(function (o) {
                        const hint = (o.tags && o.tags.length) ? ' · ' + o.tags.slice(0, 2).join('/') : ''
                        return h('option', { key: nextKey(o.value), value: o.value }, o.label + hint)
                      })))
                  }
                  // v2.7.1：自动档下，交集之外的各机专属模型按机器分组列出（选本地/云模型时直达）。
                  for (let gi = 0; gi < autoExtras.length; gi++) {
                    const grp = autoExtras[gi]
                    modelOptions.push(h('optgroup', { key: 'mx:' + gi, label: grp.name + ' · 专属' },
                      grp.items.map(function (o) {
                        const hint = (o.tags && o.tags.length) ? ' · ' + o.tags.slice(0, 2).join('/') : ''
                        return h('option', { key: nextKey(o.value), value: o.value }, o.label + hint)
                      })))
                  }
                  const selectBaseStyle = {
                    background: 'var(--dsb-bg1)',
                    color: 'var(--dsb-fg)',
                    border: '1px solid var(--dsb-bd2)',
                    borderRadius: 6,
                    padding: '5px 8px',
                    fontSize: 'calc(var(--dsb-fs) - 1px)',
                    minWidth: 0,
                    maxWidth: '100%',
                    boxSizing: 'border-box',
                  }
                  return h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column' } },
                    h(
                      'div',
                      { style: { marginTop: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                      h('span', { style: { color: 'var(--dsb-fg2)', fontSize: 'calc(var(--dsb-fs) - 1px)', flex: '0 0 auto' } }, '类型'),
                      h(
                        'select',
                        {
                          value: taskMode,
                          onChange: (e) => setTaskMode(e.target.value),
                          'aria-label': '任务类型',
                          style: Object.assign({ flex: '1 1 180px' }, selectBaseStyle),
                        },
                        h('option', { value: 'agent' }, 'agent · 智能体会话（工具随 preset）'),
                        h('option', { value: 'exec' }, 'exec · 跑 allowlist 里的 .ps1'),
                        h('option', { value: 'maint' }, 'maint · 只读诊断 / 签名写动作'),
                      ),
                    ),
                    taskMode === 'maint'
                      ? h(
                        'div',
                        { style: { marginTop: 8 } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 } },
                          h('div', { style: { color: 'var(--dsb-fg2)', fontSize: 'calc(var(--dsb-fs) - 2px)' } },
                            '票据（写动词必填；只读动词可空。签发：node scripts/maint-ticket.mjs sign …）'),
                          h('button', { className: 'dsb-btn', disabled: maintKeyState.busy, onClick: copyMaintKey },
                            maintKeyState.busy ? '取公钥…' : '复制主控公钥'),
                        ),
                        maintKeyState.error
                          ? h('div', { style: { color: 'var(--dsb-bad)', fontSize: 'calc(var(--dsb-fs) - 3px)', marginBottom: 4 } }, '取公钥失败：' + maintKeyState.error)
                          : null,
                        maintKeyState.text
                          ? h(
                            'div',
                            { style: { marginBottom: 6 } },
                            h('div', { style: { color: 'var(--dsb-fg2)', fontSize: 'calc(var(--dsb-fs) - 3px)', marginBottom: 2 } },
                              (maintKeyState.copied ? '公钥已复制。' : '自动复制失败：请手动全选下面这串。')
                              + '指纹 ' + (maintKeyState.fp || '-')
                              + '（贴到副机：scripts/enable-maint-write.ps1 -PublicKey <这串>）'),
                            h('textarea', {
                              readOnly: true,
                              rows: 2,
                              value: maintKeyState.text,
                              onFocus: (e) => { try { e.target.select() } catch { /* ignore */ } },
                              style: {
                                width: '100%',
                                boxSizing: 'border-box',
                                background: 'var(--dsb-bg1)',
                                color: 'var(--dsb-fg)',
                                border: '1px solid var(--dsb-bd2)',
                                borderRadius: 6,
                                padding: '5px 8px',
                                fontSize: 'calc(var(--dsb-fs) - 3px)',
                                fontFamily: 'ui-monospace, Consolas, monospace',
                              },
                            }),
                          )
                          : null,
                        h('textarea', {
                          value: ticket,
                          rows: 2,
                          'aria-label': '维护写票据（maint_ticket）',
                          placeholder: 'ticket= 后面那串（16..900 位 base64url）',
                          onChange: (e) => setTicket(e.target.value),
                          style: {
                            width: '100%',
                            boxSizing: 'border-box',
                            background: 'var(--dsb-bg1)',
                            color: 'var(--dsb-fg)',
                            border: '1px solid var(--dsb-bd2)',
                            borderRadius: 6,
                            padding: '5px 8px',
                            fontSize: 'calc(var(--dsb-fs) - 2px)',
                            fontFamily: 'ui-monospace, Consolas, monospace',
                          },
                        }),
                        // v2.6.29（U-3）：可解析的 config-set goal 才显示预览入口。
                        diffPayload
                          ? h(
                            'div',
                            { style: { marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                            h('button', { className: 'dsb-btn', disabled: diffBusy || sending, onClick: previewDiff }, diffBusy ? '预览中…' : '预览改动'),
                            diffRes
                              ? h(
                                'div',
                                {
                                  className: 'dsb-diff',
                                  style: {
                                    flex: '1 1 100%',
                                    marginTop: 4,
                                    fontSize: 'calc(var(--dsb-fs) - 3px)',
                                    lineHeight: 1.7,
                                    color: diffRes.ok === false ? 'var(--dsb-bad)' : 'var(--dsb-fg)',
                                    fontFamily: 'ui-monospace, Consolas, monospace',
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-all',
                                  },
                                },
                                diffRes.ok === false
                                  ? asText(diffRes.error, '未知错误')
                                  : (diffRes.remote
                                    ? asText(diffRes.note, '预览只反映本机配置；实际写入目标副机。')
                                    : ((Array.isArray(diffRes.changesList) ? diffRes.changesList : []).length === 0
                                      ? '无变化'
                                      : (Array.isArray(diffRes.changesList) ? diffRes.changesList : []).map(function (c, ci) {
                                          return h('div', { key: 'df' + ci }, String(c.key) + ': ' + fmtDiffValue(c.from) + ' → ' + fmtDiffValue(c.to))
                                        }))),
                              )
                              : null,
                          )
                          : null,
                      )
                      : null,
                    h(
                      'div',
                      { style: { marginTop: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                      h('span', { style: { color: 'var(--dsb-fg2)', fontSize: 'calc(var(--dsb-fs) - 1px)', flex: '0 0 auto' } }, '模型'),
                      h(
                        'select',
                        {
                          value: model,
                          'aria-label': '派工模型',
                          'aria-invalid': modelMissing ? 'true' : undefined,
                          'aria-describedby': modelMissing ? 'dsb-model-warn' : undefined,
                          onChange: (e) => { setModel(e.target.value); setAskErr('') },
                          style: Object.assign({ flex: '1 1 180px' }, selectBaseStyle),
                        },
                        modelOptions,
                      ),
                    ),
                    modelMissing
                      ? h('div', { id: 'dsb-model-warn', role: 'status', 'aria-live': 'polite', style: { marginTop: 6, color: 'var(--dsb-warn)', fontSize: 'calc(var(--dsb-fs) - 2px)', lineHeight: 1.5, overflowWrap: 'anywhere' } },
                          '所选模型 ' + model + ' 不在当前目标机器的模型清单中（仍会按原选择发送，可能被副机拒绝）；可改选其它模型或「跟随副机默认」。')
                      : null,
                  )
                })(),
                taskMode === 'agent' && !model
                  ? h('div', { style: { marginTop: 6, color: 'var(--dsb-fg2)', fontSize: 'calc(var(--dsb-fs) - 2px)', overflowWrap: 'anywhere' } },
                      '未选模型时按副机的 worker.agentProvider / agentModel 执行；副机没配这两项会被拦下并提示。')
                  : null,
                // v2.10.3（U-02）：派工失败原因留在弹窗内（贴近确认按钮），不只剩顶部全局条；role=alert 让读屏即时播报。
                askErr
                  ? h('div', {
                      id: 'dsb-ask-err',
                      className: 'dsb-ask-err',
                      role: 'alert',
                      'aria-live': 'assertive',
                      style: {
                        marginTop: 10,
                        padding: '8px 10px',
                        border: '1px solid var(--dsb-bad)',
                        borderRadius: 6,
                        color: 'var(--dsb-bad)',
                        background: 'rgba(var(--dsb-bad-rgb), 0.08)',
                        fontSize: 'calc(var(--dsb-fs) - 2px)',
                        lineHeight: 1.5,
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                      },
                    }, asText(askErr))
                  : null,
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      gap: 8,
                      justifyContent: 'flex-end',
                      marginTop: 16,
                      // v2.8.0（FIX-05）：卡片可滚动时按钮吸附在底部，长 goal 预览不会把确认键推出视口。
                      position: 'sticky',
                      bottom: 0,
                      background: 'var(--dsb-bg)',
                      paddingTop: 8,
                      paddingBottom: 2,
                    },
                  },
                  h('button', { className: 'dsb-btn', onClick: () => setAsk(false), disabled: sending }, '取消'),
                  h('button', {
                    className: 'dsb-btn',
                    disabled: sending || pickOff || (!pick && onlineSub.length === 0),
                    'aria-describedby': askErr ? 'dsb-ask-err' : undefined,
                    title: (pickOff || (!pick && onlineSub.length === 0)) ? '当前没有在线副机：派出去只会排队；先修好机器再派' : '',
                    onClick: confirmDispatch,
                  }, sending ? '派发中…' : '确认派工'),
                ),
              ),
            )
          : null,
      )
    }

    // v2.10.2：真实 React 类组件 ErrorBoundary —— 绝不直接 try/catch 调用含 hooks 的 Panel()，
    // 防止更新渲染中途抛错后少跑 hooks 触发 React #300/#321 越过本边界打崩外层宿主槽位。
    function recordPanelCrash(err) {
      try {
        window.__dsbCrash = {
          kind: 'panel-render',
          at: new Date().toISOString(),
          message: String((err && err.message) || err),
          stack: String((err && err.stack) || '').split('\n').slice(0, 12).join('\n'),
        }
      } catch (e2) { /* 诊断写入失败不该再抛 */ }
      try {
        if (typeof console !== 'undefined' && console.error) console.error('[dsb] panel render crashed', err)
      } catch (e3) { /* noop */ }
    }
    function renderPanelFallback() {
      return h(
        'div',
        { className: 'dsb-panel-err', role: 'alert', 'aria-live': 'assertive', style: { padding: 16 } },
        h('div', { style: { fontWeight: 700, marginBottom: 6 } }, '调度台渲染出错（已降级，未整槽白屏）'),
        h('div', { style: { opacity: 0.82, marginBottom: 10 } }, '界面数据或状态异常，请刷新页面重试；如持续出现请查看诊断摘要。'),
        h('div', { style: { opacity: 0.78, fontSize: 'calc(var(--dsb-fs) - 2px)' } }, '诊断摘要：window.__dsbCrash'),
      )
    }
    let PanelSafe
    if (React && typeof React.Component === 'function') {
      class PanelErrorBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { hasError: false }
        }
        static getDerivedStateFromError() {
          return { hasError: true }
        }
        componentDidCatch(err) {
          recordPanelCrash(err)
        }
        render() {
          if (this.state && this.state.hasError) return renderPanelFallback()
          return h(Panel, null)
        }
      }
      PanelSafe = PanelErrorBoundary
    } else {
      // 仅用于无 React.Component 的离线静态冒烟假 React；真实 React 18 始终走 PanelErrorBoundary
      PanelSafe = function PanelSafeNoClass() {
        try {
          return Panel()
        } catch (err) {
          recordPanelCrash(err)
          return renderPanelFallback()
        }
      }
    }

    return {
      inject: ['slots'],
      // v2.8.16：行为测试入口（loader 只读 inject/apply，多余键被忽略）。
      __approvalUiTest: { approvalRequiredFor, approvalPayloadFor, approvalConfirmText, runApprovalAction },
      // v2.10.4 Issue #10：机器身份显示名与在跑计数行为测试入口（纯函数，不触网/不触 DOM）。
      __machineTest: { machineKeyOf, buildMachineLoads, machineBusyOf, machineBusyFromLoad, machineLabeler },
      apply: function (ctx) {
        hostCtx = ctx
        const disposers = []
        // v2.10.0（外审 P1-01）：每次挂载刷新一次会话令牌，并把清理挂进 disposer；
        // 卸载后不留下旧令牌/旧定时器（重挂时再取新令牌）。
        if (!UI_HEADERS['x-board-ui-session'] && typeof fetch === 'function') {
          try { refreshUiSession() } catch (e) { /* 无 DOM / 测试环境忽略 */ }
        }
        disposers.push(function () {
          try { resetUiSession() } catch (e) { /* 忽略 */ }
        })

        // 样式注入走两条路：优先用宿主 styles 服务；服务不在（或注入没生效）时
        // 自己往 document.head 塞一个 <style>。面板“全挤在一起”就是这条路断了。
        let styled = false
        try {
          const stylesSvc = ctx.get ? ctx.get('styles') : null
          if (stylesSvc && typeof stylesSvc.insert === 'function') {
            disposers.push(stylesSvc.insert(CSS))
            styled = true
          }
        } catch {
          styled = false
        }
        if (!styled && typeof document !== 'undefined') {
          const elId = 'dsh-board-style'
          let el = document.getElementById(elId)
          if (!el) {
            el = document.createElement('style')
            el.id = elId
            el.textContent = CSS
            document.head.appendChild(el)
          }
          disposers.push(function () {
            const n = document.getElementById(elId)
            if (n && n.parentNode) n.parentNode.removeChild(n)
          })
        }

        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_KEY, order: 26, label: function () { return '多机调度台' } },
            Icon,
          )
        })

        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: PANEL_KEY }, PanelSafe)
        })

        let pet = null
        try {
          pet = mountPet()
        } catch (err) {
          pet = null
          if (typeof console !== 'undefined') console.warn('[dsh-board] pet mount failed:', err)
        }
        if (pet) disposers.push(pet.dispose)


        // v1.1：派发与终态回写全部搬到 Host 侧（lib/index.js 的 dispatchOnce / syncRemote）。
        // 浏览器不再轮询 remote-agent，也不再持有派发权 —— 关掉页面不影响任何任务。

        // __R3_MERGE__ 省一行：把侧栏里的「远程同事」入口收起来，它的内容已并进作业板
        const MERGE_KEY = 'dsh-board-merge-entry'
        const REMOTE_LABEL = '\u8fdc\u7a0b\u540c\u4e8b'
        const mergeOn = function () { try { return localStorage.getItem(MERGE_KEY) !== '0' } catch (e) { return true } }
        let hidePending = false
        let hideTimer = 0
        const hideRemoteEntry = function (force) {
          if (!force && hidePending) return
          hidePending = true
          const run = function () {
            hidePending = false
            if (!mergeOn()) return
            let nodes = []
            try { nodes = document.querySelectorAll('div,span,button,a,li,p') } catch (e) { return }
            for (let i = 0; i < nodes.length; i++) {
              const el = nodes[i]
              if (!el || !el.getAttribute) continue
              if (el.dataset && el.dataset.dsbMerged === '1') continue
              const cls = String(el.className || '')
              if (cls.indexOf('dsb') >= 0) continue
              if ((el.textContent || '').trim() !== REMOTE_LABEL) continue
              // 往上找到“整行”：父节点文本仍恰好是这四个字（图标不贡献文本）
              let row = el
              for (let up = 0; up < 5 && row.parentElement; up++) {
                const p = row.parentElement
                if ((p.textContent || '').trim() === REMOTE_LABEL) row = p
                else break
              }
              // 记下原来的内联 display：卸载时要还原，不能把宿主的行永久藏掉。
              if (row.dataset) {
                row.dataset.dsbPrevDisplay = row.style.display || ''
                row.dataset.dsbMerged = '1'
              }
              row.style.display = 'none'
            }
          }
          if (hideTimer) clearTimeout(hideTimer)
          hideTimer = setTimeout(run, force ? 0 : 120)
        }
        const showRemoteEntry = function () {
          let els = []
          try { els = document.querySelectorAll('[data-dsb-merged=\"1\"]') } catch (e) { return }
          for (let i = 0; i < els.length; i++) {
            els[i].style.display = els[i].dataset.dsbPrevDisplay || ''
            els[i].dataset.dsbMerged = '0'
          }
        }
        try {
          window.__dsbMergeEntry = function (on) {
            try { localStorage.setItem(MERGE_KEY, on ? '1' : '0') } catch (e) { /* 忽略 */ }
            if (on) hideRemoteEntry(true); else showRemoteEntry()
          }
        } catch (e) { /* 无 window 的环境 */ }
        let mo = null
        try { mo = new MutationObserver(function () { hideRemoteEntry() }); mo.observe(document.body, { childList: true, subtree: true }) } catch (e) { mo = null }
        const mergeTimer = setInterval(function () { hideRemoteEntry(true) }, 10000)
        hideRemoteEntry(true)
        disposers.push(function () {
          try { if (mo) mo.disconnect() } catch (e) { /* 忽略 */ }
          clearInterval(mergeTimer)
          if (hideTimer) clearTimeout(hideTimer)
          try { showRemoteEntry() } catch (e) { /* 忽略 */ }
          try { delete window.__dsbMergeEntry } catch (e) { /* 忽略 */ }
        })

        return function () {
          for (let i = 0; i < disposers.length; i++) {
            try {
              disposers[i]()
            } catch {
              /* 已释放 */
            }
          }
          if (hostCtx === ctx) hostCtx = null
        }
      },
    }
  },
})
