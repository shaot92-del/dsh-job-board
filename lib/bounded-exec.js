// bounded-exec.js — 零依赖异步有界子进程原语（B1-D：TODO-2104-05 + NEW-04）。
//
// 职责：
//   - killProcessTree：跨平台整树强杀。
//     · Windows：先等待绝对路径 taskkill /F /T /PID 完成（带 timeout 兜底），再杀父进程，
//       避免先杀父导致孙进程脱树逃逸；
//     · 非 Windows：优先向 detached 进程组发送 SIGKILL，失败回退 child.kill('SIGKILL')。
//   - runBoundedProcess：统一处理超时、UTF-8 流式字节上限、AbortSignal、退出确认与有界 grace。
//     触发终止后停止追加缓冲但保持排空管道（不提前 destroy），防止 EPIPE 先杀父导致孙进程逃逸；
//     最终结算时销毁流、解绑监听、清除定时器，避免句柄与内存泄漏。
import { spawn as spawnChild } from 'node:child_process'
import path from 'node:path'

export const DEFAULT_TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024

function removeEvt(emitter, event, fn) {
  if (!emitter || !fn) return
  if (typeof emitter.removeListener === 'function') emitter.removeListener(event, fn)
  else if (typeof emitter.off === 'function') emitter.off(event, fn)
}

