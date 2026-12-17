#!/usr/bin/env node
// 发布审计机械门禁（v2.8.26，v2.10.1 P2-2 加固 --strict + release-waiver.json）：
//   1. 读 package.json 版本 X.Y.Z，要求 docs/audit-X.Y.Z/summary.md 存在；
//   2. 读 docs/audit-X.Y.Z/counterproof/summary.json，要求 verdict === 'PASS'；
//   3. 扫描 summary.md 的 D 矩阵表：不允许出现 UNKNOWN；BLOCKED 行必须在备注/说明列写明原因；
//   4. 严格模式（--strict / DSH_STRICT_RELEASE_AUDIT=1 / prepublishOnly）：
//      - 禁止 DSH_SKIP_RELEASE_AUDIT 绕过（即使设了 ALLOW 或在 CI 也报错）；
//      - 要求本版本真机新执行 freshly_executed > 0 且 carried_over === 0（或逐行均 fresh_for 当前版本）；
//      - 若存在沿用/未新执行，仅当 docs/audit-X.Y.Z/counterproof/release-waiver.json 合法且版本绑定、
//        列出具体 waived_rows、approver、approved_at、reason、approval_ref 时放行并输出 PASS_WITH_WAIVER；
//   5. 非严格模式保留本地体检 exit 0，但对 freshly_executed=0 打印明确「不可用于正式发布」WARN。
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

function parseArgs(argv) {
  let root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  let strict = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) {
      root = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--strict') {
      strict = true;
    }
  }
  return { root, strict };
}

function isStrictMode(flagStrict, env = process.env) {
  const e = env || {};
  return Boolean(
    flagStrict ||
    String(e.DSH_STRICT_RELEASE_AUDIT || '').trim() === '1' ||
    String(e.npm_lifecycle_event || '').trim() === 'prepublishOnly',
  );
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
 * 是否运行于 CI 环境（仅用于非严格模式下 DSH_SKIP_RELEASE_AUDIT 的放行判断）。
 */
function isCiEnvironment(env = process.env) {
  const e = env || {};
  const truthy = (v) => typeof v === 'string' && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
  return (
    truthy(e.CI) ||
    truthy(e.CONTINUOUS_INTEGRATION) ||
    truthy(e.GITHUB_ACTIONS) ||
    truthy(e.GITLAB_CI) ||
    truthy(e.JENKINS_URL) ||
    truthy(e.TF_BUILD) ||
    truthy(e.BUILD_BUILDID) ||
    truthy(e.CODEBUILD_BUILD_ID)
  );
}

/**
 * 把字段值解析为计数：数组取长度、有限数字原样返回；其余返回 null 表示「未知」。
 */
function toCount(v) {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= 0) return v;
  return null;
}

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
 * 解析 counterproof/summary.json 的新鲜度状态（freshly_executed / carried_over 或逐行 fresh_for）。
 */
