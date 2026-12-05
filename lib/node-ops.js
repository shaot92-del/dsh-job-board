// node-ops.js —— 节点操作（重启 / 升级 / 版本探测）的自证状态机。
//
// v2.8.0（FIX-02）：以前路由「派发→睡 6 秒→探一次」——DSH 冷启动 1–6 分钟，
// 必然探到旧实例，于是把「正在重启」说成「失败」。现在把过程建模成显式状态机，
// 面板按 opId 轮询推进；结论只有 verified / failed / pending-restart 三种。
//
// 纯逻辑：不碰网络、不碰时钟，`now` / `probe` / `waitTask` / `genId` 全部注入，
// 因此单测不需要板子、不需要真进程。
//
// 状态：
//   dispatched   已派发，等副机认领 / 执行
//   waiting      任务还未终态（queued/claimed/running），继续等
//   probing      任务 done，开始用「实例号是否变了」自证
//   verified     实例号已变（或此前读不到实例号、现在读到了）——重启/升级真的生效
//   pending-restart  升级已落盘，但实例号没变且运行版本仍是旧版 —— 需要重启
//   failed       明确失败（任务 blocked/failed、超时、探测始终不可用）
//
// TTL：op 保留 10 分钟供面板轮询；总时长上限默认 8 分钟（审计要求）。
export const NODE_OP_PHASES = Object.freeze({
  DISPATCHED: 'dispatched',
  WAITING: 'waiting',
  PROBING: 'probing',
  VERIFIED: 'verified',
  PENDING_RESTART: 'pending-restart',
  FAILED: 'failed',
})

const TERMINAL_PHASES = new Set([
  NODE_OP_PHASES.VERIFIED,
  NODE_OP_PHASES.PENDING_RESTART,
  NODE_OP_PHASES.FAILED,
])

function oneLine(s, max = 180) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max) + '…' : t
}

/**
 * @param {object} opts
 * @param {() => number} [opts.now]
 * @param {(machine:string, timeoutMs:number) => Promise<{ok:boolean,inst?:string,plugin?:string,version?:string,status?:string,note?:string}>} opts.probe
 * @param {(taskId:string, timeoutMs:number) => Promise<object|null>} opts.waitTask
 * @param {(prefix?:string) => string} [opts.genId]
 * @param {number} [opts.ttlMs]   op 在 store 里保留多久（默认 10 分钟）
 * @param {number} [opts.maxMs]   单个操作总时长上限（默认 8 分钟）
 * @param {number} [opts.waitMs]  每次 waitTask 的单次等待上限（默认 10 秒，保持 HTTP 快返回）
 */
