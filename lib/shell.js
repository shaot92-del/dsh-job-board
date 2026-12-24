/**
 * dsh-team/lib/shell.js —— shell 与文件读写工具（原 dsh-shell，合并进单包）。
 *
 * 为什么需要：dsh-remote-agent 的 in-process worker 会话里，工具面只有「插件注册的工具」
 * 加 working_directory 一类环境工具，没有 pwsh / read / write / edit。
 * 副机 agent 因此建不了文件、跑不了命令。这里把能力做成插件工具注册进去。
 *
 * 工具：sh_run / sh_read / sh_write / sh_list
 *
 * 契约提醒（踩过的坑）：
 *   1. execute 必须返回无损 JSON（不能有 undefined）；
 *   2. output.render 必须返回 [{ type:'text', text }]，裸字符串会毒化会话历史。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function toText(text) {
  return [{ type: 'text', text: String(text ?? '') }]
}

function lossless(value) {
  if (value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return { ok: false, error: '返回值不是合法 JSON' }
  }
}

function parseArgs(args) {
  if (typeof args === 'string') {
    try {
      return JSON.parse(args)
    } catch {
      return {}
    }
  }
  return args && typeof args === 'object' ? args : {}
}

function pick(args, keys) {
  for (const k of keys) {
    const v = args[k]
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v)
  }
  return ''
}

function keysOf(args) {
  const ks = Object.keys(args || {})
  return ks.length ? ks.join(', ') : '(空对象)'
}

const IS_WIN = process.platform === 'win32'

/**
 * v2.8.15（G-01）：UNC / 设备路径必须在任何 syscall 之前拒绝。
 *
 * 为什么不能只靠 withinRoots：它先 `realPath(target)`，而 `fs.realpathSync.native`
 * 对 `\\server\share\x` 会先发起 SMB 连接 —— 拒绝发生在网络请求之后，
 * 等于把「探测哪台共享可连、凭据是否有效」的能力交给了 agent。
 * 这里只做字符串判定，不碰文件系统；宁可多拒一条合法路径，也不发第一个包。
 */
function unsafePathReason(p) {
  const s = String(p ?? '')
  // `\\server`、`//server`、`//?/`、`//./`
  if (/^[\\/]{2}/.test(s)) return 'UNC/设备前缀'
  // `\\?\`、`\\.\`（`\\?\UNC\...` 也包含在内）
  if (/^\\\\[.?]\\/.test(s)) return '设备/扩展前缀'
  // 盘符相对路径（如 C:foo、D:..\..\x）：依赖当前工作目录，必须在 path.resolve / realpath 前拒绝
  if (/^[A-Za-z]:(?![\\/])/.test(s)) return '盘符相对路径'
  const parts = s.split(/[\\/]+/).filter(Boolean)
  if (parts.some((seg) => /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(seg))) {
    return 'Windows 保留设备名'
  }
  return ''
}

function readlinkTargetsUnc(p, fsImpl = fs) {
  if (!fsImpl || typeof fsImpl.lstatSync !== 'function' || typeof fsImpl.readlinkSync !== 'function') return false
  if (unsafePathReason(p)) return true
  const MAX_HOPS = 32
  const MAX_ANCESTORS = 4096
  const normKey = (v) => (process.platform === 'win32' ? String(v).toLowerCase() : String(v))
  const seenLinks = new Set()
  const queue = [path.resolve(String(p || ''))]
  let hops = 0

  while (queue.length > 0) {
    const candidate = queue.pop()
    if (unsafePathReason(candidate)) return true
    const parsedRoot = path.parse(candidate).root
    const tailPart = candidate.slice(parsedRoot.length)
    const segs = tailPart.split(/[\\/]+/).filter(Boolean)
    if (segs.length >= MAX_ANCESTORS) return true

    let cur = parsedRoot
    for (let i = 0; i < segs.length; i += 1) {
      cur = path.join(cur, segs[i])
      let st = null
      try {
        st = fsImpl.lstatSync(cur)
      } catch (err) {
        const code = err && err.code
        if (code === 'ELOOP') return true
        // 当前分量尚不存在（如 sh_write 新建文件）或父级非目录：更深分量不可能已存在为符号链接，停止下探
        if (code === 'ENOENT' || code === 'ENOTDIR') break
        // 其他非预期 lstat 错（如 EACCES/EPERM）：无法确认是否符号链接，保守 fail-closed
        return true
      }
      if (st && st.isSymbolicLink && st.isSymbolicLink()) {
        hops += 1
        if (hops > MAX_HOPS) return true
        const key = normKey(cur)
        if (seenLinks.has(key)) return true
        seenLinks.add(key)
        let rawLink
        try {
          rawLink = fsImpl.readlinkSync(cur)
        } catch {
          return true
        }
        if (typeof rawLink !== 'string' || !rawLink || rawLink.includes('\0')) return true
        if (unsafePathReason(rawLink)) return true
        const target = path.isAbsolute(rawLink) ? path.normalize(rawLink) : path.resolve(path.dirname(cur), rawLink)
        if (unsafePathReason(target)) return true
        const rest = segs.slice(i + 1)
        const nextPath = rest.length ? path.join(target, ...rest) : target
        queue.push(nextPath)
        break
      }
    }
  }
  return false
}

