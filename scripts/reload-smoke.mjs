#!/usr/bin/env node
/**
 * 隔离重载冒烟（不连真实 DSH、不碰真实板子）
 *
 * 目的：验证 dsh-team 在「卸载 → 重新装载」时的资源回收是否符合 webserver 的真实语义。
 * 假 webserver 复刻 dsh-host-webserver 的 register()：同路径再注册即抛
 *   `webserver: duplicate <kind> route "<path>"`
 * 成功则返回一个按路径删除的 disposer —— 与 app.asar 里 dsh-host-webserver/lib/index.js:377-384 一致。
 *
 * 场景 A：正常重载（旧实例先 cleanup，再 apply 新实例）→ 必须干净、不撞名
 * 场景 B：旧实例没被 dispose（DSH 面板「禁用→启用」时的真实形态）→ 断言第二次
 *         apply 必须因路由撞名失败，且旧实例那套路由保持不动（v1.3.3 起计入失败）
 *
 * 退出码 0 表示 A/B/C 全过。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../lib/index.js'

// v1.4.2：这个脚本会 apply 插件，插件会把配置写回 state dir。
// 不隔离的话会把测试配置（token:'x' 之类）写进真实的 ~/.dsh/dsh-team/config.json。
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-team-reload-smoke-'))
process.env.DSH_TEAM_STATE_DIR = STATE_DIR
const IDENTITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-team-reload-identity-'))
process.env.DSH_TEAM_IDENTITY_DIR = IDENTITY_DIR

class FakeWebServer {
  constructor() {
    this.exact = new Map()
    this.prefixes = new Map()
  }

  register(route) {
    const table = route.kind === 'exact' ? this.exact : this.prefixes
    if (table.has(route.path)) {
      throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`)
    }
    table.set(route.path, route)
    return () => {
      // 只删自己那一条：旧实例的 disposer 不该把新实例的同名路由带走
      if (table.get(route.path) === route) table.delete(route.path)
    }
  }
}

function makeCtx(ws) {
  const tools = new Map()
  const subs = []
  const effects = []
  const base = {
    tools: {
      register: (t) => {
        tools.set(t.name, t)
        return () => {
          // 真服务的 disposer 也只摘自己那一条；按名字无脑删会误伤新实例的同名工具
          if (tools.get(t.name) === t) tools.delete(t.name)
        }
      },
    },
    webServer: ws,
    get: () => undefined,
    on: (event, fn) => {
      subs.push({ event, fn })
      return () => {
        const i = subs.findIndex((s) => s.event === event && s.fn === fn)
        if (i >= 0) subs.splice(i, 1)
      }
    },
    effect: (fn) => {
      effects.push(fn)
      return () => {}
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  }
  // 复刻 cordis ctx 的一个关键约束：服务属性不能在派生上下文里再赋值，
  // 否则真宿主会抛 `cannot set property "tools" in multiple fibers`（v1.1.11 首版就栽在这）。
  const ctx = new Proxy(base, {
    set(target, prop, value) {
      if (prop === 'tools' || prop === 'webServer') {
        throw new Error(`cannot set property "${String(prop)}" in multiple fibers`)
      }
      target[prop] = value
      return true
    },
  })
  const fiberDispose = () => {
    // Cordis 卸载：运行 effect 的 setup 回调，再执行它们返回的 disposer（后进先出）。
    while (effects.length) {
      const fn = effects.pop()
      try {
        const dispose = fn()
        if (typeof dispose === 'function') dispose()
      } catch {
        /* 与 cordis 一致：单个 effect 失败不阻断其余卸载 */
      }
    }
  }
  return { ctx, tools, subs, effects, fiberDispose }
}

const cfg = {
  boardUrl: 'http://127.0.0.1:9', // 关闭的端口：任何网络调用都快速失败，不碰真实板子
  machine: 'harness',
  autoDispatch: false,
  timeoutMs: 300,
  allowedRoots: [],
}

let failed = 0
const check = (cond, msg) => {
  console.log(`${cond ? '✅' : '❌'} ${msg}`)
  if (!cond) failed += 1
}

