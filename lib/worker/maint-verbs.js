// maint-verbs — 维护通道写动词（v2.7 维护写通道的执行层）。
//
// 背景：A1（maint-ticket.js）提供了「一次性写授权票据」的签发/校验/重放防护，
// 本文件是 A2 —— 写动词（upgrade / config-set / restart / approve）的「检查 + 执行」层。
//
// 顺序约束（契约 §4，盘古 P2-6 的正解）：本模块的 run() 只做「检查 + 执行」，
// **不负责记 nonce**。nonce 落盘（recordNonce）由调用方在 run() 之前完成——
// 先落盘，再执行；崩了也只是票据被烧掉，不会重放。
//
// 安全约束（与 maintenance.js / maint-ticket.js 同源）：
//   · 不 import child_process（restart 走注入的 spawnImpl，生产实现由调用方注入）；
//   · 不联网、不读 payload 指定路径（upgrade 的 file 只取文件名，基准目录是
//     config.maintenancePkgDir 配置常量，不是任务书文本）；
//   · 票据内容（sig/公钥/nonce）不进 note/日志 —— 本模块只 reason 常量 + 具体
//     原因描述（如「hash 不符」），不含任何票据字段；
//   · 不放宽既有闸门（exec 白名单、agent 白名单、只读通道动词表）—— 本模块是
//     维护写通道的独立层，不碰那些表。
//
// 契约：_a2-contract.md（主控定，本文件严格遵循）。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { extractTarGz } from './tar.js';
import { writeManifestToDir } from '../install-manifest.js';
import { createAgentApprovals, approvalExtras, APPROVAL_TTL_MS } from './agent-approval.js';
import { parseModelRef } from './agent-runner.js';
import { withFileLock } from '../state-file.mjs';

export const WRITE_VERBS = Object.freeze(['upgrade', 'config-set', 'restart', 'approve']);

/** 写动词的 reason 常量（契约 §5，全部以 maint- 开头） */
export const MAINT_VERB_REASONS = Object.freeze({
  PAYLOAD_INVALID: 'maint-payload-invalid',
  VERB_UNKNOWN: 'maint-verb-unknown',
  PKG_MISSING: 'maint-pkg-missing',
  PKG_OUTSIDE: 'maint-pkg-outside',
  PKG_HASH: 'maint-pkg-hash',
  PKG_NAME: 'maint-pkg-name',
  INSTALL_FAILED: 'maint-install-failed',
  CONFIG_KEY_DENIED: 'maint-config-key-denied',
  CONFIG_INVALID: 'maint-config-invalid',
  CONFIG_WRITE_FAILED: 'maint-config-write-failed',
  RESTART_DISABLED: 'maint-restart-disabled',
  RESTART_PATH: 'maint-restart-path',
  SPAWN_FAILED: 'maint-spawn-failed',
});

/** note 上限：与 maintenance.js 的 NOTE_MAX 同量级（worker 还要加前缀，总 480） */
const NOTE_BUDGET = 400;
/** v2.10.3（SEC-12）：升级包输入上限 128 MiB —— 先 stat 拒绝，再整文件读入。 */
const MAX_UPGRADE_TGZ_BYTES = 128 * 1024 * 1024;

/**
 * v2.7.0（安全审计 C-17）：数字型配置值的统一格式。
 * 整数用 String(Math.trunc(n))（20 不会写成 020，1e2 也不会写成 1e+2）；
 * 非整数保留原值；NaN/Infinity/非 number 一律返回 null —— 调用方按
 * maint-config-invalid 处理，绝不把 Infinity 写进 cordis.patch.yml。
 */
export function formatNumber(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Number.isInteger(n) ? String(Math.trunc(n)) : String(n);
}

/** 单行化 + 截断（与 maintenance.js 的 oneLine 同构，自实现保持模块自洽） */
function oneLine(text, max = NOTE_BUDGET) {
  const t = String(text ?? '')
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  return t.length <= max ? t : t.slice(0, max - 1) + '…';
}

