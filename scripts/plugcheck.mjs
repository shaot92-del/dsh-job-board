/**
 * dsh-team 离线自检（不需要 DSH 宿主，也不需要真板子）。
 *
 * 断言这些事：
 *   1. apply() 不抛异常，且注册的工具恰好 17 个（13 个 board_* + 4 个 sh_*）；
 *   2. 每个工具的 output.render 返回 [{ type:'text', text }] —— 裸字符串会毒化会话历史；
 *   3. 每个工具 name/description/parameters/output 齐备；
 *   4. GUI 路由被注册（含面板派工用的 /api/board/ui/create）；
 *   5. 任务标题取 t.title、goal 不被裁剪；
 *   6. agent 层工具读到同一份 allowedRoots，板子不可达时 board_caps 返回 ok:false；
 *   7. v1.1：board_dispatch 建单带 dispatch=auto（派发权归 Host）；
 *   8. v1.1：Host 调度器会 /api/take → remote-agent /dispatch → /api/attach；
 *   9. v1.1：终态 aborted/interrupted/rejected 也回写成 failed；
 *  10. v1.1：board_list 取全量（>200 条不被截断）；
 *  11. v1.1：dispose 真的清掉 caps/live/dispatch/sync 四个定时器；
 *  12. v1.1.1：调度器先换会话 cookie（launch token），401 后重试，nodeId 别名能对上机器名；
 *  13. v1.1.2：派发显式带 approval=auto（exec 任务默认 manual 会静默卡住）；
 *  14. v1.1.3：goal 超 300 字当场拒绝（板子会截断成半句命令），终态 note 带副机 stdout。
 *
 * 跑法：node scripts/plugcheck.mjs
 * 退出码：0 全过 / 1 有失败
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// v2.0.4：plugcheck 也会 apply 插件，必须隔离状态目录 —— 以前它把 boardUrl=http://127.0.0.1:1 和测试 token 写进真实 ~/.dsh/dsh-team/config.json，重启后插件就永远连不上板子。
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-team-plugcheck-'))
process.env.DSH_TEAM_STATE_DIR = STATE_DIR
process.env.DSH_MACHINE_HOSTNAMES = JSON.stringify({ 'DESKTOP-MAP-TEST': 'worker-2' })
const { apply, name } = await import('../lib/index.js')

const LONG_GOAL = 'x'.repeat(300) // 板子允许 300 字；snapshot 不能把它裁成 160
const BOARD = {
  now: 0,
  updated: 0,
  counts: { queued: 1, claimed: 0, running: 0, done: 0, blocked: 0, failed: 0, superseded: 0 },
  machines: { host: { online: true, last_seen: 0, caps: { os: 'test', cores: 4, memGB: 8 } } },
  tasks: {
    't-1': { title: '真实标题', note: '备注文本', status: 'queued', goal: LONG_GOAL, updated_at: 0, priority: 5 },
  },
  events: [],
}

const realFetch = globalThis.fetch
function stubFetch(impl) {
  globalThis.fetch = impl
}

// 假 fetch 的返回：call() 用 res.text()，Host 调度器用 res.json()
function reply(payload, opts) {
  const status = (opts && opts.status) || 200
  const setCookie = (opts && opts.setCookie) || []
  const headers = new Headers()
  for (const c of setCookie) headers.append('set-cookie', c)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

function pick(map, url, fallback) {
  const key = String(url).replace(/^https?:\/\/[^/]+/, '')
  if (Object.prototype.hasOwnProperty.call(map, key)) return map[key]
  return fallback
}

/** 记录所有请求的路由 stub。 */
function router(map, fallback) {
  const calls = []
  stubFetch(async (url, init) => {
    const body = init && init.body ? JSON.parse(String(init.body)) : null
    calls.push({ path: String(url).replace(/^https?:\/\/[^/]+/, ''), method: (init && init.method) || 'GET', body })
    return reply(pick(map, url, fallback || { ok: true }))
  })
  return calls
}

