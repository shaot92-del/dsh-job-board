import { PYTHON_EXE } from '../helper/python.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeSafePort } from './safe-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PY = PYTHON_EXE;
const BOARD_SERVER_PY = path.join(ROOT, 'tools', 'board_server.py');
const ADMIN = 'tok-admin-log04-0123456789';

const hasPython = (() => {
  const r = spawnSync(PY, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
})();

function startBoard(port, stateFile, tokenMap, envExtra = {}) {
  const child = spawn(
    PY,
    [BOARD_SERVER_PY, '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        GP_BOARD_TOKEN_MAP: tokenMap,
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
        ...envExtra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let out = '';
  let err = '';
  child.stdout.on('data', (b) => { out += b.toString(); });
  child.stderr.on('data', (b) => { err += b.toString(); });
  return { child, get out() { return out; }, get err() { return err; } };
}

async function waitHealth(port, child, timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('board health timeout');
}

async function stopBoard(handle) {
  if (handle && handle.child && handle.child.exitCode === null) {
    handle.child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      handle.child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

test('LOG-04：伪造他机锁文件默认 fail-closed 拒绝启动（exit 2 + 明确文案）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log04-deny-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock`;
  fs.writeFileSync(lockFile, 'OTHER-HOST-999|99999999|1700000000', 'utf8');
  const port = await freeSafePort();
  const res = spawnSync(
    PY,
    [BOARD_SERVER_PY, '--port', String(port), '--bind', '127.0.0.1', '--state', stateFile],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
        GP_BOARD_ALLOW_MULTIHOST: '',
      },
      windowsHide: true,
    },
  );
  try {
    assert.equal(res.status, 2, `跨机锁文件应 exit 2 拒绝启动，实得 status=${res.status}, stderr=${res.stderr}`);
    assert.match(res.stderr, /锁文件属于 OTHER-HOST-999/);
    assert.match(res.stderr, /板子服务只能单机运行/);
    assert.equal(fs.existsSync(lockFile), true, '拒绝启动时不得删除他机锁文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LOG-04：GP_BOARD_ALLOW_MULTIHOST=1 时允许接管他机锁并打 warn，锁文件写入 <host>|<pid>|<ts>', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log04-allow-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock`;
  fs.writeFileSync(lockFile, 'OTHER-HOST-999|99999999|1700000000', 'utf8');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }), {
    GP_BOARD_ALLOW_MULTIHOST: '1',
  });
  try {
    await waitHealth(port, handle.child);
    assert.match(handle.err, /GP_BOARD_ALLOW_MULTIHOST|warn/i);
    const lockText = fs.readFileSync(lockFile, 'utf8').trim();
    assert.match(lockText, /^[^|]+\|\d+\|\d+$/);
    assert.ok(!lockText.startsWith('OTHER-HOST-999|'), `锁文件应更新为本机：${lockText}`);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LOG-04：同机已退出 pid 的锁文件可正常清理启动', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log04-samehost-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock`;
  fs.writeFileSync(lockFile, `${os.hostname()}|99999999|1700000000`, 'utf8');
  const port = await freeSafePort();
  const handle = startBoard(port, stateFile, JSON.stringify({ admin: ADMIN }));
  try {
    await waitHealth(port, handle.child);
    const lockText = fs.readFileSync(lockFile, 'utf8').trim();
    assert.match(lockText, /^[^|]+\|\d+\|\d+$/);
  } finally {
    await stopBoard(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
