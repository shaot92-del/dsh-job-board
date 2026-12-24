import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const CHECKER = path.join(ROOT, 'scripts', 'check-text.mjs')
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')

function runChecker(dir) {
  try {
    const stdout = execFileSync(process.execPath, [CHECKER, '--root', dir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, stdout, stderr: '' }
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? ''),
    }
  }
}

test('v2.9.8-fix：check-text 非 git 目录报错输出 detail 字段而不打印 undefined', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-check-text-nogit-'))
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'nogit', version: '2.9.8' }))
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '## v2.9.7\n')
    const res = runChecker(dir)
    const out = `${res.stdout}\n${res.stderr}`
    assert.equal(res.status, 1, '版本不一致应返回 exit 1')
    assert.ok(!out.includes('undefined'), `非 git 分支不得输出 undefined：${out}`)
    assert.ok(out.includes('CHANGELOG 顶部版本 2.9.7 与 package.json 2.9.8 不一致'), `应输出具体 detail：${out}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.9.8-fix：check-text 校验 lib/client.js CLIENT_VERSION 与 lib/worker/version.js VERSION 一致性', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-check-text-ver-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.mkdirSync(path.join(dir, 'lib', 'worker'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'vertest', version: '3.0.0' }))
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '## v3.0.0\n')
    fs.writeFileSync(path.join(dir, 'lib', 'client.js'), "const CLIENT_VERSION = '2.9.8'\n")
    fs.writeFileSync(path.join(dir, 'lib', 'worker', 'version.js'), "export const VERSION = '2.9.7'\n")

    const bad = runChecker(dir)
    const badOut = `${bad.stdout}\n${bad.stderr}`
    assert.equal(bad.status, 1, 'CLIENT_VERSION/VERSION 不一致应失败')
    assert.ok(badOut.includes('lib/client.js') && badOut.includes('CLIENT_VERSION'), `应报 CLIENT_VERSION 不一致：${badOut}`)
    assert.ok(badOut.includes('lib/worker/version.js') && badOut.includes('VERSION'), `应报 version.js 不一致：${badOut}`)

    fs.writeFileSync(path.join(dir, 'lib', 'client.js'), "const CLIENT_VERSION = '3.0.0'\n")
    fs.writeFileSync(path.join(dir, 'lib', 'worker', 'version.js'), "export const VERSION = '3.0.0'\n")
    const good = runChecker(dir)
    assert.equal(good.status, 0, `全部一致后应通过：${good.stdout}\n${good.stderr}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.9.8-fix：client.js workerControl 成功后卸载组件会清理 8s 定时器并停止回写', async () => {
  let def = null
  const timers = new Map()
  let nextTimerId = 1
  const clearedIds = []
  const fetchedUrls = []
  const cleanups = []

  const el = () => ({
    id: '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
    remove() {},
    focus() {},
  })
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    AbortController,
    setTimeout(fn, ms) {
      const id = nextTimerId++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) {
      clearedIds.push(id)
      timers.delete(id)
    },
    setInterval() { return 9999 },
    clearInterval() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    MutationObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(type) { this.type = type } },
    document: {
      body: el(),
      head: el(),
      documentElement: el(),
      getElementById: () => null,
      createElement: () => el(),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { userAgent: 'client-unmount-test' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: 'http://127.0.0.1:8965', protocol: 'http:', hostname: '127.0.0.1' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    fetch: async (url) => {
      fetchedUrls.push(String(url))
      const reply = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj), json: async () => obj })
      if (String(url).includes('/worker-control')) {
        return reply({ ok: true })
      }
      if (String(url).includes('/worker-status')) {
        return reply({ ok: true, enabled: true, workerMode: 'on', status: { mode: 'on', running: true } })
      }
      if (String(url).includes('/ui-session')) {
        return reply({ ok: true, token: 'test-ui-session' })
      }
      return reply({ ok: true })
    },
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  sandbox.window.addEventListener = () => {}
  sandbox.window.removeEventListener = () => {}
  sandbox.window.dispatchEvent = () => true
  sandbox.window.__ModuleLoader__ = { load(d) { def = d } }
  vm.createContext(sandbox)
  vm.runInContext(CLIENT_SRC, sandbox, { filename: 'client.js' })
  assert.ok(def && typeof def.factory === 'function')

  const states = []
  let hookIdx = 0
  let workerDrainHandler = null
  const react = {
    createElement(type, props, ...children) {
      if (props && props.className && String(props.className).includes('dsb-worker-drain') && typeof props.onClick === 'function') {
        workerDrainHandler = props.onClick
      }
      return { type, props, children }
    },
    useState(init) {
      const idx = hookIdx++
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init
      return [states[idx], (v) => { states[idx] = typeof v === 'function' ? v(states[idx]) : v }]
    },
    useEffect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    useRef(init) {
      const idx = hookIdx++
      if (!(idx in states)) states[idx] = { current: init }
      return states[idx]
    },
  }
  sandbox.React = react

  const injected = []
  const registered = []
  const mod = def.factory(() => react)
  mod.apply({
    tools: { register: () => () => {} },
    slots: {
      inject(name, fn) { injected.push([name, fn]); return () => {} },
      register(spec, comp) { registered.push({ spec, comp }); return () => {} },
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  })
  for (const [, fn] of injected) fn()
  const main = registered.find((r) => r.spec && r.spec.name === 'main')
  assert.ok(main && typeof main.comp === 'function', '应注册 main 面板组件')

  // 首次渲染并运行 effects（拉取 /worker-status）
  main.comp()
  await new Promise((r) => setTimeout(r, 20))
  // 第二次渲染：workerStat 已填充 enabled=true，应渲染 dsb-worker-drain 按钮
  hookIdx = 0
  workerDrainHandler = null
  main.comp()
  assert.equal(typeof workerDrainHandler, 'function', '应定位到 dsb-worker-drain 按钮的 onClick')

  const timersBefore = timers.size
  await workerDrainHandler()
  const eightSecTimers = [...timers.entries()].filter(([, t]) => t.ms === 8000)
  assert.equal(eightSecTimers.length, 1, 'workerControl 成功后应注册一个 8000ms 定时器')
  const [timerId, timerEntry] = eightSecTimers[0]
  assert.ok(timers.size >= timersBefore + 1)

  // 卸载组件：执行所有 effect cleanup
  for (const fn of cleanups) fn()
  assert.ok(clearedIds.includes(timerId), '组件卸载时必须 clearTimeout 清理 8s 定时器')
  assert.equal(timers.has(timerId), false, '卸载后定时器不应残留')

  // 即使回调被滞后触发，panelAliveRef 守卫也应阻止再发起 /worker-status 请求
  const beforeLate = fetchedUrls.filter((u) => u.includes('/worker-status')).length
  timerEntry.fn()
  await new Promise((r) => setTimeout(r, 10))
  const afterLate = fetchedUrls.filter((u) => u.includes('/worker-status')).length
  assert.equal(afterLate, beforeLate, '卸载后即使滞后触发回调也不得再发 /worker-status 请求')
})

