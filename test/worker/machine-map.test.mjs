import { PYTHON_EXE } from '../helper/python.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  detectMachine,
  machineHostnameMap,
  mapNodeIdToMachine,
} from '../../lib/index.js';

const PY_BOARD_SERVER = fileURLToPath(new URL('../../tools/board_server.py', import.meta.url));
const PYTHON = PYTHON_EXE;
const PY_LOAD_ALIASES = [
  'import importlib.util, json, sys',
  'spec = importlib.util.spec_from_file_location("board_server_test", sys.argv[1])',
  'module = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(module)',
  'print(json.dumps(module._load_machine_aliases(), sort_keys=True))',
].join('; ');
// v2.10.6：行为级回归直接加载 board_server.py 调 do_create/do_claim；STATE_PATH 指向临时目录，
// 机器名用占位写法（M1/Worker-2），不写入真实主机名。
const BOARD_PY_PREAMBLE = [
  'import importlib.util, json, os, sys, tempfile',
  'spec = importlib.util.spec_from_file_location("board_server_test", sys.argv[1])',
  'module = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(module)',
  'tmp = tempfile.mkdtemp(prefix="board_canon_")',
  'module.STATE_PATH = os.path.join(tmp, "state.json")',
];

function runPython(t, script, args = [], env = {}) {
  const result = spawnSync(PYTHON, ['-c', script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', DSH_MACHINE_HOSTNAMES: '', GP_BOARD_ALIASES_JSON: '', ...env },
  });
  if (result.error && result.error.code === 'ENOENT') {
    t.skip(`Python unavailable (${PYTHON})`);
    return null;
  }
  assert.equal(result.error, undefined, result.error && result.error.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

function loadPythonAliases(t, env) {
  const result = runPython(t, PY_LOAD_ALIASES, [PY_BOARD_SERVER], env);
  return result && { aliases: JSON.parse(result.stdout.trim()), stderr: result.stderr };
}

test('默认空映射', () => {
  const mapping = machineHostnameMap({});
  assert.deepEqual(Object.keys(mapping), []);
  // v2.8.19 F-05：未映射的 DESKTOP-* 与 worker 端对齐，统一落到 host 身份。
  assert.equal(detectMachine('DESKTOP-UNMAPPED', mapping), 'host');
});

test('注入 DSH_MACHINE_HOSTNAMES：合法项保留、非法项跳过、machine 小写', () => {
  const warnings = [];
  const mapping = machineHostnameMap({
    DSH_MACHINE_HOSTNAMES: JSON.stringify({
      'DESKTOP-MAP-TEST': 'worker-2',
      'DESKTOP-BAD-MACHINE': '../../evil',
      'bad host name': 'worker-3',
    }),
  }, (message) => warnings.push(String(message)));
  assert.equal(detectMachine('desktop-map-test', mapping), 'worker-2');
  assert.equal(mapNodeIdToMachine('desktop-map-test', mapping), 'worker-2');
  assert.deepEqual(Object.keys(mapping), ['DESKTOPMAPTEST']);
  assert.equal(warnings.length, 2);
});

test('主机键忽略大小写与分隔符；归一化碰撞保留首项并 warn', () => {
  const warnings = [];
  const mapping = machineHostnameMap({
    DSH_MACHINE_HOSTNAMES: JSON.stringify({ 'A-B': 'HOST', ab: 'worker-3' }),
  }, (message) => warnings.push(String(message)));
  assert.equal(detectMachine('a-b', mapping), 'host');
  assert.equal(mapNodeIdToMachine('AB', mapping), 'host');
  assert.equal(warnings.length, 1);
});

test('坏 JSON 只 warn 一次并回退空映射', () => {
  const warnings = [];
  const mapping = machineHostnameMap(
    { DSH_MACHINE_HOSTNAMES: '{bad json' },
    (message) => warnings.push(String(message)),
  );
  assert.deepEqual(Object.keys(mapping), []);
  assert.equal(warnings.length, 1);
});

test('P3-08：DSH 空白时 JS 回退旧映射，host 键先 trim', () => {
  const mapping = machineHostnameMap({
    DSH_MACHINE_HOSTNAMES: '  ',
    GP_BOARD_ALIASES_JSON: JSON.stringify({ '  LEGACY-HOST  ': 'worker-3' }),
  });
  assert.equal(detectMachine('legacy-host', mapping), 'worker-3');
  assert.equal(mapNodeIdToMachine('legacy-host/25200-d9cc', mapping), 'worker-3');
});

test('P3-04：未映射的实例 nodeId 按 base machine 归一，不吞 worker-1 子串', () => {
  assert.equal(mapNodeIdToMachine('worker-1/25200-d9cc', {}), 'worker-1');
  assert.equal(detectMachine('xNODE14', {}), 'xnode14');
  assert.equal(detectMachine('worker-1-worker', {}), 'worker-1-worker');
});

test('board_server Python：逐项过滤并且不在 stderr 回显非法映射值', (t) => {
  const loaded = loadPythonAliases(t, {
    DSH_MACHINE_HOSTNAMES: JSON.stringify({
      ' DESKTOP-MAP-TEST ': 'worker-2',
      'DESKTOP-BAD-MACHINE': '../../evil',
      'bad host name': 'worker-3',
    }),
  });
  if (!loaded) return;
  const { aliases, stderr } = loaded;
  assert.deepEqual(aliases, { desktopmaptest: 'worker-2' });
  assert.match(stderr, /映射项无效/);
  assert.doesNotMatch(stderr, /\.\.\/\.\.\/evil|bad host name/);
});

test('board_server Python：空白 DSH 回退旧变量；坏 JSON 不回退旧变量', (t) => {
  const whitespace = loadPythonAliases(t, {
    DSH_MACHINE_HOSTNAMES: '   ',
    GP_BOARD_ALIASES_JSON: JSON.stringify({ 'LEGACY-HOST': 'worker-3' }),
  });
  if (!whitespace) return;
  assert.deepEqual(whitespace.aliases, { legacyhost: 'worker-3' });

  const malformed = loadPythonAliases(t, {
    DSH_MACHINE_HOSTNAMES: '{bad json',
    GP_BOARD_ALIASES_JSON: JSON.stringify({ 'LEGACY-HOST': 'worker-3' }),
  });
  if (!malformed) return;
  assert.deepEqual(malformed.aliases, {});
  assert.match(malformed.stderr, /JSON 无效/);
});

test('G-05：board_server 恢复 40–128 hex 脱敏，仅放行 sha256/digest 标签且 goal 保留裸 SHA', (t) => {
  const token64 = 'b'.repeat(64);
  const bare64 = 'c'.repeat(64);
  const sha256 = 'a'.repeat(64);
  const digest = 'd'.repeat(64);
  const gitSha = 'e'.repeat(40);
  const sample = `token=${token64} bare=${bare64} sha256=${sha256} digest: ${digest} secret=${'f'.repeat(49)} wide=${'1'.repeat(128)}`;
  const script = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_server_test", sys.argv[1])',
    'module = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(module)',
    'print(json.dumps({"text": module.redact(sys.argv[2]), "fields": module.redact_obj({"goal": sys.argv[3], "note": sys.argv[3]}, allow_maint_task=True)}, ensure_ascii=False))',
  ].join('; ');
  const result = runPython(t, script, [PY_BOARD_SERVER, sample, gitSha]);
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());
  for (const secret of [token64, bare64, 'f'.repeat(49), '1'.repeat(128), gitSha]) {
    assert.ok(!out.text.includes(secret), `应脱敏 ${secret.length} hex`);
  }
  assert.ok(out.text.includes(sha256));
  assert.ok(out.text.includes(digest));
  assert.equal(out.fields.goal, gitSha, 'goal 中的 40 位 git SHA 不应被改写');
  assert.equal(out.fields.note, '<redacted>');
});

