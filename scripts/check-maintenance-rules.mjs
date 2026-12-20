#!/usr/bin/env node
// check-maintenance-rules.mjs — 收尾与长期维护期防 P0/P1 机械门禁（MR-01 ~ MR-10）
//
// 目标：项目进入「只做版本维护」阶段后，把高危红线变成机器强制断言（进 npm run gate、
// prepublishOnly 与 GitHub Actions CI），不再依赖人工记忆或单次审查覆盖率。
// 用法：node scripts/check-maintenance-rules.mjs [--root <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FROZEN_REMOTE_CONFIG_KEYS = Object.freeze([
  'agentBudgetMaxPerDay',
  'agentTimeoutMs',
  'maintenanceEnabled',
  'maxOutputBytes',
  'shellTimeoutMs',
]);

function readText(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function extractFunctionBody(src, headerRe, nextBoundaryRe) {
  const m = headerRe.exec(src);
  assert(m, `找不到锚点：${headerRe}`);
  const start = m.index;
  const rest = src.slice(start + m[0].length);
  const endM = nextBoundaryRe.exec(rest);
  return endM ? src.slice(start, start + m[0].length + endM.index) : src.slice(start);
}

/**
 * 执行全部 10 条维护期 P0/P1 防护规则。
 * 返回 { ok, passed, failed, results }，便于命令行执行与单元测试调用。
 */
export function runMaintenanceRules(root) {
  const results = [];
  const check = (id, title, fn) => {
    try {
      const detail = fn();
      results.push({ id, title, ok: true, detail: detail || '' });
    } catch (err) {
      results.push({ id, title, ok: false, detail: err && err.message ? err.message : String(err) });
    }
  };

  // MR-01：版本号 4 处同步 + 部署脚本无硬编码旧版本
  check('MR-01', '版本四处同步且部署脚本无硬编码旧版本', () => {
    const pkg = JSON.parse(readText(root, 'package.json'));
    const ver = String(pkg.version || '').trim();
    assert(/^\d+\.\d+\.\d+$/.test(ver), `package.json version 非法：${ver}`);
    const vJs = (readText(root, 'lib/worker/version.js').match(/VERSION\s*=\s*'([^']+)'/) || [])[1] || '';
    assert(vJs === ver, `lib/worker/version.js (${vJs}) != package.json (${ver})`);
    const cJs = (readText(root, 'lib/client.js').match(/const CLIENT_VERSION\s*=\s*'([^']+)'/) || [])[1] || '';
    assert(cJs === ver, `lib/client.js CLIENT_VERSION (${cJs}) != package.json (${ver})`);
    const chTop = (readText(root, 'CHANGELOG.md').match(/^##\s+v?(\d+\.\d+\.\d+)/m) || [])[1] || '';
    assert(chTop === ver, `CHANGELOG.md 顶部版本 (${chTop}) != package.json (${ver})`);
    if (fs.existsSync(path.join(root, 'tools', 'board_server.py'))) {
      const pyVer = (readText(root, 'tools/board_server.py').match(/^SERVER_VERSION\s*=\s*['"]([^'"]+)['"]/m) || [])[1] || '';
      assert(pyVer === ver, `tools/board_server.py SERVER_VERSION (${pyVer}) != package.json (${ver})`);
    }
    if (fs.existsSync(path.join(root, 'lib', 'solo-board.mjs'))) {
      const soloSrc = readText(root, 'lib/solo-board.mjs');
      const soloVer = (soloSrc.match(/const\s+SOLO_SERVER_VERSION\s*=[\s\S]*?return\s+['"]([^'"]+)['"]\s*\r?\n\}\)\(\)/) || [])[1] || '';
      assert(soloVer === ver, `lib/solo-board.mjs SOLO_SERVER_VERSION fallback (${soloVer}) != package.json (${ver})`);
    }

    const deployDir = path.join(root, 'scripts', 'deploy');
    if (fs.existsSync(deployDir)) {
      for (const name of fs.readdirSync(deployDir).filter((n) => n.endsWith('.ps1'))) {
        const lines = readText(root, path.join('scripts', 'deploy', name)).split('\n');
        lines.forEach((line, idx) => {
          const code = line.replace(/#.*$/, '');
          assert(
            !/wfcj-dsh-job-board-\d+\.\d+\.\d+\.(tgz|zip)/i.test(code),
            `scripts/deploy/${name}:${idx + 1} 存在硬编码版本包名`,
          );
          assert(
            !/\$Version\s*=\s*['"]2\.[0-7]\.\d+['"]/i.test(code),
            `scripts/deploy/${name}:${idx + 1} 存在过期默认版本号`,
          );
        });
      }
    }
    const collectMdFiles = (dirRel) => {
      const out = [];
      const base = path.join(root, dirRel);
      if (!fs.existsSync(base)) return out;
      const walk = (absDir, relPrefix) => {
        for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
          const relPath = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
          const absPath = path.join(absDir, ent.name);
          if (ent.isDirectory()) {
            // 历史版本快照条目（docs/version-library/entries/**）允许保留对应历史版本的安装示例；
            // 当前文档（README / docs/operator-playbook.md 及其他 docs）仍严格受 MR-01 校验。
            if (relPath === 'docs/version-library/entries') continue;
            walk(absPath, relPath);
          } else if (ent.isFile() && ent.name.endsWith('.md')) {
            out.push(relPath);
          }
        }
      };
      walk(base, dirRel);
      return out;
    };

    const docFiles = [
      ...(fs.existsSync(path.join(root, 'README.md')) ? ['README.md'] : []),
      ...collectMdFiles('docs'),
    ];
    const installRe = /plugin\s+--profile\s+\S+\s+add\s+['"]?@wfcj\/dsh-job-board@(\d+\.\d+\.\d+)['"]?/g;
    let docInstalls = 0;
    for (const rel of docFiles) {
      const lines = readText(root, rel).split('\n');
      lines.forEach((line, idx) => {
        // v2.10.0（外审 P1-10）：文档声明的「版本基线」必须与 package.json 一致，
        // 防止发版只改代码不改文档基线（旧漂移：playbook 停在 v2.8.27）。
        const bm = line.match(/版本基线[：:]\s*v?(\d+\.\d+\.\d+)/);
        if (bm) {
          assert(bm[1] === ver, `${rel}:${idx + 1} 文档版本基线 (${bm[1]}) != package.json (${ver})`);
        }
        for (const m of line.matchAll(installRe)) {
          docInstalls += 1;
          assert(
            m[1] === ver,
            `${rel}:${idx + 1} 安装示例版本 (${m[1]}) != package.json (${ver})`,
          );
        }
      });
    }
    return `version=${ver} (6-way synced, docInstalls=${docInstalls})`;
  });

  // MR-02：零幽灵脚本引用（代码/运维文档引用的 scripts/... 必须真实存在，禁用已知幽灵名）
  check('MR-02', '零幽灵脚本引用与文档路径校验', () => {
    const targets = [
      'lib/index.js',
      'lib/client.js',
      'lib/worker/maint-verbs.js',
      'README.md',
      'docs/operator-playbook.md',
      'scripts/deploy/upgrade-worker.ps1',
    ].filter((rel) => fs.existsSync(path.join(root, rel)));

    const banned = [
      { re: /\bupgrade-worker\.cmd\b/, msg: '不存在的脚本 upgrade-worker.cmd（应为 scripts/deploy/upgrade-worker.ps1）' },
      { re: /\bstart-dsh\.cmd\b/, msg: '不存在的脚本 start-dsh.cmd（应为 scripts/worker-patches/start-dsh-now.cmd）' },
      { re: /scripts[\\/]enable-agent-dispatch\.ps1\b/, msg: '错误路径 scripts/enable-agent-dispatch.ps1（应为 scripts/deploy/enable-agent-dispatch.ps1）' },
    ];
    const refRe = /scripts[\\/](?:[A-Za-z0-9._-]+[\\/])*[A-Za-z0-9._-]+\.(?:ps1|cmd|mjs|py)\b/g;
    let verifiedRefs = 0;

    for (const rel of targets) {
      const content = readText(root, rel);
      const lines = content.split('\n');
      lines.forEach((line, i) => {
        // 跳过纯注释说明行（历史注释里允许提事故背景）
        if (/^\s*(\/\/|#)/.test(line) && !rel.endsWith('.md')) return;
        for (const b of banned) {
          assert(!b.re.test(line), `${rel}:${i + 1} 引用了${b.msg}`);
        }
        const hits = line.match(refRe) || [];
        for (const h of hits) {
          const norm = h.replace(/\\/g, '/');
          assert(fs.existsSync(path.join(root, norm)), `${rel}:${i + 1} 引用了不存在的文件 ${norm}`);
          verifiedRefs += 1;
        }
      });
    }
    return `scanned=${targets.length} files, verifiedRefs=${verifiedRefs}`;
  });

  // MR-03：跨机隔离红线（decisions.md D4 / SEC-24-01）与 board_server.py 持久化安全
  check('MR-03', 'board_server 跨机隔离(D4)、持久化互斥与响应头加固', () => {
    const py = readText(root, 'tools/board_server.py');
    const canonBody = extractFunctionBody(py, /def _canon_machine\([^\n]*\)\s*(?:->[^\n:]+)?:/, /\ndef /);
    const canonCode = canonBody.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|#[^\n]*/g, '');
    assert(!/\.get\(\s*["']alias["']\s*\)|\[\s*["']alias["']\s*\]|caps\.alias/i.test(canonCode), '_canon_machine 不得折叠 caps.alias（违反 D4 / SEC-24-01）');

    const saveBody = extractFunctionBody(py, /def save_state\([^\n]*\)\s*(?:->[^\n:]+)?:/, /\ndef /);
    assert(/with STATE_LOCK:/.test(saveBody), 'save_state 必须持有 STATE_LOCK');
    const flushBody = extractFunctionBody(py, /def flush_state_if_dirty\([^\n]*\)\s*(?:->[^\n:]+)?:/, /\ndef /);
    assert(/with STATE_LOCK:/.test(flushBody), 'flush_state_if_dirty 必须持有 STATE_LOCK 防止并发丢更新');

    assert(/sys_version\s*=\s*""/.test(py), 'Handler 必须覆盖 sys_version = "" 防止泄露 Python 版本（SEC-24-04）');
    const readBody = extractFunctionBody(py, /def _read_json\(self\)\s*(?:->[^\n:]+)?:/, /\n    def /);
    assert(/isinstance\(data,\s*dict\)/.test(readBody), '_read_json 必须校验 JSON 根类型为 dict');
    return 'D4-isolated/lock-safe/no-python-header/dict-only';
  });

  // MR-04：双板安全对齐（solo-board.mjs 不落后于 board_server.py）
  check('MR-04', 'solo-board 与 board_server 安全基线对齐', () => {
    const solo = readText(root, 'lib/solo-board.mjs');
    assert(/Array\.isArray\(j\)/.test(solo), 'solo-board readJson 必须拒绝 JSON 数组');
    assert(/__tooLarge/.test(solo) && /json\(res,\s*413/.test(solo), 'solo-board 超限 body 必须回 413');
    assert(/EPERM\|EBUSY\|EACCES/.test(solo), 'solo-board save 必须含 Windows 临时文件重命名重试');
    return 'array-reject/413/win-retry';
  });

  // MR-05：远程 config-set 白名单冻结红线（维护期不得私自扩权）
  check('MR-05', '远程 config-set 可写键白名单严格冻结（5 键）', () => {
    const mv = readText(root, 'lib/worker/maint-verbs.js');
    const m = mv.match(/const CONFIG_KEY_LOC\s*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/);
    assert(m, '找不到 CONFIG_KEY_LOC 白名单定义');
    const keys = [...m[1].matchAll(/^\s*([A-Za-z0-9_]+)\s*:\s*['"](?:config|worker)['"]/gm)]
      .map((x) => x[1])
      .sort();
    const expected = [...FROZEN_REMOTE_CONFIG_KEYS].sort();
    assert(
      JSON.stringify(keys) === JSON.stringify(expected),
      `CONFIG_KEY_LOC 白名单被改动！当前=${JSON.stringify(keys)}，允许=${JSON.stringify(expected)}`,
    );
    return `frozen=${keys.length} keys`;
  });

  // MR-06：Fail-Closed 默认配置红线（cordis.patch.yml 不得退化为 fail-open）
  check('MR-06', 'cordis.patch.yml 保持 fail-closed 安全默认值', () => {
    const yml = readText(root, 'cordis.patch.yml');
    const required = [
      [/^\s*allowedRoots:\s*\[\]\s*$/m, 'allowedRoots 默认必须为 []'],
      [/^\s*autoDispatch:\s*false\s*$/m, 'autoDispatch 默认必须为 false'],
      [/^\s*workerMode:\s*['"]?off['"]?\s*$/m, "workerMode 默认必须为 'off'"],
      [/^\s*approvalMode:\s*['"]?manual['"]?\s*$/m, 'approvalMode 默认必须为 manual'],
      [/^\s*allowInline:\s*false\s*$/m, 'allowInline 默认必须为 false'],
      [/^\s*agentEnabled:\s*false\s*$/m, 'agentEnabled 默认必须为 false'],
    ];
    for (const [re, msg] of required) assert(re.test(yml), msg);
    return '6/6 fail-closed defaults verified';
  });

  // MR-07：UI 会话令牌防覆盖 + 全部写路径引导 + GET 无副作用红线
  check('MR-07', 'UI 会话令牌刷新不被旧头覆盖且 GET 路由零 CSRF 副作用', () => {
    const client = readText(root, 'lib/client.js');
    const getJsonBody = extractFunctionBody(client, /async function getJson\(/, /\n\s*\/\* ----------/);
    const assigns = [...getJsonBody.matchAll(/Object\.assign\([^\n)]+\)/g)].map((x) => x[0]);
    assert(assigns.length >= 2, 'getJson 缺少写请求与重试的 header 合并');
    for (const a of assigns) {
      if (a.includes('UI_HEADERS')) {
        assert(/,\s*UI_HEADERS\s*\)$/.test(a), `getJson 中 UI_HEADERS 必须放在 Object.assign 末尾，防止旧令牌覆盖新令牌：${a}`);
      }
    }
    const approveBody = extractFunctionBody(client, /async function runApprovalAction\(/, /\n\s*\/\/ v2\.6\.13/);
    assert(/sessionReady/.test(approveBody) && /refreshUiSession/.test(approveBody), 'runApprovalAction 必须等待 sessionReady 并支持 403 session 重试');
    const assessBody = extractFunctionBody(client, /const runAssess = function/, /\n\s*const cancelAssess/);
    assert(/sessionReady/.test(assessBody) && /refreshUiSession/.test(assessBody), 'runAssess 必须等待 sessionReady 并支持 403 session 重试');

    const idx = readText(root, 'lib/index.js');
    const rsBody = extractFunctionBody(idx, /path:\s*'\/api\/board\/ui\/node-restart-status'/, /path:\s*'\/api\/board\/ui\/node-op'/);
    assert(/x-dsh-team-ui/.test(rsBody), 'node-restart-status GET 必须校验 x-dsh-team-ui 后才调用 advance()（SEC-24-03）');
    const opBody = extractFunctionBody(idx, /path:\s*'\/api\/board\/ui\/node-op'/, /path:\s*'\/api\/board\/ui\/node-version'/);
    assert(/x-dsh-team-ui/.test(opBody), 'node-op GET 必须校验 x-dsh-team-ui 后才调用 advance()（SEC-24-03）');
    return 'session-order/approve+assess-retry/get-csrf-safe';
  });

  // MR-08：长稳运行资源防泄漏红线（fd / timer / 内存上限 / Windows 重试）
  check('MR-08', '资源防泄漏与有界内存（fd/timer/MAX_OPS/Windows 重试）', () => {
    const sh = readText(root, 'lib/shell.js');
    assert(/finally\s*\{\s*fsImpl\.closeSync\(fd\)\s*\}/.test(sh), 'lib/shell.js sh_read 必须在 finally 关闭 fd');
    const runOnceBody = extractFunctionBody(sh, /function runOnce\(/, /\n\/\/ v2\.8\.0/);
    assert(/const finish = \(payload\) => \{[\s\S]{0,160}clearTimeout\(timer\)/.test(runOnceBody), 'lib/shell.js runOnce 必须在 finish 中 clearTimeout');

    const no = readText(root, 'lib/node-ops.js');
    assert(/MAX_OPS/.test(no) && /ops\.size > MAX_OPS/.test(no), 'lib/node-ops.js 必须对 ops Map 设 MAX_OPS 上限');

    for (const rel of ['lib/worker/agent-budget.js', 'lib/worker/agent-approval.js']) {
      const s = readText(root, rel);
      assert(/EPERM\|EBUSY\|EACCES/.test(s) && /rmSync\(tmp/.test(s), `${rel} 落盘必须带 Windows 重试与失败 tmp 清理`);
    }
    return 'fd-finally/timer-clear/max-ops/win-atomic-retry';
  });

  // MR-09：发布门禁（prepublishOnly）与 CI 强绑定红线（结构化解析 workflow 步骤，防注释/名称伪匹配与漂移）
  check('MR-09', 'prepublishOnly 强门禁与 CI 步骤声明一致', () => {
    const pkg = JSON.parse(readText(root, 'package.json'));
    const prepub = String((pkg.scripts && pkg.scripts.prepublishOnly) || '');
    const gate = String((pkg.scripts && pkg.scripts.gate) || '');
    for (const reqToken of [
      'check-identifiers.mjs --require-rules',
      '--require-git',
      'check-release-audit.mjs --strict',
      'npm run gate',
      'check-deploy-defaults.mjs --require-share',
      'npm run smoke',
      'pack-check.mjs --require-rules',
    ]) {
      assert(prepub.includes(reqToken), `prepublishOnly 缺少强制门禁片段「${reqToken}」，实得：${prepub}`);
    }
    // P1-01：gate 必须与发布链路共用严格门禁，禁止只在 prepublishOnly 里严格、gate 放水。
    for (const gateToken of [
      'scripts/worker/check-identifiers.mjs --require-rules',
      'scripts/check-text.mjs --require-git',
      'scripts/check-release-audit.mjs --strict',
      'scripts/check-maintenance-rules.mjs',
      'scripts/deploy/check-deploy-defaults.mjs',
      'npm test',
      'scripts/worker/pack-check.mjs --require-rules',
    ]) {
      assert(gate.includes(gateToken), `package.json gate 缺少严格门禁片段「${gateToken}」，实得：${gate}`);
    }

    const ciPath = '.github/workflows/plugcheck.yml';
    assert(fs.existsSync(path.join(root, ciPath)), `缺少 CI 配置 ${ciPath}`);
    const ci = readText(root, ciPath);
    const wf = parseWorkflowSteps(ci);
    assert(wf.steps.length > 0, `CI 配置 ${ciPath} 未解析出任何可执行 steps`);
    assert(
      !Object.prototype.hasOwnProperty.call(wf.jobEnv, 'DSH_ALLOW_SHARE_SKIP'),
      'CI 禁止在 job 级 env 设置 DSH_ALLOW_SHARE_SKIP（必须仅限定在 check-deploy-defaults 步骤）',
    );
    const runSteps = wf.steps.filter((s) => typeof s.run === 'string' && s.run.trim());
    const deploySpec = {
      label: 'node scripts/deploy/check-deploy-defaults.mjs',
      exe: 'node',
      target: 'scripts/deploy/check-deploy-defaults.mjs',
      requiredFlags: [],
      optionalFlags: [],
    };
    const identSpec = {
      label: 'node scripts/worker/check-identifiers.mjs --require-rules',
      exe: 'node',
      target: 'scripts/worker/check-identifiers.mjs',
      requiredFlags: ['--require-rules'],
      optionalFlags: [],
    };
    const packSpec = {
      label: 'node scripts/worker/pack-check.mjs --require-rules',
      exe: 'node',
      target: 'scripts/worker/pack-check.mjs',
      requiredFlags: ['--require-rules'],
      optionalFlags: [],
    };
    const requiredSpecs = [
      { label: 'node scripts/check-text.mjs --require-git', exe: 'node', target: 'scripts/check-text.mjs', requiredFlags: ['--require-git'], optionalFlags: [] },
      { label: 'node scripts/plugcheck.mjs', exe: 'node', target: 'scripts/plugcheck.mjs', requiredFlags: [], optionalFlags: [] },
      { label: 'node scripts/check-ui-post-headers.mjs', exe: 'node', target: 'scripts/check-ui-post-headers.mjs', requiredFlags: [], optionalFlags: [] },
      { label: 'node scripts/check-invariants.mjs', exe: 'node', target: 'scripts/check-invariants.mjs', requiredFlags: [], optionalFlags: [] },
      { label: 'node scripts/check-maintenance-rules.mjs', exe: 'node', target: 'scripts/check-maintenance-rules.mjs', requiredFlags: [], optionalFlags: [] },
      { label: 'node scripts/client-render-smoke.mjs', exe: 'node', target: 'scripts/client-render-smoke.mjs', requiredFlags: [], optionalFlags: [] },
      identSpec,
      deploySpec,
      { label: 'npm test', exe: 'npm', target: 'test', requiredFlags: [], optionalFlags: [] },
      packSpec,
      { label: 'python scripts/board-server-smoke.py', exe: 'python', target: 'scripts/board-server-smoke.py', requiredFlags: [], optionalFlags: [] },
    ];
    for (const spec of requiredSpecs) {
      assert(
        runSteps.some((s) => matchStrictStep(s.run, spec)),
        `CI 缺少严格匹配的可执行 run 步骤：${spec.label}`,
      );
    }
    const shareSkipSteps = runSteps.filter((s) => Object.prototype.hasOwnProperty.call(s.env, 'DSH_ALLOW_SHARE_SKIP'));
    assert(
      shareSkipSteps.length === 1 &&
        matchStrictStep(shareSkipSteps[0].run, deploySpec) &&
        shareSkipSteps[0].env.DSH_ALLOW_SHARE_SKIP === '1',
      'CI 仅允许在 check-deploy-defaults.mjs 严格单行步骤显式设置 DSH_ALLOW_SHARE_SKIP=1',
    );
    for (const secretSpec of [identSpec, packSpec]) {
      const st = runSteps.find((s) => matchStrictStep(s.run, secretSpec));
      assert(
        st && Object.prototype.hasOwnProperty.call(st.env, 'DSH_INTERNAL_IDENTIFIERS'),
        `CI 步骤 ${secretSpec.target} 必须显式透传 env.DSH_INTERNAL_IDENTIFIERS`,
      );
    }
    // P0-02/P2-06：secret 缺失时必须显式失败，不能靠「空字符串 → SKIP」静默放行。
    const identStep = runSteps.find((s) => matchStrictStep(s.run, identSpec));
    const packStep = runSteps.find((s) => matchStrictStep(s.run, packSpec));
    const secretGuardSteps = runSteps.filter(
      (s) =>
        s !== identStep &&
        s !== packStep &&
        Object.prototype.hasOwnProperty.call(s.env, 'DSH_INTERNAL_IDENTIFIERS') &&
        /test -n|\[ -z/.test(s.run),
    );
    assert(
      secretGuardSteps.length >= 1,
      'CI 必须在内部标识/打包步骤前显式断言 DSH_INTERNAL_IDENTIFIERS secret 非空（test -n "$DSH_INTERNAL_IDENTIFIERS"）',
    );
    return `prepublishOnly+gate+CI aligned (${runSteps.length} run steps)`;
  });

  // MR-10：测试资产防萎缩与维护手册存在性
  check('MR-10', 'required-cases 台账完整且维护期规则文档已生效', () => {
    const reqCases = JSON.parse(readText(root, 'test/required-cases.json'));
    const registered = Object.keys(reqCases).filter((k) => !k.startsWith('_'));
    const actualFiles = fs.readdirSync(path.join(root, 'test', 'worker'))
      .filter((f) => f.endsWith('.test.mjs'))
      .map((f) => `test/worker/${f}`)
      .sort();
    const missingFromRegistry = actualFiles.filter((f) => !registered.includes(f));
    assert(missingFromRegistry.length === 0, `未登记进 required-cases.json 的测试文件：${missingFromRegistry.join(', ')}`);
    const ghostRegistry = registered.filter((f) => !fs.existsSync(path.join(root, f)));
    assert(ghostRegistry.length === 0, `required-cases.json 含不存在的幽灵条目：${ghostRegistry.join(', ')}`);

    assert(fs.existsSync(path.join(root, 'docs', 'maintenance-rules.md')), '缺少维护期规则手册 docs/maintenance-rules.md');
    const agents = readText(root, 'AGENTS.md');
    assert(agents.includes('maintenance-rules.md'), 'AGENTS.md 必须引用 docs/maintenance-rules.md');
    return `tests=${actualFiles.length} registered, rules doc active`;
  });

  const failed = results.filter((r) => !r.ok).length;
  return { ok: failed === 0, passed: results.length - failed, failed, results };
}

const SHELL_CONTROL_RE = /[;&|><`\r\n]|\$\(/;

/**
 * 严格单行 token 匹配 CI run 步骤：
 * - 拒绝多行、shell 控制符（; && || | > < & ` $(）与任何前缀命令（如 echo）
 * - 逐 token 精确匹配可执行文件、目标脚本与允许参数；拒绝未知/拼错/重复 flag
 * @param {string} runStr
 * @param {{ exe: string, target: string, requiredFlags?: string[], optionalFlags?: string[] }} spec
 */
export function matchStrictStep(runStr, spec) {
  const raw = String(runStr || '').trim();
  if (!raw || SHELL_CONTROL_RE.test(raw)) return false;
  const tokens = raw.split(/\s+/);
  if (tokens.length < 2) return false;
  if (tokens[0] !== spec.exe || tokens[1] !== spec.target) return false;
  const extra = tokens.slice(2);
  const reqFlags = spec.requiredFlags || [];
  const allowed = new Set([...reqFlags, ...(spec.optionalFlags || [])]);
  const seen = new Set();
  for (const tok of extra) {
    if (!allowed.has(tok) || seen.has(tok)) return false;
    seen.add(tok);
  }
  for (const req of reqFlags) {
    if (!seen.has(req)) return false;
  }
  return true;
}

/**
 * 零依赖结构化解析 GitHub Actions workflow 的 job 级 env 与 steps[]（忽略注释行）。
 * @param {string} yamlText
 * @returns {{ jobEnv: Record<string, string>, steps: Array<{ name: string, run: string, env: Record<string, string> }> }}
 */
export function parseWorkflowSteps(yamlText) {
  const lines = String(yamlText || '').replace(/\r\n/g, '\n').split('\n');
  const jobEnv = Object.create(null);
  const steps = [];
  let inJobEnv = false;
  let jobEnvIndent = -1;
  let inSteps = false;
  let stepsIndent = -1;
  let curStep = null;
  let stepItemIndent = -1;
  let inStepEnv = false;
  let stepEnvIndent = -1;

  const stripQuotes = (v) => {
    const t = v.trim();
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
      return t.slice(1, -1);
    }
    return t;
  };
  const parseKv = (trimmed) => {
    const idx = trimmed.indexOf(':');
    if (idx <= 0) return null;
    const key = trimmed.slice(0, idx).trim();
    const val = stripQuotes(trimmed.slice(idx + 1).replace(/\s+#.*$/, ''));
    return { key, val };
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (inJobEnv) {
      if (indent > jobEnvIndent) {
        const kv = parseKv(trimmed);
        if (kv) jobEnv[kv.key] = kv.val;
        continue;
      }
      inJobEnv = false;
    }

    if (inSteps && indent <= stepsIndent && !trimmed.startsWith('-')) {
      inSteps = false;
      curStep = null;
      inStepEnv = false;
    }

    if (!inSteps && trimmed === 'env:') {
      inJobEnv = true;
      jobEnvIndent = indent;
      continue;
    }

    if (trimmed === 'steps:') {
      inSteps = true;
      stepsIndent = indent;
      curStep = null;
      inStepEnv = false;
      continue;
    }

    if (!inSteps) continue;

    if (trimmed.startsWith('- ') && (stepItemIndent === -1 || indent === stepItemIndent)) {
      stepItemIndent = indent;
      curStep = { name: '', run: '', env: Object.create(null) };
      steps.push(curStep);
      inStepEnv = false;
      const rest = trimmed.slice(2).trim();
      const kv = parseKv(rest);
      if (kv) {
        if (kv.key === 'name') curStep.name = kv.val;
        else if (kv.key === 'run') curStep.run = kv.val;
      }
      continue;
    }

    if (!curStep) continue;

    if (inStepEnv) {
      if (indent > stepEnvIndent) {
        const kv = parseKv(trimmed);
        if (kv) curStep.env[kv.key] = kv.val;
        continue;
      }
      inStepEnv = false;
    }

    if (trimmed === 'env:') {
      inStepEnv = true;
      stepEnvIndent = indent;
      continue;
    }

    const kv = parseKv(trimmed);
    if (kv) {
      if (kv.key === 'name') curStep.name = kv.val;
      else if (kv.key === 'run') curStep.run = kv.val;
    }
  }

  return { jobEnv, steps };
}

function main() {
  const idx = process.argv.indexOf('--root');
  const root = idx >= 0 && process.argv[idx + 1]
    ? path.resolve(process.argv[idx + 1])
    : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const out = runMaintenanceRules(root);
  for (const r of out.results) {
    console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id} ${r.title}${r.detail ? ' — ' + r.detail : ''}`);
  }
  if (!out.ok) {
    console.error(`\n维护期规则门禁失败 ${out.failed}/${out.results.length} 项`);
    process.exit(1);
  }
  console.log(`\n维护期规则门禁全部通过（${out.passed}/${out.results.length} 项）`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
