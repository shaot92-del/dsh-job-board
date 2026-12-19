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