export function evaluateFreshness(cp, expectedVersion) {
  const has = (k) => Object.prototype.hasOwnProperty.call(cp || {}, k);
  const freshProvided = has('freshly_executed');
  const carriedProvided = has('carried_over');

  // 支持逐行 d_matrix / rows 均标记 fresh_for === expectedVersion 的等价表达
  const rowList = Array.isArray(cp && cp.d_matrix)
    ? cp.d_matrix
    : Array.isArray(cp && cp.rows)
      ? cp.rows
      : null;
  const allRowsFreshForVersion = Boolean(
    rowList &&
    rowList.length > 0 &&
    rowList.every((r) => r && typeof r === 'object' && String(r.fresh_for || '').trim() === expectedVersion),
  );

  // 逐行 fresh_for 仅当两个显式计数都缺席时作为兼容等价输入；
  // 一旦任一显式字段出现，freshly_executed 与 carried_over 两者均须存在且可解析，绝不默认 0。
  if (!freshProvided && !carriedProvided) {
    if (allRowsFreshForVersion) {
      return { fresh: rowList.length, carried: 0, unknown: [], conflicts: [], satisfied: true, hasFields: true };
    }
    const reason = rowList && rowList.length > 0
      ? `缺少 freshly_executed / carried_over，且逐行 d_matrix/rows 未全部标记 fresh_for=${expectedVersion}`
      : '缺少 freshly_executed / carried_over';
    return { fresh: null, carried: null, unknown: [reason], conflicts: [], satisfied: false, hasFields: false };
  }

  const fresh = freshProvided ? toCount(cp.freshly_executed) : null;
  const carried = carriedProvided ? toCount(cp.carried_over) : null;
  const unknown = [];
  const conflicts = [];
  if (!freshProvided) {
    unknown.push('缺少 freshly_executed');
  } else if (fresh === null) {
    unknown.push(`freshly_executed=${describeCountValue(cp.freshly_executed)}`);
  }
  if (!carriedProvided) {
    unknown.push('缺少 carried_over');
  } else if (carried === null) {
    unknown.push(`carried_over=${describeCountValue(cp.carried_over)}`);
  }
  if (unknown.length === 0 && rowList && rowList.length > 0) {
    if (allRowsFreshForVersion && (fresh === 0 || carried > 0)) {
      conflicts.push(
        `显式计数（freshly_executed=${fresh}, carried_over=${carried}）与逐行 fresh_for=${expectedVersion} 声明矛盾`,
      );
    } else if (fresh > 0 && carried === 0) {
      const hasStaleRow = rowList.some(
        (r) => r && typeof r === 'object' && String(r.fresh_for || '').trim() && String(r.fresh_for || '').trim() !== expectedVersion,
      );
      if (hasStaleRow) {
        conflicts.push(
          `显式计数声明 carried_over=0，但逐行 d_matrix/rows 含非当前版本（!=${expectedVersion}）的 fresh_for`,
        );
      }
    }
  }
  const satisfied =
    unknown.length === 0 &&
    conflicts.length === 0 &&
    typeof fresh === 'number' &&
    typeof carried === 'number' &&
    fresh > 0 &&
    carried === 0;

  return { fresh, carried, unknown, conflicts, satisfied, hasFields: true };
}

/**
 * 校验 docs/audit-<ver>/counterproof/release-waiver.json：
 * 必须版本绑定、明确列出具体 waived_rows（禁止通配）、含 approver、approved_at、reason 与用户批准引用。
 */
