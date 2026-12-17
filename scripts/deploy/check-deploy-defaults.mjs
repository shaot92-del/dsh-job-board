#!/usr/bin/env node
// 分发/部署脚本自检（v2.8.0，v2.10.1 P2-3 三态 fail-closed 加固）。
//
// 为什么需要它：`scripts/deploy/*.ps1` 不在 npm 包与单测覆盖里，历史上反复出三类事故：
//   ① 默认包写死成某个旧版本（`upgrade-worker.ps1:32` 曾硬编码 2.7.19 / 2.7.14），
//      目录里放了新包也永远装旧版 —— 语法合法、gate 全绿，但行为是错的；
//   ② `.cmd` 被写成 LF 或非 ASCII（cmd.exe 会拆行，双击一闪就没）；
//   ③ share 上的副本与仓库分叉（328 行 vs 332 行，少了 2.8.0 的加固）。
// 本脚本把这三类都变成 gate 失败，而不是靠人记。
//
// 用法：node scripts/deploy/check-deploy-defaults.mjs [--require-share] [--allow-share-skip]
// 环境变量：
//   DSH_SHARE_DIR         指定 share 目录；未设置时默认 fail-closed（exit 1）。
//   DSH_ALLOW_SHARE_SKIP=1 显式豁免无共享盘环境（CI/开发机，输出 INCOMPLETE — share: SKIPPED）。
//   DSH_REQUIRE_SHARE=1   严格模式（等同 --require-share，优先于 DSH_ALLOW_SHARE_SKIP）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const DEFAULT_SHARE = '';
export const MIRRORED_SCRIPTS = Object.freeze(['upgrade-worker.ps1', 'install-agent-worker.ps1', 'patch-config.ps1', 'enable-exec-allowlist.ps1',
  'set-agent-default.ps1', 'rescue-start-helper.ps1', 'arm-rescue.ps1', 'restart-guard.ps1',
  'enable-agent-dispatch.ps1', 'fix-allowlist.ps1', 'repair-team-block.ps1', 'fix-worker-1-after-boot.ps1', 'rollback-worker-1.ps1']);
export const RESTART_SCRIPTS = Object.freeze(['restart-dsh-once.ps1', 'restart-dsh-helper.ps1']);

const PACKAGE_RE = () => /wfcj-dsh-job-board-\d+\.\d+\.\d+\.(?:tgz|zip)/g;

/** 去掉 PowerShell 行注释（引号内的 # 不算注释）。 */
export function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inSingle) {
      if (ch === "'") {
        if (line[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '`') {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '#') return line.slice(0, i);
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
  }
  return line;
}

/** 找 ps1 里「硬编码包名」的行（块注释与行注释都跳过）。 */
export function hardcodedPackageHits(text) {
  const hits = [];
  const withoutBlocks = String(text).replace(/<#[\s\S]*?#>/g, (block) => block.replace(/[^\n]/g, ''));
  withoutBlocks.split('\n').forEach((raw, index) => {
    const code = stripComment(raw);
    const match = PACKAGE_RE().exec(code);
    if (match) hits.push({ line: index + 1, match: match[0], text: raw.trim() });
  });
  return hits;
}

/** .cmd 字节级检查：必须 CRLF、必须纯 ASCII。 */
export function cmdByteProblems(buf) {
  const problems = [];
  let crlf = 0;
  let bareLf = 0;
  let nonAscii = 0;
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i];
    if (byte === 10) {
      if (i > 0 && buf[i - 1] === 13) crlf++;
      else bareLf++;
    }
    if (byte > 127) nonAscii++;
  }
  if (bareLf > 0) problems.push(`含 ${bareLf} 个 bare-LF 换行（.cmd 必须 CRLF）`);
  if (nonAscii > 0) problems.push(`含 ${nonAscii} 个非 ASCII 字节（.cmd 必须纯 ASCII）`);
  if (buf.length > 0 && crlf === 0 && bareLf === 0) problems.push('没有 CRLF 换行（.cmd 必须 CRLF）');
  return problems;
}

