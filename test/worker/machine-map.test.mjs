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
const PY_LOAD_ALIASES = [
  'import importlib.util, json, sys',
  'spec = importlib.util.spec_from_file_location("board_server_test", sys.argv[1])',
  'module = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(module)',
  'print(json.dumps(module._load_machine_aliases(), sort_keys=True))',
].join('; ');

function loadPythonAliases(env) {
  const result = spawnSync('python', ['-c', PY_LOAD_ALIASES, PY_BOARD_SERVER], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...env },
  });
  assert.equal(result.error, undefined, result.error && result.error.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return { aliases: JSON.parse(result.stdout.trim()), stderr: result.stderr };
}

test('默认空映射', () => {
  const mapping = machineHostnameMap({});
  assert.deepEqual(Object.keys(mapping), []);
  assert.equal(detectMachine('DESKTOP-UNMAPPED', mapping), 'desktop-unmapped');
});

test('注入 DSH_MACHINE_HOSTNAMES：合法项保留、非法项跳过、machine 小写', () => {
  const warnings = [];
  const mapping = machineHostnameMap({
    DSH_MACHINE_HOSTNAMES: JSON.stringify({
      'DESKTOP-MAP-TEST': 'MB14',
      'DESKTOP-BAD-MACHINE': '../../evil',
      'bad host name': 'PC2',
    }),
  }, (message) => warnings.push(String(message)));
  assert.equal(detectMachine('desktop-map-test', mapping), 'mb14');
  assert.equal(mapNodeIdToMachine('desktop-map-test', mapping), 'mb14');
  assert.deepEqual(Object.keys(mapping), ['DESKTOPMAPTEST']);
  assert.equal(warnings.length, 2);
});

test('主机键忽略大小写与分隔符；归一化碰撞保留首项并 warn', () => {
  const warnings = [];
  const mapping = machineHostnameMap({
    DSH_MACHINE_HOSTNAMES: JSON.stringify({ 'A-B': 'HOST', ab: 'PC2' }),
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

test('board_server Python：逐项过滤并且不在 stderr 回显非法映射值', () => {
  const { aliases, stderr } = loadPythonAliases({
    DSH_MACHINE_HOSTNAMES: JSON.stringify({
      'DESKTOP-MAP-TEST': 'MB14',
      'DESKTOP-BAD-MACHINE': '../../evil',
      'bad host name': 'PC2',
    }),
    GP_BOARD_ALIASES_JSON: '',
  });
  assert.deepEqual(aliases, { desktopmaptest: 'mb14' });
  assert.match(stderr, /映射项无效/);
  assert.doesNotMatch(stderr, /\.\.\/\.\.\/evil|bad host name/);
});

test('board_server Python：空白 DSH 回退旧变量；坏 JSON 不回退旧变量', () => {
  const whitespace = loadPythonAliases({
    DSH_MACHINE_HOSTNAMES: '   ',
    GP_BOARD_ALIASES_JSON: JSON.stringify({ 'LEGACY-HOST': 'PC2' }),
  });
  assert.deepEqual(whitespace.aliases, { legacyhost: 'pc2' });

  const malformed = loadPythonAliases({
    DSH_MACHINE_HOSTNAMES: '{bad json',
    GP_BOARD_ALIASES_JSON: JSON.stringify({ 'LEGACY-HOST': 'PC2' }),
  });
  assert.deepEqual(malformed.aliases, {});
  assert.match(malformed.stderr, /JSON 无效/);
});

test('board_server Python：64 位 SHA-256 诊断值不脱敏', () => {
  const sha256 = 'a'.repeat(64);
  const script = [
    'import importlib.util, sys',
    'spec = importlib.util.spec_from_file_location("board_server_test", sys.argv[1])',
    'module = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(module)',
    'print(module.redact(sys.argv[2]))',
  ].join('; ');
  const result = spawnSync('python', ['-c', script, PY_BOARD_SERVER, `sha256=${sha256}`], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', DSH_MACHINE_HOSTNAMES: '', GP_BOARD_ALIASES_JSON: '' },
  });
  assert.equal(result.error, undefined, result.error && result.error.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(result.stdout.includes(sha256));
});
