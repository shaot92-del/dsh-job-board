#!/usr/bin/env node
// 发布门的一部分：
//   1. 运行 `npm pack` 生成真实 tarball 并解包到临时目录；
//   2. 断言解包文件集合 === package.json `files` 白名单展开集合（含 package.json，防漏文件/多文件）；
//      预期集合以 `git ls-files` tracked 文件为准（P0-03），包内出现未跟踪文件即失败；
//   3. 断言 4 个运行时脚本必须留在白名单与包内（probe-caps/probe-workload/probe-stability/stress-test）；
//   4. 断言 test/、docs/audit-*、docs/review/*、docs/maintenance-rules.md、.internal-identifiers.local.json 等禁止进包；
//   5. 用内置凭证规则（secret-patterns.mjs，不可关闭）+ 外部规则（DSH_INTERNAL_IDENTIFIERS 或
//      .internal-identifiers.local.json）扫描解包后全部文本 → 0 命中；
//      发布链路（prepublishOnly / DSH_REQUIRE_INTERNAL_IDENTIFIERS=1 / --require-rules）还要求外部规则非空。
// 用法：node scripts/worker/pack-check.mjs [--require-rules]
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  isReleaseStrictEnv,
  loadIdentifierPatterns,
  scanFilesWithPatterns,
  walkTextFiles,
} from './internal-identifiers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(here, '..', '..');

export const REQUIRED_RUNTIME_SCRIPTS = Object.freeze([
  'scripts/probe-caps.ps1',
  'scripts/probe-workload.ps1',
  'scripts/probe-stability.ps1',
  'scripts/stress-test.ps1',
]);

export const REQUIRED_PACK_FILES = Object.freeze([
  'package.json',
  'lib/index.js',
  'lib/client.js',
  'lib/worker/index.js',
  'lib/worker/version.js',
  'lib/worker/agent-gate.js',
  'lib/worker/agent-approval.js',
  'lib/worker/agent-budget.js',
  'lib/worker/agent-runner.js',
  'lib/worker/maint-verbs.js',
  'lib/worker/tar.js',
  'cordis.patch.yml',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'LICENSE.worker',
  'docs/operator-playbook.md',
  'assets/pet.png',
  'assets/icon-180.png',
  'tools/board_server.py',
  'scripts/maint-ticket.mjs',
  'scripts/maint-ticket.cmd',
  'scripts/enable-maint-write.ps1',
  'scripts/enable-maint-write.cmd',
  'scripts/remove-old-package.ps1',
  'scripts/install-board.ps1',
  'scripts/set-team-config.ps1',
  ...REQUIRED_RUNTIME_SCRIPTS,
  'scripts/deploy/restart-dsh-once.ps1',
  'scripts/deploy/restart-dsh-helper.ps1',
  'scripts/deploy/upgrade-worker.ps1',
  'scripts/deploy/install-agent-worker.ps1',
  'scripts/deploy/patch-config.ps1',
  'scripts/deploy/enable-agent-dispatch.ps1',
  'scripts/deploy/enable-exec-allowlist.ps1',
  'scripts/deploy/enable-exec-allowlist.cmd',
  'scripts/deploy/arm-rescue.ps1',
  'scripts/deploy/rescue-start-helper.ps1',
  'scripts/deploy/restart-guard.ps1',
]);

export function isForbiddenPackPath(relPath) {
  const p = String(relPath || '').split(path.sep).join('/');
  return (
    /(^|\/)(_runtime\.log|state\.json|install-manifest\.json|secrets?\.(json|txt)|tokens?\.(json|txt))$/i.test(p) ||
    /(^|\/)\.env(?:[.\w-]*)?$/i.test(p) ||
    /\.(tgz|orig|bak|log|tmp|swp)(?:[._-][^/]*)?$/i.test(p) ||
    /^test\//.test(p) ||
    /^scripts\/worker\//.test(p) ||
    /(^|\/)[^/]*smoke[^/]*$/i.test(p) ||
    /^docs\/(audit-|review\/|maintenance-rules\.md|review-response\.md)/.test(p) ||
    /(^|\/)\.internal-identifiers\.local\.json$/.test(p)
  );
}

