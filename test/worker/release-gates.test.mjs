import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkReleaseAudit,
  evaluateFreshness,
  validateReleaseWaiver,
} from '../../scripts/check-release-audit.mjs';
import { resolvePythonCommand } from '../../scripts/smoke-all.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const AUDIT_SCRIPT = path.join(ROOT, 'scripts', 'check-release-audit.mjs');

function makeAuditFixture({ version = '2.99.0', cp, md, waiver } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-release-gates-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@wfcj/dsh-job-board', version }), 'utf8');
  const cpDir = path.join(dir, 'docs', `audit-${version}`, 'counterproof');
  fs.mkdirSync(cpDir, { recursive: true });
  const defaultMd = [
    `# audit-${version}`,
    '',
    '| ID | 场景 | 结果 | 备注 |',
    '| --- | --- | --- | --- |',
    '| D1 | 示例 | BLOCKED | 历史已知限制，已记录原因 |',
    '| D3 | 真机升级 | PASS | 本版本复跑通过 |',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'docs', `audit-${version}`, 'summary.md'), md || defaultMd, 'utf8');
  fs.writeFileSync(path.join(cpDir, 'summary.json'), JSON.stringify(cp, null, 2), 'utf8');
  if (waiver !== undefined) {
    fs.writeFileSync(
      path.join(cpDir, 'release-waiver.json'),
      typeof waiver === 'string' ? waiver : JSON.stringify(waiver, null, 2),
      'utf8',
    );
  }
  return dir;
}

function runAuditCli(root, args = [], extraEnv = {}) {
  const env = { ...process.env };
  delete env.DSH_SKIP_RELEASE_AUDIT;
  delete env.DSH_SKIP_RELEASE_AUDIT_ALLOW;
  delete env.DSH_STRICT_RELEASE_AUDIT;
  delete env.npm_lifecycle_event;
  delete env.CI;
  delete env.GITHUB_ACTIONS;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [AUDIT_SCRIPT, '--root', root, ...args], {
    encoding: 'utf8',
    env,
  });
}

