// maint-verbs-restart-spawn.test.mjs — 重启路径的计划任务注册语义（v2.8.9 起不再用 inline 子进程）。
//
// 覆盖：
//   1. 注册器可执行文件不存在（真实 spawn 异步 ENOENT）→ 不得返回 ok，必须给可操作 note；
//   2. 注册成功（pwsh 退出 0 + marker REGISTERED）→ mode=scheduled-inline，脚本含杀/起；
//   3. 注册器退出 1 → blocked，脚本清理掉、不留半成品；
//   4. 注册器挂起不退出 → 超时后 blocked，晚到 error 不崩进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMaintVerbs } from '../../lib/worker/maint-verbs.js';

const quietLog = { info() {}, warn() {}, error() {}, debug() {} };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-maint-restart-spawn-'));
}

// 假注册器：按 exitCode 退出；成功时写 marker。
function fakeRegistrar({ exitCode = 0, writeMarker = true, hang = false } = {}) {
  return (exe, args) => {
    const child = new EventEmitter();
    child.pid = 1234;
    child.kill = () => true;
    const cmd = Array.isArray(args) ? args[args.length - 1] : String(args);
    const markerMatch = /Set-Content -LiteralPath '([^']+)'/.exec(cmd);
    setTimeout(() => {
      if (hang) return;
      if (writeMarker && exitCode === 0 && markerMatch) {
        try { fs.writeFileSync(markerMatch[1], 'REGISTERED ' + new Date().toISOString() + '\n', 'utf8'); } catch {}
      }
      child.emit('exit', exitCode);
    }, 5);
    return child;
  };
}

function verbsWith(spawnImpl, overrides = {}) {
  return createMaintVerbs({
    config: { maintenanceAllowRestart: true, dshExePath: process.execPath, ...overrides },
    log: quietLog,
    fs,
    spawnImpl,
    pkgDir: tmpDir(),
    profileDir: tmpDir(),
    now: () => Date.now(),
  });
}

test('restart：注册器可执行文件不存在（真实 spawn ENOENT）→ 不得返回 ok，note 可操作', async () => {
  const dir = tmpDir();
  const v = verbsWith(spawn, { pwshPath: path.join(dir, 'pwsh-does-not-exist.exe') });
  const r = await v.run('restart', { delayMs: 3000 }, { taskId: 't-enoent' });
  assert.equal(r.ok, false);
  assert.match(r.note, /计划任务注册失败/);
  assert.match(r.note, /本地重启/);
  assert.ok(!/Stop-Process/.test(r.note), 'note 不该把脚本正文塞进来');
});

test('restart：注册成功 → scheduled-inline，脚本含杀/起，marker 已写', async () => {
  const v = verbsWith(fakeRegistrar({ exitCode: 0 }));
  const r = await v.run('restart', { delayMs: 3000 }, { taskId: 't-ok' });
  assert.equal(r.ok, true, '实际 note=' + r.note);
  assert.equal(r.mode, 'scheduled-inline');
  assert.ok(r.scriptPath && fs.existsSync(r.scriptPath), '重启脚本必须落盘');
  const script = fs.readFileSync(r.scriptPath, 'utf8');
  assert.match(script, /Stop-Process/);
  assert.match(script, /Start-Process/);
  assert.match(r.note, /计划任务/);
});

test('restart：注册器退出 1 → blocked，脚本清理，不返回 ok', async () => {
  const v = verbsWith(fakeRegistrar({ exitCode: 1, writeMarker: false }));
  const r = await v.run('restart', { delayMs: 3000 }, { taskId: 't-fail' });
  assert.equal(r.ok, false);
  assert.match(r.note, /计划任务注册失败/);
  assert.equal(r.scriptPath || undefined, undefined, '失败时不应把 scriptPath 交出去');
});

test('restart：注册器挂起 → 超时 blocked，晚到 error 不崩进程', async () => {
  const child = new EventEmitter();
  child.pid = 4321;
  child.kill = () => true;
  const spawnImpl = () => {
    setTimeout(() => child.emit('error', new Error('late boom')), 30);
    return child;
  };
  const v = createMaintVerbs({
    config: { maintenanceAllowRestart: true, dshExePath: process.execPath },
    log: quietLog,
    fs,
    spawnImpl,
    pkgDir: tmpDir(),
    profileDir: tmpDir(),
    now: () => Date.now(),
    spawnTimeoutMs: 20,
  });
  const r = await v.run('restart', { delayMs: 3000 }, { taskId: 't-hang' });
  assert.equal(r.ok, false);
  assert.match(r.note, /计划任务注册失败/);
});
