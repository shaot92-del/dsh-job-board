import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import {
  cleanAlias,
  normalizeMachineToken,
  machineIdKey,
  buildMachineIdentityIndex,
  annotateMachineLoads,
  makeMachineLabeler,
} from '../../lib/machine-identity.js'
import {
  dispatchTask,
  uiCreateTask,
  buildBoardCreatePayload,
  planMachine,
  computeBusyByMachine,
  normalizeGoal,
  extractMachineAgentModels,
  WORKLOAD_BY_ID,
} from '../../lib/dispatch-service.js'

const json = (v) => JSON.parse(JSON.stringify(v))
const CLIENT_SRC = fs.readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')

function loadClient() {
  let def = null
  const window = { __ModuleLoader__: { load(d) { def = d } } }
  const sandbox = {
    window,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  }
  vm.createContext(sandbox)
  vm.runInContext(CLIENT_SRC, sandbox, { filename: 'client.js' })
  assert.ok(def && typeof def.factory === 'function')
  const react = {
    createElement() { return null },
    useState(value) { return [value, () => {}] },
    useEffect() {},
    useRef(value) { return { current: value } },
  }
  return def.factory(() => react)
}

function parseTicket(taskId) {
  return Buffer.from(JSON.stringify({ taskId, v: 1 }), 'utf8').toString('base64url')
}

function machinesFixture() {
  return [
    { id: 'host', name: '主控', online: true, caps: { features: { shell: true }, workloads: [] }, alias: '主控' },
    {
      id: 'worker-1', name: '书房主机', online: true, alias: '书房主机',
      caps: {
        alias: '书房主机', features: { shell: true, pwsh: '7.4', ffmpeg: '6.1', python: '3.12', gpu: 'RTX-A' },
        agentModels: ['provA/model-x', { provider: 'provB', model: 'model-x' }, 'provA/model-y'],
        workloads: [{ id: 'video.transcode', value: 100, unit: 'fps', confidence: 'measured' }],
      },
    },
    {
      id: 'Worker-2', name: '', online: true, alias: '',
      caps: { alias: '', features: { shell: true, ffmpeg: '6.1' }, agentModels: ['provC/model-z'], workloads: [] },
    },
    { id: 'worker-3', name: '离线机', online: false, caps: { features: { shell: true } }, alias: '离线机' },
  ]
}
function tasksFixture() {
  return [
    { id: 't1', status: 'running', machine: 'WORKER-1' },
    { id: 't2', status: 'claimed', machine: 'worker-2', machineKey: 'worker-2' },
    { id: 't3', status: 'running', machine: 'worker-1/25200-abcd' },
    { id: 't4', status: 'done', machine: 'worker-1' },
    { id: 't5', status: 'failed', machine: 'worker-2' },
  ]
}

test('machine-identity：规范键只认机器 id（大小写/实例后缀归一），alias 不参与计数身份', () => {
  assert.equal(cleanAlias('  a\u200b b  '), 'a b')
  assert.equal(cleanAlias(123), '')
  assert.equal(normalizeMachineToken('  ＷＯＲＫＥＲ-1 '), 'worker-1')
  assert.equal(machineIdKey(' Worker-1/25200-abcd '), 'worker-1')
  assert.equal(machineIdKey(''), '')
  const machines = [
    { id: 'worker-1', name: '', caps: { alias: '书房' } },
    { id: 'worker-2', name: '', caps: { alias: 'WORKER-1' } },
  ]
  const tasks = [
    { id: 'a', status: 'running', machine: 'WORKER-1' },
    { id: 'b', status: 'claimed', machine: 'worker-1/25200-abcd' },
    { id: 'c', status: 'running', machine: 'worker-2' },
    { id: 'd', status: 'running', machine: '书房' },
    { id: 'e', status: 'done', machine: 'worker-1' },
  ]
  const out = annotateMachineLoads(machines, tasks)
  assert.deepEqual(json(out.machines.map((m) => [m.id, m.key, m.busy])), [['worker-1', 'worker-1', 2], ['worker-2', 'worker-2', 1]])
  assert.deepEqual(json(out.tasks.map((t) => t.machineKey)), ['worker-1', 'worker-1', 'worker-2', '书房', 'worker-1'])
  const idx = buildMachineIdentityIndex(machines)
  assert.equal(idx.resolveInput('WORKER-1'), 'worker-1')
  assert.equal(idx.resolveInput('书房'), 'worker-1')
  assert.equal(idx.resolveInput('worker-2'), 'worker-2')
  // alias 撞上另一台的 id：显式 id 仍归自己（不被别名覆盖）。
  assert.equal(idx.displayName('worker-1'), '书房')
  assert.equal(idx.resolveInput('不存在'), '')
  assert.equal(idx.keyOf('unknown-x'), 'unknown-x')
  assert.equal(JSON.stringify(out.machines[0].busy), '2')
})