/**
 * 读取 git 跟踪文件集合（含已暂存文件；路径统一为 `/` 分隔）。
 * P0-03：发布白名单的「预期文件集合」必须以 tracked 文件为准，git 不可用时直接失败。
 */
export function listGitTrackedFiles(root) {
  let out;
  try {
    out = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(
      `无法读取 git tracked 文件集合（pack-check 要求白名单以 git 跟踪文件为准，git 不可用时拒绝放行）：${(err && err.message) || err}`,
    );
  }
  return new Set(
    out
      .split('\0')
      .filter(Boolean)
      .map((rel) => rel.split(path.sep).join('/')),
  );
}

function walkAllFiles(dir, relative = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkAllFiles(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * 展开 package.json 的 files 白名单（加 package.json 自身）为相对文件路径集合。
 *
 * P0-03：展开结果必须与 `git ls-files` 交集 —— 只有 tracked 文件才是「预期文件」。
 * 未跟踪的 lib/*.orig / lib/*.log / lib/zzz-*.js 等即使能被 npm pack 收进包，
 * 也不会进入预期集合，从而在 verifyUnpackedTarball 里以「未跟踪文件」失败。
 *
 * @param {string} root
 * @param {{ files?: string[] }} pkg
 * @param {Set<string>|null} trackedFiles 由 listGitTrackedFiles 得到；为 null 时现场读取（git 不可用则抛错）
 */
export function expandAllowlistFiles(root, pkg, trackedFiles = null) {
  const tracked = trackedFiles || listGitTrackedFiles(root);
  const expected = new Set(['package.json']);
  for (const entry of pkg.files || []) {
    const cleaned = String(entry).replace(/\\/g, '/').replace(/\/+$/, '');
    if (!cleaned) continue;
    const full = path.join(root, cleaned);
    if (!fs.existsSync(full)) continue;
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      for (const rel of walkAllFiles(full, cleaned)) {
        // 目录级白名单（如 lib/）同样以 tracked 文件为准，防止未跟踪/忽略文件成为「预期」
        if (tracked.has(rel)) expected.add(rel);
      }
    } else if (st.isFile()) {
      if (tracked.has(cleaned)) expected.add(cleaned);
    }
  }
  return [...expected].sort();
}

/**
 * 校验已解包的 package 目录：
 * - 白名单精确集合比对（expectedFiles 可选，传了则严格相等）；
 * - 必填文件与 4 个运行时脚本存在；
 * - 禁止路径不存在；
 * - 传入 trackedFiles 时，包内任何未跟踪文件都视为失败；
 * - 若传入 patterns，全文本扫描 0 命中。
 */
export function verifyUnpackedTarball({
  packageDir,
  pkg,
  expectedFiles = null,
  patterns = null,
  trackedFiles = null,
}) {
  const problems = [];
  const actualFiles = walkAllFiles(packageDir).sort();
  const actualSet = new Set(actualFiles);

  if (pkg && Array.isArray(pkg.files)) {
    for (const script of REQUIRED_RUNTIME_SCRIPTS) {
      if (!pkg.files.includes(script)) {
        problems.push(`package.json files 缺少运行时脚本：${script}`);
      }
    }
  }

  for (const r of REQUIRED_PACK_FILES) {
    if (!actualSet.has(r)) problems.push(`包内缺文件：${r}`);
  }

  const forbidden = actualFiles.filter(isForbiddenPackPath);
  if (forbidden.length) {
    problems.push(`不应进包：${forbidden.join(', ')}`);
  }

  if (trackedFiles instanceof Set) {
    const untracked = actualFiles.filter((f) => !trackedFiles.has(f));
    if (untracked.length) {
      problems.push(`包内出现未被 git 跟踪的文件：${untracked.join(', ')}`);
    }
  }

  if (Array.isArray(expectedFiles)) {
    const expectedSet = new Set(expectedFiles);
    const missing = expectedFiles.filter((f) => !actualSet.has(f));
    const extra = actualFiles.filter((f) => !expectedSet.has(f));
    if (missing.length) problems.push(`白名单缺失：${missing.join(', ')}`);
    if (extra.length) problems.push(`白名单之外多余文件：${extra.join(', ')}`);
  }

  let scanHits = [];
  if (patterns && patterns.length > 0) {
    const textFiles = walkTextFiles(packageDir);
    scanHits = scanFilesWithPatterns(textFiles, patterns);
    if (scanHits.length) {
      problems.push(`tarball 内部标识命中（${scanHits.length} 处）：${scanHits.slice(0, 20).join('; ')}`);
    }
  }

  return { ok: problems.length === 0, actualFiles, scanHits, problems };
}

export function runPackCheck({
  root = DEFAULT_ROOT,
  env = process.env,
  requireRules = isReleaseStrictEnv(env),
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const patterns = loadIdentifierPatterns({ root, env, requireRules });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pack-check-'));
  try {
    let raw = '';
    try {
      raw = execSync(`npm pack --pack-destination "${tmpDir}" --json`, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      throw new Error(`npm pack 失败：${(err && err.message) || err}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`pack --json 输出不是 JSON：${(err && err.message) || err}`);
    }

    const info = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!info || !info.filename) {
      throw new Error('pack --json 返回空或缺少 filename');
    }

    const problems = [];
    if (info.name !== pkg.name) problems.push(`name=${info.name} != ${pkg.name}`);
    if (info.version !== pkg.version) problems.push(`version=${info.version} != ${pkg.version}`);

    const tgzPath = path.join(tmpDir, info.filename);
    const unpackDir = path.join(tmpDir, 'unpacked');
    fs.mkdirSync(unpackDir, { recursive: true });
    execFileSync('tar', ['-xzf', tgzPath, '-C', unpackDir], { stdio: 'pipe' });

    const packageDir = path.join(unpackDir, 'package');
    if (!fs.existsSync(packageDir)) {
      throw new Error(`解包后缺少 package/ 目录：${tgzPath}`);
    }

    // P0-03：预期文件集合 = 磁盘白名单展开 ∩ git tracked；包内任何未跟踪文件都失败。
    const trackedFiles = listGitTrackedFiles(root);
    const expectedFiles = expandAllowlistFiles(root, pkg, trackedFiles);
    const verified = verifyUnpackedTarball({
      packageDir,
      pkg,
      expectedFiles,
      patterns,
      trackedFiles,
    });
    problems.push(...verified.problems);

    return {
      ok: problems.length === 0,
      info,
      fileCount: verified.actualFiles.length,
      scanned: Array.isArray(patterns) && patterns.length > 0,
      trackedCount: trackedFiles.size,
      problems,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore temp cleanup error */
    }
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  const requireRules = args.has('--require-rules') || isReleaseStrictEnv(process.env);
  let res;
  try {
    res = runPackCheck({ root: DEFAULT_ROOT, env: process.env, requireRules });
  } catch (err) {
    console.error(`pack-check: FAIL — ${(err && err.message) || err}`);
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`pack-check: FAIL — ${res.problems.join('；')}`);
    process.exit(1);
  }
  const scanNote = res.scanned
    ? '，解包全文本扫描 0 命中（含内置凭证规则）'
    : '（WARN：规则集为空，解包标识扫描未执行）';
  console.log(
    `pack-check: PASS — ${res.info.name}@${res.info.version}，${res.fileCount} 文件 / ${res.info.size} B（unpacked ${res.info.unpackedSize} B）${scanNote}`,
  );
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main();
}
