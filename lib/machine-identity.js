/**
 * 机器身份/显示名/在跑计数的共享纯函数（v2.10.4 Issue #10）。
 *
 * 约束：
 * - 纯 ESM、零 Node 专有模块（可被浏览器打包或单测直接 import）。
 * - 身份键只认规范机器 id（大小写不敏感）；caps.alias / 显示名仅用于展示与
 *   人工输入解析，绝不用于鉴权或把两台不同 id 折成一台（SEC-24-01）。
 */

/** 去掉控制字符/零宽/双向控制符，折叠空白；只用于显示名。 */
export function cleanAlias(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 用于比较的机器 token：NFKC + trim + 小写。不做模糊包含匹配。 */
export function normalizeMachineToken(value) {
  return cleanAlias(typeof value === 'string' ? value : String(value ?? '')).normalize('NFKC').toLowerCase()
}

/** 与旧 machineLabeler 一致的宽松键（仅用于展示标签去重，不用于计数/身份）。 */
export function squeezeMachineKey(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** 机器 id 的规范比较键：小写；实例后缀（worker-1/25200-abcd）归到基础机器。 */
export function machineIdKey(value) {
  const s = String(value ?? '').trim()
  if (!s) return ''
  return s.split(/[\\/]/)[0].trim().toLowerCase()
}

/**
 * 建机器身份索引。
 * - id：权威身份（小写键）；
 * - 显示名 / caps.alias：只进 label 表，供用户输入与标签展示解析；
 * - 同名冲突时保留先出现的（稳定顺序）。
 */
export function buildMachineIdentityIndex(machines) {
  const list = Array.isArray(machines) ? machines : []
  const idByKey = new Map()
  const labelToKey = new Map()
  const labelByKey = new Map()
  for (const m of list) {
    if (!m || typeof m !== 'object') continue
    const id = cleanAlias(m.id)
    const key = machineIdKey(id)
    if (!key) continue
    if (!idByKey.has(key)) idByKey.set(key, id)
    const display = cleanAlias(m.name) || cleanAlias(m.caps && m.caps.alias) || id
    if (!labelByKey.has(key)) labelByKey.set(key, display)
    for (const label of [m.name, m.caps && m.caps.alias]) {
      const t = normalizeMachineToken(label)
      if (t && !labelToKey.has(t)) labelToKey.set(t, key)
    }
  }
  return {
    /** 权威机器键（小写 id；未知机器回落为小写原值）。 */
    keyOf(raw) {
      const base = machineIdKey(raw)
      if (!base) return ''
      if (idByKey.has(base)) return base
      const byLabel = labelToKey.get(normalizeMachineToken(raw))
      return byLabel || base
    },
    /** 只按 id/显示名/alias 精确匹配（忽略大小写与首尾空白），找不到返回 ''。 */
    resolveInput(raw) {
      const want = normalizeMachineToken(raw)
      if (!want) return ''
      if (idByKey.has(want)) return want
      return labelToKey.get(want) || ''
    },
    has(key) {
      return idByKey.has(key)
    },
    idOf(key) {
      return idByKey.get(key) || ''
    },
    displayOf(key) {
      return labelByKey.get(key) || idByKey.get(key) || ''
    },
    displayName(raw) {
      const key = this.keyOf(raw)
      return labelByKey.get(key) || idByKey.get(key) || cleanAlias(raw)
    },
  }
}

/** 任务归属的规范机器键：只按 id 解析（不认 alias，防冒充/幽灵计数）。 */
export function taskMachineKey(task, index) {
  const raw = task && task.machine
  if (!raw) return ''
  const base = machineIdKey(raw)
  if (!base) return ''
  if (index && index.has(base)) return base
  return base
}

/**
 * 给快照机器与任务标注规范键与在跑计数。
 * - machine.key：规范机器键；machine.busy：真实 running/claimed 任务数；
 * - task.machineKey：任务归属的规范机器键（供客户端按同一规则计数）。
 * 不修改入参，返回新对象；未知机器不丢任务（machineKey=小写原值）。
 */
export function annotateMachineLoads(machines, tasks) {
  const list = Array.isArray(machines) ? machines : []
  const items = Array.isArray(tasks) ? tasks : []
  const index = buildMachineIdentityIndex(list)
  const busy = new Map()
  const taskKeys = items.map((t) => {
    const key = taskMachineKey(t, index)
    if (t && (t.status === 'running' || t.status === 'claimed') && key) {
      busy.set(key, (busy.get(key) || 0) + 1)
    }
    return key
  })
  const nextMachines = list.map((m) => {
    if (!m || typeof m !== 'object') return m
    const key = machineIdKey(m.id)
    return { ...m, key, busy: busy.get(key) || 0 }
  })
  const nextTasks = items.map((t, i) => (t && typeof t === 'object' ? { ...t, machineKey: taskKeys[i] } : t))
  return { machines: nextMachines, tasks: nextTasks, index }
}

/**
 * 展示用标签映射（替代客户端 machineLabeler 的语义，并修正空 label/别名冲突）：
 * 返回 label(value) 纯函数；优先任务节点映射、再机器显示名/id。
 */
export function makeMachineLabeler(nodeMap, machines) {
  const board = new Map()
  const idSet = new Set()
  for (const m of Array.isArray(machines) ? machines : []) {
    if (!m || typeof m !== 'object') continue
    const id = cleanAlias(m.id)
    if (!id) continue
    idSet.add(machineIdKey(id))
    const name = cleanAlias(m.name) || cleanAlias(m.caps && m.caps.alias) || id
    const k = squeezeMachineKey(id)
    if (k && !board.has(k)) board.set(k, name)
    const ak = squeezeMachineKey(m.caps && m.caps.alias)
    if (ak && !board.has(ak)) board.set(ak, cleanAlias(m.caps.alias))
  }
  const byNode = new Map()
  if (nodeMap && typeof nodeMap === 'object') {
    for (const [node, value] of Object.entries(nodeMap)) {
      const label = cleanAlias(value)
      const k = squeezeMachineKey(node)
      if (k && label && !byNode.has(k)) byNode.set(k, label)
    }
  }
  const seen = new Map()
  return function label(value) {
    const raw = cleanAlias(value)
    if (!raw) return ''
    const key = squeezeMachineKey(raw)
    if (!key) return raw
    const nodeHit = byNode.get(key)
    const boardKey = nodeHit ? squeezeMachineKey(nodeHit) : key
    if (board.has(key)) return board.get(key)
    if (nodeHit && board.has(boardKey)) return board.get(boardKey)
    if (!idSet.has(machineIdKey(raw)) && !seen.has(key)) seen.set(key, raw)
    return raw
  }
}