test('v2.9.3：读取投影（redact_obj）必须逐字节保留 maint 的 goal（签名 payload）', (t) => {
  const sha256 = 'a'.repeat(64);
  const secret64 = 'b'.repeat(64);
  const gitSha = 'e'.repeat(40);
  const goal = JSON.stringify({ verb: 'upgrade', file: 'wfcj-dsh-job-board-2.9.2.tgz', sha256 });
  const script = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_server_test", sys.argv[1])',
    'module = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(module)',
    'goal = sys.argv[2]',
    'print(json.dumps({"maint": module.redact_obj({"id":"m","mode":"maint","goal":goal,"note":"leak " + sys.argv[3]}, allow_maint_task=True), "agent": module.redact_obj({"id":"a","mode":"agent","goal":"git " + sys.argv[4]}, allow_maint_task=True)}, ensure_ascii=False))',
  ].join('; ');
  const result = runPython(t, script, [PY_BOARD_SERVER, goal, secret64, gitSha]);
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());
  assert.equal(out.maint.goal, goal, 'maint 的 goal 不能被脱敏（否则副机验签 payloadHash 对不上）');
  assert.ok(!out.maint.note.includes(secret64), 'maint 的其它字段仍要脱敏');
  assert.ok(out.agent.goal.includes(gitSha), 'agent goal 仍保留 40 位 git SHA');
});