const tools = new Map()
const agentTools = new Map()
const routes = []
let createdHandler = null

const ctx = {
  tools: {
    register(spec) {
      tools.set(spec.name, spec)
    },
  },
  webServer: {
    register(spec) {
      routes.push(spec.path)
      return () => {}
    },
    // Host 调度器靠它拿 remote-agent 的 UI 根地址
    getOrigin() {
      return 'http://127.0.0.1:1'
    },
  },
  on(event, fn) {
    if (event === 'agent/created') createdHandler = fn
    return () => {}
  },
  // 宿主 connection 服务：真实 DSH 用它把本进程 launch token 拼进 URL 换会话 cookie
  get(name) {
    if (name !== 'connection') return undefined
    return {
      authenticatedUrl(baseUrl) {
        const u = new URL(baseUrl)
        u.searchParams.set('token', 'test-launch-token')
        return u.href
      },
    }
  },
  logger: { info() {}, warn() {}, error() {} },
}

// #13：把定时器截下来（不真跑），既不挂住进程，也能在 dispose 时断言被清掉。
const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
const fakeIntervals = new Map()
const clearedIds = []
let intervalSeq = 0
globalThis.setInterval = (fn, ms) => {
  const id = { fake: ++intervalSeq }
  fakeIntervals.set(id.fake, { fn, ms })
  return id
}
globalThis.clearInterval = (id) => {
  if (id && id.fake) {
    clearedIds.push(id.fake)
    fakeIntervals.delete(id.fake)
    return
  }
  realClearInterval(id)
}