test('P2-2: check-release-audit --strict 要求 freshly_executed>0 且 carried_over===0，正例通过、沿用与非法计数失败', () => {
  const dirFresh = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 2, carried_over: 0 },
  });
  const dirCarried = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 0, carried_over: 8 },
  });
  const dirBadType = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 'yes', carried_over: 0 },
  });
  const dirRowsFresh = makeAuditFixture({
    version: '2.99.1',
    cp: {
      verdict: 'PASS',
      d_matrix: [
        { id: 'D3', fresh_for: '2.99.1' },
        { id: 'D8', fresh_for: '2.99.1' },
      ],
    },
  });
  try {
    const rFresh = runAuditCli(dirFresh, ['--strict']);
    assert.equal(rFresh.status, 0, `${rFresh.stdout}\n${rFresh.stderr}`);
    assert.match(rFresh.stdout, /\[PASS\] check-release-audit \(--strict\)/);

    const rRows = runAuditCli(dirRowsFresh, ['--strict']);
    assert.equal(rRows.status, 0, `${rRows.stdout}\n${rRows.stderr}`);

    // 旧归档 freshly_executed=0, carried_over=8 严格模式必须失败
    const rCarried = runAuditCli(dirCarried, ['--strict']);
    assert.equal(rCarried.status, 1, 'strict 模式下 freshly_executed=0 必须 exit 1');
    assert.match(rCarried.stderr, /freshly_executed=0/);
    assert.match(rCarried.stderr, /carried_over=8/);

    // 非严格模式保留 exit 0 但 WARN 明确写「不可用于正式发布」
    const rNonStrict = runAuditCli(dirCarried, []);
    assert.equal(rNonStrict.status, 0);
    assert.match(rNonStrict.stderr, /不可用于正式发布/);

    // 非法字段类型严格模式必须失败
    const rBad = runAuditCli(dirBadType, ['--strict']);
    assert.equal(rBad.status, 1);
    assert.match(rBad.stderr, /freshly_executed=字符串/);

    assert.equal(evaluateFreshness({ freshly_executed: ['D3', 'D8'], carried_over: [] }, '2.99.0').satisfied, true);
  } finally {
    for (const d of [dirFresh, dirCarried, dirBadType, dirRowsFresh]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('P2-2: check-release-audit --strict 校验 release-waiver.json（合法 PASS_WITH_WAIVER，缺项/错版本/通配符拒绝）', () => {
  const validWaiver = {
    version: '2.99.0',
    waived_rows: ['D1', 'D2'],
    approver: 'project-owner',
    approved_at: '2026-12-17T08:00:00+08:00',
    reason: '本补丁仅改门禁脚本，D3/D8 已复跑，其余行经用户批准沿用',
    approval_ref: 'user-approval-20261217-01',
  };

  const dirOk = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 0, carried_over: 2 },
    waiver: validWaiver,
  });
  const dirWrongVer = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 0, carried_over: 2 },
    waiver: { ...validWaiver, version: '2.98.9' },
  });
  const dirWildcard = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 0, carried_over: 8 },
    waiver: { ...validWaiver, waived_rows: ['*'] },
  });
  const dirMissingRef = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 0, carried_over: 2 },
    waiver: { ...validWaiver, approval_ref: '' },
  });

  try {
    const rOk = runAuditCli(dirOk, ['--strict']);
    assert.equal(rOk.status, 0, `${rOk.stdout}\n${rOk.stderr}`);
    assert.match(rOk.stdout, /\[PASS_WITH_WAIVER\]/);
    assert.match(rOk.stdout, /rows=\[D1,D2\]/);
    assert.match(rOk.stdout, /approver=project-owner/);
    assert.match(rOk.stdout, /ref=user-approval-20261217-01/);

    const rVer = runAuditCli(dirWrongVer, ['--strict']);
    assert.equal(rVer.status, 1);
    assert.match(rVer.stderr, /version 必须绑定当前版本/);

    const rWild = runAuditCli(dirWildcard, ['--strict']);
    assert.equal(rWild.status, 1);
    assert.match(rWild.stderr, /非法或通配条目/);

    const rNoRef = runAuditCli(dirMissingRef, ['--strict']);
    assert.equal(rNoRef.status, 1);
    assert.match(rNoRef.stderr, /缺少用户批准引用/);

    assert.equal(validateReleaseWaiver(validWaiver, '2.99.0').ok, true);
    assert.equal(validateReleaseWaiver({ ...validWaiver, approver: 'auto' }, '2.99.0').ok, false);
  } finally {
    for (const d of [dirOk, dirWrongVer, dirWildcard, dirMissingRef]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('P2-2: check-release-audit --strict 禁止 DSH_SKIP_RELEASE_AUDIT 绕过（即使携带 ALLOW 或 CI）', () => {
  const dirFresh = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 2, carried_over: 0 },
  });
  try {
    const r1 = runAuditCli(dirFresh, ['--strict'], {
      DSH_SKIP_RELEASE_AUDIT: '1',
      DSH_SKIP_RELEASE_AUDIT_ALLOW: '1',
      CI: 'true',
    });
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /禁止跳过发布审计门禁/);

    const r2 = checkReleaseAudit(dirFresh, { strict: true, env: { DSH_SKIP_RELEASE_AUDIT: '1' } });
    assert.equal(r2.ok, false);
  } finally {
    fs.rmSync(dirFresh, { recursive: true, force: true });
  }
});

test('P2-1: smoke-all resolvePythonCommand 支持 DSH_PYTHON 优先与坏路径 fail-closed', () => {
  assert.equal(resolvePythonCommand({ DSH_PYTHON: 'definitely-nonexistent-python-bin-999' }), null);
  const resolved = resolvePythonCommand(process.env, process.platform);
  if (resolved) {
    assert.ok(typeof resolved.cmd === 'string' && resolved.cmd.length > 0);
    assert.ok(Array.isArray(resolved.args));
  }
});