export function createNodeOpStore(opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const probe = opts.probe
  const waitTask = opts.waitTask
  if (typeof probe !== 'function') throw new Error('createNodeOpStore 需要 probe')
  if (typeof waitTask !== 'function') throw new Error('createNodeOpStore 需要 waitTask')
  const genId = typeof opts.genId === 'function'
    ? opts.genId
    : () => 'op-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : 10 * 60 * 1000
  const maxMs = Number(opts.maxMs) > 0 ? Number(opts.maxMs) : 8 * 60 * 1000
  const waitMs = Number(opts.waitMs) > 0 ? Number(opts.waitMs) : 10000
  const MAX_OPS = Number(opts.maxOps) > 0 ? Math.floor(Number(opts.maxOps)) : 200

  /** @type {Map<string, object>} */
  const ops = new Map()

  function prune() {
    const t = now()
    for (const [id, op] of ops) {
      if (t - op.startedAt > ttlMs) ops.delete(id)
    }
    while (ops.size > MAX_OPS) {
      const firstKey = ops.keys().next().value
      if (firstKey === undefined) break
      ops.delete(firstKey)
    }
  }

  function publicView(op) {
    if (!op) return null
    return {
      opId: op.opId,
      kind: op.kind,
      machine: op.machine,
      taskId: op.taskId,
      phase: op.phase,
      done: TERMINAL_PHASES.has(op.phase),
      verified: op.phase === NODE_OP_PHASES.VERIFIED,
      pendingRestart: op.phase === NODE_OP_PHASES.PENDING_RESTART,
      before: op.before || null,
      after: op.after || null,
      installed: op.installed || '',
      probes: op.probes || 0,
      elapsedMs: Math.max(0, now() - op.startedAt),
      note: op.note || '',
    }
  }

  function start({ kind = 'restart', machine = '', taskId = '', before = null, installed = '', note = '' } = {}) {
    prune()
    const op = {
      opId: genId(kind),
      kind: kind === 'upgrade' ? 'upgrade' : 'restart',
      machine: String(machine || '').trim(),
      taskId: String(taskId || ''),
      before: before || null,
      after: null,
      installed: String(installed || ''),
      phase: NODE_OP_PHASES.DISPATCHED,
      probes: 0,
      startedAt: now(),
      updatedAt: now(),
      busy: false,
      note: oneLine(note, 180),
    }
    ops.set(op.opId, op)
    prune()
    return publicView(op)
  }

  function fail(op, note) {
    op.phase = NODE_OP_PHASES.FAILED
    op.note = oneLine(note, 200)
    op.updatedAt = now()
    return publicView(op)
  }

  async function advance(opOrId) {
    const op = typeof opOrId === 'string'
      ? ops.get(opOrId)
      : ops.get(String((opOrId && (opOrId.opId || opOrId)) || ''))
    if (!op || TERMINAL_PHASES.has(op.phase) || op.busy) return publicView(op)
    op.busy = true
    try {
      const elapsed = now() - op.startedAt
      if (elapsed > maxMs) return fail(op, `超过 ${Math.round(maxMs / 60000)} 分钟仍未拿到实例号，判定失败`)

      if (op.phase === NODE_OP_PHASES.DISPATCHED || op.phase === NODE_OP_PHASES.WAITING) {
        const task = await waitTask(op.taskId, Math.min(waitMs, Math.max(1000, maxMs - elapsed)))
        const status = String((task && task.status) || '')
        if (!task) {
          op.phase = NODE_OP_PHASES.WAITING
          op.note = `已派发，等待副机认领 / 执行（已等 ${Math.round(elapsed / 1000)}s）`
          op.updatedAt = now()
          return publicView(op)
        }
        if (status !== 'done') {
          return fail(op, `任务未成功（${status}）：${oneLine((task && task.note) || '', 160)}`)
        }
        op.taskNote = oneLine((task && task.note) || '', 180)
        op.phase = NODE_OP_PHASES.PROBING
        op.updatedAt = now()
      }

      // probing：实例号是唯一可信的自证信号（版本字符串可能被旧进程缓存）。
      const r = await probe(op.machine, Math.min(waitMs, 10000))
      op.probes += 1
      op.updatedAt = now()
      const inst = String((r && r.inst) || '')
      if (inst) {
        op.after = r
        const beforeInst = String((op.before && op.before.inst) || '')
        if (!beforeInst || inst !== beforeInst) {
          op.phase = NODE_OP_PHASES.VERIFIED
          op.note = beforeInst
            ? `实例号已变：${beforeInst} → ${inst}（运行 v${(r && r.plugin) || '?'}）`
            : `拿到实例号 ${inst}（重启前读不到，按已生效处理；运行 v${(r && r.plugin) || '?'}）`
          return publicView(op)
        }
        // 实例号没变：升级场景可能是「新版已落盘、等重启」。
        if (op.kind === 'upgrade' && op.installed) {
          const running = String((r && r.plugin) || '')
          if (running && running !== op.installed) {
            op.phase = NODE_OP_PHASES.PENDING_RESTART
            op.note = `已装 v${op.installed}，当前仍跑 v${running}（实例 ${inst}）——需重启 DSH 才生效`
            return publicView(op)
          }
        }
        op.note = `实例号仍是 ${inst}（已探测 ${op.probes} 次），继续等 DSH 启动`
        return publicView(op)
      }
      op.note = `实例号暂不可达（第 ${op.probes} 次探测），DSH 可能正在启动`
      return publicView(op)
    } catch (e) {
      return fail(op, `探测出错：${oneLine((e && e.message) || e, 160)}`)
    } finally {
      op.busy = false
    }
  }

  function get(opId) {
    prune()
    return publicView(ops.get(String(opId || '')))
  }

  /** 按机器取最近一个未过期的 op（兼容旧的 machine 维度轮询）。 */
  function latest(machine) {
    prune()
    const key = String(machine || '').trim().toLowerCase()
    if (!key) return null
    let best = null
    for (const op of ops.values()) {
      if (op.machine.toLowerCase() !== key) continue
      if (!best || op.startedAt >= best.startedAt) best = op
    }
    return best ? publicView(best) : null
  }

  return { start, advance, get, latest, prune, size: () => ops.size }
}
