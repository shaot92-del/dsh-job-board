import { PYTHON_EXE } from '../helper/python.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectMachine as hostDetect, machineHostnameMap } from '../../lib/index.js';
import { detectMachine as workerDetect } from '../../lib/worker/config.js';
import {
  isReleaseStrictEnv,
  loadIdentifierPatterns,
  scanFilesWithPatterns,
  walkTextFiles,
} from '../../scripts/worker/internal-identifiers.mjs';
import {
  REQUIRED_PACK_FILES,
  REQUIRED_RUNTIME_SCRIPTS,
  isForbiddenPackPath,
  verifyUnpackedTarball,
} from '../../scripts/worker/pack-check.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-clean-guard-${prefix}-`));
}

test('CLEAN-3.5: 外部规则加载正例/负例与发布链路 fail-closed', () => {
  const dir = makeTmpDir('rules');
  try {
    // 1. 未配置外部规则：普通模式返回内置凭证规则（不可关闭），发布链路（requireRules=true）必须报错
    const builtinOnly = loadIdentifierPatterns({ root: dir, env: {}, requireRules: false });
    assert.ok(Array.isArray(builtinOnly) && builtinOnly.length > 0, '无外部规则时必须返回非空内置凭证规则');
    assert.ok(
      builtinOnly.some((r) => r.name === 'secret-jwt'),
      '内置规则必须包含 secret-patterns.mjs 的凭证规则（如 secret-jwt）',
    );
    assert.throws(
      () => loadIdentifierPatterns({ root: dir, env: {}, requireRules: true }),
      /fail-closed|未配置内部标识扫描规则/,
    );
    assert.equal(isReleaseStrictEnv({ npm_lifecycle_event: 'prepublishOnly' }), true);
    assert.equal(isReleaseStrictEnv({ DSH_REQUIRE_INTERNAL_IDENTIFIERS: '1' }), true);
    assert.equal(isReleaseStrictEnv({}), false);

    // 2. 非法 JSON 必须抛错
    assert.throws(
      () => loadIdentifierPatterns({ root: dir, env: { DSH_INTERNAL_IDENTIFIERS: '{bad-json' } }),
      /合法 JSON/,
    );

    // 3. 正例与负例：临时文件注入触发规则 -> 命中；移除后 -> 0 命中
    const rules = loadIdentifierPatterns({
      root: dir,
      env: {
        DSH_INTERNAL_IDENTIFIERS: JSON.stringify([
          { name: 'synthetic-secret', pattern: 'SYNTH_LEAK_TOKEN_9981' },
        ]),
      },
      requireRules: true,
    });
    const probeFile = path.join(dir, 'sample.txt');
    fs.writeFileSync(probeFile, 'line 1 ok\nline 2 SYNTH_LEAK_TOKEN_9981 here\n', 'utf8');
    const hits = scanFilesWithPatterns([{ full: probeFile, rel: 'sample.txt' }], rules);
    assert.deepEqual(hits, ['sample.txt:2 (synthetic-secret)']);

    fs.writeFileSync(probeFile, 'line 1 ok\nline 2 clean\n', 'utf8');
    const cleanHits = scanFilesWithPatterns([{ full: probeFile, rel: 'sample.txt' }], rules);
    assert.deepEqual(cleanHits, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLEAN-3.5: prepublishOnly 绑定显式 --require-rules 且无规则时 fail-closed', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const prepub = String((pkg.scripts && pkg.scripts.prepublishOnly) || '');
  assert.ok(
    prepub.includes('scripts/worker/check-identifiers.mjs --require-rules'),
    `prepublishOnly 缺少 check-identifiers --require-rules：${prepub}`,
  );
  assert.ok(
    prepub.includes('scripts/worker/pack-check.mjs --require-rules'),
    `prepublishOnly 缺少 pack-check --require-rules：${prepub}`,
  );
  assert.doesNotMatch(
    prepub,
    /^\s*[A-Z_][A-Z0-9_]*=/,
    'prepublishOnly 不得使用 Windows cmd 不兼容的 POSIX 内联环境变量前缀',
  );

  // 实际运行无规则下的发布链路严格入口（跨平台）：必须非 0 退出
  const cleanEnv = { ...process.env };
  delete cleanEnv.DSH_INTERNAL_IDENTIFIERS;
  const noRulesRes = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'worker', 'check-identifiers.mjs'), '--require-rules'],
    { cwd: ROOT, env: cleanEnv, encoding: 'utf8' },
  );
  if (!fs.existsSync(path.join(ROOT, '.internal-identifiers.local.json'))) {
    assert.notEqual(noRulesRes.status, 0, '无外部规则时 check-identifiers --require-rules 必须非 0 退出');
    assert.match(noRulesRes.stdout + noRulesRes.stderr, /fail-closed|未配置内部标识扫描规则/);
  }

  // 有合法外部规则时必须 0 退出
  const withRulesRes = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'worker', 'check-identifiers.mjs'), '--require-rules'],
    {
      cwd: ROOT,
      env: {
        ...cleanEnv,
        DSH_INTERNAL_IDENTIFIERS: JSON.stringify([
          { name: 'synthetic-never-hit', pattern: '(?!x)x' },
        ]),
      },
      encoding: 'utf8',
    },
  );
  assert.equal(withRulesRes.status, 0, withRulesRes.stdout + withRulesRes.stderr);
  assert.match(withRulesRes.stdout, /PASS/);
});

