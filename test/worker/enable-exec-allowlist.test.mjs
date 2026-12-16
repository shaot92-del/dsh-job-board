import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { parseYamlWithPython, isPythonUnavailable } from '../helper/yaml.mjs';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'deploy', 'enable-exec-allowlist.ps1');

function hasPwsh() {
  try {
    execFileSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function tmpProfile(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-allow-'));
  const file = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(file, body.replace(/\r\n/g, '\n'), 'utf8');
  return { dir, file };
}

function run(file, extra = []) {
  const args = ['-NoProfile', '-NonInteractive', '-File', SCRIPT, '-ProfileDir', path.dirname(file), ...extra];
  const r = spawnSync('pwsh.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

const BASE = [
  '- id: other-plugin',
  '  config:',
  '    x: 1',
  '- insert:',
  '    - id: team',
  "      name: '@wfcj/dsh-job-board'",
  '      config:',
  "        boardUrl: 'http://192.0.2.40:8965'",
  "        machine: 'worker-1'",
  '        maintenanceWriteEnabled: true',
  '        allowlist:',
  '        worker:',
  '          agentEnabled: true',
];

test('enable-exec-allowlist：空 allowlist 补上条目，其他键保持原样', { skip: !hasPwsh() }, () => {
  const { file } = tmpProfile(BASE.join('\n'));
  const dir = os.tmpdir();
  const p = dir.endsWith('\\') ? dir : `${dir}\\`;
  const r = run(file, ['-Path', p]);
  assert.equal(r.status, 0, r.out);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /allowlist:\n\s+- '/);
  assert.ok(text.includes(p), `missing path ${p}`);
  assert.match(text, /maintenanceWriteEnabled: true/);
  assert.match(text, /- id: other-plugin/);
  const baks = fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.bak-exec-'));
  assert.equal(baks.length, 1);
});

test('enable-exec-allowlist：保留已有条目并去重（大小写不敏感）', { skip: !hasPwsh() }, () => {
  const body = BASE.map((l) => (l === '        allowlist:' ? "        allowlist:\n          - 'C:\\Windows\\'" : l)).join('\n');
  const { file } = tmpProfile(body);
  const r = run(file, ['-Path', 'c:\\WINDOWS\\']);
  assert.equal(r.status, 0, r.out);
  const text = fs.readFileSync(file, 'utf8');
  const hits = text.match(/-\s+'C:\\Windows\\'/gi) || [];
  assert.equal(hits.length, 1, `expected 1 entry, got ${hits.length}`);
});

test('enable-exec-allowlist：没有 team 块时不动文件', { skip: !hasPwsh() }, () => {
  const { file } = tmpProfile('- id: other-plugin\n  config:\n    x: 1\n');
  const before = fs.readFileSync(file, 'utf8');
  const r = run(file, ['-Path', `${os.tmpdir()}\\`]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /no "- id: team"/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('enable-exec-allowlist：-DryRun 不写盘', { skip: !hasPwsh() }, () => {
  const { file } = tmpProfile(BASE.join('\n'));
  const before = fs.readFileSync(file, 'utf8');
  const r = run(file, ['-Path', `${os.tmpdir()}\\`, '-DryRun']);
  assert.equal(r.status, 0, r.out);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('enable-exec-allowlist：相对路径直接拒绝（fail-closed）', { skip: !hasPwsh() }, () => {
  const { file } = tmpProfile(BASE.join('\n'));
  const r = run(file, ['-Path', 'relative\\dir\\']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /not absolute/);
});

test('enable-exec-allowlist：缺 worker.execCwdRoot 时补默认值（否则 exec 通道 cwd-root-unset）', { skip: !hasPwsh() }, () => {
  const { file } = tmpProfile(BASE.join('\n'));
  const r = run(file, ['-Path', `${os.tmpdir()}\\`]);
  assert.equal(r.status, 0, r.out);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^ {10}execCwdRoot: '[^']*Documents'$/m);
  assert.match(r.out, /execCwdRoot=added/);
});

test('enable-exec-allowlist：已有 execCwdRoot 原样保留、不重复插入', { skip: !hasPwsh() }, () => {
  const body = BASE.map((l) => (l === '          agentEnabled: true'
    ? "          agentEnabled: true\n          execCwdRoot: 'D:\\work'"
    : l)).join('\n');
  const { file } = tmpProfile(body);
  const r = run(file, ['-Path', `${os.tmpdir()}\\`]);
  assert.equal(r.status, 0, r.out);
  const text = fs.readFileSync(file, 'utf8');
  const hits = text.match(/execCwdRoot:/g) || [];
  assert.equal(hits.length, 1, `expected 1 execCwdRoot, got ${hits.length}`);
  assert.match(text, /execCwdRoot: 'D:\\work'/);
  assert.match(r.out, /execCwdRoot=existing/);
});

test('enable-exec-allowlist：4 空格缩进的 patch 不被写坏（外审 R-04）', { skip: !hasPwsh() }, (t) => {
  const body = [
    '- insert:',
    '    - id: team',
    "      name: '@wfcj/dsh-job-board'",
    '      config:',
    "          boardUrl: 'http://192.0.2.40:8965'",
    "          machine: 'worker-1'",
    '          allowlist:',
    '          worker:',
    '              agentEnabled: true',
  ].join('\n');
  const { file } = tmpProfile(body);
  const p = `${os.tmpdir()}\\`;
  const r = run(file, ['-Path', p]);
  assert.equal(r.status, 0, r.out);
  const text = fs.readFileSync(file, 'utf8');
  try {
    parseYamlWithPython(text); // 写坏的 YAML 必须在这里就炸
  } catch (err) {
    if (isPythonUnavailable(err)) {
      t.skip('环境缺少 Python/PyYAML，跳过 YAML 真解析校验');
      return;
    }
    throw err; // YAML 非法等其它错误照常抛出，绝不吞成 skip
  }
  // config 子键在 10，allowlist 条目必须在 14（不是旧实现的 +2）
  assert.match(text, /^ {10}allowlist:$/m);
  assert.match(text, /^ {14}- '/m, 'allowlist 条目应比 config 子键深一级');
  assert.match(text, /^ {14}execCwdRoot: /m, 'execCwdRoot 应落在 worker 子键层');
  assert.ok(!/^ {12}- /m.test(text), '不应出现 12 空格的半级缩进');
});

test('enable-exec-allowlist：YAML 校验失败必须拒写（F-07）', () => {
  const ps = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(ps, /\$yaml -in @\('ok', 'skip', 'skipped'\)/);
  assert.match(ps, /ERR verification failed; not written/);
});