/** 时间戳 yyyyMMdd-HHmmss（备份目录/文件名用） */
function stamp(nowMs) {
  const d = new Date(Number(nowMs) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 路径是否在根内（realpath 后，按分隔符边界，大小写不敏感，兼容 Win32 `\` 与 POSIX `/`） */
function isWithin(child, parent) {
  const norm = (v) => {
    const s = String(v || '').replace(/\//g, '\\');
    if (/^[A-Za-z]:\\$/.test(s) || s === '\\') return s.toLowerCase();
    return s.replace(/\\+$/, '').toLowerCase();
  };
  const c = norm(child);
  const p = norm(parent);
  if (!c || !p) return false;
  if (c === p) return true;
  return c.startsWith(p.endsWith('\\') ? p : p + '\\');
}

/** 真实路径（解析 symlink/junction；目标不存在时从最近已存在祖先拼回） */
function realPath(p, fsImpl) {
  const abs = path.resolve(p);
  const tail = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fsImpl.realpathSync.native(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** sha256 hex */
function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// ── 1. 任务书解析（契约 §1）────────────────────────────────────────────

/**
 * 解析写动词任务书。
 * 格式：第一段单行 JSON + 第二行 `ticket=<base64url>`。
 * @param {string} raw 任务书 goal 文本
 * @returns {{ok: true, payloadText: string, payload: object, ticket: string} | {ok: false, error: string}}
 */
export function parseWriteGoal(raw) {
  const text = String(raw ?? '');
  const lines = text.split(/\r?\n/);
  // 找最后一条非空行，若以 ticket= 开头 → 票据行
  let ticketLineIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim() === '') continue;
    if (lines[i].trim().startsWith('ticket=')) ticketLineIdx = i;
    break;
  }
  // 没有 ticket 行 → 不是写动词请求（走原有只读逻辑）
  if (ticketLineIdx < 0) return { ok: false, error: 'maint-no-ticket' };
  // payload 行 = 票据行之前的所有行，去掉末尾空行（不 trim 内部空白）
  const payloadLines = lines.slice(0, ticketLineIdx);
  while (payloadLines.length && payloadLines[payloadLines.length - 1].trim() === '') payloadLines.pop();
  const payloadText = payloadLines.join('\n');
  // payload 必须原样 JSON 解析（不 trim 内部空白、不重新序列化）
  let payload;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    return { ok: false, error: MAINT_VERB_REASONS.PAYLOAD_INVALID };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: MAINT_VERB_REASONS.PAYLOAD_INVALID };
  }
  // verb 校验
  const verb = String(payload.verb || '').trim().toLowerCase();
  if (!verb || !WRITE_VERBS.includes(verb)) {
    return { ok: false, error: MAINT_VERB_REASONS.VERB_UNKNOWN };
  }
  const ticket = lines[ticketLineIdx].trim().slice('ticket='.length).trim();
  return { ok: true, payloadText, payload, ticket };
}

// ── 2. 写动词执行层 ─────────────────────────────────────────────────────

/**
 * @param {object} opts
 * @param {object} opts.config 归一化配置（含 maintenancePkgDir / maintenanceAllowRestart / dshExePath / stateDir / pwshPath / machine）
 * @param {object} [opts.log] 日志（只记 reason 级，不含票据内容）
 * @param {Function} [opts.now] 当前时间 ms
 * @param {object} [opts.fs] fs 实现（注入测试）
 * @param {Function} [opts.spawnImpl] spawn 实现（restart 用，注入测试）
 * @param {string} opts.pkgDir 插件自己的安装目录（调用方用 fileURLToPath 推）
 * @param {string} opts.profileDir DSH profile 目录（cordis.patch.yml 所在处）
 */
/**
 * 重启助手的日志落点（JS 侧写同一条路径，回执 hint 也用它）。
 * stateDir 配置了 → <stateDir>/restart-<slug>.log；否则 %TEMP%\dsh-maint-restart.log。
 */
export function restartLogPath(stateDir, taskSlug) {
  const slug = String(taskSlug || 'task').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').replace(/[._]+$/, '') || 'task';
  const root = String(stateDir || '').trim();
  if (!root) return '';
  return path.join(path.resolve(root), `restart-${slug}.log`);
}

/** spawn 确认等待超时（ms）：等 child 'spawn' 或 'error' 事件 */
export const SPAWN_CONFIRM_TIMEOUT_MS = 4000;

/**
 * 解析 pwsh 候选列表：
 * - 若显式配置了 config.pwshPath，只尝试该路径（不静默兜底，便于显式排障与测试）；
 * - 否则依次尝试：pwsh.exe (PATH) → %LOCALAPPDATA%\Programs\PowerShell\7\pwsh.exe
 *   → %ProgramFiles%\PowerShell\7\pwsh.exe → powershell.exe。
 */
export function resolvePwshCandidates(config = {}, env = process.env) {
  const explicit = String((config && config.pwshPath) || '').trim();
  if (explicit) return [explicit];
  const joinWin = (base, ...parts) => (/^[A-Za-z]:/.test(base) || base.includes('\\'))
    ? path.win32.join(base, ...parts)
    : path.join(base, ...parts);
  const out = [];
  const localAppData = String((env && env.LOCALAPPDATA) || '').trim();
  if (localAppData) {
    out.push(joinWin(localAppData, 'Programs', 'PowerShell', '7', 'pwsh.exe'));
  }
  const programFiles = String((env && (env.ProgramFiles || env.PROGRAMFILES)) || '').trim();
  if (programFiles) {
    out.push(joinWin(programFiles, 'PowerShell', '7', 'pwsh.exe'));
  }
  out.push('pwsh.exe');
  out.push('powershell.exe');
  const seen = new Set();
  return out.filter((c) => {
    const key = c.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 确认后台子进程确实启动（等 'spawn' 或 'error'，默认 4 秒超时）。
 * Node 的 child_process.spawn() 在 ENOENT/EACCES 等场景不会同步 throw，而是异步 emit 'error'；
 * 不等事件直接 return ok 会导致「假重启」。兼容只记录参数且不返回 EventEmitter 的单测桩。
 */
function spawnAndConfirm(spawnImpl, cmd, args, spawnOpts, timeoutMs = SPAWN_CONFIRM_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(cmd, args, spawnOpts);
    } catch (err) {
      reject(err);
      return;
    }
    if (!child || typeof child.once !== 'function') {
      resolve({ child, confirmed: false, pid: 0 });
      return;
    }
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (typeof child.removeListener === 'function') {
        child.removeListener('spawn', onSpawn);
        child.removeListener('error', onError);
      }
      fn(val);
    };
    const swallowLateError = () => {};
    const onSpawn = () => {
      if (typeof child.on === 'function') child.on('error', swallowLateError);
      try { if (typeof child.unref === 'function') child.unref(); } catch { /* ignore */ }
      finish(resolve, { child, confirmed: true, pid: child.pid || 0 });
    };
    const onError = (err) => {
      finish(reject, err || new Error(`spawn ${cmd} error`));
    };
    const timer = setTimeout(() => {
      // v2.8.0（FIX-13）：超时只 reject 不 kill，会留下一个「已确认 spawn 但永不退出」的
      // 子进程占着 pwsh/句柄（真机出现过残留）。超时一律先杀再报错。
      try { if (typeof child.kill === 'function') child.kill(); } catch { /* ignore */ }
      if (typeof child.on === 'function') child.on('error', swallowLateError);
      const err = new Error(`spawn ${cmd} timeout after ${timeoutMs}ms`);
      err.code = 'ETIMEDOUT';
      finish(reject, err);
    }, timeoutMs);
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
}

/**
 * 等子进程真正退出（不是只等 'spawn'）。
 *
 * v2.8.9（外审 R-01/R-06）：`spawnAndConfirm` 在 'spawn' 事件就 resolve，
 * 注册器后来是成功还是失败完全看不到，于是「注册失败」也会被当成成功回执。
 * 计划任务注册必须等注册器退出并检查退出码/标记文件。
 */
function spawnAndWait(spawnImpl, cmd, args, spawnOpts, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(cmd, args, spawnOpts);
    } catch (err) {
      resolve({ ok: false, code: null, error: (err && err.message) || String(err) });
      return;
    }
    if (!child || typeof child.once !== 'function') {
      resolve({ ok: true, code: 0, stub: true });
      return;
    }
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // 结算后仍可能晚到 'error'（超时 kill 之后子进程才报错）；挂一个永久 noop 监听，
      // 否则 EventEmitter 会把它抛成 uncaughtException（外审 F-01 同类问题）。
      if (typeof child.on === 'function') child.on('error', () => {});
      resolve(val);
    };
    const timer = setTimeout(() => {
      try {
        if (typeof child.kill === 'function') child.kill();
      } catch {
        /* ignore */
      }
      finish({ ok: false, code: null, timedOut: true, error: `spawn ${cmd} timeout after ${timeoutMs}ms` });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.once('error', (err) => finish({ ok: false, code: null, error: (err && err.message) || String(err) }));
    child.once('exit', (code) => finish({ ok: code === 0, code }));
  });
}

/**
 * 注册一次性计划任务，等注册器退出并核对标记文件。
 *
 * 关键约束（外审 R-01）：
 *   · 任务动作的 -Execute 必须是**绝对路径**：`pwsh.exe` 这种裸名在 Task Scheduler
 *     里解析不到，实测 LastTaskResult=0x80070002，任务根本不跑；
 *   · 只注册触发器，不 Start-ScheduledTask（立即 Start + 未来触发器 = 双跑）；
 *   · 注册成功/失败写标记文件，JS 侧读标记 + 退出码，失败必须能被上层看到。
 */
async function registerScheduledTask({
  taskName,
  scriptPath,
  delaySeconds,
  markerPath,
  description,
  spawnImpl,
  fsImpl,
  config,
  env,
  log,
  spawnTimeoutMs = 30000,
}) {
  // v2.8.10（外审 A P3-1）：注册器的 spawn 超时独立于 createMaintVerbs 的默认值（4000ms），
  // 否则慢机器上注册还没跑完就被判超时。
  const regTimeoutMs = Math.max(15000, Number(spawnTimeoutMs) || 30000);
  const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const regCmd = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    // $PID 是当前注册器 pwsh 的 PID —— 用它的可执行文件绝对路径，避免裸名解析失败。
    '  $pwsh = (Get-Process -Id $PID).Path',
    `  $act = New-ScheduledTaskAction -Execute $pwsh -Argument ${psq(`-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${scriptPath}"`)}`,
    `  $trg = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(${Math.max(1, Number(delaySeconds) || 5)})`,
    '  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 20)',
    '  $uid = "$env:USERDOMAIN\\$env:USERNAME"',
    '  $prn = New-ScheduledTaskPrincipal -UserId $uid -LogonType Interactive -RunLevel Limited',
    `  Register-ScheduledTask -TaskName ${psq(taskName)} -Action $act -Trigger $trg -Settings $settings -Principal $prn -Description ${psq(description || 'dsh-job-board one-shot')} -Force | Out-Null`,
    `  Set-Content -LiteralPath ${psq(markerPath)} -Value ('REGISTERED ' + (Get-Date).ToString('o')) -Encoding utf8`,
    '} catch {',
    `  Set-Content -LiteralPath ${psq(markerPath)} -Value ('FAILED ' + $_.Exception.Message) -Encoding utf8`,
    '  exit 1',
    '}',
  ].join('\n');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', regCmd];
  const spawnOpts = { stdio: 'ignore', windowsHide: true };
  const failures = [];
  let lastPwsh = '';
  for (const pwsh of resolvePwshCandidates(config, env)) {
    lastPwsh = pwsh;
    const res = await spawnAndWait(spawnImpl, pwsh, args, spawnOpts, regTimeoutMs);
    if (!res.ok) {
      failures.push({ pwsh, code: res.code, error: res.error || (res.timedOut ? 'timeout' : 'exit') });
      continue;
    }
    // 单测注入的桩 spawn 不会真的运行注册器，也就不会写 marker；按「已模拟注册成功」返回，
    // 生产路径（真实 ChildProcess）必须过了 marker 校验才算成功。
    if (res.stub) return { ok: true, pwsh, marker: 'REGISTERED (stub)', stub: true };
    let marker = '';
    try {
      marker = String(fsImpl.readFileSync(markerPath, 'utf8')).trim();
    } catch {
      /* ignore */
    }
    // v2.8.10（外审 A P3-2）：marker 读完即删，避免临时文件长期残留（注册结果已在本函数内判定）。
    try {
      if (fsImpl.existsSync(markerPath)) fsImpl.unlinkSync(markerPath);
    } catch {
      /* ignore */
    }
    if (/^REGISTERED\b/.test(marker)) return { ok: true, pwsh, marker };
    failures.push({ pwsh, code: res.code, error: marker || 'marker-missing' });
  }
  const f = failures[0] || {};
  // v2.8.12（外审 A P3-8）：注册超时可能「任务已建、marker 没写」。失败返回前尽力注销，
  // 避免留下一个指向已删除脚本的任务（下次同名的 -Force 注册会覆盖，但残留任务本身会误导看门狗）。
  if (failures.length) {
    try {
      const pwshClean = lastPwsh || resolvePwshCandidates(config, env)[0];
      const cleanCmd = `try { Unregister-ScheduledTask -TaskName ${psq(taskName)} -Confirm:$false -ErrorAction SilentlyContinue } catch {}`;
      await spawnAndWait(spawnImpl, pwshClean, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cleanCmd], spawnOpts, 15000);
    } catch { /* ignore */ }
  }
  log?.warn?.(`计划任务注册失败 ${taskName}: ${f.error || 'unknown'}`);
  return { ok: false, error: f.error || 'register-failed', code: f.code };
}

export function buildRestartScript({ delayMs, dshExe, pid, taskSlug, taskName, moveFrom, moveTo, expectFile, logFile }) {
  // v2.7.11（复审 P0/P1 修正）：
  //  ① 换目录不再「Remove-Item 失败静默 → Move-Item 把新目录挪成旧目录子目录」：Remove 加 -ErrorAction Stop、失败即 $fail、结束 exit 1；
  //  ② 日志里拼路径一律用单引号上下文（双引号内 $ 与 $(...) 会被 PowerShell 展开/执行）；
  //  ③ helper 自证成功：末尾 L 'restart-succeeded' / 失败 L 'restart-failed ...' + exit 1。
  const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  const d = Number.isFinite(Number(delayMs)) ? Math.max(0, Math.floor(Number(delayMs))) : 6000;
  const p = Number.isFinite(Number(pid)) ? Math.floor(Number(pid)) : 0;
  const slug = String(taskSlug || 'task').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').replace(/[._]+$/, '') || 'task';
  const logPath = String(logFile || '').trim();
  const logInit = logPath
    ? `$log = ${q(logPath)}`
    : `$log = Join-Path $env:TEMP 'dsh-maint-restart.log'`;
  // v2.8.1（弹窗修复）：目标若是控制台程序（.cmd/.bat/.ps1 垫片或 cmd/pwsh/node/python 等），
  // Start-Process 不加 -WindowStyle Hidden 会在桌面弹出一个黑色控制台窗口（默认终端设为
  // Windows Terminal 时表现为 "Terminal" 窗口闪几秒）。测试用 fake-dsh.cmd 走这条路径，
  // 每跑一次重启测试就闪一次；真实环境若 dshExePath 指向 .cmd 垫片同样会闪。
  const targetStr = String(dshExe || '').trim();
  const targetIsConsole = /\.(cmd|bat|ps1|psm1|vbs)$/i.test(targetStr)
    || /(^|[\\/])(cmd|powershell|pwsh|conhost|node|python|java|git|wsl|bash|sh)(\.exe)?$/i.test(targetStr);
  const lines = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    logInit,
    `$logDir = Split-Path -Parent $log`,
    `if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }`,
    `function L($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m" | Out-File -LiteralPath $log -Append -Encoding utf8 }`,
    // v2.8.10（外审 A P1-2）：把「拉起 DSH」抽成函数，成功/失败/恢复三条路径共用。
    // 拉起后短暂观察 1 秒：若进程立即以非零退出码崩溃，视为启动失败（换包路径将触发回滚）。
    `function Start-Dsh { $started = $false; foreach ($i in 1..3) { try { $sp = Start-Process -FilePath $target -WorkingDirectory (Split-Path -Parent $target)${targetIsConsole ? ' -WindowStyle Hidden' : ''} -ErrorAction Stop -PassThru; Start-Sleep -Seconds 1; if ($sp -and $sp.HasExited -and $sp.ExitCode -ne 0) { L ('start-exited-early attempt ' + $i + ' code=' + $sp.ExitCode); if ($i -lt 3) { Start-Sleep -Seconds (@(0,3,10)[$i]) }; continue }; $started = $true; L ('start ok attempt ' + $i); break } catch { L ('start failed attempt ' + $i + ': ' + $_.Exception.Message); if ($i -lt 3) { Start-Sleep -Seconds (@(0,3,10)[$i]) } } }; return $started }`,
    `$fail = ''`,
    `L ${q(`helper start task=${slug} pid=${p} delay=${d}`)}`,
    `Start-Sleep -Milliseconds ${d}`,
    `$target = ${q(dshExe)}`,
    `$killed = 0`,
    `foreach ($p in (Get-Process)) { $pp = $null; try { $pp = $p.Path } catch {}; if ($pp -and ($pp -eq $target)) { L ("kill path pid=" + $p.Id); try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; $killed++ } catch { L ("kill path failed: " + $_.Exception.Message) } } }`,
    `if ($killed -eq 0) { L 'path match none, fallback pid'; try { Stop-Process -Id ${p} -Force -ErrorAction Stop; $killed = 1; L 'fallback killed' } catch { L ("fallback failed: " + $_.Exception.Message) } }`,
    // v2.7.17：杀完必须自证「进程真的没了」。旧实现在权限/父子关系拒绝时静默继续，
    // 回执照样写「已排入重启」，副机实际没重启（worker-1 2026-11-23 真机两次复现）。
    `Start-Sleep -Milliseconds 800`,
    `$alive = @(Get-Process -Id ${p} -ErrorAction SilentlyContinue)`,
    `foreach ($t in (Get-Process -ErrorAction SilentlyContinue)) { $tp = $null; try { $tp = $t.Path } catch {}; if ($tp -and ($tp -eq ${q(dshExe)})) { $alive += $t } }`,
    `$alive = @($alive | Where-Object { $_ } | Sort-Object Id -Unique)`,
    `if ($alive.Count -gt 0) { $fail = 'kill-failed:' + (($alive | ForEach-Object { $_.Id }) -join ','); L ('restart-failed ' + $fail) }`,
    `Start-Sleep -Seconds 2`,
  ];
  if (moveFrom && moveTo) {
    // v2.8.0（FIX-10 / recheck S-1）：换包顺序改成「旧包先挪到 .pre-<ts>，再把新包挪进来」。
    // 旧实现是 Remove-Item 旧包 → Move-Item 新包：新包挪失败（占用/权限）时旧包已经没了，
    // 副机就停在「装不上也起不来」。现在任何一步失败都把旧包挪回原位，.pre- 目录不删。
    lines.push(`L ('swap ' + ${q(moveFrom)} + ' -> ' + ${q(moveTo)})`);
    lines.push(`$pre = ${q(moveTo)} + '.pre-' + (Get-Date -Format 'yyyyMMddHHmmss')`);
    lines.push(`if (-not $fail) { try { if (Test-Path -LiteralPath ${q(moveTo)}) { Move-Item -LiteralPath ${q(moveTo)} -Destination $pre -ErrorAction Stop; L ('old moved to ' + $pre) } } catch { $fail = 'move-old: ' + $_.Exception.Message; L ('restart-failed ' + $fail) } }`);
    lines.push(`if (-not $fail) { try { Move-Item -LiteralPath ${q(moveFrom)} -Destination ${q(moveTo)} -ErrorAction Stop } catch { $fail = 'move-new: ' + $_.Exception.Message; L ('restart-failed ' + $fail) } }`);
    lines.push(`if ($fail -and (Test-Path -LiteralPath $pre) -and -not (Test-Path -LiteralPath ${q(moveTo)})) { try { Move-Item -LiteralPath $pre -Destination ${q(moveTo)} -ErrorAction Stop; L 'old restored' } catch { L ('restore-failed: ' + $_.Exception.Message) } }`);
    if (expectFile) {
      lines.push(`if (-not $fail -and -not (Test-Path -LiteralPath ${q(expectFile)})) { $fail = 'verify-missing:' + ${q(expectFile)}; L ('restart-failed ' + $fail); $bad = ${q(moveTo)} + '.bad-' + (Get-Date -Format 'yyyyMMddHHmmss'); if (Test-Path -LiteralPath ${q(moveTo)}) { try { Move-Item -LiteralPath ${q(moveTo)} -Destination $bad -Force -ErrorAction Stop; L ('bad moved to ' + $bad) } catch {} }; if ((Test-Path -LiteralPath $pre) -and -not (Test-Path -LiteralPath ${q(moveTo)})) { try { Move-Item -LiteralPath $pre -Destination ${q(moveTo)} -ErrorAction Stop; L 'old restored' } catch {} } }`);
    }
  }
  lines.push(`L ('start ' + $target + '${targetIsConsole ? ' hidden=true' : ''}')`);
  // v2.8.0（FIX-10）：Start-Process 失败重试 2 次（3s/10s）。旧实现一次失败就放弃，
  // 而「刚杀完进程、文件句柄还没释放」正是 Start-Process 最容易瞬失败的窗口。
  // v2.8.1（弹窗修复）：控制台目标追加 -WindowStyle Hidden，避免桌面上闪一个黑窗口。
  // v2.8.10（外审 A P1-2）：任何失败路径（换包/校验/启动失败）都要尝试把 DSH 拉起来，
  // 否则副机停在「DSH 已杀、无进程」，且看门狗还可能因任务残留而永久跳过。
  lines.push(`if (-not $fail) { if (Start-Dsh) { L 'restart-succeeded' } else { $fail = 'start-failed'; L ('restart-failed ' + $fail) } }`);
  if (moveFrom && moveTo) {
    // 若换包成功但新包启动立刻失败，把 .pre-* 回滚回原位再拉起旧包，防止副机彻底离线；成功时保留最近 3 份 .pre-* 备份。
    lines.push(`if (($fail -eq 'start-failed') -and (Test-Path -LiteralPath $pre)) { $badStart = ${q(moveTo)} + '.bad-' + (Get-Date -Format 'yyyyMMddHHmmss'); if (Test-Path -LiteralPath ${q(moveTo)}) { try { Move-Item -LiteralPath ${q(moveTo)} -Destination $badStart -Force -ErrorAction Stop; L ('bad-start moved to ' + $badStart) } catch {} }; if (-not (Test-Path -LiteralPath ${q(moveTo)})) { try { Move-Item -LiteralPath $pre -Destination ${q(moveTo)} -ErrorAction Stop; L 'old restored after start-failed' } catch { L ('restore-after-start-failed: ' + $_.Exception.Message) } } }`);
    lines.push(`if (-not $fail) { try { $preParent = Split-Path -Parent ${q(moveTo)}; $preBase = Split-Path -Leaf ${q(moveTo)}; $oldPres = @(Get-ChildItem -LiteralPath $preParent -Directory -Filter ($preBase + '.pre-*') -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -Skip 3); foreach ($op in $oldPres) { try { Remove-Item -LiteralPath $op.FullName -Recurse -Force -ErrorAction SilentlyContinue } catch {} } } catch {} }`);
  }
  lines.push(`if ($fail) { if (($fail -notlike 'kill-failed*') -and (Test-Path -LiteralPath $target)) { L ('recovery start ' + $target); if (Start-Dsh) { L 'recovery-start-succeeded' } else { L 'recovery-start-failed' } } }`);
  // v2.8.12（外审 A P3-3）：不在这里注销自己所属的计划任务。
  // Task Scheduler 在动作里 Unregister 自己的任务会截断日志/退出码（与 P1-A 同机制）；
  // 看门狗已按「运行态 + 5 分钟窗口」判断，任务残留不会再被误判为「正在重启」。
  lines.push(`if ($fail) { exit 1 }`);
  lines.push(`exit 0`);
  return lines.filter((l) => typeof l === 'string' && l.length > 0).join('; ');
}