test('P2-2: 显式 freshly_executed/carried_over 存在时权威生效，d_matrix fresh_for 不得覆盖 0/8 绕过', () => {
  const dirBypass = makeAuditFixture({
    version: '2.99.0',
    cp: {
      verdict: 'PASS',
      freshly_executed: 0,
      carried_over: 8,
      d_matrix: [{ id: 'D3', fresh_for: '2.99.0' }],
    },
  });
  const dirNegCount = makeAuditFixture({
    version: '2.99.0',
    cp: {
      verdict: 'PASS',
      freshly_executed: -1,
      carried_over: 0,
    },
  });
  try {
    const ev = evaluateFreshness(
      { freshly_executed: 0, carried_over: 8, d_matrix: [{ id: 'D3', fresh_for: '2.99.0' }] },
      '2.99.0',
    );
    assert.equal(ev.satisfied, false, '显式 0/8 绝不可被 d_matrix fresh_for 翻案');
    assert.ok(ev.conflicts.length > 0, '显式计数与行级 fresh_for 矛盾必须有明确冲突说明');

    const rBypass = runAuditCli(dirBypass, ['--strict']);
    assert.equal(rBypass.status, 1);
    assert.match(rBypass.stderr, /矛盾/);

    const rNeg = runAuditCli(dirNegCount, ['--strict']);
    assert.equal(rNeg.status, 1);
    assert.match(rNeg.stderr, /freshly_executed=number -1/);
  } finally {
    for (const d of [dirBypass, dirNegCount]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('P2-2: release-waiver.json 联验防绕过（行数不足、重复行、无法解析/缺失计数均拒绝，精确覆盖仍 PASS_WITH_WAIVER）', () => {
  const baseWaiver = {
    version: '2.99.0',
    waived_rows: ['D1', 'D2'],
    approver: 'project-owner',
    approved_at: '2026-12-17T08:00:00+08:00',
    reason: '本补丁仅改门禁脚本，其余沿用行经用户逐行批准豁免',
    approval_ref: 'user-approval-20261217-02',
  };

  const dirUnder = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 2, carried_over: 2 },
    waiver: { ...baseWaiver, waived_rows: ['D1'] },
  });
  const dirDup = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 2, carried_over: 2 },
    waiver: { ...baseWaiver, waived_rows: ['D1', 'D1'] },
  });
  const dirBadCount = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 'invalid', carried_over: 2 },
    waiver: baseWaiver,
  });
  const dirZeroCarried = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 0, carried_over: 0 },
    waiver: baseWaiver,
  });
  const dirExact = makeAuditFixture({
    cp: { verdict: 'PASS', freshly_executed: 2, carried_over: 2 },
    waiver: baseWaiver,
  });

  try {
    const rUnder = runAuditCli(dirUnder, ['--strict']);
    assert.equal(rUnder.status, 1);
    assert.match(rUnder.stderr, /waived_rows 数量（1）与 carried_over（2）不相等/);

    const rDup = runAuditCli(dirDup, ['--strict']);
    assert.equal(rDup.status, 1);
    assert.match(rDup.stderr, /重复行号/);

    const rBad = runAuditCli(dirBadCount, ['--strict']);
    assert.equal(rBad.status, 1);
    assert.match(rBad.stderr, /不能绕过非法、缺失或矛盾的新鲜度计数/);

    const rZero = runAuditCli(dirZeroCarried, ['--strict']);
    assert.equal(rZero.status, 1);
    assert.match(rZero.stderr, /carried_over > 0/);

    const rExact = runAuditCli(dirExact, ['--strict']);
    assert.equal(rExact.status, 0, `${rExact.stdout}\n${rExact.stderr}`);
    assert.match(rExact.stdout, /\[PASS_WITH_WAIVER\]/);
    assert.match(rExact.stdout, /rows=\[D1,D2\]/);
  } finally {
    for (const d of [dirUnder, dirDup, dirBadCount, dirZeroCarried, dirExact]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('MR-01: 历史版本快照 docs/version-library/entries/** 不误触发，当前文档版本失配仍严格拦截', async () => {
  const { runMaintenanceRules } = await import('../../scripts/check-maintenance-rules.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mr01-entries-'));
  try {
    fs.mkdirSync(path.join(dir, 'lib', 'worker'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'version-library', 'entries'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '2.10.2' }), 'utf8');
    fs.writeFileSync(path.join(dir, 'lib', 'worker', 'version.js'), "export const VERSION = '2.10.2'\n", 'utf8');
    fs.writeFileSync(path.join(dir, 'lib', 'client.js'), "const CLIENT_VERSION = '2.10.2'\n", 'utf8');
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '## v2.10.2 — 2026-12-17\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'docs', 'operator-playbook.md'),
      "> 版本基线：v2.10.2\n& $dsh plugin --profile desktop add '@wfcj/dsh-job-board@2.10.2'\n",
      'utf8',
    );
    // 历史版本条目保留旧版安装示例：不应触发 MR-01
    fs.writeFileSync(
      path.join(dir, 'docs', 'version-library', 'entries', 'v2.10.1.md'),
      "# v2.10.1 历史记录\n& $dsh plugin --profile desktop add '@wfcj/dsh-job-board@2.10.1'\n",
      'utf8',
    );

    const okRes = runMaintenanceRules(dir).results.find((r) => r.id === 'MR-01');
    assert.equal(okRes.ok, true, `历史 entry 不应触发 MR-01：${okRes.detail}`);

    // 当前文档安装示例失配：必须严格触发 MR-01 失败
    fs.writeFileSync(
      path.join(dir, 'docs', 'operator-playbook.md'),
      "> 版本基线：v2.10.2\n& $dsh plugin --profile desktop add '@wfcj/dsh-job-board@2.10.1'\n",
      'utf8',
    );
    const badPlaybook = runMaintenanceRules(dir).results.find((r) => r.id === 'MR-01');
    assert.equal(badPlaybook.ok, false, '当前 operator-playbook.md 版本失配必须失败');
    assert.match(badPlaybook.detail, /docs\/operator-playbook\.md:2/);

    // 恢复 playbook，在非 entries 目录下写入旧版本基线：仍必须失败
    fs.writeFileSync(
      path.join(dir, 'docs', 'operator-playbook.md'),
      "> 版本基线：v2.10.2\n& $dsh plugin --profile desktop add '@wfcj/dsh-job-board@2.10.2'\n",
      'utf8',
    );
    fs.writeFileSync(path.join(dir, 'docs', 'version-library', 'overview.md'), '版本基线：v2.10.1\n', 'utf8');
    const badOverview = runMaintenanceRules(dir).results.find((r) => r.id === 'MR-01');
    assert.equal(badOverview.ok, false, '非 entries 子树下的版本基线失配仍须触发 MR-01');
    assert.match(badOverview.detail, /docs\/version-library\/overview\.md:1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-2 (task-15): 任一显式计数字段出现时两字段均必填不得默认 0，逐行兼容仅限双缺席且冲突必拦截', () => {
  const cases = {
    missingCarried: makeAuditFixture({
      version: '2.99.0',
      cp: { verdict: 'PASS', freshly_executed: 2 },
    }),
    nullCarried: makeAuditFixture({
      version: '2.99.0',
      cp: { verdict: 'PASS', freshly_executed: 2, carried_over: null },
    }),
    missingFresh: makeAuditFixture({
      version: '2.99.0',
      cp: { verdict: 'PASS', carried_over: 0 },
    }),
    freshWithOldRowsNoCarried: makeAuditFixture({
      version: '2.99.0',
      cp: {
        verdict: 'PASS',
        freshly_executed: 2,
        d_matrix: [{ id: 'D3', fresh_for: '2.9.9' }],
      },
    }),
    explicitValid20: makeAuditFixture({
      version: '2.99.0',
      cp: { verdict: 'PASS', freshly_executed: 2, carried_over: 0 },
    }),
    explicitFail08: makeAuditFixture({
      version: '2.99.0',
      cp: { verdict: 'PASS', freshly_executed: 0, carried_over: 8 },
    }),
    rowsOnlyAllFresh: makeAuditFixture({
      version: '2.99.0',
      cp: {
        verdict: 'PASS',
        d_matrix: [
          { id: 'D3', fresh_for: '2.99.0' },
          { id: 'D8', fresh_for: '2.99.0' },
        ],
      },
    }),
    rowsOnlyHasOld: makeAuditFixture({
      version: '2.99.0',
      cp: {
        verdict: 'PASS',
        d_matrix: [
          { id: 'D3', fresh_for: '2.99.0' },
          { id: 'D8', fresh_for: '2.9.9' },
        ],
      },
    }),
    explicit20ConflictOldRow: makeAuditFixture({
      version: '2.99.0',
      cp: {
        verdict: 'PASS',
        freshly_executed: 2,
        carried_over: 0,
        d_matrix: [{ id: 'D3', fresh_for: '2.9.9' }],
      },
    }),
  };

  try {
    // 1. 缺 carried_over → strict FAIL，non-strict WARN 仍含「不可用于正式发布」
    const rMissingCarried = runAuditCli(cases.missingCarried, ['--strict']);
    assert.equal(rMissingCarried.status, 1, '缺 carried_over 不得默认 0 放行');
    assert.match(rMissingCarried.stderr, /缺少 carried_over/);
    const rMissingCarriedNonStrict = runAuditCli(cases.missingCarried, []);
    assert.equal(rMissingCarriedNonStrict.status, 0);
    assert.match(rMissingCarriedNonStrict.stderr, /不可用于正式发布/);

    // 2. carried_over: null → strict FAIL
    const rNullCarried = runAuditCli(cases.nullCarried, ['--strict']);
    assert.equal(rNullCarried.status, 1);
    assert.match(rNullCarried.stderr, /carried_over=null/);

    // 3. 缺 freshly_executed → strict FAIL
    const rMissingFresh = runAuditCli(cases.missingFresh, ['--strict']);
    assert.equal(rMissingFresh.status, 1);
    assert.match(rMissingFresh.stderr, /缺少 freshly_executed/);

    // 4. 显式 freshly_executed:2 + 旧 d_matrix（缺 carried_over）→ strict FAIL
    const rFreshOldRows = runAuditCli(cases.freshWithOldRowsNoCarried, ['--strict']);
    assert.equal(rFreshOldRows.status, 1);
    assert.match(rFreshOldRows.stderr, /缺少 carried_over/);

    // 5. 合法显式 2/0 → strict PASS
    const rValid20 = runAuditCli(cases.explicitValid20, ['--strict']);
    assert.equal(rValid20.status, 0, `${rValid20.stdout}\n${rValid20.stderr}`);

    // 6. 0/8 → strict FAIL
    const rFail08 = runAuditCli(cases.explicitFail08, ['--strict']);
    assert.equal(rFail08.status, 1);

    // 7. 仅逐行全 fresh（双显式字段缺席）→ strict PASS
    const rRowsOk = runAuditCli(cases.rowsOnlyAllFresh, ['--strict']);
    assert.equal(rRowsOk.status, 0, `${rRowsOk.stdout}\n${rRowsOk.stderr}`);

    // 8. 仅逐行含旧版本 → strict FAIL
    const rRowsOld = runAuditCli(cases.rowsOnlyHasOld, ['--strict']);
    assert.equal(rRowsOld.status, 1);
    assert.match(rRowsOld.stderr, /未全部标记 fresh_for=2\.99\.0/);

    // 9. 显式 2/0 与逐行旧版本 fresh_for 冲突 → strict FAIL
    const rConflict = runAuditCli(cases.explicit20ConflictOldRow, ['--strict']);
    assert.equal(rConflict.status, 1);
    assert.match(rConflict.stderr, /含非当前版本/);
  } finally {
    for (const d of Object.values(cases)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});
