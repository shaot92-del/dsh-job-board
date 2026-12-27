import { PYTHON_EXE } from '../helper/python.mjs';
import { freeSafePort } from './safe-port.mjs';
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PYTHON = PYTHON_EXE
const BOARD_SERVER = fileURLToPath(new URL('../../tools/board_server.py', import.meta.url))
const PROGRAM = [
  'import importlib.util, json, sys',
  'spec = importlib.util.spec_from_file_location("board_security_test", sys.argv[1])',
  'm = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(m)',
  'm.save_state = lambda: None',
  'm.STATE = {"updated": 0, "tasks": {}, "machines": {}, "events": []}',
  'ticket = "T" * 32',
  'm.do_create({"task_id":"agent-note","mode":"agent","machine":"worker-2","goal":"safe\\u0000goal\\nnext","model":"provider/Model\\u0000X","note":"agent-approval-required"})',
  'agent_note = m.STATE["tasks"]["agent-note"]',
  'm.do_create({"task_id":"strict","mode":"maint","machine":"worker-2","goal":"{}","maint_ticket":ticket,"note":"created"})',
  'm.do_claim({"task_id":"strict","machine":"worker-2","holder":"holder-strict","maint_receipt_version":1})',
  'strict_missing = m.do_mark({"task_id":"strict","machine":"worker-2","holder":"holder-strict","status":"done","note":"approval-persisted taskId=target"})',
  'strict_after_missing = m.STATE["tasks"]["strict"]["status"]',
  'strict_valid = m.do_mark({"task_id":"strict","machine":"worker-2","holder":"holder-strict","status":"done","maint_ticket":ticket,"note":"approval-persisted taskId=target"})',
  'strict_receipt_verified = m.STATE["tasks"]["strict"].get("maint_receipt_verified", False)',
  'm.do_create({"task_id":"legacy","mode":"maint","machine":"worker-2","goal":"{}","maint_ticket":ticket,"note":"created"})',
  'm.do_claim({"task_id":"legacy","machine":"worker-2","holder":"holder-legacy"})',
  'legacy_first = m.do_mark({"task_id":"legacy","machine":"worker-2","holder":"holder-legacy","status":"done","note":"approval-persisted taskId=target"})',
  'legacy_note = m.STATE["tasks"]["legacy"].get("note","")',
  'legacy_verified = m.STATE["tasks"]["legacy"].get("maint_receipt_verified", False)',
  'legacy_second = m.do_mark({"task_id":"legacy","machine":"worker-2","holder":"holder-legacy","status":"done","note":"approval-persisted taskId=target"})',
  'm.do_create({"task_id":"read-maint","mode":"maint","machine":"worker-2","goal":"version"})',
  'readonly_done = m.do_mark({"task_id":"read-maint","machine":"worker-2","status":"done","note":"stage=maint verb=version"})',
  'm.do_create({"task_id":"release-strict","mode":"maint","machine":"worker-2","goal":"{}","maint_ticket":ticket,"note":"created"})',
  'm.do_claim({"task_id":"release-strict","machine":"worker-2","holder":"holder-release","maint_receipt_version":1})',
  'release_missing = m.do_release({"task_id":"release-strict","machine":"worker-2","holder":"holder-release","status":"done","note":"approval-persisted taskId=target"})',
  'release_valid = m.do_release({"task_id":"release-strict","machine":"worker-2","holder":"holder-release","status":"done","maint_ticket":ticket,"note":"approval-persisted taskId=target"})',
  'm.do_create({"task_id":"ordinary","mode":"exec","machine":"worker-2","goal":"x","note":"preserve-me"})',
  'ordinary_release = m.do_release({"task_id":"ordinary","machine":"worker-2","status":"blocked"})',
  'print(json.dumps({"agent_note":agent_note,"strict_missing":strict_missing,"strict_after_missing":strict_after_missing,"strict_valid":strict_valid,"strict_receipt_verified":strict_receipt_verified,"legacy_first":legacy_first,"legacy_note":legacy_note,"legacy_verified":legacy_verified,"legacy_second":legacy_second,"readonly_done":readonly_done,"release_missing":release_missing,"release_valid":release_valid,"ordinary_release":ordinary_release,"ordinary_note":m.STATE["tasks"]["ordinary"]["note"]}))',
].join('; ')

