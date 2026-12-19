#!/usr/bin/env node
// 发版审查证据采集器 —— 一次命令产出 docs/audit-<version>/ 下的证据骨架。
// 依据：docs/release-review-procedure.md §2（反证清单）/§6（负向门禁）/§8（模板）。
// 只采集证据，不判定 PASS/FAIL：路径是否 EXECUTED 必须由审查者按日志与 diff 逐条填。
//
// 用法：
//   node scripts/audit-collect.mjs --version 2.7.1 --base v2.7.0
//   node scripts/audit-collect.mjs --version 2.7.1 --base v2.7.0 --coverage   # 额外产出 V8 coverage
//   node scripts/audit-collect.mjs --version 2.7.1 --base v2.7.0 --crash-bundle <path>
//
// 退出码：0 = 采集完成且门禁命令全绿；1 = 有命令失败（证据仍然写入，供审查使用）。

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  formatAuditCommand,
  loadIdentifierPatterns,
  redactDiffLinesWithPatterns,
  sanitizeForAudit,
  scanFilesWithPatterns,
  walkTextFiles,
} from './worker/internal-identifiers.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

// 采集范围必须覆盖所有进 npm 产物的顶层文件/目录以及测试/CI/留档目录，
// 否则 CHANGELOG.md / README.md / LICENSE / tools/ / package.json 等改动会漏出 scope/counterproof 底账。
export const SCOPE_PATHS = Object.freeze([
  'lib',
  'scripts',
  'test',
  'tools',
  'package.json',
  'CHANGELOG.md',
  'README.md',
  'LICENSE',
  'LICENSE.worker',
  'cordis.patch.yml',
  'assets',
  '.github',
  'docs',
])

export const GIT_MAX_BUFFER = 64 * 1024 * 1024

