import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  GENERIC_LEAK_PATTERNS,
  loadIdentifierPatterns,
  sanitizeForAudit,
  scanTextWithPatterns,
} from '../../scripts/worker/internal-identifiers.mjs';
import { resolvePwshCandidates } from '../../lib/worker/maint-verbs.js';
import { buildManifestFromDir } from '../../lib/install-manifest.js';
import { startSoloBoard } from '../../lib/solo-board.mjs';
import { apply as applyBoardPlugin, sanitizeTraceLine } from '../../lib/index.js';
import { runIdentifierCheck } from '../../scripts/worker/check-identifiers.mjs';
import { matchStrictStep, parseWorkflowSteps, runMaintenanceRules } from '../../scripts/check-maintenance-rules.mjs';
import { getPythonExe, resolvePythonExe } from '../helper/python.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('TA-05: 标识扫描默认不区分大小写(gi)，sanitizeForAudit 脱敏 repoRoot 与 file:/// URI，通用规则检出私网/UNC', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ta05-'));
  try {
    const rules = loadIdentifierPatterns({
      root: dir,
      env: {
        DSH_INTERNAL_IDENTIFIERS: JSON.stringify([
          { name: 'synth-host', pattern: 'DESKTOP-SYNTH99' },
        ]),
      },
      requireRules: true,
    });
    const hits = scanTextWithPatterns('host=desktop-synth99\nok=clean', rules, 'sample.txt');
    assert.deepEqual(hits, ['sample.txt:1 (synth-host)']);

    const repo = 'D:\\work\\synth-repo';
    assert.equal(
      sanitizeForAudit(`root=${repo}\\lib and file:///D:/work/synth-repo/a.js`, { repoRoot: repo, home: '' }),
      'root=<REPO_ROOT>\\lib and <REPO_ROOT>/a.js',
    );
    assert.equal(
      sanitizeForAudit(JSON.stringify({ r: `${repo}\\src` }), { repoRoot: repo, home: '' }),
      '{"r":"<REPO_ROOT>\\\\src"}',
    );

    const genRules = loadIdentifierPatterns({
      root: dir,
      env: { DSH_INTERNAL_IDENTIFIERS: JSON.stringify(GENERIC_LEAK_PATTERNS) },
      requireRules: true,
    });
    const genHits = scanTextWithPatterns(
      'ip=192.168.55.12\nunc=\\\\synthserver\\share\\x\nuri=file:///D:/demo/a.js',
      genRules,
      'gen.txt',
    );
    assert.ok(genHits.some((h) => h.includes('generic-rfc1918')));
    assert.ok(genHits.some((h) => h.includes('generic-unc-path')));
    assert.ok(genHits.some((h) => h.includes('generic-file-uri')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TA-26: resolvePwshCandidates 绝对路径优先于裸 pwsh.exe', () => {
  const cands = resolvePwshCandidates({}, {
    LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
  });
  const localIdx = cands.findIndex((c) => c.toLowerCase().includes('appdata\\local\\programs\\powershell\\7\\pwsh.exe'));
  const pfIdx = cands.findIndex((c) => c.toLowerCase().includes('program files\\powershell\\7\\pwsh.exe'));
  const bareIdx = cands.findIndex((c) => c.toLowerCase() === 'pwsh.exe');
  assert.ok(localIdx >= 0 && pfIdx >= 0 && bareIdx >= 0);
  assert.ok(localIdx < bareIdx && pfIdx < bareIdx, `绝对路径必须排在裸 pwsh.exe 之前：${JSON.stringify(cands)}`);
});

test('TA-07: buildManifestFromDir 排除审计目录、规则文件、coverage、__pycache__ 与报告', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ta07-'));
  try {
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'audit-2.10.2', 'coverage'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'version-library'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tools', '__pycache__'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '2.10.2' }), 'utf8');
    fs.writeFileSync(path.join(dir, 'lib', 'index.js'), 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.internal-identifiers.local.json'), '[]', 'utf8');
    fs.writeFileSync(path.join(dir, '_runtime.log'), 'log', 'utf8');
    fs.writeFileSync(path.join(dir, 'AUDIT_REPORT_demo.md'), '# report', 'utf8');
    fs.writeFileSync(path.join(dir, 'docs', 'audit-2.10.2', 'coverage', 'a.log'), 'cov', 'utf8');
    fs.writeFileSync(path.join(dir, 'docs', 'version-library', 'v.md'), 'vl', 'utf8');
    fs.writeFileSync(path.join(dir, 'tools', '__pycache__', 'x.pyc'), 'pyc', 'utf8');

    const m = buildManifestFromDir({ dir, fsImpl: fs, version: '2.10.2' });
    const paths = m.files.map((f) => f.path);
    assert.ok(paths.includes('lib/index.js'));
    assert.ok(!paths.some((p) => p.includes('.local.json') || p.includes('_runtime.log') || p.includes('AUDIT_REPORT') || p.includes('docs/audit-') || p.includes('version-library') || p.includes('__pycache__')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TA-15/TA-16: solo-board 畸形 URL 回 400、caps 拒数组、同 holder 重入不降 running、非 owner 隐藏 maint goal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ta15-'));
  const token = 'solo-test-token-123456';
  const sb = await startSoloBoard({ stateDir: dir, port: 0, token });
  try {
    const req = (method, urlPath, body) =>
      new Promise((resolve, reject) => {
        const payload = body == null ? null : JSON.stringify(body);
        const r = http.request(
          {
            hostname: '127.0.0.1',
            port: sb.port,
            path: urlPath,
            method,
            headers: {
              'x-board-token': token,
              ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
            },
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              let json = null;
              try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
              resolve({ status: res.statusCode, json });
            });
          },
        );
        r.on('error', reject);
        if (payload) r.write(payload);
        r.end();
      });

    // TA-15: caps 拒数组
    const badCaps = await req('POST', '/api/caps', { machine: 'worker-1', caps: [1, 2, 3] });
    assert.equal(badCaps.status, 400);

    // TA-15: maint 任务非 owner 快照隐藏 goal
    await req('POST', '/api/seen', { machine: 'worker-1' });
    const maintCreate = await req('POST', '/api/create', {
      task_id: 'maint-hide-1',
      mode: 'maint',
      machine: 'worker-1',
      goal: '{"verb":"status"}',
      maint_ticket: 'TicketBearerValue123456',
    });
    assert.equal(maintCreate.status, 200);
    const snapOther = await req('GET', '/api/board?machine=worker-2');
    assert.equal(snapOther.status, 200);
    assert.equal(snapOther.json.tasks['maint-hide-1'].maint_ticket, undefined);
    assert.equal(snapOther.json.tasks['maint-hide-1'].goal, '');

    // B1: 无 machine 参数的非 owner 视图也必须隐藏 maint goal 与 ticket
    const snapNoMachine = await req('GET', '/api/board');
    assert.equal(snapNoMachine.status, 200);
    assert.equal(snapNoMachine.json.tasks['maint-hide-1'].maint_ticket, undefined);
    assert.equal(snapNoMachine.json.tasks['maint-hide-1'].goal, '');

    // B1: owner（含大小写不敏感）带 machine 参数保留 goal 与 maint_ticket
    const snapOwner = await req('GET', '/api/board?machine=WORKER-1');
    assert.equal(snapOwner.status, 200);
    assert.equal(snapOwner.json.tasks['maint-hide-1'].goal, '{"verb":"status"}');
    assert.equal(snapOwner.json.tasks['maint-hide-1'].maint_ticket, 'TicketBearerValue123456');

    // TA-15: 同 holder 重入 running 不降回 claimed
    await req('POST', '/api/create', { task_id: 'run-keep-1', machine: 'worker-1', goal: 'run work' });
    await req('POST', '/api/claim', { task_id: 'run-keep-1', machine: 'worker-1', holder: 'h1' });
    await req('POST', '/api/mark', { task_id: 'run-keep-1', machine: 'worker-1', holder: 'h1', status: 'running' });
    const reClaim = await req('POST', '/api/claim', { task_id: 'run-keep-1', machine: 'worker-1', holder: 'h1' });
    assert.equal(reClaim.status, 200);
    const snapRun = await req('GET', '/api/board');
    assert.equal(snapRun.json.tasks['run-keep-1'].status, 'running');
    assert.equal(snapRun.json.tasks['run-keep-1'].goal, 'run work');
  } finally {
    await sb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TA-12/TA-33/TA-45: check-ui-post-headers 跨 CWD 正常，Python helper 有效，client.js 含 P1 a11y 与对比度修复', () => {
  const uiRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-ui-post-headers.mjs')], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
  });
  assert.equal(uiRes.status, 0, `${uiRes.stdout}\n${uiRes.stderr}`);

  assert.equal(resolvePythonExe({ DSH_PYTHON: 'no-such-python-xyz-999' }), null);
  const py = resolvePythonExe(process.env, process.platform);
  if (py) assert.ok(py.length > 0);

  const clientSrc = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
  assert.ok(clientSrc.includes("role: 'button'") && clientSrc.includes("tabIndex: 0"), '版本药丸应具备 button 语义与键盘焦点');
  assert.ok(clientSrc.includes("el.setAttribute('role', 'button')") && clientSrc.includes('el.tabIndex = 0'), '桌宠应具备键盘可达性');
  assert.ok(clientSrc.includes("'aria-label': '维护写票据（maint_ticket）'"), 'ticket textarea 应具备 aria-label');
  assert.ok(clientSrc.includes("'aria-label': '切换深色或浅色主题'"), '主题按钮应具备 aria-label');
  assert.ok(clientSrc.includes('opacity:.78') && clientSrc.includes('opacity:.8'), '暗色辅助文本对比度应已提升');
});

test('TA-14: pet.png 路由按扩展名返回对应 MIME，拒绝非法扩展名', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ta14-'));
  const prevState = process.env.DSH_TEAM_STATE_DIR;
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR;
  process.env.DSH_TEAM_STATE_DIR = path.join(dir, 'state');
  process.env.DSH_TEAM_IDENTITY_DIR = path.join(dir, 'id');
  const disposers = [];
  const invokePet = async (petPath) => {
    const routes = new Map();
    const ctx = {
      tools: { register: () => () => {} },
      webServer: {
        register: (route) => { routes.set(route.path, route); return () => {}; },
        getOrigin: () => 'http://127.0.0.1:9999',
      },
      get: () => null,
      effect: (fn) => { disposers.push(fn); },
      logger: { info() {}, warn() {}, error() {} },
    };
    applyBoardPlugin(ctx, { boardUrl: 'http://127.0.0.1:1', petImage: petPath, workerMode: 'off' });
    const route = routes.get('/api/board/ui/pet.png');
    assert.ok(route, '应注册 /api/board/ui/pet.png');
    let statusCode = 0;
    let headers = {};
    const res = {
      writeHead(code, hdrs) { statusCode = code; headers = hdrs || {}; },
      setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
      end() {},
    };
    await route.handler({ method: 'GET', url: '/api/board/ui/pet.png', headers: { host: '127.0.0.1:9999' }, socket: { remoteAddress: '127.0.0.1' } }, res);
    return { statusCode, headers };
  };
  try {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const webpBytes = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const cases = [
      ['pet.png', 'image/png', pngBytes],
      ['pet.jpg', 'image/jpeg', jpgBytes],
      ['pet.jpeg', 'image/jpeg', jpgBytes],
      ['pet.webp', 'image/webp', webpBytes],
    ];
    for (const [name, expectedMime, bytes] of cases) {
      const f = path.join(dir, name);
      fs.writeFileSync(f, bytes);
      const r = await invokePet(f);
      assert.equal(r.statusCode, 200, name);
      assert.equal(r.headers['content-type'], expectedMime, name);
    }
    // 伪造扩展名（.png 但内容为纯文本/JSON）必须被魔数校验拒绝
    const forged = path.join(dir, 'forged.png');
    fs.writeFileSync(forged, '{"not":"a png"}', 'utf8');
    const rForged = await invokePet(forged);
    assert.equal(rForged.statusCode, 404, '伪造扩展名的非图片内容应返回 404');

    // 目录伪装 .png 必须被 fstat/isFile 拒绝
    const fakeDir = path.join(dir, 'dir.png');
    fs.mkdirSync(fakeDir);
    const rDir = await invokePet(fakeDir);
    assert.equal(rDir.statusCode, 404, '目录路径应返回 404');

    // 非法扩展名拒绝
    const bad = path.join(dir, 'secret.json');
    fs.writeFileSync(bad, '{"secret":1}', 'utf8');
    const rBad = await invokePet(bad);
    assert.equal(rBad.statusCode, 404, '非法扩展名应返回 404');

    // 符号链接拒绝（Windows 非管理员可能无 symlink 权限，按需尝试）
    const linkPath = path.join(dir, 'link.png');
    let linkCreated = false;
    try {
      fs.symlinkSync(path.join(dir, 'pet.png'), linkPath);
      linkCreated = true;
    } catch { /* ignore if OS disallows symlink */ }
    if (linkCreated) {
      const rLink = await invokePet(linkPath);
      assert.equal(rLink.statusCode, 404, '符号链接应返回 404');
    }
  } finally {
    for (const fn of disposers) { try { fn(); } catch { /* ignore */ } }
    if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR;
    else process.env.DSH_TEAM_STATE_DIR = prevState;
    if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR;
    else process.env.DSH_TEAM_IDENTITY_DIR = prevId;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TA-12: check-ui-post-headers 顶层属性解析拒绝嵌套 body 伪造 credentials，合法调用放行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ta12-'));
  const checker = path.join(ROOT, 'scripts', 'check-ui-post-headers.mjs');
  const runCheck = (name, code) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, code, 'utf8');
    return spawnSync(process.execPath, [checker, f, '--json'], { encoding: 'utf8' });
  };
  try {
    // 08-nested-creds-fn: 顶层无 credentials，仅在 body 嵌套对象内出现 credentials:'same-origin' → 必须拒绝
    const r08 = runCheck('08-nested-creds-fn.mjs', `
      export function send() {
        return fetch('/api/board/ui/act', {
          method: 'POST',
          headers: { 'x-dsh-team-ui': '1', 'content-type': 'application/json' },
          body: JSON.stringify({ credentials: 'same-origin' }),
        });
      }
    `);
    assert.equal(r08.status, 1, '嵌套 body 中的 credentials 不得放行');
    const v08 = JSON.parse(r08.stdout);
    assert.ok(v08.some((v) => v.reason === 'missing-same-origin-credentials'), r08.stdout);

    // 09-note-not-headers: 无顶层 headers，仅在 note 字符串里出现头名 → 必须拒绝
    const r09 = runCheck('09-note-not-headers.mjs', `
      export function send() {
        return fetch('/api/board/ui/act', {
          method: 'POST',
          note: 'x-dsh-team-ui content-type',
          credentials: 'same-origin',
        });
      }
    `);
    assert.equal(r09.status, 1, '无顶层 headers 不得由其他属性字符串满足');
    const v09 = JSON.parse(r09.stdout);
    assert.ok(v09.some((v) => v.reason === 'missing-ui-header'));
    assert.ok(v09.some((v) => v.reason === 'missing-content-type'));

    // 10-valid-order: 合法调用（credentials 在 headers 前或后）必须通过
    const r10 = runCheck('10-valid-order.mjs', `
      export function sendA() {
        return fetch('/api/board/ui/a', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'x-dsh-team-ui': '1', 'content-type': 'application/json' },
          body: '{}',
        });
      }
      export function sendB() {
        return fetchImpl('/api/board/ui/b', {
          method: 'PATCH',
          headers: Object.assign({}, UI_HEADERS, { 'content-type': 'application/json' }),
          credentials: 'same-origin',
        });
      }
    `);
    assert.equal(r10.status, 0, `合法调用应通过: ${r10.stdout}\n${r10.stderr}`);

    // P3-1: headers 属性值含 x-dsh-team-ui/content-type 字样不得假放行
    const r11 = runCheck('11-value-spoof.mjs', `
      export function send() {
        return fetch('/api/board/ui/act', {
          method: 'POST',
          headers: { 'x-note': 'x-dsh-team-ui content-type' },
          credentials: 'same-origin',
        });
      }
    `);
    assert.equal(r11.status, 1, 'header 值文本不得满足键名检查');
    const v11 = JSON.parse(r11.stdout);
    assert.ok(v11.some((v) => v.reason === 'missing-ui-header'), r11.stdout);
    assert.ok(v11.some((v) => v.reason === 'missing-content-type'), r11.stdout);

    // P3-1: 嵌套对象内含头名不得假放行
    const r12 = runCheck('12-nested-header-obj.mjs', `
      export function send() {
        return fetch('/api/board/ui/act', {
          method: 'POST',
          headers: { nested: { 'x-dsh-team-ui': '1', 'content-type': 'application/json' } },
          credentials: 'same-origin',
        });
      }
    `);
    assert.equal(r12.status, 1, '嵌套 header 对象不得满足顶层键名检查');

    // P3-1: 合法 spread 与 Object.assign 顺序均应放行
    const r13 = runCheck('13-valid-spread.mjs', `
      export function sendSpread() {
        return fetch('/api/board/ui/c', {
          method: 'POST',
          headers: { ...UI_HEADERS, 'content-type': 'application/json' },
          credentials: 'same-origin',
        });
      }
    `);
    assert.equal(r13.status, 0, `合法 spread 应通过: ${r13.stdout}\n${r13.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-1: MR-09 结构化解析 CI workflow，拦截 job 级 DSH_ALLOW_SHARE_SKIP 与注释伪匹配', () => {
  const realCi = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'plugcheck.yml'), 'utf8');
  const parsed = parseWorkflowSteps(realCi);
  assert.ok(!Object.prototype.hasOwnProperty.call(parsed.jobEnv, 'DSH_ALLOW_SHARE_SKIP'), '真实 CI 不应含 job 级 share skip');
  const deployStep = parsed.steps.find((s) => s.run.includes('scripts/deploy/check-deploy-defaults.mjs'));
  assert.ok(deployStep && deployStep.env.DSH_ALLOW_SHARE_SKIP === '1', 'check-deploy-defaults 步骤应显式设 step 级 env');
  assert.ok(parsed.steps.some((s) => s.run.includes('scripts/worker/check-identifiers.mjs')), 'CI 应含 check-identifiers 可执行步骤');

  // 构造漂移 workflow：仅在注释/name 中出现命令、且带 job 级 DSH_ALLOW_SHARE_SKIP → 解析器必须准确暴露
  const drifted = `
jobs:
  self-check:
    env:
      DSH_ALLOW_SHARE_SKIP: '1'
    steps:
      - name: node scripts/worker/check-identifiers.mjs
        run: echo noop
      # - run: node scripts/worker/pack-check.mjs
`;
  const dp = parseWorkflowSteps(drifted);
  assert.equal(dp.jobEnv.DSH_ALLOW_SHARE_SKIP, '1');
  assert.ok(!dp.steps.some((s) => s.run.includes('check-identifiers.mjs')), 'step name 不得冒充可执行 run');
  assert.ok(!dp.steps.some((s) => s.run.includes('pack-check.mjs')), '注释行不得冒充可执行 run');

  // 真实仓库 MR-09 必须 PASS
  const mr = runMaintenanceRules(ROOT);
  const mr09 = mr.results.find((r) => r.id === 'MR-09');
  assert.ok(mr09 && mr09.ok, `MR-09 应通过：${JSON.stringify(mr09)}`);
});

test('P3-2: getPythonExe 在显式无效 DSH_PYTHON 时抛明确错误且不回显路径，未设置时行为不变', () => {
  const badPath = 'no-such-python-sentinel-999';
  assert.throws(
    () => getPythonExe({ DSH_PYTHON: badPath }, process.platform),
    (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /DSH_PYTHON/);
      assert.ok(!err.message.includes(badPath), '报错不得回显原始环境变量值');
      return true;
    },
  );
  // 子进程实测模块导入时同样 fail-closed（不静默回落 python.exe）
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "import './test/helper/python.mjs'"],
    { cwd: ROOT, env: { ...process.env, DSH_PYTHON: badPath }, encoding: 'utf8' },
  );
  assert.notEqual(child.status, 0, '显式无效 DSH_PYTHON 导入 helper 必须非零退出');
  assert.match(child.stderr, /DSH_PYTHON/);
  assert.ok(!child.stderr.includes(badPath));

  // 未设置 DSH_PYTHON 时不抛错
  const fallback = getPythonExe({}, process.platform);
  assert.ok(typeof fallback === 'string' && fallback.length > 0);
});

test('P3-4: check-identifiers --generic-only 显式 opt-in 检出通用模式且默认不误报', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-p34-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'sample.txt'), ['ip=192.168.77.88', 'unc=\\\\demo-host\\share\\a', 'uri=file:///D:/demo/x.js'].join('\n'), 'utf8');
    spawnSync('git', ['add', 'sample.txt'], { cwd: dir });

    const genRes = runIdentifierCheck({ root: dir, genericOnly: true });
    assert.equal(genRes.ok, false);
    assert.ok(genRes.hits.some((h) => h.includes('generic-rfc1918')));
    assert.ok(genRes.hits.some((h) => h.includes('generic-unc-path')));
    assert.ok(genRes.hits.some((h) => h.includes('generic-file-uri')));

    fs.writeFileSync(path.join(dir, 'sample.txt'), 'clean text only\n', 'utf8');
    const cleanRes = runIdentifierCheck({ root: dir, genericOnly: true });
    assert.equal(cleanRes.ok, true);
    assert.equal(cleanRes.hits.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P3-5a: sanitizeTraceLine 整头脱敏多段 Cookie 与 Set-Cookie', () => {
  const multi = sanitizeTraceLine('req Cookie: sid=alpha1; csrf=beta2; theme=dark\nkeep=visible');
  assert.ok(!multi.includes('alpha1') && !multi.includes('beta2') && !multi.includes('theme=dark'), multi);
  assert.ok(multi.includes('Cookie: <redacted>'), multi);
  assert.ok(multi.includes('keep=visible'), multi);

  const setCookie = sanitizeTraceLine('Set-Cookie: sess=gamma3; Path=/; HttpOnly');
  assert.ok(!setCookie.includes('gamma3') && !setCookie.includes('HttpOnly'), setCookie);
  assert.ok(setCookie.includes('Set-Cookie: <redacted>'), setCookie);
});

test('NEW-03: sanitizeTraceLine 先脱敏 secret/active 字面量再脱敏 home 路径，dispose 释放 active 引用', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-new03-'));
  const synthHome = path.join(tmpDir, 'night-home');
  fs.mkdirSync(synthHome, { recursive: true });
  const prev = {
    state: process.env.DSH_TEAM_STATE_DIR,
    id: process.env.DSH_TEAM_IDENTITY_DIR,
    home: process.env.HOME,
    userProfile: process.env.USERPROFILE,
    ui: process.env.DSH_UI_SESSION_TOKEN,
    solo: process.env.DSH_TEAM_SOLO,
  };
  const makeCtx = () => {
    const routes = new Map();
    return {
      routes,
      ctx: {
        tools: { register: () => () => {} },
        webServer: {
          register: (route) => { routes.set(route.path, route); return () => {}; },
          getOrigin: () => 'http://127.0.0.1:9999',
        },
        get: () => null,
        effect: () => {},
        logger: { info() {}, warn() {}, error() {} },
      },
    };
  };
  const restoreEnv = () => {
    for (const [key, val] of [
      ['DSH_TEAM_STATE_DIR', prev.state],
      ['DSH_TEAM_IDENTITY_DIR', prev.id],
      ['HOME', prev.home],
      ['USERPROFILE', prev.userProfile],
      ['DSH_UI_SESSION_TOKEN', prev.ui],
      ['DSH_TEAM_SOLO', prev.solo],
    ]) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };
  let cleanup1 = null;
  let cleanup2 = null;
  try {
    process.env.HOME = synthHome;
    process.env.USERPROFILE = synthHome;
    process.env.DSH_TEAM_STATE_DIR = path.join(tmpDir, 'state1');
    process.env.DSH_TEAM_IDENTITY_DIR = path.join(tmpDir, 'id1');
    process.env.DSH_UI_SESSION_TOKEN = `NtUiPrefix${synthHome}NtUiTail8822`;
    const uiToken = process.env.DSH_UI_SESSION_TOKEN;
    const cfgToken = `NtCfgPrefix${synthHome}NtCfgTail9911`;
    const c1 = makeCtx();
    cleanup1 = applyBoardPlugin(c1.ctx, {
      token: cfgToken,
      boardUrl: 'http://127.0.0.1:1',
      petImage: path.join(ROOT, 'assets', 'pet.png'),
      workerMode: 'off',
    });
    const outCfg = sanitizeTraceLine(`cfg-active ${cfgToken} end`);
    assert.ok(outCfg.includes('cfg-active <redacted> end'), `cfg active token 必须整段脱敏: ${outCfg}`);
    assert.equal(outCfg.includes('NtCfgPrefix') || outCfg.includes('NtCfgTail9911'), false, `cfg active token 不得残留前后缀: ${outCfg}`);
    const outUi = sanitizeTraceLine(`ui-active ${uiToken} end`);
    assert.ok(outUi.includes('ui-active <redacted> end'), `UI session token 必须整段脱敏: ${outUi}`);
    assert.equal(outUi.includes('NtUiPrefix') || outUi.includes('NtUiTail8822'), false, `UI session token 不得残留前后缀: ${outUi}`);
    cleanup1();
    cleanup1 = null;
    const afterCfg = sanitizeTraceLine(`cfg-active ${cfgToken} end`);
    const afterUi = sanitizeTraceLine(`ui-active ${uiToken} end`);
    assert.ok(afterCfg.includes('NtCfgPrefix<home>NtCfgTail9911'), `dispose 后 cfg active 引用必须释放: ${afterCfg}`);
    assert.ok(afterUi.includes('NtUiPrefix<home>NtUiTail8822'), `dispose 后 UI active 引用必须释放: ${afterUi}`);

    const state2 = path.join(tmpDir, 'state2');
    fs.mkdirSync(state2, { recursive: true });
    const soloToken = 'NtSoloActiveVal12345';
    fs.writeFileSync(path.join(state2, 'config.json'), JSON.stringify({
      token: soloToken,
      solo: true,
      boardUrl: 'http://127.0.0.1:1',
    }));
    process.env.DSH_TEAM_STATE_DIR = state2;
    process.env.DSH_TEAM_IDENTITY_DIR = path.join(tmpDir, 'id2');
    delete process.env.DSH_TEAM_SOLO;
    const c2 = makeCtx();
    cleanup2 = applyBoardPlugin(c2.ctx, {
      petImage: path.join(ROOT, 'assets', 'pet.png'),
      workerMode: 'off',
    });
    let soloLive = false;
    for (let i = 0; i < 60; i += 1) {
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(state2, 'config.json'), 'utf8'));
        if (saved.token === soloToken && saved.boardUrl && saved.boardUrl !== 'http://127.0.0.1:1') { soloLive = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(soloLive, true, 'solo 板子应已启动并把真实地址写回临时存档');
    const outSolo = sanitizeTraceLine(`solo-active ${soloToken} end`);
    assert.ok(outSolo.includes('solo-active <redacted> end'), `solo token 必须整段脱敏: ${outSolo}`);
    assert.equal(outSolo.includes(soloToken), false, `solo token 不得残留: ${outSolo}`);
    cleanup2();
    cleanup2 = null;
    const afterSolo = sanitizeTraceLine(`solo-active ${soloToken} end`);
    assert.ok(afterSolo.includes(soloToken), `dispose 后 solo active 引用必须释放: ${afterSolo}`);
  } finally {
    try { cleanup1?.(); } catch { /* ignore */ }
    try { cleanup2?.(); } catch { /* ignore */ }
    restoreEnv();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P2-1b: MR-09 严格单行 token 匹配，拒绝 echo 前缀、shell 控制符与未知/拼错/重复 flag', () => {
  const identSpec = { exe: 'node', target: 'scripts/worker/check-identifiers.mjs', requiredFlags: [], optionalFlags: ['--require-rules'] };
  assert.equal(matchStrictStep('node scripts/worker/check-identifiers.mjs', identSpec), true);
  assert.equal(matchStrictStep('node scripts/worker/check-identifiers.mjs --require-rules', identSpec), true);
  assert.equal(matchStrictStep('node scripts/worker/check-identifiers.mjs --require-rules --require-rules', identSpec), false);
  assert.equal(matchStrictStep('node scripts/worker/check-identifiers.mjs --bogus-flag', identSpec), false);
  assert.equal(matchStrictStep('echo node scripts/worker/check-identifiers.mjs', identSpec), false);
  assert.equal(matchStrictStep('node scripts/worker/check-identifiers.mjs || true', identSpec), false);
  assert.equal(matchStrictStep('node scripts/worker/check-identifiers.mjs; true', identSpec), false);
  assert.equal(matchStrictStep('node scripts/worker/check-identifiers.mjs $(true)', identSpec), false);

  // 复制候选仓库到临时目录，逐个注入 6 类 W3c 负例 + 重复 flag，验证 runMaintenanceRules MR-09 全部拒绝
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mr09-strict-'));
  try {
    const fixture = path.join(tmpDir, 'repo');
    fs.cpSync(ROOT, fixture, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(ROOT, src);
        if (!rel) return true;
        const first = rel.split(path.sep)[0];
        return !['.git', 'node_modules', 'coverage', 'install-manifest.json', '_runtime.log', '.internal-identifiers.local.json'].includes(first);
      },
    });
    const wfPath = path.join(fixture, '.github', 'workflows', 'plugcheck.yml');
    const orig = fs.readFileSync(wfPath, 'utf8');
    const NL = '\n';
    // P1-01/P0-02：CI 的 check-identifiers / pack-check 已强制 --require-rules，负例以当前严格行为基线。
    const identRun = 'run: node scripts/worker/check-identifiers.mjs --require-rules' + NL;
    const packRun = 'run: node scripts/worker/pack-check.mjs --require-rules' + NL;
    const deployRun = 'run: node scripts/deploy/check-deploy-defaults.mjs' + NL;
    assert.ok(orig.includes(identRun), '当前 CI 必须包含 check-identifiers --require-rules 严格步骤');
    assert.ok(orig.includes(packRun), '当前 CI 必须包含 pack-check --require-rules 严格步骤');

    const negatives = [
      ['ident-bogus-flag', orig.replace(identRun, 'run: node scripts/worker/check-identifiers.mjs --bogus-flag' + NL)],
      ['ident-echo-prefix', orig.replace(identRun, 'run: echo node scripts/worker/check-identifiers.mjs --require-rules' + NL)],
      ['ident-or-true', orig.replace(identRun, 'run: node scripts/worker/check-identifiers.mjs --require-rules || true' + NL)],
      ['ident-missing-required-rule', orig.replace(identRun, 'run: node scripts/worker/check-identifiers.mjs' + NL)],
      ['pack-echo-prefix', orig.replace(packRun, 'run: echo node scripts/worker/pack-check.mjs --require-rules' + NL)],
      ['pack-typo-flag', orig.replace(packRun, 'run: node scripts/worker/pack-check.mjs --require-rulez' + NL)],
      ['pack-missing-required-rule', orig.replace(packRun, 'run: node scripts/worker/pack-check.mjs' + NL)],
      ['deploy-or-true', orig.replace(deployRun, 'run: node scripts/deploy/check-deploy-defaults.mjs || true' + NL)],
      ['ident-dup-flag', orig.replace(identRun, 'run: node scripts/worker/check-identifiers.mjs --require-rules --require-rules' + NL)],
    ];
    for (const [name, mutated] of negatives) {
      assert.notEqual(mutated, orig, `负例 ${name} 替换未生效`);
      fs.writeFileSync(wfPath, mutated, 'utf8');
      const res = runMaintenanceRules(fixture);
      const mr09 = res.results.find((r) => r.id === 'MR-09');
      assert.equal(mr09 && mr09.ok, false, `MR-09 必须拒绝负例 ${name}，实得：${JSON.stringify(mr09)}`);
    }

    for (const [name, validWf] of [
      ['orig', orig],
    ]) {
      fs.writeFileSync(wfPath, validWf, 'utf8');
      const res = runMaintenanceRules(fixture);
      const mr09 = res.results.find((r) => r.id === 'MR-09');
      assert.equal(mr09 && mr09.ok, true, `MR-09 应放行合法用例 ${name}，实得：${JSON.stringify(mr09)}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
