// 未合入，需评审并在本地 Windows 环境实跑后实施
// lib/emergency-commands.js

/**
 * 生成目标副机本地应急排障命令（纯函数、零 DOM、零网络请求）。
 * 所有含 $env: 的路径均通过 Join-Path 拼接，严禁放入单引号或使用 cmd 风格 %VAR%。
 *
 * @param {string} machineName 目标机器名
 * @param {string} [profile='desktop'] 目标 profile 名
 * @returns {Array<{ id: string, label: string, desc: string, cmd: string }>}
 */
export function getEmergencyCommands(machineName, profile = 'desktop') {
  const m = String(machineName || 'worker').trim()
  const safeProfile = String(profile || 'desktop').trim().replace(/'/g, "''") || 'desktop'

  const startDsh = [
    `# 目标机器：${m}（需在当前普通登录用户的交互式桌面 PowerShell 执行，禁止提权）`,
    `Start-Process -FilePath (Join-Path $env:LOCALAPPDATA 'Programs\\DeepSeek Harness\\DeepSeek Harness.exe')`,
  ].join('\n')

  const tailLog = [
    `# 目标机器：${m}（需在本机登录会话的 PowerShell 执行）`,
    `$f = Join-Path $env:TEMP 'dsh-maint-restart.log'`,
    `$h = Join-Path $env:TEMP 'restart-dsh.log'`,
    `$d = Join-Path $env:LOCALAPPDATA 'dsh-job-worker'`,
    `if (Test-Path $f) { Get-Content $f -Tail 50 }`,
    `elseif (Test-Path $h) { Get-Content $h -Tail 50 }`,
    `else {`,
    `  $l = Get-ChildItem (Join-Path $d 'restart-*.log') -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1`,
    `  if ($l) { Get-Content $l.FullName -Tail 50 } else { Write-Warning '未找到任何重启日志' }`,
    `}`,
  ].join('\n')

  const rollbackPkg = [
    `# 目标机器：${m}（会中断 DSH，随后需手动启动或等计划任务拉起；需在登录用户 PowerShell 执行，禁止提权）`,
    `Stop-Process -Name 'DeepSeek Harness' -Force -ErrorAction SilentlyContinue`,
    `Start-Sleep -Seconds 1`,
    `$base = Join-Path $env:USERPROFILE '.dsh\\profiles\\${safeProfile}\\node_modules\\@wfcj'`,
    `$b = Get-ChildItem $base -Filter '.pre-*' -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1`,
    `if ($b) { Copy-Item -Recurse -Force $b.FullName (Join-Path $base 'dsh-job-board'); '已还原：' + $b.Name }`,
    `else { Write-Error '未找到任何 .pre 备份目录，无法自动回滚' }`,
  ].join('\n')

  return [
    {
      id: 'start-dsh',
      label: '启动 DSH',
      desc: `目标机器 ${m}：在本机普通登录用户桌面会话中启动 DSH`,
      cmd: startDsh,
    },
    {
      id: 'tail-log',
      label: '查看重启日志',
      desc: `目标机器 ${m}：按兜底日志 / Helper 日志 / worker 主日志顺序查看最近 50 行`,
      cmd: tailLog,
    },
    {
      id: 'rollback-pkg',
      label: '安全回滚上一版',
      desc: `目标机器 ${m}：先停止 DSH 释放文件锁，再从最新 .pre-* 目录还原（会中断 DSH，随后需重新启动）`,
      cmd: rollbackPkg,
    },
  ]
}