test('CLEAN-3.5: tarball 解包校验能抓出注入标识、禁止路径、多余文件及缺失的 4 个运行时脚本', () => {
  const dir = makeTmpDir('tarball');
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const pkgDir = path.join(dir, 'package');
    fs.mkdirSync(pkgDir, { recursive: true });

    // 构造一个包含全部 REQUIRED_PACK_FILES 的最小解包目录
    for (const rel of REQUIRED_PACK_FILES) {
      const full = path.join(pkgDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'clean placeholder\n', 'utf8');
    }

    const rules = loadIdentifierPatterns({
      root: dir,
      env: {
        DSH_INTERNAL_IDENTIFIERS: JSON.stringify([
          { name: 'injected-marker', pattern: 'INJECTED_TARBALL_MARKER_7741' },
        ]),
      },
      requireRules: true,
    });

    // 基线：完全匹配时应通过
    const expectedFiles = [...REQUIRED_PACK_FILES].sort();
    const okRes = verifyUnpackedTarball({ packageDir: pkgDir, pkg, expectedFiles, patterns: rules });
    assert.equal(okRes.ok, true, okRes.problems.join(' | '));
    assert.equal(walkTextFiles(pkgDir).length > 0, true);

    // 1. 故意注入标识 -> 必须失败并指出文件:行 (规则名)
    fs.writeFileSync(path.join(pkgDir, 'README.md'), 'hello\nINJECTED_TARBALL_MARKER_7741\n', 'utf8');
    const leakRes = verifyUnpackedTarball({ packageDir: pkgDir, pkg, expectedFiles, patterns: rules });
    assert.equal(leakRes.ok, false);
    assert.ok(leakRes.scanHits.includes('README.md:2 (injected-marker)'));
    fs.writeFileSync(path.join(pkgDir, 'README.md'), 'clean placeholder\n', 'utf8');

    // 2. 注入禁止进包路径 -> 必须失败
    for (const badPath of [
      'test/leak.test.mjs',
      'docs/audit-2.9.9/summary.md',
      'docs/review/notes.md',
      'docs/maintenance-rules.md',
      '.internal-identifiers.local.json',
    ]) {
      assert.equal(isForbiddenPackPath(badPath), true, `${badPath} 必须被禁止`);
      const full = path.join(pkgDir, badPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x\n', 'utf8');
      const badRes = verifyUnpackedTarball({ packageDir: pkgDir, pkg, expectedFiles, patterns: rules });
      assert.equal(badRes.ok, false);
      assert.ok(badRes.problems.some((p) => p.includes('不应进包')));
      fs.rmSync(full, { force: true });
    }

    // 3. package.json files 缺少任一运行时脚本 -> 必须失败
    for (const runtimeScript of REQUIRED_RUNTIME_SCRIPTS) {
      const strippedPkg = { ...pkg, files: pkg.files.filter((x) => x !== runtimeScript) };
      const missingRes = verifyUnpackedTarball({ packageDir: pkgDir, pkg: strippedPkg, expectedFiles, patterns: rules });
      assert.equal(missingRes.ok, false);
      assert.ok(missingRes.problems.some((p) => p.includes(runtimeScript)));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLEAN-3.1: detectMachine 不再硬编码特定副机前缀，仅按映射表/DESKTOP-*/小写兜底', () => {
  const emptyMap = machineHostnameMap({});
  for (const sample of ['NODE14-PRO', 'BOX2-LAB', 'WORKER-1-DEV', 'ALPHA-99']) {
    assert.equal(hostDetect(sample, emptyMap), sample.toLowerCase());
    assert.equal(workerDetect({ hostname: sample, env: {} }), sample.toLowerCase());
  }
  assert.equal(hostDetect('DESKTOP-HOSTA', emptyMap), 'host');
  assert.equal(workerDetect({ hostname: 'DESKTOP-HOSTA', env: {} }), 'host');
  assert.equal(hostDetect('DESKTOP2-MAIN', emptyMap), 'host');
  assert.equal(workerDetect({ hostname: 'DESKTOP2-MAIN', env: {} }), 'host');

  // 显式映射表与强制环境变量仍生效
  const mapped = machineHostnameMap({ DSH_MACHINE_HOSTNAMES: JSON.stringify({ 'NODE14-PRO': 'worker-1' }) });
  assert.equal(hostDetect('NODE14-PRO', mapped), 'worker-1');
  assert.equal(workerDetect({ hostname: 'NODE14-PRO', env: { DSH_BOARD_MACHINE: 'worker-1' } }), 'worker-1');
});

test('CLEAN-3.2: board_server.py render_html 动态生成机器表且 RECONCILE_ROOT 由 env 控制', () => {
  const pyCode = `
import importlib.util, os, sys
os.environ.pop("GP_REMOTE_LOGS", None)
spec = importlib.util.spec_from_file_location("board_server_mod", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

assert mod.RECONCILE_ROOT == "", f"expected empty default RECONCILE_ROOT, got {mod.RECONCILE_ROOT!r}"
assert mod.reconcile_once() == 0

empty_html = mod.render_html({"counts": {}, "machines": {}, "tasks": {}, "events": []})
assert "暂无已上报机器" in empty_html

dyn_html = mod.render_html({
    "counts": {"queued": 1},
    "machines": {
        "worker-beta": {"online": True, "current": "t-1", "last_seen": 100, "note": "ok"},
        "host": {"online": True, "current": "", "last_seen": 100, "note": ""},
        "worker-alpha": {"online": False, "current": "", "last_seen": 0, "note": ""},
    },
    "tasks": {},
    "events": [],
})
assert "worker-alpha" in dyn_html and "worker-beta" in dyn_html and "host" in dyn_html
assert dyn_html.index("<td>host</td>") < dyn_html.index("<td>worker-alpha</td>") < dyn_html.index("<td>worker-beta</td>")
print("PY_CLEAN_32_OK")
`;
  const boardPy = path.join(ROOT, 'tools', 'board_server.py');
  const out = execFileSync(PYTHON_EXE, ['-c', pyCode, boardPy], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.match(out, /PY_CLEAN_32_OK/);

  // 验证 GP_REMOTE_LOGS 环境变量生效
  const customRoot = path.join(os.tmpdir(), 'custom-remote-logs');
  const out2 = execFileSync(
    PYTHON_EXE,
    [
      '-c',
      'import importlib.util, sys; s=importlib.util.spec_from_file_location("m", sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(m.RECONCILE_ROOT)',
      boardPy,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, GP_REMOTE_LOGS: customRoot, PYTHONIOENCODING: 'utf-8' },
    },
  );
  assert.equal(out2.trim(), customRoot);
});

test('CLEAN-3.3: scripts/deploy 诊断目录参数化，无硬编码盘符诊断路径', () => {
  const driveDiagRe = /\b[A-Za-z]:\\_(?:diag|tools)\b/i;
  const ps1Files = [
    'scripts/deploy/arm-rescue.ps1',
    'scripts/deploy/fix-allowlist.ps1',
    'scripts/deploy/repair-team-block.ps1',
    'scripts/deploy/rescue-start-helper.ps1',
  ];
  for (const rel of ps1Files) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(content.includes('DSH_DIAG_DIR'), `${rel} 应支持 $env:DSH_DIAG_DIR`);
    assert.doesNotMatch(content, driveDiagRe, `${rel} 不应硬编码盘符诊断路径`);
  }
  const cmdContent = fs.readFileSync(path.join(ROOT, 'scripts/deploy/fix-allowlist.cmd'), 'utf8');
  assert.doesNotMatch(cmdContent, driveDiagRe, 'fix-allowlist.cmd 不应硬编码盘符诊断路径');
});

test('P1-1: 解码感知扫描命中 JSON/C 转义（\\\\、\\/、\\uXXXX、多层转义），/g 稳定、去重且不回显原值，占位路径不误报', async () => {
  const { scanTextWithPatterns, sanitizeForAudit, formatAuditCommand } = await import(
    '../../scripts/worker/internal-identifiers.mjs'
  );
  const dir = makeTmpDir('p11-decoded');
  try {
    const rules = loadIdentifierPatterns({
      root: dir,
      env: {
        DSH_INTERNAL_IDENTIFIERS: JSON.stringify([
          { name: 'synth-acct-any', pattern: 'Users[\\\\/]ZzTestUser42' },
          { name: 'synth-acct-bs', pattern: 'Users\\\\ZzTestUser42' },
        ]),
      },
      requireRules: true,
    });

    const lines = [
      'C:/Users/ZzTestUser42/AppData/node.exe',
      'C:\\Users\\ZzTestUser42\\AppData\\node.exe',
      JSON.stringify({ cmd: 'C:\\Users\\ZzTestUser42\\AppData\\node.exe scripts/check-text.mjs' }),
      'C:\\/Users\\/ZzTestUser42\\/x',
      '{"cmd":"C:\\u005cUsers\\u005cZzTestUser42\\u005cnode.exe"}',
      'C:\\\\\\\\Users\\\\\\\\ZzTestUser42\\\\\\\\deep.exe',
    ];
    const probe = path.join(dir, 'escaped.jsonl');
    fs.writeFileSync(probe, `${lines.join('\n')}\n`, 'utf8');

    const hits = scanFilesWithPatterns([{ full: probe, rel: 'escaped.jsonl' }], rules);
    // 每行同规则只记 1 次（去重），且输出绝不回显敏感原值
    assert.equal(hits.length, 10);
    assert.equal(hits[0], 'escaped.jsonl:1 (synth-acct-any)');
    assert.ok(hits.includes('escaped.jsonl:3 (synth-acct-any [decoded])'));
    assert.ok(hits.includes('escaped.jsonl:3 (synth-acct-bs [decoded])'));
    assert.ok(hits.includes('escaped.jsonl:4 (synth-acct-any [decoded])'));
    assert.ok(hits.includes('escaped.jsonl:5 (synth-acct-any [decoded])'));
    assert.ok(hits.includes('escaped.jsonl:6 (synth-acct-any [decoded])'));
    for (const h of hits) {
      assert.ok(!h.includes('ZzTestUser42'), `扫描输出不应回显敏感原值：${h}`);
    }

    // 反例：普通占位路径、无关转义、合法 40-hex 均不命中
    const negText = [
      JSON.stringify({ cmd: '%USERPROFILE%\\AppData\\node.exe' }),
      JSON.stringify({ cmd: 'C:\\Users\\Alice\\node.exe' }),
      'commit abcdef0123456789abcdef0123456789abcdef01',
      'escaped \\n \\t \\"ok\\"',
    ].join('\n');
    assert.deepEqual(scanTextWithPatterns(negText, rules, 'clean.jsonl'), []);

    // audit-collect 源头脱敏：home 多形态 + node 逻辑命令归一化
    const fakeHome = 'C:\\Users\\ZzTestUser42';
    const fakeNode = `${fakeHome}\\AppData\\Local\\Programs\\nodejs\\node.exe`;
    assert.equal(
      formatAuditCommand(fakeNode, ['scripts/check-text.mjs'], { home: fakeHome, execPath: fakeNode }),
      'node scripts/check-text.mjs',
    );
    assert.equal(
      sanitizeForAudit(`path=${fakeHome}\\foo and c:/users/zztestuser42/bar`, { home: fakeHome }),
      'path=%USERPROFILE%\\foo and %USERPROFILE%/bar',
    );
    assert.equal(
      sanitizeForAudit(JSON.stringify({ p: `${fakeHome}\\bin` }), { home: fakeHome }),
      '{"p":"%USERPROFILE%\\\\bin"}',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-1/P2-2/P2-3: prepublishOnly 强绑定 --strict、--require-share 与 npm run smoke', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const prepub = String((pkg.scripts && pkg.scripts.prepublishOnly) || '');
  for (const token of [
    'check-identifiers.mjs --require-rules',
    'check-text.mjs --require-git',
    'check-release-audit.mjs --strict',
    'npm run gate',
    'check-deploy-defaults.mjs --require-share',
    'npm run smoke',
    'pack-check.mjs --require-rules',
  ]) {
    assert.ok(prepub.includes(token), `prepublishOnly 缺少 ${token}：${prepub}`);
  }
});

test('P1-1: redactDiffLinesWithPatterns 仅整行脱敏命中 diff 行（含 raw/decoded），保留普通 diff 结构且不削弱其余文件自检', async () => {
  const { redactDiffLinesWithPatterns, scanTextWithPatterns } = await import(
    '../../scripts/worker/internal-identifiers.mjs'
  );
  const dir = makeTmpDir('p11-diff-redact');
  try {
    const rules = loadIdentifierPatterns({
      root: dir,
      env: {
        DSH_INTERNAL_IDENTIFIERS: JSON.stringify([
          { name: 'synth-diag', pattern: 'Q:[\\\\/]_synth_diag' },
          { name: 'synth-user', pattern: 'Users[\\\\/]ZzTestUser42' },
        ]),
      },
      requireRules: true,
    });

    const sampleDiff = [
      'diff --git a/docs/sample.json b/docs/sample.json',
      '@@ -1,4 +1,4 @@',
      ' unchanged context line',
      '-  "normal": "keep-me"',
      '+  "normal": "keep-me-too"',
      '-  "diag": "Q:/_synth_diag/secret-tail"',
      '+  "diag": "<DIAG_ROOT>/clean"',
      '-  "cmd": "C:\\\\Users\\\\ZzTestUser42\\\\AppData\\\\node.exe"',
      '+  "cmd": "%USERPROFILE%\\\\AppData\\\\node.exe"',
    ].join('\n');

    const res = redactDiffLinesWithPatterns(sampleDiff, rules);
    assert.equal(res.redactedCount, 2);
    const outLines = res.text.split('\n');
    // 普通 diff 头、上下文与普通 +/- 行原样保留
    assert.equal(outLines[0], 'diff --git a/docs/sample.json b/docs/sample.json');
    assert.equal(outLines[1], '@@ -1,4 +1,4 @@');
    assert.equal(outLines[3], '-  "normal": "keep-me"');
    assert.equal(outLines[4], '+  "normal": "keep-me-too"');
    // 命中 raw 与 decoded 的行均整行替换（不留尾段残片），保留 diff '-' 前缀
    assert.equal(outLines[5], '-<redacted-diff-line rules=synth-diag>');
    assert.equal(outLines[7], '-<redacted-diff-line rules=synth-user>');
    assert.ok(!res.text.includes('secret-tail'), '整行脱敏不得残留原行尾段');
    assert.ok(!res.text.includes('ZzTestUser42'), '整行脱敏不得残留敏感原值');
    // 脱敏后的 diff 再过解码感知扫描应为 0 命中
    assert.deepEqual(scanTextWithPatterns(res.text, rules, 'scope/changed-paths.diff'), []);

    // 其它未脱敏产物（如 commands.json）命中仍能被自检抓出
    const leakedCmd = JSON.stringify({ command: 'C:\\Users\\ZzTestUser42\\node.exe' });
    const otherHits = scanTextWithPatterns(leakedCmd, rules, 'commands/commands.json');
    assert.deepEqual(otherHits, ['commands/commands.json:1 (synth-user [decoded])']);

    // 无规则严格加载仍 fail-closed
    assert.throws(
      () => loadIdentifierPatterns({ root: dir, env: {}, requireRules: true }),
      /fail-closed|未配置内部标识扫描规则/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-W6-1: audit-collect SCOPE_PATHS 覆盖全部 npm 顶层发布文件且临时 git 仓 CHANGELOG 变更进入 changed-files', async () => {
  const { SCOPE_PATHS, collectScopeChangedFiles } = await import('../../scripts/audit-collect.mjs');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  // 1. SCOPE_PATHS 必须覆盖 package.json files 白名单的全部顶层条目 + 既有目录
  const topLevelPublishEntries = new Set(
    ['package.json', ...(pkg.files || [])].map((entry) => String(entry).replace(/\\/g, '/').split('/')[0]),
  );
  for (const required of [
    ...topLevelPublishEntries,
    'CHANGELOG.md',
    'README.md',
    'LICENSE',
    'lib',
    'scripts',
    'test',
    'tools',
    '.github',
    'docs',
  ]) {
    assert.ok(SCOPE_PATHS.includes(required), `audit-collect SCOPE_PATHS 缺少顶层发布/审计项：${required}`);
  }

  // 2. 真实临时 git 仓库行为验证：修改根 CHANGELOG.md / README.md / LICENSE / cordis.patch.yml 必须进入 changed-files
  const repo = makeTmpDir('audit-scope-git');
  try {
    const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git(['init']);
    git(['config', 'user.email', 'test@example.invalid']);
    git(['config', 'user.name', 'Test Bot']);
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), '## v1.0.0\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'LICENSE'), 'MIT\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'cordis.patch.yml'), 'id: demo\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'lib', 'a.js'), 'export const a = 1;\n', 'utf8');
    git(['add', '.']);
    git(['commit', '-m', 'init']);

    fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), '## v1.0.1\n\n## v1.0.0\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'README.md'), '# demo v2\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'LICENSE'), 'MIT 2026\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'cordis.patch.yml'), 'id: demo-v2\n', 'utf8');
    git(['add', '.']);
    git(['commit', '-m', 'update root publish files']);

    const changed = collectScopeChangedFiles(repo, 'HEAD~1');
    assert.ok(changed.includes('CHANGELOG.md'), `changed-files 漏掉 CHANGELOG.md：${changed.join(', ')}`);
    assert.ok(changed.includes('README.md'), `changed-files 漏掉 README.md：${changed.join(', ')}`);
    assert.ok(changed.includes('LICENSE'), `changed-files 漏掉 LICENSE：${changed.join(', ')}`);
    assert.ok(changed.includes('cordis.patch.yml'), `changed-files 漏掉 cordis.patch.yml：${changed.join(', ')}`);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('GATE-ORDER: gate 与 prepublishOnly 锁定发布审计门后置顺序且 strict 调用唯一', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const gate = String((pkg.scripts && pkg.scripts.gate) || '');
  const prepub = String((pkg.scripts && pkg.scripts.prepublishOnly) || '');
  assert.ok(gate, 'package.json 缺少 scripts.gate');
  assert.ok(prepub, 'package.json 缺少 scripts.prepublishOnly');

  const TEST_CMD = 'npm test';
  const GATE_CMD = 'npm run gate';
  const STRICT_CMD = 'node scripts/check-release-audit.mjs --strict';
  const PACK_CMD = 'node scripts/worker/pack-check.mjs --require-rules';
  const segmentsOf = (script) => script.split('&&').map((seg) => seg.trim()).filter(Boolean);
  const countOccurrences = (haystack, needle) => haystack.split(needle).length - 1;

  // gate：npm test（唯一）在前，check-release-audit --strict（唯一）随后，pack-check --require-rules（唯一）收尾
  const gateSegs = segmentsOf(gate);
  assert.equal(countOccurrences(gate, TEST_CMD), 1, `gate 中 ${TEST_CMD} 必须且只能出现一次：${gate}`);
  assert.equal(countOccurrences(gate, STRICT_CMD), 1, `gate 中 ${STRICT_CMD} 必须且只能出现一次：${gate}`);
  assert.equal(countOccurrences(gate, PACK_CMD), 1, `gate 中 ${PACK_CMD} 必须且只能出现一次：${gate}`);
  const gateTestIdx = gateSegs.indexOf(TEST_CMD);
  const gateStrictIdx = gateSegs.indexOf(STRICT_CMD);
  const gatePackIdx = gateSegs.indexOf(PACK_CMD);
  assert.ok(gateTestIdx >= 0, `gate 缺少独立命令段 ${TEST_CMD}：${gate}`);
  assert.ok(gateStrictIdx >= 0, `gate 缺少独立命令段 ${STRICT_CMD}：${gate}`);
  assert.ok(gatePackIdx >= 0, `gate 缺少独立命令段 ${PACK_CMD}：${gate}`);
  assert.ok(
    gateTestIdx < gateStrictIdx,
    `gate 中发布审计门必须位于 npm test 之后（test=${gateTestIdx}, strict=${gateStrictIdx}）：${gate}`,
  );
  assert.ok(
    gateStrictIdx < gatePackIdx,
    `gate 中发布审计门必须位于 pack-check --require-rules 之前（strict=${gateStrictIdx}, pack=${gatePackIdx}）：${gate}`,
  );
  assert.equal(gatePackIdx, gateSegs.length - 1, `gate 最后一步必须是 ${PACK_CMD}：${gate}`);

  // prepublishOnly：npm run gate（唯一）在前，check-release-audit --strict（唯一）随后
  const prepubSegs = segmentsOf(prepub);
  assert.equal(countOccurrences(prepub, GATE_CMD), 1, `prepublishOnly 中 ${GATE_CMD} 必须且只能出现一次：${prepub}`);
  assert.equal(
    countOccurrences(prepub, STRICT_CMD),
    1,
    `prepublishOnly 中 ${STRICT_CMD} 必须且只能出现一次：${prepub}`,
  );
  const prepubGateIdx = prepubSegs.indexOf(GATE_CMD);
  const prepubStrictIdx = prepubSegs.indexOf(STRICT_CMD);
  assert.ok(prepubGateIdx >= 0, `prepublishOnly 缺少独立命令段 ${GATE_CMD}：${prepub}`);
  assert.ok(prepubStrictIdx >= 0, `prepublishOnly 缺少独立命令段 ${STRICT_CMD}：${prepub}`);
  assert.ok(
    prepubGateIdx < prepubStrictIdx,
    `prepublishOnly 中发布审计门必须位于 npm run gate 之后（gate=${prepubGateIdx}, strict=${prepubStrictIdx}）：${prepub}`,
  );
});
