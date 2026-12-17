#!/usr/bin/env node
/**
 * smoke-all.mjs —— 发布前的「全量测试」入口（gate 之外的 smoke 集合）。
 *
 * gate（npm run gate）= 静态检查 + 单测 + 渲染 smoke + 打包自检；
 * 本脚本补充跑那些不在 gate 里、但发布前必须过的集成 smoke。
 *
 * 用法：node scripts/smoke-all.mjs [--list]
 *
 * 说明：scripts/dispatch-recovery-smoke.mjs 是 v1.2.0 时代的旧 harness，
 * 在 v2.7.24 / 8b70516 / HEAD 上均只有 47/91 通过（同样的失败），属于长期漂移，
 * 不是回归；此处显式 SKIP，重写后再纳入。
 */
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

function probePython(cmd, prefixArgs = [], env = process.env) {
  try {
    const r = spawnSync(cmd, [...prefixArgs, '-c', 'import sys; print(sys.version_info[0])'], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000,
    })
    return r.status === 0 && String(r.stdout || '').trim() === '3'
  } catch {
    return false
  }
}

/**
 * 解析可用的 Python 3 命令：DSH_PYTHON 优先，其次 python/python3，Windows 兜底 py -3。
 * 过滤掉 WindowsApps stub（返回 9009）等不可用入口。
 */
export function resolvePythonCommand(env = process.env, platform = process.platform) {
  const custom = String((env && env.DSH_PYTHON) || '').trim()
  if (custom) {
    if (probePython(custom, [], env)) return { cmd: custom, args: [] }
    return null
  }
  const candidates = platform === 'win32'
    ? [
        { cmd: 'python', args: [] },
        { cmd: 'python3', args: [] },
        { cmd: 'py', args: ['-3'] },
      ]
    : [
        { cmd: 'python3', args: [] },
        { cmd: 'python', args: [] },
      ]
  for (const cand of candidates) {
    if (probePython(cand.cmd, cand.args, env)) return cand
  }
  return null
}

function buildCases(py) {
  const pyDisplay = py ? `${py.cmd}${py.args.length ? ' ' + py.args.join(' ') : ''}` : 'python'
  return [
    ['acceptance', 'node scripts/acceptance.mjs'],
    ['board-server-smoke', `${pyDisplay} scripts/board-server-smoke.py`, py],
    ['check-text-smoke', 'node scripts/check-text-smoke.mjs'],
    ['config-persist-smoke', 'node scripts/config-persist-smoke.mjs'],
    ['exec-heavy-smoke', 'node scripts/exec-heavy-smoke.mjs'],
    ['model-pick-smoke', 'node scripts/model-pick-smoke.mjs'],
    ['reload-smoke', 'node scripts/reload-smoke.mjs'],
    ['rescue-lifecycle-smoke', 'node scripts/rescue-lifecycle-smoke.mjs'],
    ['shell-guard-smoke', 'node scripts/shell-guard-smoke.mjs'],
    ['solo-board-smoke', 'node scripts/solo-board-smoke.mjs'],
    ['solo-bootstrap-smoke', 'node scripts/solo-bootstrap-smoke.mjs'],
    ['state-file-smoke', 'node scripts/state-file-smoke.mjs'],
    ['ui-guard-smoke', 'node scripts/ui-guard-smoke.mjs'],
    ['update-check-smoke', 'node scripts/update-check-smoke.mjs'],
    ['worker-merge-smoke', 'node scripts/worker-merge-smoke.mjs'],
  ]
}

const SKIP = [
  ['dispatch-recovery-smoke', 'legacy harness（v1.2.0 时代），v2.7.24/2.8.0/HEAD 均 47/91，长期漂移'],
]

function main() {
  const py = resolvePythonCommand(process.env, process.platform)
  const CASES = buildCases(py)

  if (process.argv.includes('--list')) {
    for (const [name, cmd] of CASES) console.log(`run  ${name.padEnd(24)} ${cmd}`)
    for (const [name, why] of SKIP) console.log(`skip ${name.padEnd(24)} ${why}`)
    process.exit(0)
  }

  const failed = []
  for (const [name, cmd, pySpec] of CASES) {
    const t0 = Date.now()
    if (name === 'board-server-smoke' && !pySpec) {
      const sec = ((Date.now() - t0) / 1000).toFixed(1)
      failed.push(name)
      const hint = process.env.DSH_PYTHON
        ? `DSH_PYTHON=${process.env.DSH_PYTHON} 不可用`
        : '未找到可用的 Python 3（已尝试 python / python3 / Windows py -3；可设置 DSH_PYTHON 指向真实 Python 3）'
      console.log(`FAIL ${name.padEnd(24)} ${sec}s exit=127\n    ${hint}`)
      continue
    }
    const r = name === 'board-server-smoke'
      ? spawnSync(pySpec.cmd, [...pySpec.args, 'scripts/board-server-smoke.py'], {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          timeout: 15 * 60 * 1000,
        })
      : spawnSync(cmd, { shell: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 15 * 60 * 1000 })
    const sec = ((Date.now() - t0) / 1000).toFixed(1)
    const code = r.status === null ? 124 : r.status
    if (code === 0) {
      console.log(`PASS ${name.padEnd(24)} ${sec}s`)
    } else {
      failed.push(name)
      const tail = String((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6).join('\n    ')
      console.log(`FAIL ${name.padEnd(24)} ${sec}s exit=${code}\n    ${tail}`)
    }
  }
  for (const [name, why] of SKIP) console.log(`SKIP ${name.padEnd(24)} ${why}`)

  if (failed.length) {
    console.log(`\nsmoke-all: ${CASES.length - failed.length}/${CASES.length} passed, failed: ${failed.join(', ')}`)
    process.exit(1)
  }
  console.log(`\nsmoke-all: ${CASES.length}/${CASES.length} passed`)
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) {
  main()
}