// v2.9.9：python 可用性判断更健壮 —— 探测 ENOENT / Windows 9009 / Unix 127 /
// "not recognized" 一类 stderr 都视为不可用，统一 t.skip，避免在无 python 环境假失败。
function isPythonUnavailable(result) {
  if (!result) return false
  if (result.error) {
    const code = result.error.code
    if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOTFOUND') return true
  }
  if (result.status === 9009 || result.status === 127) return true
  if (result.status !== 0) {
    const stderr = String(result.stderr || '')
    if (/not recognized|command not found|No such file or directory|is not recognized/i.test(stderr)) return true
  }
  return false
}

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
  if (isPythonUnavailable(result)) {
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

test('v2.9.8-fix：do_seed 对 maint_ticket 执行与 do_create 一致的 mode=maint 与 base64url 校验', (t) => {
  const seedProgram = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_seed_test", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'm.save_state = lambda: None',
    'm.STATE = {"updated": 0, "tasks": {}, "machines": {}, "events": []}',
    'good_ticket = "AbCdEf0123456789_-"',
    'non_maint = m.do_seed({"tasks":[{"task_id":"s-bad-mode","goal":"g","mode":"exec","maint_ticket":good_ticket}]})',
    'bad_short = m.do_seed({"tasks":[{"task_id":"s-short","goal":"g","mode":"maint","maint_ticket":"short"}]})',
    'bad_chars = m.do_seed({"tasks":[{"task_id":"s-chars","goal":"g","mode":"maint","maint_ticket":"bad!ticket@12345678"}]})',
    'bad_long = m.do_seed({"tasks":[{"task_id":"s-long","goal":"g","mode":"maint","maint_ticket":"A"*901}]})',
    'atomic_fail = m.do_seed({"tasks":[{"task_id":"s-ok-first","goal":"g"},{"task_id":"s-bad-second","goal":"g","maint_ticket":good_ticket}]})',
    'atomic_has_first = "s-ok-first" in m.STATE["tasks"]',
    'valid_res = m.do_seed({"tasks":[{"task_id":"s-valid-maint","goal":"{}","mode":"maint","maint_ticket":good_ticket}]})',
    'valid_task = m.STATE["tasks"].get("s-valid-maint")',
    'print(json.dumps({"non_maint":non_maint,"bad_short":bad_short,"bad_chars":bad_chars,"bad_long":bad_long,"atomic_fail":atomic_fail,"atomic_has_first":atomic_has_first,"valid_res":valid_res,"valid_task":valid_task}))',
  ].join('; ')
  const result = spawnSync(PYTHON, ['-c', seedProgram, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.non_maint[0], 400, '非 mode=maint 携带 maint_ticket 应返 400')
  assert.equal(out.bad_short[0], 400, '短于 16 位的 maint_ticket 应返 400')
  assert.equal(out.bad_chars[0], 400, '非 base64url 字符的 maint_ticket 应返 400')
  assert.equal(out.bad_long[0], 400, '超过 900 字符的 maint_ticket 应返 400（不得静默截断）')
  assert.equal(out.atomic_fail[0], 400, '批次内任一条非法应整批拒收')
  assert.equal(out.atomic_has_first, false, '非法批次不得半批写入前序条目')
  assert.equal(out.valid_res[0], 200, '合法 mode=maint + base64url maint_ticket 应放行')
  assert.equal(out.valid_task.mode, 'maint')
  assert.equal(out.valid_task.maint_ticket, 'AbCdEf0123456789_-')
});

test('v2.9.8-fix：do_seed 对 maint goal 逐字节保留（不被 hex 脱敏），agent goal 保留 git SHA 且剥离控制字符', (t) => {
  const goalProgram = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_seed_goal_test", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'm.save_state = lambda: None',
    'm.STATE = {"updated": 0, "tasks": {}, "machines": {}, "events": []}',
    'good_ticket = "AbCdEf0123456789_-"',
    'hexv = "a1"*32',
    'maint_goal = json.dumps({"sha256": hexv, "url": "https://example.com/x.tgz"}, ensure_ascii=False)',
    'm.do_seed({"tasks":[{"task_id":"s-maint-goal","goal":maint_goal,"mode":"maint","maint_ticket":good_ticket}]})',
    'maint_task = m.STATE["tasks"]["s-maint-goal"]',
    'agent_goal = "deploy " + "b"*40 + " " + chr(7) + "done"',
    'm.do_seed({"tasks":[{"task_id":"s-agent-goal","goal":agent_goal}]})',
    'agent_task = m.STATE["tasks"]["s-agent-goal"]',
    'print(json.dumps({"maint_goal": maint_task["goal"], "maint_goal_expect": maint_goal, "agent_goal": agent_task["goal"], "agent_mode": agent_task.get("mode")}, ensure_ascii=False))',
  ].join('; ')
  const result = spawnSync(PYTHON, ['-c', goalProgram, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.maint_goal, out.maint_goal_expect, 'maint goal 必须逐字节保留（sha256 不得被替换为 <redacted>）')
  assert.ok(!out.maint_goal.includes('<redacted>'), 'maint goal 不应出现 <redacted>')
  assert.ok(out.maint_goal.includes('a1'.repeat(32)), 'maint goal 的 sha256 原文必须保留')
  assert.ok(out.agent_goal.includes('b'.repeat(40)), 'agent goal 中的 40 位 git SHA 必须保留（不走 hex 脱敏）')
  assert.ok(!out.agent_goal.includes('\u0007'), 'agent goal 应剥除不可见控制字符')
});

test('v2.9.9-fix：do_seed 超容量 → 413 且一条都不写（整批原子）', (t) => {
  const capProgram = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_seed_cap", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'm.save_state = lambda *a, **k: None',
    'm.MAX_TASKS = 3',
    'm.STATE = {"updated":0,"tasks":{},"machines":{},"events":[]}',
    'm.STATE["tasks"].update({"t%d" % i: {"status":"queued","created_at":i,"updated_at":i,"machine":""} for i in range(3)})',
    'before = sorted(m.STATE["tasks"].keys())',
    'res = m.do_seed({"tasks":[{"task_id":"cap-a","goal":"g"},{"task_id":"cap-b","goal":"g"}]})',
    'print(json.dumps({"code":res[0],"before":before,"after":sorted(m.STATE["tasks"].keys()),"has_a":"cap-a" in m.STATE["tasks"],"total":len(m.STATE["tasks"])}))',
  ].join('; ')
  const result = spawnSync(PYTHON, ['-c', capProgram, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', GP_BOARD_MAX_TASKS: '3' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.code, 413, '超容量应 413')
  assert.equal(out.has_a, false, '容量拒绝时不得半批写入')
  assert.deepEqual(out.after, out.before, '容量拒绝后 STATE 任务集不应变化')
  assert.equal(out.total, 3, '原有任务数应保持不变')
});

test('v2.9.9-fix：redact_obj 保留 maint_ticket；do_take 接管 stale 清 remote_id；do_release 无 note 不报错', (t) => {
  const miscProgram = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_misc", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'm.save_state = lambda *a, **k: None',
    'm.STATE = {"updated":0,"tasks":{},"machines":{},"events":[]}',
    'ticket = "sk-" + "A"*30',
    'red = m.redact_obj({"mode":"maint","goal":"{}","maint_ticket":ticket}, allow_maint_task=True)',
    'red_maint_ticket = red.get("maint_ticket")',
    'red_plain = m.redact_obj({"mode":"exec","secret":ticket})',
    'red_plain_secret = red_plain.get("secret")',
    'm.STATE["tasks"]["tk"] = {"status":"claimed","machine":"M1","taker":"","dispatch":"auto","lease_until":1,"remote_id":"old-rid","result":{"ok":True},"reason":"old","started_at":7,"created_at":1,"updated_at":1}',
    'take_res = m.do_take({"task_id":"tk","machine":"Sched1"})',
    'tk = m.STATE["tasks"]["tk"]',
    'm.STATE["tasks"]["rn"] = {"status":"running","machine":"M1","created_at":1,"updated_at":1,"lease_until":0}',
    'rel_res = m.do_release({"task_id":"rn","machine":"M1","status":"blocked"})',
    'print(json.dumps({"red_maint_ticket":red_maint_ticket,"red_plain_secret":red_plain_secret,"ticket":ticket,"take_code":take_res[0],"take_status":tk.get("status"),"take_remote":tk.get("remote_id",""),"take_reason":tk.get("reason",""),"rel_code":rel_res[0],"rel_status":m.STATE["tasks"]["rn"].get("status")}))',
  ].join('; ')
  const result = spawnSync(PYTHON, ['-c', miscProgram, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.red_maint_ticket, out.ticket, 'maint 票据（即使形似 sk-）必须原样保留，不做脱敏')
  assert.equal(out.red_plain_secret, '<redacted>', '非 maint 的同类秘密仍必须脱敏')
  assert.equal(out.take_code, 200, '接管过期占位应成功')
  assert.equal(out.take_status, 'claimed')
  assert.equal(out.take_remote, '', '接管 stale 应清掉旧 remote_id')
  assert.equal(out.take_reason, '', '接管 stale 应清掉旧 reason')
  assert.equal(out.rel_code, 200, 'release 无 note 不应因缺 note 崩溃')
  assert.equal(out.rel_status, 'blocked')
});

// v2.9.9（P3-1）：@_atomic_mutation 回滚（STATE.clear()+update(snapshot)）后必须把模块级别名
// _PAIR_CODES 重绑到 STATE["pair_codes"]，否则配对码写到被孤立的旧 dict，内存/磁盘失步。
test('v2.9.9-fix：回滚后 _PAIR_CODES 别名重绑，配对码仍可持久化/读取', (t) => {
  const rollbackProgram = [
    'import importlib.util, json, os, sys, tempfile',
    'spec = importlib.util.spec_from_file_location("board_pair_rollback", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'tmpdir = tempfile.mkdtemp()',
    'm.STATE_PATH = os.path.join(tmpdir, "state.json")',
    'm.STATE = {"updated": 0, "tasks": {}, "machines": {}, "events": [], "devices": {}, "pair_codes": {}}',
    'm._PAIR_CODES = m.STATE["pair_codes"]',
    'm._PAIR_CODES["OLDAAA"] = {"role": "operator", "expires_at": 9e12, "created_at": 0, "used": False, "ip": ""}',
    'os.environ["GP_BOARD_TEST_SAVE_FAIL"] = "1"',
    'raised = ""',
    'try:',
    '    m.do_create({"task_id": "roll-x", "machine": "M1", "goal": "g"})',
    'except Exception as e:',
    '    raised = type(e).__name__',
    'alias_bound = (m._PAIR_CODES is m.STATE["pair_codes"])',
    'task_rolled_back = "roll-x" not in m.STATE["tasks"]',
    'os.environ["GP_BOARD_TEST_SAVE_FAIL"] = "0"',
    'm._PAIR_CODES["NEWBBB"] = {"role": "operator", "expires_at": 9e12, "created_at": 1, "used": False, "ip": ""}',
    'm.save_state()',
    'data = json.load(open(m.STATE_PATH, encoding="utf-8"))',
    'persisted = data.get("pair_codes") or {}',
    'print(json.dumps({"raised": raised, "alias_bound": alias_bound, "task_rolled_back": task_rolled_back, "old_persisted": "OLDAAA" in persisted, "new_persisted": "NEWBBB" in persisted}))',
  ].join('\n')
  const result = spawnSync(PYTHON, ['-c', rollbackProgram, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.raised, 'StateWriteError', '写盘失败应抛 StateWriteError 触发回滚')
  assert.equal(out.task_rolled_back, true, '回滚后失败建单不应残留')
  assert.equal(out.alias_bound, true, '回滚后 _PAIR_CODES 必须重绑到 STATE["pair_codes"]')
  assert.equal(out.old_persisted, true, '回滚前的配对码应仍在状态中')
  assert.equal(out.new_persisted, true, '回滚后通过别名写入的配对码必须能落盘（不失步）')
});

// v2.9.9（P3-2）：do_seed 413 前不得产生 prune 内存副作用；终态足够时才 prune 并成功批量插入。
test('v2.9.9-fix：do_seed 终态不足 → 413 且不 prune（零副作用）；终态足够 → prune 并插入', (t) => {
  const capProgram = [
    'import importlib.util, json, sys, time',
    'spec = importlib.util.spec_from_file_location("board_seed_p3cap", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'm.save_state = lambda *a, **k: None',
    'now0 = int(time.time())',
    'm.MAX_TASKS = 3',
    'm.STATE = {"updated": 0, "tasks": {"act1": {"status": "running", "created_at": now0, "updated_at": now0, "machine": "M"}, "act2": {"status": "queued", "created_at": now0, "updated_at": now0, "machine": "M"}, "t1": {"status": "done", "created_at": now0, "updated_at": now0, "machine": "M"}}, "machines": {}, "events": [], "devices": {}, "pair_codes": {}}',
    'before_a = sorted(m.STATE["tasks"].keys())',
    'res_a = m.do_seed({"tasks": [{"task_id": "n1", "goal": "g"}, {"task_id": "n2", "goal": "g"}]})',
    'after_a = sorted(m.STATE["tasks"].keys())',
    'm.MAX_TASKS = 4',
    'm.STATE["tasks"] = {"act1": {"status": "running", "created_at": now0, "updated_at": now0, "machine": "M"}, "t1": {"status": "done", "created_at": now0, "updated_at": now0, "machine": "M"}, "t2": {"status": "failed", "created_at": now0, "updated_at": now0 + 1, "machine": "M"}, "t3": {"status": "done", "created_at": now0, "updated_at": now0 + 2, "machine": "M"}}',
    'res_b = m.do_seed({"tasks": [{"task_id": "x1", "goal": "g"}, {"task_id": "x2", "goal": "g"}]})',
    'tasks_b = sorted(m.STATE["tasks"].keys())',
    'print(json.dumps({"a_code": res_a[0], "before_a": before_a, "after_a": after_a, "b_code": res_b[0], "b_added": res_b[1].get("added"), "b_total": res_b[1].get("total"), "tasks_b": tasks_b}))',
  ].join('\n')
  const result = spawnSync(PYTHON, ['-c', capProgram, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  // 场景 A：终态只有 1 条，need=2 → 413 且一条终态都不许删（零副作用）
  assert.equal(out.a_code, 413, '终态不足时应 413')
  assert.deepEqual(out.after_a, out.before_a, '413 时不得 prune 已存在终态任务（内存零副作用）')
  assert.ok(out.after_a.includes('t1'), '413 时已存在的终态任务 t1 必须仍在')
  // 场景 B：终态 3 条，need=2 → prune 最早 2 条终态后成功插入
  assert.equal(out.b_code, 200, '终态足够时应成功批量插入')
  assert.equal(out.b_added, 2)
  assert.equal(out.b_total, 4)
  assert.deepEqual(out.tasks_b, ['act1', 't3', 'x1', 'x2'], '应淘汰最早的 t1/t2，保留 t3 并插入 x1/x2')
});

// v2.9.9（P3-3）：do_create 对 machine/title/note/workspace/model/goal/dispatch 做前置类型校验，
// 非字符串 → 400（不再因 .strip() 抛 AttributeError 变成 500）。
test('v2.9.9-fix：do_create 字段类型前置校验（非 str → 400，不 500）', (t) => {
  const typeProgram = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_create_types", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'm.save_state = lambda *a, **k: None',
    'm.STATE = {"updated": 0, "tasks": {}, "machines": {}, "events": [], "devices": {}, "pair_codes": {}}',
    'rg = m.do_create({"task_id": "c1", "machine": "M1", "goal": {"x": 1}})',
    'rm = m.do_create({"task_id": "c2", "machine": 123, "goal": "g"})',
    'rmo = m.do_create({"task_id": "c3", "machine": "M1", "goal": "g", "model": {"a": 1}})',
    'rn = m.do_create({"task_id": "c4", "machine": "M1", "goal": "g", "note": 5})',
    'rok = m.do_create({"task_id": "c5", "machine": "M1", "goal": "g"})',
    'print(json.dumps({"rg": rg, "rm": rm, "rmo": rmo, "rn": rn, "rok_code": rok[0], "created": sorted(m.STATE["tasks"].keys())}))',
  ].join('\n')
  const result = spawnSync(PYTHON, ['-c', typeProgram, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.rg[0], 400, 'goal 为对象应 400')
  assert.equal(out.rg[1].field, 'goal')
  assert.equal(out.rm[0], 400, 'machine 为数字应 400')
  assert.equal(out.rm[1].field, 'machine')
  assert.equal(out.rmo[0], 400, 'model 为对象应 400')
  assert.equal(out.rmo[1].field, 'model')
  assert.equal(out.rn[0], 400, 'note 为数字应 400')
  assert.equal(out.rn[1].field, 'note')
  assert.equal(out.rok_code, 200, '合法字符串字段应正常建单')
  assert.deepEqual(out.created, ['c5'], '非法类型条目一条都不应落库')
});

// v2.9.9（P3-5）：redact_obj 用前缀判定 maint（兼容 "maintenanc"）；board_snapshot 对 maint
// 任务按归属裁剪 goal（owner 可见，非 owner 置空），非 maint 任务 goal 不受影响。
test('v2.9.9-fix：redact_obj maint 前缀判定 + board_snapshot 按归属裁剪 maint goal', (t) => {
  const prog = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_maint_goal", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'm.save_state = lambda *a, **k: None',
    'ticket = "sk-" + "A" * 30',
    'payload = json.dumps({"sha256": "a1" * 32, "token": "sk-" + "B" * 30})',
    'red_prefix = m.redact_obj({"mode": "maintenanc", "goal": payload, "maint_ticket": ticket}, allow_maint_task=True)',
    'red_exact = m.redact_obj({"mode": "maint", "goal": payload, "maint_ticket": ticket}, allow_maint_task=True)',
    'red_other = m.redact_obj({"mode": "exec", "secret": ticket})',
    'm.STATE = {"updated": 0, "machines": {}, "events": [], "devices": {}, "pair_codes": {}, "tasks": {"mt": {"status": "queued", "machine": "M1", "owner": "M1", "mode": "maint", "goal": payload, "maint_ticket": ticket, "created_at": 1, "updated_at": 1, "lease_until": 0}, "nt": {"status": "queued", "machine": "M1", "owner": "M1", "mode": "agent", "goal": "do x", "created_at": 2, "updated_at": 2, "lease_until": 0}}}',
    'owner = m.board_snapshot("M1")["tasks"]["mt"]',
    'other = m.board_snapshot("M2")["tasks"]["mt"]',
    'none_ = m.board_snapshot()["tasks"]["mt"]',
    'nt_other = m.board_snapshot("M2")["tasks"]["nt"]',
    'print(json.dumps({"payload": payload, "ticket": ticket, "prefix_goal": red_prefix["goal"], "prefix_ticket": red_prefix["maint_ticket"], "exact_goal": red_exact["goal"], "exact_ticket": red_exact["maint_ticket"], "other_secret": red_other["secret"], "owner_goal": owner.get("goal"), "owner_ticket": owner.get("maint_ticket"), "other_goal": other.get("goal"), "other_ticket": other.get("maint_ticket"), "none_goal": none_.get("goal"), "none_ticket": none_.get("maint_ticket"), "nt_other_goal": nt_other.get("goal")}, ensure_ascii=False))',
  ].join('\n')
  const result = spawnSync(PYTHON, ['-c', prog, BOARD_SERVER], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  // 5a：前缀 maint 与精确 maint 都保留 goal/票据；非 maint 秘密仍脱敏
  assert.equal(out.prefix_goal, out.payload, 'maintenanc 前缀的 maint goal 必须逐字节保留')
  assert.equal(out.prefix_ticket, out.ticket, 'maintenanc 前缀的 maint 票据必须保留')
  assert.equal(out.exact_goal, out.payload)
  assert.equal(out.exact_ticket, out.ticket)
  assert.equal(out.other_secret, '<redacted>', '非 maint 的同类秘密仍必须脱敏')
  // 5b：owner 可见 goal/票据；非 owner 与非 machine 读法均裁剪 goal（空）且无票据
  assert.equal(out.owner_goal, out.payload, 'owner(machine 本人) 仍能读到 maint goal')
  assert.equal(out.owner_ticket, out.ticket, 'owner 仍能读到 maint 票据')
  assert.equal(out.other_goal, '', '非 owner 的 maint goal 必须裁剪为空')
  assert.equal(out.other_ticket, null, '非 owner 不得看到 maint 票据')
  assert.equal(out.none_goal, '', '无 machine 参数的读法也必须裁剪 maint goal')
  assert.equal(out.none_ticket, null, '无 machine 参数不得看到 maint 票据')
  assert.equal(out.nt_other_goal, 'do x', '非 maint 任务的 goal 不受裁剪影响')
});

test('EXT-R2-TR01: board_server.py 真实 HTTP 路径覆盖 SEC-03 全量凭证类别并保留 sha256 与 goal 40-hex', async (t) => {
  const { spawn } = await import('node:child_process')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')

  const pyCheck = spawnSync(PYTHON, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' })
  if (isPythonUnavailable(pyCheck)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(pyCheck.status, 0, pyCheck.stderr || pyCheck.stdout)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-tr01-'))
  const statePath = path.join(dir, 'state.json')
  const tok = 'py-tr01-test-token-1234567890abcd'
  const port = await freeSafePort()
  const child = spawn(PYTHON, [BOARD_SERVER, '--bind', '127.0.0.1', '--port', String(port), '--state', statePath], {
    env: { ...process.env, GP_BOARD_TOKEN: tok, PYTHONIOENCODING: 'utf-8' },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let stderrTail = ''
  child.stderr.on('data', (chunk) => { stderrTail = (`${stderrTail}${chunk}`).slice(-800) })
  try {
    let healthy = false
    for (let i = 0; i < 40; i += 1) {
      if (child.exitCode !== null) {
        const diag = stderrTail.split(tok).join('<redacted>').slice(-400)
        throw new Error(`board_server.py exited early code=${child.exitCode} stderr=${diag}`)
      }
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
        if (r.status === 200) { healthy = true; break }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150))
    }
    const diag = stderrTail.split(tok).join('<redacted>').slice(-400)
    assert.equal(healthy, true, `board_server.py must start cleanly (stderr=${diag})`)

    const hAuth = 'Author' + 'ization'
    const sha64 = 'b2'.repeat(32)
    const gitSha40 = 'd4'.repeat(20)
    const samples = [
      ['auth-apikey', `${hAuth}: ApiKey ${'PyApiKeyVal' + '9876543210'}`, 'PyApiKeyVal9876543210'],
      ['auth-custom', `${hAuth}: CustomScheme ${'PyCustomVal' + '9876543210'}`, 'PyCustomVal9876543210'],
      ['auth-bare', `${hAuth}: ${'PyBareOpaque' + 'Cred98765432'}`, 'PyBareOpaqueCred98765432'],
      ['cookie', `${'Coo' + 'kie'}: sid=${'PyCookieSecret' + 'Alpha99'}; theme=dark`, 'PyCookieSecretAlpha99'],
      ['set-cookie', `${'Set-Coo' + 'kie'}: sid=${'PySetCookieSecret' + 'Beta88'}; HttpOnly`, 'PySetCookieSecretBeta88'],
      ['ui-session', `${'x-board-ui-' + 'session'}: ${'PyUiSessSecret' + '12345678'}`, 'PyUiSessSecret12345678'],
      ['session-token', `${'session_' + 'token'}=${'PySessTokSecret' + '12345678'}`, 'PySessTokSecret12345678'],
      ['session-id', `${'session_' + 'id'}=${'PySessIdSecret' + '12345678'}`, 'PySessIdSecret12345678'],
      ['jwt', `${'ey' + 'JhbGciOiJIUzI1NiJ9'}.${'eyJzdWIiOiJ0ZXN0In0'}.${'PySigPartSecret1234'}`, 'PySigPartSecret1234'],
      ['gho', ['gh', 'o_'].join('') + 'PyCdEf1234567890XyZ987654', 'PyCdEf1234567890XyZ987654'],
      ['ghu', ['gh', 'u_'].join('') + 'PyDeFg1234567890XyZ987654', 'PyDeFg1234567890XyZ987654'],
      ['ghs', ['gh', 's_'].join('') + 'PyEfGh1234567890XyZ987654', 'PyEfGh1234567890XyZ987654'],
      ['ghr', ['gh', 'r_'].join('') + 'PyFgHi1234567890XyZ987654', 'PyFgHi1234567890XyZ987654'],
      ['aws-akia', ['AK', 'IA'].join('') + 'PYOSFODN7EXAMPLE', 'PYOSFODN7EXAMPLE'],
      ['aws-asia', ['AS', 'IA'].join('') + 'PYOSFODN7EXAMPLE', 'PYOSFODN7EXAMPLE'],
      ['aws-secret', `${'aws_secret_' + 'access_key'}=${'PyAwsSecretKey' + '9876543210'}`, 'PyAwsSecretKey9876543210'],
      ['slack', ['xox', 'b-'].join('') + '9876543210-pyabcdef1234', 'pyabcdef1234'],
      ['gitlab', ['glp', 'at-'].join('') + 'PyCdEfGhIj1234567890', 'PyCdEfGhIj1234567890'],
      ['npm', ['np', 'm_'].join('') + 'PyCdEf1234567890AbCdEf1234567890AbCd', 'PyCdEf1234567890AbCdEf1234567890AbCd'],
      ['stripe-sk', ['sk', '_live_'].join('') + 'PyCdEf1234567890XyZ', 'PyCdEf1234567890XyZ'],
      ['stripe-rk', ['rk', '_live_'].join('') + 'PyXwVu1234567890AbC', 'PyXwVu1234567890AbC'],
      ['url-userinfo', ['https', '://', 'alice', ':', 'PyUrlPassSecret99', '@', 'example.test/api'].join(''), 'PyUrlPassSecret99'],
      ['bearer-8', `${'Bea' + 'rer'} ${'PyB8Tokx'}`, 'PyB8Tokx'],
    ]

    for (const [label, payload] of samples) {
      const r = await fetch(`http://127.0.0.1:${port}/api/say`, {
        method: 'POST',
        headers: { 'x-board-token': tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine: 'worker-1', text: `[${label}] ${payload}` }),
      })
      assert.equal(r.status, 200, `say failed for ${label}`)
    }

    const rCreate = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task_id: 'py-tr01-pos',
        machine: 'worker-1',
        goal: `verify commit ${gitSha40} KEEP_PY_MARKER`,
        note: `sha256:${sha64} ${'session_' + 'token'}=${'PyNoteSessSecret99'}`,
      }),
    })
    assert.equal(rCreate.status, 200)

    const rCaps = await fetch(`http://127.0.0.1:${port}/api/caps`, {
      method: 'POST',
      headers: { 'x-board-token': tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machine: 'worker-1',
        caps: { info: ['https', '://', 'bob', ':', 'PyCapsPassSecret77', '@', 'example.test/x'].join('') },
      }),
    })
    assert.equal(rCaps.status, 200)

    const snap = await (await fetch(`http://127.0.0.1:${port}/api/board`, {
      headers: { 'x-board-token': tok },
    })).json()
    const snapJson = JSON.stringify(snap)
    const diskJson = fs.readFileSync(statePath, 'utf8')

    for (const [label, , needle] of samples) {
      assert.ok(!snapJson.includes(needle), `Python 快照泄露 ${label}: ${needle}`)
      assert.ok(!diskJson.includes(needle), `Python 磁盘泄露 ${label}: ${needle}`)
    }
    assert.ok(!snapJson.includes('PyNoteSessSecret99'), 'Python create note session_token 泄露')
    assert.ok(!snapJson.includes('PyCapsPassSecret77'), 'Python caps URL userinfo 泄露')
    assert.ok(snapJson.includes('Cookie: <redacted>'), 'Python Cookie 键名应保留')
    assert.ok(snapJson.includes('Set-Cookie: <redacted>'), 'Python Set-Cookie 键名应保留')
    assert.ok(snap.tasks['py-tr01-pos'].goal.includes(gitSha40), 'Python 非 maint goal 40-hex SHA 应保留')
    assert.ok(snap.tasks['py-tr01-pos'].goal.includes('KEEP_PY_MARKER'), 'Python 普通文本应保留')
    assert.ok(snap.tasks['py-tr01-pos'].note.includes(`sha256:${sha64}`), 'Python 带标签 64-hex sha256 应保留')
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      try { child.kill() } catch { /* ignore */ }
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
      if (child.exitCode === null) {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))])
      }
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
});

