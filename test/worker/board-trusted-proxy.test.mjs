import { PYTHON_EXE } from '../helper/python.mjs';
// R-09（P3）：board_server.py 的 is_local 支持受信代理（GP_BOARD_TRUSTED_PROXIES）。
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
const ADMIN = 'tok-admin-trusted-proxy-01';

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
      env: {
        ...process.env,
        GP_BOARD_TOKEN_MAP: JSON.stringify({ admin: ADMIN }),
        GP_BOARD_TOKEN: '',
        GP_BOARD_TOKENS: '',
        GP_BOARD_TRUSTED_PROXIES: '',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  child.__getStderr = () => stderr;
  return child;
}

async function waitHealth(port, child, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`board exited early code=${child.exitCode} stderr=${child.__getStderr()}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('board health timeout');
}

async function startHealthyBoard(stateFile, extraEnv = {}, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i += 1) {
    const port = await freeSafePort();
    const child = startBoard(port, stateFile, extraEnv);
    try {
      await waitHealth(port, child, 20000);
      return { port, child };
    } catch (err) {
      lastErr = err;
      await stopBoard(child);
    }
  }
  throw lastErr;
}

async function call(port, p, { token = ADMIN, body, extraHeaders = {} } = {}) {
  const headers = { 'x-board-token': token, ...extraHeaders };
  const init = { method: body === undefined ? 'GET' : 'POST', headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  let json = null;
  try { json = await r.json(); } catch { /* ignore */ }
  return { status: r.status, json };
}

async function stopBoard(child) {
  if (child.exitCode === null) {
    child.kill();
    await new Promise((r) => {
      const t = setTimeout(r, 3000);
      child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
}

test('R-09：名单为空 + 伪 X-Forwarded-For: 8.8.8.8 → 忽略头；回环不再豁免身份校验', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-proxy-empty-'));
  const port = await freeSafePort();
  const child = startBoard(port, path.join(dir, 'state.json'));
  try {
    await waitHealth(port, child);
    await call(port, '/api/create', { body: { task_id: 't-local', goal: 'g', machine: 'worker-1' } });
    // Issue #10-2 复审契约变更：取消回环身份豁免，没有 machine/holder 的写入一律 identity-required。
    const r = await call(port, '/api/mark', {
      body: { task_id: 't-local', note: 'spoofed-xff' },
      extraHeaders: { 'X-Forwarded-For': '8.8.8.8' },
    });
    assert.equal(r.status, 400, `无身份的回环写入应 identity-required，实际 ${r.status} ${JSON.stringify(r.json)}`);
    assert.equal(r.json?.error, 'identity-required');
    // 带合法身份时伪造的 X-Forwarded-For 仍被忽略（名单为空不信任该头），写入成功。
    const ok = await call(port, '/api/mark', {
      body: { task_id: 't-local', machine: 'worker-1', note: 'with-identity' },
      extraHeaders: { 'X-Forwarded-For': '8.8.8.8' },
    });
    assert.equal(ok.status, 200, `带 machine 身份时应忽略 X-Forwarded-For，实际 ${ok.status} ${JSON.stringify(ok.json)}`);
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R-09：GP_BOARD_TRUSTED_PROXIES=127.0.0.1 + X-Forwarded-For: 8.8.8.8 → 视为非本机（identity-required）', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-proxy-hit-'));
  const port = await freeSafePort();
  const child = startBoard(port, path.join(dir, 'state.json'), {
    GP_BOARD_TRUSTED_PROXIES: '127.0.0.1',
  });
  try {
    await waitHealth(port, child);
    await call(port, '/api/create', { body: { task_id: 't-remote', goal: 'g', machine: 'worker-1' } });
    const rMark = await call(port, '/api/mark', {
      body: { task_id: 't-remote', note: 'via-proxy' },
      extraHeaders: { 'X-Forwarded-For': '8.8.8.8, 10.0.0.1' },
    });
    assert.equal(rMark.status, 400, `受信代理转发外网 IP 应触发 identity-required，实际 ${rMark.status} ${JSON.stringify(rMark.json)}`);
    assert.equal(rMark.json?.error, 'identity-required');

    const rRel = await call(port, '/api/release', {
      body: { task_id: 't-remote', status: 'done' },
      extraHeaders: { 'X-Forwarded-For': '8.8.8.8' },
    });
    assert.equal(rRel.status, 400);
    assert.equal(rRel.json?.error, 'identity-required');
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R-09：非法 CIDR 配置 → 进程正常启动、忽略非法项且请求正常', { skip: !hasPython && 'python 不可用' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-proxy-bad-'));
  const { port, child } = await startHealthyBoard(path.join(dir, 'state.json'), {
    GP_BOARD_TRUSTED_PROXIES: 'not-a-cidr,999.999.999.999/33',
  });
  try {
    await waitHealth(port, child);
    const h = await call(port, '/api/health');
    assert.equal(h.status, 200);
    assert.equal(h.json?.ok, true);
    assert.match(child.__getStderr(), /GP_BOARD_TRUSTED_PROXIES/);
  } finally {
    await stopBoard(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