/** 返回既有 `{ok:false, message}` 形状；安全时返回 null。 */
function rejectUnsafePathInput(p, label) {
  const reason = unsafePathReason(p)
  if (!reason) return null
  return { ok: false, message: `${label} 被拒绝：不允许 UNC/设备路径（${reason}）` }
}

/**
 * 真实路径：解析 symlink / junction / 盘符大小写。
 *
 * 目标还不存在时（sh_write 新建文件、mkdir 新的子目录），从"最近的已存在祖先"
 * 取 realPath 再把剩下的段拼回去 —— 这样 `allowed\link\new.txt`（link 是指向
 * 白名单外的 junction，但文件还没建）会被解析到白名单外，而不是退回字面路径。
 * 只有 ENOENT 才这样往上走；EPERM/EACCES/ENOTDIR 等一律上抛，由 withinRoots
 * 按"拒绝"处理（以前把所有错误都当"不存在"，等于给出了一条绕过白名单的路）。
 */
function realPath(p, fsImpl = fs) {
  const abs = path.resolve(p)
  const tail = []
  let cur = abs
  for (;;) {
    try {
      const real = fsImpl.realpathSync.native(cur)
      return tail.length ? path.join(real, ...tail.reverse()) : real
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
      const parent = path.dirname(cur)
      if (parent === cur) return abs
      tail.push(path.basename(cur))
      cur = parent
    }
  }
}

/**
 * 取真实路径的最终规范形式。realPath 已解析过一遍，但不同 fs 实现（或注入的
 * fsImpl）可能返回未规范化的别名（典型：Windows 8.3 短名 RUNNER~1 与长名
 * runneradmin 指向同一目录）。根与候选在比较前统一再过一遍 native realpath，
 * 避免同一目录的短/长两种写法被误判成越界。目标尚不存在时（sh_write 新文件）
 * native 会 ENOENT，此时保留 realPath 拼好的「最近已存在祖先 + 尾部」。
 */
function canonicalizeReal(p, fsImpl = fs) {
  try {
    const realpath = fsImpl && fsImpl.realpathSync && (fsImpl.realpathSync.native || fsImpl.realpathSync)
    return typeof realpath === 'function' ? realpath(p) : p
  } catch {
    return p
  }
}

/**
 * 根目录白名单（注意：这是"路径前缀"校验，不是沙箱 —— 命令内容本身不受限）。
 * 比较前两边都取 realpath，避免 `mklink /J` 指到白名单外还能被当成白名单内。
 * realPath 抛错（权限、路径中间是文件等）一律按"不在白名单"处理。
 */
