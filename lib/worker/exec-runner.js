// exec 执行器：白名单闸门 → spawn 子进程 → 超时/取消杀进程树 → 解析 DSH_RESULT。
//
// 安全边界（handoff §3.3，全部在这里落地）：
//   · 只跑绝对路径的 .ps1，必须存在且是普通文件；
//   · 必须落在 allowlist 内（目录前缀或文件全等，比较前先 realpath，防 .. 与符号链接逃逸）；
//   · approvalMode=manual 时非白名单一律 blocked，绝不"先跑了再说"；
//   · 超时/取消用绝对路径的 taskkill /F /T 杀整棵进程树（child.kill 在 Windows
//     上只杀直接子进程，孙进程会活下来继续写文件）；
//   · 输出只留尾部（64KB/路），避免一个刷屏脚本把宿主内存吃满。
//
// 可注入依赖（spawnImpl/fsImpl/now）是为了让单测不用真起 pwsh。

import { spawn as spawnChild } from 'node:child_process';
import { expandPathSpec } from './config.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeSlashes, resolvePwshPath, isAbsolutePath } from './config.js';
import { formatResultSummary, parseDshArtifact, parseDshResult } from './result.js';
import { maskText } from './log.js';

// 上限比「只看最后一行」实际需要的多很多：DSH_RESULT 是脚本最后一行，
// 但脚本可能在前面打很多日志（尤其 verbose 的批量任务），64KB 会把结果行挤掉。
export const MAX_STREAM_BYTES = 256 * 1024;
export const STDERR_TAIL_CHARS = 300;
export const NOTE_BUDGET = 500;
// v2.8.7（外审 P3-5）：不要硬编码 C:，Windows 可以装在别的盘。
export const DEFAULT_TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
/** note 里我们这半边最多占多少字符（worker 还要加 worker:/inst: 前缀） */
export const NOTE_TEXT_BUDGET = 400;
/** kill 之后等子进程真正退出的宽限；超过就按「杀不掉」收尾，不再占着并发槽。 */
export const KILL_GRACE_MS = 5000;
/**
 * exit 之后等 close 的窗口。有的孙进程会继承 stdout/stderr 句柄，父进程已经 exit 0，
 * 管道却迟迟不关 —— 只靠 close 结算会把「成功」拖成「超时」。exit 后给一小段
 * drain 取残留输出，超时就用 exit code 结算。
 */
export const EXIT_DRAIN_MS = 250;

/** v2.6.28（安全审计 S-7）：内联脚本 spec.inline 长度上限。10 GB 字符串写 tmp 盘
 * 会把同机其它任务/系统的磁盘写满。64 KB 足够容纳任何合理的内联脚本。 */
export const MAX_INLINE_CHARS = 64 * 1024;

export function normalizeForCompare(p) {
  const s = normalizeSlashes(String(p || ''));
  // 盘根 `C:\` 去尾斜杠会变成 `C:`，那样前缀比较等于「整盘」。根目录保留分隔符。
  if (/^[A-Za-z]:\\$/.test(s)) return s.toLowerCase();
  return s.replace(/\\+$/, '').toLowerCase();
}

/** child 是否在 parent 目录/文件之内（大小写不敏感，按分隔符边界）。 */
export function isWithin(childPath, parentPath) {
  const child = normalizeForCompare(childPath);
  const parent = normalizeForCompare(parentPath);
  if (!child || !parent) return false;
  if (child === parent) return true;
  return child.startsWith(parent.endsWith('\\') ? parent : parent + '\\');
}

/**
 * FIX-05（2.8.24，P2）：approvalMode=auto 时，被放行的脚本必须落在 execAutoAllowlist 内
 * （realpath 前缀比对，防符号链接逃逸）；表空 = 不允许 auto 放行任何非白名单脚本。
 */
export function isAutoAllowlisted(resolvedPath, autoList, fsImpl = fs) {
  if (!resolvedPath || !Array.isArray(autoList) || autoList.length === 0) return false;
  return autoList.some((entry) => {
    let realEntry = '';
    try {
      const rp = fsImpl.realpathSync.native || fsImpl.realpathSync;
      realEntry = rp(entry) || '';
    } catch {
      realEntry = '';
    }
    return Boolean(realEntry) && isWithin(resolvedPath, realEntry);
  });
}

/**
 * 白名单闸门。返回 {allowed, reason, resolvedPath, scriptPath}。
 * reason ∈ allowed | not-allowlisted-auto | not-absolute | bad-path | bad-extension | missing | not-file | not-allowlisted
 *
 * 裁决只用 **realpath 后的结果** 与 **realpath 后的白名单项** 比较：
 * 早先版本额外允许「原始串也在白名单里」作为兜底，那会被 `allow\..\outside\x.ps1`
 * 或 allow 目录下的 junction 骗过（安全审计 P0-1）。realpath 失败一律拒绝。
 */