// ── v2.9.9 UI 修复：静态锚点回归（只增不弱化）──────────────────────────────
test('v2.9.9-fix：评估链改用实例级 abort ref，且卸载 cleanup 会 abort + 清 timer', () => {
  assert.ok(CLIENT_SRC.includes('const assessAbortRef = React.useRef(null)'), '应有实例级 assessAbortRef')
  assert.ok(CLIENT_SRC.includes('const assessTimerRef = React.useRef(null)'), '应有实例级 assessTimerRef')
  assert.ok(!CLIENT_SRC.includes('let assessAbortCtl'), '不得再使用模块级 assessAbortCtl')
  assert.ok(!CLIENT_SRC.includes('let assessCancelRequested'), '不得再使用模块级 assessCancelRequested')
  assert.ok(CLIENT_SRC.includes('clearAssessTimer()'), '卸载 cleanup 应调用 clearAssessTimer')
  assert.ok(CLIENT_SRC.includes('assessAbortRef.current.abort()'), '卸载 cleanup 应 abort 进行中请求')
})

test('v2.9.9-fix / v2.10.4：busy 计数改用规范机器键共享 helper（不再 mLabel 猜）/ 焦点陷阱 / 键盘可达 / aria 锚点存在', () => {
  // v2.10.4 Issue #10 合同变更：在跑计数改读服务端标注的 m.busy / task.machineKey（共享 machine-identity 规则），
  // 显示名 mLabel 不再参与身份/计数（旧断言“mLabel 归一键”已按新合同更新，并在 CHANGELOG 披露）。
  assert.ok(CLIENT_SRC.includes('const busy = machineBusyOf(tasks, m)'), '机器卡 busy 计数应走规范机器键共享 helper')
  assert.ok(CLIENT_SRC.includes('const busyN = machineBusyOf(tasks, m)'), '机器详情 busy 计数应走规范机器键共享 helper')
  assert.ok(CLIENT_SRC.includes('const busyN = machineBusyFromLoad(load, m, id)'), '派工弹窗 load 应读 m.busy / 规范机器键')
  assert.ok(CLIENT_SRC.includes('const load = buildMachineLoads(tasks)') && CLIENT_SRC.includes('const load = buildMachineLoads(allTasks)'), '派工候选与卡片应按 task.machineKey 计数')
  assert.ok(!CLIENT_SRC.includes('mLabel(t.machine) === mLabel(m.id)'), '不得用显示名反推 busy 计数')
  assert.ok(!CLIENT_SRC.includes('load[mLabel(id).toLowerCase()]'), '不得用显示名查在跑计数表')
  assert.ok(CLIENT_SRC.includes('onKeyDown: makeDialogKeyHandler(cleanDialogRef'), '清理弹窗应复用 makeDialogKeyHandler')
  assert.ok(CLIENT_SRC.includes('onKeyDown: makeDialogKeyHandler(machineDetailRef'), '机器详情弹窗应复用 makeDialogKeyHandler')
  assert.ok(CLIENT_SRC.includes("'aria-pressed': pick === c.id"), '机器卡应有 aria-pressed')
  assert.ok(CLIENT_SRC.includes("e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar'"), '机器卡应有 Enter/Space 键盘选择')
  assert.ok(CLIENT_SRC.includes("'aria-labelledby': 'dsb-ask-title'"), '派工弹窗应有 aria-labelledby')
  assert.ok(CLIENT_SRC.includes("'aria-label': '搜索任务"), '搜索框应有 aria-label')
  assert.ok(CLIENT_SRC.includes('stressRunLockRef.current') && CLIENT_SRC.includes('wlRunLockRef.current') && CLIENT_SRC.includes('capsProbeLockRef.current'), '重活操作应有 ref 同步锁')
})
