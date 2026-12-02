import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PYTHON = process.env.PYTHON || 'python'
const BOARD_SERVER = fileURLToPath(new URL('../../tools/board_server.py', import.meta.url))
const PROGRAM = [
  'import importlib.util, json, sys',
  'spec = importlib.util.spec_from_file_location("board_security_test", sys.argv[1])',
  'm = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(m)',
  'm.save_state = lambda: None',
  'm.STATE = {"updated": 0, "tasks": {}, "machines": {}, "events": []}',
  'ticket = "T" * 32',
  'm.do_create({"task_id":"agent-note","mode":"agent","machine":"MB14","goal":"safe\\u0000goal\\nnext","model":"provider/Model\\u0000X","note":"agent-approval-required"})',
  'agent_note = m.STATE["tasks"]["agent-note"]',
  'm.do_create({"task_id":"strict","mode":"maint","machine":"MB14","goal":"{}","maint_ticket":ticket,"note":"created"})',
  'm.do_claim({"task_id":"strict","machine":"MB14","holder":"holder-strict","maint_receipt_version":1})',
  'strict_missing = m.do_mark({"task_id":"strict","machine":"MB14","holder":"holder-strict","status":"done","note":"approval-persisted taskId=target"})',
  'strict_after_missing = m.STATE["tasks"]["strict"]["status"]',
  'strict_valid = m.do_mark({"task_id":"strict","machine":"MB14","holder":"holder-strict","status":"done","maint_ticket":ticket,"note":"approval-persisted taskId=target"})',
  'strict_receipt_verified = m.STATE["tasks"]["strict"].get("maint_receipt_verified", False)',
  'm.do_create({"task_id":"legacy","mode":"maint","machine":"MB14","goal":"{}","maint_ticket":ticket,"note":"created"})',
  'm.do_claim({"task_id":"legacy","machine":"MB14","holder":"holder-legacy"})',
  'legacy_first = m.do_mark({"task_id":"legacy","machine":"MB14","holder":"holder-legacy","status":"done","note":"approval-persisted taskId=target"})',
  'legacy_note = m.STATE["tasks"]["legacy"].get("note","")',
  'legacy_verified = m.STATE["tasks"]["legacy"].get("maint_receipt_verified", False)',
  'legacy_second = m.do_mark({"task_id":"legacy","machine":"MB14","status":"done","note":"approval-persisted taskId=target"})',
  'm.do_create({"task_id":"read-maint","mode":"maint","machine":"MB14","goal":"version"})',
  'readonly_done = m.do_mark({"task_id":"read-maint","machine":"MB14","status":"done","note":"stage=maint verb=version"})',
  'm.do_create({"task_id":"release-strict","mode":"maint","machine":"MB14","goal":"{}","maint_ticket":ticket,"note":"created"})',
  'm.do_claim({"task_id":"release-strict","machine":"MB14","holder":"holder-release","maint_receipt_version":1})',
  'release_missing = m.do_release({"task_id":"release-strict","machine":"MB14","holder":"holder-release","status":"done","note":"approval-persisted taskId=target"})',
  'release_valid = m.do_release({"task_id":"release-strict","machine":"MB14","holder":"holder-release","status":"done","maint_ticket":ticket,"note":"approval-persisted taskId=target"})',
  'm.do_create({"task_id":"ordinary","mode":"exec","machine":"MB14","goal":"x","note":"preserve-me"})',
  'ordinary_release = m.do_release({"task_id":"ordinary","machine":"MB14","status":"blocked"})',
  'print(json.dumps({"agent_note":agent_note,"strict_missing":strict_missing,"strict_after_missing":strict_after_missing,"strict_valid":strict_valid,"strict_receipt_verified":strict_receipt_verified,"legacy_first":legacy_first,"legacy_note":legacy_note,"legacy_verified":legacy_verified,"legacy_second":legacy_second,"readonly_done":readonly_done,"release_missing":release_missing,"release_valid":release_valid,"ordinary_release":ordinary_release,"ordinary_note":m.STATE["tasks"]["ordinary"]["note"]}))',
].join('; ')

function runBoardProbe(t, extraEnv = {}) {
  const result = spawnSync(PYTHON, ['-c', PROGRAM, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      DSH_MACHINE_HOSTNAMES: '',
      GP_BOARD_ALIASES_JSON: '',
      ...extraEnv,
    },
  })
  if (result.error && result.error.code === 'ENOENT') {
    t.skip(`Python unavailable (${PYTHON})`)
    return null
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout.trim())
}

test('G-03：ticketed maint 的 done 标记必须验票并写入可信回执', (t) => {
  const result = runBoardProbe(t)
  if (!result) return
  assert.equal(result.strict_missing[0], 403)
  assert.equal(result.strict_missing[1].error, 'maint-ticket-required')
  assert.equal(result.strict_after_missing, 'claimed', '拒绝时不得先改任务状态')
  assert.equal(result.strict_valid[0], 200)
  assert.equal(result.strict_receipt_verified, true, '可信确认字段只能由 board 在验票后写入')
  assert.equal(result.release_missing[0], 403, 'release 也不能绕开 maint 完成回执验票')
  assert.equal(result.release_valid[0], 200)
  assert.equal(result.readonly_done[0], 200, '无写票据的只读 maint 任务保持兼容')
});

test('G-03：旧 worker 无票默认拒绝；仅 GP_BOARD_LEGACY_GRACE=1 时允许一次未验证完成', (t) => {
  const strict = runBoardProbe(t)
  if (!strict) return
  assert.equal(strict.legacy_first[0], 403, '默认不允许无票完成 maint 任务')
  assert.equal(strict.legacy_second[0], 403)

  const graced = runBoardProbe(t, { GP_BOARD_LEGACY_GRACE: '1' })
  assert.equal(graced.legacy_first[0], 200, '显式兼容开关下首次无票完成放行')
  assert.match(graced.legacy_note, /receipt-unverified/)
  assert.equal(graced.legacy_verified, false, '旧 worker 回执不能变成可信成功')
  assert.equal(graced.legacy_second[0], 403, '兼容放行只允许一次')
});

test('G-04：mode=agent 建单不采纳提交者 note，并剥除不可见控制字符', (t) => {
  const result = runBoardProbe(t)
  if (!result) return
  assert.equal(result.agent_note.note, '')
  assert.ok(!result.agent_note.goal.includes('\u0000'))
  assert.ok(!/[\x00-\x1f\x7f]/.test(result.agent_note.model))
  assert.ok(result.agent_note.goal.includes('\n'), '普通多行 goal 保持原样')
});

test('P2-03：release 未提供 note 时保留已有 note', (t) => {
  const result = runBoardProbe(t)
  if (!result) return
  assert.equal(result.ordinary_release[0], 200)
  assert.equal(result.ordinary_note, 'preserve-me')
});