/** 提取 cmd 里 `-File "....ps1"` 的引用（含 %VAR% 形式）。 */
export function cmdScriptReferences(text) {
  const refs = [];
  const re = /-File\s+"?([^"\r\n]+?\.ps1)"?/gi;
  let match;
  while ((match = re.exec(String(text))) !== null) refs.push(match[1].trim());
  return refs;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function versionOf(name) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(name);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersion(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function baseName(value) {
  let out = String(value).trim().replace(/^["']|["']$/g, '');
  out = out.replace(/^%[^%]*%/g, '');
  out = out.replace(/^\$[A-Za-z_][\w]*[\\/]/g, '');
  return out.replace(/.*[\\/]/g, '');
}

/** 检查仓库 scripts/deploy：ps1 不许硬编码包名；cmd 必须 CRLF+ASCII 且引用存在的脚本。 */
export function checkDeployDir(dir) {
  const errors = [];
  const warnings = [];
  if (!fs.existsSync(dir)) return { status: 'fail', errors: [`deploy 目录不存在：${dir}`], warnings };
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const lower = name.toLowerCase();
    if (lower.endsWith('.ps1')) {
      const text = fs.readFileSync(full, 'utf8');
      for (const hit of hardcodedPackageHits(text)) {
        errors.push(`${name}:${hit.line} 硬编码包名 ${hit.match}（应扫描同目录按版本取最新）`);
      }
    } else if (lower.endsWith('.cmd')) {
      const buf = fs.readFileSync(full);
      for (const problem of cmdByteProblems(buf)) errors.push(`${name}: ${problem}`);
      const text = buf.toString('latin1');
      for (const ref of cmdScriptReferences(text)) {
        if (ref.includes('%')) continue;
        if (!fs.existsSync(path.resolve(dir, ref))) errors.push(`${name}: 引用不存在的脚本 ${ref}`);
      }
    }
  }
  return { status: errors.length ? 'fail' : 'pass', errors, warnings };
}

/** 检查 share：三态返回 status='pass'|'fail'|'skip' 与 skipped 标志，保持 errors/warnings/notes 兼容。 */
export function checkShare(shareDir, repoRoot = REPO_ROOT) {
  const errors = [];
  const warnings = [];
  const notes = [];
  if (!String(shareDir || '').trim()) {
    notes.push('SKIP DSH_SHARE_DIR 未设置（未做 share 镜像检查；发布前请带 env 复跑）');
    return { status: 'skip', skipped: true, errors, warnings, notes };
  }
  if (!fs.existsSync(shareDir)) {
    errors.push('DSH_SHARE_DIR 指定的共享目录不存在');
    return { status: 'fail', skipped: false, errors, warnings, notes };
  }
  for (const name of MIRRORED_SCRIPTS) {
    const inShare = path.join(shareDir, name);
    const inRepo = path.join(repoRoot, 'scripts', 'deploy', name);
    if (!fs.existsSync(inShare)) {
      errors.push(`share 缺少脚本：${name}`);
      continue;
    }
    if (!fs.existsSync(inRepo)) {
      errors.push(`仓库缺少脚本：scripts/deploy/${name}`);
      continue;
    }
    const ha = sha256(inShare);
    const hb = sha256(inRepo);
    if (ha !== hb) {
      errors.push(`share 与仓库不一致：${name}（${ha.slice(0, 12)} vs ${hb.slice(0, 12)}）；先同步再发布`);
    }
  }
  for (const name of RESTART_SCRIPTS) {
    const inShare = path.join(shareDir, name);
    const inRepo = path.join(repoRoot, 'scripts', 'deploy', name);
    if (!fs.existsSync(inShare)) errors.push(`share 缺少重启器：${name}（worker-1 装完将无法自动拉起 DSH）`);
    if (!fs.existsSync(inRepo)) errors.push(`仓库缺少重启器：scripts/deploy/${name}`);
    if (fs.existsSync(inShare) && fs.existsSync(inRepo) && sha256(inShare) !== sha256(inRepo)) {
      warnings.push(`share 与仓库不一致：${name}（重启器漂移，建议同步）`);
    }
  }
  const upWorker = path.join(shareDir, 'upgrade-worker.ps1');
  if (fs.existsSync(upWorker)) {
    const txt = fs.readFileSync(upWorker, 'utf8');
    if (!/restart-dsh-once\.ps1/.test(txt)) {
      errors.push('share 的 upgrade-worker.ps1 未引用 restart-dsh-once.ps1 —— 装完不会自动重启 DSH');
    }
    if (/jb-restart-/.test(txt)) {
      errors.push('share 的 upgrade-worker.ps1 仍会生成内联重启助手（会随 DSH 被杀）');
    }
  }
  const tgzFiles = fs
    .readdirSync(shareDir)
    .filter((name) => /^wfcj-dsh-job-board-\d+\.\d+\.\d+\.(tgz|zip)$/i.test(name))
    .map((name) => ({ name, version: versionOf(name) }))
    .sort((a, b) => compareVersion(b.version, a.version));
  const newest = tgzFiles[0] || null;
  const prepCmds = fs.readdirSync(shareDir).filter((name) => /^prep-upgrade-.*\.cmd$/i.test(name));
  if (!prepCmds.length) warnings.push('share 里没有 prep-upgrade-*.cmd（一键升级脚本缺失）');
  for (const name of prepCmds) {
    const text = fs.readFileSync(path.join(shareDir, name), 'utf8');
    const ps1 = /set\s+"?PS1=([^\r\n"]+)/i.exec(text);
    const tgz = /set\s+"?TGZ=([^\r\n"]+)/i.exec(text);
    if (!ps1) errors.push(`${name}: 缺少 set PS1=...（无法自证调用哪个脚本）`);
    if (!tgz) errors.push(`${name}: 缺少 set TGZ=...（无法自证安装哪个包）`);
    const ps1Base = ps1 ? baseName(ps1[1]) : '';
    const tgzBase = tgz ? baseName(tgz[1]) : '';
    if (ps1Base && !fs.existsSync(path.join(shareDir, ps1Base))) {
      errors.push(`${name}: PS1 指向不存在的文件 ${ps1Base}`);
    }
    if (tgzBase) {
      if (!fs.existsSync(path.join(shareDir, tgzBase))) {
        errors.push(`${name}: TGZ 指向不存在的文件 ${tgzBase}`);
      } else if (newest && tgzBase !== newest.name) {
        warnings.push(`${name}: 装的是 ${tgzBase}，目录里最新是 ${newest.name}（确认是否故意）`);
      }
    }
    for (const ref of cmdScriptReferences(text)) {
      if (/%PS1%/i.test(ref)) continue;
      if (ps1Base && baseName(ref).toLowerCase() !== ps1Base.toLowerCase()) {
        errors.push(`${name}: 调用 ${ref} 与 echo 的 PS1（${ps1Base}）不一致`);
      }
    }
  }
  return { status: errors.length ? 'fail' : 'pass', skipped: false, errors, warnings, notes };
}

