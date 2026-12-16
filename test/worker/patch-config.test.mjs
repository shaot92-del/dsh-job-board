import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseYamlWithPython, isPythonUnavailable } from '../helper/yaml.mjs';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'deploy', 'patch-config.ps1');

function hasPwsh() {
  try {
    execFileSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch { return false; }
}

function runPatch(file, values = {}, extra = '') {
  const ps = [
    `. '${SCRIPT}'`,
    `$r = Update-BoardWorkerConfig -PatchPath '${file}' -Values ${psValues(values)} ${extra}`,
    "$r.Lines | Write-Output",
    "'--- notes ---'",
    '$r.Notes | ForEach-Object { $_ }'
  ].join('\n');
  return execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', windowsHide: true, timeout: 30000
  });
}

function psValues(obj) {
  if (!Object.keys(obj).length) return '@{}';
  const body = Object.entries(obj).map(([k, v]) => `'${k}'='${String(v).replace(/'/g, "''")}'`).join('; ');
  return `@{ ${body} }`;
}

function tmpPatch(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-test-'));
  const file = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(file, body.replace(/\r\n/g, '\n'), 'utf8');
  return file;
}

const BASE = [
  '- insert:',
  '    - id: team',
  '      config:',
  "        boardUrl: 'http://192.0.2.40:8965'",
  "        machine: 'worker-1'",
  "        token: 'abc'",
  "        workerMode: 'on'",
  '        approvalMode: manual',
  '        worker:'
];

test('patch-config：重建 worker 块时保留 agentAllowlist 的列表条目（回归：重装后 allowlist 被清空）', { skip: !hasPwsh() }, () => {
  const file = tmpPatch([...BASE,
    '          agentEnabled: true',
    "          agentApproval: 'auto'",
    '          agentAllowlist:',
    '            - id: any',
    '              matchAll: true',
    '          pollMs: 2000'
  ].join('\n') + '\n');
  const out = runPatch(file, { agentPreset: 'standard' }, '-DryRun');
  assert.match(out, /^\s+- id: any$/m);
  assert.match(out, /^\s+matchAll: true$/m);
  assert.match(out, /agentPreset: 'standard'/);
  const written = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(written, /agentPreset/, 'DryRun 不应写盘');
});

test('patch-config：真实写盘后 agentAllowlist 条目仍在、新键已补', { skip: !hasPwsh() }, () => {
  const file = tmpPatch([...BASE,
    '          agentEnabled: true',
    '          agentAllowlist:',
    '            - id: any',
    '              matchAll: true'
  ].join('\n') + '\n');
  runPatch(file, { agentPreset: 'standard', agentCwdRoot: 'C:\\Users\\x\\Documents' });
  const written = fs.readFileSync(file, 'utf8');
  assert.match(written, /^\s+- id: any$/m);
  assert.match(written, /^\s+matchAll: true$/m);
  assert.match(written, /agentPreset: 'standard'/);
  assert.match(written, /agentCwdRoot: 'C:\\Users\\x\\Documents'/);
  // 备份与 LF
  assert.ok(fs.readdirSync(path.dirname(file)).some(n => n.includes('.bak-agent-')));
  assert.doesNotMatch(written, /\r/);
});

test('patch-config：缺 agentAllowlist 时补默认规则，已有嵌套内容不受影响', { skip: !hasPwsh() }, () => {
  const file = tmpPatch([...BASE,
    '          agentEnabled: true'
  ].join('\n') + '\n');
  runPatch(file, {}, "-AllowlistIds @('dispatch-smoke') -GoalPrefix '只回答'");
  const written = fs.readFileSync(file, 'utf8');
  assert.match(written, /agentAllowlist:\n\s+- id: dispatch-smoke\n\s+goalPrefix: '只回答'/);
});

test('patch-config：内联 worker map 展开后保留键值', { skip: !hasPwsh() }, () => {
  const file = tmpPatch([...BASE.slice(0, -1), "        worker: { agentEnabled: true, pollMs: 1500 }"].join('\n') + '\n');
  runPatch(file, { agentPreset: 'standard' }, '-DryRun');
  const out = runPatch(file, { agentPreset: 'standard' }, '-DryRun');
  assert.match(out, /agentEnabled: true/);
  assert.match(out, /pollMs: 1500/);
  assert.match(out, /agentPreset: 'standard'/);
});

test('patch-config：agentAllowlist 键存在但条目为空 → 自动补默认规则（可修复被旧版清空的机器）', { skip: !hasPwsh() }, () => {
  const file = tmpPatch([...BASE,
    '          agentEnabled: true',
    '          agentAllowlist:'
  ].join('\n') + '\n');
  runPatch(file, {}, "-AllowlistIds @('dispatch-smoke') -GoalPrefix '只回答'");
  const written = fs.readFileSync(file, 'utf8');
  assert.match(written, /agentAllowlist:\n\s+- id: dispatch-smoke/);
  assert.doesNotMatch(written, /agentAllowlist:\s*\n\s*\n/);
});
test('patch-config：-MatchAll 写出 - id: any + matchAll: true（enable-agent-dispatch 用）', { skip: !hasPwsh() }, () => {
  const file = tmpPatch([...BASE, '          agentEnabled: true'].join('\n'));
  const out = runPatch(file, {}, '-MatchAll');
  assert.match(out, /^\s+agentAllowlist:$/m);
  assert.match(out, /^\s+- id: any$/m);
  assert.match(out, /^\s+matchAll: true$/m);
  assert.doesNotMatch(out, /goalPrefix:/);
});

test('patch-config：team id 带引号/注释、config 带注释、4 空格缩进仍可写（F-04/F-06）', { skip: !hasPwsh() }, (t) => {
  const file = tmpPatch([
    '- insert:',
    "    - id: 'team'   # 作业板",
    '      config:   # team config',
    "          boardUrl: 'http://192.0.2.40:8965'",
    '          worker:',
    '              pollMs: 2000',
  ].join('\n'));
  const out = runPatch(file, { agentBudgetMaxPerDay: '5' }, '-MatchAll');
  assert.match(out, /add: agentBudgetMaxPerDay = 5/);
  const text = fs.readFileSync(file, 'utf8');
  try {
    parseYamlWithPython(text);
  } catch (err) {
    if (isPythonUnavailable(err)) {
      t.skip('环境缺少 Python/PyYAML，跳过 YAML 真解析校验');
      return;
    }
    throw err;
  }
  assert.equal((text.match(/^ {6}config:/gm) || []).length, 1, '不得插入第二个 config:');
  assert.match(text, /^ {14}agentBudgetMaxPerDay: 5$/m, 'worker 子键应保持 14 空格缩进');
  assert.match(text, /^ {14}pollMs: 2000$/m);
  assert.match(text, /^ {14}agentAllowlist:$/m);
  assert.match(text, /^ {18}- id: any$/m);
});

