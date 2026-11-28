#!/usr/bin/env node
/**
 * exec-heavy-smoke.mjs —— 串行跑 exec-runner 的两条「真实 pwsh」集成测试。
 *
 * 背景（v2.8.15 验收）：这两条测试在 npm test 的并行文件里跑时对机器负载敏感
 * （真实 pwsh 启动 + taskkill 3s 封顶，满负载时偶发孙进程未被杀），会让
 * gate:stable 偶发红。它们测的是真机集成，不是单元逻辑，因此：
 *   - npm test 里默认 skip（DSH_HEAVY_EXEC_TESTS 未设）；
 *   - 发布前的 smoke 里用本脚本单独、串行地跑，环境干净、结果确定。
 *
 * 退出码：0 = 两条都通过；非 0 = 有失败（或无法启动 node --test）。
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

const PATTERN = '真机：用真 pwsh|killTree：真实 Windows'
const FILE = path.join('test', 'worker', 'exec-runner.test.mjs')

const r = spawnSync(process.execPath, ['--test', '--test-name-pattern', PATTERN, FILE], {
  stdio: 'inherit',
  env: { ...process.env, DSH_HEAVY_EXEC_TESTS: '1' },
})
if (r.status === null) {
  console.error(`exec-heavy-smoke: 无法启动 node --test（${r.error ? r.error.message : 'unknown'}）`)
  process.exit(1)
}
process.exit(r.status)
