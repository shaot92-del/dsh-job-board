// 已合入：纯函数，供 GET /api/board/ui/emergency-commands 生成只读应急命令文本。
// lib/emergency-commands.js

/**
 * 生成目标副机本地应急排障命令（纯函数、零 DOM、零网络请求）。
 * 所有含 $env: 的路径均通过 Join-Path 拼接，严禁放入单引号或使用 cmd 风格 %VAR%。
 *
 * @param {string} machineName 目标机器名
 * @param {string} [profile='desktop'] 目标 profile 名
 * @returns {Array<{ id: string, label: string, desc: string, cmd: string }>}
 */
/**
 * 归一 machine 显示名：剥离控制符与各类 Unicode 行/段分隔符，避免换行把后续内容
 * 顶出 PowerShell 注释行；保留中文与 . _ @ : - 等身份名字符。空值回退 'worker'。
 * 导出以便路由回显也复用同一规则（单一真相，避免「命令净化了、回显还是脏的」）。
 */
export function sanitizeMachineName(machineName) {
  return String(machineName || 'worker')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u0085]/g, ' ')
    .trim()
    .slice(0, 64) || 'worker'
}

/**
 * 归一 profile 名（v2.10.0 外审 P0-04）：只允许 `[A-Za-z0-9._-]`，长度 1-64，
 * 拒绝 `.` / `..` / 首尾点 / Windows 保留设备名；不合格回退 'desktop'。
 * 此前只做单引号加倍，Unicode 弯引号与 `..`、`\`、`/` 可穿透或破坏路径。
 */
export function sanitizeProfileName(profile) {
  const raw = String(profile == null ? '' : profile).trim()
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(raw)) return 'desktop'
  if (raw === '.' || raw === '..' || raw.startsWith('.') || raw.endsWith('.')) return 'desktop'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(raw)) return 'desktop'
  return raw
}

export function getEmergencyCommands(machineName, profile = 'desktop') {
  // 安全：machineName 来自 URL query（外部可控），会被拼进 PowerShell 注释行与 desc。
  const m = sanitizeMachineName(machineName)
  const safeProfile = sanitizeProfileName(profile)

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
    `if ($b) { Copy-Item -Recurse -Force (Join-Path $b.FullName '*') (Join-Path $base 'dsh-job-board'); '已还原：' + $b.Name }`,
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
