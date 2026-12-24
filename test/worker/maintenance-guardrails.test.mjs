// 收尾与长期维护期（MAINT-01 ~ MAINT-05 & MR-01 ~ MR-10）行为级守护测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createNodeOpStore } from '../../lib/node-ops.js';
import { createAgentBudget } from '../../lib/worker/agent-budget.js';
import { createAgentApprovals } from '../../lib/worker/agent-approval.js';
import { runMaintenanceRules } from '../../scripts/check-maintenance-rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// 在最小沙箱里抽出 lib/client.js 的 getJson + refreshUiSession 真实逻辑做行为测试
function loadClientGetJson(fetchMock, initialToken = 'stale-token') {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
  const start = src.indexOf("const UI_HEADERS = { 'x-dsh-team-ui': '1' }");
  const end = src.indexOf('/* ---------- v2.7.4', start);
  assert.ok(start > 0 && end > start, '找不到 client.js 中 getJson 区块');
  const snippet = src.slice(start, end);
  const sandbox = {
    API: '/api/board/ui',
    window: { __DSH_UI_SESSION__: initialToken },
    fetch: fetchMock,
    Promise,
    Object,
    String,
    JSON,
    URL,
  };
  vm.runInNewContext(`${snippet}\nthis.__exported = { getJson, UI_HEADERS, refreshUiSession };`, sandbox);
  return sandbox.__exported;
}

test('MAINT-01：getJson 403 session 重试不得被调用方预快照的旧 x-board-ui-session 覆盖', async () => {
  const seenTokens = [];
  const fetchMock = async (url, opts) => {
    if (url === '/api/board/ui/session') {
      return {
        status: 200,
        ok: true,
        json: async () => ({ ok: true, token: 'fresh-token-v2' }),
        text: async () => JSON.stringify({ ok: true, token: 'fresh-token-v2' }),
      };
    }
    const tok = opts && opts.headers && opts.headers['x-board-ui-session'];
    seenTokens.push(tok);
    if (tok === 'stale-token') {
      return {
        status: 403,
        ok: false,
        text: async () => JSON.stringify({ ok: false, error: 'forbidden', why: 'session' }),
      };
    }
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ ok: true, applied: true }),
    };
  };

  const { getJson, UI_HEADERS } = loadClientGetJson(fetchMock, 'stale-token');
  // 模拟 nodeOp 等调用方在调用前预先快照 UI_HEADERS（含旧 token）
  const callerSnapshotHeaders = Object.assign({}, UI_HEADERS, { 'content-type': 'application/json' });
  const res = await getJson('/api/board/ui/node-restart', {
    method: 'POST',
    headers: callerSnapshotHeaders,
    body: JSON.stringify({ machine: 'worker-1' }),
  });
  assert.equal(res.ok, true, '刷新 session 后第二次请求必须成功');
  assert.deepEqual(seenTokens, ['stale-token', 'fresh-token-v2'], '重试请求必须携带刷新后的新令牌，不得被旧快照覆盖');
});