export function validateReleaseWaiver(waiver, expectedVersion) {
  const errors = [];
  if (!waiver || typeof waiver !== 'object' || Array.isArray(waiver)) {
    return { ok: false, errors: ['release-waiver.json 必须是 JSON 对象'] };
  }
  const ver = String(waiver.version || '').trim();
  if (!ver || ver !== expectedVersion) {
    errors.push(`release-waiver.json version 必须绑定当前版本 ${expectedVersion}，实际：${JSON.stringify(waiver.version)}`);
  }
  const rows = waiver.waived_rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    errors.push('release-waiver.json waived_rows 必须是非空数组，明确列出豁免的 D 行（如 ["D1", "D2"]）');
  } else {
    const rowRe = /^D[1-8](?:[′'])?$/;
    const badRows = rows.filter((r) => typeof r !== 'string' || !rowRe.test(r.trim()));
    if (badRows.length > 0) {
      errors.push(`release-waiver.json waived_rows 含非法或通配条目（仅允许 D1..D8 具体行号）：${JSON.stringify(badRows)}`);
    } else {
      const normalized = rows.map((r) => r.trim());
      const dupRows = [...new Set(normalized.filter((r, idx) => normalized.indexOf(r) !== idx))];
      if (dupRows.length > 0) {
        errors.push(`release-waiver.json waived_rows 含重复行号：${JSON.stringify(dupRows)}`);
      }
    }
  }
  const approver = String(waiver.approver || '').trim();
  if (approver.length < 2 || /^(auto|bot|none|null|tbd|n\/a)$/i.test(approver)) {
    errors.push(`release-waiver.json approver 必须是明确的批准人标识，实际：${JSON.stringify(waiver.approver)}`);
  }
  const approvedAt = String(waiver.approved_at || '').trim();
  if (approvedAt.length < 10 || Number.isNaN(Date.parse(approvedAt))) {
    errors.push(`release-waiver.json approved_at 必须是合法时间字符串，实际：${JSON.stringify(waiver.approved_at)}`);
  }
  const reason = String(waiver.reason || '').trim();
  if (reason.length < 8) {
    errors.push('release-waiver.json reason 必须写明具体豁免原因（至少 8 字符）');
  }
  const approvalRef = String(waiver.approval_ref || waiver.user_approval_ref || '').trim();
  if (approvalRef.length < 4) {
    errors.push('release-waiver.json 缺少用户批准引用（approval_ref / user_approval_ref，至少 4 字符）');
  }
  return {
    ok: errors.length === 0,
    errors,
    summary: errors.length === 0
      ? {
          version: ver,
          waived_rows: rows.map((r) => r.trim()),
          approver,
          approved_at: approvedAt,
          approval_ref: approvalRef,
          reason,
        }
      : null,
  };
}

function carryOverWarning(cp, expectedVersion) {
  const has = (k) => Object.prototype.hasOwnProperty.call(cp, k);
  if (!has('freshly_executed') && !has('carried_over')) return null;

  const ev = evaluateFreshness(cp, expectedVersion);
  if (ev.unknown.length > 0 || (ev.conflicts && ev.conflicts.length > 0)) {
    const details = [...ev.unknown, ...(ev.conflicts || [])].join('、');
    return (
      `counterproof/summary.json 新鲜度字段不完整、无法解析或存在矛盾：${details}。` +
      ' 无法机械判定本版本是否有真机复跑（非严格体检；不可用于正式发布，正式发布请用 --strict）。'
    );
  }
  if (ev.satisfied) return null;

  const carriedTxt = ev.carried === null ? '（未提供 carried_over 计数）' : `${ev.carried} 条`;
  return (
    `counterproof/summary.json 显示本版本真机新执行不足：freshly_executed=${ev.fresh}、carried_over=${carriedTxt}。` +
    ' D1–D8 存在沿用、未全部在当前版本真机复跑（非严格体检；不可用于正式发布，正式发布必须真机复跑并过 --strict 或提供用户批准的 release-waiver.json）。'
  );
}

export function checkReleaseAudit(root, { strict = false, env = process.env } = {}) {
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const ver = String(pkg.version || '').trim();
  const auditDir = path.join(root, 'docs', `audit-${ver}`);
  const summaryMdPath = path.join(auditDir, 'summary.md');
  const counterproofPath = path.join(auditDir, 'counterproof', 'summary.json');
  const waiverPath = path.join(auditDir, 'counterproof', 'release-waiver.json');

  const errors = [];
  const warnings = [];
  let waiverInfo = null;
  let freshness = null;

  if (strict && String((env && env.DSH_SKIP_RELEASE_AUDIT) || '').trim() === '1') {
    errors.push('严格模式（--strict / prepublishOnly）禁止设置 DSH_SKIP_RELEASE_AUDIT=1 绕过发布审计门禁');
  }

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
      freshness = evaluateFreshness(cp, ver);
      if (strict) {
        if (!freshness.satisfied) {
          if (fs.existsSync(waiverPath)) {
            let waiverRaw;
            try {
              waiverRaw = JSON.parse(fs.readFileSync(waiverPath, 'utf8'));
            } catch (err) {
              errors.push(`release-waiver.json 解析失败：${(err && err.message) || err}`);
              waiverRaw = null;
            }
            if (waiverRaw !== null) {
              const wRes = validateReleaseWaiver(waiverRaw, ver);
              if (!wRes.ok) {
                errors.push(...wRes.errors);
              } else if (!freshness.hasFields || freshness.unknown.length > 0 || (freshness.conflicts && freshness.conflicts.length > 0)) {
                const detail = [
                  ...(freshness.unknown || []),
                  ...(freshness.conflicts || []),
                ].join('；') || '缺少合法计数';
                errors.push(`release-waiver.json 不能绕过非法、缺失或矛盾的新鲜度计数：${detail}`);
              } else if (typeof freshness.carried !== 'number' || freshness.carried <= 0) {
                errors.push(
                  `release-waiver.json 仅可用于覆盖沿用项（carried_over > 0），当前 freshly_executed=${freshness.fresh}、carried_over=${freshness.carried}`,
                );
              } else if (wRes.summary.waived_rows.length !== freshness.carried) {
                errors.push(
                  `release-waiver.json waived_rows 数量（${wRes.summary.waived_rows.length}）与 carried_over（${freshness.carried}）不相等，必须精确覆盖全部沿用项`,
                );
              } else {
                waiverInfo = wRes.summary;
              }
            }
          } else {
            const issues = [
              ...(freshness.unknown || []),
              ...(freshness.conflicts || []),
            ];
            const detail = issues.length > 0
              ? issues.join('；')
              : `freshly_executed=${freshness.fresh}、carried_over=${freshness.carried}`;
            errors.push(
              `严格模式要求本版本真机新执行（freshly_executed > 0 且 carried_over === 0），实际：${detail}；` +
                `且未找到合法的用户批准豁免文件 docs/audit-${ver}/counterproof/release-waiver.json`,
            );
          }
        }
      } else {
        const warn = carryOverWarning(cp, ver);
        if (warn) warnings.push(warn);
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

      const headerRemark = cells.findIndex((c) => /备注/.test(c));
      if (headerRemark >= 0 && !/^D\d/i.test(cells[0] || '')) {
        remarkColIdx = headerRemark;
        continue;
      }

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

  const status = errors.length > 0 ? 'FAIL' : waiverInfo ? 'PASS_WITH_WAIVER' : 'PASS';
  return { ok: errors.length === 0, status, strict, version: ver, errors, warnings, waiver: waiverInfo, freshness };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const { root, strict: flagStrict } = parseArgs(argv);
  const strict = isStrictMode(flagStrict, env);

  if (String((env && env.DSH_SKIP_RELEASE_AUDIT) || '').trim() === '1') {
    if (strict) {
      process.stderr.write(
        '[ERROR] 严格模式（--strict / prepublishOnly）检测到 DSH_SKIP_RELEASE_AUDIT=1：禁止跳过发布审计门禁！\n',
      );
      return 1;
    }
    const explicitlyAllowed = String((env && env.DSH_SKIP_RELEASE_AUDIT_ALLOW) || '').trim() === '1';
    if (!explicitlyAllowed && !isCiEnvironment(env)) {
      process.stderr.write(
        '[ERROR] DSH_SKIP_RELEASE_AUDIT=1 被设置，但未显式允许跳过发布审计门禁！\n' +
          '  仅当显式设置 DSH_SKIP_RELEASE_AUDIT_ALLOW=1（或运行于 CI 环境）时才允许非严格模式跳过。\n' +
          '  这是为了防止正式发布（publish）静默跳过审计留档。若确需本地预演跳过，请同时设置 DSH_SKIP_RELEASE_AUDIT_ALLOW=1。\n',
      );
      return 1;
    }
    process.stderr.write(
      '[WARN] DSH_SKIP_RELEASE_AUDIT=1：已跳过发布审计留档门禁（仅限本地非严格预演 / 受控 CI，正式发布须去掉该开关）！\n',
    );
    return 0;
  }

  const res = checkReleaseAudit(root, { strict, env });
  for (const w of res.warnings || []) {
    process.stderr.write(`[WARN] ${w}\n`);
  }
  if (!res.ok) {
    process.stderr.write(
      `[FAIL] check-release-audit${strict ? ' (--strict)' : ''}: docs/audit-${res.version}/ 审计留档或真机新鲜度校验未通过\n`,
    );
    for (const e of res.errors) {
      process.stderr.write(`  - ${e}\n`);
    }
    return 1;
  }
  if (res.status === 'PASS_WITH_WAIVER' && res.waiver) {
    const w = res.waiver;
    const fTxt = res.freshness
      ? `freshly_executed=${res.freshness.fresh}, carried_over=${res.freshness.carried}`
      : '';
    process.stdout.write(
      `[PASS_WITH_WAIVER] check-release-audit: docs/audit-${res.version}/ 通过（含用户批准豁免；${fTxt}）\n` +
        `  waiver: version=${w.version} rows=[${w.waived_rows.join(',')}] approver=${w.approver} approved_at=${w.approved_at} ref=${w.approval_ref} reason=${w.reason}\n`,
    );
    return 0;
  }
  process.stdout.write(
    `[PASS] check-release-audit${strict ? ' (--strict)' : ''}: docs/audit-${res.version}/ 留档、counterproof=PASS、D 矩阵校验通过\n`,
  );
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  process.exitCode = main();
}