test('machine-identity：任务 busy 只统计 running/claimed，未知机器不丢、不产生幽灵', () => {
  const busy = computeBusyByMachine([{ id: 'worker-1', name: '别名甲' }], [
    { status: 'running', machine: 'WORKER-1' },
    { status: 'claimed', machine: 'worker-1/99-ab' },
    { status: 'blocked', machine: 'worker-1' },
    { status: 'running', machine: '' },
  ])
  assert.equal(busy['worker-1'], 2)
  assert.equal(Object.keys(busy).length, 1)
  const out = annotateMachineLoads([{ id: 'worker-1', busy: 999 }], [])
  assert.equal(out.machines[0].busy, 0, '标注必须由真实任务重算，不沿用过期 busy')
})

test('machine-identity：显示标签（仅展示）不覆盖规范 id，空 label/别名大小写归一到同一显示', () => {
  const label = makeMachineLabeler({}, [
    { id: 'worker-1', name: '书房主机', caps: { alias: 'WORKER-1' } },
    { id: 'worker-2', name: '', caps: { alias: 'worker-1' } },
    { id: 'worker-3', name: '', caps: {} },
  ])
  assert.equal(label('worker-1'), '书房主机')
  assert.equal(label('WORKER-1'), '书房主机')
  assert.equal(label('worker-2'), 'worker-1', '空 name 回落 alias 仅作显示')
  assert.equal(label('worker-3'), 'worker-3', '空 name 无 alias 回落 id')
  assert.equal(label(''), '')
})

test('client：__machineTest 在跑计数走 m.busy / task.machineKey，不用 mLabel 猜', () => {
  const mod = loadClient()
  const { machineKeyOf, buildMachineLoads, machineBusyOf, machineBusyFromLoad, machineLabeler } = mod.__machineTest
  assert.ok(machineKeyOf && buildMachineLoads && machineBusyOf && machineBusyFromLoad && machineLabeler)
  assert.equal(machineKeyOf(' Worker-1/25200-abcd '), 'worker-1')
  assert.equal(machineKeyOf(''), '')
  const tasks = tasksFixture()
  const load = json(buildMachineLoads(tasks))
  assert.equal(load['worker-1'], 2)
  assert.equal(load['worker-2'], 1)
  // 已带服务端标注的 task.machineKey 优先
  const load2 = json(buildMachineLoads([{ status: 'running', machine: 'X', machineKey: 'worker-2' }]))
  assert.equal(load2['worker-2'], 1)
  assert.equal(load2.x, undefined)
  // m.busy 可信时直接读
  assert.equal(machineBusyOf(tasks, { id: 'worker-1', key: 'worker-1', busy: 5 }), 5)
  // 无标注时按规范键统计（不把别名当身份）
  assert.equal(machineBusyOf(tasks, { id: 'worker-1' }), 2)
  assert.equal(machineBusyOf(tasks, { id: 'worker-2' }), 1)
  assert.equal(machineBusyOf(tasks, { id: 'ghost' }), 0)
  assert.equal(machineBusyOf(tasks, null), 0)
  assert.equal(machineBusyFromLoad(load, null, 'worker-1'), 2)
  assert.equal(machineBusyFromLoad(load, { id: 'Worker-2' }, 'Worker-2'), 1)
  // 显示名：空 name 不产生幽灵，alias 不覆盖另一台 id
  const label = machineLabeler({}, [
    { id: 'worker-1', name: '', caps: { alias: '一号' } },
    { id: 'worker-2', name: '', caps: { alias: 'worker-1' } },
    { id: '__proto__', name: '', caps: {} },
  ])
  assert.equal(label('worker-1'), '一号')
  assert.equal(label('WORKER-1'), '一号')
  assert.equal(label('worker-2'), 'worker-1')
  assert.equal(label('__proto__'), '__proto__')
  assert.equal(label(''), '')
})