test('MAINT-03：agent-budget 与 agent-approval 落盘遇 Windows EPERM 重试成功，永久失败清理 tmp', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-win-retry-'));
  try {
    // 1) 瞬时 EPERM 重试成功
    let budgetRenames = 0;
    const flakyFs = {
      mkdirSync: (p, o) => fs.mkdirSync(p, o),
      readFileSync: (p, e) => fs.readFileSync(p, e),
      writeFileSync: (p, d, e) => fs.writeFileSync(p, d, e),
      rmSync: (p, o) => fs.rmSync(p, o),
      renameSync: (a, b) => {
        budgetRenames += 1;
        if (budgetRenames === 1) {
          const e = new Error('busy');
          e.code = 'EPERM';
          throw e;
        }
        return fs.renameSync(a, b);
      },
    };
    const budget = createAgentBudget({ stateDir: dir, maxPerDay: 5, fsImpl: flakyFs });
    const c = budget.consume();
    assert.equal(c.ok, true);
    assert.equal(budgetRenames, 2, 'budget 遇单次 EPERM 必须自动重试');

    // 2) approval 永久 EPERM 失败时清理残留 .tmp 且返回 ok:false
    let removedTmp = 0;
    const alwaysFailFs = {
      mkdirSync: (p, o) => fs.mkdirSync(p, o),
      readFileSync: (p, e) => fs.readFileSync(p, e),
      writeFileSync: (p, d, e) => fs.writeFileSync(p, d, e),
      renameSync: () => {
        const e = new Error('locked');
        e.code = 'EPERM';
        throw e;
      },
      rmSync: (p, o) => {
        if (String(p).endsWith('.tmp')) removedTmp += 1;
        return fs.rmSync(p, o);
      },
    };
    const approvals = createAgentApprovals({ stateDir: dir, fsImpl: alwaysFailFs });
    const r = approvals.record('t-lock', 'goal x', 'm1', 'p1', { preset: 'standard', tools: [], workspace: 'C:/w', machine: 'worker-1' });
    assert.equal(r.ok, false);
    assert.equal(removedTmp, 1, 'approval 写盘最终失败必须清理残留 .tmp 文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MAINT-04：createNodeOpStore 内存 ops Map 受 MAX_OPS 硬上限约束', () => {
  let t = 1000;
  const store = createNodeOpStore({
    now: () => (t += 10),
    probe: async () => ({ ok: true }),
    waitTask: async () => null,
    maxOps: 3,
  });
  for (let i = 0; i < 10; i += 1) {
    store.start({ kind: 'restart', machine: `m-${i}`, taskId: `t-${i}` });
  }
  assert.equal(store.size(), 3, '突发大量 op 不得突破 maxOps 上限');
});

test('MAINT-RULES：MR-01~MR-10 在本仓全通过，且违背红线时负向必红', () => {
  const passRes = runMaintenanceRules(ROOT);
  assert.equal(passRes.ok, true, JSON.stringify(passRes.results.filter((r) => !r.ok)));
  assert.equal(passRes.results.length, 10);

  // 构造最小违例副本，验证 MR-03（D4 退化）、MR-05（远程白名单扩权）、MR-06（默认 fail-open）必红
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-neg-'));
  try {
    const copyFile = (rel) => {
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), dst);
    };
    for (const rel of [
      'package.json',
      'CHANGELOG.md',
      'cordis.patch.yml',
      'AGENTS.md',
      'README.md',
      'docs/operator-playbook.md',
      'docs/maintenance-rules.md',
      'tools/board_server.py',
      'lib/solo-board.mjs',
      'lib/worker/version.js',
      'lib/worker/maint-verbs.js',
      'lib/worker/agent-budget.js',
      'lib/worker/agent-approval.js',
      'lib/client.js',
      'lib/index.js',
      'lib/shell.js',
      'lib/node-ops.js',
      'test/required-cases.json',
      '.github/workflows/plugcheck.yml',
    ]) {
      copyFile(rel);
    }

    // 破坏 MR-03：把 caps.alias 塞回 _canon_machine
    const pyPath = path.join(tmp, 'tools/board_server.py');
    fs.writeFileSync(
      pyPath,
      fs.readFileSync(pyPath, 'utf8').replace('def _canon_machine(name: str) -> str:\n', 'def _canon_machine(name: str) -> str:\n    _x = caps.get("alias")\n'),
      'utf8',
    );
    // 破坏 MR-05：往 CONFIG_KEY_LOC 偷偷加入 workerMode
    const mvPath = path.join(tmp, 'lib/worker/maint-verbs.js');
    fs.writeFileSync(
      mvPath,
      fs.readFileSync(mvPath, 'utf8').replace("shellTimeoutMs: 'config',", "shellTimeoutMs: 'config',\n    workerMode: 'config',"),
      'utf8',
    );
    // 破坏 MR-06：把 cordis.patch.yml 的 autoDispatch 改成 true
    const ymlPath = path.join(tmp, 'cordis.patch.yml');
    fs.writeFileSync(ymlPath, fs.readFileSync(ymlPath, 'utf8').replace('autoDispatch: false', 'autoDispatch: true'), 'utf8');

    const failRes = runMaintenanceRules(tmp);
    const failedIds = failRes.results.filter((r) => !r.ok).map((r) => r.id);
    assert.ok(failedIds.includes('MR-03'), `违背 D4 时 MR-03 必红，实际失败：${failedIds}`);
    assert.ok(failedIds.includes('MR-05'), `远程扩权时 MR-05 必红，实际失败：${failedIds}`);
    assert.ok(failedIds.includes('MR-06'), `默认 fail-open 时 MR-06 必红，实际失败：${failedIds}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('EXT-R2B-TR06: MR-01 绑定 lib/solo-board.mjs SOLO_SERVER_VERSION 回退常量（变异必红、恢复必绿）', () => {
  const baseRes = runMaintenanceRules(ROOT);
  const baseMr01 = baseRes.results.find((r) => r.id === 'MR-01');
  assert.equal(baseMr01.ok, true, `基线 MR-01 必须通过: ${baseMr01.detail}`);
  assert.match(baseMr01.detail, /6-way synced/, `MR-01 应报告 6-way synced，实际=${baseMr01.detail}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mr01-solo-mut-'));
  try {
    for (const rel of [
      'package.json',
      'CHANGELOG.md',
      'lib/worker/version.js',
      'lib/client.js',
      'lib/solo-board.mjs',
      'tools/board_server.py',
    ]) {
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), dst);
    }

    const soloPath = path.join(tmp, 'lib/solo-board.mjs');
    const origSolo = fs.readFileSync(soloPath, 'utf8');
    const pkgVer = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).version;

    // 变异：把 SOLO_SERVER_VERSION 回退常量改成 9.9.9，MR-01 必须失败
    const mutatedSolo = origSolo.replace(`return '${pkgVer}'`, "return '9.9.9'");
    assert.notEqual(mutatedSolo, origSolo, '变异替换必须命中 SOLO_SERVER_VERSION 回退常量');
    fs.writeFileSync(soloPath, mutatedSolo, 'utf8');

    const failMr01 = runMaintenanceRules(tmp).results.find((r) => r.id === 'MR-01');
    assert.equal(failMr01.ok, false, 'SOLO_SERVER_VERSION 回退值失配时 MR-01 必须失败');
    assert.match(failMr01.detail, /SOLO_SERVER_VERSION/, `MR-01 失败说明应指向 SOLO_SERVER_VERSION，实际=${failMr01.detail}`);

    // 恢复原值，MR-01 必须转绿
    fs.writeFileSync(soloPath, origSolo, 'utf8');
    const recoverMr01 = runMaintenanceRules(tmp).results.find((r) => r.id === 'MR-01');
    assert.equal(recoverMr01.ok, true, `恢复 SOLO_SERVER_VERSION 后 MR-01 必须通过: ${recoverMr01.detail}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('EXT-R2B-TR05: docs/api-contract.md 覆盖 agent-runner.js 实际产出的 agent-provider-auth-required 门禁 slug', () => {
  const runnerSrc = fs.readFileSync(path.join(ROOT, 'lib/worker/agent-runner.js'), 'utf8');
  const contractSrc = fs.readFileSync(path.join(ROOT, 'docs/api-contract.md'), 'utf8');
  assert.ok(runnerSrc.includes("'agent-provider-auth-required'"), 'agent-runner.js 应产出 agent-provider-auth-required');
  assert.ok(contractSrc.includes('agent-provider-auth-required'), 'docs/api-contract.md 必须记录 agent-provider-auth-required');
});
