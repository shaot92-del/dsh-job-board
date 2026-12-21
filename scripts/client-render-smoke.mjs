#!/usr/bin/env node
/**
 * client-render-smoke.mjs —— 面板「渲染一次」的结构化回归（v2.6.13）。
 *
 * 背景：lib/client.js 是浏览器静态 bundle，仓库里没有 react / 没有浏览器测试环境，
 * 于是「面板到底能不能渲染出某段文案」长期只能靠人肉刷新页面确认。v2.6.13 的面板
 * 版本号被问过 4 次没做，一半原因就是没有可断言的点（版本号当时只藏在自检横幅里，
 * doctor 全绿时横幅根本不渲染）。
 *
 * 做法：用 vm 跑真实 bundle，把 React 换成只实现 createElement/useState/useEffect
 * 的假实现（client.js 只用这三个 API，见 grep `React\.\w+`），DOM/宿主全局给最小
 * 桩。bundle 走 window.__ModuleLoader__.load 注册，apply(ctx) 会通过 ctx.slots.inject
 * 把 Panel 注册到 'main' 槽位 —— 抓到组件直接调用即可拿到完整元素树。
 *
 * 断言（两轮）：
 *   1) 原样渲染：标题「多机调度台」旁边出现「插件 v<package.version>」pill，
 *      且 pill 排在「待办」计数之前（标题区，不是掉到页面末尾）。
 *   2) 把 doctor 的初始 state 换成「运行旧 / 磁盘新 / 远端更新」三态，断言
 *      「→ 磁盘 vX」「↑ vX」出现，title 里有「重启 DSH 后生效」。
 *
 * 这是**结构**测试，不是视觉测试：不校验颜色/间距，只保证渲染不抛错、
 * 关键文案在正确的容器里。运行：node scripts/client-render-smoke.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
// v2.7.1：支持 SMOKE_BUNDLE=<path> 指向任意 client bundle，用来做「历史崩溃版必须 FAIL」的对照。
// 例：SMOKE_BUNDLE=case/lib-client-2.7.0-crash.bak node scripts/client-render-smoke.mjs  → 期望 exit 1 + #130
const CLIENT = process.env.SMOKE_BUNDLE ? path.resolve(process.env.SMOKE_BUNDLE) : path.join(root, 'lib', 'client.js')
const RAW = fs.readFileSync(CLIENT, 'utf8')

const results = []
function check(name, cond, detail) {
  results.push({ name, cond: Boolean(cond), detail })
  console.log(`${cond ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

/** 严格模式：仿 React 的合法性校验，把「对象当节点类型(#130)」「对象当 child(#31)」变成可断言的异常。 */
let strictValidate = true
const ELEMENT_TAG = Symbol.for('react.element')

/**
 * 最小 React 假实现（client.js 只用 createElement / useState / useEffect）。
 * v2.7.1 起默认**严格**：type 只接受 string / function / symbol，child 不接受普通对象 ——
 * 这正是 2.7.0 白屏（`h(h('div'),… )` 把元素对象当 type）在线上炸掉的同一条规则。
 */
function makeReact(states) {
  let hookIdx = 0
  let refIdx = 0
  const refs = []
  const React = {
    createElement(type, props, ...children) {
      if (strictValidate) {
        const t = typeof type
        if (type !== null && type !== undefined && t !== 'string' && t !== 'function' && t !== 'symbol') {
          throw new Error(
            'Minified React error #130: expected a string (for built-in components) or a class/function ' +
              '(for composite components) but got: ' + t + '（client bundle 把对象当成了节点类型）',
          )
        }
        for (const c of children.flat(8)) {
          if (c && typeof c === 'object' && !Array.isArray(c) && c.$$typeof === undefined) {
            let keys = []
            try {
              keys = Object.keys(c).slice(0, 8)
            } catch {
              keys = []
            }
            throw new Error('Minified React error #31: Objects are not valid as a React child（keys=' + keys.join(',') + '）')
          }
        }
      }
      return {
        $$typeof: ELEMENT_TAG,
        type,
        props: props || {},
        children: children.flat(4).filter((c) => c !== null && c !== undefined && c !== false && c !== true),
      }
    },
    // v2.7.4：setter 真实生效（写入 states 槽位），配合 __resetHooks 可重渲染组件 ——
    // 评估卡超时链路必须「点击 → loading → 超时 → error 卡」全程驱动，布尔桩（()=>{}）做不到。
    useState(init) {
      const i = hookIdx++
      if (i >= states.length) states.push(typeof init === 'function' ? init() : init)
      return [
        states[i],
        (nv) => {
          states[i] = typeof nv === 'function' ? nv(states[i]) : nv
        },
      ]
    },
    useEffect() {},
    // v2.7.19：client 里用 useRef 做「同步锁」（防连点重复派工）。
    // 假实现按引用持久化一份，语义与真 React 对齐：同一组件实例跨渲染拿同一个 current 对象。
    useRef(init) {
      const i = refIdx++
      if (i >= refs.length) refs.push({ current: init })
      return refs[i]
    },
    __resetHooks() {
      hookIdx = 0
      refIdx = 0
      hookIdx = 0
    },
  }
  return React
}

/** 宿主全局最小桩：DOM 只做到「不抛错」，Pet 挂载失败会被 bundle 自己 try/catch 掉。
 * v2.7.4：opts 可控 —— fetch（评估链路桩）、deferTimeouts（超时定时器手动 flush）、
 * localStorage（needsAssessment 兜底记录种子）、AbortController（vm context 不自带，必须注入）。 */
function makeSandbox(React, opts = {}) {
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
  const els = []
  const timers = []
  const lsStore = Object.assign({}, opts.localStorage || {})
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    React,
    AbortController,
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => {
      if (opts.deferTimeouts) {
        timers.push(fn)
        return timers.length
      }
      try {
        fn()
      } catch {
        /* 忽略 */
      }
      return 0
    },
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    fetch: opts.fetch || (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' })),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    CustomEvent: class {
      constructor(type) {
        this.type = type
      }
    },
    document: {
      body: el(),
      head: el(),
      documentElement: el(),
      getElementById: (id) => els.find((e) => e.id === id) || null,
      createElement: () => {
        const node = el()
        els.push(node)
        return node
      },
      querySelectorAll: () => [],
    },
    navigator: { userAgent: 'client-render-smoke' },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(lsStore, k) ? lsStore[k] : null),
      setItem: (k, v) => {
        lsStore[k] = String(v)
      },
      removeItem: (k) => {
        delete lsStore[k]
      },
    },
  }
  sandbox.__timers = timers
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  sandbox.window.addEventListener = () => {}
  sandbox.window.removeEventListener = () => {}
  sandbox.window.dispatchEvent = () => true
  sandbox.__module = null
  sandbox.window.__ModuleLoader__ = {
    load({ factory }) {
      sandbox.__module = factory((name) => {
        if (name === 'react') return sandbox.React
        throw new Error('client bundle require 了不允许的模块：' + name)
      })
    },
  }
  return sandbox
}

/**
 * 渲染一轮，返回 Panel 的元素树。
 * v2.7.4：opts 透传给 makeSandbox（fetch 桩 / deferTimeouts / localStorage 种子）；
 * 返回值带 rerender()/flushTimers()，供评估卡交互链路用例驱动状态机。
 * @param {string} src  bundle 源码（默认原样；第二轮会把 doctor 的初始 state 换掉）
 * @param {object} opts makeSandbox 选项
 */
function renderOnce(src, opts = {}) {
  const states = []
  const React = makeReact(states)
  const sandbox = makeSandbox(React, opts)
  vm.createContext(sandbox)
  vm.runInContext(src, sandbox, { filename: 'client.js' })

  const mod = sandbox.__module
  if (!mod || typeof mod.apply !== 'function') throw new Error('client bundle 没有导出 apply（window.__ModuleLoader__.load 没被调用？）')

  const injected = []
  const registered = []
  const ctx = {
    tools: { register: () => () => {} },
    slots: {
      inject(name, fn) {
        injected.push([name, fn])
        return () => {}
      },
      register(spec, comp) {
        registered.push({ spec, comp })
        return () => {}
      },
    },
    get: () => null,
    effect: () => {},
    logger: { info() {}, warn() {}, error() {} },
  }
  const dispose = mod.apply(ctx)
  for (const [, fn] of injected) fn()

  const main = registered.find((r) => r.spec && r.spec.name === 'main')
  if (!main || typeof main.comp !== 'function') {
    throw new Error('没拿到 main 面板组件（slots.register 注册表：' + JSON.stringify(registered.map((r) => r.spec)) + '）')
  }
  const tree = main.comp()
  try {
    if (typeof dispose === 'function') dispose()
  } catch {
    /* 卸载失败不影响断言 */
  }
  return {
    tree,
    states,
    sandbox,
    // 重渲染：hook 按调用序复用 states 槽位（setter 已写入的值生效）
    rerender() {
      React.__resetHooks()
      return main.comp()
    },
    // 手动触发 deferTimeouts 模式下排队的定时器（评估 15s 超时就用这条路径）
    flushTimers() {
      const queued = sandbox.__timers.splice(0)
      for (const fn of queued) {
        try {
          fn()
        } catch {
          /* 定时器回调异常不算渲染失败 */
        }
      }
      return queued.length
    },
  }
}

function flattenText(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const n of node) flattenText(n, out)
    return out
  }
  if (typeof node === 'object' && Array.isArray(node.children)) {
    for (const n of node.children) flattenText(n, out)
  }
  return out
}

function findByClass(node, cls) {
  if (!node || typeof node !== 'object') return null
  if (node.props && node.props.className === cls) return node
  const kids = Array.isArray(node) ? node : node.children || []
  for (const k of kids) {
    const got = findByClass(k, cls)
    if (got) return got
  }
  return null
}