test('v2.9.3（P2-1/P2-2）：非 maint goal 仍脱敏凭证，非字符串 goal（dict/list）必须递归脱敏', (t) => {
  const skSecret = 'sk-1234567890abcdefghij123456';
  const tokSecret = 'MY_SECRET_TOKEN_998877';
  const gitSha = 'e'.repeat(40);
  const script = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("board_server_test", sys.argv[1])',
    'module = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(module)',
    'sk, tok, sha = sys.argv[2], sys.argv[3], sys.argv[4]',
    'payload = {',
    '  "agent_secret": module.redact_obj({"mode": "agent", "goal": f"check {sha} {sk} token={tok}"}, allow_maint_task=True),',
    '  "agent_dict_goal": module.redact_obj({"mode": "agent", "goal": {"nested": sk, "arr": [f"token={tok}"]}}, allow_maint_task=True),',
    '  "maint_dict_goal": module.redact_obj({"mode": "maint", "goal": {"nested": sk}}, allow_maint_task=True),',
    '  "maint_list_goal": module.redact_obj({"mode": "maint", "goal": [f"token={tok}", sk]}, allow_maint_task=True),',
    '}',
    'print(json.dumps(payload, ensure_ascii=False))',
  ].join('\n');
  const result = runPython(t, script, [PY_BOARD_SERVER, skSecret, tokSecret, gitSha]);
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());

  assert.ok(out.agent_secret.goal.includes(gitSha), '非 maint goal 仍应保留 40 位 git SHA');
  assert.ok(!out.agent_secret.goal.includes(skSecret), '非 maint goal 里的 sk- 凭证必须脱敏');
  assert.ok(!out.agent_secret.goal.includes(tokSecret), '非 maint goal 里的 token= 凭证必须脱敏');

  const agentDictStr = JSON.stringify(out.agent_dict_goal);
  assert.ok(!agentDictStr.includes(skSecret) && !agentDictStr.includes(tokSecret), '非 maint 的 dict/list 型 goal 必须递归脱敏');
  assert.ok(!JSON.stringify(out.maint_dict_goal).includes(skSecret), 'maint 的 dict 型 goal 必须递归脱敏');
  const maintListStr = JSON.stringify(out.maint_list_goal);
  assert.ok(!maintListStr.includes(skSecret) && !maintListStr.includes(tokSecret), 'maint 的 list 型 goal 必须递归脱敏');
});

