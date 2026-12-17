import { PYTHON_EXE } from '../helper/python.mjs';
// 2.8.24 全量复查与修复（43 项报告 + 9 项新发现）的回归守护测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';
import { registerShellTools } from '../../lib/shell.js';
import { startSoloBoard } from '../../lib/solo-board.mjs';
import { keygen, main as ticketCliMain, splitGoal } from '../../scripts/maint-ticket.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function startBoard(port, stateFile, extraEnv = {}) {
  const child = spawn(
    PY,
    ['tools/board_server.py', '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: { ...process.env, GP_BOARD_TOKEN: '', GP_BOARD_TOKENS: '', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  return child;
}

async function waitHealth(port, child, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return r;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('board health timeout');
}

async function stopBoard(child) {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

test('SEC-24-01/04 & non-dict JSON：机器自报 alias 不得跨机读写/抢占，Server 不漏 Python 版本，非对象 JSON 回 400', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2401-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const ADMIN = 'tok-admin-sec2401-012345';
  const GT = 'tok-worker-1-sec2401-0123456';
  const child = startBoard(port, stateFile, {
    GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT }),
  });
  try {
    const hr = await waitHealth(port, child);
    const serverHdr = hr.headers.get('server') || '';
    assert.ok(!/python/i.test(serverHdr), `SEC-24-04: Server 头不应泄露 Python 版本，实得 ${serverHdr}`);

    // admin 给尚未注册的 worker-2 建单
    const cre = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': ADMIN, 'content-type': 'application/json' },
      body: JSON.stringify({ task_id: 'mb-secret-1', machine: 'worker-2', goal: 'secret worker-2 task' }),
    });
    assert.equal(cre.status, 200);

    // 攻击者 worker-1 试图通过 caps.alias 冒充 worker-2
    const capsRes = await fetch(`http://127.0.0.1:${port}/api/caps`, {
      method: 'POST',
      headers: { 'x-board-token': GT, 'content-type': 'application/json' },
      body: JSON.stringify({ machine: 'worker-1', caps: { alias: 'worker-2' } }),
    });
    assert.equal(capsRes.status, 200);
    const capsJson = await capsRes.json();
    assert.equal(capsJson.caps.alias, undefined, 'SEC-24-01: 与已有任务目标机冲突的 alias 必须被丢弃');

    // worker-1 读看板不得看到 worker-2 任务
    const boardRes = await fetch(`http://127.0.0.1:${port}/api/board`, {
      headers: { 'x-board-token': GT },
    });
    assert.equal(boardRes.status, 200);
    const boardJson = await boardRes.json();
    assert.equal(boardJson.tasks['mb-secret-1'], undefined, 'SEC-24-01: worker-1 不得读到 worker-2 任务');

    // worker-1 认领 worker-2 任务必须 403 machine-forbidden
    const claimRes = await fetch(`http://127.0.0.1:${port}/api/claim`, {
      method: 'POST',
      headers: { 'x-board-token': GT, 'content-type': 'application/json' },
      body: JSON.stringify({ task_id: 'mb-secret-1', machine: 'worker-2', holder: 'evil-1' }),
    });
    assert.equal(claimRes.status, 403);
    const claimJson = await claimRes.json();
    assert.equal(claimJson.error, 'machine-forbidden');

    // 非对象 JSON（[]）必须返回 400 invalid-json-body，不能 500
    const arrRes = await fetch(`http://127.0.0.1:${port}/api/claim`, {
      method: 'POST',
      headers: { 'x-board-token': GT, 'content-type': 'application/json' },
      body: '[]',
    });
    assert.equal(arrRes.status, 400);
    const arrJson = await arrRes.json();
    assert.equal(arrJson.error, 'invalid-json-body');
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('BOARD-CAPACITY：MAX_TASKS 满时自动淘汰最早终态任务，且 admin /api/prune 可用', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-prune-'));
  const stateFile = path.join(dir, 'state.json');
  const port = await freeSafePort();
  const ADMIN = 'tok-admin-prune-01234567';
  const GT = 'tok-worker-1-prune-012345678';
  const child = startBoard(port, stateFile, {
    GP_BOARD_MAX_TASKS: '3',
    GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN, 'worker-1': GT }),
  });
  try {
    await waitHealth(port, child);
    for (const id of ['t1', 't2', 't3']) {
      const r = await fetch(`http://127.0.0.1:${port}/api/create`, {
        method: 'POST',
        headers: { 'x-board-token': ADMIN, 'content-type': 'application/json' },
        body: JSON.stringify({ task_id: id, machine: 'worker-1', goal: 'g ' + id }),
      });
      assert.equal(r.status, 200);
    }
    // 标 t1 为 done
    const mk = await fetch(`http://127.0.0.1:${port}/api/mark`, {
      method: 'POST',
      headers: { 'x-board-token': ADMIN, 'content-type': 'application/json' },
      body: JSON.stringify({ task_id: 't1', status: 'done', machine: 'worker-1' }),
    });
    assert.equal(mk.status, 200);

    // 建第 4 条应自动淘汰终态 t1 而非 413 写死
    const c4 = await fetch(`http://127.0.0.1:${port}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': ADMIN, 'content-type': 'application/json' },
      body: JSON.stringify({ task_id: 't4', machine: 'worker-1', goal: 'g t4' }),
    });
    assert.equal(c4.status, 200);

    // 机器 token 调 /api/prune 必须 403 admin-only
    const pDenied = await fetch(`http://127.0.0.1:${port}/api/prune`, {
      method: 'POST',
      headers: { 'x-board-token': GT, 'content-type': 'application/json' },
      body: JSON.stringify({ keep_terminal: 0 }),
    });
    assert.equal(pDenied.status, 403);

    // admin 调 /api/prune 200
    const pOk = await fetch(`http://127.0.0.1:${port}/api/prune`, {
      method: 'POST',
      headers: { 'x-board-token': ADMIN, 'content-type': 'application/json' },
      body: JSON.stringify({ keep_terminal: 0 }),
    });
    assert.equal(pOk.status, 200);
    const pj = await pOk.json();
    assert.equal(pj.ok, true);
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NEW-01/02：shell.js sh_read 异常时必定关闭 fd，runOnce spawn error 清定时器', async () => {
  const tools = new Map();
  let closedFds = 0;
  const fakeFs = {
    realpathSync: Object.assign((p) => p, { native: (p) => p }),
    statSync: () => ({ isFile: () => true, isDirectory: () => true, size: 128 }),
    openSync: () => 42,
    readSync: () => { throw new Error('simulated read failure'); },
    closeSync: (fd) => { if (fd === 42) closedFds += 1; },
  };
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => child.emit('error', new Error('ENOENT fake')));
    return child;
  };
  registerShellTools(
    { tools: { register: (def) => tools.set(def.name, def) } },
    { allowedRoots: [os.tmpdir()], fsImpl: fakeFs, spawnImpl: fakeSpawn, timeoutMs: 60000 },
  );

  const readRes = await tools.get('sh_read').execute({ path: path.join(os.tmpdir(), 'a.txt') });
  assert.equal(readRes.ok, false);
  assert.equal(closedFds, 1, 'sh_read 异常时必须通过 finally 关闭 fd');

  const runRes = await tools.get('sh_run').execute({ command: 'echo hi', cwd: os.tmpdir(), timeoutMs: 60000 });
  assert.equal(runRes.ok, false);
  assert.equal(runRes.spawnError, true);
});