function toPositiveMs(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function toNonNegativeMs(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function safeChildKill(child, signal = 'SIGKILL') {
  if (!child || typeof child.kill !== 'function') return { ok: false, error: null }
  try {
    child.kill(signal)
    return { ok: true, error: null }
  } catch (err) {
    return { ok: false, error: err }
  }
}

/**
 * 终止子进程及其整棵后代进程树。
 * Windows 下严格先等 taskkill /F /T 完成（或超时/出错），再执行 child.kill('SIGKILL') 兜底。
 */
export function killProcessTree(child, opts = {}) {
  const platform = opts.platform || process.platform
  const taskkillPath = opts.taskkillPath || DEFAULT_TASKKILL
  const spawnImpl = opts.spawnImpl || spawnChild
  const killImpl = typeof opts.killImpl === 'function' ? opts.killImpl : (pid, sig) => process.kill(pid, sig)
  const taskkillTimeoutMs = toPositiveMs(opts.taskkillTimeoutMs, 3000)
  const log = opts.log || null

  const rawPid = child && child.pid
  const pid = Number(rawPid)
  if (!rawPid || !Number.isInteger(pid) || pid <= 0) {
    safeChildKill(child, 'SIGKILL')
    return Promise.resolve({ ok: false, reason: 'no-pid', method: 'none' })
  }

  if (platform !== 'win32') {
    let pgErr = null
    try {
      killImpl(-pid, 'SIGKILL')
      return Promise.resolve({ ok: true, reason: 'ok', method: 'process-group' })
    } catch (err) {
      pgErr = err
    }
    const fb = safeChildKill(child, 'SIGKILL')
    if (fb.ok) {
      return Promise.resolve({ ok: true, reason: 'fallback-child-kill', method: 'child-kill' })
    }
    if ((pgErr && pgErr.code === 'ESRCH') || (fb.error && fb.error.code === 'ESRCH')) {
      return Promise.resolve({ ok: true, reason: 'already-exited', method: 'child-kill' })
    }
    const msg = String((fb.error && fb.error.message) || (pgErr && pgErr.message) || fb.error || pgErr)
    log?.warn?.(`killProcessTree 失败 pid=${pid}: ${msg}`)
    return Promise.resolve({ ok: false, reason: 'kill-failed', method: 'child-kill', error: msg })
  }

  return new Promise((resolve) => {
    let settled = false
    let timer = null
    let killer = null

    const onError = (err) => {
      const msg = String((err && err.message) || err)
      log?.warn?.(`taskkill 不可用 pid=${pid}: ${msg}`)
      finish({ ok: false, reason: 'error', method: 'taskkill', error: msg })
    }

    const onExit = (code) => {
      if (code !== 0) log?.warn?.(`taskkill exit=${code} pid=${pid}`)
      finish({ ok: code === 0, reason: code === 0 ? 'ok' : `exit-${code ?? 'null'}`, code, method: 'taskkill' })
    }

    const onClose = (code) => {
      if (code !== 0) log?.warn?.(`taskkill close=${code} pid=${pid}`)
      finish({ ok: code === 0, reason: code === 0 ? 'ok' : `exit-${code ?? 'null'}`, code, method: 'taskkill' })
    }

    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (killer) {
        removeEvt(killer, 'error', onError)
        removeEvt(killer, 'exit', onExit)
        removeEvt(killer, 'close', onClose)
        if (result.reason === 'timeout' && typeof killer.on === 'function') {
          try {
            killer.on('error', () => {})
          } catch {
            /* ignore */
          }
        }
      }
      safeChildKill(child, 'SIGKILL')
      resolve(result)
    }

    try {
      killer = spawnImpl(taskkillPath, ['/F', '/T', '/PID', String(pid)], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } catch (err) {
      const msg = String((err && err.message) || err)
      log?.warn?.(`taskkill 启动失败 pid=${pid}: ${msg}`)
      finish({ ok: false, reason: 'spawn-failed', method: 'taskkill', error: msg })
      return
    }

    if (!killer || typeof killer.on !== 'function') {
      finish({ ok: false, reason: 'stub', method: 'taskkill' })
      return
    }

    // 必须无条件先绑 error 监听，避免异步 ENOENT 抛 Unhandled 'error' 崩溃宿主。
    killer.on('error', onError)

    const waitable = typeof killer.pid === 'number' || typeof killer.once === 'function'
    if (!waitable) {
      finish({ ok: false, reason: 'stub', method: 'taskkill' })
      return
    }

    timer = setTimeout(() => {
      timer = null
      log?.warn?.(`taskkill 超时 pid=${pid} timeoutMs=${taskkillTimeoutMs}`)
      safeChildKill(killer, 'SIGKILL')
      finish({ ok: false, reason: 'timeout', method: 'taskkill' })
    }, taskkillTimeoutMs)

    killer.on('exit', onExit)
    killer.on('close', onClose)
  })
}

function emptyResult(overrides = {}) {
  return {
    ok: false,
    code: null,
    signalName: '',
    stdout: '',
    stderr: '',
    stdoutBytes: 0,
    stderrBytes: 0,
    timedOut: false,
    overflowed: false,
    overflowStream: '',
    canceled: false,
    spawnError: '',
    exitConfirmed: true,
    killUnconfirmed: false,
    killResult: null,
    ...overrides,
  }
}

/**
 * 运行受限子进程：超时、UTF-8 字节流式上限、AbortSignal、整树强杀、退出确认与有界 grace。
 * 上限判定严格按 UTF-8 字节 `>`（等于上限允许通过）。
 */
export function runBoundedProcess(file, args = [], opts = {}) {
  const platform = opts.platform || process.platform
  const spawnImpl = opts.spawnImpl || spawnChild
  const killImpl = opts.killImpl
  const taskkillPath = opts.taskkillPath || DEFAULT_TASKKILL
  const timeoutMs = opts.timeoutMs === undefined ? 30000 : Number(opts.timeoutMs)
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0
  const maxStdoutBytes = toNonNegativeMs(opts.maxStdoutBytes !== undefined ? opts.maxStdoutBytes : opts.maxBytes, DEFAULT_MAX_BYTES)
  const maxStderrBytes = toNonNegativeMs(opts.maxStderrBytes !== undefined ? opts.maxStderrBytes : opts.maxBytes, DEFAULT_MAX_BYTES)
  const taskkillTimeoutMs = toPositiveMs(opts.taskkillTimeoutMs, 3000)
  const killGraceMs = toNonNegativeMs(opts.killGraceMs, 3000)
  const exitDrainMs = toNonNegativeMs(opts.exitDrainMs, 250)
  const signal = opts.signal || null
  const log = opts.log || null

  if (signal && signal.aborted) {
    return Promise.resolve(emptyResult({ canceled: true }))
  }

  const spawnOpts = {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: platform !== 'win32',
  }
  if (opts.cwd !== undefined) spawnOpts.cwd = opts.cwd
  if (opts.env !== undefined) spawnOpts.env = opts.env

  let child
  try {
    child = spawnImpl(file, Array.isArray(args) ? args : [], spawnOpts)
  } catch (err) {
    return Promise.resolve(emptyResult({ spawnError: String((err && err.message) || err) }))
  }

  return new Promise((resolve) => {
    const stdoutChunks = []
    const stderrChunks = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false
    let overflowed = false
    let overflowStream = ''
    let canceled = false
    let terminating = false
    let killDone = false
    let killResult = null
    let exited = false
    let closed = false
    let exitCode = null
    let exitSignal = ''
    let settled = false
    let timeoutTimer = null
    let drainTimer = null
    let graceTimer = null

    const clearAllTimers = () => {
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null }
      if (drainTimer) { clearTimeout(drainTimer); drainTimer = null }
      if (graceTimer) { clearTimeout(graceTimer); graceTimer = null }
    }

    const onStdoutError = () => {}
    const onStderrError = () => {}

    const onAbort = () => {
      if (settled || exited || terminating) return
      canceled = true
      beginTermination('abort')
    }

    const finish = (outcome = {}) => {
      if (settled) return
      settled = true
      clearAllTimers()
      if (signal) {
        try {
          if (typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort)
          }
        } catch {
          /* ignore */
        }
      }
      // 先销毁管道（此时 error 监听仍在位，防同步 error 崩宿主），再统一解绑全部监听。
      try {
        if (child && child.stdout && typeof child.stdout.destroy === 'function') child.stdout.destroy()
      } catch {
        /* ignore */
      }
      try {
        if (child && child.stderr && typeof child.stderr.destroy === 'function') child.stderr.destroy()
      } catch {
        /* ignore */
      }
      removeEvt(child && child.stdout, 'data', onStdoutData)
      removeEvt(child && child.stdout, 'error', onStdoutError)
      removeEvt(child && child.stderr, 'data', onStderrData)
      removeEvt(child && child.stderr, 'error', onStderrError)
      removeEvt(child, 'error', onChildError)
      removeEvt(child, 'exit', onChildExit)
      removeEvt(child, 'close', onChildClose)

      const stdout = stdoutChunks.length ? Buffer.concat(stdoutChunks).toString('utf8') : ''
      const stderr = stderrChunks.length ? Buffer.concat(stderrChunks).toString('utf8') : ''
      const spawnError = outcome.spawnError || ''
      const code = outcome.code !== undefined ? outcome.code : null
      const signalName = outcome.signalName || ''
      const exitConfirmed = outcome.exitConfirmed === true
      const killUnconfirmed = outcome.killUnconfirmed === true
      const ok = !timedOut && !overflowed && !canceled && !spawnError && !killUnconfirmed && !signalName && code === 0

      resolve({
        ok,
        code,
        signalName,
        stdout,
        stderr,
        stdoutBytes,
        stderrBytes,
        timedOut,
        overflowed,
        overflowStream,
        canceled,
        spawnError,
        exitConfirmed,
        killUnconfirmed,
        killResult,
      })
    }

    const scheduleExitDrain = (waitMs) => {
      if (settled || drainTimer) return
      if (waitMs <= 0) {
        finish({ code: exitCode, signalName: exitSignal, exitConfirmed: true, killUnconfirmed: false })
        return
      }
      drainTimer = setTimeout(() => {
        drainTimer = null
        if (settled) return
        finish({ code: exitCode, signalName: exitSignal, exitConfirmed: true, killUnconfirmed: false })
      }, waitMs)
    }

    const scheduleGrace = () => {
      if (settled || graceTimer) return
      if (killGraceMs <= 0) {
        finish({ code: null, signalName: '', exitConfirmed: false, killUnconfirmed: true })
        return
      }
      graceTimer = setTimeout(() => {
        graceTimer = null
        if (settled) return
        log?.warn?.(`子进程终止后 ${killGraceMs}ms 仍未确认退出 pid=${child && child.pid}`)
        finish({ code: null, signalName: '', exitConfirmed: false, killUnconfirmed: true })
      }, killGraceMs)
    }

    const beginTermination = () => {
      if (settled || terminating) return
      terminating = true
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null }
      if (drainTimer) { clearTimeout(drainTimer); drainTimer = null }
      killProcessTree(child, {
        platform,
        taskkillPath,
        spawnImpl,
        killImpl,
        taskkillTimeoutMs,
        log,
      }).then((kr) => {
        killResult = kr
        killDone = true
        if (settled) return
        if (closed) {
          finish({ code: exitCode, signalName: exitSignal, exitConfirmed: true, killUnconfirmed: false })
          return
        }
        if (exited) {
          scheduleExitDrain(Math.min(exitDrainMs, killGraceMs))
          return
        }
        scheduleGrace()
      })
    }

    const onStdoutData = (chunk) => {
      if (settled || terminating) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      stdoutBytes += buf.length
      if (stdoutBytes > maxStdoutBytes) {
        overflowed = true
        overflowStream = 'stdout'
        beginTermination()
        return
      }
      stdoutChunks.push(buf)
    }

    const onStderrData = (chunk) => {
      if (settled || terminating) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      stderrBytes += buf.length
      if (stderrBytes > maxStderrBytes) {
        overflowed = true
        overflowStream = 'stderr'
        beginTermination()
        return
      }
      stderrChunks.push(buf)
    }

    const onChildError = (err) => {
      if (settled) return
      const msg = String((err && err.message) || err)
      if (!terminating || killDone || !(child && child.pid)) {
        finish({ code: null, signalName: '', spawnError: msg, exitConfirmed: true, killUnconfirmed: false })
      }
    }

    const onChildExit = (code, signalName) => {
      if (settled || exited) return
      exited = true
      exitCode = code
      exitSignal = signalName || ''
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null }
      if (terminating) {
        if (killDone) {
          if (graceTimer) { clearTimeout(graceTimer); graceTimer = null }
          if (closed) {
            finish({ code: exitCode, signalName: exitSignal, exitConfirmed: true, killUnconfirmed: false })
          } else {
            scheduleExitDrain(Math.min(exitDrainMs, killGraceMs))
          }
        }
        return
      }
      scheduleExitDrain(exitDrainMs)
    }

    const onChildClose = (code, signalName) => {
      if (settled) return
      closed = true
      if (!exited) {
        exited = true
        exitCode = code
        exitSignal = signalName || ''
      }
      if (terminating && !killDone) return
      finish({ code: exitCode, signalName: exitSignal, exitConfirmed: true, killUnconfirmed: false })
    }

    if (hasTimeout) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = null
        if (settled || exited || terminating) return
        timedOut = true
        beginTermination()
      }, timeoutMs)
    }

    if (child && child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('error', onStdoutError)
      child.stdout.on('data', onStdoutData)
    }
    if (child && child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('error', onStderrError)
      child.stderr.on('data', onStderrData)
    }
    if (child && typeof child.on === 'function') {
      child.on('error', onChildError)
      child.on('exit', onChildExit)
      child.on('close', onChildClose)
    }

    if (signal) {
      if (signal.aborted) {
        onAbort()
      } else if (typeof signal.addEventListener === 'function') {
        try {
          signal.addEventListener('abort', onAbort, { once: true })
        } catch {
          /* ignore */
        }
      }
    }
  })
}