function withinRoots(target, roots, allowAll = false, log = null, fsImpl = fs) {
  // v2.8.15（G-01）：必须放在空白名单短路之前 —— allowAll=true 且 roots=[] 时
  // 下面会直接返回 true，UNC 就绕过了早拒。target 的检查不碰文件系统。
  if (rejectUnsafePathInput(target, 'path')) return false
  if (readlinkTargetsUnc(target, fsImpl)) return false
  // v2.0.2：空白名单以前等于「全盘放行」（fail-open）。配置被宿主重写丢一次，
  // 副机的 sh_read / sh_write 就拿到整盘权限。现在必须显式 allowAllRoots 才放行。
  if (!roots || roots.length === 0) return allowAll === true
  let realTarget
  try {
    realTarget = canonicalizeReal(realPath(target, fsImpl), fsImpl)
  } catch {
    return false
  }
  // 复核（v2.0.6，P2-13）：以前用 `root + path.sep` 拼前缀，root 本身已带分隔符
  // （'C:\\' / '/'）时会拼出 'C:\\\' 这种永不匹配的前缀。path.relative 同时覆盖
  // 盘符根、UNC 根和 POSIX 根，也不会把 'C:\\foo' 误判成 'C:\\foobar' 的父目录。
  return roots.some((r) => {
    // 配置里的 root 也可能是 UNC/设备路径（宿主把 team 配置写坏、或人为填
    // `\\server\share`）。它同样不能在 realpath 阶段发 SMB：视为不匹配并告警。
    if (unsafePathReason(r)) {
      if (log && typeof log.warn === 'function') log.warn(`allowedRoots 含不安全的 UNC/设备路径，已忽略：${String(r)}`)
      return false
    }
    let realRoot
    try {
      realRoot = canonicalizeReal(realPath(r, fsImpl), fsImpl)
    } catch {
      return false
    }
    if (IS_WIN ? realTarget.toLowerCase() === realRoot.toLowerCase() : realTarget === realRoot) return true
    const rel = path.relative(realRoot, realTarget)
    // v2.9.9（P3）：只把真正的父目录 `..` / `../x` 判为越界，别把 `..foo` 这类
    // 名字以两点开头的合法子目录误拒。用 `rel === '..'` 或 `..<sep>` 前缀精确匹配。
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
  })
}

/**
 * 拒绝时的提示语（v2.0.3 复核 M1）：空白名单不是「不在白名单」，而是「根本没配白名单」。
 * 两种情况给的出路不同，混在一起会让人以为路径写错了。
 */
function rootsUnset(roots) {
  return !roots || roots.length === 0
}

function denyMessage(kind, target, roots, allowAll) {
  if (rootsUnset(roots) && allowAll !== true) {
    return `${kind} 被拒绝：本机没有配置 allowedRoots（空白名单默认拒绝，不是路径不在白名单里）。`
      + `要放行请配置 allowedRoots，或显式设置 allowAllRoots: true（或环境变量 DSH_TEAM_SHELL_ALLOW_ALL=1）。`
  }
  return `${kind} 被拒绝：${target} 不在 allowedRoots 里（${(roots || []).length} 条根，已脱敏）。`
}

function truncate(buf, limit) {  if (buf.length <= limit) return { text: buf.toString('utf8'), truncated: false, bytes: buf.length }
  return { text: buf.subarray(0, limit).toString('utf8'), truncated: true, bytes: buf.length }
}