// ── 第 1 轮：原样渲染 ────────────────────────────────────────────────────────
const plain = renderOnce(RAW)
const plainTexts = flattenText(plain.tree)
const head = findByClass(plain.tree, 'dsb-head')
const headTexts = head ? flattenText(head) : []

check('渲染不抛错，拿到 dsb-head', Boolean(head))
check(`标题旁出现「插件 v${pkg.version}」`, plainTexts.includes(`插件 v${pkg.version}`), JSON.stringify(plainTexts.filter((t) => /插件 v/.test(t))))
check(
  '版本 pill 在标题区（排在「待办」之前）',
  headTexts.findIndex((t) => /^插件 v/.test(t)) >= 0 && headTexts.findIndex((t) => /^插件 v/.test(t)) < headTexts.findIndex((t) => /待办/.test(t)),
  'header 文本序：' + JSON.stringify(headTexts.slice(0, 8)),
)
const pill = head ? flattenText(findByClass(head, 'dsb-pill dsb-v')).join('') : ''
check('版本 pill 有 dsb-pill dsb-v 样式钩子', pill.includes(`插件 v${pkg.version}`), JSON.stringify(pill))

// ── 第 1.5 轮：头部三组收容（14 寸屏折叠的 DOM 前提）───────────────────────
function countByClass(node, cls) {
  if (!node || typeof node !== 'object') return 0
  const kids = Array.isArray(node) ? node : node.children || []
  let n = node.props && node.props.className === cls ? 1 : 0
  for (const k of kids) n += countByClass(k, cls)
  return n
}

