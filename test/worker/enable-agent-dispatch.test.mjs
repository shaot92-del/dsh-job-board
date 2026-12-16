import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseYamlWithPython, isPythonUnavailable } from '../helper/yaml.mjs';

// 回归：v2.8.0 之前 enable-agent-dispatch.ps1 自己拼 worker 块，文件末行无换行时
// PowerShell 的降序范围会把末行复制一遍（pollMs 重复）→ YAML 出现重复键 → 无效。
const REPO = path.resolve(import.meta.dirname, '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'deploy', 'enable-agent-dispatch.ps1');

function hasPwsh() {
  try {
    execFileSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch { return false; }
}

function tmpProfile(body, { trailingNewline = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ead-test-'));
  const file = path.join(dir, 'cordis.patch.yml');
  const text = body.replace(/\r\n/g, '\n');
  fs.writeFileSync(file, trailingNewline ? `${text}\n` : text, 'utf8');
  return { dir, file };
}

function runEad(dir) {
  return execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', SCRIPT, '-ProfileDir', dir, '-Force'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
}

const TEAM = [
  '- insert:',
  '    - id: other-plugin',
  '      config:',
  '        x: 1',
  '    - id: team',
  '      config:',
  "        boardUrl: 'http://192.0.2.40:8965'",
  "        machine: 'worker-1'",
  "        token: 'abc'",
  "        workerMode: 'on'",
  '        approvalMode: manual',
  '        worker:'
];

test('enable-agent-dispatch：4 空格缩进的 patch 不被写坏（外审 R-04）', { skip: !hasPwsh() }, (t) => {
  const body = [
    '- insert:',
    '    - id: team',
    "      name: '@wfcj/dsh-job-board'",
    '      config:',
    "          boardUrl: 'http://192.0.2.40:8965'",
    "          machine: 'worker-1'",
    "          token: 'abc'",
    '          worker:',
    '              agentEnabled: true',
  ].join('\n');
  const { dir, file } = tmpProfile(body);
  runEad(dir);
  const out = fs.readFileSync(file, 'utf8');
  try {
    parseYamlWithPython(out);
  } catch (err) {
    if (isPythonUnavailable(err)) {
      t.skip('环境缺少 Python/PyYAML，跳过 YAML 真解析校验');
      return;
    }
    throw err;
  }
  assert.match(out, /^ {10}workerMode: 'on'$/m, 'workerMode 应落在 config 子键层（10）');
  assert.match(out, /^ {18}- id: any$/m, 'agentAllowlist 条目应比 worker 深一级（18）');
  assert.match(out, /^ {20}matchAll: true$/m, 'matchAll 应比条目再深 2（20）');
  assert.ok(!/^ {12}workerMode/m.test(out), '不应把 workerMode 写到半级缩进');
});

test('enable-agent-dispatch：末行无换行 + 空 allowlist 不再生成重复键（v2.8.0 回归）', { skip: !hasPwsh() }, (t) => {
  const { dir, file } = tmpProfile([...TEAM,
    '          agentEnabled: true',
    "          agentApproval: 'auto'",
    '          agentAllowlist:',
    '          pollMs: 2000'].join('\n'), { trailingNewline: false });
  runEad(dir);
  const out = fs.readFileSync(file, 'utf8');
  try {
    parseYamlWithPython(out);
  } catch (err) {
    if (isPythonUnavailable(err)) {
      t.skip('环境缺少 Python/PyYAML，跳过 YAML 真解析校验');
      return;
    }
    throw err;
  }
  assert.equal((out.match(/pollMs:/g) || []).length, 1, 'pollMs 只能出现一次');
  assert.match(out, /^ {10}agentAllowlist:$/m);
  assert.match(out, /^ {12}- id: any$/m);
  assert.match(out, /^ {14}matchAll: true$/m);
  assert.match(out, /^\s*workerMode: 'on'$/m);
});

test('enable-agent-dispatch：已有列表条目保持原样，不覆盖成 any', { skip: !hasPwsh() }, (t) => {
  const { dir, file } = tmpProfile([...TEAM,
    '          agentEnabled: true',
    '          agentAllowlist:',
    '            - id: keepme',
    "              goalPrefix: 'x'",
    '          pollMs: 2000'].join('\n'));
  runEad(dir);
  const out = fs.readFileSync(file, 'utf8');
  try {
    parseYamlWithPython(out);
  } catch (err) {
    if (isPythonUnavailable(err)) {
      t.skip('环境缺少 Python/PyYAML，跳过 YAML 真解析校验');
      return;
    }
    throw err;
  }
  assert.match(out, /^\s*- id: keepme$/m);
  assert.doesNotMatch(out, /^\s*- id: any$/m);
  assert.equal((out.match(/pollMs:/g) || []).length, 1);
});

test('enable-agent-dispatch：没有 worker 子块时补一个（含 agentEnabled/allowlist）', { skip: !hasPwsh() }, (t) => {
  const { dir, file } = tmpProfile([
    '- insert:',
    '    - id: team',
    '      config:',
    "        machine: 'worker-1'",
    "        workerMode: 'on'",
    '        approvalMode: manual'].join('\n'));
  runEad(dir);
  const out = fs.readFileSync(file, 'utf8');
  try {
    parseYamlWithPython(out);
  } catch (err) {
    if (isPythonUnavailable(err)) {
      t.skip('环境缺少 Python/PyYAML，跳过 YAML 真解析校验');
      return;
    }
    throw err;
  }
  assert.match(out, /^\s+worker:$/m);
  assert.match(out, /^\s+agentEnabled: true$/m);
  assert.match(out, /^\s+- id: any$/m);
  assert.equal((out.match(/workerMode:/g) || []).length, 1);
});

test('enable-agent-dispatch：没有 team 块时文件保持原样', { skip: !hasPwsh() }, () => {
  const body = ['- insert:', '    - id: other', '      config:', '        a: 1'].join('\n');
  const { dir, file } = tmpProfile(body);
  runEad(dir);
  const out = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(out.trimEnd(), body.trimEnd());
});