export function createMaintVerbs(opts = {}) {
  const config = opts.config || {};
  const board = opts.board || null;
  const log = opts.log || { info() {}, warn() {}, error() {}, debug() {} };
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const fsImpl = opts.fs || fs;
  const spawnImpl = typeof opts.spawnImpl === 'function' ? opts.spawnImpl : null;
  const env = opts.env || process.env;
  const spawnTimeoutMs = Number.isFinite(Number(opts.spawnTimeoutMs)) && Number(opts.spawnTimeoutMs) > 0
    ? Math.floor(Number(opts.spawnTimeoutMs))
    : SPAWN_CONFIRM_TIMEOUT_MS;
  const minDelayMs = Number.isFinite(Number(opts.minDelayMs)) && Number(opts.minDelayMs) >= 0
    ? Math.floor(Number(opts.minDelayMs))
    : 3000;
  const selfPid = Number.isFinite(Number(opts.pid)) && Number(opts.pid) > 0
    ? Math.floor(Number(opts.pid))
    : (Number(process.pid) || 0);
  // v2.6.20 集成修正：这两项目录既支持显式传参，也支持从归一化配置里取（配置层本来
  // 就有 profileDir / pkgDir 字段）。只认 opts 会让「调用方按契约从 config 取」悄悄退化成
  // 相对路径 —— 后果是 config-set 去改 cwd 下的 cordis.patch.yml（读到了就别处报错，读不到
  // 就 ENOENT），upgrade 把包装进错误的目录。
  const pkgDir = String(opts.pkgDir || config.pkgDir || '').trim();
  const profileDir = String(opts.profileDir || config.profileDir || '').trim();

  function supported(verb) {
    return WRITE_VERBS.includes(verb);
  }

  function blocked(reason, note) {
    return { ok: false, status: 'blocked', reason, note: oneLine(note) };
  }

  function done(reason, note, extra = {}) {
    return { ok: true, status: 'done', reason, note: oneLine(note), ...extra };
  }

  // v2.7.8：远程升级在 DSH 运行时必须「先停 DSH 再换名」，否则 Windows 报 EPERM。
  // 这个许可（maintenanceAllowRestart + dshExePath）刻意不在远程可写白名单里 ——
  // 否则一张票据就能把副机的重启能力开出去。
  function restartAllowed() {
    if (config.maintenanceAllowRestart !== true) return false;
    const exe = String(config.dshExePath || '').trim();
    if (!exe) return false;
    try { return fsImpl.existsSync(exe); } catch { return false; }
  }


  /** 排入「停 DSH → 换包 → 拉起」的 detached 脚本（staging 已在同卷，rename 是原子的）。 */
  // v2.7.11：重启助手脚本统一构造。
  // 旧实现只按 pid 杀，真机实测 Stop-Process 会被拒（权限/父子关系）→ 静默失败、DSH 没重启。
  // 现在先按可执行文件路径枚举（同 exe 的所有进程），再把 pid 作为兜底；全过程写日志便于取证。
  // v2.7.10：只重启（包已换好，不需要再动目录）。
  // v2.8.0（FIX-13）：日志无界增长会吃满副机磁盘（restart-*.log 每任务一份、
  // TEMP 里那份是全局的）。stateDir 下只保留最近 30 个；全局那份超过 4MB 先轮转成 .1。
  function pruneRestartLogs(dir) {
    try {
      const names = fsImpl.readdirSync(dir).filter((n) => /^restart-.*\.log$/i.test(n));
      if (names.length <= 30) return;
      const withStat = names.map((n) => {
        const p = path.join(dir, n);
        let mt = 0;
        try { mt = fsImpl.statSync(p).mtimeMs; } catch { /* ignore */ }
        return { p, mt };
      }).sort((a, b) => b.mt - a.mt);
      for (const it of withStat.slice(30)) {
        try { fsImpl.unlinkSync(it.p); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  function rotateBigLog(file, maxBytes) {
    try {
      const st = fsImpl.statSync(file);
      if (st.size > maxBytes) fsImpl.renameSync(file, `${file}.1`);
    } catch { /* 文件不存在/读不到都无所谓 */ }
  }

  function appendRestartLog(stateDir, taskSlug, line) {
    const dir = String(stateDir || '').trim();
    if (!dir) return;
    const stateRoot = path.resolve(dir);
    const logFile = path.resolve(stateRoot, `restart-${taskSlug}.log`);
    if (!logFile.startsWith(stateRoot + path.sep)) return;
    try {
      fsImpl.mkdirSync(path.dirname(logFile), { recursive: true });
      // v2.8.0（FIX-08）：日志文件被做成符号链接/硬链接时拒绝写 —— 否则一次
      // 维护写动作就能往任意已存在文件里追加内容。
      try {
        const st = fsImpl.lstatSync(logFile);
        if (st.isSymbolicLink() || (st.isFile() && st.nlink > 1)) return;
      } catch { /* 文件还不存在：正常路径 */ }
      fsImpl.appendFileSync(logFile, line + '\n', 'utf8');
      pruneRestartLogs(stateRoot);
    } catch { /* log 失败不影响重启 */ }
  }

  async function spawnRestartWithFallback({ script, label }) {
    const candidates = resolvePwshCandidates(config, env);
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script];
    // Windows 下 detached:true（DETACHED_PROCESS）+ stdio:'ignore' + windowsHide:true
    // 会导致 pwsh.exe 触发 'spawn' 后立即 exit 0 且不执行 -Command。
    // 去掉 detached:true，保留 stdio:'ignore' + windowsHide:true（CREATE_NO_WINDOW），
    // 并在确认 'spawn' 后由 spawnAndConfirm 调用 child.unref()。
    const spawnOpts = { stdio: 'ignore', windowsHide: true };
    const failures = [];
    for (const pwsh of candidates) {
      try {
        const res = await spawnAndConfirm(spawnImpl, pwsh, args, spawnOpts, spawnTimeoutMs);
        return { ok: true, pwsh, pid: res.pid, confirmed: res.confirmed };
      } catch (err) {
        const code = (err && err.code) ? String(err.code) : '';
        const msg = (err && err.message) ? String(err.message) : String(err);
        failures.push({ pwsh, code, msg });
      }
    }
    const first = failures[0] || { pwsh: candidates[0] || 'pwsh.exe', code: 'UNKNOWN', msg: 'unknown error' };
    const detail = first.code ? `${first.code}: ${first.pwsh}` : `${first.pwsh} (${first.msg})`;
    const extraTried = failures.length > 1 ? `；已尝试 ${failures.length} 个候选均失败` : '';
    const note = `${label}: spawn 失败（${detail}${extraTried}；请在副机安装 PowerShell 7 或配置 worker.pwshPath）`;
    return { ok: false, note, failures };
  }

  async function queueRestartOnly({ dshExe, taskSlug, delayMs: wantDelay }) {
    if (!spawnImpl) return { ok: false, note: 'restart: spawnImpl 未注入（不能排入重启）' };
    // v2.9.9（P3）：真正使用请求的 delayMs。走 scheduled-inline 时用计划任务触发器的
    // 延迟秒数承载（buildRestartScript 的 delayMs 仍为 0，等触发器到点后脚本立刻执行），
    // 按 3–60s 夹取；未传/非法时沿用历史默认 5 秒。
    const wantMs = Number(wantDelay);
    const hasWantDelay = Number.isFinite(wantMs) && wantMs > 0;
    const delaySeconds = hasWantDelay ? Math.min(60, Math.max(3, Math.round(wantMs / 1000))) : 5;
    // 优先用计划任务重启器（restart-dsh-once.ps1 → DSHBounceNow）：它是独立进程树，
    // 不随 DSH 被杀而消失。实测（worker-1 2026-11-26）inline 助手在部分机器上停掉 DSH 后
    // 拉不起来，DSH 一停就没有任何回执通道，只能人到现场；计划任务这条路是 2.6.x
    // 一直在用的、唯一被真机证明能自动拉起的方式。
    const restarter = findRestarter();
    if (restarter) {
      const q = await spawnScheduledRestart({ restarter, taskSlug });
      if (q.ok) return q;
      log.warn(`restart: 计划任务重启器失败（${q.note}），改用自己的计划任务脚本（不再回退 inline 子进程）`);
    } else {
      log.warn('restart: 安装树里没有可信的 restart-dsh-once.ps1，改用自己的计划任务脚本（不再回退 inline 子进程）');
    }
    // v2.8.9（外审 R-03）：拒绝不可信 restarter 后不能回退 inline 助手——那是 DSH 的
    // libuv 子进程，杀 DSH 后自己也死（2.7.24/2.8.6 两次失联的直接机制）。改成把
    // 同样的收尾脚本交给计划任务执行：独立进程树，不随 DSH 消失。
    const pid = selfPid;
    const logFile = restartLogPath(config.stateDir, taskSlug) || path.join(os.tmpdir(), 'dsh-maint-restart.log');
    rotateBigLog(logFile, 4 * 1024 * 1024);
    const script = buildRestartScript({ delayMs: 0, dshExe, pid, taskSlug, taskName: 'DSHBounceInline', logFile });
    const slug = String(taskSlug || 'task').replace(/[^A-Za-z0-9_-]/g, '');
    const scriptPath = path.join(os.tmpdir(), 'dsh-maint-restart-' + slug + '-' + crypto.randomBytes(3).toString('hex') + '.ps1');
    try {
      fsImpl.writeFileSync(scriptPath, '\uFEFF' + script, 'utf8');
    } catch (err) {
      return { ok: false, note: `restart: 写重启脚本失败（${(err && err.code) || err}）` };
    }
    const markerPath = scriptPath + '.marker';
    const reg = await registerScheduledTask({
      taskName: 'DSHBounceInline',
      scriptPath,
      delaySeconds,
      markerPath,
      description: 'dsh-job-board restart (one-shot)',
      spawnImpl,
      fsImpl,
      config,
      env,
      log,
      spawnTimeoutMs,
    });
    if (!reg.ok) {
      try {
        fsImpl.unlinkSync(scriptPath);
      } catch {
        /* ignore */
      }
      appendRestartLog(config.stateDir, taskSlug, `restart register-failed at ${new Date().toISOString()} err=${reg.error}`);
      return { ok: false, note: `restart: 计划任务注册失败（${reg.error}），未执行重启；请在副机本地重启 DSH` };
    }
    appendRestartLog(config.stateDir, taskSlug, `restart scheduled at ${new Date().toISOString()} via=DSHBounceInline pwsh=${reg.pwsh} script=${scriptPath}`);
    log.info(`restart: 已排定计划任务（DSHBounceInline）${delaySeconds} 秒后重启 DSH pwsh=${reg.pwsh}`);
    return { ok: true, delayMs: delaySeconds * 1000, pwsh: reg.pwsh, queued: true, mode: 'scheduled-inline', scriptPath };
  }

  /**
   * 找计划任务重启器。
   *
   * v2.8.7（外审 F-03）：只认**安装树里**的 restarter，并且必须与
   * install-manifest.json 的 sha256 对得上。旧实现第一候选是
   * config.maintenancePkgDir（放 tgz 的共享目录）——那是数据目录，
   * 谁有写权限谁就能在被控机上以 DSH 权限执行任意 PowerShell。
   */
  function restarterDigestOk(restarterAbs, relPath) {
    const manifestPath = path.join(pkgDir, 'install-manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(String(fsImpl.readFileSync(manifestPath, 'utf8')));
    } catch (err) {
      log.warn(`restart: install-manifest.json 读不到，拒绝使用 restarter（${(err && err.code) || err}）`);
      return false;
    }
    const files = manifest && Array.isArray(manifest.files) ? manifest.files : null;
    if (!files) {
      log.warn('restart: install-manifest.json 结构不对，拒绝使用 restarter');
      return false;
    }
    // v2.8.9（外审 R-03）：重启链路有两个脚本，只校验 once 等于留了半覆盖/局部篡改的口子。
    const rels = [relPath, 'scripts/deploy/restart-dsh-helper.ps1'];
    for (const rel of rels) {
      const want = files.find((f) => f && String(f.path || '').replace(/\\/g, '/') === rel);
      if (!want || !want.sha256) {
        log.warn(`restart: 清单里没有 ${rel} 的 sha256，拒绝使用 restarter`);
        return false;
      }
      let actual;
      try {
        actual = crypto.createHash('sha256').update(fsImpl.readFileSync(path.join(pkgDir, rel))).digest('hex');
      } catch (err) {
        log.warn(`restart: ${rel} 读不到（${(err && err.code) || err}）`);
        return false;
      }
      if (String(actual).toLowerCase() !== String(want.sha256).toLowerCase()) {
        log.warn(`restart: ${rel} sha256 与安装清单不一致，拒绝使用`);
        return false;
      }
    }
    return true;
  }

  function findRestarter() {
    if (!pkgDir) return '';
    const rel = 'scripts/deploy/restart-dsh-once.ps1';
    const abs = path.join(pkgDir, rel);
    try {
      if (!fsImpl.existsSync(abs)) return '';
    } catch {
      return '';
    }
    return restarterDigestOk(abs, rel) ? abs : '';
  }

  async function spawnScheduledRestart({ restarter, taskSlug }) {
    const candidates = resolvePwshCandidates(config, env);
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', restarter];
    const spawnOpts = { stdio: 'ignore', windowsHide: true };
    const failures = [];
    for (const pwsh of candidates) {
      // v2.8.9（外审 R-03/R-06）：等 restarter 退出并检查退出码——只看 spawn
      // 会把「注册失败」当成成功，DSH 停了却没有计划任务接手。
      const res = await spawnAndWait(spawnImpl, pwsh, args, spawnOpts, Math.max(15000, spawnTimeoutMs));
      if (!res.ok) {
        failures.push({ pwsh, code: res.code, msg: res.error || (res.timedOut ? 'timeout' : 'exit') });
        continue;
      }
      appendRestartLog(config.stateDir, taskSlug, `restart scheduled at ${new Date().toISOString()} via=${restarter} pwsh=${pwsh}`);
      log.info(`restart: 已排定计划任务重启（DSHBounceNow）pwsh=${pwsh}`);
      return { ok: true, delayMs: 120000, pwsh, queued: true, mode: 'scheduler', restarter };
    }
    const f = failures[0] || {};
    return { ok: false, note: `restart: 计划任务重启器启动失败（${f.code || ''}: ${f.pwsh || ''}）` };
  }

  /**
   * 把「停 DSH → 换包 → 拉起」脚本交给计划任务执行。
   *
   * v2.8.7（外审 F-02）：旧实现用 spawn 起 inline 助手；Windows 上该助手属于
   * DSH 的作业对象，助手 Stop-Process 杀掉 DSH 后自己也会随之消失，
   * 换包/拉起的后半段永远不执行（worker-1 2026-11-26 两次失联就是这个）。
   * 计划任务是独立进程，DSH 被杀不会影响它。
   */
  async function queueInstallThenRestart({ stageDir, installDir, dshExe, taskSlug }) {
    if (!spawnImpl) return { ok: false, note: 'upgrade: spawnImpl 未注入（不能排入安装）' };
    const delayMs = 0;
    const pid = selfPid;
    const logFile = restartLogPath(config.stateDir, taskSlug) || path.join(os.tmpdir(), 'dsh-maint-restart.log');
    rotateBigLog(logFile, 4 * 1024 * 1024);
    const taskName = 'DSHUpgradeSwap';
    const script = buildRestartScript({
      delayMs,
      dshExe,
      pid,
      taskSlug,
      taskName,
      moveFrom: stageDir,
      moveTo: installDir,
      expectFile: installDir ? path.join(installDir, 'package.json') : '',
      logFile,
    });
    // 脚本写到 %TEMP%，不写插件目录（该目录正在被换掉）
    const slug = String(taskSlug || 'task').replace(/[^A-Za-z0-9_-]/g, '');
    const scriptPath = path.join(os.tmpdir(), 'dsh-maint-install-' + slug + '-' + crypto.randomBytes(3).toString('hex') + '.ps1');
    try {
      fsImpl.writeFileSync(scriptPath, '\uFEFF' + script, 'utf8');
    } catch (err) {
      return { ok: false, note: `upgrade: 写安装脚本失败（${(err && err.code) || err}）` };
    }
    const markerPath = scriptPath + '.marker';
    const reg = await registerScheduledTask({
      taskName,
      scriptPath,
      delaySeconds: 8,
      markerPath,
      description: 'dsh-job-board upgrade swap (one-shot)',
      spawnImpl,
      fsImpl,
      config,
      env,
      log,
      spawnTimeoutMs,
    });
    if (!reg.ok) {
      // v2.8.9（外审 R-01/R-06）：注册失败要能被上报，而不是假报 queued。
      try {
        fsImpl.unlinkSync(scriptPath);
      } catch {
        /* ignore */
      }
      try {
        fsImpl.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      appendRestartLog(config.stateDir, taskSlug, `upgrade-swap register-failed at ${new Date().toISOString()} err=${reg.error}`);
      return { ok: false, note: `upgrade: 计划任务注册失败（${reg.error}），未换包；需人工上机完成换包` };
    }
    appendRestartLog(config.stateDir, taskSlug, `upgrade-swap scheduled at ${new Date().toISOString()} script=${scriptPath} via=${taskName} pwsh=${reg.pwsh}`);
    log.info(`upgrade: 已排定计划任务完成换包与重启（${taskName}，8 秒后）`);
    return { ok: true, delayMs: 8000, pwsh: reg.pwsh, queued: true, mode: 'scheduled-install', logFile, scriptPath };
  }
  // ── 3.1 upgrade（async：解包用 node:tar，await）──────────────────────

  async function runUpgrade(payload, ctx = {}) {
    // 1. file 只取文件名（拒绝含路径分隔符 / ..）
    const rawFile = String(payload.file || '').trim();
    if (!rawFile) return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, 'upgrade: file 必填');
    if (/[\\/]/.test(rawFile)) {
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, `upgrade: file 含路径分隔符（${rawFile}）`);
    }
    const segs = rawFile.split(/[\\/]+/);
    if (segs.includes('..') || segs.includes('.')) {
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, 'upgrade: file 含 .. 或 . 段');
    }
    const fileName = path.basename(rawFile);
    if (!fileName || fileName !== rawFile) {
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, 'upgrade: file 必须是纯文件名');
    }
    // 基准目录 = config.maintenancePkgDir（不从任务书取路径）
    const pkgDirCfg = String(config.maintenancePkgDir || '').trim();
    if (!pkgDirCfg) return blocked(MAINT_VERB_REASONS.PKG_MISSING, 'upgrade: maintenancePkgDir 未配置');
    if (!path.isAbsolute(pkgDirCfg)) return blocked(MAINT_VERB_REASONS.PKG_MISSING, 'upgrade: maintenancePkgDir 非绝对路径');
    // 2. realpath 后必须仍在 pkgDir 内
    // realPath 对「不存在的路径」会退回 resolve 后的字面量（它不是 stat），所以必须
    // 显式确认目录真的在 —— 否则后面读包文件才 ENOENT，报成 install-failed 掩盖了
    // 真正的原因（配置指错目录）。
    let pkgDirExists = false;
    try { pkgDirExists = fsImpl.statSync(pkgDirCfg).isDirectory(); } catch { pkgDirExists = false; }
    if (!pkgDirExists) {
      return blocked(MAINT_VERB_REASONS.PKG_MISSING, `upgrade: maintenancePkgDir 不存在或不是目录（${pkgDirCfg}）`);
    }
    let realPkgDir;
    try {
      realPkgDir = realPath(pkgDirCfg, fsImpl);
    } catch (err) {
      return blocked(MAINT_VERB_REASONS.PKG_MISSING, `upgrade: maintenancePkgDir 不可解析（${(err && err.code) || err}）`);
    }
    const srcPath = path.join(pkgDirCfg, fileName);
    let realSrc;
    try {
      realSrc = realPath(srcPath, fsImpl);
    } catch (err) {
      return blocked(MAINT_VERB_REASONS.PKG_OUTSIDE, `upgrade: 包文件不可解析（${(err && err.code) || err}）`);
    }
    if (!isWithin(realSrc, realPkgDir)) {
      return blocked(MAINT_VERB_REASONS.PKG_OUTSIDE, 'upgrade: 包文件不在 maintenancePkgDir 内');
    }
    // 3. sha256 校验
    const expectedHash = String(payload.sha256 || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expectedHash)) {
      return blocked(MAINT_VERB_REASONS.PKG_HASH, 'upgrade: sha256 不是 64 位 hex');
    }
    let fileBuf;
    try {
      // v2.10.3（SEC-12）：先 stat 检查大小，避免共享盘里的超大 tgz 在 readFileSync
      // 时直接把 worker 进程 OOM；解压侧另有 maxOutputLength，但输入本身必须限。
      const stat = fsImpl.statSync(realSrc);
      if (!stat.isFile()) {
        return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, 'upgrade: 包文件不是普通文件');
      }
      if (stat.size > MAX_UPGRADE_TGZ_BYTES) {
        return blocked(
          MAINT_VERB_REASONS.INSTALL_FAILED,
          `upgrade: 包文件超过 ${Math.round(MAX_UPGRADE_TGZ_BYTES / 1024 / 1024)} MiB 上限（${stat.size} bytes）`,
        );
      }
      fileBuf = fsImpl.readFileSync(realSrc);
    } catch (err) {
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, `upgrade: 包文件读不到（${(err && err.code) || err}）`);
    }
    const actualHash = sha256Hex(fileBuf);
    if (actualHash !== expectedHash) {
      return blocked(MAINT_VERB_REASONS.PKG_HASH, `upgrade: sha256 不符（期望 ${expectedHash.slice(0, 12)}…，实际 ${actualHash.slice(0, 12)}…）`);
    }
    // 4. 解包到临时目录前先核对本地 trustedPackages（fail-closed：拒绝未受信任包进入解包器）
    if (config.allowUntrustedPackages !== true) {
      const table = config.trustedPackages && typeof config.trustedPackages === 'object' && !Array.isArray(config.trustedPackages)
        ? config.trustedPackages
        : {};
      const trustedHashes = Object.values(table).map((v) => String(v || '').toLowerCase()).filter(Boolean);
      if (!trustedHashes.length) {
        return blocked(MAINT_VERB_REASONS.PKG_HASH, 'upgrade: 未配置 trustedPackages（拒绝安装未签名包）');
      }
      if (!trustedHashes.includes(actualHash.toLowerCase())) {
        return blocked(MAINT_VERB_REASONS.PKG_HASH, `upgrade: 包 sha256 不在本地 trustedPackages 白名单内`);
      }
    }
    // 解包到临时目录，读 package.json（tgz 用纯 JS tar，不 spawn、不 shell 拼接）
    const isTgz = /\.(tgz|tar\.gz)$/i.test(fileName);
    if (!isTgz) {
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, `upgrade: 只接受 .tgz（${fileName}）；zip 解包需 spawn，本通道不许 spawn`);
    }
    let tmpDir;
    try {
      tmpDir = fsImpl.mkdtempSync(path.join(os.tmpdir(), 'maint-upgrade-'));
    } catch (err) {
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, `upgrade: 临时目录建失败（${(err && err.code) || err}）`);
    }
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try { fsImpl.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    };
    try {
      // 直接解包前面已校验 sha256 的内存 Buffer（fileBuf），彻底消除校验与解包之间的 TOCTOU。
      await extractTarGz(fileBuf, tmpDir, { fsImpl });
    } catch (err) {
      cleanup();
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, `upgrade: 解包失败（${(err && err.message) || err}）`);
    }
    // 找 package.json（npm pack 的 tgz 顶层是 package/，也可能直接在根）
    let pkgJsonPath = path.join(tmpDir, 'package.json');
    if (!fsImpl.existsSync(pkgJsonPath)) {
      pkgJsonPath = path.join(tmpDir, 'package', 'package.json');
    }
    if (!fsImpl.existsSync(pkgJsonPath)) {
      cleanup();
      return blocked(MAINT_VERB_REASONS.PKG_NAME, 'upgrade: tgz 内找不到 package.json');
    }
    let pkgJson;
    try {
      pkgJson = JSON.parse(fsImpl.readFileSync(pkgJsonPath, 'utf8'));
    } catch (err) {
      cleanup();
      return blocked(MAINT_VERB_REASONS.PKG_NAME, `upgrade: package.json 解析失败（${(err && err.message) || err}）`);
    }
    if (!pkgJson || typeof pkgJson !== 'object' || pkgJson.name !== '@wfcj/dsh-job-board') {
      cleanup();
      return blocked(MAINT_VERB_REASONS.PKG_NAME, `upgrade: 包名不是 @wfcj/dsh-job-board（${pkgJson && pkgJson.name}）`);
    }
    const newVersion = String(pkgJson.version || '?');
    // v2.10.0（外审 P0-02）：副机本地信任表校验（fail-closed）。
    // 任务书自带的 sha256 只能证明「与签发者期望一致」，必须再用副机本地 trustedPackages 核对来源。
    if (config.allowUntrustedPackages !== true) {
      const table = config.trustedPackages && typeof config.trustedPackages === 'object' && !Array.isArray(config.trustedPackages)
        ? config.trustedPackages
        : {};
      if (!Object.keys(table).length) {
        cleanup();
        return blocked(MAINT_VERB_REASONS.PKG_HASH, 'upgrade: 未配置 trustedPackages（拒绝安装未签名包）');
      }
      const want = table[newVersion];
      if (!want) {
        cleanup();
        return blocked(MAINT_VERB_REASONS.PKG_HASH, `upgrade: 版本 ${newVersion} 不在本地 trustedPackages 白名单内`);
      }
      if (String(want).toLowerCase() !== actualHash.toLowerCase()) {
        cleanup();
        return blocked(MAINT_VERB_REASONS.PKG_HASH, `upgrade: 版本 ${newVersion} 的 sha256 与本地 trustedPackages 不符`);
      }
    }
    const upSlug = String((ctx && ctx.taskId) || 'task').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').replace(/[._]+$/, '') || 'task'
    // 5. v2.7.8：先落 staging（新目录没有文件锁，DSH 在跑也写得进去），再原子换名。
    //    旧实现在 DSH 运行时直接 rename/cp pkgDir ⇒ Windows 报 EPERM（远程升级永远失败）。
    //    允许重启时（maintenanceAllowRestart=true + dshExePath 存在）改为「排入安装 →
    //    停 DSH → 换名 → 自动拉起」；不允许则给出可操作的报错，不再只丢一个 EPERM。
    const srcRoot = path.dirname(pkgJsonPath);
    // v2.7.9：安装目标必须是**插件自身目录**（config.pkgDir），不是放 tgz 的 maintenancePkgDir。
    // 旧实现把 tgz 目录当成安装目标（等于要覆盖共享盘上的包目录），真机必然 EPERM。
    if (!pkgDir || !path.isAbsolute(pkgDir)) {
      cleanup();
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, 'upgrade: 拿不到插件安装目录（config.pkgDir 为空或非绝对路径）');
    }
    const stageDir = `${pkgDir}.stage-${stamp(now())}`;
    const backup = `${pkgDir}.bak-${stamp(now())}`;
    try {
      try { fsImpl.rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
      fsImpl.mkdirSync(stageDir, { recursive: true });
      fsImpl.cpSync(srcRoot, stageDir, { recursive: true });
    } catch (err) {
      cleanup();
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, `upgrade: 暂存失败（${(err && err.code) || err}）`);
    }
    // 先在 stageDir 生成 install-manifest.json，再 swapIn，确保 EPERM 计划任务换包路径也带有效清单。
    try {
      const mf = writeManifestToDir({ dir: stageDir, fsImpl, version: newVersion });
      if (!mf.ok) log.warn(`upgrade: 在暂存目录生成 install-manifest.json 失败（${mf.reason}）`);
    } catch (err) {
      log.warn(`upgrade: 在暂存目录生成 install-manifest.json 异常（${err && err.message}）`);
    }

    const swapIn = () => {
      if (fsImpl.existsSync(pkgDir)) {
        try { fsImpl.rmSync(backup, { recursive: true, force: true }); } catch { /* 旧备份 */ }
        fsImpl.renameSync(pkgDir, backup);
      }
      fsImpl.renameSync(stageDir, pkgDir);
    };

    try {
      swapIn();
    } catch (err) {
      const code = String((err && err.code) || '');
      // 回滚：把 backup 改回目标（stage 留着，下面视情况清理或交给重启助手）
      try {
        if (fsImpl.existsSync(backup) && !fsImpl.existsSync(pkgDir)) fsImpl.renameSync(backup, pkgDir);
      } catch { /* ignore */ }
      const locked = /EPERM|EACCES|EBUSY/.test(code);
      if (locked && restartAllowed()) {
        const q = await queueInstallThenRestart({ stageDir, installDir: pkgDir, dshExe: String(config.dshExePath || '').trim(), taskSlug: upSlug });
        cleanup();
        if (!q.ok) return blocked(MAINT_VERB_REASONS.SPAWN_FAILED, q.note);
        const eperLogHint = restartLogPath(config.stateDir, upSlug) || `%TEMP%\\dsh-maint-restart.log`;
        return done('ok', `已排入安装 v${newVersion}（约 ${Math.round(q.delayMs / 1000)} 秒后停 DSH → 换包 → 自动拉起；shell=${q.pwsh}；spawn 成功 ≠ 安装/重启成功，结果以助手日志为准：${eperLogHint}）`, {
          needsRestart: true,
          queued: true,
          version: newVersion,
          logFile: eperLogHint,
          pwsh: q.pwsh,
          mode: q.mode,
          scriptPath: q.scriptPath,
        });
      }
      cleanup();
      try { fsImpl.rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
      if (locked) {
        return blocked(
          MAINT_VERB_REASONS.INSTALL_FAILED,
          'upgrade: DSH 正在运行、包目录被占用（EPERM）。请在副机开维护重启许可（maintenanceAllowRestart: true + dshExePath）后重试，或本机跑 scripts/deploy/upgrade-worker.ps1',
        );
      }
      return blocked(MAINT_VERB_REASONS.INSTALL_FAILED, `upgrade: 安装失败（${code || err}）`);
    }
    cleanup();
    // v2.7.10：换名成功后 DSH 仍在跑旧代码，必须重启才生效。
    // 允许重启时直接排入「停 → 拉起」，把「装了还要人去点」这个尾巴去掉。
    if (restartAllowed()) {
      const q = await queueRestartOnly({ dshExe: String(config.dshExePath || '').trim(), taskSlug: upSlug });
      if (q.ok) {
        const upLogHint = restartLogPath(config.stateDir, upSlug) || `%TEMP%\\dsh-maint-restart.log`;
        const when = q.mode === 'scheduler'
          ? '约 2 分钟后由计划任务（DSHBounceNow）自动重启 DSH'
          : `约 ${Math.round(q.delayMs / 1000)} 秒后由计划任务（${q.mode === 'scheduled-inline' ? 'DSHBounceInline' : '重启器'}）自动重启 DSH`;
        const tail = q.mode === 'scheduler' || q.mode === 'scheduled-inline' ? '结果以计划任务日志为准' : 'spawn 成功 ≠ 重启成功，结果以助手日志为准';
        return done('ok', `已安装 v${newVersion}（${when}；shell=${q.pwsh}；${tail}：${upLogHint}）`, {
          needsRestart: true,
          queued: true,
          version: newVersion,
          logFile: upLogHint,
          pwsh: q.pwsh,
          mode: q.mode,
          scriptPath: q.scriptPath,
        });
      }
      log.warn(`upgrade: 已安装 v${newVersion}，但排入重启失败（${q.note}）`);
    }
    return done('ok', `已安装 v${newVersion} → 需重启（未排入自动重启；可在副机手动重启 DSH，或开 maintenanceAllowRestart 后重试）`, { needsRestart: true, version: newVersion });
  }

  // ── 3.2 config-set ──────────────────────────────────────────────────

  // 白名单键 → 目标位置（'config' 或 'worker'）
  //
  // v2.8.0（FIX-09）：远程可写面必须收窄。以前这张表把 workerMode / allowedRoots /
  // allowAllRoots / agent* 都开放给「一次票据」——拿到一张票就等于能拆掉整台副机的
  // 执行边界（把 allowedRoots 改宽、把 agent 打开）。现在只留**低风险运行参数**：
  // 超时、输出上限、维护开关、预算。路径类（maintenanceOutDir/PkgDir）与身份/权限类
  // 一律移出，改这些请上机编辑 cordis.patch.yml（有 review 成本，是有意的）。
  const CONFIG_KEY_LOC = Object.freeze({
    shellTimeoutMs: 'config',
    maxOutputBytes: 'config',
    maintenanceEnabled: 'config',
    agentBudgetMaxPerDay: 'worker',
    agentTimeoutMs: 'worker',
  });

  // v2.8.0（FIX-06）：拒绝控制字符。以前只校验「是字符串」——值里带换行/CR/NUL
  // 时，拼进 YAML 会注入出额外键（例如 shellTimeoutMs: '1\n  allowAllRoots: true'）。
  function hasControlChars(value) {
    if (typeof value === 'string') return /[\u0000-\u001f\u007f-\u009f]/.test(value);
    if (Array.isArray(value)) return value.some((x) => hasControlChars(x));
    if (value && typeof value === 'object') return Object.values(value).some((x) => hasControlChars(x));
    return false;
  }

  function validateConfigValue(key, value) {
    if (hasControlChars(value)) return false;
    switch (key) {
      case 'maintenanceEnabled':
        return typeof value === 'boolean';
      case 'shellTimeoutMs':
      case 'maxOutputBytes':
      case 'agentBudgetMaxPerDay':
      case 'agentTimeoutMs':
        // v2.7.0（C-17）：统一走 formatNumber（NaN/Infinity 在这里就被拒）。
        return typeof value === 'number' && value >= 0 && formatNumber(value) !== null;
      default:
        return false;
    }
  }

  // YAML 值序列化（JSON 是 YAML 超集；字符串用单引号）
  function yamlValue(v) {
    if (typeof v === 'string') {
      const inner = v.replace(/'/g, "''");
      return `'${inner}'`;
    }
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number') {
      const s = formatNumber(v);
      // validateConfigValue 已拦非有限数；这里兜底成 'null'，绝不把 Infinity 写进配置。
      return s === null ? 'null' : s;
    }
    if (v === null || v === undefined) return 'null';
    return JSON.stringify(v);
  }

  // 解析 YAML 标量值 → JS 值（幂等比较用）
  function parseYamlScalar(s) {
    const t = (s ?? '').trim();
    if (t === '' || t === "''" || t === '""') return '';
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'null' || t === '~') return null;
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
      const inner = t.slice(1, -1);
      if (t[0] === "'") return inner.replace(/''/g, "'");
      try { return JSON.parse(t); } catch { return inner; }
    }
    if ((t.startsWith('[') && t.endsWith(']')) || (t.startsWith('{') && t.endsWith('}'))) {
      try { return JSON.parse(t); } catch { return t; }
    }
    return t;
  }

  function normalizeValue(v) {
    if (Array.isArray(v)) return v.map(normalizeValue);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = normalizeValue(v[k]);
      return out;
    }
    return v;
  }
  function sameValue(a, b) {
    return JSON.stringify(normalizeValue(a)) === JSON.stringify(normalizeValue(b));
  }

  // 子块结束位置（下一个缩进 <= blockIndent 的非空行之前，或文件结束）
  function findBlockEnd(lines, blockIdx) {
    const blockIndent = lines[blockIdx].match(/^(\s*)/)[1].length;
    for (let i = blockIdx + 1; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      const indent = lines[i].match(/^(\s*)/)[1].length;
      if (indent <= blockIndent) return i - 1;
    }
    return lines.length - 1;
  }

  // 在子块内 upsert 键行；返回 { changed, error }
  // v2.7.5（盘古全盘扫描 P1-3）：判断键行后面是否跟着「多行块 / 块序列」子行。
  // 旧实现替换键行时只换那一行，`key:` 下面的 `- id: a` 会残留 ⇒ YAML 结构破坏。
  function childEndOf(lines, idx, keyIndent) {
    let last = idx;
    for (let i = idx + 1; i < lines.length; i += 1) {
      const ln = lines[i];
      if (String(ln).trim() === '') continue;          // 空行不武断结束（后面可能还是子行）
      const ind = ln.match(/^(\s*)/)[1].length;
      if (ind <= keyIndent) break;
      last = i;
    }
    return last;
  }

  // v2.8.7（外审 F-04）：键缩进不再硬编码 +2。文件可能用 4 空格缩进，
  // 硬编码会把 YAML 结构写坏（PyYAML 扫描失败，但旧代码仍报 ok）。
  function childKeyIndent(lines, blockIdx, blockIndent) {
    const end = findBlockEnd(lines, blockIdx);
    let min = Infinity;
    for (let i = blockIdx + 1; i <= end; i += 1) {
      const m = lines[i].match(/^(\s+)([A-Za-z_][\w-]*):/);
      if (!m) continue;
      const n = m[1].length;
      if (n > blockIndent && n < min) min = n;
    }
    return Number.isFinite(min) ? min : blockIndent + 2;
  }

  function upsertBlock(lines, blockIdx, updates) {
    if (!updates.length) return { changed: false };
    const blockIndent = lines[blockIdx].match(/^(\s*)/)[1].length;
    const keyIndent = childKeyIndent(lines, blockIdx, blockIndent);
    const keyIndentStr = ' '.repeat(keyIndent);
    const end = findBlockEnd(lines, blockIdx);
    // 收集子块内现有键行（key: 值 形态，缩进 = keyIndent）
    const keyLineIdx = {};
    // v2.6.29（U-3）：同时记下改前的解析值，dryRun 预览要拿它算 from。
    const existing = {};
    for (let i = blockIdx + 1; i <= end; i += 1) {
      const m = lines[i].match(/^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/);
      if (m && m[1].length === keyIndent) {
        keyLineIdx[m[2]] = { idx: i, val: m[3], childEnd: childEndOf(lines, i, keyIndent) };
        if (!Object.prototype.hasOwnProperty.call(existing, m[2])) existing[m[2]] = parseYamlScalar(m[3]);
      }
    }
    let changed = false;
    // 行数会变，逐个处理时用「从后往前」或重查 end。这里用从后往前避免索引漂移。
    for (let k = updates.length - 1; k >= 0; k -= 1) {
      const u = updates[k];
      const existing = keyLineIdx[u.key];
      if (existing !== undefined) {
        // 幂等：值相同且无子行才不改（子行残留也算不一致）
        if (sameValue(parseYamlScalar(existing.val), u.value) && existing.childEnd === existing.idx) continue;
        if (existing.childEnd > existing.idx) {
          // 多行块 / 块序列：连子行一起替换，避免留下孤儿 `- id: a`
          lines.splice(existing.idx + 1, existing.childEnd - existing.idx);
        }
        lines[existing.idx] = `${keyIndentStr}${u.key}: ${yamlValue(u.value)}`;
        changed = true;
      } else {
        // 插入：在子块最后一个键行之后
        let insertAt = end;
        for (let i = end; i > blockIdx; i -= 1) {
          if (/^\s*[A-Za-z_][\w-]*:\s/.test(lines[i]) && lines[i].match(/^(\s*)/)[1].length === keyIndent) {
            insertAt = Math.max(i, childEndOf(lines, i, keyIndent)); break;
          }
        }
        lines.splice(insertAt + 1, 0, `${keyIndentStr}${u.key}: ${yamlValue(u.value)}`);
        changed = true;
      }
    }
    return { changed, existing };
  }

  // 找 team 块内的 config: / worker: 子块行（插入键行后索引会漂移，调用方可重算）
  function findTeamSubBlocks(lines, teamIdx) {
    const teamIndent = lines[teamIdx].match(/^(\s*)-/)[1].length;
    // 第一层子键缩进：从 from 之后找第一条缩进更深的键行。
    const firstChildIndent = (from, parentIndent) => {
      for (let i = from + 1; i < lines.length; i += 1) {
        const s = lines[i];
        if (!s.trim()) continue;
        const ind = s.match(/^(\s*)/)[1].length;
        if (ind <= parentIndent) return -1;
        if (/^\s*-\s/.test(s)) continue;
        return ind;
      }
      return -1;
    };
    const teamChildIndent = firstChildIndent(teamIdx, teamIndent);
    let configIdx = -1;
    let configChildIndent = -1;
    const configCands = [];
    const workerCands = [];
    for (let i = teamIdx + 1; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      const indent = line.match(/^(\s*)/)[1].length;
      if (indent <= teamIndent) break; // 下一个同级或更外层插件块
      // v2.8.9（外审 R-05 / 云端 F-06）：容忍行尾注释；重复子块要被发现，不能再「last wins」。
      const m = line.match(/^(\s*)(config|worker):\s*(?:#.*)?$/);
      if (!m) continue;
      if (m[2] === 'config') configCands.push({ i, indent });
      else workerCands.push({ i, indent });
    }
    const configs = configCands.filter((c) => c.indent === teamChildIndent);
    if (configs.length) {
      configIdx = configs[0].i;
      configChildIndent = firstChildIndent(configIdx, teamChildIndent);
    }
    // worker 在真实包里是 config 的子键（configChildIndent）；部分夹具/旧配置把 worker
    // 放在 team 下与 config 同级，两种都要认（v2.8.10 / 外审 A P3-4）。
    const workerIndent = workerCands.some((w) => w.indent === configChildIndent)
      ? configChildIndent
      : teamChildIndent;
    const workers = workerCands.filter((w) => w.indent === workerIndent);
    return {
      configIdx,
      workerIdx: workers.length ? workers[0].i : -1,
      dupConfig: configs.length > 1,
      dupWorker: workers.length > 1,
    };
  }

  // 在 team 块的 config/worker 子块 upsert；返回 { changed, newText, error }
  function upsertTeamConfig(yamlText, updates) {
    const lines = yamlText.split('\n');
    // 找 - id: team 行
    // v2.6.28（U-5）：正则容忍可选引号与行尾注释——只匹配 `- id: team` 时，遇到
    // `- id: 'team'` 或 `- id: team # 注释` 就报「未找到 team 块」，config-set 写不进去。
    let teamIdx = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (/^\s*-\s*id:\s*['"]?team['"]?\s*(?:#.*)?$/.test(lines[i])) { teamIdx = i; break; }
    }
    if (teamIdx < 0) return { changed: false, error: '未找到 - id: team 块' };
    // 找 config: 和 worker: 行（team 块内，缩进 > teamIndent）
    const found = findTeamSubBlocks(lines, teamIdx);
    const configIdx = found.configIdx;
    let workerIdx = found.workerIdx;
    if (configIdx < 0) return { changed: false, error: 'team 块内无 config: 子块' };
    if (found.dupConfig || found.dupWorker) {
      const which = [found.dupConfig ? 'config:' : '', found.dupWorker ? 'worker:' : ''].filter(Boolean).join(' / ');
      return { changed: false, error: `team 块里有重复的 ${which} 子块，拒绝写入（先合并重复块/注释行，否则会丢键）` };
    }
    const byLoc = { config: [], worker: [] };
    for (const u of updates) byLoc[u.loc].push(u);
    let changed = false;
    const existing = {};
    const configRes = upsertBlock(lines, configIdx, byLoc.config);
    if (configRes.error) return { changed: false, error: configRes.error };
    if (configRes.changed) changed = true;
    if (configRes.existing) Object.assign(existing, configRes.existing);
    if (byLoc.worker.length) {
      // config 子块可能刚插入了键行 ⇒ workerIdx 会漂移，重新定位后再写。
      // （只改 config 不动 worker 时这里也重扫一次，成本可忽略。）
      if (workerIdx >= 0) workerIdx = findTeamSubBlocks(lines, teamIdx).workerIdx;
      if (workerIdx >= 0) {
        const workerRes = upsertBlock(lines, workerIdx, byLoc.worker);
        if (workerRes.error) return { changed: false, error: workerRes.error };
        if (workerRes.changed) changed = true;
        if (workerRes.existing) Object.assign(existing, workerRes.existing);
      } else {
        // 无 worker: 子块但有 worker 键 → 在 config: 子块后插入 worker: 子块
        const insertIdx = findBlockEnd(lines, configIdx);
        const configIndent = lines[configIdx].match(/^(\s*)/)[1].length;
        const cfgChildIndent = childKeyIndent(lines, configIdx, configIndent);
        const step = Math.max(2, cfgChildIndent - configIndent);
        const workerIndentStr = ' '.repeat(cfgChildIndent);
        const keyIndentStr = ' '.repeat(cfgChildIndent + step);
        const newLines = [`${workerIndentStr}worker:`];
        for (const u of byLoc.worker) newLines.push(`${keyIndentStr}${u.key}: ${yamlValue(u.value)}`);
        lines.splice(insertIdx + 1, 0, ...newLines);
        changed = true;
      }
    }
    return { changed, newText: lines.join('\n'), existing };
  }

  function runConfigSet(payload) {
    const set = payload.set || {};
    if (!set || typeof set !== 'object' || Array.isArray(set)) {
      return blocked(MAINT_VERB_REASONS.CONFIG_INVALID, 'config-set: set 必须是对象');
    }
    // 白名单 + 类型校验
    const updates = [];
    for (const key of Object.keys(set)) {
      const loc = CONFIG_KEY_LOC[key];
      if (!loc) return blocked(MAINT_VERB_REASONS.CONFIG_KEY_DENIED, `config-set: 键 ${key} 不在白名单`);
      if (!validateConfigValue(key, set[key])) {
        return blocked(MAINT_VERB_REASONS.CONFIG_INVALID, `config-set: 键 ${key} 值类型不合法`);
      }
      updates.push({ key, value: set[key], loc });
    }
    if (!updates.length) return blocked(MAINT_VERB_REASONS.CONFIG_INVALID, 'config-set: set 为空');
    if (!profileDir || !path.isAbsolute(profileDir)) {
      return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, 'config-set: profileDir 必须为绝对路径');
    }
    const patchFile = path.join(profileDir, 'cordis.patch.yml');
    const executeWrite = () => {
      if (typeof fsImpl.lstatSync === 'function') {
        try {
          if (fsImpl.lstatSync(patchFile).isSymbolicLink()) {
            return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, 'config-set: cordis.patch.yml 是符号链接，拒绝写入');
          }
        } catch (err) {
          return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, `config-set: cordis.patch.yml 读不到（${(err && err.code) || err}）`);
        }
      }
      let yamlText;
      try {
        yamlText = fsImpl.readFileSync(patchFile, 'utf8');
      } catch (err) {
        return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, `config-set: cordis.patch.yml 读不到（${(err && err.code) || err}）`);
      }
      const res = upsertTeamConfig(yamlText, updates);
      if (res.error) return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, `config-set: ${res.error}`);
      if (!res.newText) return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, 'config-set: 生成失败');
      const before = res.existing || {};
      const changedList = updates
        .filter((u) => !Object.prototype.hasOwnProperty.call(before, u.key) || !sameValue(before[u.key], u.value))
        .map((u) => ({ key: u.key, from: Object.prototype.hasOwnProperty.call(before, u.key) ? before[u.key] : null, to: u.value }));
      if (!res.changed) {
        return done('ok', 'config-set: 无变化', { changesList: [] });
      }
      if (payload.dryRun !== undefined && typeof payload.dryRun !== 'boolean') {
        return blocked(MAINT_VERB_REASONS.CONFIG_INVALID, `config-set: dryRun 必须是 boolean（收到 ${JSON.stringify(payload.dryRun)}）`);
      }
      if (payload.dryRun === true || payload.dryRun === undefined) {
        const changes = updates.map((u) => `${u.key}=${yamlValue(u.value)}`).join(', ');
        return done('ok', `config-set: dryRun 将改 ${changes}`, { dryRun: true, changes, changesList: changedList });
      }
      const backup = `${patchFile}.bak-maint-${stamp(now())}-${crypto.randomBytes(3).toString('hex')}`;
      try {
        fsImpl.writeFileSync(backup, yamlText, 'utf8');
      } catch (err) {
        return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, `config-set: 备份失败（${(err && err.code) || err}）`);
      }
      const tmp = `${patchFile}.tmp-${String(selfPid || 0)}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      try {
        fsImpl.writeFileSync(tmp, res.newText, 'utf8');
        fsImpl.renameSync(tmp, patchFile);
      } catch (err) {
        try { fsImpl.unlinkSync(tmp); } catch { /* 临时文件可能压根没建成 */ }
        return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, `config-set: 写盘失败（${(err && err.code) || err}）`);
      }
      let written = '';
      let readErr = null;
      try {
        written = String(fsImpl.readFileSync(patchFile, 'utf8'));
      } catch (err) {
        readErr = err;
      }
      if (readErr || written !== res.newText) {
        let rolled = false;
        try {
          fsImpl.writeFileSync(patchFile, yamlText, 'utf8');
          rolled = true;
        } catch {
          /* 回滚失败下面会说清楚 */
        }
        const why = readErr ? `回读失败（${(readErr && readErr.code) || readErr}）` : '磁盘内容与预期不一致';
        return blocked(
          MAINT_VERB_REASONS.CONFIG_WRITE_FAILED,
          `config-set: 写盘后复核失败：${why}${rolled ? `；已从备份回滚（${path.basename(backup)}）` : `；回滚失败，请手工用 ${backup} 恢复`}`,
        );
      }
      return done('ok', 'config-set: 已写盘（回读复核通过）', { changesList: changedList });
    };
    if (opts.fsImpl) return executeWrite();
    const locked = withFileLock(patchFile, executeWrite, { staleMs: 15000, waitMs: 3000 });
    if (!locked || locked.ok !== true) {
      return blocked(MAINT_VERB_REASONS.CONFIG_WRITE_FAILED, `config-set: 抢锁失败（${(locked && (locked.error || locked.why)) || 'busy'}）`);
    }
    return locked.value;
  }

  // ── 3.3 restart ─────────────────────────────────────────────────────

  async function runRestart(payload, ctx) {
    if (config.maintenanceAllowRestart !== true) {
      return blocked(MAINT_VERB_REASONS.RESTART_DISABLED, 'restart: maintenanceAllowRestart 未开');
    }
    const dshExePath = String(config.dshExePath || '').trim();
    if (!dshExePath) return blocked(MAINT_VERB_REASONS.RESTART_PATH, 'restart: dshExePath 未配置');
    // v2.6.28（安全审计 S-13）：dshExePath 会直接插进 PowerShell 单引号串，路径里一个 '
    // 就能闭合引号注入命令。用「单引号加倍」转义（PowerShell 转义规则）而不是黑名单——
    // 黑名单会连带拒掉中文/Unicode 用户名路径（C:\Users\张三\...）。
    let exists = false;
    try { exists = fsImpl.existsSync(dshExePath); } catch { /* ignore */ }
    if (!exists) return blocked(MAINT_VERB_REASONS.RESTART_PATH, `restart: dshExePath 不存在`);
    // delayMs 缺省 5000（scheduled-inline 默认 5 秒），夹 minDelayMs(默认 3000)..60000。
    // v2.9.9（P3）：计算出的 delayMs 现在会真正传给 queueRestartOnly，不再被硬编码 5 秒覆盖。
    let delayMs = Number(payload.delayMs);
    if (!Number.isFinite(delayMs)) delayMs = 5000;
    delayMs = Math.min(60000, Math.max(minDelayMs, Math.floor(delayMs)));
    const taskId = String((ctx && ctx.taskId) || 'task').trim() || 'task';
    // v2.7.5（盘古全盘扫描 P0-3）：taskId 来自任务单，必须安全化后才能进文件名，
    // 否则 `..`/`/` 段可让 restart 日志穿越 stateDir 写任意位置。
    const taskSlug = String(taskId).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').replace(/[._]+$/, '') || 'task';
    const stateDir = String(config.stateDir || '').trim();
    // v2.8.2：与 upgrade 共用同一条重启路径 —— 有 restart-dsh-once.ps1 时优先计划任务
    // （独立进程树，不会随 DSH 被杀而消失）；没有才退回 inline 助手。
    const q = await queueRestartOnly({ dshExe: dshExePath, taskSlug, delayMs });
    if (!q.ok) return blocked(MAINT_VERB_REASONS.SPAWN_FAILED, q.note);
    const hint = restartLogPath(stateDir, taskSlug) || `%TEMP%\\dsh-maint-restart.log`;
    const when = q.mode === 'scheduler'
      ? '约 2 分钟后由计划任务（DSHBounceNow）自动重启 DSH'
      : (q.mode === 'scheduled-inline'
        ? `约 ${Math.round(q.delayMs / 1000)} 秒后由计划任务（DSHBounceInline）停 DSH 并拉起`
        : `约 ${Math.round(q.delayMs / 1000)} 秒后停 DSH 并拉起`);
    const tail = q.mode === 'scheduler' || q.mode === 'scheduled-inline'
      ? '重启结果以计划任务日志为准'
      : 'spawn 已确认，helper 结果以日志为准';
    return done('ok', `已排入重启（${when}；shell=${q.pwsh}；${tail}：${hint}）`, {
      pwsh: q.pwsh,
      queued: true,
      logFile: hint,
      mode: q.mode,
      delayMs: q.delayMs,
      scriptPath: q.scriptPath,
    });
  }

  async function runApprove(payload, ctx = {}) {
    const allowed = new Set(['verb', 'taskId']);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || Object.keys(payload).some((key) => !allowed.has(key))
      || payload.verb !== 'approve') {
      return { ...blocked('approve-invalid', 'approve-invalid: payload shape'), error: 'approve-invalid' };
    }
    const taskId = typeof payload.taskId === 'string' ? payload.taskId : '';
    if (!taskId || taskId.length > 80 || /[\s\x00-\x1f\x7f]/.test(taskId)) {
      return { ...blocked('approve-invalid', 'approve-invalid: taskId'), error: 'approve-invalid' };
    }
    const fail = (error, reason) => ({
      ...blocked(error, `${error}: ${oneLine(reason, 120)}`),
      error,
    });
    if (!board || typeof board.snapshot !== 'function') {
      return fail('approve-board-unavailable', '看板客户端未初始化');
    }
    let snap;
    try {
      snap = await board.snapshot();
    } catch {
      return fail('approve-board-read-failed', '读取看板快照失败');
    }
    if (!snap || snap.ok !== true) {
      return fail('approve-board-read-failed', '读取看板快照失败');
    }
    const tasks = snap.data && snap.data.tasks && typeof snap.data.tasks === 'object' ? snap.data.tasks : {};
    const task = tasks[taskId];
    if (!task || typeof task !== 'object') return fail('approve-task-not-found', '看板中不存在目标任务');
    if (String(task.mode || '') !== 'agent') return fail('approve-not-agent', '目标任务不是 agent 模式');
    const selfMachine = String((ctx && ctx.machine) || config.machine || '').trim().toLowerCase();
    const taskMachine = String(task.machine || '').trim().toLowerCase();
    if (!selfMachine) return fail('approve-machine-mismatch', '本机 machine 未配置，无法确认任务归属');
    if (taskMachine !== selfMachine) {
      return fail('approve-machine-mismatch', `任务属于 ${taskMachine || 'unknown'}，不是本机 ${selfMachine}`);
    }
    const status = String(task.status || '');
    if (status !== 'queued' && status !== 'blocked') {
      return fail('approve-task-terminal', `目标任务状态不可审批（${status || 'unknown'}）`);
    }
    const reasons = task.result && Array.isArray(task.result.reasons) ? task.result.reasons : [];
    if (String(task.reason || '') !== 'agent-approval-required' && !reasons.includes('agent-approval-required')) {
      return fail('approve-not-required', '任务没有结构化的 agent-approval-required 原因');
    }
    const goal = typeof task.goal === 'string' ? task.goal : '';
    if (!goal.trim()) return fail('approve-invalid', '看板任务 goal 为空');
    const { provider, model } = parseModelRef(task.model, {
      provider: config.agentProvider,
      model: config.agentModel,
    });
    const stateDir = String(config.stateDir || '').trim();
    if (!stateDir) return fail('approve-write-failed', '本机 stateDir 未配置');
    const approvals = createAgentApprovals({ stateDir, now, fsImpl, log });
    const extras = approvalExtras(config, task);
    const result = approvals.record(taskId, goal, model, provider, extras);
    if (!result.ok || !result.file) {
      return fail('approve-write-failed', result.error || result.reason || '审批记录未持久化');
    }
    const machine = String((ctx && ctx.machine) || config.machine || '').trim().toLowerCase();
    log.info(`agent approval recorded machine=${machine || '?'} taskId=${taskId} fp=${result.fingerprint}`);
    const expiresAt = now() + APPROVAL_TTL_MS;
    return done('ok', `approval-persisted taskId=${taskId} expiresAt=${expiresAt}`, {
      taskId,
      expiresAt,
    });
  }

  // ── 主 run ──────────────────────────────────────────────────────────

  /**
   * 执行一个写动词。**不记 nonce**（调用方在 run 前 recordNonce，契约 §4）。
   * @param {'upgrade'|'config-set'|'restart'|'approve'} verb
   * @param {object} payload 已解析的 payload 对象
   * @param {object} ctx { taskId }
   * @returns {Promise<{ok, status, reason, note, ...}>}
   */
  async function run(verb, payload, ctx = {}) {
    if (verb === 'upgrade') return runUpgrade(payload, ctx);
    if (verb === 'config-set') return runConfigSet(payload);
    if (verb === 'restart') return runRestart(payload, ctx);
    if (verb === 'approve') return runApprove(payload, ctx);
    return blocked(MAINT_VERB_REASONS.VERB_UNKNOWN, `未知动词 ${verb}`);
  }

  return { supported, run };
}
