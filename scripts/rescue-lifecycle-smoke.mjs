#!/usr/bin/env node
/**
 * rescue-lifecycle-smoke.mjs —— 看门狗「任务生命周期」回归（v2.8.12，外审 A P1-A）。
 *
 * 背景：rescue-start-helper.ps1 曾经在第 5 行注销自己所属的计划任务
 * （Unregister-ScheduledTask -TaskName 'DSHRescueStart'）。Task Scheduler 会在
 * 10–20 秒内终止该动作进程，而第一次 60s 复查在循环里 —— 于是看门狗永远走不到
 * restart-guard，2.8.10 的修复在生产路径上不可达。单测（Test-RestartInProgress）
 * 全绿也发现不了这个问题，必须真的注册任务、真的跑起来看它还活不活。
 *
 * 隔离保护：本脚本强制使用临时回环 /api/board、独立配置文件、独立日志目录、
 * 假目标进程名与 -DryRun，并在注册任务前 fail-closed 校验 helper 具备隔离保护，
 * 绝不针对本机真实 DeepSeek Harness 执行 Stop-Process 或重启。
 * 只在本机 Windows + 有 ScheduledTasks 模块时运行，否则 SKIP（exit 0）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { isBlockedPort } from '../lib/safe-port.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const TASK = 'DSHRescueLifecycleSmoke';
const SMOKE_TOKEN = 'smoke-test-token';
const SMOKE_MACHINE = 'rescue-lifecycle-smoke-isolated';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pwsh(script, timeout = 60000) {
  return spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });
}

function psSingleQuote(s) {
  return String(s).replace(/'/g, "''");
}

function skip(why) {
  console.log(`SKIP rescue-lifecycle: ${why}`);
  process.exit(0);
}

function getDshPids() {
  const r = pwsh("@(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Sort-Object Id | ForEach-Object { $_.Id }) -join ','");
  const raw = String(r.stdout || '').trim();
  if (!raw) return [];
  return raw.split(',').map((x) => x.trim()).filter(Boolean);
}

async function listenLoopback(server, attempts = 12) {
  for (let i = 0; i < attempts; i += 1) {
    await new Promise((resolve, reject) => {
      const onErr = (err) => { server.removeListener('error', onErr); reject(err); };
      server.once('error', onErr);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', onErr); resolve(); });
    });
    const addr = server.address();
    const port = addr && typeof addr === 'object' ? addr.port : null;
    if (port && !isBlockedPort(port)) return port;
    await new Promise((r) => server.close(r));
  }
  throw new Error('listenLoopback: 未能分配非禁用回环端口');
}

function verifyHelperIsolation(helperSrc) {
  const required = [
    '[switch]$DryRun',
    '[string]$TargetProcessName',
    '[string]$ConfigPath',
    '[string]$LogDir',
  ];
  for (const token of required) {
    if (!helperSrc.includes(token)) {
      return `helper 缺少隔离参数 ${token}`;
    }
  }
  const dryRunIdx = helperSrc.indexOf('if ($DryRun)');
  const stopIdx = helperSrc.indexOf('Stop-Process');
  if (dryRunIdx < 0 || stopIdx < 0 || dryRunIdx >= stopIdx) {
    return 'helper 未在 Stop-Process 前设置 if ($DryRun) 阻断保护';
  }
  return '';
}

if (process.platform !== 'win32') skip('not windows');
const probe = pwsh("if (Get-Command Register-ScheduledTask -ErrorAction SilentlyContinue) { 'OK' } else { 'NO-SCHED' }");
if (!/OK/.test(probe.stdout || '')) skip('ScheduledTasks unavailable');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-life-'));
for (const f of ['rescue-start-helper.ps1', 'restart-guard.ps1']) {
  fs.copyFileSync(path.join(REPO, 'scripts', 'deploy', f), path.join(dir, f));
}
const helper = path.join(dir, 'rescue-start-helper.ps1');
const helperSrc = fs.readFileSync(helper, 'utf8');
const isolationProblem = verifyHelperIsolation(helperSrc);
if (isolationProblem) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.error(`FAIL rescue-lifecycle: ${isolationProblem}（fail-closed：拒绝注册计划任务）`);
  process.exit(1);
}

let server = null;
let cleaned = false;

function unregister() {
  pwsh(`Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false -ErrorAction SilentlyContinue`);
}

function stopAndUnregister() {
  pwsh(`Stop-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue`);
  unregister();
}

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { stopAndUnregister(); } catch {}
  if (server) {
    try { await new Promise((r) => server.close(r)); } catch {}
    server = null;
  }
  await sleep(300);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    cleanup().finally(() => process.exit(130));
  });
}

try {
  server = http.createServer((req, res) => {
    const reqUrl = String(req.url || '');
    if (!reqUrl.startsWith('/api/board')) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    if (String(req.headers['x-board-token'] || '') !== SMOKE_TOKEN) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    // 刻意返回大小写重复键，验证真实计划任务路径不会因解析失败误判。
    const body = `{"machines":{"${SMOKE_MACHINE}":{"last_seen":${nowSec}},"${SMOKE_MACHINE.toUpperCase()}":{"last_seen":100}}}`;
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(body);
  });
  const port = await listenLoopback(server);
  const fakeConfig = path.join(dir, 'smoke-config.json');
  const fakeExe = path.join(dir, 'nonexistent-smoke-dummy.exe');
  const targetProc = `dsh-rescue-smoke-dummy-${process.pid}`;
  fs.writeFileSync(
    fakeConfig,
    JSON.stringify({
      token: SMOKE_TOKEN,
      boardUrl: `http://127.0.0.1:${port}`,
      machine: SMOKE_MACHINE,
    }),
    'utf8',
  );

  const beforePids = getDshPids();
  unregister();

  const argParts = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy Bypass',
    '-WindowStyle Hidden',
    `-File "${helper}"`,
    '-DryRun',
    `-TargetProcessName "${targetProc}"`,
    `-TargetExePath "${fakeExe}"`,
    `-ConfigPath "${fakeConfig}"`,
    `-LogDir "${dir}"`,
    '-WindowSeconds 90',
  ].join(' ');
  const reg = pwsh(`$pwsh = (Get-Process -Id $PID).Path
$act = New-ScheduledTaskAction -Execute $pwsh -Argument '${psSingleQuote(argParts)}'
$trg = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(2)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
$prn = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName '${TASK}' -Action $act -Trigger $trg -Settings $settings -Principal $prn -Force | Out-Null
'REGISTERED'`);
  if (!/REGISTERED/.test(reg.stdout || '')) {
    throw new Error(`register failed: ${(reg.stderr || '').trim()}`);
  }

  // 等 helper 起来（最多 20 秒），只在隔离 LogDir 内检索日志。
  let logFile = '';
  for (let i = 0; i < 20 && !logFile; i += 1) {
    await sleep(1000);
    const fresh = fs.readdirSync(dir).filter((x) => /^dsh-rescue-start-.*\.log$/.test(x));
    if (fresh.length) logFile = path.join(dir, fresh.sort().slice(-1)[0]);
  }
  if (!logFile) throw new Error('helper 未在隔离目录写出日志（任务可能没跑起来）');
  const firstText = fs.readFileSync(logFile, 'utf8');
  if (!/rescue-v2 start/.test(firstText)) throw new Error('日志缺少启动行');
  if (!/dryRun=True/.test(firstText)) throw new Error('日志缺少 dryRun=True 隔离确认');

  // 关键断言：再等 20 秒，任务必须还在 Running（旧代码会在此前注销自己任务并被终止）
  await sleep(20000);
  const stateOut = pwsh(`$t = Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue; if ($t) { [string]$t.State } else { 'MISSING' }`);
  const state = String(stateOut.stdout || '').trim();
  if (state === 'MISSING') throw new Error('任务消失了 —— helper 注销了自己所属的任务（P1-A 回归）');
  if (state !== 'Running') throw new Error(`20 秒后任务状态应为 Running，实际 ${state}`);

  const text = fs.readFileSync(logFile, 'utf8');
  const lines = text.split('\n').filter(Boolean).length;
  if (!/board=http:\/\/127\.0\.0\.1:/.test(text)) throw new Error('日志缺少隔离回环 board 行（helper 可能没读取隔离配置）');
  if (/restarting DSH/.test(text)) throw new Error('隔离 DryRun 模式下出现了 restarting DSH');

  const afterPids = getDshPids();
  const afterSet = new Set(afterPids);
  const missingPids = beforePids.filter((pid) => !afterSet.has(pid));
  if (missingPids.length > 0) {
    throw new Error(`本机真实 DeepSeek Harness 进程发生退出（missing PIDs: ${missingPids.join(',')}）`);
  }

  console.log(`PASS rescue-lifecycle: state=${state} lines=${lines} dryRun=True dshPidsUntouched=${beforePids.length} (任务存活，未自杀，未触碰真实 DSH)`);
  await cleanup();
  process.exit(0);
} catch (err) {
  console.error(`FAIL rescue-lifecycle: ${err && err.message ? err.message : String(err)}`);
  await cleanup();
  process.exit(1);
} finally {
  await cleanup();
}
