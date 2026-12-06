#!/usr/bin/env node
// 发布审计机械门禁（v2.8.26，防「先发后补」）：
//   1. 读 package.json 版本 X.Y.Z，要求 docs/audit-X.Y.Z/summary.md 存在；
//   2. 读 docs/audit-X.Y.Z/counterproof/summary.json，要求 verdict === 'PASS'；
//   3. 扫描 summary.md 的 D 矩阵表：不允许出现 UNKNOWN；BLOCKED 行必须在备注/说明列写明原因；
//   4. 允许 DSH_SKIP_RELEASE_AUDIT=1 跳过（仅限本地预演，CI/正式发布禁用），跳过时打醒目 warn。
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

export function checkReleaseAudit(root) {
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const ver = String(pkg.version || '').trim();
  const auditDir = path.join(root, 'docs', `audit-${ver}`);
  const summaryMdPath = path.join(auditDir, 'summary.md');
  const counterproofPath = path.join(auditDir, 'counterproof', 'summary.json');

  const errors = [];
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

  return { ok: errors.length === 0, version: ver, errors };
}

function main() {
  if (process.env.DSH_SKIP_RELEASE_AUDIT === '1') {
    process.stderr.write(
      '[WARN] DSH_SKIP_RELEASE_AUDIT=1：已跳过发布审计留档门禁（仅限本地预演，CI / 正式发布禁用）！\n',
    );
    return 0;
  }
  const { root } = parseArgs(process.argv.slice(2));
  const res = checkReleaseAudit(root);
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