function findInterval(ms) {
  for (const v of fakeIntervals.values()) {
    if (v.ms === ms) return v
  }
  return null
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-team-root-'))

// 板子在 apply 阶段就会被探测（reportCaps），所以先把 fetch 换成假的，避免真的连网。
stubFetch(async (url) => {
  const u = String(url)
  const body = u.includes('/api/board') ? BOARD : { ok: true }
  return reply(body)
})

const dispose = apply(ctx, {
  boardUrl: 'http://127.0.0.1:1',
  machine: 'host',
  allowedRoots: [root],
  // v2.1.0：派工前的"机器 + 模型"确认会拦下未选全的调用，测试里关掉。
  dispatchAsk: false,
  // v2.7.0（P-1）：autoDispatch 默认改成 false（出厂不再自动抢队列）。
  // 这里的 #6 调度器断言要验的是「开起来之后怎么派」，所以显式打开它。
  autoDispatch: true,
  shellTimeoutMs: 5000,
  maxOutputBytes: 1000,
})

const EXPECTED_BOARD = ['board_status', 'board_list', 'board_claim', 'board_beat', 'board_done', 'board_fail', 'board_retry', 'board_say', 'board_attach', 'board_dispatch', 'board_options', 'board_caps', 'board_assess', 'board_metrics']
const EXPECTED_SHELL = ['sh_run', 'sh_read', 'sh_write', 'sh_list']
const EXPECTED = [...EXPECTED_BOARD, ...EXPECTED_SHELL]
let nonEmpty = 0

const missing = EXPECTED.filter((n) => !tools.has(n))
assert.deepEqual(missing, [], `缺少工具: ${missing.join(', ')}`)
assert.equal(tools.size, EXPECTED.length, `工具数量应为 ${EXPECTED.length}，实际 ${tools.size}: ${[...tools.keys()].join(', ')}`)

for (const [toolName, spec] of tools) {
  assert.equal(typeof spec.description, 'string', `${toolName}.description 必须是字符串`)
  assert.ok(spec.description.length > 5, `${toolName}.description 太短`)
  assert.equal(typeof spec.parameters, 'object', `${toolName}.parameters 必须是对象`)
  assert.equal(spec.parameters.type, 'object', `${toolName}.parameters.type 应为 object`)
  assert.equal(typeof spec.output?.schema, 'object', `${toolName}.output.schema 必须存在`)
  assert.equal(typeof spec.output?.render, 'function', `${toolName}.output.render 必须是函数`)

  const sample =
    toolName === 'board_list' ? { ok: true, total: 1, tasks: [{ id: 'x1', title: '示例任务', status: 'queued', machine: 'host', progress: '', note: '' }], counts: { queued: 1 } }
      : toolName === 'board_status' ? { ok: true, counts: { queued: 1, running: 0, done: 2, blocked: 0 }, staleSec: 12, machines: [{ name: 'host', online: true, lastSeenSec: 3 }] }
        : toolName === 'sh_run' ? { ok: true, code: 0, stdout: 'x', stderr: '' }
          : toolName === 'sh_list' ? { ok: true, path: 'C:/', total: 0, items: [] }
            : { ok: true }
  const blocks = spec.output.render({}, sample)
  assert.ok(Array.isArray(blocks), `${toolName}.render 必须返回数组`)
  for (const b of blocks) {
    assert.equal(b?.type, 'text', `${toolName}.render 的块类型必须是 text`)
    assert.equal(typeof b.text, 'string', `${toolName}.render 的 text 必须是字符串`)
  }
  if (blocks.length > 0) nonEmpty += 1
}

assert.ok(nonEmpty >= 14, `至少 14 个工具的 render 要产出文本块，实际 ${nonEmpty}`)

const needRoutes = [
  '/api/board/ui/summary',
  '/api/board/ui/claim',
  '/api/board/ui/release',
  '/api/board/ui/create', // 复核 #4：面板派工第一步，之前这个路由根本不存在
  '/api/board/ui/doctor', // v1.4.0：配置/板子/hub/worker/调度器自检
  '/api/board/ui/caps-probe', // v2.4.0：本机能力只读探测
  '/api/board/ui/caps-apply', // v2.4.0：确认后写能力卡
  '/api/board/ui/workload-catalog', // v2.5.0：工作大类目录
  '/api/board/ui/workload-probe', // v2.5.0：单项能力探测
  '/api/board/ui/stress-test', // v2.5.3：可选压测
  '/api/board/ui/stress-cancel', // v2.5.3：取消压测
]
const missRoutes = needRoutes.filter((r) => !routes.includes(r))
assert.deepEqual(missRoutes, [], `缺少路由: ${missRoutes.join(', ')}`)

// ── #14 / #5：标题取 t.title，goal 不裁剪 ──────────────────────────────
const listOut = await tools.get('board_list').execute({})
assert.equal(listOut.ok, true, 'board_list 应成功')
const first = (listOut.tasks || [])[0] || {}
assert.equal(first.title, '真实标题', `标题应取 t.title，实际: ${JSON.stringify(first.title)}`)
assert.equal(first.goal, LONG_GOAL, `goal 不应被裁剪，实际长度 ${String(first.goal).length}`)
assert.equal(first.note, '备注文本', '备注应单独返回')

// ── v1.1：#17 本机能力探测改并发 + TTL —— 这里只断言「能跑完、结构合法」─────
// 注意：board_assess 依赖 ~/.dsh-board/identity.json（本机评估过才有 caps），CI 上没有这份文件，
// 所以不能断言一定有 caps/error，只断言返回了带 boolean ok 的对象。
stubFetch(async () => reply({ ok: true }))
const assessOut = await tools.get('board_assess').execute({})
assert.equal(typeof assessOut, 'object', 'board_assess 必须返回对象')
assert.equal(typeof assessOut.ok, 'boolean', 'board_assess 的返回值必须带 boolean ok')

// ── v1.1：board_dispatch 建单必须带 dispatch=auto（派发权归 Host）──────
const dispatchBoard = {
  now: 0,
  updated: 0,
  counts: {},
  machines: {
    host: { online: true, last_seen: 0, caps: { os: 'test' } },
    'worker-1': { online: true, last_seen: 0, caps: { os: 'test', features: { shell: '/x/pwsh', pwsh: '7.6.9' } } },
  },
  tasks: {},
  events: [],
}
{
  const calls = router({ '/api/board': dispatchBoard })
  const out = await tools.get('board_dispatch').execute({ goal: '把活干了', mode: 'exec', workspace: 'D:/w' })
  assert.equal(out.ok, true, 'board_dispatch 应成功: ' + JSON.stringify(out))
  const created = calls.find((c) => c.path === '/api/create')
  assert.ok(created, 'board_dispatch 必须调用 /api/create')
  assert.equal(created.body.dispatch, 'auto', '建单必须带 dispatch=auto，否则 Host 调度器不会接手')
  assert.equal(created.body.mode, 'exec', 'mode 要跟着建单一起写进板子')
  assert.equal(created.body.workspace, 'D:/w', 'workspace 要跟着建单一起写进板子')
  assert.match(String(out.summary || ''), /worker/, '返回值应说明由目标机器 worker 认领: ' + out.summary)
}

// ── v1.1.3：goal 超过板子 300 字上限要当场拒绝 ─────────────────────────
// board_server.py 的 do_create 是 goal[:300]，exec 命令被截成半句会在副机上炸成
// 一串看不懂的 ParserError（现场踩过两次）。宁可在建单前拦住。
{
  const calls = router({ '/api/board': dispatchBoard })
  const out = await tools.get('board_dispatch').execute({ goal: 'x'.repeat(330), mode: 'exec' })
  assert.equal(out.ok, false, 'goal 超 300 字必须被拒: ' + JSON.stringify(out))
  assert.match(String(out.error || ''), /300/, '拒绝信息要说明 300 字上限: ' + out.error)
  assert.equal(calls.filter((c) => c.path === '/api/create').length, 0, '被拒时不应建单')
}

// ── v2.6.12：maintenance 只读通道（mode 原样进板子，动词在本地先校验）──
{
  const calls = router({ '/api/board': dispatchBoard })
  const out = await tools.get('board_dispatch').execute({ goal: 'version', mode: 'maint' })
  assert.equal(out.ok, true, 'maint 建单应成功: ' + JSON.stringify(out))
  const created = calls.find((c) => c.path === '/api/create')
  assert.ok(created, 'maint 也要建单（副机据此认领）')
  assert.equal(created.body.mode, 'maint', 'mode 必须是 maint，写成 agent/exec 会把只读任务丢给白名单闸门')
  assert.equal(created.body.model, '', 'maint 不需要模型，不许把模型写进任务')
  assert.equal(created.body.dispatch, 'auto', 'maint 也要 dispatch=auto（副机按它认领；Host 调度器不派 maint）')

  // 动词笔误在本地拦住：否则要等副机 blocked 之后回板子翻原因
  const calls2 = router({ '/api/board': dispatchBoard })
  const bad = await tools.get('board_dispatch').execute({ goal: 'reboot', mode: 'maint' })
  assert.equal(bad.ok, false, 'maint 动词表外的 goal 必须被拒: ' + JSON.stringify(bad))
  assert.match(String(bad.error || ''), /version/, '拒绝信息要列出可用动词')
  assert.equal(calls2.filter((c) => c.path === '/api/create').length, 0, '被拒时不应建单')

  // lines 校验也与副机同源（parseMaintenanceGoal）：`12.7` 这种到副机才 blocked 就是白跑一趟
  const calls3 = router({ '/api/board': dispatchBoard })
  const badLines = await tools.get('board_dispatch').execute({ goal: '{"verb":"logs","lines":12.7}', mode: 'maint' })
  assert.equal(badLines.ok, false, 'lines 非整数必须本地拒: ' + JSON.stringify(badLines))
  assert.match(String(badLines.error || ''), /整数/, '拒绝信息要说明 lines 收整数')
  assert.equal(calls3.filter((c) => c.path === '/api/create').length, 0, '被拒时不应建单')

  const calls4 = router({ '/api/board': dispatchBoard })
  const okLines = await tools.get('board_dispatch').execute({ goal: '{"verb":"logs","lines":80}', mode: 'maint' })
  assert.equal(okLines.ok, true, '合法 lines 应放行: ' + JSON.stringify(okLines))
  assert.equal(calls4.filter((c) => c.path === '/api/create').length, 1, '合法 goal 要建单')
}

// ── v2.9.5：remote-agent hub 已移除；board_options 读板子 caps.agentModels 且不调 /api/remote-agent/ui/* ──
{
  const board = {
    now: 0,
    updated: 0,
    counts: {},
    machines: {
      host: { online: true, last_seen: 0, caps: {} },
      'worker-1': {
        online: true,
        last_seen: 0,
        caps: {
          models: [{ id: 'qwen35-9b', provider: 'local', location: 'local' }],
          agentModels: [
            { provider: 'deepseek-account', id: 'deepseek-flash', name: 'DeepSeek Flash' },
            { provider: 'deepseek-account', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
          ],
          agentDefaultModel: { provider: 'deepseek-account', model: 'deepseek-flash' },
        },
      },
      'worker-3': { online: true, last_seen: 0, caps: {} },
    },
    tasks: {},
    events: [],
  }
  const calls = router({ '/api/board': board })
  assert.equal(findInterval(4000), null, 'v2.9.5 起不应再注册 remote-agent 4 秒派发定时器')
  assert.equal(findInterval(6000), null, 'v2.9.5 起不应再注册 remote-agent 6 秒同步定时器')
  const opts = await tools.get('board_options').execute({})
  assert.equal(opts.ok, true, 'board_options 应成功')
  assert.deepEqual(opts.warnings, [], '无 remote-agent 时不应出现 hub /nodes 告警')
  assert.equal(calls.filter((c) => c.path.includes('/api/remote-agent/')).length, 0, '不应请求 /api/remote-agent/*')
  const worker1 = opts.machines.find((m) => m.machine === 'worker-1')
  assert.ok(worker1, '应包含 worker-1')
  assert.deepEqual(
    worker1.models.map((m) => `${m.provider}/${m.model}`),
    ['deepseek-account/deepseek-flash', 'deepseek-account/deepseek-v4-pro'],
    'board_options 必须只返回 caps.agentModels，不混入本机探测清单 caps.models',
  )
  assert.deepEqual(worker1.defaultModel, { provider: 'deepseek-account', model: 'deepseek-flash' })
  const worker3 = opts.machines.find((m) => m.machine === 'worker-3')
  assert.ok(worker3 && Array.isArray(worker3.models) && worker3.models.length === 0, '未上报 agentModels 的机器应返回空数组而非报错')
}

// ── v1.1：#12 >200 条任务时 board_list 不再截断 ────────────────────────
{
  const big = {}
  for (let i = 0; i < 230; i++) {
    big['b-' + i] = { status: 'done', title: 't' + i, updated_at: i }
  }
  const board = { now: 0, updated: 0, counts: {}, machines: { host: { online: true, last_seen: 0 } }, tasks: big, events: [] }
  router({ '/api/board': board })
  const out = await tools.get('board_list').execute({ limit: 500 })
  assert.equal(out.total, 230, `board_list 的 total 应能看到全部 230 条，实际 ${out.total}`)
}

// ── #16：板子不可达时不能假成功 ───────────────────────────────────────
stubFetch(async () => {
  throw new Error('ECONNREFUSED')
})
const capsOut = await tools.get('board_caps').execute({})
assert.equal(capsOut.ok, false, '板子不可达时 board_caps 必须返回 ok:false')
assert.ok(String(capsOut.error || '').length > 0, 'board_caps 失败时要带 error')

// ── #1 / #2：agent 层工具共享同一份 allowedRoots ──────────────────────
stubFetch(realFetch)
assert.equal(typeof createdHandler, 'function', 'agent/created 应被订阅（假 ctx 必须有 on）')
createdHandler({ agent: { id: 'probe', ctx: { tools: { register: (spec) => agentTools.set(spec.name, spec) } } } })
assert.ok(agentTools.has('sh_run'), 'agent 层应注册 sh_run')

const outsideCwd = path.join(root, '..')
const denied = await agentTools.get('sh_run').execute({ command: 'echo hi', cwd: outsideCwd })
assert.equal(denied.ok, false, 'allowedRoots 之外的 cwd 必须被拒')
assert.match(String(denied.message || ''), /allowedRoots/, `拒绝信息应说明根目录，实际: ${denied.message}`)

fs.mkdirSync(path.join(root, 'sub'), { recursive: true })
const insideList = await agentTools.get('sh_list').execute({ path: path.join(root, 'sub') })
assert.equal(insideList.ok, true, 'allowedRoots 之内的目录应可读')

// ── #13：dispose 要清掉全部定时器（重载不再叠定时器；v2.9.5 移除 remote-agent 4s/6s 后为 2 个）──
assert.deepEqual([...fakeIntervals.values()].map((v) => v.ms).sort((a, b) => a - b), [15000, 600000], '应注册 2 个定时器（live 15s + caps 600s）')
assert.equal(typeof dispose, 'function', 'apply 必须返回 disposer')
dispose()
assert.equal(fakeIntervals.size, 0, 'dispose 之后不应残留定时器: ' + JSON.stringify([...fakeIntervals.values()].map((v) => v.ms)))
assert.ok(clearedIds.length >= 2, 'dispose 应 clearInterval 至少 2 次，实际 ' + clearedIds.length)

globalThis.setInterval = realSetInterval
globalThis.clearInterval = realClearInterval

try {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(STATE_DIR, { recursive: true, force: true })
} catch {
  /* 清理失败不影响结论 */
}

// 包名四处一致（v2.0.1/2.0.2 的事故类别：client id 与包名不同步会让面板起不来）
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const patchText = fs.readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const patchName = (patchText.match(/^\s*name:\s*'([^']+)'/m) || [])[1]
const clientText = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const clientId = (clientText.match(/^\s*id:\s*'([^']+)'/m) || [])[1]
assert.equal(name, pkg.name, 'lib/index.js 导出的 name 必须等于 package.json 的 name')
assert.equal(patchName, pkg.name, 'cordis.patch.yml 的 name 必须等于 package.json 的 name')
assert.equal(clientId, pkg.name, 'lib/client.js 的 client bundle id 必须等于 package.json 的 name')

// 版本号三处一致（v2.6.13：面板标题旁常显版本）
//   package.json / lib/worker/version.js / lib/client.js 的 CLIENT_VERSION
// 漏改的后果：面板显示旧版本、远端 UA 停在旧版本，用户问「我到底装的哪个版本」时无从回答。
const versionJsText = fs.readFileSync(new URL('../lib/worker/version.js', import.meta.url), 'utf8')
const workerVersion = (versionJsText.match(/export\s+const\s+VERSION\s*=\s*'([^']+)'/) || [])[1]
const clientVersion = (clientText.match(/const\s+CLIENT_VERSION\s*=\s*'([^']+)'/) || [])[1]
assert.equal(workerVersion, pkg.version, 'lib/worker/version.js 的 VERSION 必须等于 package.json 的 version')
assert.equal(clientVersion, pkg.version, 'lib/client.js 的 CLIENT_VERSION 必须等于 package.json 的 version')

console.log(`PASS  name=${name}  tools=${tools.size}  routes=${routes.length}`)
console.log('  tools: ' + [...tools.keys()].join(', '))