test('v2.10.6：do_create 按已有机器表键归一 machine/owner 与事件，task_id 逐字保留', (t) => {
  const script = [
    ...BOARD_PY_PREAMBLE,
    'module.STATE["machines"] = {"M1": {"last_seen": 1}, "Worker-2": {"last_seen": 1}}',
    'module.STATE["tasks"] = {}',
    'module.STATE["events"] = []',
    'tid1 = "Maint-Up2101-M1-AbC"',
    'code1, out1 = module.do_create({"task_id": tid1, "machine": "m1", "goal": "canon create probe"})',
    'tid2 = "Patch-MiXeD-W2-01"',
    'code2, out2 = module.do_create({"task_id": tid2, "machine": "worker-2", "goal": "canon create probe 2"})',
    't1 = module.STATE["tasks"].get(tid1, {})',
    't2 = module.STATE["tasks"].get(tid2, {})',
    'with open(module.STATE_PATH, encoding="utf-8") as fh:',
    '    disk = json.load(fh)',
    'print(json.dumps({',
    '  "code1": code1, "out1": out1, "t1": {"machine": t1.get("machine"), "owner": t1.get("owner"), "status": t1.get("status")},',
    '  "tid1_key": tid1 in module.STATE["tasks"], "disk_t1": disk.get("tasks", {}).get(tid1, {}),',
    '  "code2": code2, "out2": out2, "t2": {"machine": t2.get("machine"), "owner": t2.get("owner")},',
    '  "tid2_key": tid2 in module.STATE["tasks"], "machine_keys": sorted(module.STATE["machines"].keys()),',
    '  "events": [(e.get("kind"), e.get("machine"), e.get("task")) for e in module.STATE["events"]],',
    '}, ensure_ascii=False))',
  ].join('\n');
  const result = runPython(t, script, [PY_BOARD_SERVER]);
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());
  assert.equal(out.code1, 200);
  assert.equal(out.out1.ok, true);
  assert.equal(out.out1.task_id, 'Maint-Up2101-M1-AbC');
  assert.equal(out.t1.machine, 'M1');
  assert.equal(out.t1.owner, 'M1');
  assert.equal(out.t1.status, 'queued');
  assert.equal(out.tid1_key, true);
  assert.equal(out.disk_t1.machine, 'M1');
  assert.equal(out.disk_t1.owner, 'M1');
  assert.equal(out.code2, 200);
  assert.equal(out.out2.ok, true);
  assert.equal(out.out2.task_id, 'Patch-MiXeD-W2-01');
  assert.equal(out.t2.machine, 'Worker-2');
  assert.equal(out.t2.owner, 'Worker-2');
  assert.equal(out.tid2_key, true);
  assert.deepEqual(out.machine_keys, ['M1', 'Worker-2']);
  assert.deepEqual(out.events, [
    ['create', 'M1', 'Maint-Up2101-M1-AbC'],
    ['create', 'Worker-2', 'Patch-MiXeD-W2-01'],
  ]);
});

test('v2.10.6：do_create 对未登记机器保留原名，空机器名语义不变', (t) => {
  const script = [
    ...BOARD_PY_PREAMBLE,
    'module.STATE["machines"] = {"M1": {"last_seen": 1}}',
    'module.STATE["tasks"] = {}',
    'module.STATE["events"] = []',
    'tid3 = "Create-New-Mixed-Ab"',
    'code3, out3 = module.do_create({"task_id": tid3, "machine": "New-Machine-Ab", "goal": "unknown machine probe"})',
    'tid4 = "Create-Empty-Machine-01"',
    'code4, out4 = module.do_create({"task_id": tid4, "machine": "   ", "goal": "empty machine probe"})',
    't3 = module.STATE["tasks"].get(tid3, {})',
    't4 = module.STATE["tasks"].get(tid4, {})',
    'print(json.dumps({',
    '  "code3": code3, "out3": out3, "t3": {"machine": t3.get("machine"), "owner": t3.get("owner")},',
    '  "code4": code4, "out4": out4, "t4": {"machine": t4.get("machine"), "owner": t4.get("owner")},',
    '  "tid4_key": tid4 in module.STATE["tasks"], "machine_keys": sorted(module.STATE["machines"].keys()),',
    '  "events": [(e.get("kind"), e.get("machine"), e.get("task")) for e in module.STATE["events"]],',
    '}, ensure_ascii=False))',
  ].join('\n');
  const result = runPython(t, script, [PY_BOARD_SERVER]);
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());
  assert.equal(out.code3, 200);
  assert.equal(out.out3.task_id, 'Create-New-Mixed-Ab');
  assert.equal(out.t3.machine, 'New-Machine-Ab');
  assert.equal(out.t3.owner, 'New-Machine-Ab');
  assert.equal(out.code4, 200);
  assert.equal(out.out4.task_id, 'Create-Empty-Machine-01');
  assert.equal(out.t4.machine, '');
  assert.equal(out.t4.owner, '');
  assert.equal(out.tid4_key, true);
  assert.deepEqual(out.machine_keys, ['M1']);
  assert.deepEqual(out.events, [
    ['create', 'New-Machine-Ab', 'Create-New-Mixed-Ab'],
    ['create', 'host', 'Create-Empty-Machine-01'],
  ]);
});