function runOnce(file, args, { cwd, timeoutMs, capBytes, env, fsImpl = fs, spawnImpl = spawn }) {
  // #7：旧实现把每个 chunk 都 push 进数组，命令吐 1G 就吃 1G 内存。
  // 现在最多只留 cap 字节，超出的照旧 drain（不暂停子进程），结束时标 overflowed。
  const cap = Math.max(1024, Number(capBytes) || Number.MAX_SAFE_INTEGER)
  return new Promise((resolve) => {
    // v2.8.15（G-01）：cwd 的 UNC/设备早拒在调用方 withinRoots 已做；这里再兜一道，
    // 防止以后新增调用路径直接绕过 withinRoots 就到 statSync/spawn。
    const rejected = rejectUnsafePathInput(cwd, 'cwd')
    if (rejected) {
      resolve(rejected)
      return
    }
    // 复核（v2.0.6，P2-12）：显式 cwd 不存在时以前静默回退到宿主当前目录，
    // 相对路径的写操作可能落到别的项目里。现在明确报错，让调用方知道自己在哪跑。
    if (cwd) {
      try {
        if (!fsImpl.statSync(cwd).isDirectory()) throw new Error('not a directory')
      } catch {
        resolve({ ok: false, message: `cwd 不存在或不是目录：${cwd}` })
        return
      }
    }
    let child
    try {
      child = spawnImpl(file, args, {
        cwd: cwd || undefined,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: env || process.env,
      })
    } catch (error) {
      resolve({ ok: false, spawnError: true, message: String(error && error.message ? error.message : error) })
      return
    }
    const out = []
    const err = []
    let outBytes = 0
    let errBytes = 0
    let overflowed = false
    let done = false
    let timedOut = false
    let timer = null
    const finish = (payload) => {
      if (done) return
      done = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      resolve(payload)
    }
    const collect = (sink, chunk, isOut) => {
      const have = isOut ? outBytes : errBytes
      if (have >= cap) {
        overflowed = true
        return
      }
      const room = cap - have
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk
      sink.push(part)
      if (isOut) outBytes += part.length
      else errBytes += part.length
      if (part.length < chunk.length) overflowed = true
    }
    child.stdout.on('data', (d) => collect(out, d, true))
    child.stderr.on('data', (d) => collect(err, d, false))
    child.on('error', (error) => finish({ ok: false, spawnError: true, message: String(error.message) }))
    timer = setTimeout(() => {
      timedOut = true
      // v2.8.0（FIX-13）：只 kill 直系子进程会留下 pwsh 拉起的孙进程（node/npm 之类）
      // 继续占着引用与句柄。Windows 上一律按进程树杀：taskkill /F /T /PID。
      // v2.10.0（外审 P1-06）：旧实现 spawn taskkill 后不等它退出就 child.kill()+finish，
      // 孙进程仍可能活着（exec-runner.js 的 killTree 已是正确做法）。先等 taskkill
      // exit/close/error（最多 3s）再杀父进程并返回，避免「超时后进程还在跑」。
      const doneKill = () => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        finish({ ok: false, timedOut: true, timeoutMs })
      }
      if (IS_WIN && child.pid) {
        const taskkillExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
        let settled = false
        const once = () => {
          if (settled) return
          settled = true
          clearTimeout(tkTimer)
          doneKill()
        }
        const tkTimer = setTimeout(once, 3000)
        try {
          const k = spawn(taskkillExe, ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' })
          k.once('exit', once)
          k.once('close', once)
          k.once('error', once)
          return
        } catch {
          once()
          return
        }
      }
      doneKill()
    }, Math.max(1000, timeoutMs))
    child.on('close', (code) => {
      if (timedOut) return
      finish({ ok: true, code, stdout: Buffer.concat(out), stderr: Buffer.concat(err), overflowed })
    })
  })
}

// v2.8.0（FIX-13 / recheck S-7）：exec 通道只走 pwsh 7 —— 绝不静默回退 powershell.exe
// （5.1 没有本插件依赖的语法/引号行为，回退只会把命令跑成另一套语义）。
// 解析顺序：显式 pwshPath → 用户目录安装 → Program Files 安装 → PATH 里的 pwsh.exe。
function pwshCandidates(explicit) {
  const v = String(explicit || '').trim()
  if (v) return [v]
  const out = []
  const add = (p) => {
    if (p && !out.includes(p)) out.push(p)
  }
  const la = process.env.LOCALAPPDATA
  if (la) add(path.join(la, 'Programs', 'PowerShell', '7', 'pwsh.exe'))
  const pf = process.env.ProgramFiles
  if (pf) add(path.join(pf, 'PowerShell', '7', 'pwsh.exe'))
  add('pwsh.exe')
  return out
}

async function runCommand(command, opts) {
  if (!IS_WIN) return runOnce('/bin/sh', ['-c', command], opts)
  const pwshArgs = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command]
  let last = null
  for (const exe of pwshCandidates(opts && opts.pwshPath)) {
    const r = await runOnce(exe, pwshArgs, opts)
    if (!(r && r.spawnError && /ENOENT|not found/i.test(String(r.message || '')))) return r
    last = r
  }
  return last || { ok: false, spawnError: true, message: 'pwsh 未找到（exec 通道不回退 powershell.exe）' }
}

function renderRun(value) {
  if (!value) return '(无结果)'
  if (value.timedOut) return '超时未完成（' + value.timeoutMs + 'ms）'
  if (value.spawnError) return '启动失败: ' + (value.message || '')
  if (value.ok === false && value.message) return '失败: ' + value.message
  const lines = ['exit=' + value.code]
  if (value.stdout) lines.push('--- stdout ---', value.stdout)
  if (value.stderr) lines.push('--- stderr ---', value.stderr)
  if (value.truncated) lines.push('（输出已截断）')
  return lines.join('\n')
}

function renderList(value) {
  const head = value.path + '  共 ' + value.total + ' 项'
  const rows = (value.items || []).map((it) => (it.isDir ? '[D] ' : '    ') + it.name + (it.isDir ? '/' : '  ' + it.bytes + 'B'))
  return [head].concat(rows).join('\n')
}