/* 场景 A：正常重载 */
console.log('— 场景 A：apply → cleanup → apply（正常重载）')
{
  const ws = new FakeWebServer()
  const a = makeCtx(ws)
  const clean1 = apply(a.ctx, cfg)
  check(typeof clean1 === 'function', 'A1 apply 返回 cleanup 函数')
  check(ws.exact.size === 38, `A2 首次注册 38 条路由（实际 ${ws.exact.size}）`)
  const toolCount = a.tools.size
  check(toolCount > 0, `A3 工具已注册（${toolCount} 个）`)

  clean1()
  check(ws.exact.size === 0, `A4 cleanup 后路由清空（实际 ${ws.exact.size}）`)
  check(a.tools.size === 0, `A5 cleanup 后工具清空（原 ${toolCount}，剩 ${a.tools.size}）`)
  check(a.subs.length === 0, `A6 cleanup 后事件订阅退订（剩 ${a.subs.length}）`)

  const b = makeCtx(ws)
  let err = null
  let clean2 = null
  try {
    clean2 = apply(b.ctx, cfg)
  } catch (e) {
    err = e
  }
  check(!err, `A7 重载到同一 webserver 不撞名${err ? '：' + err.message : ''}`)
  check(ws.exact.size === 38, `A8 新实例注册 38 条路由（实际 ${ws.exact.size}）`)
  if (typeof clean2 === 'function') clean2()
}

/* 场景 B：旧实例没被 dispose —— 面板「禁用→启用」的真实形态 */
console.log('\n— 场景 B：旧实例未 cleanup 就再 apply（DSH 重载实测形态，v1.4.0 起降级）')
{
  const ws = new FakeWebServer()
  const a = makeCtx(ws)
  apply(a.ctx, cfg) // 故意不调用 cleanup，模拟宿主没卸载旧实例

  const b = makeCtx(ws)
  let err = null
  let clean2 = null
  try {
    clean2 = apply(b.ctx, cfg)
  } catch (e) {
    err = e
  }
  // v1.4.0：以前这里整体 rollback，宿主只能整机重启。现在逐条降级——工具、定时器、
  // 调度器照常起来，只是 UI 路由仍由旧实例应答（doctor 会报出来）。
  check(!err, `B1 撞名时降级加载而不是抛错${err ? '：' + err.message : ''}`)
  check(ws.exact.size === 38, `B2 旧实例的路由仍在（实际 ${ws.exact.size}）`)
  check(b.tools.size > 0, `B3 降级时新实例的工具仍然注册（${b.tools.size} 个）`)
  if (typeof clean2 === 'function') clean2()
  check(ws.exact.size === 38, `B4 降级实例 cleanup 不会误删旧实例的路由（实际 ${ws.exact.size}）`)
}

/* 场景 D：只有个别路由撞名 —— 其余照常注册 */
console.log('\n— 场景 D：doctor 路由撞名，其余 37 条照常注册')
{
  class OneDupWebServer extends FakeWebServer {
    constructor() {
      super()
      this.dup = true
    }
    register(route) {
      if (this.dup && route.path === '/api/board/ui/doctor') {
        this.dup = false
        throw new Error(`webserver: duplicate exact route "${route.path}"`)
      }
      return super.register(route)
    }
  }
  const ws = new OneDupWebServer()
  const a = makeCtx(ws)
  let err = null
  let clean = null
  try {
    clean = apply(a.ctx, cfg)
  } catch (e) {
    err = e
  }
  check(!err, `D1 单条撞名不影响整体装载${err ? '：' + err.message : ''}`)
  check(ws.exact.size === 37, `D2 其余 37 条路由已注册（实际 ${ws.exact.size}）`)
  check(a.tools.size > 0, `D3 工具全部注册（${a.tools.size} 个）`)
  if (typeof clean === 'function') clean()
  check(ws.exact.size === 0, `D4 cleanup 清空本实例注册的 37 条（实际 ${ws.exact.size}）`)
}