test('v2.10.6：do_claim 按已有机器表键写 task.machine/owner、机器表与事件', (t) => {
  const script = [
    ...BOARD_PY_PREAMBLE,
    'module.STATE["machines"] = {"M1": {"last_seen": 1}, "Worker-2": {"last_seen": 1}}',
    'module.STATE["tasks"] = {',
    '  "Claim-MiXeD-M1-01": {"task_id": "Claim-MiXeD-M1-01", "status": "queued", "machine": "", "owner": "", "goal": "probe", "title": "probe"},',
    '  "Claim-New-Ab-02": {"task_id": "Claim-New-Ab-02", "status": "queued", "machine": "", "owner": "", "goal": "probe", "title": "probe"},',
    '}',
    'module.STATE["events"] = []',
    'c1, o1 = module.do_claim({"task_id": "Claim-MiXeD-M1-01", "machine": "m1", "holder": "inst-1", "protocol": 2})',
    'c2, o2 = module.do_claim({"task_id": "Claim-New-Ab-02", "machine": "New-Machine-Ab", "holder": "inst-2", "protocol": 2})',
    't1 = module.STATE["tasks"]["Claim-MiXeD-M1-01"]',
    't2 = module.STATE["tasks"]["Claim-New-Ab-02"]',
    'print(json.dumps({',
    '  "c1": c1, "o1": o1, "t1": {"machine": t1.get("machine"), "owner": t1.get("owner"), "holder": t1.get("holder"), "status": t1.get("status")},',
    '  "c2": c2, "o2": o2, "t2": {"machine": t2.get("machine"), "owner": t2.get("owner"), "holder": t2.get("holder"), "status": t2.get("status")},',
    '  "machines": {k: {"last_seen": v.get("last_seen"), "current": v.get("current")} for k, v in module.STATE["machines"].items()},',
    '  "events": [(e.get("kind"), e.get("machine"), e.get("task")) for e in module.STATE["events"]],',
    '}, ensure_ascii=False))',
  ].join('\n');
  const result = runPython(t, script, [PY_BOARD_SERVER]);
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());
  assert.equal(out.c1, 200);
  assert.equal(out.o1.ok, true);
  assert.equal(out.o1.task_id, 'Claim-MiXeD-M1-01');
  assert.equal(out.o1.renewed, false);
  assert.equal(out.o1.took_over, false);
  assert.equal(out.t1.machine, 'M1');
  assert.equal(out.t1.owner, 'M1');
  assert.equal(out.t1.holder, 'inst-1');
  assert.equal(out.t1.status, 'claimed');
  assert.equal(out.c2, 200);
  assert.equal(out.o2.ok, true);
  assert.equal(out.o2.task_id, 'Claim-New-Ab-02');
  assert.equal(out.t2.machine, 'New-Machine-Ab');
  assert.equal(out.t2.owner, 'New-Machine-Ab');
  assert.equal(out.t2.holder, 'inst-2');
  assert.deepEqual(Object.keys(out.machines).sort(), ['M1', 'New-Machine-Ab', 'Worker-2']);
  assert.ok(out.machines.M1.last_seen > 1);
  assert.equal(out.machines.M1.current, 'Claim-MiXeD-M1-01');
  assert.equal(out.machines['New-Machine-Ab'].current, 'Claim-New-Ab-02');
  assert.deepEqual(out.events, [
    ['claim', 'M1', 'Claim-MiXeD-M1-01'],
    ['claim', 'New-Machine-Ab', 'Claim-New-Ab-02'],
  ]);
});

