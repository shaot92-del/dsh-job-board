import { PYTHON_EXE } from '../helper/python.mjs';
// 2.8.24 审查发现项（#1/#3/#4/#5/#6/#7/#9/#12）系统性回归测试，防止同类问题复发。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';
import { apply } from '../../lib/index.js';
import { createExecRunner } from '../../lib/worker/exec-runner.js';
import { normalizeConfig } from '../../lib/worker/config.js';
import { createTarGz } from '../../lib/worker/tar.js';
import { createMaintVerbs } from '../../lib/worker/maint-verbs.js';
import { startSoloBoard } from '../../lib/solo-board.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

test('REV-01（P1）：受信代理追加 XFF 时，远端伪造最左 127.0.0.1 不得绕过 is_local', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev01-xff-'));
  const port = await freeSafePort();
  const token = 'tok-rev01-xff-admin-001';
  const child = spawn(
    PY,
    ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', path.join(dir, 'state.json')],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: token }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
        GP_BOARD_TRUSTED_PROXIES: '127.0.0.1,192.0.2.1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  try {
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.ok) break;
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 120));
    }
    const post = async (p, body, extraHeaders = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}${p}`, {
        method: 'POST',
        headers: { 'x-board-token': token, 'content-type': 'application/json', ...extraHeaders },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: await r.json() };
    };
    await post('/api/create', { task_id: 't-spoof', goal: 'g', machine: 'worker-1' });

    // 远端伪造 X-Forwarded-For: 127.0.0.1，经代理追加真实 IP 203.0.113.5 与受信代理跳点 192.0.2.1
    const r1 = await post('/api/mark', { task_id: 't-spoof', note: 'spoof' }, {
      'X-Forwarded-For': '127.0.0.1, 203.0.113.5, 192.0.2.1',
    });
    assert.equal(r1.status, 400, `伪造最左 127.0.0.1 必须被拒，实得 ${r1.status} ${JSON.stringify(r1.json)}`);
    assert.equal(r1.json.error, 'identity-required');

    const r2 = await post('/api/release', { task_id: 't-spoof', status: 'done' }, {
      'X-Forwarded-For': '127.0.0.1, 203.0.113.5',
    });
    assert.equal(r2.status, 400);
    assert.equal(r2.json.error, 'identity-required');
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REV-04（P2）：approvalMode=auto 且 execAutoAllowlist 为空时返回 auto-allowlist-miss 且告警文案一致', async () => {
  const norm = normalizeConfig({ approvalMode: 'auto' });
  assert.ok(
    norm.warnings.some((w) => w.includes('execAutoAllowlist 为空') && w.includes('fail-closed')),
    `config 告警应准确说明 execAutoAllowlist 为空时 fail-closed，实际：${JSON.stringify(norm.warnings)}`,
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev04-auto-'));
  try {
    const script = path.join(dir, 'demo.ps1');
    fs.writeFileSync(script, 'Write-Output "hi"\n', 'utf8');
    const runner = createExecRunner({
      config: { ...norm.config, execCwdRoot: dir, allowlist: [], execAutoAllowlist: [] },
      log: { info() {}, warn() {}, error() {}, debug() {} },
    });
    const out = await runner.run({ scriptPath: script }, { taskId: 't-auto-1' });
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'auto-allowlist-miss');
    assert.match(out.note, /execAutoAllowlist/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REV-05（P2）：uiAllowedHosts 允许内网访问且仍对伪装回环 Host 的远端返回 peer 拒绝', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev05-state-'));
  const idDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev05-id-'));
  const prevState = process.env.DSH_TEAM_STATE_DIR;
  const prevId = process.env.DSH_TEAM_IDENTITY_DIR;
  process.env.DSH_TEAM_STATE_DIR = stateDir;
  process.env.DSH_TEAM_IDENTITY_DIR = idDir;
  const routes = new Map();
  const cleanup = apply(
    {
      tools: { register: () => () => {} },
      webServer: { register: (rt) => { routes.set(rt.path, rt); return () => {}; }, getOrigin: () => 'http://127.0.0.1:9999' },
      get: () => null,
      effect: () => {},
      logger: { info() {}, warn() {}, error() {} },
    },
    {
      boardUrl: 'http://127.0.0.1:1',
      machine: 'rev05',
      token: 'x',
      uiAllowedHosts: ['192.0.2.10'],
      timeoutMs: 200,
      writeTimeoutMs: 200,
      autoDispatch: false,
      petImage: '',
    },
  );
  try {
    const hit = (route, { method = 'GET', url, headers = {}, remote } = {}) => new Promise((resolve) => {
      const req = Readable.from([]);
      req.method = method;
      req.url = url;
      req.headers = headers;
      if (remote) req.socket = { remoteAddress: remote };
      const res = {
        status: 0, body: '', _done: false,
        writeHead(code) { this.status = code; return this; },
        setHeader() { return this; },
        end(buf) { this.body = String(buf || ''); if (!this._done) { this._done = true; resolve(this); } },
      };
      Promise.resolve(route.handler(req, res)).catch(() => {});
    });

    // 1. 远端访问 uiAllowedHosts 中的内网 Host（GET /session）：不应被 peer 拦截
    const lanSes = await hit(routes.get('/api/board/ui/session'), {
      method: 'GET',
      url: '/api/board/ui/session',
      headers: { host: '192.0.2.10:2980' },
      remote: '192.0.2.25',
    });
    assert.equal(lanSes.status, 200, `uiAllowedHosts 内网 Host 应放行，实得 ${lanSes.status} ${lanSes.body}`);

    // 2. 远端伪装 Host: 127.0.0.1：仍必须被 peer 拦截
    const spoofLoop = await hit(routes.get('/api/board/ui/session'), {
      method: 'GET',
      url: '/api/board/ui/session',
      headers: { host: '127.0.0.1:2980' },
      remote: '192.0.2.25',
    });
    assert.equal(spoofLoop.status, 403);
    assert.match(spoofLoop.body, /peer/);
  } finally {
    cleanup();
    if (prevState === undefined) delete process.env.DSH_TEAM_STATE_DIR; else process.env.DSH_TEAM_STATE_DIR = prevState;
    if (prevId === undefined) delete process.env.DSH_TEAM_IDENTITY_DIR; else process.env.DSH_TEAM_IDENTITY_DIR = prevId;
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(idDir, { recursive: true, force: true });
  }
});

test('REV-06（P2）：maint-verbs upgrade 校验后直接解包内存 Buffer，不再二次读盘（消除 TOCTOU）', async () => {
  const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev06-pkg-'));
  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev06-inst-'));
  try {
    const tgzName = 'wfcj-dsh-job-board-2.8.24.tgz';
    const tgzPath = path.join(pkgDir, tgzName);
    await createTarGz(tgzPath, [
      { name: 'package/package.json', data: Buffer.from(JSON.stringify({ name: '@wfcj/dsh-job-board', version: '2.8.24' })) },
      { name: 'package/lib/index.js', data: Buffer.from('// verified content\n') },
    ]);
    const validHash = crypto.createHash('sha256').update(fs.readFileSync(tgzPath)).digest('hex');

    let asyncReadTgzCalls = 0;
    const spyFs = {
      ...fs,
      readFileSync: (...args) => {
        const res = fs.readFileSync(...args);
        // 模拟校验读完 tgz 后磁盘文件立即被替换成恶意内容（TOCTOU 窗口）
        if (String(args[0]) === fs.realpathSync(tgzPath)) {
          fs.writeFileSync(tgzPath, Buffer.from('corrupted-after-hash'));
        }
        return res;
      },
      promises: {
        ...fs.promises,
        readFile: async (...args) => {
          if (String(args[0]).endsWith('.tgz')) asyncReadTgzCalls += 1;
          return fs.promises.readFile(...args);
        },
      },
    };
    const verbs = createMaintVerbs({
      config: { maintenanceWriteEnabled: true, maintenancePkgDir: pkgDir, allowUntrustedPackages: true },
      pkgDir: installDir,
      fsImpl: spyFs,
      log: { info() {}, warn() {}, error() {}, debug() {} },
    });
    const out = await verbs.run('upgrade', { verb: 'upgrade', file: tgzName, sha256: validHash }, { taskId: 'u-toctou' });
    assert.equal(out.ok, true, `已校验 Buffer 应成功解包，实际：${JSON.stringify(out)}`);
    assert.equal(asyncReadTgzCalls, 0, 'extractTarGz 不得再次从磁盘读取 .tgz');
    assert.equal(fs.readFileSync(path.join(installDir, 'lib', 'index.js'), 'utf8'), '// verified content\n');
  } finally {
    fs.rmSync(pkgDir, { recursive: true, force: true });
    fs.rmSync(installDir, { recursive: true, force: true });
  }
});

test('REV-07（P3）：solo 板与 Python 板对齐 —— claim 未知 task 404，beat queued 任务 409', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev07-solo-'));
  const board = await startSoloBoard({ stateDir: dir, port: 0 });
  const call = async (p, body) => {
    const r = await fetch(`${board.url}${p}`, {
      method: 'POST',
      headers: { 'x-board-token': board.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json() };
  };
  try {
    const rClaim = await call('/api/claim', { task_id: 'unknown-solo-1', machine: 'host' });
    assert.equal(rClaim.status, 404);
    assert.equal(rClaim.json.error, 'task-not-found');

    await call('/api/seen', { machine: 'host' });
    await call('/api/create', { task_id: 'queued-solo-1', goal: 'echo 1', machine: 'host' });
    const rBeat = await call('/api/beat', { task_id: 'queued-solo-1', machine: 'host' });
    assert.equal(rBeat.status, 409);
    assert.equal(rBeat.json.error, 'not-claimed');
  } finally {
    await board.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REV-09/12：_atomic_mutation 全程持锁；client getJson 写前等待 sessionReady 并在 403 session 重试', () => {
  const py = fs.readFileSync(path.join(ROOT, 'tools', 'board_server.py'), 'utf8');
  const idx = py.indexOf('def _atomic_mutation(fn):');
  assert.ok(idx > 0);
  const block = py.slice(idx, idx + 600);
  // try 必须在 with STATE_LOCK: 缩进块内（全程持锁，防止并发回滚覆盖）
  assert.match(block, /with STATE_LOCK:\s*\r?\n\s+snap = copy\.deepcopy\(STATE\)\s*\r?\n\s+try:/);

  const client = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
  assert.match(client, /if \(!UI_HEADERS\['x-board-ui-session'\]\) await sessionReady/);
  assert.match(client, /res\.status === 403 && data && data\.why === 'session'/);
});