export function checkScriptAccess(input, opts = {}) {
  const fsImpl = opts.fs || fs;
  const allowlist = Array.isArray(opts.allowlist) ? opts.allowlist : [];
  const approvalMode = opts.approvalMode === 'auto' ? 'auto' : 'manual';
  const scriptPath = String(input || '').trim().replace(/^"|"$/g, '');

  if (!scriptPath) return { allowed: false, reason: 'empty', scriptPath };
  // v2.6.28（安全审计 C-1）：统一用 config.js 的 isAbsolutePath——旧实现这里只认
  // `C:\x` 与 `\\server\share`，不认 `//server/share`，与 config.js 的 isAbsolutePath
  // 两套判定不一致。`//server/share/foo.ps1` 在 config 侧判绝对路径、在闸门侧判
  // not-absolute，排障误导。
  if (!isAbsolutePath(scriptPath)) {
    return { allowed: false, reason: 'not-absolute', scriptPath };
  }
  if (/^[\\/]{2}[.?][\\/]/.test(scriptPath) || /^[\\/]{2}/.test(scriptPath)) {
    // UNC / \\?\ / \\.\ 一律不认：这些形态的 realpath 与白名单前缀语义都不可靠
    return { allowed: false, reason: 'bad-path', scriptPath };
  }
  const segments = scriptPath.split(/[\\/]+/);
  if (segments.includes('..') || segments.includes('.')) {
    return { allowed: false, reason: 'bad-path', scriptPath };
  }
  if (!/\.ps1$/i.test(scriptPath)) return { allowed: false, reason: 'bad-extension', scriptPath };

  let stat = null;
  try {
    stat = fsImpl.statSync(scriptPath);
  } catch {
    return { allowed: false, reason: 'missing', scriptPath };
  }
  if (!stat || typeof stat.isFile !== 'function' || !stat.isFile()) {
    return { allowed: false, reason: 'not-file', scriptPath };
  }

  let resolvedPath = '';
  try {
    // realpathSync.native 才按 Win32 语义展开 8.3 短名/junction；JS 版会把短名原样返回，
    // 于是「白名单写长名、任务写短名」这种合法配置会被静默拒掉（实测）。
    resolvedPath = (fsImpl.realpathSync.native || fsImpl.realpathSync)(scriptPath) || '';
  } catch {
    /* 落到下面按失败处理 */
  }
  if (!resolvedPath) return { allowed: false, reason: 'missing', scriptPath };

  const matched = allowlist.some((entry) => {
    let realEntry = '';
    try {
      realEntry = (fsImpl.realpathSync.native || fsImpl.realpathSync)(entry) || '';
    } catch {
      /* 白名单项不存在 → 不匹配（fail closed），不退回字面比较 */
      realEntry = '';
    }
    if (!realEntry) return false;
    return isWithin(resolvedPath, realEntry);
  });

  if (matched) return { allowed: true, reason: 'allowed', scriptPath, resolvedPath };
  if (approvalMode === 'auto') {
    // 实验模式：非白名单也放行，但调用方必须在日志里留痕
    return { allowed: true, reason: 'not-allowlisted-auto', scriptPath, resolvedPath };
  }
  return { allowed: false, reason: 'not-allowlisted', scriptPath, resolvedPath };
}

/** 只保留尾部 max 字符，超了就从头丢。 */
export function appendTail(current, chunk, max = MAX_STREAM_BYTES) {
  const next = String(current || '') + String(chunk || '');
  if (next.length <= max) return next;
  return next.slice(next.length - max);
}

/** 单行化 + 截断，用于 note。 */
export function oneLine(text, max = STDERR_TAIL_CHARS) {
  const t = String(text || '')
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  return t.length <= max ? t : t.slice(0, max) + '…';
}

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });
let GBK_DECODER = null;

/**
 * 解码子进程输出。编码并不恒定：从 pwsh 终端里直接跑是 UTF-8，
 * 从 Node 里 spawn（无控制台）时 pwsh 会退回系统 ANSI 代码页（中文机器 = GBK）。
 * 所以先按 UTF-8 严格解码，失败再按 GBK 严格解码，最后兜底带替换符的 utf8。
 */
export function decodeOutput(buf) {
  if (!buf || buf.length === 0) return '';
  try {
    return UTF8_FATAL.decode(buf);
  } catch {
    /* 不是合法 UTF-8，继续试系统代码页 */
  }
  try {
    if (!GBK_DECODER) GBK_DECODER = new TextDecoder('gbk', { fatal: true });
    return GBK_DECODER.decode(buf);
  } catch {
    return Buffer.from(buf).toString('utf8');
  }
}

