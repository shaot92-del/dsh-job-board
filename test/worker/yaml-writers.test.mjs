import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 不变量 I-1：重写 YAML 的脚本必须有 4 空格用例，且新出现的写 YAML 脚本必须登记。
// 历史：team 块丢失 / agentAllowlist 清空 / fix-allowlist 删键 —— 每次都只修了
// 报告点名的那一个脚本，下一个同类脚本又漏。这里把「谁在写 cordis.patch.yml」
// 变成注册表：名单外的写入者直接红，逼新增者登记并补用例。
const DEPLOY_DIR = path.resolve(import.meta.dirname, '..', '..', 'scripts', 'deploy');

// 有真实 4 空格 fixture 的写入者 → 用例文件 + 用例名标记。
const REGISTRY = {
  'patch-config.ps1': { testFile: 'test/worker/patch-config.test.mjs', marker: '4 空格缩进' },
  'enable-exec-allowlist.ps1': { testFile: 'test/worker/enable-exec-allowlist.test.mjs', marker: '4 空格缩进' },
  'enable-agent-dispatch.ps1': { testFile: 'test/worker/enable-agent-dispatch.test.mjs', marker: '4 空格缩进' },
  'fix-allowlist.ps1': { testFile: 'test/worker/deploy-defaults.test.mjs', marker: 'fix-allowlist：子缩进从实际子行推导' },
  'repair-team-block.ps1': { testFile: 'test/worker/deploy-defaults.test.mjs', marker: 'repair-team-block：会补 team 块' },
  'upgrade-worker.ps1': { testFile: 'test/worker/deploy-defaults.test.mjs', marker: '升级脚本：DryRun 绝不停 DSH' },
};

// 已知缺口：写 YAML 但还没有真实 4 空格 fixture。必须带原因与补齐版本，
// 不允许静默通过（新增写入者若不在 REGISTRY/GAPS/EXEMPT 里直接红）。
const GAPS = {
  'set-agent-default.ps1': {
    reason: '只做一次键插入/替换，尚无 4 空格 fixture；缩进推导靠 Get-Indent 但没被断言覆盖',
    dueVersion: '2.8.13',
  },
};

// 引用了 cordis.patch.yml 但不写它（例如只调用 patch-config、或只写 install-manifest）。
const EXEMPT = {
  'install-agent-worker.ps1': '只写 install-manifest.json 与备份，YAML 由 patch-config.ps1 负责',
  'fix-worker-1-after-boot.ps1': '启动修复入口，不直接写 patch',
  'rollback-worker-1.ps1': '回滚器，恢复备份文件而不是生成 YAML',
  'enable-maint-write.ps1': 'v2.6 旧工具，写的是 patch 但不在 2.8.x 镜像链路（历史债）',
  'set-team-config.ps1': 'v2.6 旧工具，写的是 patch 但不在 2.8.x 镜像链路（历史债）',
};

function candidateWriters() {
  const names = fs.readdirSync(DEPLOY_DIR).filter((n) => n.endsWith('.ps1'));
  const out = [];
  for (const name of names) {
    const text = fs.readFileSync(path.join(DEPLOY_DIR, name), 'utf8');
    const refsYaml = /cordis\.patch\.yml/.test(text);
    const writes = /WriteAllText|WriteAllLines|Set-Content|Out-File/.test(text);
    if (refsYaml && writes) out.push(name);
  }
  return out;
}

test('YAML 写入者必须在注册表/缺口/豁免名单里（新写入者不登记就红）', () => {
  const known = new Set([...Object.keys(REGISTRY), ...Object.keys(GAPS), ...Object.keys(EXEMPT)]);
  const unknown = candidateWriters().filter((n) => !known.has(n));
  assert.deepEqual(
    unknown,
    [],
    `发现未登记的 YAML 写入者：${unknown.join(', ')}。` +
      '新增写入者请登记进 REGISTRY 并补 4 空格 fixture；确实不写 YAML 请加进 EXEMPT 并写原因。',
  );
});

test('注册表里的写入者必须有能跑的 4 空格用例', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const problems = [];
  for (const [script, meta] of Object.entries(REGISTRY)) {
    if (!fs.existsSync(path.join(DEPLOY_DIR, script))) {
      problems.push(`${script}: 脚本不存在`);
      continue;
    }
    const testPath = path.join(root, meta.testFile);
    if (!fs.existsSync(testPath)) {
      problems.push(`${script}: 用例文件不存在 ${meta.testFile}`);
      continue;
    }
    const text = fs.readFileSync(testPath, 'utf8');
    if (!text.includes(meta.marker)) {
      problems.push(`${script}: ${meta.testFile} 里找不到用例标记「${meta.marker}」`);
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('已知缺口必须带原因与补齐版本（不允许空口）', () => {
  const problems = [];
  for (const [script, meta] of Object.entries(GAPS)) {
    if (!meta.reason || !meta.dueVersion) problems.push(`${script}: 缺口缺 reason/dueVersion`);
    if (!fs.existsSync(path.join(DEPLOY_DIR, script))) problems.push(`${script}: 脚本不存在`);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('豁免名单必须写理由', () => {
  const problems = Object.entries(EXEMPT)
    .filter(([, reason]) => !reason || String(reason).trim().length < 4)
    .map(([name]) => name);
  assert.deepEqual(problems, [], `豁免缺理由：${problems.join(', ')}`);
});
