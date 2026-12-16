// 未合入，需评审并在本地 Windows 环境实跑后实施
// test/worker/emergency-commands.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { getEmergencyCommands } from '../../lib/emergency-commands.js'

test('A1 单测 1: 应急命令结构完整，包含 3 个标准动作且带目标机器名与前提说明', () => {
  const cmds = getEmergencyCommands('worker-1', 'desktop')
  assert.equal(cmds.length, 3)
  assert.deepEqual(cmds.map((c) => c.id), ['start-dsh', 'tail-log', 'rollback-pkg'])
  for (const c of cmds) {
    assert.ok(c.cmd.includes('worker-1'), `${c.id} 必须包含目标机器名`)
    assert.ok(c.desc.length > 0 && c.cmd.length > 0, `${c.id} 文案与命令不得为空`)
  }
})

test('A1 单测 2: 反向断言——禁止任何 % 环境变量写法，且禁止单引号包裹 $env:', () => {
  const cmds = getEmergencyCommands('worker-1', 'desktop')
  for (const c of cmds) {
    assert.doesNotMatch(c.cmd, /%/, `${c.id} 不得出现 % 字符（禁止 cmd 风格 %VAR%）`)
    assert.doesNotMatch(c.cmd, /^[^\n]*'[^\n']*\$env:/m, `${c.id} 不得将 $env: 放入单引号内`)
  }
  assert.match(cmds.find((c) => c.id === 'start-dsh').cmd, /Join-Path\s+\$env:LOCALAPPDATA/)
  assert.match(cmds.find((c) => c.id === 'tail-log').cmd, /Join-Path\s+\$env:TEMP/)
  assert.match(cmds.find((c) => c.id === 'rollback-pkg').cmd, /Join-Path\s+\$env:USERPROFILE/)
})

test('A1 单测 3: 回滚命令必须先停 DSH 再还原，并指向真实 profile 路径', () => {
  const rb = getEmergencyCommands('worker-1', 'desktop').find((c) => c.id === 'rollback-pkg')
  const stopIdx = rb.cmd.indexOf("Stop-Process -Name 'DeepSeek Harness' -Force")
  const copyIdx = rb.cmd.indexOf('Copy-Item -Recurse -Force')
  assert.ok(stopIdx >= 0, '回滚命令必须包含 Stop-Process')
  assert.ok(copyIdx > stopIdx, 'Stop-Process 必须位于 Copy-Item 之前')
  assert.ok(rb.cmd.includes('.dsh\\profiles\\desktop\\node_modules\\@wfcj'), '必须指向真实 profile 目录')
  assert.ok(rb.cmd.includes("'.pre-*'"), '必须匹配同级 .pre-* 备份目录')
})

test('A1 单测 4: tail-log 命令在真实 pwsh 中可执行且无语法或路径错误', () => {
  const tailLog = getEmergencyCommands('worker-1', 'desktop').find((c) => c.id === 'tail-log')
  const res = spawnSync('pwsh', ['-NoProfile', '-Command', tailLog.cmd], { encoding: 'utf8', windowsHide: true })
  assert.equal(res.error, undefined, `启动 pwsh 失败：${res.error && res.error.message}`)
  assert.equal(res.status, 0, `pwsh 退出码应为 0，实际 ${res.status}，stderr=${res.stderr}`)
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`
  assert.doesNotMatch(combined, /not recognized|Cannot find path/i, `pwsh 输出异常：${combined}`)
})