/* 场景 C：注册到一半失败 —— 必须整体回滚，不能留半套工具/路由在宿主上 */
console.log('\n— 场景 C：注册第 5 条路由时抛错（半装载回滚）')
{
  class FlakyWebServer extends FakeWebServer {
    constructor(failAt) {
      super()
      this.failAt = failAt
      this.calls = 0
    }
    register(route) {
      this.calls += 1
      if (this.calls === this.failAt) throw new Error(`webserver: boom on ${route.path}`)
      return super.register(route)
    }
  }
  const ws = new FlakyWebServer(5)
  const a = makeCtx(ws)
  let err = null
  try {
    apply(a.ctx, cfg)
  } catch (e) {
    err = e
  }
  check(err !== null, `C1 半装载如实抛错（${err ? err.message : '没抛'}）`)
  check(ws.exact.size === 0, `C2 失败后已注册的 4 条路由被回滚（剩 ${ws.exact.size}）`)
  check(a.tools.size === 0, `C3 失败后工具被回滚（剩 ${a.tools.size}）`)
  check(a.subs.length === 0, `C4 失败后事件订阅被退订（剩 ${a.subs.length}）`)
}

/* 场景 E（2.9.2 / T6、T10）：Cordis 通过 ctx.effect 自动卸载
   只走自动卸载路径，不手动调用 apply() 的返回值 —— 这正是 2.9.1 实机热重载缺失的路径。 */
console.log('\n— 场景 E：ctx.effect 自动卸载（T6/T10）')
{
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  const activeTimers = new Set()
  globalThis.setInterval = (fn, ms) => {
    const t = realSetInterval(fn, ms)
    activeTimers.add(t)
    return t
  }
  globalThis.clearInterval = (t) => {
    activeTimers.delete(t)
    return realClearInterval(t)
  }
  const makeRoot = () => {
    const rootSubs = []
    return {
      rootSubs,
      on(event, fn) {
        const rec = { event, fn }
        rootSubs.push(rec)
        return () => {
          const i = rootSubs.indexOf(rec)
          if (i >= 0) rootSubs.splice(i, 1)
        }
      },
    }
  }
  try {
    const ws = new FakeWebServer()
    const a = makeCtx(ws)
    const rootA = makeRoot()
    a.ctx[Symbol.for('cordis.root')] = rootA
    const cleanupA = apply(a.ctx, { ...cfg, autoDispatch: true })
    check(typeof cleanupA === 'function', 'E1 apply 仍返回 cleanup（plugcheck / 手动调用兼容）')
    check(
      rootA.rootSubs.filter((s) => s.event === 'agent/created').length === 1,
      `E2 root 上恰有 1 个 agent/created 监听（实际 ${rootA.rootSubs.filter((s) => s.event === 'agent/created').length}）`,
    )
    check(ws.exact.size === 38, `E3 首次注册 38 条路由（实际 ${ws.exact.size}）`)
    check(activeTimers.size === 2, `E4 2 个定时器已启动（caps/live，实际 ${activeTimers.size}）`)
    check(a.effects.length > 0, 'E5 apply 必须注册 ctx.effect 卸载钩子')

    // 关键：不调用 cleanupA，只模拟 Cordis 的 fiber dispose。
    a.fiberDispose()
    check(rootA.rootSubs.length === 0, `E6 自动卸载后退订 root 监听（剩 ${rootA.rootSubs.length}）`)
    check(ws.exact.size === 0, `E7 自动卸载后释放 38 条路由（剩 ${ws.exact.size}）`)
    check(a.tools.size === 0, `E8 自动卸载后工具清空（剩 ${a.tools.size}）`)
    check(activeTimers.size === 0, `E9 自动卸载后定时器停止（剩 ${activeTimers.size}）`)

    const b = makeCtx(ws)
    b.ctx[Symbol.for('cordis.root')] = makeRoot()
    const cleanupB = apply(b.ctx, { ...cfg, autoDispatch: false })
    check(typeof cleanupB === 'function', 'E10 自动卸载后可重新装载')
    check(ws.exact.size === 38, `E11 重载不出现 duplicate 降级（实际 ${ws.exact.size}）`)
    b.fiberDispose()
  } finally {
    globalThis.setInterval = realSetInterval
    globalThis.clearInterval = realClearInterval
  }
}

fs.rmSync(STATE_DIR, { recursive: true, force: true })
fs.rmSync(IDENTITY_DIR, { recursive: true, force: true })
console.log(failed ? `\n${failed} 项未通过` : '\n场景 A/B/C 全部通过')
process.exit(failed ? 1 : 0)