function toolDeps({ snapshotOverride, callResult } = {}) {
  const calls = []
  const snaps = []
  const snapshot = async (ttl) => {
    snaps.push(ttl)
    if (snapshotOverride) return snapshotOverride(ttl)
    return { ok: true, machines: machinesFixture(), tasks: tasksFixture() }
  }
  const call = async (method, path, body) => {
    calls.push({ method, path, body })
    return callResult ? callResult(method, path, body) : { ok: true, task_id: body.task_id }
  }
  return { calls, snaps, snapshot, call }
}

test('dispatchTask：dispatchAsk 缺省要求先选机器+模型，返回候选不建单', async () => {
  const deps = toolDeps()
  const out = await dispatchTask({ args: { goal: '整理报告' }, snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true, defaultModel: 'provA/model-y' } })
  assert.equal(out.ok, true)
  assert.equal(out.needSelection, true)
  assert.deepEqual(json(out.options.map((o) => o.machine)), ['worker-1', 'Worker-2'])
  assert.deepEqual(json(out.options[0].models), ['provA/model-x', 'provB/model-x', 'provA/model-y'])
  assert.equal(out.teamDefaultModel, 'provA/model-y')
  assert.equal(deps.calls.length, 0)
  assert.equal(deps.snaps[0], 200)
})

test('dispatchTask：显示名/别名/大小写都归一成规范 machine id，模型清单校验后统一 buildBoardCreatePayload 建单', async () => {
  const deps = toolDeps()
  const out = await dispatchTask({
    args: { goal: '生成周报', machine: '书房主机', model: 'model-x', mode: 'agent' },
    snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true },
  })
  // 裸模型名在多个 provider 下存在 → 拒绝并列出 available
  assert.equal(out.ok, false)
  assert.match(out.error, /多个 provider/)
  assert.deepEqual(json(out.available), ['provA/model-x', 'provB/model-x', 'provA/model-y'])
  assert.equal(deps.calls.length, 0)

  const deps2 = toolDeps()
  const ok = await dispatchTask({
    args: { goal: '生成周报', machine: '书房主机', model: 'provB/model-x', mode: 'agent' },
    snapshot: deps2.snapshot, call: deps2.call, cfg: { dispatchAsk: true },
  })
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.equal(ok.machine, 'worker-1')
  assert.equal(ok.model, 'provB/model-x')
  assert.match(ok.taskId, /^bd-[a-z0-9]+-[a-f0-9]{4}$/)
  assert.equal(deps2.calls.length, 1)
  const sent = deps2.calls[0]
  assert.equal(sent.method, 'POST')
  assert.equal(sent.path, '/api/create')
  assert.deepEqual(json(sent.body), {
    task_id: ok.taskId, goal: '生成周报', machine: 'worker-1', title: '生成周报', note: '',
    dispatch: 'auto', mode: 'agent', workspace: '', model: 'provB/model-x',
  })
  assert.match(ok.summary, /已排入板子队列/)
  assert.match(ok.summary, /worker-1/)
  assert.equal(ok.requires.length, 0)

  // 大小写不同的 id 输入 → 归一为板上原 id；空 name/alias 机器型号用 id
  const deps3 = toolDeps()
  const ok2 = await dispatchTask({
    args: { goal: '压缩视频', machine: 'worker-2', model: 'model-z' },
    snapshot: deps3.snapshot, call: deps3.call, cfg: { dispatchAsk: true },
  })
  assert.equal(ok2.ok, true)
  assert.equal(ok2.machine, 'Worker-2', '按板子记录的原 id 写回，不凭空造小写别名')
  assert.equal(deps3.calls[0].body.machine, 'Worker-2')

  // 未上报该模型 → 拒绝
  const badModel = await dispatchTask({
    args: { goal: 'x', machine: 'worker-2', model: 'model-not-listed' },
    snapshot: deps3.snapshot, call: deps3.call, cfg: { dispatchAsk: true },
  })
  assert.equal(badModel.ok, false)
  assert.match(badModel.error, /没有上报模型/)
})

