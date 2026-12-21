import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startSoloBoard } from '../../lib/solo-board.mjs'

// v2.8.0（FIX-01/B1 / FIX-17）：票据是 bearer 凭据 —— solo 板的读接口也只能把
// 「本机自己的票」发给本机，claim 拿票是唯一的一次性通道。

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-ticket-'))
  const board = await startSoloBoard({ stateDir: dir, token: 'test-token' })
  test.after(async () => {
    await board.close()
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })
  return board
}

// v2.8.0 gate 偶发 fetch failed（并行跑时服务刚 listen 就发请求、或端口瞬时不可达）：
// 只对网络层错误重试 3 次，HTTP 状态码照常返回，不掩盖真实断言失败。
async function withRetry(fn) {
  let last
  for (let i = 0; i < 3; i++) {
    try { return await fn() } catch (err) { last = err; await new Promise((r) => setTimeout(r, 60)) }
  }
  throw last
}

function post(board, name, body) {
  return withRetry(() => fetch(`${board.url}/api/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-board-token': board.token },
    body: JSON.stringify(body),
  })).then(async (r) => ({ status: r.status, body: await r.json() }))
}

function get(board, p) {
  return withRetry(() => fetch(`${board.url}${p}`, { headers: { 'x-board-token': board.token } }))
    .then(async (r) => ({ status: r.status, body: await r.json() }))
}

test('solo /api/board：不带 machine 或 machine 不匹配时剥掉 maint_ticket（FIX-01/B1）', async () => {
  const board = await boot()
  for (const m of ['worker-1', 'worker-3']) assert.equal((await post(board, 'seen', { machine: m })).status, 200)
  // Issue #10-3 契约：票据只随 mode=maint 任务保存（与共享建单核心 / Python 板一致），maint 的 goal 需为合法维护指令。
  const a = await post(board, 'create', { task_id: 'solo-1', goal: '{"verb":"status"}', mode: 'maint', machine: 'worker-1', maint_ticket: 'VElDS0VULUEtMDEyMzQ1Njc4' })
  assert.equal(a.status, 200, JSON.stringify(a.body))
  const b = await post(board, 'create', { task_id: 'solo-2', goal: '{"verb":"status"}', mode: 'maint', machine: 'worker-3', maint_ticket: 'VElDS0VULUItMDEyMzQ1Njc4' })
  assert.equal(b.status, 200, JSON.stringify(b.body))

  const anon = await get(board, '/api/board')
  assert.equal(anon.status, 200)
  for (const t of Object.values(anon.body.tasks)) assert.equal(t.maint_ticket, undefined, '无 machine 参数时不得下发任何票据')

  const own = await get(board, '/api/board?machine=worker-1')
  assert.equal(own.status, 200)
  const t1 = own.body.tasks['solo-1']
  const t2 = own.body.tasks['solo-2']
  assert.equal(t1.maint_ticket, 'VElDS0VULUEtMDEyMzQ1Njc4', '本机任务应带自己的票')
  assert.equal(t2.maint_ticket, undefined, '别人的任务不得带票')
})

// Issue #10-3 契约变更（v2.10.4）：solo 建单复用共享建单核心后，maint_ticket 与 Host 工具同一规则
// （16..900 位 base64url），不再是“任意字符串截断到 2048”。畸形票据与超长票据一律 400。
test('solo /api/create：maint_ticket 与共享建单核心同规则校验（16..900 base64url，不再截断 2048）', async () => {
  const board = await boot()
  assert.equal((await post(board, 'seen', { machine: 'worker-1' })).status, 200)
  const long = 'x'.repeat(3000)
  const r = await post(board, 'create', { task_id: 'solo-long', goal: '{"verb":"status"}', mode: 'maint', machine: 'worker-1', maint_ticket: long })
  assert.equal(r.status, 400, '超长票据应被共享校验拒绝：' + JSON.stringify(r.body))
  assert.match(String(r.body.error || ''), /maint_ticket/)
  const short = await post(board, 'create', { task_id: 'solo-short', goal: '{"verb":"status"}', mode: 'maint', machine: 'worker-1', maint_ticket: 'TICKET-A' })
  assert.equal(short.status, 400, '短票据应被共享校验拒绝：' + JSON.stringify(short.body))
  const goodTicket = 'VElDS0VULUxPTkctMDEyMzQ1Njc4'
  const ok = await post(board, 'create', { task_id: 'solo-long', goal: '{"verb":"status"}', mode: 'maint', machine: 'worker-1', maint_ticket: goodTicket })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  const own = await get(board, '/api/board?machine=worker-1')
  const t = own.body.tasks['solo-long']
  assert.equal(t.maint_ticket, goodTicket, '合法票据应原样保存（≤900，不截断）')
})

// v2.8.15（G-04，有意行为变更）：成功 take 的响应把原始 maint_ticket 还给刚占住任务的机器
// （/api/board 与其它读法仍按 ?machine= 剥离）。其余字段照旧脱敏。
test('solo-board redact：48 位 hex、私钥与当前 token 均脱敏；take 只回原始 maint_ticket', async () => {
  const board = await boot()
  assert.equal((await post(board, 'seen', { machine: 'worker-1' })).status, 200)
  const secret48 = 'a'.repeat(48)
  const privateKey = 'MC4CAQAwBQYDK2Vw' + 'A'.repeat(48)
  const ticket = 'TicketValue012345'
  const made = await post(board, 'create', {
    task_id: 'solo-redact', machine: 'worker-1', goal: '{"verb":"status"}', title: secret48, note: `privateKey: ${privateKey} token=${board.token}`,
    dispatch: 'auto', mode: 'maint', maint_ticket: ticket,
  })
  assert.equal(made.status, 200)
  const taken = await post(board, 'take', { task_id: 'solo-redact', machine: 'worker-1', holder: 'solo-holder' })
  assert.equal(taken.status, 200, JSON.stringify(taken.body))
  assert.equal(taken.body.task.maint_ticket, ticket, '成功 take 应返回原始票（G-04 有意行为变更）')
  const serialized = JSON.stringify(taken.body)
  assert.ok(!serialized.includes(secret48))
  assert.ok(!serialized.includes(privateKey))
  assert.ok(!serialized.includes(board.token))
  assert.match(serialized, /<redacted>/)
})

test('solo /api/alias 与 /api/forget-machine：改名 404/409 边界与在线保护（v2.8.0 新增路由）', async () => {
  const board = await boot()
  const reg = await post(board, 'caps', { machine: 'worker-1', caps: { tools: {} } })
  assert.equal(reg.status, 200, JSON.stringify(reg.body))
  await post(board, 'create', { task_id: 'solo-3', goal: 'g', machine: 'worker-1' })
  const miss = await post(board, 'alias', { machine: 'NOPE', alias: 'Whatever' })
  assert.equal(miss.status, 404)

  const ok = await post(board, 'alias', { machine: 'worker-1', alias: '  十四号机  ' })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  const snap = await get(board, '/api/board')
  const key = Object.keys(snap.body.machines).find((k) => k.toLowerCase() === 'worker-1')
  const m = key ? snap.body.machines[key] : null
  assert.ok(m, '机器条目应还在')
  assert.equal(m.caps.alias, '十四号机', '别名应折叠空白')

  const forget = await post(board, 'forget-machine', { machine: 'worker-1' })
  assert.equal(forget.status, 409, '在线机器不允许直接忘记')
  const forced = await post(board, 'forget-machine', { machine: 'worker-1', force: true })
  assert.equal(forced.status, 200, JSON.stringify(forced.body))
})

test('solo /api/alias：显示名冲突返回 409，不覆盖已有别名（A4 契约）', async () => {
  const board = await boot()
  assert.equal((await post(board, 'caps', { machine: 'worker-1', caps: { tools: {} } })).status, 200)
  assert.equal((await post(board, 'caps', { machine: 'worker-3', caps: { tools: {} } })).status, 200)
  const first = await post(board, 'alias', { machine: 'worker-1', alias: '十四号机' })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  const dup = await post(board, 'alias', { machine: 'worker-3', alias: ' 十四号机 ' })
  assert.equal(dup.status, 409, '同名显示名必须拒绝（折叠空白后比较）')
  const snap = await get(board, '/api/board')
  const k = Object.keys(snap.body.machines).find((x) => x.toLowerCase() === 'worker-3')
  assert.equal(snap.body.machines[k].caps.alias, undefined, '冲突时不得写入')
})