const brand = head ? findByClass(head, 'dsb-brand') : null
const meta = head ? findByClass(head, 'dsb-meta') : null
const acts = head ? findByClass(head, 'dsb-acts') : null
check('标题+版本在同一个 dsb-brand 组里', Boolean(brand) && flattenText(brand).some((t) => /^插件 v/.test(t)) && flattenText(brand).includes('多机调度台'), brand ? JSON.stringify(flattenText(brand)) : 'null')
check('四个计数 pill 在 dsb-meta 组里', Boolean(meta) && flattenText(meta).filter((t) => /^(待办|进行|完成|打回) /.test(t)).length === 4, meta ? JSON.stringify(flattenText(meta)) : 'null')
check('按钮在 header 内的 dsb-acts 组里（没有丢按钮）', Boolean(acts) && countByClass(acts, 'dsb-btn') === 9, 'dsb-btn 数量=' + countByClass(acts, 'dsb-btn'))
// v2.6.27（盘古审计 P0）：维护写通道必须在面板上可达 ——
// mode 选择器、票据输入框、以及 create 请求体里的 maint_ticket 三者缺一不可。
check('派工弹窗有类型选择器（agent/exec/maint）', RAW.includes("'类型'") && RAW.includes("'maint · 只读诊断 / 签名写动作'") && RAW.includes("h('option', { value: 'maint' }"), 'taskMode select')
check('maint 模式有票据输入框', RAW.includes("placeholder: 'ticket= 后面那串") && RAW.includes('setTicket(e.target.value)'), 'ticket textarea')
check('建单请求会带 maint_ticket', RAW.includes("maint_ticket: taskMode === 'maint'"), 'doDispatch maint_ticket')
check('写动词缺票时前端拦下并提示', RAW.includes('写动词需要票据'), 'guard')
// v2.6.29（U-4）：worker 状态小卡 + drain/resume —— 三条结构断言。
check('worker 卡存在（数据源 /worker-status）', RAW.includes('dsb-worker-card') && RAW.includes("API + '/worker-status'"), 'worker card')
check(
  'worker 卡有 drain / resume 两个按钮',
  RAW.includes('dsb-worker-drain') && RAW.includes('dsb-worker-resume') && RAW.includes("workerControl('drain')") && RAW.includes("workerControl('resume')"),
  'drain/resume buttons',
)
check(
  'enabled=false 时整卡不渲染（workerOn 守卫）',
  RAW.includes('const workerOn = !!(workerStat && workerStat.ok !== false && workerStat.enabled)') && /workerOn\s*\?\s*h\(/.test(RAW),
  'workerOn guard',
)

check('窄屏折叠样式存在（@media ≤980px + dsb-sub 让位）', RAW.includes('@media (max-width:980px)') && RAW.includes('.dsb-head .dsb-sub{display:none}') && RAW.includes('@media (max-width:1240px)'), 'media queries')

// v2.7.0（W4）：窄屏收敛两条 —— 只断言媒体查询结构，不做视觉校验。
// 包体里 CSS 是一个字符串数组，每条规则一行，所以按行取出对应媒体查询再查关键字。
const mq1100 = (RAW.match(/@media \(max-width:1100px\)\{[^\n]*/) || [''])[0]
const mq900 = (RAW.match(/@media \(max-width:900px\)\{[^\n]*/) || [''])[0]
check(
  '窄屏 ≤1100px：机器卡改单列纵向堆叠（flex-direction:column + 容器 100%）',
  mq1100.includes('flex-direction:column') && mq1100.includes('width:100%') && RAW.includes("className: 'dsb-mach-grid'"),
  mq1100.slice(0, 160),
)
check(
  '窄屏 ≤900px：隐藏次要列（dsb-col-id 走 display:none，不压字号）',
  mq900.includes('.dsb-col-id{display:none}') && RAW.includes("className: 'dsb-id dsb-col-id'") && !/font-size/.test(mq900),
  mq900.slice(0, 160),
)

// ── 第 2 轮：doctor 三态（运行旧 / 磁盘新 / 远端更新）─────────────────────
const DOCTOR_ANCHOR = 'const [doctor, setDoctor] = React.useState(null)'
const fakeDoctor = { version: '2.6.12', installedVersion: '2.6.13', latestVersion: '2.6.14', updateAvailable: true, role: 'owner', ok: true, checks: [] }
const patched = RAW.replace(DOCTOR_ANCHOR, 'const [doctor, setDoctor] = React.useState(' + JSON.stringify(fakeDoctor) + ')')
check('doctor 初始 state 可被注入（锚点存在）', patched !== RAW, DOCTOR_ANCHOR)

if (patched !== RAW) {
  const skew = renderOnce(patched)
  const skewTexts = flattenText(skew.tree)
  const skewHead = findByClass(skew.tree, 'dsb-head')
  const skewPillNode = skewHead ? findByClass(skewHead, 'dsb-pill dsb-v') : null
  const pillText = skewPillNode ? flattenText(skewPillNode).join('') : ''
  check('运行版本用 doctor.version', pillText.includes('插件 v2.6.12'), JSON.stringify(pillText))
  check('磁盘版本不同 ⇒ 显示「→ 磁盘 v2.6.13」', pillText.includes('→ 磁盘 v2.6.13'), JSON.stringify(pillText))
  check('有新版 ⇒ 显示「↑ v2.6.14」', pillText.includes('↑ v2.6.14'), JSON.stringify(pillText))
  check('提示「重启 DSH 后生效」', String((skewPillNode && skewPillNode.props && skewPillNode.props.title) || '').includes('重启 DSH 后生效'), String((skewPillNode && skewPillNode.props && skewPillNode.props.title) || ''))
  check('doctor 三态下不再重复渲染版本横幅（自检全绿）', !skewTexts.some((t) => t.startsWith('自检：')))
}

// ── 第 3 轮：派工弹窗（v2.7.1 回归 —— 2.7.0 在这里 #130 白屏）────────────────
// 场景：ask=true + summary.nodeModels 非空（worker-1/worker-3 真实形态）+ defaultModel 非空。
// 2.7.0 的 `return h( h('div',…), …, 'div', {…} )` 会在这里被严格假 React 判 #130。
const ASK_ANCHOR = 'const [ask, setAsk] = React.useState(false)'
const DATA_ANCHOR = 'const [data, setData] = React.useState(null)'
const fakeSummary = {
  ok: true,
  counts: { queued: 1, running: 0, done: 3, bad: 0, stale: 0 },
  machines: [
    { id: 'host', name: 'host', online: true, caps: { models: [] } },
    { id: 'worker-1', name: 'worker-1', online: true, caps: { models: [] } },
    { id: 'worker-3', name: 'worker-3', online: true, caps: { models: [] } },
  ],
  nodeModels: {
    'worker-1': {
      models: [
        { provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek Flash', location: 'cloud' },
        { provider: 'local-llama', model: 'qwen35-9b', name: 'Qwen3.5 9B', location: 'local' },
      ],
      defaultModel: null,
    },
    'worker-3': {
      models: [{ provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek Flash', location: 'cloud' }],
      defaultModel: null,
    },
  },
  defaultModel: 'deepseek-account/deepseek-flash',
  tasks: [],
  nodeMap: {},
}
let askPatched = RAW.replace(ASK_ANCHOR, 'const [ask, setAsk] = React.useState(true)')
askPatched = askPatched.replace(DATA_ANCHOR, 'const [data, setData] = React.useState(' + JSON.stringify(fakeSummary) + ')')
check('派工弹窗测试锚点存在（ask/data 初始 state 可注入）', askPatched !== RAW, ASK_ANCHOR + ' / ' + DATA_ANCHOR)

if (askPatched !== RAW) {
  let dlg = null
  let dlgErr = ''
  try {
    dlg = renderOnce(askPatched)
  } catch (e) {
    dlgErr = String((e && e.message) || e)
  }
  check('派工弹窗渲染不抛错（2.7.0 此处 #130）', dlg !== null && dlgErr === '', dlgErr.slice(0, 200))
  if (dlg) {
    const dlgTexts = flattenText(dlg.tree)
    check('派工弹窗含「类型」「模型」两行', dlgTexts.includes('类型') && dlgTexts.includes('模型'), JSON.stringify(dlgTexts.filter((t) => t === '类型' || t === '模型')))
    check('模型下拉渲出清单里的模型（本地/云都有）', dlgTexts.some((t) => /Qwen3\.5 9B/.test(t)) && dlgTexts.some((t) => /DeepSeek Flash/.test(t)), JSON.stringify(dlgTexts.filter((t) => /Qwen|DeepSeek/.test(t)).slice(0, 6)))
    check('有团队默认模型时提示可见', dlgTexts.some((t) => /跟随副机默认（团队默认 deepseek-account\/deepseek-flash）/.test(t)), JSON.stringify(dlgTexts.filter((t) => /跟随副机默认/.test(t))))
  }
}

// 负向用例：把历史缺陷形态（h(h('div',null), 'x')）喂给同一个严格假 React，必须报 #130。
// 这条保证「门禁真的能抓到 2.7.0 那类错误」，而不是只保证当前代码碰巧不崩。
{
  let caught = ''
  const states = []
  const bad = makeSandbox(makeReact(states))
  bad.__bad = null
  vm.createContext(bad)
  try {
    vm.runInContext("const h = (t, ...a) => React.createElement(t, ...a); __bad = h(h('div', null), 'x')", bad, { filename: 'bad-nested-h.js' })
  } catch (e) {
    caught = String((e && e.message) || e)
  }
  check('严格假 React 能抓到「元素对象当 type」（#130 同型）', /#130/.test(caught), caught.slice(0, 160))
}

// ── 第 4 轮：评估卡四态 + 15s 超时重试 + needsAssessment 本机兜底（v2.7.4 UI-1/UI-2 + MC-1..4）───
// 故障 A：2.7.3 runAssess 裸 fetch 无超时（client.js:839 基线），服务端 assess 卡住 ⇒ 永久转圈。
// 故障 B：服务端 saveIdentity 写盘失败只 trace（index.js:817-827 基线）⇒ needsAssessment 恒 true，
//         面板重挂（切「对话」再回来）被重新拉回引导卡。
// 负向门禁：下面 6 条静态断言对旧 bundle（case/lib-client-2.7.0-crash.bak）必须 FAIL。
check('评估请求有 15s 客户端超时（ASSESS_TIMEOUT_MS=15000）', RAW.includes('const ASSESS_TIMEOUT_MS = 15000'), 'ASSESS_TIMEOUT_MS')
check('评估 fetch 带 AbortController（signal 传入，超时可中止）', RAW.includes('new AbortController()') && RAW.includes('signal: assessAbortRef.current'), 'AbortController')
check('超时/失败有专属错误卡且给「重试」出口', RAW.includes('dsb-assess-retry') && RAW.includes('评估超时'), 'dsb-assess-retry')
check('评估成功写本机兜底记录（dsh-assess-done-v1）', RAW.includes("ASSESS_DONE_KEY = 'dsh-assess-done-v1'"), 'dsh-assess-done-v1')
check('写盘失败降级只提示一次（dsh-assess-degrade-notified-v1 + 「不再重复弹出」）', RAW.includes("ASSESS_DEGRADE_NOTIFIED_KEY = 'dsh-assess-degrade-notified-v1'") && RAW.includes('不再重复弹出'), 'degrade-notified')
check('评估卡按 phase 四态渲染（idle/loading/success/error）', ["'loading'", "'error'", "'success'", "'idle'"].every((p) => RAW.includes('assessPhase === ' + p)), 'assessPhase 四分支')
// v2.7.4 主控修订 MC-1/MC-3 的静态锚点（复核反证 1/P1、反证 3/P1）
check('本机兜底记录有 TTL（ASSESS_DONE_TTL_MS），不再永久压制服务端 needsAssessment', RAW.includes('const ASSESS_DONE_TTL_MS = ') && RAW.includes('Date.now() - rec.assessedAt > ASSESS_DONE_TTL_MS'), 'ASSESS_DONE_TTL_MS')
check('兜底记录带 caps 摘要（capsDigest），硬件变了即失效', RAW.includes('function capsDigest(caps)') && RAW.includes('rec.capsDigest !== digest'), 'capsDigest')
check('评估成功后的二段 /identity 刷新失败不翻成 error 卡（解耦）', RAW.includes('.then((r) => r.json())') && RAW.includes('.catch(() => null)'), 'identity-decoupled')

// ── v2.9.9 UI 修复回归锚点（只增不弱化）─────────────────────────────────────
// P2-4：评估 AbortController / 取消标记 / 超时 timer 下沉到实例级 useRef，并有卸载守卫。
check('P2-4 评估 AbortController 改为实例级 useRef（assessAbortRef），不再用模块级共享变量',
  RAW.includes('const assessAbortRef = React.useRef(null)') && RAW.includes('const assessTimerRef = React.useRef(null)') && !RAW.includes('let assessAbortCtl') && !RAW.includes('let assessCancelRequested'),
  'assessAbortRef')
check('P2-4 评估卸载 cleanup：abort 进行中请求 + 清理 15s 超时 timer',
  RAW.includes('assessAbortRef.current.abort()') && RAW.includes('clearAssessTimer()') && RAW.includes('if (!panelAliveRef.current) return'),
  'unmount guard')
// P2-1 / v2.10.4 Issue #10：机器「在跑」计数改走规范机器键共享 helper（服务端标注 m.busy / task.machineKey），
// 显示名 mLabel 只用于展示，不再反推身份或计数（合同变更：旧 mLabel 归一键断言已按新合同更新）。
check('P2-1 / v2.10.4 busy 计数走规范机器键共享 helper（不再 mLabel 猜身份）',
  RAW.includes('const busy = machineBusyOf(tasks, m)') &&
    RAW.includes('const busyN = machineBusyFromLoad(load, m, id)') &&
    RAW.includes('const load = buildMachineLoads(allTasks)') &&
    RAW.includes('const load = buildMachineLoads(tasks)') &&
    !RAW.includes('mLabel(t.machine) === mLabel(m.id)') &&
    !RAW.includes('load[mLabel(id).toLowerCase()]') &&
    !RAW.includes('const k = mLabel(t.machine).toLowerCase()'),
  'machine-key busy')
// P2-2：清理 / 机器详情弹窗复用焦点陷阱 + 专属 ref + 打开聚焦。
check('P2-2 清理/机器详情弹窗复用 makeDialogKeyHandler + 专属 ref + 打开聚焦',
  RAW.includes('onKeyDown: makeDialogKeyHandler(cleanDialogRef') && RAW.includes('onKeyDown: makeDialogKeyHandler(machineDetailRef') && RAW.includes('ref: cleanDialogRef') && RAW.includes('ref: machineDetailRef') && RAW.includes('focusFirstInDialog(cleanDialogRef)') && RAW.includes('focusFirstInDialog(machineDetailRef)'),
  'dialog focus trap')
// P2-3：派工弹窗机器卡键盘可达。
check('P2-3 派工机器卡/自动卡键盘可达（role=button + tabIndex 0 + Enter/Space + aria-pressed）',
  RAW.includes("'aria-pressed': pick === c.id") && RAW.includes("'aria-pressed': pick === ''") && RAW.includes("e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar'"),
  'pick card keyboard')
// P2-5：多处异步回调 await 后加 panelAliveRef 守卫（watchDispatch/openClean/probe/stress/caps 等）。
check('P2-5 异步回调卸载守卫（panelAliveRef 在 await 后 return）',
  (RAW.match(/if \(!panelAliveRef\.current\) return/g) || []).length >= 8,
  'guard count=' + ((RAW.match(/if \(!panelAliveRef\.current\) return/g) || []).length))
// P3：派工弹窗可访问名称 + 输入框 aria-label + 重活操作 ref 同步锁。
check('P3 派工弹窗 aria-labelledby=dsb-ask-title 且标题带 id',
  RAW.includes("'aria-labelledby': 'dsb-ask-title'") && RAW.includes("id: 'dsb-ask-title'"),
  'ask aria-labelledby')
check('P3 搜索/产物/打回/清理输入框补 aria-label',
  RAW.includes("'aria-label': '搜索任务") && RAW.includes("'aria-label': '产物路径") && RAW.includes("'aria-label': '打回原因") && RAW.includes("'aria-label': '清理备注"),
  'input aria-label')
check('P3 重活操作 ref 同步锁（stress / workload / caps 防双击）',
  RAW.includes('stressRunLockRef.current') && RAW.includes('wlRunLockRef.current') && RAW.includes('capsProbeLockRef.current'),
  'heavy op lock')

function findButton(node, label) {
  if (!node || typeof node !== 'object') return null
  if (node.type === 'button' && flattenText(node).indexOf(label) >= 0) return node
  const kids = Array.isArray(node) ? node : node.children || []
  for (const k of kids) {
    const got = findButton(k, label)
    if (got) return got
  }
  return null
}

const IDENT_ANCHOR = 'const [ident, setIdent] = React.useState(null)'
const PHASE_ANCHOR = "const [assessPhase, setAssessPhase] = React.useState('idle')"
const ERR_ANCHOR = "const [assessErr, setAssessErr] = React.useState('')"
const fakeIdent = { ok: true, machine: 'worker-1', needsAssessment: true, assessed: false, assessedAt: 0, caps: null }
const identPatched = RAW.replace(IDENT_ANCHOR, 'const [ident, setIdent] = React.useState(' + JSON.stringify(fakeIdent) + ')')
check('评估卡测试锚点存在（ident 初始 state 可注入）', identPatched !== RAW, IDENT_ANCHOR)

// 4-1 引导态：needsAssessment=true 且无本机兜底 ⇒ 引导卡 + 「开始评估」
if (identPatched !== RAW) {
  const t1 = flattenText(renderOnce(identPatched).tree)
  check('4-1 引导态：needsAssessment=true 且无兜底 ⇒ 「开始评估」引导卡', t1.indexOf('开始评估') >= 0 && t1.some((x) => String(x).includes('还没做过工作能力评估')), '')

  // 4-6 数据翻转（故障 B 主场景）：needsAssessment=true 但本机有兜底记录 ⇒ 按已评估渲染（能力条），不再弹引导卡
  const marker = JSON.stringify({ machine: 'worker-1', assessedAt: Date.now() })  // MC-1：TTL 内才有效，故用当前时间
  const t6 = flattenText(renderOnce(identPatched, { localStorage: { 'dsh-assess-done-v1': marker } }).tree)
  check(
    '4-6 本机兜底：服务端 needsAssessment=true 但有兜底 ⇒ 显示「工作能力」条而非引导卡（重挂不再要求重评）',
    !t6.some((x) => String(x).includes('还没做过工作能力评估')) && t6.some((x) => String(x).includes('· 工作能力')),
    '',
  )

  // 4-7 MC-4 补强（复核三阶段 P0）：ident=null + phase=success 时能力条必须出「占位」而不是崩进 PanelSafe。
  // 这里不注入 ident（保持默认 null），只把 phase 顶成 success —— 正是反证 f 的可达场景。
  const nullIdentSuccess = RAW.replace(PHASE_ANCHOR, PHASE_ANCHOR.replace("'idle'", "'success'"))
  const t7 = flattenText(renderOnce(nullIdentSuccess).tree)
  check(
    '4-7 ident=null + 评估成功 ⇒ 能力条显示「清单待 /identity 刷新」占位（不 crash、不降级）',
    t7.some((x) => String(x).includes('· 工作能力')) && t7.some((x) => String(x).includes('能力清单待 /identity 刷新')),
    '',
  )

  const phasePatched = identPatched.replace(PHASE_ANCHOR, PHASE_ANCHOR.replace("'idle'", "'loading'"))
  check('评估 phase 锚点存在（v2.7.4 才有；旧 bundle 此处必 FAIL）', phasePatched !== identPatched, PHASE_ANCHOR)

  if (phasePatched !== identPatched) {
    // 4-2 loading 态：明示 8 秒上限 + 可取消 —— 不给「永久转圈」留门
    const t2 = flattenText(renderOnce(phasePatched, { deferTimeouts: true }).tree)
    check('4-2 loading 态：明示「最长 15 秒」+ 有「取消」按钮', t2.some((x) => /最长 15 秒/.test(String(x))) && t2.indexOf('取消') >= 0, '')

    // 4-3 error 态：专属错误卡，含原因与「重试」
    const errPatched = identPatched
      .replace(PHASE_ANCHOR, PHASE_ANCHOR.replace("'idle'", "'error'"))
      .replace(ERR_ANCHOR, ERR_ANCHOR.replace("''", "'评估超时（8 秒），可重试'"))
    const t3 = flattenText(renderOnce(errPatched).tree)
    check('4-3 error 态：「评估没有完成」卡 + 「重试」按钮', t3.indexOf('评估没有完成') >= 0 && t3.indexOf('重试') >= 0, '')

    // 4-4 交互超时链（故障 A 主场景）：点「开始评估」→ loading；flush 15s 定时器（fetch 永不落定）
    // → 必须进入 error 卡并给「重试」，绝不永久转圈。旧版这条链永远停在 loading。
    const timeoutRun = renderOnce(identPatched, {
      deferTimeouts: true,
      // 桩必须模拟真 fetch 对 AbortSignal 的行为：abort ⇒ reject(AbortError)。否则这条链测不出超时。
      fetch: (url, init) => {
        if (String(url).indexOf('/assess') >= 0) {
          return new Promise((resolve, reject) => {
            const abortErr = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
            const sig = init && init.signal
            if (sig) {
              if (sig.aborted) reject(abortErr())
              else sig.addEventListener('abort', () => reject(abortErr()))
            }
            // 不 resolve：模拟服务端 assess 永不返回（故障 A 场景）
          })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ ok: true, machine: 'worker-1', needsAssessment: false, assessed: true, assessedAt: 1, caps: null }),
          text: async () => '{}',
        })
      },
    })
    const btnT = findButton(timeoutRun.tree, '开始评估')
    check('4-4a 交互链起点：能找到「开始评估」按钮', Boolean(btnT), '')
    if (btnT) {
      btnT.props.onClick()
      const loadingTexts = flattenText(timeoutRun.rerender())
      check('4-4b 点击后进入 loading 态（明示不会一直转圈）', loadingTexts.some((x) => /不会一直转圈/.test(String(x))), '')
      const flushed = timeoutRun.flushTimers()
      await new Promise((r) => setTimeout(r, 30)) // 让 abort 的 rejection 走完微任务链
      const errTexts = flattenText(timeoutRun.rerender())
      check(
        '4-4c 8s 定时器触发 ⇒ error 卡 + 「重试」出口（旧版此处永久转圈）',
        flushed >= 1 && errTexts.indexOf('重试') >= 0 && errTexts.some((x) => /评估超时/.test(String(x))),
        'flushed=' + flushed,
      )
    }

    // 4-5 成功链：assess 返回 ok ⇒ notice 摘要 + 本机兜底记录写入（旧版没有兜底）
    const okRun = renderOnce(identPatched, {
      fetch: async (url) => {
        if (String(url).indexOf('/assess') >= 0) {
          return { ok: true, status: 200, json: async () => ({ ok: true, machine: 'worker-1', summary: '首次评估完成 worker-1', caps: {} }), text: async () => '{}' }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, machine: 'worker-1', needsAssessment: false, assessed: true, assessedAt: 1763712000000, caps: {} }),
          text: async () => '{}',
        }
      },
    })
    const btnO = findButton(okRun.tree, '开始评估')
    check('4-5a 成功链起点：能找到「开始评估」按钮', Boolean(btnO), '')
    if (btnO) {
      btnO.props.onClick()
      await new Promise((r) => setTimeout(r, 30))
      const doneTexts = flattenText(okRun.rerender())
      check('4-5b 评估成功：notice 出现服务端摘要、引导卡消失', doneTexts.some((x) => String(x).indexOf('首次评估完成 worker-1') >= 0) && doneTexts.indexOf('开始评估') < 0, '')
      check(
        '4-5c 评估成功：本机兜底记录已写入（dsh-assess-done-v1，故障 B 的客户端侧补丁）',
        String(okRun.sandbox.localStorage.getItem('dsh-assess-done-v1') || '').indexOf('"machine":"worker-1"') >= 0,
        '',
      )
    }
  }
}

// ── 第 5 轮：自检报警横幅收缩开关（v2.7.5 U1，用户反馈：笔记本上报警条挡任务列表）────────────
// 负向门禁：旧 bundle 无 dsh-doctor-collapsed-v1 / doctorOpen，以下静态断言必须 FAIL。
check('U1 收缩开关存在（localStorage 键 dsh-doctor-collapsed-v1）', RAW.includes("dsh-doctor-collapsed-v1"), 'doctor-collapsed key')
check('U1 状态与切换函数存在（doctorOpen / toggleDoctor）', RAW.includes('const [doctorOpen, setDoctorOpen]') && RAW.includes('toggleDoctor'), 'doctorOpen/toggleDoctor')
check('U1 收缩条有样式钩子（dsb-doctor-collapsed）', RAW.includes('dsb-doctor-collapsed'), 'dsb-doctor-collapsed')
check('U1 自检不可用不可折叠（仅 doctorOffline 强制展开，可达含错可收起）', RAW.includes('const doctorOffline = Boolean(doctor && doctor.ok === false && !doctor.version)') && RAW.includes('!doctorOpen && !doctorOffline && doctorIssues.length') && RAW.includes('!doctorOffline && doctorIssues.length'), 'doctorOffline 强制展开')

function findByClassOnClick(node, cls) {
  if (!node || typeof node !== 'object') return null
  if (node.props && node.props.className === cls && typeof node.props.onClick === 'function') return node
  for (const k of (Array.isArray(node) ? node : node.children || [])) {
    const g = findByClassOnClick(k, cls)
    if (g) return g
  }
  return null
}

// U1 断言统一用子串匹配（数组 indexOf 是精确元素匹配，'自检：有警告'/'! w1' 这类合并节点会误判）
const hasText = (arr, s) => arr.some((x) => String(x).indexOf(s) >= 0)

const U1_DOCTOR = { ok: true, version: '2.7.4', installedVersion: '2.7.4', role: 'owner', checks: [{ id: 'a', level: 'warn', message: 'w1' }, { id: 'b', level: 'warn', message: 'w2' }] }
const U1_ANCHOR = 'const [doctor, setDoctor] = React.useState(null)'

// U1-a 默认展开：无折叠记忆 ⇒ 完整横幅（标题 + 每条 message + 收起按钮）
{
  const src = RAW.replace(U1_ANCHOR, 'const [doctor, setDoctor] = React.useState(' + JSON.stringify(U1_DOCTOR) + ')')
  const t = flattenText(renderOnce(src).tree)
  check('U1-a 默认展开：标题 + 明细 w1/w2 + 「收起 ▴」按钮', hasText(t, '有警告') && hasText(t, 'w1') && hasText(t, 'w2') && hasText(t, '收起 ▴'), '')

  // U1-b 收缩态：localStorage 记忆 '1' ⇒ 单行摘要，不含明细，可点
  const collapsed = renderOnce(src, { localStorage: { 'dsh-doctor-collapsed-v1': '1' } })
  const tc = flattenText(collapsed.tree)
  const collapsedNode = findByClassOnClick(collapsed.tree, 'dsb-doctor-collapsed')
  check(
    'U1-b 收缩态：单行摘要「2 项待处理…2 警告」且不含明细 w1/w2',
    hasText(tc, '2 项待处理') && !hasText(tc, 'w1') && !hasText(tc, 'w2') && hasText(tc, '2 警告'),
    '',
  )
  check('U1-b2 收缩条可点（onClick + role=button + aria-expanded=false）', Boolean(collapsedNode) && collapsedNode.props.role === 'button' && collapsedNode.props['aria-expanded'] === 'false', '')

  // U1-c 互切：点收缩条 → 展开；点「收起 ▴」 → 收缩 + 记忆落盘
  if (collapsedNode) {
    collapsedNode.props.onClick()
    const tOpen = flattenText(collapsed.rerender())
    check('U1-c1 点收缩条 ⇒ 展开（w1/w2 可见）', hasText(tOpen, 'w1') && hasText(tOpen, 'w2'), '')
  }
  {
    const collapsed2 = renderOnce(src, { localStorage: { 'dsh-doctor-collapsed-v1': '1' } })
    const node2 = findByClassOnClick(collapsed2.tree, 'dsb-doctor-collapsed')
    if (node2) {
      node2.props.onClick()
      const tree2 = collapsed2.rerender()
      const openBtn = findButton(tree2, '收起 ▴')
      check('U1-c2 展开态有「收起 ▴」按钮', Boolean(openBtn), '')
      if (openBtn) {
        openBtn.props.onClick()
        const tC = flattenText(collapsed2.rerender())
        // 收起 ⇒ doctorOpen=false ⇒ toggleDoctor 写入 '1'（'1'=收缩）
        check('U1-c3 点「收起 ▴」 ⇒ 收缩（明细不可见）+ 记忆写入 localStorage（=1）', !hasText(tC, 'w1') && String(collapsed2.sandbox.localStorage.getItem('dsh-doctor-collapsed-v1')) === '1', '')
      }
    }
  }

  // U1-d ok=false 强制展开：即使记忆为收缩，也渲染「自检不可用」且无收起按钮
  const badSrc = RAW.replace(U1_ANCHOR, 'const [doctor, setDoctor] = React.useState(' + JSON.stringify({ ok: false, error: 'boom' }) + ')')
  const tb = flattenText(renderOnce(badSrc, { localStorage: { 'dsh-doctor-collapsed-v1': '1' } }).tree)
  check('U1-d 自检不可用强制展开（collapsed=1 仍可见）且无「收起 ▴」', hasText(tb, '自检不可用') && !hasText(tb, '收起 ▴'), '')

  // U1-e 混合 error+warn 收缩：计数正确 + 错误数红字（不靠颜色单独传达，文案本身含「错误」）
  const mixSrc = RAW.replace(U1_ANCHOR, 'const [doctor, setDoctor] = React.useState(' + JSON.stringify({ ok: true, version: '2.7.4', checks: [{ id: 'e', level: 'error', message: 'e1' }, { id: 'w', level: 'warn', message: 'w9' }] }) + ')')
  const mixRun = renderOnce(mixSrc, { localStorage: { 'dsh-doctor-collapsed-v1': '1' } })
  const tm = flattenText(mixRun.tree)
  check('U1-e 收缩计数「2 项待处理（1 错误 / 1 警告）」', tm.some((x) => String(x).indexOf('2 项待处理') >= 0) && tm.some((x) => String(x).indexOf('1 错误') >= 0) && tm.some((x) => String(x).indexOf('1 警告') >= 0), '')
  const mixNode = findByClassOnClick(mixRun.tree, 'dsb-doctor-collapsed')
  const errSpan = mixNode && (mixNode.children || []).find((c) => c && c.props && String(flattenText(c).join('')) === '1 错误')
  check('U1-e2 错误数红色加粗（color=--dsb-bad, fontWeight 700）', Boolean(errSpan) && errSpan.props.style.color === 'var(--dsb-bad)' && errSpan.props.style.fontWeight === 700, '')

  // U1-f 畸形：checks 非数组 / doctor=null → 不渲染横幅且不崩
  const tBad = flattenText(renderOnce(RAW.replace(U1_ANCHOR, 'const [doctor, setDoctor] = React.useState(' + JSON.stringify({ ok: true, checks: 'corrupted' }) + ')')).tree)
  check('U1-f checks 非数组 ⇒ 横幅不渲染、不崩（:1547 Array.isArray 守卫）', !hasText(tBad, '自检：') && !hasText(tBad, '调度台渲染出错'), '')

  // U1-g（v2.9.7 回归）：自检可达但含 error 级检查项（服务端返回 ok=false 且带 version）→ 展开态应有「收起 ▴」，点击/记忆收缩后折叠成单行条
  const errDoctor = {
    ok: false,
    version: '2.9.7',
    installedVersion: '2.9.7',
    role: 'owner',
    checks: [
      { id: 'manifest', level: 'error', message: '清单版本不一致' },
      { id: 'w', level: 'warn', message: 'w1' },
    ],
  }
  const errSrc = RAW.replace(U1_ANCHOR, 'const [doctor, setDoctor] = React.useState(' + JSON.stringify(errDoctor) + ')')
  const errOpenRun = renderOnce(errSrc)
  const errOpenText = flattenText(errOpenRun.tree)
  const errCollapseBtn = findButton(errOpenRun.tree, '收起 ▴')
  check(
    'U1-g1 可达含错自检（ok=false 且有 version）展开态含「有错误」明细与「收起 ▴」按钮',
    hasText(errOpenText, '有错误') && hasText(errOpenText, '清单版本不一致') && Boolean(errCollapseBtn),
    '',
  )
  if (errCollapseBtn) {
    errCollapseBtn.props.onClick()
    const afterClickTree = errOpenRun.rerender()
    const afterClickText = flattenText(afterClickTree)
    const afterClickBar = findByClassOnClick(afterClickTree, 'dsb-doctor-collapsed')
    check(
      'U1-g2 点击「收起 ▴」折叠成 dsb-doctor-collapsed 单行条（含错误计数）且写记忆 =1',
      Boolean(afterClickBar) &&
        hasText(afterClickText, '2 项待处理') &&
        hasText(afterClickText, '1 错误') &&
        hasText(afterClickText, '1 警告') &&
        !hasText(afterClickText, '清单版本不一致') &&
        String(errOpenRun.sandbox.localStorage.getItem('dsh-doctor-collapsed-v1')) === '1',
      '',
    )
  }
  const errMemRun = renderOnce(errSrc, { localStorage: { 'dsh-doctor-collapsed-v1': '1' } })
  const errMemText = flattenText(errMemRun.tree)
  const errMemBar = findByClassOnClick(errMemRun.tree, 'dsb-doctor-collapsed')
  check(
    'U1-g3 localStorage collapsed=1 时可达含错自检直接折叠成单行条（含错误计数、不含明细）',
    Boolean(errMemBar) &&
      hasText(errMemText, '2 项待处理') &&
      hasText(errMemText, '1 错误') &&
      !hasText(errMemText, '清单版本不一致'),
    '',
  )
}

// v2.7.19：面板「安装更新 / 重启 DSH」的 POST 必须带 UI 守卫要求的 header。
// 漏了会被服务端 403（lib/index.js:5666），而且失败信息此前没有渲染点 ⇒ 点了像没反应。
{
  const src = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')
  const i = src.indexOf("const nodeOp = async (kind, id)")
  const seg = i >= 0 ? src.slice(i, i + 900) : ''
  check('N1 nodeOp 的 fetch 带 UI_HEADERS（x-dsh-team-ui）', /Object\.assign\(\{\},\s*UI_HEADERS/.test(seg), '')
  check('N2 nodeOp 的 fetch 带 credentials same-origin', /credentials:\s*'same-origin'/.test(seg), '')
  check('N3 机器卡渲染 nodeMsg 提示行', /nodeMsg\[String\(m\.id\)\]\s*\n\s*\?\s*h\('div'/.test(src), '')
}
// ── 第 5 轮：F1 能力知晓三态渲染（perf=null / 有历史与无历史 / 仅一台在线）─────────
{
  const findAllByClass = (node, cls, acc = []) => {
    if (!node || typeof node !== 'object') return acc
    const cn = String((node.props && node.props.className) || '')
    if (cn.split(/\s+/).includes(cls)) acc.push(node)
    for (const c of node.children || []) findAllByClass(c, cls, acc)
    return acc
  }
  const hasSub = (arr, sub) => arr.some((x) => String(x).indexOf(sub) >= 0)
  const safeRender = (code) => {
    try { return { run: renderOnce(code), err: '' } } catch (e) { return { run: null, err: String((e && e.message) || e) } }
  }

  // 形态 1：perf=null（老机器未跑 assess）→ 渲染不崩，缺失显示「未知」，无历史显示「约 ?」
  const sumNullPerf = {
    ok: true,
    counts: { queued: 0, running: 0, done: 0, bad: 0, stale: 0 },
    machines: [
      { id: 'worker-1', name: 'worker-1', online: true, busy: 0, caps: null, live: null, perf: null, etaSec: null },
    ],
    nodeModels: {},
    etaByKey: {},
    tasks: [],
    nodeMap: {},
  }
  const nullRes = safeRender(RAW.replace(DATA_ANCHOR, 'const [data, setData] = React.useState(' + JSON.stringify(sumNullPerf) + ')'))
  const nullTexts = nullRes.run ? flattenText(nullRes.run.tree) : []
  const nullFitRows = nullRes.run ? findAllByClass(nullRes.run.tree, 'dsb-fit-row') : []
  const nullPerfRows = nullRes.run ? findAllByClass(nullRes.run.tree, 'dsb-perf-row') : []
  check('F1-1a perf=null 渲染不崩且显示「未知」（不伪造 0）', Boolean(nullRes.run) && nullPerfRows.length > 0 && hasSub(nullTexts, 'CPU 未知') && hasSub(nullTexts, '内存余 未知') && hasSub(nullTexts, '磁盘余 未知'), nullRes.err || JSON.stringify(nullPerfRows.map((n) => flattenText(n).join(''))))
  check('F1-1b perf=null 无历史显示「约 ?」且悬浮含「样本不足」', Boolean(nullRes.run) && nullFitRows.length > 0 && hasSub(nullTexts, '约 ?') && String(nullFitRows[0].props.title || '').includes('样本不足'), nullRes.err || String(nullFitRows[0] && nullFitRows[0].props && nullFitRows[0].props.title))

  // 形态 2：有历史（372s = 6 分 12 秒）+ 无历史（null）+ 派工弹窗推荐后缀与推荐理由
  const sumHist = {
    ok: true,
    counts: { queued: 1, running: 0, done: 5, bad: 0, stale: 0 },
    machines: [
      {
        id: 'worker-1',
        name: 'worker-1',
        online: true,
        busy: 0,
        perf: { cores: 12, memFreeGb: 23.4, memTotalGb: 32, diskFreeGb: 180, gpu: 'NVIDIA GeForce RTX 3070 Ti', models: 4, ffmpeg: true, pwsh: true },
        fit: { machine: 'worker-1', score: 87, reasons: ['12 核 / 内存余 23.4G / 磁盘余 180G / GPU RTX 3070 Ti', '当前空闲'] },
        etaSec: 372,
        etaSamples: 5,
      },
      {
        id: 'worker-3',
        name: 'worker-3',
        online: true,
        busy: 1,
        perf: { cores: 8, memFreeGb: 12, memTotalGb: 16, diskFreeGb: 90, gpu: 'NVIDIA GeForce GTX 1080', models: 2, ffmpeg: true, pwsh: true },
        fit: { machine: 'worker-3', score: 48, reasons: ['8 核 / 内存余 12G / 磁盘余 90G / GPU GTX 1080', '正在跑 1 个任务 ⇒ 排后'] },
        etaSec: null,
        etaSamples: 1,
      },
    ],
    nodeModels: {
      'worker-1': { models: [{ provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek Flash', location: 'cloud' }] },
      'worker-3': { models: [{ provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek Flash', location: 'cloud' }] },
    },
    etaByKey: { 'worker-1|agent|': { p50Sec: 372, samples: 5 } },
    tasks: [{ id: 't-run', status: 'running', machine: 'worker-3' }],
    nodeMap: {},
  }
  const histRes = safeRender(
    RAW
      .replace(ASK_ANCHOR, 'const [ask, setAsk] = React.useState(true)')
      .replace(DATA_ANCHOR, 'const [data, setData] = React.useState(' + JSON.stringify(sumHist) + ')'),
  )
  const histTexts = histRes.run ? flattenText(histRes.run.tree) : []
  const histFitRows = histRes.run ? findAllByClass(histRes.run.tree, 'dsb-fit-row') : []
  const recRows = histRes.run ? findAllByClass(histRes.run.tree, 'dsb-rec-reason') : []
  check('F1-2a 机器卡显示「适配 87 · 约 6 分 12 秒」与无历史「约 ?」', Boolean(histRes.run) && hasSub(histTexts, '约 6 分 12 秒') && hasSub(histTexts, '约 ?') && hasSub(histTexts, '87'), histRes.err || JSON.stringify(histFitRows.map((n) => flattenText(n).join(''))))
  check('F1-2b 机器卡悬浮 title 列出 reasons', Boolean(histRes.run) && histFitRows.some((n) => String((n.props && n.props.title) || '').includes('RTX 3070 Ti')), histRes.err || JSON.stringify(histFitRows.map((n) => n.props && n.props.title)))
  check('F1-2c 派工弹窗推荐机器后缀「（推荐 87）」+ 一行「推荐理由：」', Boolean(histRes.run) && hasSub(histTexts, '（推荐 87）') && recRows.length > 0 && hasSub(flattenText(recRows[0]), '推荐理由：'), histRes.err || JSON.stringify(recRows.map((n) => flattenText(n).join(''))))

  // 形态 3：仅一台在线（worker-1 在线，worker-3 离线）→ 仅推荐在线机，离线机适配 0
  const sumSingle = {
    ok: true,
    counts: { queued: 0, running: 0, done: 0, bad: 0, stale: 0 },
    machines: [
      { id: 'worker-1', name: 'worker-1', online: true, busy: 0, perf: { cores: 12, memFreeGb: 16, memTotalGb: 32, diskFreeGb: 100, gpu: 'Arc', models: 2, ffmpeg: true, pwsh: true }, etaSec: null },
      { id: 'worker-3', name: 'worker-3', online: false, busy: 0, perf: { cores: 16, memFreeGb: 32, memTotalGb: 64, diskFreeGb: 400, gpu: 'GTX 1080', models: 3, ffmpeg: true, pwsh: true }, etaSec: null },
    ],
    nodeModels: {},
    etaByKey: {},
    tasks: [],
    nodeMap: {},
  }
  const singleRes = safeRender(
    RAW
      .replace(ASK_ANCHOR, 'const [ask, setAsk] = React.useState(true)')
      .replace(DATA_ANCHOR, 'const [data, setData] = React.useState(' + JSON.stringify(sumSingle) + ')'),
  )
  const singleTexts = singleRes.run ? flattenText(singleRes.run.tree) : []
  const singleFitRows = singleRes.run ? findAllByClass(singleRes.run.tree, 'dsb-fit-row') : []
  check('F1-3 仅一台在线：在线机获「（推荐 …）」，离线机适配 0 且 title 含「离线」', Boolean(singleRes.run) && singleTexts.some((t) => /worker-1（推荐 \d+）/.test(String(t))) && singleFitRows.some((n) => String((n.props && n.props.title) || '').includes('离线') && flattenText(n).join('').includes('适配 0')), singleRes.err || JSON.stringify(singleFitRows.map((n) => ({ t: flattenText(n).join(''), title: n.props && n.props.title }))))

  // R-11（R4 / R7）：首屏 data=null 显示「加载中…」；failed 任务行内无「打回」按钮
  {
    const initRun = renderOnce(RAW)
    const emptyNode = findByClass(initRun.tree, 'dsb-empty')
    const emptyStr = emptyNode ? flattenText(emptyNode).join('') : ''
    check('R-11-R7 首屏 data=null 显示「加载中…」', emptyStr === '加载中…', JSON.stringify(emptyStr))

    const sumFailed = {
      ok: true,
      counts: { queued: 0, running: 0, done: 0, bad: 1, stale: 0 },
      machines: [],
      nodeModels: {},
      etaByKey: {},
      tasks: [{ id: 't-fail-1', title: '失败任务', status: 'failed', machine: 'worker-1', updatedAt: Date.now() }],
      nodeMap: {},
    }
    const failSrc = RAW
      .replace(DATA_ANCHOR, 'const [data, setData] = React.useState(' + JSON.stringify(sumFailed) + ')')
      .replace("const [filter, setFilter] = React.useState('active')", "const [filter, setFilter] = React.useState('all')")
    const failRun = renderOnce(failSrc)
    const rowActs = findAllByClass(failRun.tree, 'dsb-acts')
    const hasInlineBlock = rowActs.some((n) => flattenText(n).includes('打回'))
    check('R-11-R4 failed 任务行内不显示「打回」按钮', !hasInlineBlock, JSON.stringify(rowActs.map((n) => flattenText(n))))
  }
}

// ── 第 7 轮：UI-01 / UI-09 扫码弹窗失败/切角色清旧码、请求序号防乱序、关弹窗清 pairData ──
{
  const findNode = (node, pred) => {
    if (!node || typeof node !== 'object') return null
    if (pred(node)) return node
    const kids = Array.isArray(node) ? node : node.children || []
    for (const k of kids) {
      const got = findNode(k, pred)
      if (got) return got
    }
    return null
  }
  const hasQrImg = (tree) => Boolean(findNode(tree, (n) => n.type === 'img' && n.props && n.props.alt === '配对二维码'))
  const findBtnText = (tree, label) =>
    findNode(tree, (n) => n.type === 'button' && flattenText(n).join('').includes(label))
  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    await new Promise((r) => setTimeout(r, 15))
  }
  const makeResp = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  })

  // UI-01a（2.9.2 起语义反转）：429 / 失败分支不得清掉仍在有效期内的旧码；
  // 错误提示叠在下面，避免用户手上唯一可用的二维码被藏掉（T5）。
  let pairMode = 'ok1'
  const runA = renderOnce(RAW, {
    fetch: async (url) => {
      const u = String(url)
      if (u.endsWith('/session')) return makeResp(200, { ok: true, token: 'sess-ui01a' })
      if (u.endsWith('/pair')) {
        if (pairMode === 'ok1') {
          return makeResp(200, {
            ok: true,
            role: 'operator',
            code: 'OP1111',
            svg: '<svg>OP</svg>',
            expires_at: Math.floor(Date.now() / 1000) + 120,
            payload: { u: 'http://192.0.2.10:8965' },
          })
        }
        return makeResp(429, { ok: false, error: 'rate-limited', hint: '生成配对码过于频繁' })
      }
      return makeResp(200, { ok: true })
    },
  })
  const pairBtnA = findNode(runA.tree, (n) => n.type === 'button' && String((n.props && n.props.className) || '').includes('dsb-pair-btn'))
  check('UI-01 起点：能找到扫码配对按钮', Boolean(pairBtnA))
  if (pairBtnA) {
    pairBtnA.props.onClick()
    await flushMicrotasks()
    const tree1 = runA.rerender()
    check('UI-01a 前置：首次出码成功显示二维码 OP1111', hasQrImg(tree1) && flattenText(tree1).join('').includes('OP1111'))

    pairMode = '429'
    const roleSelect = findNode(tree1, (n) => n.type === 'select' && n.props && n.props.value === 'operator')
    if (roleSelect && roleSelect.props && typeof roleSelect.props.onChange === 'function') {
      roleSelect.props.onChange({ target: { value: 'viewer' } })
      await flushMicrotasks()
    }
    const tree2 = runA.rerender()
    const txt2 = flattenText(tree2).join('')
    check(
      'UI-01a/T5：切角色触发 /api/pair 429 后旧二维码仍可见且错误提示叠加',
      hasQrImg(tree2) && txt2.includes('OP1111') && txt2.includes('生成配对码过于频繁') && !txt2.includes('二维码已失效'),
      'hasQr=' + hasQrImg(tree2) + ' txt=' + txt2.slice(0, 160),
    )
  }

  // UI-01b：乱序响应防护 —— 请求 A(operator) 后到不得覆盖先回的请求 B(viewer)
  const deferreds = []
  const runB = renderOnce(RAW, {
    fetch: (url) => {
      const u = String(url)
      if (u.endsWith('/session')) return Promise.resolve(makeResp(200, { ok: true, token: 'sess-ui01b' }))
      if (u.endsWith('/pair')) {
        return new Promise((resolve) => {
          deferreds.push(resolve)
        })
      }
      return Promise.resolve(makeResp(200, { ok: true }))
    },
  })
  const pairBtnB = findNode(runB.tree, (n) => n.type === 'button' && String((n.props && n.props.className) || '').includes('dsb-pair-btn'))
  if (pairBtnB) {
    pairBtnB.props.onClick()
    await Promise.resolve()
    const treeLoading = runB.rerender()
    const roleSelectB = findNode(treeLoading, (n) => n.type === 'select' && n.props && n.props.value === 'operator')
    if (roleSelectB && roleSelectB.props && typeof roleSelectB.props.onChange === 'function') {
      roleSelectB.props.onChange({ target: { value: 'viewer' } })
      await flushMicrotasks()
    }
    const hasTwoInFlight = deferreds.length >= 2
    if (hasTwoInFlight) {
      // B 先返回
      deferreds[1](makeResp(200, {
        ok: true,
        role: 'viewer',
        code: 'BBBB22',
        svg: '<svg>B</svg>',
        expires_at: Math.floor(Date.now() / 1000) + 120,
        payload: { u: 'http://192.0.2.10:8965' },
      }))
      await flushMicrotasks()
      const treeAfterB = runB.rerender()
      const txtAfterB = flattenText(treeAfterB).join('')

      // A 后返回（过期响应必须被丢弃）
      deferreds[0](makeResp(200, {
        ok: true,
        role: 'operator',
        code: 'AAAA11',
        svg: '<svg>A</svg>',
        expires_at: Math.floor(Date.now() / 1000) + 120,
        payload: { u: 'http://192.0.2.10:8965' },
      }))
      await flushMicrotasks()
      const treeAfterA = runB.rerender()
      const txtAfterA = flattenText(treeAfterA).join('')
      const refreshBtn = findBtnText(treeAfterA, '换一张')
      check(
        'UI-01b：请求 A 后到不覆盖先回的 B（始终显示 BBBB22 且未锁死）',
        txtAfterB.includes('BBBB22') && txtAfterA.includes('BBBB22') && !txtAfterA.includes('AAAA11') && Boolean(refreshBtn && !refreshBtn.props.disabled),
        `afterB=${txtAfterB.includes('BBBB22')} afterA_hasB=${txtAfterA.includes('BBBB22')} afterA_hasA=${txtAfterA.includes('AAAA11')}`,
      )

      // UI-09（2.9.2 起）：关闭清空 UI 状态；重开时若码仍在有效期则直接复用（不发新请求），
      // 不再是「旧码在新请求 pending 期间闪现」的语义。
      const closeBtn = findBtnText(treeAfterA, '关闭')
      if (closeBtn) closeBtn.props.onClick()
      const treeClosed = runB.rerender()
      const pairBtnReopen = findNode(treeClosed, (n) => n.type === 'button' && String((n.props && n.props.className) || '').includes('dsb-pair-btn'))
      if (pairBtnReopen) pairBtnReopen.props.onClick()
      await Promise.resolve()
      const treeReopened = runB.rerender()
      check(
        'UI-09：关弹窗清空、重开复用仍有效的码且不发起新 /pair',
        deferreds.length === 2 && hasQrImg(treeReopened) && flattenText(treeReopened).join('').includes('BBBB22'),
        'deferreds=' + deferreds.length + ' hasQrOnReopen=' + hasQrImg(treeReopened),
      )
    } else {
      check('UI-01b：乱序请求模拟（未能并发发起 2 个 /pair 请求）', false, 'deferreds=' + deferreds.length)
      check('UI-09：关闭弹窗清 pairData', false, 'skipped due to UI-01b')
    }
  }
}

// ── 第 8 轮（2.9.2 / T4、T5）：配对码复用与失败保留旧码 ──
{
  const findNode8 = (node, pred) => {
    if (!node || typeof node !== 'object') return null
    if (pred(node)) return node
    const kids = Array.isArray(node) ? node : node.children || []
    for (const k of kids) {
      const got = findNode8(k, pred)
      if (got) return got
    }
    return null
  }
  const hasQr8 = (tree) => Boolean(findNode8(tree, (n) => n.type === 'img' && n.props && n.props.alt === '配对二维码'))
  const btn8 = (tree, label) => findNode8(tree, (n) => n.type === 'button' && flattenText(n).join('').includes(label))
  const flush8 = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    await new Promise((r) => setTimeout(r, 15))
  }
  const resp8 = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  })
  const pairBtn8 = (tree) => findNode8(tree, (n) => n.type === 'button' && String((n.props && n.props.className) || '').includes('dsb-pair-btn'))

  // T4：同角色同 IP 连点「换一张」只发 1 次 /pair；角色切换发第 2 次；剩余 <3s 刷新发新码。
  {
    let pairCalls = 0
    let lastPairBody = null
    const lanUrls = [
      { ip: '192.0.2.10', label: 'LAN 192.0.2.10', url: 'http://192.0.2.10:8965' },
      { ip: '192.0.2.5', label: 'LAN 192.0.2.5', url: 'http://192.0.2.5:8965' },
    ]
    const run = renderOnce(RAW, {
      fetch: async (url, init) => {
        const u = String(url)
        if (u.endsWith('/session')) return resp8(200, { ok: true, token: 'sess-t4' })
        if (u.endsWith('/pair')) {
          pairCalls += 1
          let body = {}
          try {
            body = JSON.parse((init && init.body) || '{}')
          } catch {
            /* ignore */
          }
          lastPairBody = body
          const role = body.role || 'operator'
          const code = ['T4AAAA', 'T4BBBB', 'T4CCCC', 'T4DDDD'][pairCalls - 1] || 'T4ZZZZ'
          const expires = pairCalls === 2 ? Math.floor(Date.now() / 1000) + 2 : Math.floor(Date.now() / 1000) + 120
          return resp8(200, { ok: true, role, code, svg: '<svg>' + code + '</svg>', expires_at: expires, payload: { u: 'http://192.0.2.10:8965' }, lan_urls: lanUrls })
        }
        return resp8(200, { ok: true })
      },
    })
    const open = pairBtn8(run.tree)
    check('T4 前置：找到扫码配对按钮', Boolean(open))
    if (open) {
      open.props.onClick()
      await flush8()
      let tree = run.rerender()
      check('T4 前置：首次出码只发 1 次 /pair', pairCalls === 1 && hasQr8(tree), 'calls=' + pairCalls)

      const refresh1 = btn8(tree, '换一张')
      check('T4 前置：找到「换一张」按钮', Boolean(refresh1))
      if (refresh1) {
        refresh1.props.onClick()
        await flush8()
        tree = run.rerender()
        const txt = flattenText(tree).join('')
        check(
          'T4：同角色同 IP 连点「换一张」复用当前码（只发 1 次 /pair）',
          pairCalls === 1 && flattenText(tree).join('').includes('T4AAAA') && txt.includes('当前二维码仍有效'),
          'calls=' + pairCalls + ' txt=' + txt.slice(0, 120),
        )
      }

      const closeBtn = btn8(tree, '关闭')
      if (closeBtn) {
        closeBtn.props.onClick()
        await flush8()
        const closedTree = run.rerender()
        check('T4 前置：关闭弹窗清空当前二维码', !hasQr8(closedTree))
        const reopen = pairBtn8(closedTree)
        if (reopen) reopen.props.onClick()
        await flush8()
        tree = run.rerender()
        check(
          'T4：关掉再打开也复用有效码（仍只 1 次 /pair）',
          pairCalls === 1 && flattenText(tree).join('').includes('T4AAAA'),
          'calls=' + pairCalls,
        )
      } else {
        check('T4：关掉再打开也复用有效码（找到「关闭」）', false)
      }

      const roleSel = findNode8(tree, (n) => n.type === 'select' && n.props && n.props.value === 'operator')
      if (roleSel && typeof roleSel.props.onChange === 'function') {
        roleSel.props.onChange({ target: { value: 'viewer' } })
        await flush8()
        tree = run.rerender()
        check(
          'T4：切换角色必须重新出码（第 2 次 /pair，viewer）',
          pairCalls === 2 && flattenText(tree).join('').includes('T4BBBB'),
          'calls=' + pairCalls,
        )
      } else {
        check('T4：切换角色必须重新出码（找到 operator 下拉框）', false)
      }

      const refresh2 = btn8(tree, '换一张')
      if (refresh2) {
        refresh2.props.onClick()
        await flush8()
        tree = run.rerender()
        check(
          'T4：剩余 <3s 时刷新必须发新码（第 3 次 /pair）',
          pairCalls === 3 && flattenText(tree).join('').includes('T4CCCC'),
          'calls=' + pairCalls,
        )
      } else {
        check('T4：剩余 <3s 时刷新必须发新码（找到「换一张」）', false)
      }

      // 红线复审缺口：T4 假响应原先缺 lan_urls，LAN IP 切换入口（第 3 个复用入口）从未被走到。
      const ipSel = findNode8(tree, (n) => n.type === 'select' && n.props && n.props.value === '192.0.2.10')
      if (ipSel && typeof ipSel.props.onChange === 'function') {
        ipSel.props.onChange({ target: { value: '192.0.2.5' } })
        await flush8()
        tree = run.rerender()
        check(
          'T4：切换局域网地址必须重新出码（第 4 次 /pair，lan_ip=192.0.2.5）',
          pairCalls === 4 && lastPairBody && lastPairBody.lan_ip === '192.0.2.5' && flattenText(tree).join('').includes('T4DDDD'),
          'calls=' + pairCalls + ' body=' + JSON.stringify(lastPairBody),
        )
      } else {
        check('T4：切换局域网地址必须重新出码（找到局域网地址下拉框）', false)
      }
    }
  }

  // T4c：旧码已过期且弹窗关闭后重开再撞 429，错误提示不得谎称「仍显示上一次二维码」。
  {
    let calls = 0
    const run = renderOnce(RAW, {
      fetch: async (url) => {
        const u = String(url)
        if (u.endsWith('/session')) return resp8(200, { ok: true, token: 'sess-t4c' })
        if (u.endsWith('/pair')) {
          calls += 1
          if (calls === 1) {
            return resp8(200, {
              ok: true, role: 'operator', code: 'T4E111', svg: '<svg>E</svg>',
              expires_at: Math.floor(Date.now() / 1000) - 1, payload: {}, lan_urls: [],
            })
          }
          return resp8(429, { ok: false, error: 'too-many-active-codes', hint: '活跃配对码已达上限（5 个），请等待过期或使用现有码' })
        }
        return resp8(200, { ok: true })
      },
    })
    const open = pairBtn8(run.tree)
    if (open) {
      open.props.onClick()
      await flush8()
      let tree = run.rerender()
      const close = btn8(tree, '关闭')
      if (close) {
        close.props.onClick()
        await flush8()
        tree = run.rerender()
      }
      const reopen = pairBtn8(tree)
      if (reopen) reopen.props.onClick()
      await flush8()
      tree = run.rerender()
      const txt = flattenText(tree).join('')
      check(
        'T4c：旧码过期/已关闭后重开撞 429，不谎称仍显示旧码',
        calls === 2 && txt.includes('上限') && !txt.includes('当前显示的仍是上一次生成的二维码'),
        'calls=' + calls + ' txt=' + txt.slice(0, 160),
      )
    } else {
      check('T4c：找到扫码配对按钮', false)
    }
  }

  // T4b：倒计时归零后隐藏二维码，避免继续扫过期码。
  {
    const run = renderOnce(RAW, {
      fetch: async (url) => {
        const u = String(url)
        if (u.endsWith('/session')) return resp8(200, { ok: true, token: 'sess-t4b' })
        if (u.endsWith('/pair')) {
          return resp8(200, {
            ok: true,
            role: 'operator',
            code: 'T4EXPI',
            svg: '<svg>expired</svg>',
            expires_at: Math.floor(Date.now() / 1000),
            payload: { u: 'http://192.0.2.10:8965' },
          })
        }
        return resp8(200, { ok: true })
      },
    })
    const open = pairBtn8(run.tree)
    if (open) {
      open.props.onClick()
      await flush8()
      const tree = run.rerender()
      const txt = flattenText(tree).join('')
      check(
        'T4b：倒计时归零后隐藏二维码并提示已过期',
        !hasQr8(tree) && txt.includes('二维码已过期'),
        'hasQr=' + hasQr8(tree),
      )
    }
  }

  // T5：429 时旧二维码仍可见、错误提示叠加、不出现空白。
  {
    let pairCalls = 0
    const run = renderOnce(RAW, {
      fetch: async (url) => {
        const u = String(url)
        if (u.endsWith('/session')) return resp8(200, { ok: true, token: 'sess-t5' })
        if (u.endsWith('/pair')) {
          pairCalls += 1
          if (pairCalls === 1) {
            return resp8(200, {
              ok: true,
              role: 'operator',
              code: 'T5AAAA',
              svg: '<svg>T5</svg>',
              expires_at: Math.floor(Date.now() / 1000) + 120,
              payload: { u: 'http://192.0.2.10:8965' },
            })
          }
          return resp8(429, { ok: false, error: 'rate-limited', hint: '生成配对码过于频繁（T5）' })
        }
        return resp8(200, { ok: true })
      },
    })
    const open = pairBtn8(run.tree)
    if (open) {
      open.props.onClick()
      await flush8()
      let tree = run.rerender()
      check('T5 前置：首次出码显示 T5AAAA', hasQr8(tree) && flattenText(tree).join('').includes('T5AAAA'))

      const roleSel = findNode8(tree, (n) => n.type === 'select' && n.props && n.props.value === 'operator')
      if (roleSel && typeof roleSel.props.onChange === 'function') {
        roleSel.props.onChange({ target: { value: 'viewer' } })
        await flush8()
        tree = run.rerender()
        const txt = flattenText(tree).join('')
        check(
          'T5：429 后旧二维码仍可见、错误提示叠加、不出现空白',
          pairCalls === 2 && hasQr8(tree) && txt.includes('T5AAAA') && txt.includes('生成配对码过于频繁（T5）') && txt.includes('未重新生成'),
          'calls=' + pairCalls + ' hasQr=' + hasQr8(tree) + ' txt=' + txt.slice(0, 160),
        )
      } else {
        check('T5：429 后旧二维码仍可见（找到 operator 下拉框）', false)
      }
    }
  }
}

// ── TA-44 / TA-45 无障碍与容器响应式回归断言 ──────────────────────────────────
{
  const rootTree = renderOnce(RAW).tree
  check('TA-44 UI-13: 存在 aria-live 区域（polite + assertive）',
    RAW.includes("'aria-live': 'polite'") && RAW.includes("'aria-live': 'assertive'"),
    'aria-live count=' + ((RAW.match(/aria-live/g) || []).length))
  check('TA-44 UI-14: 根容器 role=region 且主标题为 h1.dsb-title',
    rootTree && rootTree.props && rootTree.props.role === 'region' && RAW.includes("h('h1', { className: 'dsb-title' }"),
    'root.role=' + (rootTree && rootTree.props && rootTree.props.role))
  check('TA-44 UI-3: 补齐 1100px 与 900px @container 孪生规则',
    RAW.includes('@container (max-width:1100px)') && RAW.includes('@container (max-width:900px)'),
    '@container count=' + ((RAW.match(/@container /g) || []).length))
  check('TA-44 UI-4: 机器网格移除内层固定 maxHeight/overflowY 滚动',
    RAW.includes("{ className: 'dsb-mach-grid', style: { display: 'flex', flexWrap: 'wrap', gap: 10 } }") &&
      !RAW.includes("maxHeight: 'min(46vh, 340px)'"),
    'mach-grid flat flow')
  check('TA-44 UI-16: 主题与桌宠按钮均含 aria-label 与 aria-pressed',
    RAW.includes("'aria-label': '切换深色或浅色主题', 'aria-pressed': theme === 'light'") &&
      RAW.includes("'aria-label': '显示或隐藏桌宠', 'aria-pressed': petVisible"),
    'theme+pet aria-pressed')
  const dialogLines = RAW.split('\n').filter((l) => l.includes("role: 'dialog'"))
  const cardDialogCount = RAW.split('\n').filter((l) => l.includes("className: 'dsb-card'") && l.includes("role: 'dialog'")).length
  const modalDialogCount = (RAW.match(/className:\s*'dsb-modal'[\s\S]{0,80}role:\s*'dialog'/g) || []).length
  check('TA-45: 全部 6 处 role=dialog 统一挂在 .dsb-card（0 处挂在 .dsb-modal）',
    dialogLines.length === 6 && cardDialogCount === 5 && modalDialogCount === 0 &&
      RAW.includes("className: 'dsb-card',\n                  role: 'dialog',"),
    'total=' + dialogLines.length + ' singleLineCard=' + cardDialogCount + ' modalDialog=' + modalDialogCount)
  check('TA-45: 无 index key（key: idx）',
    !/\bkey\s*:\s*idx\b/.test(RAW),
    'no key: idx')
  check('TA-45: 9 处表单控件均具备 aria-label',
    RAW.includes("'aria-label': '本机显示名'") &&
      RAW.includes("'aria-label': '选择探测项 '") &&
      RAW.includes("'aria-label': '配对角色'") &&
      RAW.includes("'aria-label': '局域网地址'") &&
      RAW.includes("'aria-label': '机器显示名'") &&
      RAW.includes("'aria-label': '模型用途标签 '") &&
      RAW.includes("'aria-label': '模型部署位置 '") &&
      RAW.includes("'aria-label': '允许高风险任务使用未验证模型'") &&
      RAW.includes("'aria-label': '一句话派工目标'"),
    '9 form controls labeled')
}

const failed = results.filter((r) => !r.cond)
console.log(
  failed.length
    ? `FAIL  client-render-smoke：${failed.length}/${results.length} 项不通过`
    : `PASS  client-render-smoke：${results.length}/${results.length} 项（插件 v${pkg.version} 常显于面板标题区）`,
)
if (failed.length) process.exitCode = 1
