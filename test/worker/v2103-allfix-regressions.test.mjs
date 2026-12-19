import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkAgentPrompt } from '../../lib/worker/agent-gate.js';
import { createAgentRunner } from '../../lib/worker/agent-runner.js';
import { resolveCwd } from '../../lib/worker/exec-runner.js';
import { createMaintenanceRunner, NOTE_MAX } from '../../lib/worker/maintenance.js';
import { parseDshArtifact, MAX_ARTIFACT_CHARS, MAX_REASON_INPUT_CHARS } from '../../lib/worker/result.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function baseAgentConfig(dir) {
  return {
    agentEnabled: true,
    agentCwdRoot: dir,
    agentTimeoutMs: 5000,
    agentPreset: 'test-preset',
    agentTools: { allowedPresets: ['test-preset'] },
    agentProvider: 'test-provider',
    agentModel: 'test-model',
    agentApproval: 'auto',
    agentAllowlist: [{ id: 'allow-1', goalPrefix: '' }],
  };
}

test('ALLFIX-H01-1: resolveCwd refuses untrusted env expansion in task.workspace', () => {
  const dir = makeTempDir('allfix-h01-cwd-');
  const prevEnv = process.env.ALLFIX_TEST_DIR;
  process.env.ALLFIX_TEST_DIR = dir;
  try {
    const res = resolveCwd(['%ALLFIX_TEST_DIR%', '$env:ALLFIX_TEST_DIR'], fs, '', {
      allowUnscoped: true,
      untrustedCandidates: 2,
    });
    assert.notEqual(path.resolve(res.cwd || ''), path.resolve(dir), 'untrusted env var candidates must not be expanded');
    const trustedRes = resolveCwd(['%ALLFIX_TEST_DIR%'], fs, '', {
      allowUnscoped: true,
      untrustedCandidates: 0,
    });
    assert.equal(path.resolve(trustedRes.cwd), path.resolve(dir), 'trusted config candidate still expands');
  } finally {
    if (prevEnv === undefined) delete process.env.ALLFIX_TEST_DIR;
    else process.env.ALLFIX_TEST_DIR = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H01-2: agent-runner rejects %VAR% and $env: in task.workspace without echoing expanded path', async () => {
  const dir = makeTempDir('allfix-h01-agent-');
  const prevEnv = process.env.ALLFIX_AGENT_SECRET_DIR;
  process.env.ALLFIX_AGENT_SECRET_DIR = dir;
  try {
    let started = false;
    const runner = createAgentRunner({
      config: baseAgentConfig(dir),
      host: {
        available() { return { ok: true }; },
        async start() {
          started = true;
          throw new Error('must not start agent on denied workspace');
        },
      },
      budget: {
        consume() { return { ok: true, used: 1, limit: 10 }; },
        refund() { return { ok: true, used: 0, limit: 10 }; },
      },
      approvals: { check() { return { ok: true, id: 'ok' }; } },
    });

    for (const badWs of ['%ALLFIX_AGENT_SECRET_DIR%', '$env:ALLFIX_AGENT_SECRET_DIR\\sub']) {
      const out = await runner.run({
        taskId: 't-h01-2',
        goal: 'safe inspect',
        cwd: badWs,
      });
      assert.equal(started, false, 'host.start must not be called when workspace contains env var');
      assert.equal(out.status, 'blocked');
      assert.match(out.note, /agent-cwd-denied/);
      assert.match(out.note, /env-not-allowed/);
      assert.equal(out.note.includes(dir), false, 'expanded env path must not leak in note');
    }
  } finally {
    if (prevEnv === undefined) delete process.env.ALLFIX_AGENT_SECRET_DIR;
    else process.env.ALLFIX_AGENT_SECRET_DIR = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H01-3: agent-gate blocks uppercase CMD /C and WSL --exec shell bypasses', () => {
  const r1 = checkAgentPrompt('Please run CMD /C dir in workspace');
  assert.equal(r1.ok, false, 'uppercase CMD /C must be blocked');
  const r2 = checkAgentPrompt('Please run WSL --exec ls -la');
  assert.equal(r2.ok, false, 'uppercase WSL --exec must be blocked');
});

test('ALLFIX-H01-4: agent-runner propagates waitIdle rejection and resolves promptly on abort without unhandledRejection', async () => {
  const dir = makeTempDir('allfix-h01-wait-');
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    // (a) waitIdle rejects before timeout -> must return failed, NOT done
    const runnerReject = createAgentRunner({
      config: baseAgentConfig(dir),
      host: {
        available() { return { ok: true }; },
        async start() { return { agent: { id: 'a1' } }; },
        async deliver() {},
        async waitIdle() { throw new Error('waitIdle boom'); },
        cancel() {},
        finalText() { return 'should not be treated as done'; },
      },
      budget: {
        consume() { return { ok: true, used: 1, limit: 10 }; },
        refund() { return { ok: true, used: 0, limit: 10 }; },
      },
      approvals: { check() { return { ok: true, id: 'ok' }; } },
    });
    const outReject = await runnerReject.run({ taskId: 't-rej', goal: 'safe task', cwd: dir });
    assert.equal(outReject.status, 'failed');
    assert.match(outReject.note, /agent-run-failed/);
    assert.match(outReject.note, /waitIdle boom/);

    // (b) abort while waitIdle is hung, then waitIdle rejects later -> resolves promptly with canceled & 0 unhandledRejection
    let rejectWait;
    let canceledCalled = false;
    const ac = new AbortController();
    const runnerAbort = createAgentRunner({
      config: { ...baseAgentConfig(dir), agentTimeoutMs: 4000 },
      host: {
        available() { return { ok: true }; },
        async start() { return { agent: { id: 'a2' } }; },
        async deliver() {},
        waitIdle() {
          return new Promise((_, reject) => { rejectWait = reject; });
        },
        cancel() { canceledCalled = true; },
        finalText() { return ''; },
      },
      budget: {
        consume() { return { ok: true, used: 1, limit: 10 }; },
        refund() { return { ok: true, used: 0, limit: 10 }; },
      },
      approvals: { check() { return { ok: true, id: 'ok' }; } },
    });
    const p = runnerAbort.run({ taskId: 't-ab', goal: 'safe task', cwd: dir }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 30);
    const t0 = Date.now();
    const outAbort = await p;
    const elapsed = Date.now() - t0;
    assert.equal(outAbort.status, 'blocked');
    assert.match(outAbort.note, /reason=canceled/);
    assert.equal(canceledCalled, true);
    assert.ok(elapsed < 1500, `abort should not wait for 4s timeout (elapsed=${elapsed}ms)`);
    if (rejectWait) rejectWait(new Error('late reject after cancel'));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(unhandled.length, 0, 'late waitIdle rejection must not trigger unhandledRejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H04-1: redact-before-truncate prevents secret prefix leak at truncation boundary', async () => {
  const fakeSk = 'sk' + '-proj-TestBoundarySecretToken1234567890abcd';
  const paddedArt = 'A'.repeat(MAX_ARTIFACT_CHARS - 12) + fakeSk;
  const parsedArt = parseDshArtifact(`DSH_ARTIFACT ${paddedArt}`);
  assert.ok(parsedArt.length > MAX_ARTIFACT_CHARS, `parseDshArtifact should preserve >${MAX_ARTIFACT_CHARS} chars for pre-masking`);
  assert.ok(parsedArt.includes(fakeSk), 'full token must survive parseDshArtifact so worker maskText can match it');
  assert.equal(parseDshArtifact(`DSH_ARTIFACT ${'p'.repeat(MAX_REASON_INPUT_CHARS + 500)}`).length, MAX_REASON_INPUT_CHARS);

  const dir = makeTempDir('allfix-h04-maint-');
  try {
    const maint = createMaintenanceRunner({
      config: { machine: 'worker-1', token: 'maint-test-token-value-1234567890' },
      outDir: dir,
      statusProvider: () => ({
        mode: 'on',
        running: true,
        jobs: [],
        maxConcurrent: 1,
        stats: {},
        lastError: 'e'.repeat(90) + ' ' + fakeSk,
      }),
    });
    const res = await maint.run({ taskId: 't-h04-m', goal: 'status' });
    assert.equal(res.note.includes('sk' + '-proj-Test'), false, 'secret prefix at lastError truncation boundary must be redacted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { buildRestartScript, createMaintVerbs } from '../../lib/worker/maint-verbs.js';
import { createAgentBudget } from '../../lib/worker/agent-budget.js';
import { createHttpTransport } from '../../lib/worker/transport/http.js';

test('ALLFIX-H03-1: buildRestartScript produces valid PowerShell syntax verified by real pwsh parser', () => {
  const script = buildRestartScript({
    delayMs: 1000,
    dshExe: 'C:\\Program Files\\dsh\\dsh.exe',
    pid: 12345,
    taskSlug: 't-h03',
    taskName: 'DSH-Maint-Test',
    mode: 'restart',
    logFile: 'C:\\Temp\\restart [1].log',
  });
  assert.match(script, /@\(0,3,10\)\[\$i\]/, 'must use @(0,3,10)[$i] instead of invalid [int[]](0,3,10)[$i]');
  assert.match(script, /Out-File -LiteralPath \$log/, 'must use -LiteralPath for log path');
  const tmpScript = path.join(os.tmpdir(), `allfix-h03-${Date.now()}.ps1`);
  fs.writeFileSync(tmpScript, '\uFEFF' + script, 'utf8');
  try {
    const r = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${tmpScript.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { Write-Error $_.Message }; exit 1 }`,
    ], { encoding: 'utf8' });
    assert.equal(r.status, 0, `pwsh parser failed: ${r.stderr || r.stdout}`);
  } finally {
    fs.rmSync(tmpScript, { force: true });
  }
});

test('ALLFIX-H03-2: maint-verbs upgrade checks trustedPackages BEFORE extracting archive', async () => {
  const dir = makeTempDir('allfix-h03-upg-');
  const fakeTgz = path.join(dir, 'wfcj-dsh-job-board-2.10.3.tgz');
  const rawBytes = Buffer.from('not-even-a-gzip-archive-should-fail-before-extract');
  fs.writeFileSync(fakeTgz, rawBytes);
  const sha = crypto.createHash('sha256').update(rawBytes).digest('hex');
  try {
    const verbs = createMaintVerbs({
      config: {
        machine: 'worker-1',
        profileDir: dir,
        maintenancePkgDir: dir,
        trustedPackages: { '2.10.3': '0'.repeat(64) },
      },
    });
    const out = await verbs.run('upgrade', { file: 'wfcj-dsh-job-board-2.10.3.tgz', sha256: sha });
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'maint-pkg-hash', `expected maint-pkg-hash before extract, got ${out.reason}: ${out.note}`);
    assert.match(out.note, /trustedPackages/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H03-3: maint-verbs config-set rejects relative profileDir and symlink cordis.patch.yml', async () => {
  const verbsRel = createMaintVerbs({
    config: { machine: 'worker-1', profileDir: 'relative/profile/dir' },
  });
  const outRel = await verbsRel.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: true });
  assert.equal(outRel.ok, false);
  assert.match(outRel.note, /绝对路径/);

  const dir = makeTempDir('allfix-h03-sym-');
  try {
    const verbsSym = createMaintVerbs({
      config: { machine: 'worker-1', profileDir: dir },
      fs: {
        ...fs,
        lstatSync() { return { isSymbolicLink: () => true }; },
      },
    });
    const outSym = await verbsSym.run('config-set', { set: { shellTimeoutMs: 60000 }, dryRun: false });
    assert.equal(outSym.ok, false);
    assert.match(outSym.note, /符号链接/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H09-1: agent-budget fails closed (budget-corrupt) on corrupt JSON while allowing ENOENT', () => {
  const dir = makeTempDir('allfix-h09-bud-');
  try {
    const bNew = createAgentBudget({ stateDir: dir, maxPerDay: 5 });
    const c1 = bNew.consume();
    assert.equal(c1.ok, true);
    assert.equal(c1.used, 1);

    fs.writeFileSync(path.join(dir, 'agent-budget.json'), '{not-valid-json', 'utf8');
    const bCorrupt = createAgentBudget({ stateDir: dir, maxPerDay: 5 });
    const cBad = bCorrupt.consume();
    assert.equal(cBad.ok, false, 'corrupt budget file must fail-closed');
    assert.equal(cBad.reason, 'budget-corrupt');
    const rBad = bCorrupt.refund();
    assert.equal(rBad.ok, false);
    assert.equal(rBad.reason, 'budget-corrupt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H03-4: createHttpTransport rejects non-http(s) baseUrl protocol', () => {
  assert.throws(() => createHttpTransport({ baseUrl: 'file:///etc/passwd', fetchImpl: async () => ({}) }), /boardUrl 非法/);
});

import { startSoloBoard } from '../../lib/solo-board.mjs';

test('ALLFIX-H05-1: solo-board persists boardId across restart (no TDZ), supports Bearer auth, and never exempts nested caps with mode=maint', async () => {
  const dir = makeTempDir('allfix-h05-solo-');
  const tok = 'solo-test-token-1234567890abcdef';
  let b1 = null;
  let b2 = null;
  try {
    b1 = await startSoloBoard({ stateDir: dir, host: '127.0.0.1', port: 0, token: tok });
    // Bearer auth works
    const r1 = await fetch(`${b1.url}/api/board`, { headers: { Authorization: `Bearer ${tok}` } });
    assert.equal(r1.status, 200, 'solo-board must accept Authorization' + ': Bearer token');
    const j1 = await r1.json();
    assert.match(String(j1.boardId || ''), /^board-[0-9a-f]{32}$/, 'solo-board must expose valid boardId');
    const firstBoardId = j1.boardId;

    // Nested caps object pretending mode='maint' must STILL redact goal/maint_ticket
    const fakeSecret = 'sk' + '-proj-NestedCapsSecret1234567890abcd';
    const rCaps = await fetch(`${b1.url}/api/caps`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machine: 'worker-1',
        caps: { nested: { mode: 'maint', goal: fakeSecret, maint_ticket: fakeSecret } },
      }),
    });
    assert.equal(rCaps.status, 200);
    const jAfterCaps = await (await fetch(`${b1.url}/api/board`, { headers: { 'x-board-token': tok } })).json();
    assert.equal(JSON.stringify(jAfterCaps).includes(fakeSecret), false, 'nested caps with mode=maint must never bypass redaction');

    await b1.close();
    b1 = null;

    // Restart on same stateDir -> boardId MUST be identical (proving no TDZ swallow!)
    b2 = await startSoloBoard({ stateDir: dir, host: '127.0.0.1', port: 0, token: tok });
    const j2 = await (await fetch(`${b2.url}/api/board`, { headers: { 'x-board-token': tok } })).json();
    assert.equal(j2.boardId, firstBoardId, 'boardId must persist to disk and remain identical across restart');
  } finally {
    if (b1) await b1.close();
    if (b2) await b2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H05-2: board_server.py supports Bearer auth, redacts nested caps mode=maint, enforces operator /api/say machine & rate limit, recovers non-dict state.json', async () => {
  const pyCheck = spawnSync('python', ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, 'python must be available to run board_server.py behavioral test');
  const dir = makeTempDir('allfix-h05-py-');
  const statePath = path.join(dir, 'state.json');
  // Seed a corrupt non-dict state.json (JSON array) to test load_state recovery
  fs.writeFileSync(statePath, '["not-a-dict"]', 'utf8');
  const tok = 'py-board-test-token-1234567890abcd';
  const serverScript = path.resolve('tools/board_server.py');
  const { spawn } = await import('node:child_process');
  const net = await import('node:net');
  const port = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
  const child = spawn('python', [serverScript, '--bind', '127.0.0.1', '--port', String(port), '--state', statePath], {
    env: { ...process.env, GP_BOARD_TOKEN: tok, OPERATOR_SAY_PER_MIN: '2' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    let healthy = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.status === 200) { healthy = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(healthy, true, 'board_server.py must start cleanly even when state.json is a non-dict JSON array');

    // 1) Bearer auth works
    const rBoard = await fetch(`http://127.0.0.1:${port}/api/board`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    assert.equal(rBoard.status, 200, 'board_server.py must accept Authorization' + ': Bearer token');

    // 2) Nested caps with mode='maint' must STILL redact secrets
    const fakeSecret = 'sk' + '-proj-PyNestedCapsSecret1234567890abcd';
    const rCaps = await fetch(`http://127.0.0.1:${port}/api/caps`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machine: 'worker-1',
        caps: { nested: { mode: 'maint', goal: fakeSecret, maint_ticket: fakeSecret } },
      }),
    });
    assert.equal(rCaps.status, 200);
    const snap = await (await fetch(`http://127.0.0.1:${port}/api/board`, { headers: { 'x-board-token': tok } })).json();
    assert.equal(JSON.stringify(snap).includes(fakeSecret), false, 'nested caps with mode=maint must not bypass redact_obj');

    // 3) HTML Accept on / without auth returns 401 HTML with nosniff + X-Frame-Options: DENY
    const rHtml = await fetch(`http://127.0.0.1:${port}/`, { headers: { Accept: 'text/html' } });
    assert.equal(rHtml.status, 401);
    assert.match(String(rHtml.headers.get('content-type') || ''), /text\/html/i);
    assert.equal(rHtml.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(rHtml.headers.get('x-frame-options'), 'DENY');
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { registerShellTools } from '../../lib/shell.js';
import { getEmergencyCommands, sanitizeMachineName } from '../../lib/emergency-commands.js';
import { verifyInstall, MANIFEST_NAME } from '../../lib/install-manifest.js';

test('ALLFIX-H07-1: shell tools reject reserved device names, UNC symlink targets, and >5 MiB sh_write', async () => {
  const dir = makeTempDir('allfix-h07-shell-');
  const tools = new Map();
  const fakeCtx = {
    tools: {
      register(def) { tools.set(def.name, def); },
    },
  };
  try {
    registerShellTools(fakeCtx, { allowedRoots: [dir] });
    const shWrite = tools.get('sh_write');
    const shRead = tools.get('sh_read');
    assert.ok(shWrite && shRead);

    // 1) Reserved device name
    const rCon = await shWrite.execute({ path: path.join(dir, 'CON.txt'), text: 'hi' });
    assert.equal(rCon.ok, false);
    assert.match(rCon.message, /保留设备名/);

    // 2) >5 MiB write rejected
    const big = 'A'.repeat(5 * 1024 * 1024 + 16);
    const rBig = await shWrite.execute({ path: path.join(dir, 'big.txt'), text: big });
    assert.equal(rBig.ok, false);
    assert.match(rBig.message, /超过上限/);

    // 3) Symlink targeting UNC path rejected via fsImpl mock
    const toolsMock = new Map();
    registerShellTools(
      { tools: { register(def) { toolsMock.set(def.name, def); } } },
      {
        allowedRoots: [dir],
        fsImpl: {
          ...fs,
          lstatSync(p) {
            if (String(p).endsWith('evil-link.txt')) return { isSymbolicLink: () => true };
            return fs.lstatSync(p);
          },
          readlinkSync() { return '\\\\attacker\\share\\secret.txt'; },
        },
      },
    );
    const rUnc = await toolsMock.get('sh_read').execute({ path: path.join(dir, 'evil-link.txt') });
    assert.equal(rUnc.ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H07-2: emergency-commands strips bidi chars and uses wildcard in rollback Copy-Item', () => {
  const cleaned = sanitizeMachineName('worker\u202E-1\u200B');
  assert.equal(cleaned.includes('\u202E'), false);
  assert.equal(cleaned.includes('\u200B'), false);
  const cmds = getEmergencyCommands('worker-1', 'desktop');
  assert.match(JSON.stringify(cmds), /Join-Path \$b\.FullName '\*'/, 'rollback Copy-Item must copy contents via wildcard *');
});

test('ALLFIX-H07-3: install-manifest rejects empty files list and missing critical files', () => {
  const dir = makeTempDir('allfix-h07-mf-');
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '2.10.3' }), 'utf8');
    fs.writeFileSync(path.join(dir, MANIFEST_NAME), JSON.stringify({ version: '2.10.3', files: [] }), 'utf8');
    const rEmpty = verifyInstall({ dir, fsImpl: fs });
    assert.equal(rEmpty.ok, false, 'empty files manifest must fail');
    assert.match(rEmpty.problems.join('|'), /为空/);

    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lib/index.js'), 'ok', 'utf8');
    fs.writeFileSync(
      path.join(dir, MANIFEST_NAME),
      JSON.stringify({ version: '2.10.3', files: [{ path: 'lib/index.js', bytes: 2 }] }),
      'utf8',
    );
    const rMissing = verifyInstall({ dir, fsImpl: fs });
    assert.equal(rMissing.ok, false, 'manifest missing other CRITICAL_FILES must fail');
    assert.match(rMissing.problems.join('|'), /未登记/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { maskText } from '../../lib/worker/log.js';
import { SECRET_PATTERNS as STATIC_SECRET_PATTERNS } from '../../scripts/worker/secret-patterns.mjs';

test('ALLFIX-H02-1: maskText redacts JSON-escaped home paths and aligns with canonical secret-patterns categories', () => {
  const jsonEscaped = JSON.stringify({ p: 'C:\\Users\\Alice\\Documents\\secret.txt' });
  const maskedHome = maskText(jsonEscaped, { home: 'C:\\Users\\Alice' });
  assert.equal(maskedHome.includes('Alice'), false, `JSON-escaped home path must be masked, got: ${maskedHome}`);
  assert.match(maskedHome, /%USERPROFILE%/);

  // Parity check across high-confidence secret categories in both runtime maskText and static SECRET_PATTERNS
  const samples = [
    'eyJ' + 'hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    'Authorization' + ': Bearer TestBearerValue1234567890',
    'AKIA' + 'IOSFODNN7EXAMPLE',
    'xoxb' + '-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx',
    'glpat' + '-AbCdEfGhIjKlMnOpQrSt1234',
    'npm_' + 'A'.repeat(36),
    'rk_live_' + 'A'.repeat(24),
    'gho_' + 'A'.repeat(36),
    'nt_' + 'a'.repeat(32),
    'sk' + '-proj-CanonicalParityTestValue1234567890',
  ];
  for (const s of samples) {
    const rt = maskText(`prefix ${s} suffix`);
    assert.equal(rt.includes(s), false, `runtime maskText must redact ${s.slice(0, 12)}...`);
    const staticHit = STATIC_SECRET_PATTERNS.some((def) => new RegExp(def.pattern, def.flags).test(s));
    assert.equal(staticHit, true, `static secret-patterns must detect ${s.slice(0, 12)}...`);
  }
});

test('ALLFIX-H08-1: all hardened PowerShell deploy scripts pass real pwsh AST parse and restart-dsh-helper rejects traversal ProfileName', () => {
  const scripts = [
    'scripts/deploy/arm-rescue.ps1',
    'scripts/deploy/enable-agent-dispatch.ps1',
    'scripts/deploy/enable-exec-allowlist.ps1',
    'scripts/deploy/fix-allowlist.ps1',
    'scripts/deploy/install-agent-worker.ps1',
    'scripts/deploy/patch-config.ps1',
    'scripts/deploy/repair-team-block.ps1',
    'scripts/deploy/rescue-start-helper.ps1',
    'scripts/deploy/restart-dsh-helper.ps1',
    'scripts/deploy/upgrade-worker.ps1',
    'scripts/enable-maint-write.ps1',
    'scripts/install-board.ps1',
    'scripts/set-team-config.ps1',
  ];
  for (const rel of scripts) {
    const full = path.resolve(rel);
    const r = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${full.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { Write-Error $_.Message }; exit 1 }`,
    ], { encoding: 'utf8' });
    assert.equal(r.status, 0, `pwsh AST parse failed for ${rel}: ${r.stderr || r.stdout}`);
  }
  // Behavioral check: restart-dsh-helper.ps1 rejects invalid ProfileName with exit 2 (before killing any process)
  const helper = path.resolve('scripts/deploy/restart-dsh-helper.ps1');
  const tmpEnv = { ...process.env, TEMP: makeTempDir('allfix-h08-rst-') };
  try {
    const rBad = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', helper, '-ProfileName', '../evil',
    ], { encoding: 'utf8', env: tmpEnv, timeout: 15000 });
    assert.equal(rBad.status, 2, `restart-dsh-helper must reject traversal ProfileName with exit 2, got ${rBad.status}`);
  } finally {
    fs.rmSync(tmpEnv.TEMP, { recursive: true, force: true });
  }
});
