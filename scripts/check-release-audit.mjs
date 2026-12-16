#!/usr/bin/env node
// 发布审计机械门禁（v2.8.26，防「先发后补」）：
//   1. 读 package.json 版本 X.Y.Z，要求 docs/audit-X.Y.Z/summary.md 存在；
//   2. 读 docs/audit-X.Y.Z/counterproof/summary.json，要求 verdict === 'PASS'；
//   3. 扫描 summary.md 的 D 矩阵表：不允许出现 UNKNOWN；BLOCKED 行必须在备注/说明列写明原因；
//   4. DSH_SKIP_RELEASE_AUDIT=1 跳过受硬拦截：仅当显式 DSH_SKIP_RELEASE_AUDIT_ALLOW=1（或 CI 环境）
//      时才允许跳过，否则报错退出，防止正式 publish 静默跳闸；
//   5. 读取 counterproof/summary.json 的 freshly_executed / carried_over（若存在）；若「全部 D 行沿用、
//      本版本无真机复跑」，打印醒目 WARN（不改退出码，避免误伤），提示需真机复跑 D3/D8。
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

function parseArgs(argv) {
  let root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) {
      root = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { root };
}

function splitMdRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function hasSubstantiveReason(text) {
  const cleaned = String(text || '')
    .replace(/\*\*/g, '')
    .replace(/\bBLOCKED\b/gi, '')
    .replace(/记录为|记为|否|是/g, '')
    .replace(/[\s\-—–|：:（）()，,。.；;「」"'`]/g, '');
  return cleaned.length >= 2;
}

/**
 * 是否运行于 CI 环境（用于 DSH_SKIP_RELEASE_AUDIT 的硬拦截放行判断）。
 * 显式非空且不为 '0' / 'false' 视为真。
 */
function isCiEnvironment() {
  const truthy = (v) => typeof v === 'string' && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
  return (
    truthy(process.env.CI) ||
    truthy(process.env.CONTINUOUS_INTEGRATION) ||
    truthy(process.env.GITHUB_ACTIONS) ||
    truthy(process.env.GITLAB_CI) ||
    truthy(process.env.JENKINS_URL) ||
    truthy(process.env.TF_BUILD) ||
    truthy(process.env.BUILD_BUILDID) ||
    truthy(process.env.CODEBUILD_BUILD_ID)
  );
}

/**
 * 把字段值解析为计数：数组取长度、有限数字原样返回；
 * 其余（字符串/布尔/对象/null 等）无法机械判定，返回 null 表示「未知」。
 */
function toCount(v) {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return null; // 非数字且非数组 ⇒ 未知
}

/** 将「未知」字段值渲染成可读描述，便于 WARN 里指出到底收到了什么。 */
function describeCountValue(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return `字符串 ${JSON.stringify(v)}`;
  try {
    return `${typeof v} ${JSON.stringify(v)}`;
  } catch {
    return typeof v;
  }
}

/**
 * 从 counterproof/summary.json 解析 freshly_executed / carried_over（字段可能是数组或计数）。
 * 返回「全部 D 行沿用 / 无本版本真机复跑」的告警文本；不需要告警时返回 null。
 *
 * 健壮性（P3）：字段存在但既不是数字也不是数组时，不静默当作「有复跑」而抑制告警，
 * 而是按「未知」处理并显式 WARN（不影响正常数字/数组路径，也不改退出码）。
 */
function carryOverWarning(cp) {
  const has = (k) => Object.prototype.hasOwnProperty.call(cp, k);
  if (!has('freshly_executed') && !has('carried_over')) return null; // 无相关字段，跳过

  const freshProvided = has('freshly_executed');
  const carriedProvided = has('carried_over');
  // 缺 freshly_executed 但给了 carried_over ⇒ 视为 0 次本版本新执行
  const fresh = freshProvided ? toCount(cp.freshly_executed) : 0;
  const carried = carriedProvided ? toCount(cp.carried_over) : null;

  // 字段存在却无法解析为计数：按「未知」处理并 WARN，绝不静默抑制「全部沿用」告警。
  const unknown = [];
  if (freshProvided && fresh === null) {
    unknown.push(`freshly_executed=${describeCountValue(cp.freshly_executed)}`);
  }
  if (carriedProvided && carried === null) {
    unknown.push(`carried_over=${describeCountValue(cp.carried_over)}`);
  }
  if (unknown.length > 0) {
    return (
      `counterproof/summary.json 的字段无法解析为计数（应为数字计数或结果数组）：${unknown.join('、')}。` +
      ' 无法机械判定本版本是否有真机复跑，正式上架前请修正为数字计数或结果数组后重新审计。'
    );
  }

  if (fresh !== 0) return null; // 本版本有真机复跑，不告警

  const carriedTxt = carried === null ? '（未提供 carried_over 计数）' : `${carried} 条（全部 D 行沿用旧版本留档）`;
  return (
    `counterproof/summary.json 显示本版本无真机复跑：freshly_executed=0、carried_over=${carriedTxt}。` +
    ' D1–D8 为沿用、未在当前版本真机复跑；正式上架前请在本机 / worker-1 真机复跑 D3、D8（必要时全量 D1–D8），' +
    '并把结果写回 counterproof 后再判定对外 PASS。'
  );
}

export function checkReleaseAudit(root) {
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const ver = String(pkg.version || '').trim();
  const auditDir = path.join(root, 'docs', `audit-${ver}`);
  const summaryMdPath = path.join(auditDir, 'summary.md');
  const counterproofPath = path.join(auditDir, 'counterproof', 'summary.json');

  const errors = [];
  const warnings = [];
  if (!ver) {
    errors.push('package.json 缺少 version 字段');
  }
  if (!fs.existsSync(summaryMdPath)) {
    errors.push(`缺少审计汇总文档：docs/audit-${ver}/summary.md`);
  }
  if (!fs.existsSync(counterproofPath)) {
    errors.push(`缺少反证摘要：docs/audit-${ver}/counterproof/summary.json`);
  } else {
    try {
      const cp = JSON.parse(fs.readFileSync(counterproofPath, 'utf8'));
      if (cp.verdict !== 'PASS') {
        errors.push(`counterproof/summary.json verdict 必须为 'PASS'，实际：${JSON.stringify(cp.verdict)}`);
      }
      const warn = carryOverWarning(cp);
      if (warn) warnings.push(warn);
    } catch (err) {
      errors.push(`counterproof/summary.json 解析失败：${(err && err.message) || err}`);
    }
  }

  if (fs.existsSync(summaryMdPath)) {
    const md = fs.readFileSync(summaryMdPath, 'utf8').replace(/\r\n/g, '\n');
    const lines = md.split('\n');
    let remarkColIdx = -1;
    let dRowCount = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line.startsWith('|')) {
        remarkColIdx = -1;
        continue;
      }
      const cells = splitMdRow(line);
      if (isSeparatorRow(cells)) continue;

      // 识别表头里的「备注」列（若存在）
      const headerRemark = cells.findIndex((c) => /备注/.test(c));
      if (headerRemark >= 0 && !/^D\d/i.test(cells[0] || '')) {
        remarkColIdx = headerRemark;
        continue;
      }

      // D 矩阵行：首列以 D1..D8（含 D2′ 等）开头
      if (/^D\d/i.test(cells[0] || '')) {
        dRowCount += 1;
        const rowJoined = cells.join(' | ');
        if (/\bUNKNOWN\b/i.test(rowJoined)) {
          errors.push(`D 矩阵行「${cells[0]}」包含禁止的 UNKNOWN：${rowJoined}`);
        }
        if (/\bBLOCKED\b/i.test(rowJoined)) {
          const remarkCell = remarkColIdx >= 0 ? (cells[remarkColIdx] || '') : '';
          const lastCell = cells[cells.length - 1] || '';
          const statusCell = cells.length >= 4 ? (cells[3] || '') : '';
          const hasRemark = remarkColIdx >= 0
            ? hasSubstantiveReason(remarkCell)
            : (hasSubstantiveReason(lastCell) || hasSubstantiveReason(statusCell));
          if (!hasRemark) {
            errors.push(`D 矩阵 BLOCKED 行「${cells[0]}」未在备注列写明原因`);
          }
        }
      }
    }

    if (dRowCount === 0) {
      errors.push(`docs/audit-${ver}/summary.md 中未找到 D 矩阵表行（D1..D8）`);
    }
  }

  return { ok: errors.length === 0, version: ver, errors, warnings };
}