/** 注册 sh_* 四个工具。ctx 需要 inject 'tools'。 */
export function registerShellTools(ctx, config = {}) {
  const roots = Array.isArray(config.allowedRoots) ? config.allowedRoots.filter(Boolean) : []
  const allowAll = config.allowAllRoots === true || process.env.DSH_TEAM_SHELL_ALLOW_ALL === '1'
  const defaultTimeout = Number(config.timeoutMs) || 120000
  const pwshPath = String(config.pwshPath || '').trim()
  const maxOut = Number(config.maxOutputBytes) || 200000
  // v2.8.15（G-01）：测试要断言「拒绝发生在任何 syscall 之前」，必须能注入计数桩。
  // 生产调用方不传，默认走真实 fs/spawn，现有行为不变。
  const fsImpl = config.fsImpl || fs
  const spawnImpl = config.spawnImpl || spawn
  const log = config.log && typeof config.log.warn === 'function' ? config.log : { warn() {} }
  // v2.0.2：不再把整个 process.env 交给子进程（里面可能有模型 key、板子 token）。
  // 只透传运行命令必需的基础变量；确实需要别的，用 envPassthrough 显式列出。
  const ENV_KEEP = [
    'PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
    'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME',
    'APPDATA', 'LOCALAPPDATA', 'USERNAME', 'USER', 'LOGNAME', 'USERDOMAIN',
    'COMPUTERNAME', 'PWD', 'SystemDrive', 'ProgramFiles', 'ProgramFiles(x86)',
    'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
    'LANG', 'LC_ALL', 'SHELL',
    // 代理与证书：v2.0.3（复核 F）——旧白名单把这些一起剥掉了，子进程里 git/npm
    // 走代理或自签 CA 会突然失败，而且没有任何配置手段补救。
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
    'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
    // v2.6.27（安全审计 P1）：SSH_AUTH_SOCK / GIT_SSH_COMMAND / NODE_EXTRA_CA_CERTS
    // 不再默认透传 —— 前两个等于把宿主机 SSH agent 的签名能力交给 agent 会话，
    // 第三个会把自签 CA 的内容暴露给子进程。确实需要时用 envPassthrough 显式开。
  ]
  const ENV_EXTRA = Array.isArray(config.envPassthrough) ? config.envPassthrough.map(String) : []
  // v2.6.27：与 exec-runner.js 的 SENSITIVE_ENV 同源——按名字筛掉凭证类变量。
  // exec 路径早就有这道闸，sh_run 一直缺（v2.6.27 安全审计 P1）。
  const SENSITIVE_ENV = /(token|secret|pass(word|wd)?|credential|api[-_]?key|private[-_]?key|dsh_|access[-_]?key|(^|[-_])key$)/i
  const childEnv = () => {
    const out = {}
    for (const k of ENV_KEEP) {
      if (process.env[k] !== undefined) out[k] = process.env[k]
    }
    for (const k of ENV_EXTRA) {
      if (SENSITIVE_ENV.test(k)) continue
      if (process.env[k] !== undefined) out[k] = process.env[k]
    }
    return out
  }

  ctx.tools.register({
    name: 'sh_run',
    description:
      '执行一条 shell 命令并返回退出码与输出（Windows 用 pwsh，Linux/macOS 用 /bin/sh）。'
      + '想建文件可以直接用重定向，例如：echo hi > notes.txt。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令' },
        cwd: { type: 'string', description: '工作目录（绝对路径，可选）' },
        timeoutMs: { type: 'number', description: '超时毫秒（可选）' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'number' },
          stdout: { type: 'string' },
          stderr: { type: 'string' },
          truncated: { type: 'boolean' },
          timedOut: { type: 'boolean' },
          message: { type: 'string' },
        },
        additionalProperties: true,
      },
      render: (_args, value) => toText(renderRun(value)),
    },
    async execute(rawArgs) {
      const args = parseArgs(rawArgs)
      const command = pick(args, ['command', 'cmd', 'script', 'command_line', 'line']).trim()
      if (!command) return { ok: false, message: 'command 必填（收到的参数键：' + keysOf(args) + '）' }
      const cwd = pick(args, ['cwd', 'workdir', 'working_directory', 'dir'])
      if (cwd) {
        const rejected = rejectUnsafePathInput(cwd, 'cwd')
        if (rejected) return rejected
      }
      if (cwd && !withinRoots(cwd, roots, allowAll, log, fsImpl)) return { ok: false, message: denyMessage('cwd', cwd, roots, allowAll) }
      // v2.7.25（安全审计 BLOCKER-5）：省略 cwd 时以前完全不做根校验 —— 灰名单里的
      // sh_run 只要不带 cwd 就能在整盘任意位置执行（等价于 allowedRoots 形同虚设）。
      // 现在省略 cwd 也要校验：显式 allowAllRoots 才放行；否则必须有 allowedRoots，
      // 且按进程实际工作目录判定（子进程默认继承它）。
      if (!cwd && !allowAll) {
        if (!roots || roots.length === 0) {
          return {
            ok: false,
            message: 'allowedRoots 未配置且 allowAllRoots 未开：省略 cwd 的 sh_run 被拒绝。'
              + ' 请显式传 cwd，或在配置里设 allowedRoots（确需全盘放行才设 allowAllRoots: true）。',
          }
        }
        const eff = process.cwd()
        if (!withinRoots(eff, roots, false, log, fsImpl)) {
          return { ok: false, message: denyMessage('cwd', eff, roots, false) + '（省略 cwd，按进程工作目录校验）' }
        }
      }
      // v2.10.0（外审 P1-06）：调用方传的 timeoutMs 钳到 [1000, defaultTimeout]，
      // 避免「传极小值绕过保底」或「传天数值把超时变成永久挂起」。
      const rawTimeout = Number(args && args.timeoutMs)
      const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.min(defaultTimeout, Math.max(1000, Math.floor(rawTimeout)))
        : defaultTimeout
      const r = await runCommand(command, { cwd, timeoutMs, capBytes: maxOut, env: childEnv(), pwshPath, fsImpl, spawnImpl })
      if (!r.ok) return lossless(r)
      const o = truncate(r.stdout, maxOut)
      const e = truncate(r.stderr, maxOut)
      return lossless({
        ok: r.code === 0,
        code: r.code,
        stdout: o.text,
        stderr: e.text,
        truncated: o.truncated || e.truncated || !!r.overflowed,
      })
    },
  })

  ctx.tools.register({
    name: 'sh_read',
    description: '读取一个文本文件（UTF-8），超大文件按 maxBytes 截断。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件绝对路径' },
        maxBytes: { type: 'number', description: '最多读多少字节（可选）' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          path: { type: 'string' },
          text: { type: 'string' },
          bytes: { type: 'number' },
          truncated: { type: 'boolean' },
          message: { type: 'string' },
        },
        additionalProperties: true,
      },
      render: (_args, value) => toText(value && value.ok ? String(value.text ?? '') : '读取失败: ' + String(value && value.message ? value.message : '')),
    },
    async execute(rawArgs) {
      const args = parseArgs(rawArgs)
      const p = pick(args, ['path', 'file_path', 'filename', 'file'])
      if (!p) return { ok: false, message: 'path 必填（收到的参数键：' + keysOf(args) + '）' }
      const rejectedRead = rejectUnsafePathInput(p, 'sh_read')
      if (rejectedRead) return rejectedRead
      if (!withinRoots(p, roots, allowAll, log, fsImpl)) return { ok: false, message: denyMessage('sh_read', p, roots, allowAll) }
      try {
        const stat = fsImpl.statSync(p)
        if (!stat.isFile()) return { ok: false, message: '不是文件: ' + p }
        const rawLimit = Number(args && args.maxBytes)
        // v2.10.0（外审 P1-06）：调用方传的 maxBytes 不得突破插件输出上限 maxOut。
        const limit = Math.min(
          Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.floor(rawLimit) : maxOut,
          maxOut,
        )
        const fd = fsImpl.openSync(p, 'r')
        try {
          const buf = Buffer.alloc(Math.min(limit, stat.size))
          const n = buf.length > 0 ? fsImpl.readSync(fd, buf, 0, buf.length, 0) : 0
          return lossless({ ok: true, path: p, text: buf.subarray(0, n).toString('utf8'), bytes: stat.size, truncated: stat.size > n })
        } finally {
          fsImpl.closeSync(fd)
        }
      } catch (error) {
        return { ok: false, message: String(error && error.message ? error.message : error) }
      }
    },
  })

  ctx.tools.register({
    name: 'sh_write',
    description: '写文本文件（UTF-8 无 BOM），父目录不存在会自动创建；append=true 追加。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件绝对路径' },
        text: { type: 'string', description: '要写入的内容' },
        append: { type: 'boolean', description: '是否追加（默认覆盖）' },
      },
      required: ['path', 'text'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          path: { type: 'string' },
          bytes: { type: 'number' },
          message: { type: 'string' },
        },
        additionalProperties: true,
      },
      render: (_args, value) => toText(value && value.ok ? '已写入 ' + value.path + '（' + value.bytes + ' 字节）' : '写入失败: ' + String(value && value.message ? value.message : '')),
    },
    async execute(rawArgs) {
      const args = parseArgs(rawArgs)
      const p = pick(args, ['path', 'file_path', 'filename', 'file', 'output'])
      const text = String(args.text ?? args.content ?? args.data ?? args.body ?? '')
      if (!p) return { ok: false, message: 'path 必填（收到的参数键：' + keysOf(args) + '）' }
      const rejectedWrite = rejectUnsafePathInput(p, 'sh_write')
      if (rejectedWrite) return rejectedWrite
      const MAX_WRITE_BYTES = 5 * 1024 * 1024
      const byteLen = Buffer.byteLength(text, 'utf8')
      if (byteLen > MAX_WRITE_BYTES) {
        return { ok: false, message: `sh_write 被拒绝：写入内容超过上限（${byteLen} > ${MAX_WRITE_BYTES} 字节）` }
      }
      if (!withinRoots(p, roots, allowAll, log, fsImpl)) return { ok: false, message: denyMessage('sh_write', p, roots, allowAll) }
      try {
        fsImpl.mkdirSync(path.dirname(p), { recursive: true })
        if (args && args.append) fsImpl.appendFileSync(p, text, 'utf8')
        else fsImpl.writeFileSync(p, text, 'utf8')
        return lossless({ ok: true, path: p, bytes: Buffer.byteLength(text, 'utf8') })
      } catch (error) {
        return { ok: false, message: String(error && error.message ? error.message : error) }
      }
    },
  })

  ctx.tools.register({
    name: 'sh_list',
    description: '列目录（返回 name/isDir/bytes/mtime），按名字排序。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录绝对路径' },
        limit: { type: 'number', description: '最多返回多少项（默认 200）' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          path: { type: 'string' },
          total: { type: 'number' },
          items: { type: 'array', items: { type: 'object', additionalProperties: true } },
          message: { type: 'string' },
        },
        additionalProperties: true,
      },
      render: (_args, value) => toText(value && value.ok ? renderList(value) : '列目录失败: ' + String(value && value.message ? value.message : '')),
    },
    async execute(rawArgs) {
      const args = parseArgs(rawArgs)
      const p = pick(args, ['path', 'dir', 'directory', 'folder'])
      if (!p) return { ok: false, message: 'path 必填（收到的参数键：' + keysOf(args) + '）' }
      const rejectedList = rejectUnsafePathInput(p, 'sh_list')
      if (rejectedList) return rejectedList
      if (!withinRoots(p, roots, allowAll, log, fsImpl)) return { ok: false, message: denyMessage('sh_list', p, roots, allowAll) }
      try {
        // v2.10.1（外审 P1-05）：limit 钳到 [1, 1000]，负值/超大值/NaN 不再原样进入 slice。
        const rawListLimit = Number(args && args.limit)
        const limit = Number.isFinite(rawListLimit) && rawListLimit > 0 ? Math.min(1000, Math.floor(rawListLimit)) : 200
        const entries = fsImpl.readdirSync(p, { withFileTypes: true })
        const items = entries.slice(0, limit).map((e) => {
          const full = path.join(p, e.name)
          let bytes = 0
          let mtime = 0
          try {
            const st = fsImpl.lstatSync(full)
            bytes = st.size
            mtime = Math.round(st.mtimeMs)
          } catch {
            /* ignore */
          }
          return { name: e.name, isDir: e.isDirectory(), bytes, mtime }
        })
        return lossless({ ok: true, path: p, total: entries.length, items })
      } catch (error) {
        return { ok: false, message: String(error && error.message ? error.message : error) }
      }
    },
  })
}