export function gitGit(cmdArgs, { cwd = ROOT, maxBuffer = GIT_MAX_BUFFER } = {}) {
  try {
    return execFileSync('git', cmdArgs, {
      cwd,
      encoding: 'utf8',
      maxBuffer,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (err) {
    const stderr = typeof err?.stderr === 'string'
      ? err.stderr.trim()
      : Buffer.isBuffer(err?.stderr)
        ? err.stderr.toString('utf8').trim()
        : ''
    const code = err?.code || (typeof err?.status === 'number' ? `exit ${err.status}` : 'error')
    const detail = [code, stderr || err?.message || String(err)].filter(Boolean).join(': ')
    const wrapped = new Error(`git ${cmdArgs.join(' ')} 失败（${detail}）`, { cause: err })
    wrapped.code = err?.code
    wrapped.status = err?.status
    wrapped.stderr = stderr
    throw wrapped
  }
}

export function collectScopeChangedFiles(root, baseRef = 'HEAD~1', scopePaths = SCOPE_PATHS) {
  const out = gitGit(['diff', '--name-only', `${baseRef}...HEAD`, '--', ...scopePaths], { cwd: root })
  return out ? out.split(/\r?\n/).filter(Boolean) : []
}

export function collectScopeDiff(root, baseRef = 'HEAD~1', scopePaths = SCOPE_PATHS) {
  return gitGit(['diff', '--unified=0', `${baseRef}...HEAD`, '--', ...scopePaths], { cwd: root })
}

function parseArgs(argv) {
  const out = { version: '', base: 'HEAD~1', coverage: false, crashBundle: '', quiet: false, draft: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--version') out.version = argv[++i] || ''
    else if (a === '--base') out.base = argv[++i] || ''
    else if (a === '--coverage') out.coverage = true
    else if (a === '--crash-bundle') out.crashBundle = argv[++i] || ''
    else if (a === '--quiet') out.quiet = true
    else if (a === '--draft') out.draft = true
    else if (a === '-h' || a === '--help') {
      console.log('用法: node scripts/audit-collect.mjs --version <ver> [--base <ref>] [--coverage] [--crash-bundle <path>] [--draft]')
      process.exit(0)
    }
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.version) {
    console.error('缺少 --version（例：--version 2.7.1）')
    process.exit(2)
  }

  const AUDIT = join(ROOT, 'docs', `audit-${args.version}`)
  const dirs = ['scope', 'coverage/raw', 'counterproof', 'commands', 'negative']
  for (const d of dirs) mkdirSync(join(AUDIT, d), { recursive: true })

  function unitTestFiles() {
    const dir = join(ROOT, 'test', 'worker')
    return readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => join('test', 'worker', f))
  }
  const log = (...m) => { if (!args.quiet) console.log(...m) }
  const results = []


  function write(rel, text) {
    const p = join(AUDIT, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, sanitizeForAudit(text, { repoRoot: ROOT }), 'utf8')
    return p
  }

  function run(name, command, cmdArgs, opts = {}) {
    const started = Date.now()
    const r = spawnSync(command, cmdArgs, {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, ...(opts.env || {}) },
      maxBuffer: 64 * 1024 * 1024,
    })
    const dur = Date.now() - started
    const out = sanitizeForAudit(`${r.stdout || ''}${r.stderr || ''}`, { repoRoot: ROOT })
    const exit = typeof r.status === 'number' ? r.status : 1
    const logRel = join('coverage', `${name}.log`)
    write(logRel, out)
    const rec = {
      name,
      command: formatAuditCommand(command, cmdArgs),
      exitCode: exit,
      expectedFail: opts.expectFail === true,
      durationMs: dur,
      log: logRel,
    }
    results.push(rec)
    const ok = opts.expectFail === true ? exit !== 0 : exit === 0
    log(`[${ok ? 'ok' : 'FAIL'}] ${name} exit=${exit} ${dur}ms`)
    return rec
  }

  // ---- 1. 范围底账 -----------------------------------------------------------
  const baseRef = args.base || 'HEAD~1'
  // 注解标签(annotated tag)的 rev-parse 返回 tag 对象 SHA，直接拿去 diff 会得到空变更集。
  // 统一解到 commit：v2.7.5^{commit} → db94810。
  let baseSha
  try {
    baseSha = gitGit(['rev-parse', '--verify', `${baseRef}^{commit}`])
  } catch {
    baseSha = gitGit(['rev-parse', '--verify', baseRef])
  }
  const headSha = gitGit(['rev-parse', 'HEAD'])
  if (!headSha) {
    console.error('无法读取 HEAD（是否在 git 仓库内？）')
    process.exit(2)
  }
  write('scope/base-head.txt', `base=${baseRef}\nbase_sha=${baseSha}\nhead=${headSha}\nversion=${args.version}\ncollected_at=${new Date().toISOString()}\n`)
  const changedList = collectScopeChangedFiles(ROOT, baseRef, SCOPE_PATHS)
  write('scope/changed-files.txt', changedList.length ? `${changedList.join('\n')}\n` : '')
  let auditIdentifierPatterns = null
  try {
    auditIdentifierPatterns = loadIdentifierPatterns({ root: ROOT, env: process.env, requireRules: !args.draft })
  } catch (err) {
    console.error(`audit-collect: FAIL — 内部标识规则加载失败：${(err && err.message) || err}`)
    process.exit(1)
  }
  const diff0 = collectScopeDiff(ROOT, baseRef, SCOPE_PATHS)
  const diffSanitized = diff0 && auditIdentifierPatterns
    ? redactDiffLinesWithPatterns(diff0, auditIdentifierPatterns)
    : { text: diff0, redactedCount: 0 }
  if (diffSanitized.redactedCount > 0) {
    log(`[redact] scope/changed-paths.diff 整行脱敏 ${diffSanitized.redactedCount} 处历史标识命中行（仅作用于 diff，新树门禁不变）`)
  }
  write('scope/changed-paths.diff', diffSanitized.text ? `${diffSanitized.text}\n` : '')
  log(`范围：${baseRef}(${baseSha.slice(0, 8)}) .. ${headSha.slice(0, 8)}，变更文件 ${changedList.length} 个`)

  // ---- 2. 门禁命令（逐条留痕） ----------------------------------------------
  run('check-text', process.execPath, ['scripts/check-text.mjs'])
  run('plugcheck', process.execPath, ['scripts/plugcheck.mjs'])
  run('smoke-client', process.execPath, ['scripts/client-render-smoke.mjs'])
  run('unit-test', process.execPath, ['--test', ...unitTestFiles()])
  run('pack-check', process.execPath, ['scripts/worker/pack-check.mjs'])

  // ---- 3. 可选：V8 coverage --------------------------------------------------
  if (args.coverage) {
    run('coverage-node-test', process.execPath, ['--test', '--experimental-test-coverage', 'test/worker/*.test.mjs'], {
      env: { NODE_V8_COVERAGE: join(AUDIT, 'coverage', 'raw') },
    })
  }

  // ---- 4. 负向门禁：崩溃版必须 FAIL -----------------------------------------
  if (args.crashBundle) {
    const crash = resolve(ROOT, args.crashBundle)
    const crashShown = sanitizeForAudit(crash, { repoRoot: ROOT })
    if (!existsSync(crash)) {
      write('negative/README.md', `崩溃版 bundle 不存在：${crashShown}\n本节判 BLOCKED。\n`)
      log(`[warn] 找不到崩溃版 bundle：${crashShown}`)
    } else {
      const rec = run('smoke-client-crash-bundle', process.execPath, ['scripts/client-render-smoke.mjs'], {
        env: { SMOKE_BUNDLE: crash },
        expectFail: true,
      })
      const expectFail = rec.exitCode !== 0
      write('negative/README.md', [
        '# 负向门禁（旧版必须 FAIL）',
        '',
        `- bundle: \`${crashShown}\``,
        `- 命令: \`$env:SMOKE_BUNDLE='${crashShown}'; node scripts/client-render-smoke.mjs\``,
        `- 实际 exitCode: ${rec.exitCode}（期望非 0）`,
        `- 判定: ${expectFail ? 'PASS（旧版确实失败）' : 'FAIL（旧版竟然通过 ⇒ 门禁抓不住该缺陷）'}`,
        `- 日志: \`${rec.log}\``,
        '',
      ].join('\n'))
      log(`[negative] 崩溃版 exit=${rec.exitCode} → ${expectFail ? '符合预期' : '不符合预期'}`)
    }
  }

  // ---- 5. 命令清单与结果 -----------------------------------------------------
  const cmds = { version: args.version, base: baseRef, baseSha, headSha, collectedAt: new Date().toISOString(), commands: results }
  write('commands/commands.json', `${JSON.stringify(cmds, null, 2)}\n`)
  write('commands/results.jsonl', `${results.map((r) => JSON.stringify(r)).join('\n')}\n`)

  // ---- 6. 反证清单骨架（待人工填 EXECUTED/UNEXECUTED） -----------------------
  write('counterproof/paths.json', `${JSON.stringify({
    version: args.version,
    base: baseRef,
    note: '由 audit-collect 生成的骨架：必须按 changed-paths.diff + coverage 逐条填 status，未填不得判 PASS。',
    files: changedList.map((f) => ({ file: f, paths: [{ id: '', description: '', status: 'UNKNOWN', evidence: '' }] })),
  }, null, 2)}\n`)
  write('counterproof/summary.json', `${JSON.stringify({
    version: args.version,
    executed: 0, unexecuted: 0, unknown: changedList.length, notApplicable: 0,
    unexecutedIds: [], verdict: 'BLOCKED',
    reason: '骨架：请填完 paths.json 后重新计算（unknown>0 或证据缺失一律 BLOCKED）',
  }, null, 2)}\n`)

  // ---- 7. 落盘后内部标识解码感知自检 ----------------------------------------
  let selfCheckFailed = false
  if (auditIdentifierPatterns === null) {
    console.error('[WARN] audit-collect (--draft): 未配置内部标识规则，跳过落盘自检（草稿不得提交发布）')
  } else {
    const auditFiles = walkTextFiles(AUDIT)
    const leakHits = scanFilesWithPatterns(auditFiles, auditIdentifierPatterns)
    if (leakHits.length > 0) {
      selfCheckFailed = true
      console.error(`audit-collect: identifier leak detected (${leakHits.length} 处)：\n${leakHits.slice(0, 50).join('\n')}`)
    }
  }

  const failed = results.filter((r) => (r.expectedFail ? r.exitCode === 0 : r.exitCode !== 0))
  log('')
  log(`证据目录：${sanitizeForAudit(AUDIT, { repoRoot: ROOT })}`)
  log(`命令：${results.length} 条，失败 ${failed.length} 条`)
  if (failed.length) log(`失败：${failed.map((f) => f.name).join(', ')}`)
  process.exit(failed.length || selfCheckFailed ? 1 : 0)
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (invokedDirectly) {
  main()
}
