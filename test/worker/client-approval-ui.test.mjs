import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

// v2.8.16 P3：从「源码字符串匹配」改成行为测试。
// 直接跑真实 client bundle（vm + 假 window/React），拿 factory 暴露的审批判定/载荷函数，
// 断言：① 只看 agent-approval-required marker，不从 note/error 里信任何自报指纹；
//       ② 发往 /api/board/ui/agent-approve 的 body 只有 machine/taskId。
const source = fs.readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')

function loadApprovalUi() {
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
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  assert.ok(def && typeof def.factory === 'function', 'bundle 必须通过 __ModuleLoader__ 注册 factory')
  const react = {
    createElement() { return null },
    useState(value) { return [value, () => {}] },
    useEffect() {},
    useRef(value) { return { current: value } },
  }
  const mod = def.factory(() => react)
  assert.ok(mod.__approvalUiTest, 'factory 必须暴露 __approvalUiTest（行为测试入口）')
  return mod.__approvalUiTest
}

test('审批 UI：按钮只看 agent-approval-required marker', () => {
  const { approvalRequiredFor } = loadApprovalUi()
  assert.equal(approvalRequiredFor({ note: 'blocked: agent-approval-required fp=deadbeef' }), true)
  assert.equal(approvalRequiredFor({ error: 'agent-approval-required' }), true)
  assert.equal(approvalRequiredFor({ note: 'agent-approval-requiredness' }), true)
  assert.equal(approvalRequiredFor({ note: 'fp=deadbeefdeadbeefdeadbeefdeadbeef' }), false)
  assert.equal(approvalRequiredFor({ note: 'approval persisted' }), false)
  assert.equal(approvalRequiredFor(null), false)
})

test('审批 UI：POST body 只有 machine/taskId，绝不上送调用方指纹', () => {
  const { approvalPayloadFor } = loadApprovalUi()
  // vm 上下文里创建的对象原型与宿主不同：先 JSON 归一，再 deepEqual。
  const norm = (value) => JSON.parse(JSON.stringify(value))
  assert.deepEqual(
    norm(approvalPayloadFor({ id: 'task-1', machine: 'gt14', fp: 'deadbeefdeadbeefdeadbeefdeadbeef', fingerprint: 'x' })),
    { machine: 'gt14', taskId: 'task-1' },
  )
  assert.deepEqual(norm(approvalPayloadFor({})), { machine: '', taskId: '' })
  assert.deepEqual(Object.keys(norm(approvalPayloadFor({ id: 'a', machine: 'b' }))).sort(), ['machine', 'taskId'])
})