test('dispatchTask：host 未开 worker 被拒（给出正确迁移指引），goal 上限与 ticket 规则保持', async () => {
  const deps = toolDeps()
  const host = await dispatchTask({ args: { goal: 'x', machine: 'host' }, snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true, workerMode: 'off' } })
  assert.equal(host.ok, false)
  assert.match(host.error, /host 是主控自己/)
  assert.match(host.hint, /内置 worker/i)
  assert.equal(deps.calls.length, 0)
  const hostOn = await dispatchTask({ args: { goal: 'x', machine: 'HOST', model: 'auto' }, snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true, workerMode: 'on' } })
  assert.equal(hostOn.ok, true, JSON.stringify(hostOn))
  assert.equal(hostOn.machine, 'host')

  const empty = await dispatchTask({ args: { goal: '   ' }, snapshot: deps.snapshot, call: deps.call, cfg: {} })
  assert.deepEqual(json(empty), { ok: false, error: 'goal 必填' })
  const long = await dispatchTask({ args: { goal: '字'.repeat(301) }, snapshot: deps.snapshot, call: deps.call, cfg: {} })
  assert.equal(long.ok, false)
  assert.match(long.error, /超过板子的 300 字上限/)
  assert.match(long.hint, /300 字以内/)
  const ticketOnAgent = await dispatchTask({ args: { goal: 'x', mode: 'agent', ticket: parseTicket('t') }, snapshot: deps.snapshot, call: deps.call, cfg: {} })
  assert.equal(ticketOnAgent.ok, false)
  assert.match(ticketOnAgent.error, /ticket 只能用于 mode=maint/)
  const badTicket = await dispatchTask({ args: { goal: 'version', mode: 'maint', ticket: 'short' }, snapshot: deps.snapshot, call: deps.call, cfg: {} })
  assert.equal(badTicket.ok, false)
  assert.match(badTicket.error, /不是合法的 base64url/)
  assert.equal(deps.calls.length, 1)
})

test('dispatchTask：maint 只读/写票据走同一规则，工具与 UI 生成的 payload 一致', async () => {
  const deps = toolDeps()
  const ro = await dispatchTask({ args: { goal: 'version', mode: 'maint', machine: 'worker-1' }, snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true } })
  assert.equal(ro.ok, true, JSON.stringify(ro))
  assert.equal(ro.model, '')
  assert.deepEqual(json(deps.calls[0].body), { task_id: ro.taskId, goal: 'version', machine: 'worker-1', title: 'version', note: '', dispatch: 'auto', mode: 'maint', workspace: '', model: '' })

  const ticket = parseTicket('maint-fixed-id')
  const deps2 = toolDeps()
  const wr = await dispatchTask({ args: { goal: '{"verb":"restart"}', mode: 'maintenance', ticket, machine: 'worker-1', model: 'ignored' }, snapshot: deps2.snapshot, call: deps2.call, cfg: { dispatchAsk: true } })
  assert.equal(wr.ok, true, JSON.stringify(wr))
  assert.equal(wr.taskId, 'maint-fixed-id')
  assert.equal(deps2.calls[0].body.task_id, 'maint-fixed-id')
  assert.equal(deps2.calls[0].body.maint_ticket, ticket)
  assert.equal(deps2.calls[0].body.model, '', 'maint 的 model 恒为空串（工具旧合同保留字段）')
  assert.equal(deps2.calls[0].body.goal, '{"verb":"restart"}', '票据走独立字段，不污染 goal')
  assert.equal(wr.model, '')

  // UI 路径同一张单
  const uiDeps = toolDeps()
  const ui = await uiCreateTask({
    body: { task_id: 'ignored', goal: '{"verb":"restart"}', mode: 'maint', maint_ticket: ticket, machine: '书房主机', model: 'ignored' },
    snapshot: uiDeps.snapshot, call: uiDeps.call,
  })
  assert.equal(ui.status, 200)
  assert.equal(ui.body.task_id, 'maint-fixed-id')
  assert.deepEqual(uiDeps.calls[0].body, deps2.calls[0].body, '工具与面板必须产出同一建单载荷')
  assert.equal(uiDeps.snaps[0], 0, '面板建单机器确认用 snapshot(0)')
})

