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
import { apply as applyBoardPlugin } from '../../lib/index.js';
import { resolvePythonExe } from '../helper/python.mjs';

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
    const cases = [
      ['pet.png', 'image/png'],
      ['pet.jpg', 'image/jpeg'],
      ['pet.jpeg', 'image/jpeg'],
      ['pet.webp', 'image/webp'],
    ];
    for (const [name, expectedMime] of cases) {
      const f = path.join(dir, name);
      fs.writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const r = await invokePet(f);
      assert.equal(r.statusCode, 200, name);
      assert.equal(r.headers['content-type'], expectedMime, name);
    }
    const bad = path.join(dir, 'secret.json');
    fs.writeFileSync(bad, '{"secret":1}', 'utf8');
    const rBad = await invokePet(bad);
    assert.equal(rBad.statusCode, 404, '非法扩展名应返回 404');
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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