test('NEW-03：solo-board 拒绝非对象 JSON（400）与超限 body（413）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-json-'));
  const sb = await startSoloBoard({ stateDir: dir, port: 0 });
  try {
    const arrRes = await fetch(`${sb.url}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': sb.token, 'content-type': 'application/json' },
      body: '[]',
    });
    assert.equal(arrRes.status, 400);
    const big = 'x'.repeat(1024 * 1024 + 64);
    const bigRes = await fetch(`${sb.url}/api/create`, {
      method: 'POST',
      headers: { 'x-board-token': sb.token, 'content-type': 'application/json' },
      body: JSON.stringify({ task_id: 'big', goal: big }),
    });
    assert.equal(bigRes.status, 413);
  } finally {
    await sb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MAINT-TICKET-CLI：支持 --goal 别名并输出可解析 taskId', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-goal-'));
  try {
    const keyFile = path.join(dir, 'key.json');
    const goalFile = path.join(dir, 'goal.json');
    const outFile = path.join(dir, 'signed.txt');
    keygen({ out: keyFile });
    fs.writeFileSync(goalFile, JSON.stringify({ verb: 'config-set', set: { shellTimeoutMs: 60000 } }), 'utf8');
    const code = ticketCliMain(['sign', '--key', keyFile, '--goal', goalFile, '--machine', 'worker-1', '--task-id', 'maint-custom-1', '--out', outFile]);
    assert.equal(code, 0);
    const sp = splitGoal(fs.readFileSync(outFile, 'utf8'));
    assert.equal(sp.ok, true);
    const parsed = JSON.parse(Buffer.from(sp.ticket, 'base64url').toString('utf8'));
    assert.equal(parsed.taskId, 'maint-custom-1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RELEASE-GATE：check-text --require-git 在无 .git 目录返回 2，prepublishOnly 绑定全量 gate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }), 'utf8');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-text.mjs'), '--root', dir, '--require-git'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(r.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.prepublishOnly, /--require-git/);
  assert.match(pkg.scripts.prepublishOnly, /npm run gate/);
});

test('DEPLOY-SCRIPTS：upgrade-worker 支持 .zip 版本解析与失败拉起 DSH，rollback-worker-1 需确认且支持异常恢复，fix-worker-1 无 2.7.0 硬编码', () => {
  const up = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy', 'upgrade-worker.ps1'), 'utf8');
  assert.ok(up.includes('ZipFile'), 'upgrade-worker 应支持读取 .zip 内 package.json');
  assert.ok(!up.includes('$newVer = (Get-Content'), 'upgrade-worker 不应保留读取二进制包的死代码');
  assert.ok(up.includes('装完版本不符，正在帮你重新拉起 DSH'), 'upgrade-worker 版本不符退出前应尝试拉起 DSH');

  const rb = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy', 'rollback-worker-1.ps1'), 'utf8');
  assert.ok(rb.includes('Read-Host'), 'rollback-worker-1 必须有交互确认');
  assert.ok(rb.includes('回滚失败，正在恢复原目录'), 'rollback-worker-1 两步改名失败必须恢复原目录');

  const fx = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy', 'fix-worker-1-after-boot.ps1'), 'utf8');
  assert.ok(!fx.includes('2.7.0'), 'fix-worker-1-after-boot 不应硬编码 2.7.0');
});
