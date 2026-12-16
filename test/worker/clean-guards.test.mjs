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
    // 1. 未配置规则：普通模式返回 null，发布链路（requireRules=true）必须报错
    assert.equal(loadIdentifierPatterns({ root: dir, env: {}, requireRules: false }), null);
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
  const out = execFileSync('python', ['-c', pyCode, boardPy], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.match(out, /PY_CLEAN_32_OK/);

  // 验证 GP_REMOTE_LOGS 环境变量生效
  const customRoot = path.join(os.tmpdir(), 'custom-remote-logs');
  const out2 = execFileSync(
    'python',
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