export function main(argv = process.argv.slice(2), env = process.env, repoRoot = REPO_ROOT) {
  const args = new Set(argv || []);
  const e = env || {};
  const requireShare =
    args.has('--require-share') ||
    String(e.DSH_REQUIRE_SHARE || '').trim() === '1' ||
    String(e.npm_lifecycle_event || '').trim() === 'prepublishOnly';
  const allowSkipFlag = args.has('--allow-share-skip');
  const allowSkipEnv = String(e.DSH_ALLOW_SHARE_SKIP || '').trim() === '1';
  const allowSkip = allowSkipFlag || allowSkipEnv;

  const deploy = checkDeployDir(path.join(repoRoot, 'scripts', 'deploy'));
  const share = checkShare(e.DSH_SHARE_DIR || DEFAULT_SHARE, repoRoot);
  const errors = [...deploy.errors, ...share.errors];
  const warnings = [...deploy.warnings, ...share.warnings];
  for (const note of share.notes) console.log(`check-deploy-defaults: ${note}`);
  for (const warning of warnings) console.log(`  WARN ${warning}`);

  if (errors.length) {
    console.log(`check-deploy-defaults: FAILED（${errors.length}）`);
    for (const error of errors) console.log(`  FAIL ${error}`);
    return 1;
  }

  if (share.status === 'skip') {
    if (requireShare) {
      const conflict = allowSkip ? '（严格模式优先，已拒绝 DSH_ALLOW_SHARE_SKIP/--allow-share-skip 豁免）' : '';
      console.log(`check-deploy-defaults: FAILED — DSH_SHARE_DIR 未设置；严格模式（--require-share）禁止跳过 share 镜像检查${conflict}`);
      return 1;
    }
    if (!allowSkip) {
      console.log('check-deploy-defaults: FAILED — DSH_SHARE_DIR 未设置；share 镜像检查不可跳过（开发/CI 环境如确无共享盘，请显式设置 DSH_ALLOW_SHARE_SKIP=1 或传 --allow-share-skip 记录豁免）');
      return 1;
    }
    const via = allowSkipFlag ? '--allow-share-skip' : 'DSH_ALLOW_SHARE_SKIP=1';
    console.log(`check-deploy-defaults: INCOMPLETE — share: SKIPPED（豁免：${via}，本次未校验共享盘镜像）`);
    return 0;
  }

  console.log('check-deploy-defaults: PASSED — share: PASS');
  return 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
