import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PYTHON_EXE } from '../helper/python.mjs';
import { freeSafePort } from './safe-port.mjs';

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try { child.kill(); } catch { /* ignore */ }
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
  if (child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
  }
}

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
    // Windows CI runner 的 TEMP 是 8.3 短路径（RUNNER~1），而 resolveCwd 返回 realpath
    // 展开后的长路径；两边都按同一 native realpath 边界比较，避免把同一目录误判为不同。
    const canon = (p) => {
      const abs = path.resolve(String(p || ''));
      try { return fs.realpathSync.native(abs); } catch { return abs; }
    };
    const res = resolveCwd(['%ALLFIX_TEST_DIR%', '$env:ALLFIX_TEST_DIR'], fs, '', {
      allowUnscoped: true,
      untrustedCandidates: 2,
    });
    assert.notEqual(canon(res.cwd || ''), canon(dir), 'untrusted env var candidates must not be expanded');
    const trustedRes = resolveCwd(['%ALLFIX_TEST_DIR%'], fs, '', {
      allowUnscoped: true,
      untrustedCandidates: 0,
    });
    assert.equal(canon(trustedRes.cwd), canon(dir), 'trusted config candidate still expands');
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
  const pyExe = PYTHON_EXE;
  const pyCheck = spawnSync(pyExe, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, 'python must be available to run board_server.py behavioral test');
  const dir = makeTempDir('allfix-h05-py-');
  const statePath = path.join(dir, 'state.json');
  // Seed a corrupt non-dict state.json (JSON array) to test load_state recovery
  fs.writeFileSync(statePath, '["not-a-dict"]', 'utf8');
  const tok = 'py-board-test-token-1234567890abcd';
  const serverScript = path.resolve('tools/board_server.py');
  const { spawn } = await import('node:child_process');
  const port = await freeSafePort();
  const child = spawn(pyExe, [serverScript, '--bind', '127.0.0.1', '--port', String(port), '--state', statePath], {
    env: { ...process.env, GP_BOARD_TOKEN: tok, GP_BOARD_OP_SAY_MIN: '2' },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderrTail = '';
  child.stderr.on('data', (chunk) => { stderrTail = (`${stderrTail}${chunk}`).slice(-800); });
  try {
    let healthy = false;
    for (let i = 0; i < 40; i += 1) {
      if (child.exitCode !== null) {
        const diag = stderrTail.split(tok).join('<redacted>').slice(-400);
        throw new Error(`board_server.py exited early code=${child.exitCode} stderr=${diag}`);
      }
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
        if (r.status === 200) { healthy = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    const diag = stderrTail.split(tok).join('<redacted>').slice(-400);
    assert.equal(healthy, true, `board_server.py must start cleanly even when state.json is a non-dict JSON array (stderr=${diag})`);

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

    // 4) Operator /api/say forces machine='app-operator' and rate-limits at 3rd call (GP_BOARD_OP_SAY_MIN=2)
    const rCode = await fetch(`http://127.0.0.1:${port}/api/pair/code`, {
      method: 'POST',
      headers: { 'x-board-token': tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'operator' }),
    });
    assert.equal(rCode.status, 200);
    const { code: pairCode } = await rCode.json();
    const rPair = await fetch(`http://127.0.0.1:${port}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairCode, device_name: 'op-test-dev' }),
    });
    assert.equal(rPair.status, 200);
    const { token: opTok } = await rPair.json();
    assert.ok(opTok, 'operator token must be issued');

    const rOpCreate = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: 'a'.repeat(32), title: 'op task', goal: 'echo hi', machine: 'worker-1', mode: 'agent' }),
    });
    assert.equal(rOpCreate.status, 200);
    const { task_id: opTaskId } = await rOpCreate.json();
    assert.ok(opTaskId, 'operator create must return task_id');

    const say1 = await fetch(`http://127.0.0.1:${port}/api/say`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: opTaskId, machine: 'spoofed-host', text: 'op-msg-1' }),
    });
    assert.equal(say1.status, 200, '1st operator /api/say must succeed');
    const say2 = await fetch(`http://127.0.0.1:${port}/api/say`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: opTaskId, machine: 'spoofed-host', text: 'op-msg-2' }),
    });
    assert.equal(say2.status, 200, '2nd operator /api/say must succeed');
    const say3 = await fetch(`http://127.0.0.1:${port}/api/say`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: opTaskId, machine: 'spoofed-host', text: 'op-msg-3' }),
    });
    assert.equal(say3.status, 429, '3rd operator /api/say must be rate-limited (429) under GP_BOARD_OP_SAY_MIN=2');

    const snapAfterSay = await (await fetch(`http://127.0.0.1:${port}/api/board`, { headers: { 'x-board-token': tok } })).json();
    const opSayEvents = (snapAfterSay.events || []).filter((e) => e.kind === 'say' && e.task === opTaskId);
    assert.equal(opSayEvents.length, 2, 'exactly 2 operator say events should be recorded');
    for (const ev of opSayEvents) {
      assert.equal(ev.machine, 'app-operator', 'operator /api/say must force machine to app-operator');
    }
  } finally {
    await stopChild(child);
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

test('ALLFIX-H07-4: shell tools block multi-hop symlink chains to UNC, relative chains, cycles, and invalid readlink targets BEFORE realpathSync.native', async () => {
  const dir = makeTempDir('allfix-h07-chain-');
  const link1 = path.join(dir, 'link1');
  const link2 = path.join(dir, 'link2');
  const relLink1 = path.join(dir, 'rel1');
  const cycA = path.join(dir, 'cycA');
  const cycB = path.join(dir, 'cycB');
  const badNull = path.join(dir, 'badNull');
  const okLink1 = path.join(dir, 'ok1');
  const okLink2 = path.join(dir, 'ok2');
  const okReal = path.join(dir, 'real.txt');
  fs.writeFileSync(okReal, 'hello-chain', 'utf8');

  const norm = (p) => path.resolve(String(p)).toLowerCase();
  const symlinks = new Map([
    [norm(link1), link2],
    [norm(link2), '\\\\attacker\\share\\secret.txt'],
    [norm(relLink1), './link2'],
    [norm(cycA), cycB],
    [norm(cycB), cycA],
    [norm(badNull), 'foo\u0000bar'],
    [norm(okLink1), './ok2'],
    [norm(okLink2), okReal],
  ]);

  let nativeTouched = [];
  const realpathFn = Object.assign(
    (p) => fs.realpathSync(p),
    {
      native(p) {
        nativeTouched.push(String(p));
        if (symlinks.has(norm(p))) {
          // 真实 realpath 会展开 8.3 短名：链尾目标是短路径时，返回规范化的长路径。
          return fs.realpathSync.native(okReal);
        }
        return fs.realpathSync.native(p);
      },
    },
  );
  const mockFs = {
    ...fs,
    lstatSync(p) {
      if (symlinks.has(norm(p))) return { isSymbolicLink: () => true, isDirectory: () => false };
      return fs.lstatSync(p);
    },
    readlinkSync(p) {
      const k = norm(p);
      if (symlinks.has(k)) return symlinks.get(k);
      throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
    },
    statSync(p) { return norm(p) === norm(okLink1) ? fs.statSync(okReal) : fs.statSync(p); },
    openSync(p, ...a) { return norm(p) === norm(okLink1) ? fs.openSync(okReal, ...a) : fs.openSync(p, ...a); },
    realpathSync: realpathFn,
  };

  const tools = new Map();
  registerShellTools(
    { tools: { register(def) { tools.set(def.name, def); } } },
    { allowedRoots: [dir], fsImpl: mockFs },
  );
  const shRead = tools.get('sh_read');

  try {
    // 1) Multi-hop absolute chain: link1 -> link2 -> UNC (must reject BEFORE realpathSync.native)
    nativeTouched = [];
    const rChain = await shRead.execute({ path: link1 });
    assert.equal(rChain.ok, false, 'multi-hop link1->link2->UNC must be rejected');
    assert.equal(nativeTouched.length, 0, `realpathSync.native must NOT be touched for UNC chain, touched=${JSON.stringify(nativeTouched)}`);

    // 2) Relative multi-hop chain: rel1 -> ./link2 -> UNC
    nativeTouched = [];
    const rRel = await shRead.execute({ path: relLink1 });
    assert.equal(rRel.ok, false, 'relative multi-hop chain to UNC must be rejected');
    assert.equal(nativeTouched.length, 0, 'realpathSync.native must NOT be touched for relative UNC chain');

    // 3) Symlink cycle: cycA -> cycB -> cycA (fail-closed BEFORE realpathSync.native)
    nativeTouched = [];
    const rCyc = await shRead.execute({ path: cycA });
    assert.equal(rCyc.ok, false, 'symlink cycle must fail-closed');
    assert.equal(nativeTouched.length, 0, 'realpathSync.native must NOT be touched for symlink cycle');

    // 4) Invalid NUL byte in symlink target (fail-closed BEFORE realpathSync.native)
    nativeTouched = [];
    const rNull = await shRead.execute({ path: badNull });
    assert.equal(rNull.ok, false, 'symlink with NUL byte must fail-closed');
    assert.equal(nativeTouched.length, 0, 'realpathSync.native must NOT be touched for NUL symlink');

    // 5) Valid multi-hop non-UNC chain inside allowedRoots still works
    const rOk = await shRead.execute({ path: okLink1 });
    assert.equal(rOk.ok, true, `valid multi-hop non-UNC symlink chain should be allowed, got: ${rOk.message}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-H07-5: shell tools catch ancestor symlinks at depth 63/64/65 and reject drive-relative paths (C:foo / D:parent) with zero realpathSync.native calls', async () => {
  const dir = makeTempDir('allfix-h07-r2-');
  const norm = (p) => path.resolve(String(p)).toLowerCase();
  const uncLink = path.join(dir, 'link1');
  const drvLink1 = path.join(dir, 'drv1');
  const drvLink2 = path.join(dir, 'drv2');
  const drvLink3 = path.join(dir, 'drv3');

  const symlinks = new Map([
    [norm(uncLink), '\\\\attacker\\share\\secret.txt'],
    [norm(drvLink1), 'C:foo'],
    [norm(drvLink2), 'D:..\\..\\x'],
    [norm(drvLink3), 'c:sub\\secret.txt'],
  ]);

  let nativeTouched = [];
  const realpathFn = Object.assign(
    (p) => fs.realpathSync(p),
    {
      native(p) {
        nativeTouched.push(String(p));
        return fs.realpathSync.native(p);
      },
    },
  );
  const mockFs = {
    ...fs,
    lstatSync(p) {
      if (symlinks.has(norm(p))) return { isSymbolicLink: () => true, isDirectory: () => false };
      return fs.lstatSync(p);
    },
    readlinkSync(p) {
      const k = norm(p);
      if (symlinks.has(k)) return symlinks.get(k);
      throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
    },
    realpathSync: realpathFn,
  };

  const tools = new Map();
  registerShellTools(
    { tools: { register(def) { tools.set(def.name, def); } } },
    { allowedRoots: [dir], fsImpl: mockFs },
  );
  const shRead = tools.get('sh_read');

  try {
    // F1: ancestor symlink at depth 63, 64, 65 above candidate -> MUST reject with nativeTouched=0
    for (const depth of [63, 64, 65]) {
      const deepSegs = Array.from({ length: depth - 1 }, (_, i) => `d${i}`);
      const deepTarget = path.join(uncLink, ...deepSegs, 'secret.txt');
      nativeTouched = [];
      const r = await shRead.execute({ path: deepTarget });
      assert.equal(r.ok, false, `ancestor symlink at depth ${depth} must be rejected`);
      assert.equal(nativeTouched.length, 0, `depth ${depth} must reject BEFORE realpathSync.native (touched=${nativeTouched.length})`);
    }

    // F2: drive-relative symlink targets (C:foo, D:..\..\x, c:sub\secret.txt) -> nativeTouched=0
    for (const [label, target] of [['C:foo', drvLink1], ['D:..\\..\\x', drvLink2], ['c:sub\\secret.txt', drvLink3]]) {
      nativeTouched = [];
      const r = await shRead.execute({ path: target });
      assert.equal(r.ok, false, `drive-relative symlink target ${label} must be rejected`);
      assert.equal(nativeTouched.length, 0, `drive-relative symlink target ${label} must reject BEFORE realpathSync.native (touched=${nativeTouched.length})`);
    }

    // F2 direct input: drive-relative path passed directly to sh_read -> nativeTouched=0
    for (const direct of ['C:foo', 'D:..\\..\\x', 'c:bar\\baz']) {
      nativeTouched = [];
      const r = await shRead.execute({ path: direct });
      assert.equal(r.ok, false, `direct drive-relative input ${direct} must be rejected`);
      assert.equal(nativeTouched.length, 0, `direct drive-relative input ${direct} must reject BEFORE realpathSync.native (touched=${nativeTouched.length})`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-P2-2: readlinkTargetsUnc walks top-down so lstatSync never traverses descendants of an ancestor symlink, and enforces 32/33 hop boundary (P3-3)', async () => {
  const dir = makeTempDir('allfix-p2-2-');
  const norm = (p) => path.resolve(String(p)).toLowerCase();
  const ancLink = path.join(dir, 'anc-link');
  const realFile = path.join(dir, 'leaf.txt');
  fs.writeFileSync(realFile, 'hop-ok', 'utf8');

  const symlinks = new Map([
    [norm(ancLink), '\\\\attacker\\share\\secret'],
  ]);
  // Build 32-hop legal chain: h0 -> h1 -> ... -> h31 -> realFile (32 hops)
  for (let i = 0; i < 32; i += 1) {
    const cur = path.join(dir, `h${i}`);
    const nxt = i === 31 ? realFile : path.join(dir, `h${i + 1}`);
    symlinks.set(norm(cur), nxt);
  }
  // Build 33-hop chain: g0 -> h0 (1 + 32 = 33 hops)
  const g0 = path.join(dir, 'g0');
  symlinks.set(norm(g0), path.join(dir, 'h0'));

  let lstatCalls = [];
  let nativeCalls = [];
  const h0 = path.join(dir, 'h0');
  const mockFs = {
    ...fs,
    lstatSync(p) {
      lstatCalls.push(String(p));
      if (symlinks.has(norm(p))) return { isSymbolicLink: () => true, isDirectory: () => false };
      return fs.lstatSync(p);
    },
    readlinkSync(p) {
      const k = norm(p);
      if (symlinks.has(k)) return symlinks.get(k);
      throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
    },
    statSync(p) { return norm(p) === norm(h0) ? fs.statSync(realFile) : fs.statSync(p); },
    openSync(p, ...a) { return norm(p) === norm(h0) ? fs.openSync(realFile, ...a) : fs.openSync(p, ...a); },
    realpathSync: Object.assign(
      (p) => fs.realpathSync(p),
      {
        native(p) {
          nativeCalls.push(String(p));
          if (norm(p) === norm(h0)) return fs.realpathSync.native(realFile);
          return fs.realpathSync.native(p);
        },
      },
    ),
  };

  const tools = new Map();
  registerShellTools(
    { tools: { register(def) { tools.set(def.name, def); } } },
    { allowedRoots: [dir], fsImpl: mockFs },
  );
  const shRead = tools.get('sh_read');

  try {
    // P2-2: ancestor symlink -> lstatSync must stop at ancLink and NEVER touch descendants (sub/secret.txt)
    lstatCalls = [];
    nativeCalls = [];
    const deepChild = path.join(ancLink, 'sub', 'secret.txt');
    const rAnc = await shRead.execute({ path: deepChild });
    assert.equal(rAnc.ok, false, 'ancestor symlink to UNC must be rejected');
    assert.equal(nativeCalls.length, 0, 'native realpath must not be called');
    const ancPrefix = norm(ancLink) + path.sep;
    const touchedDescendant = lstatCalls.filter((c) => norm(c).startsWith(ancPrefix));
    assert.equal(
      touchedDescendant.length,
      0,
      `lstatSync must NEVER touch paths underneath ancestor symlink (touched=${JSON.stringify(touchedDescendant)})`,
    );

    // P3-3: 32-hop legal chain allowed; 33-hop chain fail-closed with nativeCalls=0
    lstatCalls = [];
    nativeCalls = [];
    const r32 = await shRead.execute({ path: h0 });
    assert.equal(r32.ok, true, `32-hop legal symlink chain must be allowed, got: ${r32.message}`);

    lstatCalls = [];
    nativeCalls = [];
    const r33 = await shRead.execute({ path: g0 });
    assert.equal(r33.ok, false, '33-hop symlink chain must fail-closed');
    assert.equal(nativeCalls.length, 0, '33-hop fail-closed must not touch realpathSync.native');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-P3-1: operator /api/say 404/403 rejected calls do not consume operator say rate-limit quota', async () => {
  const pyExe = PYTHON_EXE;
  const pyCheck = spawnSync(pyExe, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, 'python must be available');
  const dir = makeTempDir('allfix-p3-1-');
  const statePath = path.join(dir, 'state.json');
  const tok = 'p3-1-admin-token-1234567890abcdef';
  const serverScript = path.resolve('tools/board_server.py');
  const { spawn } = await import('node:child_process');
  const port = await freeSafePort();
  const child = spawn(pyExe, [serverScript, '--bind', '127.0.0.1', '--port', String(port), '--state', statePath], {
    env: { ...process.env, GP_BOARD_TOKEN: tok, GP_BOARD_OP_SAY_MIN: '2' },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderrTail = '';
  child.stderr.on('data', (chunk) => { stderrTail = (`${stderrTail}${chunk}`).slice(-800); });
  try {
    let healthy = false;
    for (let i = 0; i < 40; i += 1) {
      if (child.exitCode !== null) {
        const diag = stderrTail.split(tok).join('<redacted>').slice(-400);
        throw new Error(`board_server.py exited early code=${child.exitCode} stderr=${diag}`);
      }
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
        if (r.status === 200) { healthy = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    const diag = stderrTail.split(tok).join('<redacted>').slice(-400);
    assert.equal(healthy, true, `board_server.py must start cleanly (stderr=${diag})`);

    // Admin creates a non-operator task
    const adminTid = 'b'.repeat(32);
    const rAdm = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: adminTid, title: 'admin task', goal: 'echo admin', machine: 'worker-1' }),
    });
    assert.equal(rAdm.status, 200);

    // Pair an operator
    const { code } = await (await fetch(`http://127.0.0.1:${port}/api/pair/code`, {
      method: 'POST',
      headers: { 'x-board-token': tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'operator' }),
    })).json();
    const { token: opTok } = await (await fetch(`http://127.0.0.1:${port}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, device_name: 'p3-1-op' }),
    })).json();

    // Operator creates its own task
    const opTid = 'c'.repeat(32);
    const rOp = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: opTid, title: 'op task', goal: 'echo op', machine: 'worker-1', mode: 'agent' }),
    });
    assert.equal(rOp.status, 200);

    // Send 3x 404 and 3x 403 -> none should burn the operator's 2/min valid say quota
    for (let i = 0; i < 3; i += 1) {
      const r404 = await fetch(`http://127.0.0.1:${port}/api/say`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: 'f'.repeat(32), text: `missing-${i}` }),
      });
      assert.equal(r404.status, 404, `non-existent task must return 404 (iter ${i})`);

      const r403 = await fetch(`http://127.0.0.1:${port}/api/say`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: adminTid, text: `forbidden-${i}` }),
      });
      assert.equal(r403.status, 403, `non-operator task must return 403 (iter ${i})`);
    }

    // Now operator still has its full 2/min quota for valid own-task /api/say calls
    const ok1 = await fetch(`http://127.0.0.1:${port}/api/say`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: opTid, text: 'valid-1' }),
    });
    assert.equal(ok1.status, 200, '1st valid operator /api/say must succeed even after 404/403 rejections');
    const ok2 = await fetch(`http://127.0.0.1:${port}/api/say`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: opTid, text: 'valid-2' }),
    });
    assert.equal(ok2.status, 200, '2nd valid operator /api/say must succeed');
    const lim3 = await fetch(`http://127.0.0.1:${port}/api/say`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: opTid, text: 'valid-3' }),
    });
    assert.equal(lim3.status, 429, '3rd valid operator /api/say must hit 429 rate limit');
  } finally {
    await stopChild(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLFIX-P3-2: upgrade-worker wires ExpectedSha256 to install-agent-worker and auto-enforces sidecar .sha256 / DSH_PKG_SHA256', () => {
  const dir = makeTempDir('allfix-p3-2-');
  const profDir = path.join(dir, 'profile');
  fs.mkdirSync(profDir, { recursive: true });
  fs.writeFileSync(path.join(profDir, 'cordis.patch.yml'), 'plugins:\n  - id: team\n    config:\n      machine: worker-1\n', 'utf8');
  const tgzPath = path.join(dir, 'wfcj-dsh-job-board-2.10.3.tgz');
  fs.writeFileSync(tgzPath, 'fake-tarball-content-for-sha256-check', 'utf8');
  const wrongSha = '0'.repeat(64);
  fs.writeFileSync(`${tgzPath}.sha256`, `${wrongSha}  wfcj-dsh-job-board-2.10.3.tgz\n`, 'utf8');

  const installScript = path.resolve('scripts/deploy/install-agent-worker.ps1');
  const upgradeScript = path.resolve('scripts/deploy/upgrade-worker.ps1');
  try {
    // 模拟 GitHub Actions ubuntu-latest：USERPROFILE 为空（Windows 本地也强制置空以覆盖同一回归）
    const noHomeEnv = { ...process.env, USERPROFILE: '' };
    delete noHomeEnv.DSH_PKG_SHA256;
    // 1) install-agent-worker.ps1 auto-reads sidecar .sha256 and fails closed on mismatch
    const rSidecar = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript, '-ProfileDir', profDir, '-Tarball', tgzPath, '-SkipConfig', '-DryRun',
    ], { encoding: 'utf8', timeout: 20000 });
    assert.notEqual(rSidecar.status, 0, 'install-agent-worker must fail when sidecar .sha256 mismatches');
    assert.match(`${rSidecar.stdout}\n${rSidecar.stderr}`, /SHA256/);

    // 1b) Regression: empty USERPROFILE must not crash at Join-Path before hash validation; must still reach SHA256 mismatch
    const rNoHome = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript, '-ProfileDir', profDir, '-Tarball', tgzPath, '-SkipConfig', '-DryRun',
    ], { encoding: 'utf8', env: noHomeEnv, timeout: 20000 });
    const outNoHome = `${rNoHome.stdout}\n${rNoHome.stderr}`;
    assert.notEqual(rNoHome.status, 0, 'install-agent-worker must fail on hash mismatch with empty USERPROFILE');
    assert.doesNotMatch(outNoHome, /Join-Path|Cannot bind argument to parameter 'Path'|USERPROFILE/, `must not crash on empty USERPROFILE before hash check: ${outNoHome}`);
    assert.match(outNoHome, /SHA256/, `must still enforce SHA256 with empty USERPROFILE: ${outNoHome}`);

    // 2) upgrade-worker.ps1 accepts -ExpectedSha256 and forwards it to install-agent-worker.ps1 (rejects mismatch)
    const rUp = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', upgradeScript, '-ProfileDir', profDir, '-Tarball', tgzPath,
      '-ExpectedSha256', wrongSha, '-Yes', '-NoRestart', '-DryRun',
    ], { encoding: 'utf8', env: noHomeEnv, timeout: 25000 });
    assert.notEqual(rUp.status, 0, 'upgrade-worker must forward -ExpectedSha256 and fail on mismatch');
    assert.match(`${rUp.stdout}\n${rUp.stderr}`, /SHA256/);

    // 3) install-agent-worker.ps1 refuses remote https:// download without ExpectedSha256 / DSH_PKG_SHA256
    const cleanEnv = { ...process.env };
    delete cleanEnv.DSH_PKG_SHA256;
    const rRemote = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript, '-ProfileDir', profDir,
      '-Tarball', 'https://example.invalid/wfcj-dsh-job-board-2.10.3.tgz', '-SkipConfig', '-DryRun',
    ], { encoding: 'utf8', env: cleanEnv, timeout: 20000 });
    assert.notEqual(rRemote.status, 0, 'install-agent-worker must refuse https:// tarball without ExpectedSha256');
    assert.match(`${rRemote.stdout}\n${rRemote.stderr}`, /ExpectedSha256/);
    // 4) Local tarball with NO ExpectedSha256, NO DSH_PKG_SHA256, NO .sha256 sidecar -> BOTH scripts MUST fail-closed
    const noShaTgz = path.join(dir, 'wfcj-dsh-job-board-2.10.3-nosha.tgz');
    fs.writeFileSync(noShaTgz, 'local-tarball-without-any-sha256', 'utf8');
    const rLocalInst = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', installScript, '-ProfileDir', profDir, '-Tarball', noShaTgz, '-SkipConfig', '-DryRun',
    ], { encoding: 'utf8', env: cleanEnv, timeout: 20000 });
    assert.notEqual(rLocalInst.status, 0, 'install-agent-worker must fail-closed on local tarball with no sha256');
    assert.match(`${rLocalInst.stdout}\n${rLocalInst.stderr}`, /ExpectedSha256|SHA256/);

    const rLocalUp = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', upgradeScript, '-ProfileDir', profDir, '-Tarball', noShaTgz, '-Yes', '-NoRestart', '-DryRun',
    ], { encoding: 'utf8', env: cleanEnv, timeout: 25000 });
    assert.notEqual(rLocalUp.status, 0, 'upgrade-worker -DryRun must fail-closed on local tarball with no sha256');
    assert.match(`${rLocalUp.stdout}\n${rLocalUp.stderr}`, /ExpectedSha256|SHA256/);

    // 5) fix-worker-1-after-boot.ps1 isolated wrapper: no hash -> non-zero, no positional-bind error, no success banner
    const bootDir = path.join(dir, 'boot-wrap');
    const fakeHome = path.join(dir, 'fake-home');
    const fakeProf = path.join(fakeHome, '.dsh', 'profiles', 'desktop');
    fs.mkdirSync(bootDir, { recursive: true });
    fs.mkdirSync(fakeProf, { recursive: true });
    fs.writeFileSync(
      path.join(fakeProf, 'cordis.patch.yml'),
      'plugins:\n  - id: team\n    config:\n      plugin: "@wfcj/dsh-job-board"\n      machine: worker-1\n',
      'utf8',
    );
    fs.copyFileSync(path.resolve('scripts/deploy/fix-worker-1-after-boot.ps1'), path.join(bootDir, 'fix-worker-1-after-boot.ps1'));
    fs.copyFileSync(upgradeScript, path.join(bootDir, 'upgrade-worker.ps1'));
    fs.copyFileSync(installScript, path.join(bootDir, 'install-agent-worker.ps1'));
    const bootTgz = path.join(bootDir, 'wfcj-dsh-job-board-2.10.3.tgz');
    fs.writeFileSync(bootTgz, 'fake-boot-tarball-content', 'utf8');
    const isoEnv = { ...cleanEnv, USERPROFILE: fakeHome };

    const rBootNoSha = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(bootDir, 'fix-worker-1-after-boot.ps1'), '-Version', '2.10.3',
    ], { encoding: 'utf8', env: isoEnv, timeout: 25000 });
    const outBootNoSha = `${rBootNoSha.stdout}\n${rBootNoSha.stderr}`;
    assert.notEqual(rBootNoSha.status, 0, `fix-worker-1-after-boot without hash must exit non-zero, got ${rBootNoSha.status}: ${outBootNoSha}`);
    assert.doesNotMatch(outBootNoSha, /-Tarball/, 'must not suffer PowerShell positional array-splat binding (-Tarball)');
    assert.doesNotMatch(outBootNoSha, /回到主机面板确认|worker-1 /, 'must not print success banner when upgrade fails');
    assert.match(outBootNoSha, /ExpectedSha256|SHA256/);

    // 6) fix-worker-1-after-boot.ps1 with -ExpectedSha256 mismatch -> non-zero, forwards hash, no success banner
    const rBootBadSha = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(bootDir, 'fix-worker-1-after-boot.ps1'), '-Version', '2.10.3', '-ExpectedSha256', wrongSha,
    ], { encoding: 'utf8', env: isoEnv, timeout: 25000 });
    const outBootBadSha = `${rBootBadSha.stdout}\n${rBootBadSha.stderr}`;
    assert.notEqual(rBootBadSha.status, 0, `fix-worker-1-after-boot with wrong hash must exit non-zero, got ${rBootBadSha.status}: ${outBootBadSha}`);
    assert.doesNotMatch(outBootBadSha, /-Tarball/, 'must not suffer positional array-splat binding');
    assert.doesNotMatch(outBootBadSha, /回到主机面板确认|worker-1 /, 'must not print success banner on hash mismatch');
    assert.match(outBootBadSha, /SHA256/);

    // 7) fix-worker-1-after-boot.ps1 named parameter binding & non-zero exit propagation with stub upgrade-worker.ps1
    const stubDir = path.join(dir, 'boot-stub');
    fs.mkdirSync(stubDir, { recursive: true });
    fs.copyFileSync(path.resolve('scripts/deploy/fix-worker-1-after-boot.ps1'), path.join(stubDir, 'fix-worker-1-after-boot.ps1'));
    const stubTgz = path.join(stubDir, 'wfcj-dsh-job-board-2.10.3.tgz');
    fs.writeFileSync(stubTgz, 'fake-stub-tgz', 'utf8');
    fs.writeFileSync(
      path.join(stubDir, 'upgrade-worker.ps1'),
      [
        'param([string]$ProfileDir = "", [string]$Tarball = "", [string]$ExpectedSha256 = "", [switch]$Yes)',
        'Write-Host ("STUB_BIND ProfileDir=" + $ProfileDir + " Yes=" + $Yes.IsPresent + " Tarball=" + $Tarball + " ExpectedSha256=" + $ExpectedSha256)',
        'exit 7',
      ].join('\n') + '\n',
      'utf8',
    );
    const validSha = 'a'.repeat(64);
    const rStub = spawnSync('pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(stubDir, 'fix-worker-1-after-boot.ps1'), '-Version', '2.10.3', '-ExpectedSha256', validSha,
    ], { encoding: 'utf8', env: isoEnv, timeout: 20000 });
    const outStub = `${rStub.stdout}\n${rStub.stderr}`;
    assert.equal(rStub.status, 7, `wrapper must propagate upgrade-worker exit code 7, got ${rStub.status}: ${outStub}`);
    assert.match(outStub, new RegExp(`STUB_BIND ProfileDir= Yes=True Tarball=.*wfcj-dsh-job-board-2\\.10\\.3\\.tgz ExpectedSha256=${validSha}`));
    assert.doesNotMatch(outStub, /回到主机面板确认|worker-1/, 'wrapper must not print success banner when upgrade-worker exits non-zero');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