function main() {
  if (process.env.DSH_SKIP_RELEASE_AUDIT === '1') {
    const explicitlyAllowed = process.env.DSH_SKIP_RELEASE_AUDIT_ALLOW === '1';
    if (!explicitlyAllowed && !isCiEnvironment()) {
      process.stderr.write(
        '[ERROR] DSH_SKIP_RELEASE_AUDIT=1 被设置，但未显式允许跳过发布审计门禁！\n' +
          '  仅当显式设置 DSH_SKIP_RELEASE_AUDIT_ALLOW=1（或运行于 CI 环境）时才允许跳过。\n' +
          '  这是为了防止正式发布（publish）静默跳过审计留档。若确需本地预演跳过，请同时设置 DSH_SKIP_RELEASE_AUDIT_ALLOW=1。\n',
      );
      return 1;
    }
    process.stderr.write(
      '[WARN] DSH_SKIP_RELEASE_AUDIT=1：已跳过发布审计留档门禁（仅限本地预演 / 受控 CI，正式发布须去掉该开关）！\n',
    );
    return 0;
  }
  const { root } = parseArgs(process.argv.slice(2));
  const res = checkReleaseAudit(root);
  // 告警不改变退出码：只提示「全部沿用 / 无本版本真机复跑」，避免误伤正常留档流程。
  for (const w of res.warnings || []) {
    process.stderr.write(`[WARN] ${w}\n`);
  }
  if (!res.ok) {
    process.stderr.write(
      `发布前缺少 docs/audit-${res.version}/ 审计留档或矩阵未通过；先跑 npm run audit:collect 并补 D 矩阵\n`,
    );
    for (const e of res.errors) {
      process.stderr.write(`  - ${e}\n`);
    }
    return 1;
  }
  process.stdout.write(`[PASS] check-release-audit: docs/audit-${res.version}/ 留档、counterproof=PASS、D 矩阵校验通过\n`);
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  process.exitCode = main();
}