test('EXT-R2-TR04: board_server.py 裸 Authorization 不吞同行/换行相邻敏感头且 Basic base64 完整脱敏', (t) => {
  const hAuth = 'Author' + 'ization'
  const hUi = 'x-board-ui-' + 'session'
  const hTok = 'x-board-' + 'token'
  const rawCred = ['PyRawOpaque', 'Cred9876543210'].join('')
  const sessVal = ['PySessVal', 'Secret12345678'].join('')
  const tokVal = ['PyTokVal', 'Secret12345678'].join('')
  const b64Val = ['dXNlcjp', 'wYXNz=='].join('')

  const cases = {
    sameLineUi: `${hAuth}: ${rawCred} ${hUi}: ${sessVal}`,
    sameLineTok: `${hAuth}: ${rawCred} ${hTok}: ${tokVal}`,
    multiLineUi: `${hAuth}: ${rawCred}\n${hUi}: ${sessVal}`,
    basicPad: `${hAuth}: ${'Bas' + 'ic'} ${b64Val}`,
    benign: 'status=ok worker=worker-1 count=3',
  }
  const prog = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_tr04", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'cases = json.loads(sys.argv[2])',
    'out = {k: m.redact(v) for k, v in cases.items()}',
    'print(json.dumps(out, ensure_ascii=False))',
  ].join('\n')

  const result = spawnSync(PYTHON, ['-c', prog, BOARD_SERVER, JSON.stringify(cases)], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (isPythonUnavailable(result)) {
    t.skip(`Python unavailable (${PYTHON})`)
    return
  }
  assert.equal(result.error, undefined, result.error && result.error.message)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const out = JSON.parse(result.stdout.trim())
  assert.ok(!out.sameLineUi.includes(rawCred) && !out.sameLineUi.includes(sessVal), `同行 ui-session 泄露: ${out.sameLineUi}`)
  assert.ok(!out.sameLineTok.includes(rawCred) && !out.sameLineTok.includes(tokVal), `同行 x-board-token 泄露: ${out.sameLineTok}`)
  assert.ok(!out.multiLineUi.includes(rawCred) && !out.multiLineUi.includes(sessVal), `换行 ui-session 泄露: ${out.multiLineUi}`)
  assert.ok(!out.basicPad.includes('dXNlcjp') && !out.basicPad.includes('wYXNz'), `Basic base64 填充泄露: ${out.basicPad}`)
  assert.equal(out.benign, cases.benign)
});