/** 累积子进程流字节，只保留末尾 limit 字节（DSH_RESULT / stderr 尾部都在末尾）。 */
function pushBuffer(chunks, buf, limit) {
  if (!buf || buf.length === 0) return;
  chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8'));
  let total = chunks.reduce((n, b) => n + b.length, 0);
  while (total > limit && chunks.length > 1) {
    total -= chunks.shift().length;
  }
}

/** 环境变量白名单：不把宿主的 DSH_ 前缀变量与 token 类变量带进子进程。 */
export function buildChildEnv(baseEnv = process.env, extra = []) {
  const keep = [
    'SystemRoot',
    'SystemDrive',
    'windir',
    'COMSPEC',
    'PATHEXT',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'USERNAME',
    'LOCALAPPDATA',
    'APPDATA',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'HOMEDRIVE',
    'HOMEPATH',
    'NUMBER_OF_PROCESSORS',
    'COMPUTERNAME',
    'PROCESSOR_ARCHITECTURE',
    'PATH',
  ];
  const env = {};
  for (const key of keep) {
    if (typeof baseEnv[key] === 'string') env[key] = baseEnv[key];
  }
  // 额外透传：只允许「非敏感」名字。passEnv 是配置面的开关，但配错一个
  // DSH_BOARD_TOKEN 就等于把凭证交给任务脚本，所以这里再按名字筛一遍。
  // v2.6.27（安全审计 P1）：旧正则不认 ACCESS_KEY / MY_KEY 这类「_KEY 结尾」的名字，
  // 会把 AWS 风格凭证原样交给 allowlisted 脚本。
  const SENSITIVE_ENV = /(token|secret|pass(word|wd)?|credential|api[-_]?key|private[-_]?key|dsh_|access[-_]?key|(^|[-_])key$)/i;
  for (const key of Array.isArray(extra) ? extra : []) {
    if (typeof key !== 'string') continue;
    if (SENSITIVE_ENV.test(key)) continue;
    if (typeof baseEnv[key] === 'string') env[key] = baseEnv[key];
  }
  return env;
}

/**
 * 杀掉整棵进程树。
 *
 * v2.8.7（外审 F-01）：旧实现 spawn(taskkill) 之后**立刻** child.kill(SIGKILL)。
 * Windows 上父进程一死，taskkill /T 再枚举树时树已经没了（实测 exit=128，
 * 孙进程存活）。所以必须先等 taskkill 自己退出，再杀父进程；taskkill 卡住
 * 也不能让收尾流程无限等，用 taskkillTimeoutMs（默认 3000ms）封顶。
 *
 * 返回 Promise<{ok, reason, code?}>：调用方可以 await（收尾路径也应当 await，
 * 至少保证 taskkill 先于 child.kill 启动/结束），也可以忽略。
 */