test('dispatchTask：exec 风险告警/模型忽略、requires 能力过滤、dryRun 不建单、自动选最闲', async () => {
  const deps = toolDeps()
  const execOut = await dispatchTask({
    args: { goal: `echo $x && cd C:\\`, mode: 'exec', machine: 'worker-1', model: 'auto' },
    snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true },
  })
  assert.equal(execOut.ok, true, JSON.stringify(execOut))
  assert.ok(Array.isArray(execOut.warnings) && execOut.warnings.some((w) => w.includes('exec goal 含')))
  assert.equal(deps.calls[0].body.mode, 'exec')
  assert.equal(deps.calls[0].body.model, '', 'exec 忽略传入模型，恒为空串')

  const dryDeps = toolDeps()
  const dry = await dispatchTask({
    args: { goal: '压缩', machine: 'worker-1', dryRun: true, mode: 'exec' },
    snapshot: dryDeps.snapshot, call: dryDeps.call, cfg: { dispatchAsk: true },
  })
  assert.equal(dry.ok, true)
  assert.equal(dry.dryRun, true)
  assert.equal(dry.machine, 'worker-1')
  assert.equal(dryDeps.calls.length, 0)
  assert.match(dry.summary, /预览/)

  // requires=gpu：worker-2 没有 gpu 上报；显式指定被拒
  const reqDeps = toolDeps()
  const explicit = await dispatchTask({
    args: { goal: 'x', machine: 'worker-2', requires: ['gpu'], mode: 'exec' },
    snapshot: reqDeps.snapshot, call: reqDeps.call, cfg: { dispatchAsk: false },
  })
  assert.equal(explicit.ok, false)
  assert.match(explicit.error, /不满足能力要求：gpu/)
  assert.ok(Array.isArray(explicit.plan) && explicit.plan.length === 2)

  // 自动选机：只挑满足 gpu 的 worker-1（即使 worker-1 更忙）
  const auto = await dispatchTask({
    args: { goal: 'x', requires: ['gpu'], mode: 'exec' },
    snapshot: reqDeps.snapshot, call: reqDeps.call, cfg: { dispatchAsk: false },
  })
  assert.equal(auto.ok, true, JSON.stringify(auto))
  assert.equal(auto.machine, 'worker-1')

  // 自动选最闲：无 requires、无 ETA 时 worker-2 (1 busy) 胜过 worker-1 (2 busy)
  const freeDeps = toolDeps()
  const least = await dispatchTask({
    args: { goal: 'x', mode: 'exec' },
    snapshot: freeDeps.snapshot, call: freeDeps.call, cfg: { dispatchAsk: false },
  })
  assert.equal(least.ok, true, JSON.stringify(least))
  assert.equal(least.machine, 'Worker-2')
  assert.match(least.reason, /自动选最闲/)

  // ETA 选机：transcode + size 在 worker-1 有实测吞吐 → 选 worker-1
  const etaDeps = toolDeps()
  const eta = await dispatchTask({
    args: { goal: 'x', taskKind: 'transcode', size: 3000, mode: 'exec' },
    snapshot: etaDeps.snapshot, call: etaDeps.call, cfg: { dispatchAsk: false },
  })
  assert.equal(eta.ok, true, JSON.stringify(eta))
  assert.equal(eta.machine, 'worker-1')
  assert.equal(eta.workload, 'video.transcode')
  assert.equal(eta.size, 3000)
  assert.equal(eta.etaSeconds, 38)
  assert.equal(etaDeps.calls[0].body.mode, 'exec')
})

