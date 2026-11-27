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
 * 本脚本：临时任务 + helper 拷贝，20 秒后断言任务仍是 Running、日志仍在增长。
 * 只在本机 Windows + 有 ScheduledTasks 模块时运行，否则 SKIP（exit 0）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..');
const TASK = 'DSHRescueLifecycleSmoke';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pwsh(script, timeout = 60000) {
  return spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });
}

function skip(why) {
  console.log(`SKIP rescue-lifecycle: ${why}`);
  process.exit(0);
}

if (process.platform !== 'win32') skip('not windows');
const probe = pwsh("if (Get-Command Register-ScheduledTask -ErrorAction SilentlyContinue) { 'OK' } else { 'NO-SCHED' }");
if (!/OK/.test(probe.stdout || '')) skip('ScheduledTasks unavailable');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-life-'));
for (const f of ['rescue-start-helper.ps1', 'restart-guard.ps1']) {
  fs.copyFileSync(path.join(REPO, 'scripts', 'deploy', f), path.join(dir, f));
}
const helper = path.join(dir, 'rescue-start-helper.ps1');

function unregister() {
  pwsh(`Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false -ErrorAction SilentlyContinue`);
}
unregister();

const before = new Set(fs.readdirSync(os.tmpdir()).filter((x) => /^dsh-rescue-start-.*\.log$/.test(x)));
const reg = pwsh(`$pwsh = (Get-Process -Id $PID).Path
$act = New-ScheduledTaskAction -Execute $pwsh -Argument '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${helper}"'
$trg = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(2)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
$prn = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName '${TASK}' -Action $act -Trigger $trg -Settings $settings -Principal $prn -Force | Out-Null
'REGISTERED'`);
if (!/REGISTERED/.test(reg.stdout || '')) {
  console.error('register failed:', (reg.stderr || '').trim());
  unregister();
  process.exit(1);
}

const fail = (msg) => {
  console.error(`FAIL rescue-lifecycle: ${msg}`);
  pwsh(`Stop-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue`);
  unregister();
  process.exit(1);
};

// 等 helper 起来（最多 20 秒）
let logFile = '';
for (let i = 0; i < 20 && !logFile; i++) {
  await sleep(1000);
  const now = fs.readdirSync(os.tmpdir()).filter((x) => /^dsh-rescue-start-.*\.log$/.test(x));
  const fresh = now.filter((x) => !before.has(x));
  if (fresh.length) logFile = path.join(os.tmpdir(), fresh.sort().slice(-1)[0]);
}
if (!logFile) fail('helper 未写出日志（任务可能没跑起来）');
const firstText = fs.readFileSync(logFile, 'utf8');
if (!/rescue-v2 start/.test(firstText)) fail('日志缺少启动行');

// 关键断言：再等 20 秒，任务必须还在 Running（旧代码会在此前注销自己任务并被终止）
await sleep(20000);
const stateOut = pwsh(`$t = Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue; if ($t) { [string]$t.State } else { 'MISSING' }`);
const state = String(stateOut.stdout || '').trim();
if (state === 'MISSING') fail('任务消失了 —— helper 注销了自己所属的任务（P1-A 回归）');
if (state !== 'Running') fail(`20 秒后任务状态应为 Running，实际 ${state}`);

const text = fs.readFileSync(logFile, 'utf8');
const lines = text.split('\n').filter(Boolean).length;
if (!/board=/.test(text)) fail('日志缺少 board 行（helper 可能没真正执行）');
// 注意：心跳正常时循环是静默 sleep（不写日志），所以不能拿「有没有 heartbeat 行」判断存活；
// 关键证据是 20 秒后任务仍为 Running（旧代码此时已被 Task Scheduler 终止、任务消失）。

console.log(`PASS rescue-lifecycle: state=${state} lines=${lines} (任务存活，未自杀)`);
pwsh(`Stop-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue`);
unregister();
process.exit(0);
