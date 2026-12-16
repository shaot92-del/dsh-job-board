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

test('G-02：审批 UI 只认结构化 agent-approval-required reason', () => {
  const { approvalRequiredFor } = loadApprovalUi()
  assert.equal(approvalRequiredFor({ reason: 'agent-approval-required' }), true)
  assert.equal(approvalRequiredFor({ result: { reasons: ['agent-approval-required'] } }), true)
  assert.equal(approvalRequiredFor({ note: 'blocked: agent-approval-required fp=deadbeef' }), false)
  assert.equal(approvalRequiredFor({ error: 'agent-approval-required' }), false)
  assert.equal(approvalRequiredFor({ note: 'agent-approval-requiredness' }), false)
  assert.equal(approvalRequiredFor({ note: 'not-agent-approval-required' }), false)
  assert.equal(approvalRequiredFor({ result: { reasons: ['agent-approval-requiredness'] } }), false)
  assert.equal(approvalRequiredFor({ note: 'fp=deadbeefdeadbeefdeadbeefdeadbeef' }), false)
  assert.equal(approvalRequiredFor({ note: 'approval persisted' }), false)
  assert.equal(approvalRequiredFor(null), false)
})

test('审批 UI：POST body 只有 machine/taskId，绝不上送调用方指纹', () => {
  const { approvalPayloadFor } = loadApprovalUi()
  // vm 上下文里创建的对象原型与宿主不同：先 JSON 归一，再 deepEqual。
  const norm = (value) => JSON.parse(JSON.stringify(value))
  assert.deepEqual(
    norm(approvalPayloadFor({ id: 'task-1', machine: 'worker-1', fp: 'deadbeefdeadbeefdeadbeefdeadbeef', fingerprint: 'x' })),
    { machine: 'worker-1', taskId: 'task-1' },
  )
  assert.deepEqual(norm(approvalPayloadFor({})), { machine: '', taskId: '' })
  assert.deepEqual(Object.keys(norm(approvalPayloadFor({ id: 'a', machine: 'b' }))).sort(), ['machine', 'taskId'])
})

test('G-06：confirm/fetch/四态提示与连点锁由真实审批 action 覆盖', async () => {
  const { approvalRequiredFor, approvalConfirmText, approvalPayloadFor, runApprovalAction } = loadApprovalUi()
  const tail = '。尾部执行细节 MUST-BE-VISIBLE'
  const goal = '总结 README。'.padEnd(280, 'X') + tail
  const task = { id: 'task-full', machine: 'worker-2', model: 'provider/model', reason: 'agent-approval-required', goal }
  assert.equal(approvalRequiredFor(task), true)
  assert.equal(approvalRequiredFor({ note: 'agent-approval-requiredness' }), false)
  const confirmText = approvalConfirmText(task)
  assert.ok(confirmText.includes(goal), 'confirm 必须展示完整 goal')
  assert.ok(confirmText.includes('worker-2') && confirmText.includes('provider/model'))
  assert.deepEqual(JSON.parse(JSON.stringify(approvalPayloadFor(task))), { machine: 'worker-2', taskId: 'task-full' })

  const makeDeps = (responseOrFetch, overrides = {}) => {
    const calls = []
    const notices = []
    const lock = {}
    const deps = {
      lock,
      confirm: () => true,
      fetchImpl: async (url, init) => {
        calls.push({ url, init })
        if (typeof responseOrFetch === 'function') return responseOrFetch(url, init)
        return responseOrFetch
      },
      setNotice: (notice) => notices.push(notice),
      setBusy() {},
      refresh() {},
      ...overrides,
    }
    return { deps, calls, notices, lock }
  }
  const response = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })

  for (const [body, status, expected] of [
    [{ ok: true, confirmed: true }, 200, 'success'],
    [{ ok: false, status: 'timeout' }, 200, 'pending'],
    [{ ok: false, status: 'unconfirmed' }, 200, 'pending'],
    [{ ok: false, error: 'blocked' }, 500, 'failure'],
  ]) {
    const fixture = makeDeps(response(body, status))
    const result = await runApprovalAction(task, fixture.deps)
    assert.equal(result.kind, expected)
    assert.equal(fixture.calls.length, 1)
    const sent = JSON.parse(fixture.calls[0].init.body)
    assert.deepEqual(sent, { machine: 'worker-2', taskId: 'task-full' })
    assert.equal(Object.keys(sent).length, 2)
  }

  let releaseFetch
  let fetchCount = 0
  const locked = makeDeps(() => {
    fetchCount += 1
    return new Promise((resolve) => { releaseFetch = resolve })
  })
  const first = runApprovalAction(task, locked.deps)
  await Promise.resolve()
  const second = await runApprovalAction(task, locked.deps)
  assert.equal(second.kind, 'ignored')
  assert.equal(fetchCount, 1, '同 taskId 的并发点击只发一次请求')
  releaseFetch(response({ ok: true, confirmed: true }))
  assert.equal((await first).kind, 'success')
  assert.equal(locked.lock['task-full'], undefined, '结束后释放锁')

  const cancelled = makeDeps(response({ ok: true, confirmed: true }), { confirm: () => false })
  assert.equal((await runApprovalAction(task, cancelled.deps)).kind, 'cancelled')
  assert.equal(cancelled.calls.length, 0)
})