test('dispatchTask：建单失败/板子不可读/离线机器返回可诊断错误，不抛异常', async () => {
  const deps = toolDeps({ callResult: () => ({ ok: false, error: 'duplicate task id' }) })
  const out = await dispatchTask({ args: { goal: 'x', machine: 'worker-1', mode: 'exec' }, snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true } })
  assert.deepEqual(json(out), { ok: false, error: '建单失败：duplicate task id' })
  const down = await dispatchTask({ args: { goal: 'x' }, snapshot: async () => ({ ok: false, error: 'ECONNREFUSED' }), call: deps.call, cfg: {} })
  assert.deepEqual(json(down), { ok: false, error: '板子不可读：ECONNREFUSED' })
  const offline = await dispatchTask({ args: { goal: 'x', machine: '离线机', mode: 'exec' }, snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true } })
  assert.equal(offline.ok, false)
  assert.match(offline.error, /当前不在线/)
  const unknown = await dispatchTask({ args: { goal: 'x', machine: 'ghost-box', mode: 'exec' }, snapshot: deps.snapshot, call: deps.call, cfg: { dispatchAsk: true } })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /板子上没有这台机器/)
})

test('uiCreateTask：校验/归一与旧面板行为兼容（goal、machine、maint 票据、dispatch、返回字段）', async () => {
  const mk = () => toolDeps()
  let d = mk()
  assert.deepEqual(json(await uiCreateTask({ body: null, snapshot: d.snapshot, call: d.call })), { status: 400, body: { ok: false, error: '需要 task_id' } })
  d = mk()
  let r = await uiCreateTask({ body: { task_id: 'ui-1', goal: '   ' }, snapshot: d.snapshot, call: d.call })
  assert.deepEqual(json(r), { status: 400, body: { ok: false, error: '需要 goal' } })
  d = mk()
  r = await uiCreateTask({ body: { task_id: 'ui-1', goal: 'x'.repeat(301) }, snapshot: d.snapshot, call: d.call })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /300 字上限/)
  assert.match(r.body.hint, /共享盘上的脚本/)

  d = mk()
  r = await uiCreateTask({ body: { task_id: 'ui-1', goal: 'g', machine: '不存在的机器' }, snapshot: d.snapshot, call: d.call })
  assert.equal(r.status, 400)
  assert.equal(r.body.error, '板子上没有这台机器：不存在的机器')
  assert.match(r.body.hint, /board_options/)

  d = toolDeps({ snapshotOverride: () => ({ ok: false, error: 'ECONNREFUSED' }) })
  r = await uiCreateTask({ body: { task_id: 'ui-1', goal: 'g', machine: 'worker-1' }, snapshot: d.snapshot, call: d.call })
  assert.equal(r.status, 502)
  assert.match(r.body.error, /板子连不上，无法确认机器身份：ECONNREFUSED/)

  d = mk()
  r = await uiCreateTask({ body: { task_id: 'ui-1', goal: 'g', mode: 'maint' }, snapshot: d.snapshot, call: d.call })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /maintenance 的 goal 不合法/)
  assert.match(r.body.hint, /必须带 maint_ticket/)

  d = mk()
  r = await uiCreateTask({ body: { task_id: 'ui-1', goal: '{"verb":"restart"}', mode: 'maint', maint_ticket: 'short' }, snapshot: d.snapshot, call: d.call })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /maint_ticket 形态不对/)

  // agent：显示名归一 + model 裁剪 160 + dispatch/title/workspace 透传
  d = mk()
  r = await uiCreateTask({
    body: { task_id: 'ui-2', goal: ' 干活 ', machine: '书房主机', model: '  m'.repeat(1) + 'x'.repeat(200), note: 'n', dispatch: 'auto', workspace: 'D:\\work' },
    snapshot: d.snapshot, call: d.call,
  })
  assert.equal(r.status, 200)
  assert.equal(r.body.task_id, 'ui-2')
  const b = d.calls[0].body
  assert.equal(b.machine, 'worker-1')
  assert.equal(b.goal, '干活')
  assert.equal(b.title, '干活')
  assert.equal(b.note, 'n')
  assert.equal(b.mode, 'agent')
  assert.equal(b.dispatch, 'auto')
  assert.equal(b.workspace, 'D:\\work')
  assert.equal(b.model.length, 160)
  assert.equal('maint_ticket' in b, false)

  // exec：忽略 model，默认 dispatch=auto，title 可由面板指定
  d = mk()
  r = await uiCreateTask({ body: { task_id: 'ui-3', goal: 'run.ps1', mode: 'exec', machine: 'WORKER-2', model: 'provC/model-z', title: '跑脚本' }, snapshot: d.snapshot, call: d.call })
  assert.equal(r.status, 200)
  assert.equal(d.calls[0].body.machine, 'Worker-2')
  assert.equal(d.calls[0].body.model, '')
  assert.equal(d.calls[0].body.title, '跑脚本')
  assert.equal(d.calls[0].body.dispatch, 'auto')

  // 板子建单失败 → 502 原样透传失败体（不附 task_id）
  d = toolDeps({ callResult: () => ({ ok: false, error: 'boom' }) })
  r = await uiCreateTask({ body: { task_id: 'ui-4', goal: 'g', mode: 'exec' }, snapshot: d.snapshot, call: d.call })
  assert.equal(r.status, 502)
  assert.deepEqual(json(r.body), { ok: false, error: 'boom' })
})