export function killTree(child, opts = {}) {
  const taskkill = opts.taskkillPath || DEFAULT_TASKKILL;
  const spawnImpl = opts.spawnImpl || spawnChild;
  const log = opts.log || null;
  const pid = child && child.pid;
  if (!pid) return Promise.resolve({ ok: false, reason: 'no-pid' });
  const timeoutMs = Number.isFinite(Number(opts.taskkillTimeoutMs)) ? Number(opts.taskkillTimeoutMs) : 3000;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    let killer = null;
    try {
      killer = spawnImpl(taskkill, ['/F', '/T', '/PID', String(pid)], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch (err) {
      log?.warn?.(`taskkill 启动失败 pid=${pid}: ${(err && err.message) || err}`);
      finish({ ok: false, reason: 'spawn-failed' });
      return;
    }

    const hasEvents = killer && typeof killer.on === 'function';
    if (!hasEvents) {
      finish({ ok: false, reason: 'stub' });
      return;
    }

    // v2.8.9（外审 R-01）：真实 ChildProcess 异步 spawn 失败时 pid 是 undefined，
    // 但下一 tick 会 emit 'error'。必须无条件先绑 error 监听，否则 Node 抛
    // Unhandled 'error' event，直接拖垮宿主进程（taskkill 被删/杀软拦截时就会发生）。
    // 单测桩只有 { on() {} }、没有 pid/kill/once，不能空等 3 秒：走 stub 立即收尾。
    const waitable = typeof killer.pid === 'number'
      || (typeof killer.kill === 'function' && typeof killer.once === 'function');

    let timer = null;
    killer.on('error', (err) => {
      if (timer) clearTimeout(timer);
      log?.warn?.(`taskkill 不可用 pid=${pid}: ${(err && err.message) || err}`);
      finish({ ok: false, reason: 'error' });
    });

    if (!waitable) {
      finish({ ok: false, reason: 'stub' });
      return;
    }

    timer = setTimeout(() => {
      log?.warn?.(`taskkill 超时 pid=${pid} timeoutMs=${timeoutMs}`);
      // 卡死的 taskkill 也要收掉，否则残留进程一直占着句柄（外审 P3）。
      try {
        if (typeof killer.kill === 'function') killer.kill();
      } catch {
        /* ignore */
      }
      finish({ ok: false, reason: 'timeout' });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    killer.on('exit', (code) => {
      clearTimeout(timer);
      // taskkill 自己也可能失败（权限/进程已消失/参数），退出码非 0 要留痕：
      // 否则就只能从「kill=uneffective」倒推，查不出是谁没杀掉。
      if (code !== 0) log?.warn?.(`taskkill exit=${code} pid=${pid}`);
      finish({ ok: code === 0, reason: code === 0 ? 'ok' : `exit-${code}`, code });
    });
  });
}

// v2.6.28（安全审计 C-15）：warnedNoCwdRoot 原为模块级 let，多个 runner 实例共享，
// 第二个实例不再告警。移入 createExecRunner 实例闭包，保留一次性告警语义。

export function resolveCwd(candidates, fsImpl, root, options = {}) {
  const rootRaw = String(root || '').trim();
  const rootConfigured = !!rootRaw;
  // v2.6.27（安全审计 P1，v2617-exec-cwd-root）：未配根时默认 fail-closed，
  // 任务不能自带任意 cwd；确实需要旧行为必须显式配 worker.allowUnscopedCwd=true。
  if (!rootConfigured && options.allowUnscoped !== true) {
    return { cwd: '', reason: 'cwd-root-unset' };
  }
  // v2.6.28（安全审计 C-15）：告警标志由调用方（createExecRunner）经 options.warnedNoCwdRoot
  // 以引用对象传入，每个实例独立——模块级 let 会让多个实例共享，第二个实例不再告警。
  // 直接调用 resolveCwd（测试）时不传 warnedNoCwdRoot → 不写告警，不影响返回值。
  if (!rootConfigured) {
    const warnedRef = options.warnedNoCwdRoot;
    if (warnedRef && !warnedRef.value) {
      warnedRef.value = true;
      try {
        (globalThis.process && process.stderr && process.stderr.write) && process.stderr.write('worker: execCwdRoot 未配置且 allowUnscopedCwd=true，exec cwd 不做根约束（旧行为）\n');
      } catch { /* ignore */ }
    }
  }
  let rootReal = '';
  if (rootConfigured) {
    // 配了根就必须有效：失败即 block，不能静默当没配。
    if (!path.isAbsolute(rootRaw) || /^[\\/]{2}/.test(rootRaw)) return { cwd: '', reason: 'cwd-root-invalid' };
    try {
      const realpath = fsImpl.realpathSync.native || fsImpl.realpathSync;
      rootReal = realpath(rootRaw);
      if (!fsImpl.statSync(rootReal).isDirectory()) return { cwd: '', reason: 'cwd-root-invalid' };
    } catch {
      return { cwd: '', reason: 'cwd-root-invalid' };
    }
  }
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const p = (options.untrustedCandidates && i < options.untrustedCandidates) ? String(c || '').trim() : expandPathSpec(c);
    if (!p) continue;
    if (options.untrustedCandidates && i < options.untrustedCandidates && /%[^%]+%|\$env:/i.test(p)) continue;
    if (!path.isAbsolute(p)) continue;
    // UNC / device paths block: statSync on an unreachable share can freeze the worker for ~20s.
    if (/^[\\/]{2}/.test(p)) continue;
    let real = '';
    try {
      const realpath = fsImpl.realpathSync.native || fsImpl.realpathSync;
      real = realpath(p);
      if (!fsImpl.statSync(real).isDirectory()) continue;
    } catch {
      continue;
    }
    if (rootReal) {
      const rel = path.relative(rootReal, real);
      // v2.6.28（安全审计 C-14）：按路径段判断——`rel === '..'` 或 `rel.startsWith('..' + path.sep)`
      // 才是越界；`..foo`（目录名以 .. 开头）不是越界，旧的 `startsWith('..')` 会误拒。
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
    }
    return { cwd: real, reason: '' };
  }
  if (rootConfigured) {
    // 任务没有给候选（无 workspace）时落在根目录本身是合理的；给了但都无效/越界才 blocked。
    const anyCandidate = candidates.some((c) => String(c || '').trim());
    if (!anyCandidate) return { cwd: rootReal, reason: 'cwd-root-default' };
    return { cwd: '', reason: 'cwd-not-in-root' };
  }
  // 未配根：保持旧行为（回退家目录），但启动时已告警一次。
  try {
    const realpath = fsImpl.realpathSync.native || fsImpl.realpathSync;
    return { cwd: realpath(os.homedir()), reason: 'cwd-home-default' };
  } catch {
    return { cwd: os.homedir(), reason: 'cwd-home-default' };
  }
}

/**
 * @param {object} opts
 * @param {object} opts.config normalizeConfig 的产物
 * @param {object} [opts.log]
 * @param {Function} [opts.spawnImpl]
 * @param {object} [opts.fsImpl]
 * @param {Function} [opts.now]
 * @param {string} [opts.taskkillPath]
 * @param {string} [opts.tmpRoot]
 */
export function createExecRunner(opts = {}) {
  // v2.6.27（安全审计 P1）：note 上板前统一脱敏——旧版只把 token 喂给 logger，
  // note 走的是另一条出口，脚本 stderr / dsh-result / summary 里的家目录与 token 会原样进看板。
  const config = opts.config || {};
  const noteSecrets = [config && config.token].filter((s) => typeof s === 'string' && s.length >= 1);
  const noteMask = (s) => maskText(String(s == null ? '' : s), { secrets: noteSecrets, home: os.homedir() });
  const noteLine = (text, max = NOTE_TEXT_BUDGET) => oneLine(noteMask(text), max);
  const log = opts.log || { info() {}, warn() {}, error() {}, debug() {} };
  const spawnImpl = opts.spawnImpl || spawnChild;
  const fsImpl = opts.fsImpl || fs;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  // 注意用 !== undefined 而不是 ||：显式传空串是「我自己没有 pwsh」的意思，
  // 退回自动解析会把 fail-closed 变成 fail-open。
  const pwshPath = opts.pwshPath !== undefined ? opts.pwshPath : resolvePwshPath(config, { exists: (p) => fsImpl.existsSync(p) });
  const taskkillPath = opts.taskkillPath || DEFAULT_TASKKILL;
  const execTimeoutMs = Number(config.execTimeoutMs) > 0 ? Number(config.execTimeoutMs) : 600000;
  const killGraceMs = Number(opts.killGraceMs) > 0 ? Number(opts.killGraceMs) : KILL_GRACE_MS;
  // v2.6.28（安全审计 C-15）：每实例独立的告警标志——经 resolveCwd 的 options 传入引用对象，
  // 实例间不共享，保留「每个实例一次性告警」语义。
  const warnedNoCwdRootRef = { value: false };

  // FIX-05：exec 决策审计（放行/拒绝都记），文件在 stateDir 下；写失败不阻断执行。
  const auditFile = config.execAuditFile
    ? String(config.execAuditFile)
    : (config.stateDir ? path.join(String(config.stateDir), 'exec-audit.jsonl') : '')
  function auditExec(rec) {
    if (!auditFile) return
    try {
      fsImpl.mkdirSync(path.dirname(auditFile), { recursive: true })
      fsImpl.appendFileSync(auditFile, JSON.stringify({ t: new Date(now()).toISOString(), ...rec }) + '\n', 'utf8')
    } catch {
      /* 审计写失败不影响执行 */
    }
  }

  function gate(scriptPath) {
    const checked = checkScriptAccess(scriptPath, {
      allowlist: config.allowlist || [],
      approvalMode: config.approvalMode || 'manual',
      fs: fsImpl,
    });
    // FIX-05：auto 模式放行的非白名单脚本必须命中 execAutoAllowlist，否则仍拒绝（fail-closed）。
    if (checked.allowed && checked.reason === 'not-allowlisted-auto'
      && !isAutoAllowlisted(checked.resolvedPath, config.execAutoAllowlist || [], fsImpl)) {
      return { ...checked, allowed: false, reason: 'auto-allowlist-miss' };
    }
    return checked;
  }

  function blocked(reason, note, startedAt) {
    return {
      status: 'blocked',
      stage: 'exec',
      reason,
      exitCode: null,
      canceled: false,
      timedOut: false,
      durationMs: now() - startedAt,
      result: null,
      artifact: '',
      note: noteLine(note),
      stdoutTail: '',
      stderrTail: '',
    };
  }

  /**
   * 跑一个 exec spec。
   * @param {object} spec {scriptPath, args?, timeoutMs?, inline?}
   * @param {{task?: object, taskId?: string, signal?: AbortSignal}} [runOpts]
   */
  async function run(spec = {}, runOpts = {}) {
    const startedAt = now();
    const taskId = String(runOpts.taskId || (runOpts.task && runOpts.task.id) || '');
    const timeoutMs = Number(spec.timeoutMs) > 0 ? Math.min(Number(spec.timeoutMs), execTimeoutMs) : execTimeoutMs;
    const legacy = Boolean(spec.inline);
    let stdout = '';
    let stderr = '';
    const stdoutChunks = [];
    const stderrChunks = [];

    // ── 1. 闸门 ────────────────────────────────────────────────────────
    let scriptPath = '';
    let tmpDir = '';
    // v2.9.9（P2 内联 tmp 泄漏）：cleanupTmp 必须在 mkdtemp 之前定义，并在每条早退
    // （inline-temp-failed / pwsh-missing / cwd-*）前显式清理；运行路径由 finish() 的
    // cleanupTmp 兜底。任一步 throw 也不会把临时目录留在盘上。
    const cleanupTmp = () => {
      if (!tmpDir) return;
      const dir = tmpDir;
      tmpDir = '';
      try {
        fsImpl.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    };
    if (legacy) {
      if (!config.allowInline) {
        return blocked('inline-command-not-allowed', 'stage=exec reason=inline-command-not-allowed（内联命令默认拒绝）', startedAt);
      }
      // v2.6.28（安全审计 S-7）：内联脚本无长度上限，10 GB 字符串可写满 tmp 盘。
      const inlineLen = String(spec.inline || '').length;
      if (inlineLen > MAX_INLINE_CHARS) {
        return blocked('inline-too-large', `stage=exec reason=inline-too-large（内联脚本 ${inlineLen} 字符超过上限 ${MAX_INLINE_CHARS}）`, startedAt);
      }
      try {
        tmpDir = fsImpl.mkdtempSync(path.join(opts.tmpRoot || os.tmpdir(), 'dsh-job-worker-'));
        scriptPath = path.join(tmpDir, 'inline.ps1');
        fsImpl.writeFileSync(scriptPath, String(spec.inline || ''), 'utf8');
      } catch (err) {
        // mkdtemp 可能已建成目录、写文件才失败 —— 早退前必须清掉。
        cleanupTmp();
        return blocked('inline-temp-failed', `stage=exec reason=inline-temp-failed ${oneLine((err && err.message) || err)}`, startedAt);
      }
      log.warn(`legacy-goal 内联脚本 task=${taskId} 长度=${String(spec.inline || '').length}`);
    } else {
      scriptPath = String(spec.scriptPath || '').trim().replace(/^"|"$/g, '');
      const checked = gate(scriptPath);
      if (!checked.allowed) {
        const reason = checked.reason;
        const note =
          reason === 'not-allowlisted'
            ? `stage=exec reason=approval-required（脚本不在 allowlist 内：${oneLine(scriptPath, 160)}）`
            : reason === 'auto-allowlist-miss'
              ? `stage=exec reason=auto-allowlist-miss（approvalMode=auto 需配置 execAutoAllowlist 且脚本落于其中：${oneLine(scriptPath, 160)}）`
              : `stage=exec reason=${reason}（${oneLine(scriptPath, 160)}）`;
        log.warn(`闸门拒绝 task=${taskId} reason=${reason} path=${scriptPath}`);
        auditExec({ taskId, argv: [scriptPath], decision: 'deny', reason });
        return blocked(reason, note, startedAt);
      }
      scriptPath = checked.resolvedPath || scriptPath;
      auditExec({ taskId, argv: [scriptPath], decision: 'allow', reason: checked.reason === 'not-allowlisted-auto' ? 'auto-allowlisted' : 'allowlisted' });
      if (checked.reason === 'not-allowlisted-auto') {
        log.warn(`approvalMode=auto 放行 execAutoAllowlist 内脚本 task=${taskId} path=${scriptPath}`);
      }
    }

    // ── 2. spawn ──────────────────────────────────────────────────────
    if (!pwshPath) {
      const note =
        'stage=exec reason=pwsh-missing（找不到 pwsh.exe：配 worker.pwshPath，或把 PowerShell 7 装到 ' +
        '%LOCALAPPDATA%\\Programs\\PowerShell\\7\\pwsh.exe）';
      log.error(`pwsh 不可用 task=${taskId}`);
      // 早退前清掉内联临时目录（legacy 可能已把脚本落盘到 tmp）。
      cleanupTmp();
      return { ...blocked('pwsh-missing', note, startedAt), status: 'failed' };
    }
    const args = legacy ? [] : Array.isArray(spec.args) ? spec.args.map((x) => String(x)) : [];
    // v2.8.0（真机 worker-1）：Z: 映射盘上的脚本 realpath 是 UNC，默认执行策略会以
    // 「not digitally signed」拒绝；安全闸在 allowlist（绝对路径 + .ps1 + realpath），
    // 不靠脚本签名，所以子进程显式 Bypass（与 maint 重启脚本同口径）。
    const argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, ...args];
    const cwdRes = resolveCwd(
      [(runOpts.task && runOpts.task.workspace) || '', config.execCwd || ''],
      fsImpl,
      config.execCwdRoot || '',
      { allowUnscoped: config.allowUnscopedCwd === true, warnedNoCwdRoot: warnedNoCwdRootRef, untrustedCandidates: 1 },
    );
    if (!cwdRes.cwd) {
      const note = cwdRes.reason === 'cwd-root-invalid'
        ? 'stage=exec reason=cwd-root-invalid（execCwdRoot 配置了但无效：需绝对路径且存在）'
        : cwdRes.reason === 'cwd-root-unset'
          ? 'stage=exec reason=cwd-root-unset（未配 worker.execCwdRoot；配好根目录，或显式 allowUnscopedCwd=true 恢复旧行为）'
          : 'stage=exec reason=cwd-not-in-root（任务 workspace/execCwd 均不在 execCwdRoot 内）';
      // cwd 解析失败也属于早退：清掉内联临时目录再返回。
      cleanupTmp();
      return blocked(cwdRes.reason || 'cwd-unset', note, startedAt);
    }
    const cwd = cwdRes.cwd;
    const env = buildChildEnv(process.env, config.passEnv || []);

    let child;
    try {
      child = spawnImpl(pwshPath, argv, {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      cleanupTmp();
      return {
        status: 'failed',
        stage: 'exec',
        exitCode: null,
        canceled: false,
        timedOut: false,
        durationMs: now() - startedAt,
        result: null,
        artifact: '',
        note: noteLine(`stage=exec reason=spawn-failed ${(err && err.message) || err}`),
        stdoutTail: '',
        stderrTail: '',
      };
    }

    let timedOut = false;
    let canceled = false;
    let settled = false;
    // v2.6.28（安全审计 C-10）：exit 后 250ms drain 窗口内若 timeoutMs 更小，
    // 已退出进程被记 timeout。用 exited flag 标记 exit 是否已发生，drain 优先于
    // timeout——exit 已发生时不再判超时，等 drain 结算即可。
    let exited = false;

    const outcome = await new Promise((resolve) => {
      let timer = null;
      let onAbort = null;
      let graceTimer = null;
      let drainTimer = null;
      // v2.8.9（外审 R-01 附带）：等待 taskkill 最长 3 秒，期间超时/取消可能各来一次。
      // 用一个互斥标记保证只发起一次杀树；abort 也要清掉超时定时器，避免先超时后
      // 被贴成 canceled 的翻转。
      let killing = false;

      const finish = (payload) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (graceTimer) clearTimeout(graceTimer);
        if (drainTimer) clearTimeout(drainTimer);
        if (runOpts.signal && onAbort) {
          try {
            runOpts.signal.removeEventListener('abort', onAbort);
          } catch {
            /* ignore */
          }
        }
        cleanupTmp();
        resolve(payload);
      };

      // taskkill + SIGKILL 之后进程仍不退出（卡在不可杀状态/父进程拖着）时，
      // 不能一直等 close —— 否则任务永远停在 running，并发槽也放不回来。
      const scheduleGrace = () => {
        if (graceTimer || settled) return;
        graceTimer = setTimeout(() => {
          if (settled) return;
          log.error(`子进程 kill 后 ${killGraceMs}ms 仍未退出，按未退出收尾 task=${taskId} pid=${child.pid}`);
          finish({ code: null, signalName: '', hardSettled: true });
        }, killGraceMs);
        };

      const beginKill = (why) => {
        if (settled || killing) return;
        killing = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        log.debug(`exec 收尾杀树 task=${taskId} why=${why} pid=${child.pid}`);
        killTree(child, { taskkillPath, spawnImpl, log });
        scheduleGrace();
      };

      onAbort = () => {
        if (settled || timedOut) return;
        canceled = true;
        beginKill('abort');
      };

      timer = setTimeout(() => {
        if (settled) return;
        // v2.6.28（安全审计 C-10）：drain 优先于 timeout——exit 已发生时不再判超时。
        if (exited) return;
        if (canceled) return;
        timedOut = true;
        log.warn(`exec 超时 task=${taskId} ${timeoutMs}ms，杀进程树 pid=${child.pid}`);
        beginKill('timeout');
      }, timeoutMs);

      if (runOpts.signal) {
        if (runOpts.signal.aborted) onAbort();
        else {
          try {
            runOpts.signal.addEventListener('abort', onAbort, { once: true });
          } catch {
            /* ignore */
          }
        }
      }

      child.on('error', (err) => {
        finish({ spawnError: (err && err.message) || String(err) });
      });
      child.stdout?.on('data', (buf) => {
        pushBuffer(stdoutChunks, buf, MAX_STREAM_BYTES);
      });
      child.stderr?.on('data', (buf) => {
        pushBuffer(stderrChunks, buf, MAX_STREAM_BYTES);
      });
      child.on('close', (code, signalName) => {
        finish({ code, signalName: signalName || '' });
      });
      // close 只在所有 stdio 句柄关闭后才来：孙进程继承管道时它可能永远不来。
      // exit 一到就先记下真实退出码，给一小段 drain 取残留输出，然后照常结算。
      child.on('exit', (code, signalName) => {
        if (settled || drainTimer) return;
        exited = true;
        const payload = { code, signalName: signalName || '' };
        drainTimer = setTimeout(() => {
          drainTimer = null;
          if (settled) return;
          log.debug(`子进程 exit 后 ${EXIT_DRAIN_MS}ms 仍无 close，按 exit 结算 task=${taskId} pid=${child.pid}`);
          finish(payload);
        }, EXIT_DRAIN_MS);
      });
    });

    const durationMs = now() - startedAt;
    stdout = decodeOutput(Buffer.concat(stdoutChunks));
    stderr = decodeOutput(Buffer.concat(stderrChunks));

    // ── 3. 结果 ───────────────────────────────────────────────────────
    if (outcome.spawnError) {
      return {
        status: 'failed',
        stage: 'exec',
        exitCode: null,
        canceled: false,
        timedOut: false,
        durationMs,
        result: null,
        artifact: '',
        reason: 'spawn-failed',
        note: noteLine(`stage=exec reason=spawn-failed ${outcome.spawnError}`),
        stdoutTail: stdout,
        stderrTail: stderr,
      };
    }

    const exitCode = typeof outcome.code === 'number' ? outcome.code : null;
    const stderrTail = oneLine(noteMask(stderr), STDERR_TAIL_CHARS);
    const killNote = outcome.hardSettled ? ' kill=uneffective' : '';

    if (canceled) {
      return {
        status: 'blocked',
        stage: 'exec',
        exitCode,
        canceled: true,
        timedOut: false,
        durationMs,
        result: null,
        artifact: '',
        reason: 'canceled',
        note: noteLine(`stage=exec reason=canceled exit=${exitCode ?? '?'} dur=${durationMs}ms${killNote}`),
        stdoutTail: stdout,
        stderrTail: stderr,
      };
    }
    if (timedOut) {
      const note =
        `stage=exec reason=timeout timeoutMs=${timeoutMs} exit=${exitCode ?? '?'} dur=${durationMs}ms` +
        killNote +
        (stderrTail ? ` stderr=${stderrTail}` : '');
      return {
        status: 'failed',
        stage: 'exec',
        exitCode,
        canceled: false,
        timedOut: true,
        durationMs,
        result: null,
        artifact: '',
        reason: 'timeout',
        note: noteLine(note),
        stdoutTail: stdout,
        stderrTail: stderr,
      };
    }

    const parsed = parseDshResult(stdout);
    const artifact = parseDshArtifact(stdout);

    if (exitCode !== 0) {
      const note =
        `stage=exec exit=${exitCode ?? '?'} dur=${durationMs}ms` +
        (outcome.signalName ? ` signal=${outcome.signalName}` : '') +
        (stderrTail ? ` stderr=${stderrTail}` : '') +
        (parsed.found && parsed.error ? ` dsh-result=${parsed.error}` : '');
      return {
        status: 'failed',
        stage: 'exec',
        exitCode,
        canceled: false,
        timedOut: false,
        durationMs,
        result: parsed.result,
        artifact,
        reason: 'exit-nonzero',
        note: noteLine(note),
        stdoutTail: stdout,
        stderrTail: stderr,
      };
    }

    const summary = formatResultSummary(parsed.result);
    let note = `stage=exec exit=0 dur=${durationMs}ms ${summary}`;
    if (!parsed.found) note += ' dsh-result=missing';
    else if (!parsed.result) note += ` dsh-result=${parsed.error}`;
    if (parsed.found && !parsed.result) log.warn(`DSH_RESULT 无法解析 task=${taskId} error=${parsed.error}`);

    return {
      status: 'done',
      stage: 'exec',
      exitCode,
      canceled: false,
      timedOut: false,
      durationMs,
      result: parsed.result,
      artifact,
      reason: parsed.result ? 'completed' : parsed.found ? 'result-invalid' : 'result-missing',
      note: noteLine(note),
      stdoutTail: stdout,
      stderrTail: stderr,
    };
  }

  return { run, gate, pwshPath, execTimeoutMs };
}