test('v2.10.6：do_claim 同 holder 续租分支也按规范机器键 touch_machine', (t) => {
  const script = [
    ...BOARD_PY_PREAMBLE,
    'module.STATE["machines"] = {"M1": {"last_seen": 1}}',
    'module.STATE["tasks"] = {"Claim-Renew-M1-03": {"task_id": "Claim-Renew-M1-03", "status": "running", "machine": "M1", "owner": "M1", "holder": "inst-9", "lease_until": module.now() + 600, "lease_epoch": 1, "lease_protocol": 2, "goal": "probe", "title": "probe"}}',
    'module.STATE["events"] = []',
    'c, o = module.do_claim({"task_id": "Claim-Renew-M1-03", "machine": "m1", "holder": "inst-9", "protocol": 2})',
    't = module.STATE["tasks"]["Claim-Renew-M1-03"]',
    'print(json.dumps({"code": c, "out": o, "task": {"machine": t.get("machine"), "owner": t.get("owner"), "holder": t.get("holder"), "status": t.get("status")}, "machines": module.STATE["machines"], "events": module.STATE["events"]}, ensure_ascii=False))',
  ].join('\n');
  const result = runPython(t, script, [PY_BOARD_SERVER]);
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());
  assert.equal(out.code, 200);
  assert.equal(out.out.ok, true);
  assert.equal(out.out.renewed, true);
  assert.equal(out.out.status, 'running');
  assert.equal(out.task.machine, 'M1');
  assert.equal(out.task.owner, 'M1');
  assert.equal(out.task.holder, 'inst-9');
  assert.equal(out.task.status, 'running');
  assert.deepEqual(Object.keys(out.machines), ['M1']);
  assert.ok(out.machines.M1.last_seen > 1);
  assert.equal(out.machines.M1.current, 'Claim-Renew-M1-03');
  assert.deepEqual(out.events, []);
});

test('v2.10.6：do_create/do_claim 沿用 MACHINE_ALIASES 映射，不把别名写入任务', (t) => {
  const script = [
    ...BOARD_PY_PREAMBLE,
    'module.STATE["machines"] = {"worker-2": {"last_seen": 1}}',
    'module.STATE["tasks"] = {"Alias-Claim-01": {"task_id": "Alias-Claim-01", "status": "queued", "machine": "", "owner": "", "goal": "probe", "title": "probe"}}',
    'module.STATE["events"] = []',
    'c1, o1 = module.do_create({"task_id": "Alias-Create-01", "machine": "HOSTX", "goal": "alias create probe"})',
    'c2, o2 = module.do_claim({"task_id": "Alias-Claim-01", "machine": "HOSTX", "holder": "inst-a", "protocol": 2})',
    't1 = module.STATE["tasks"].get("Alias-Create-01", {})',
    't2 = module.STATE["tasks"].get("Alias-Claim-01", {})',
    'print(json.dumps({"c1": c1, "o1": o1, "c2": c2, "o2": o2, "t1": {"machine": t1.get("machine"), "owner": t1.get("owner")}, "t2": {"machine": t2.get("machine"), "owner": t2.get("owner")}, "aliases": module.MACHINE_ALIASES, "machines": sorted(module.STATE["machines"].keys()), "events": [(e.get("kind"), e.get("machine"), e.get("task")) for e in module.STATE["events"]]}, ensure_ascii=False))',
  ].join('\n');
  const result = runPython(t, script, [PY_BOARD_SERVER], {
    DSH_MACHINE_HOSTNAMES: JSON.stringify({ HOSTX: 'worker-2' }),
  });
  if (!result) return;
  const out = JSON.parse(result.stdout.trim());
  assert.equal(out.c1, 200);
  assert.equal(out.o1.task_id, 'Alias-Create-01');
  assert.equal(out.t1.machine, 'worker-2');
  assert.equal(out.t1.owner, 'worker-2');
  assert.equal(out.c2, 200);
  assert.equal(out.o2.task_id, 'Alias-Claim-01');
  assert.equal(out.t2.machine, 'worker-2');
  assert.equal(out.t2.owner, 'worker-2');
  assert.deepEqual(out.aliases, { hostx: 'worker-2' });
  assert.deepEqual(out.machines, ['worker-2']);
  assert.deepEqual(out.events, [
    ['create', 'worker-2', 'Alias-Create-01'],
    ['claim', 'worker-2', 'Alias-Claim-01'],
  ]);
});