test('共享组装器：buildBoardCreatePayload 统一 mode 归一/票据 taskId/model 规则', () => {
  const base = { taskId: 't-1', goal: 'hello world', machine: 'worker-1' }
  let out = buildBoardCreatePayload({ ...base, mode: 'exec', model: 'm' })
  assert.equal(out.payload.mode, 'exec')
  assert.equal(out.payload.model, '')
  assert.equal(out.payload.title, 'hello world')
  out = buildBoardCreatePayload({ ...base, goal: 'g'.repeat(80) })
  assert.equal(out.payload.title.length, 60)
  out = buildBoardCreatePayload({ ...base, mode: 'agent', model: 'p/m', note: 'n', workspace: '/w', dispatch: 'auto', title: 'T' })
  assert.deepEqual(json(out.payload), { task_id: 't-1', goal: 'hello world', machine: 'worker-1', title: 'T', note: 'n', dispatch: 'auto', mode: 'agent', workspace: '/w', model: 'p/m' })
  out = buildBoardCreatePayload({ ...base, mode: 'agent', model: undefined })
  assert.equal(out.payload.model, '')
  const ticket = parseTicket('maint-xyz')
  out = buildBoardCreatePayload({ ...base, mode: 'maint', maintTicket: ticket, model: 'ignored' })
  assert.equal(out.taskId, 'maint-xyz')
  assert.equal(out.payload.task_id, 'maint-xyz')
  assert.equal(out.payload.maint_ticket, ticket)
  assert.equal(out.payload.model, '')
  out = buildBoardCreatePayload({ ...base, mode: 'bogus-mode', ticket })
  assert.equal(out.payload.mode, 'agent')
  assert.equal('maint_ticket' in out.payload, false)
})

test('planMachine/extractMachineAgentModels/normalizeGoal 纯函数边界', () => {
  const snap = { machines: machinesFixture() }
  const plan = planMachine({ snap, args: { requires: ['ffmpeg', 'shell'] }, rawMachine: '', busy: { 'worker-1': 5, 'worker-2': 1 } })
  assert.equal(plan.ok, true)
  assert.equal(plan.target, 'Worker-2')
  const none = planMachine({ snap, args: { requires: ['gpu', 'ffmpeg'] }, rawMachine: '', busy: {} })
  assert.equal(none.ok, true)
  assert.equal(none.target, 'worker-1')
  const noOnline = planMachine({ snap: { machines: [{ id: 'worker-9', online: false }] }, args: {}, rawMachine: '', busy: {} })
  assert.equal(noOnline.ok, false)
  assert.match(noOnline.error, /没有在线且可派工的副机/)
  const info = extractMachineAgentModels({ caps: { agentModels: ['p/m', { provider: 'p', model: 'm' }, { provider: 'q', id: 'm2', name: 'M2' }, 'bare', '', null], agentDefaultModel: { provider: 'p', model: 'm' } } })
  assert.deepEqual(json(info.models), [{ provider: 'p', model: 'm', name: 'm' }, { provider: 'q', model: 'm2', name: 'M2' }, { provider: '', model: 'bare', name: 'bare' }])
  assert.deepEqual(json(info.defaultModel), { provider: 'p', model: 'm' })
  assert.equal(WORKLOAD_BY_ID.get('video.transcode').unit, 'fps')
  assert.equal(normalizeGoal('x').ok, true)
  assert.equal(normalizeGoal('').error, '需要 goal')
})
