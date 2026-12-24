# enable-agent-dispatch.ps1 — 让副机能接 agent 任务（workerMode=on + agentAllowlist 放行）
# 用法（在要开的机器上跑，本机或副机都行）：
#   pwsh -NoProfile -ExecutionPolicy Bypass -File .\enable-agent-dispatch.ps1            # 预览
#   pwsh -NoProfile -ExecutionPolicy Bypass -File .\enable-agent-dispatch.ps1 -Force     # 写盘
#   pwsh -NoProfile -ExecutionPolicy Bypass -File .\enable-agent-dispatch.ps1 -Force -MatchAll:$false -AllowGoalPrefix 'smoke'
# 说明：只改本机 profile 的 cordis.patch.yml，写前备份，输出恒 LF/UTF-8 无 BOM。
# v2.8.0：worker 子块不再自己拼行（旧版在文件末行无换行时会生成重复键 → 无效 YAML），
#         统一委托给同目录 patch-config.ps1 的 Update-BoardWorkerConfig（它保留嵌套列表、可补空列表）。

param(
  [switch]$Force,
  [switch]$DryRun,
  [string[]]$ProfileDir,
  [switch]$MatchAll = $true,
  [string]$AllowGoalPrefix = '',
  [string]$AllowModelPrefix = ''
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Say($m) { Write-Host $m }
function Die($m) { Write-Host ("错误：" + $m) -ForegroundColor Red; exit 1 }
function Get-Indent([string]$s) { return ([regex]::Match($s, '^(\s*)')).Groups[1].Value }
function Redact-YamlLine([string]$ln) {
  if ([string]::IsNullOrEmpty($ln)) { return $ln }
  $secretKey = '(?:[A-Za-z0-9_-]*(?:token|secret|password|passwd|apikey|api_key|private[_-]?key|authorization|cookie|bearer)[A-Za-z0-9_-]*)'
  $out = [regex]::Replace($ln, "(?i)(\b$secretKey\s*:\s*)(?:'[^']*'|`"[^`"]*`"|[^,}\s#]+)", '$1<redacted>')
  $out = [regex]::Replace($out, '(?i)^(\s*(?:-\s+)?' + $secretKey + '\s*:\s*).+$', '$1<redacted>')
  return $out
}

# 在数组 $at 位置插入（$at=0 → 头部；$at>=count → 尾部）。旧版用 $a[0..($at-1)] + $a[$at..]，
# 当 $at 等于 count 时 PowerShell 会把范围降序求值，导致末行被复制（重复键的根因）。
function Splice([object[]]$lines, [int]$at, [object[]]$ins) {
  $count = $lines.Count
  if ($at -lt 0) { $at = 0 }
  if ($at -gt $count) { $at = $count }
  $pre = if ($at -gt 0) { @($lines[0..($at - 1)]) } else { @() }
  $post = if ($at -lt $count) { @($lines[$at..($count - 1)]) } else { @() }
  return @($pre) + @($ins) + @($post)
}

# 同层重复键检测：同一父路径 + 同一缩进下，同一个键出现两次 ⇒ 返回描述，否则 ''。
function Find-DuplicateKey([object[]]$lines) {
  $stack = New-Object System.Collections.Generic.List[object]
  $seen = @{}
  $seq = 0
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $ln = $lines[$i]
    if ([string]::IsNullOrWhiteSpace($ln)) { continue }
    $ind = (Get-Indent $ln).Length
    # 列表项（含 - id: team / agentAllowlist 条目）各自是独立作用域，用序号区分
    if ($ln -match '^\s*-\s') {
      while ($stack.Count -gt 0 -and $stack[$stack.Count - 1].Indent -ge $ind) { $stack.RemoveAt($stack.Count - 1) }
      $seq++
      $stack.Add([pscustomobject]@{ Indent = $ind; Key = "#list$seq" })
      continue
    }
    $m = [regex]::Match($ln, '^(\s*)([A-Za-z_][A-Za-z0-9_-]*)\s*:')
    if (-not $m.Success) { continue }
    $key = $m.Groups[2].Value
    while ($stack.Count -gt 0 -and $stack[$stack.Count - 1].Indent -ge $ind) { $stack.RemoveAt($stack.Count - 1) }
    $parent = (($stack | ForEach-Object { $_.Key }) -join '/')
    $sig = "$parent|$ind|$key"
    if ($seen.ContainsKey($sig)) { return ("重复键 '$key'（第 " + ($i + 1) + " 行，缩进 $ind）") }
    $seen[$sig] = $true
    $stack.Add([pscustomobject]@{ Indent = $ind; Key = $key })
  }
  return ''
}

$pcPath = Join-Path $PSScriptRoot 'patch-config.ps1'
if (-not (Test-Path -LiteralPath $pcPath)) { Die "缺少 patch-config.ps1（应与本脚本同目录）：$pcPath" }
. $pcPath

# ---- 1. 找 profile ----
if (-not $ProfileDir -or $ProfileDir.Count -eq 0) {
  $root = Join-Path $env:USERPROFILE '.dsh\profiles'
  if (-not (Test-Path -LiteralPath $root)) { Die "找不到 profiles 目录：$root" }
  $ProfileDir = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object {
      $p = Join-Path $_.FullName 'cordis.patch.yml'
      (Test-Path -LiteralPath $p) -and ((Get-Content -LiteralPath $p -Raw) -match 'dsh-job-board')
    } | ForEach-Object { $_.FullName })
}
if ($ProfileDir.Count -eq 0) { Die '没有找到含 dsh-job-board 的 profile' }
Say ("检测到 " + $ProfileDir.Count + " 个 profile：`n  " + ($ProfileDir -join "`n  "))

# ---- 2. allowlist 规则 ----
$useMatchAll = [bool]$MatchAll
if (-not $useMatchAll -and -not $AllowGoalPrefix -and -not $AllowModelPrefix) { $useMatchAll = $true }
$ids = if ($useMatchAll) { @('any') } else { @('dispatch') }
if ($AllowModelPrefix -and -not $useMatchAll) {
  Say '注意：patch-config 不支持 modelPrefix；本次只写 id/goalPrefix，modelPrefix 请手工补。'
}

$anyWritten = $false
foreach ($dir in $ProfileDir) {
  $patch = Join-Path $dir 'cordis.patch.yml'
  if (-not (Test-Path -LiteralPath $patch)) { Say "跳过 $dir ：没有 cordis.patch.yml"; continue }
  $orig = ([IO.File]::ReadAllText($patch)) -replace "`r`n", "`n"
  $lines = @($orig -split "`n")

  # ---- 3. 找 - id: team 的 config: 块 ----
  $teamIdx = -1
  for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '^\s*-\s*id:\s*team\s*$') { $teamIdx = $i; break } }
  if ($teamIdx -lt 0) { Say "跳过 $dir ：没有 - id: team"; continue }
  $teamIndent = (Get-Indent $lines[$teamIdx]).Length
  $cfgIdx = -1
  for ($i = $teamIdx + 1; $i -lt $lines.Count; $i++) {
    if ($lines[$i].Trim() -eq '') { continue }
    $ind = (Get-Indent $lines[$i]).Length
    if ($ind -le $teamIndent) { break }
    if ($lines[$i] -match '^\s*config:\s*$') { $cfgIdx = $i; break }
  }
  if ($cfgIdx -lt 0) { Say "跳过 $dir ：team 没有 config: 块"; continue }
  $cfgIndent = (Get-Indent $lines[$cfgIdx]).Length
  # v2.8.9（外审 R-04）：子键缩进从现有子行推导（4 空格 YAML 不能按 +2 写）
  $childIndentLen = $cfgIndent + 2
  for ($i = $cfgIdx + 1; $i -lt $lines.Count; $i++) {
    if ($lines[$i].Trim() -eq '') { continue }
    $ind = (Get-Indent $lines[$i]).Length
    if ($ind -le $cfgIndent) { break }
    $childIndentLen = $ind; break
  }
  $childIndent = ' ' * $childIndentLen

  # ---- 4. workerMode 归一为 on（config 级键）----
  $modeIdx = -1
  for ($i = $cfgIdx + 1; $i -lt $lines.Count; $i++) {
    if ($lines[$i].Trim() -eq '') { continue }
    $ind = (Get-Indent $lines[$i]).Length
    if ($ind -le $cfgIndent) { break }
    if ($lines[$i] -match '^\s*workerMode:\s*') { $modeIdx = $i; break }
  }
  if ($modeIdx -ge 0) {
    $mi = (Get-Indent $lines[$modeIdx]).Length
    $lines[$modeIdx] = (' ' * $mi) + "workerMode: 'on'"
  } else {
    $lines = Splice $lines ($cfgIdx + 1) @($childIndent + "workerMode: 'on'")
  }

  # ---- 5. worker 子块交给 patch-config（保留嵌套列表 / 补空 allowlist）----
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("dsh-ead-" + [guid]::NewGuid().ToString('N') + ".yml")
  $res = $null
  try {
    [IO.File]::WriteAllText($tmp, (($lines -join "`n") + "`n"), $utf8)
    $res = Update-BoardWorkerConfig -PatchPath $tmp -Values @{ agentEnabled = 'true'; agentApproval = 'auto' } `
      -ScalarKeys @('agentEnabled', 'agentApproval') -AllowlistIds $ids -GoalPrefix $AllowGoalPrefix `
      -MatchAll:$useMatchAll -NoBackup
    # patch-config 的 Lines 只是 team 块本身；完整文件要读它写回的临时文件
    $new = [IO.File]::ReadAllText($tmp)
  } finally {
    if ($res -and $res.BackupPath) {
      Remove-Item -LiteralPath $res.BackupPath -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -Path "$tmp.bak-*" -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
  $newLines = @($new -split "`n")

  if ($new.TrimEnd("`n") -eq $orig.TrimEnd("`n")) { Say "$dir ：无需改动"; continue }

  Say "--- 变更预览（前后各 15 行，敏感键值已脱敏）---"
  $dl = Compare-Object ($orig -split "`n") ($new -split "`n") -SyncWindow 200 |
        Select-Object -First 30 | ForEach-Object { "  $($_.SideIndicator) $(Redact-YamlLine ([string]$_.InputObject))" }
  if ($dl) { Say ($dl -join "`n") }

  if ($DryRun -or -not $Force) {
    Say "$dir ：预览模式，未写盘（加 -Force 写盘；patch-config 备注：$([string]::Join('; ', $res.Notes)))"
    continue
  }

  # ---- 6. 写前校验：不允许同层重复键（旧版 bug 的产物）----
  $dup = Find-DuplicateKey $newLines
  if ($dup) {
    Say "$dir ：拒绝写盘 —— 生成结果里 $dup（通常是文件末行无换行导致的插入越界）" -ForegroundColor Red
    continue
  }

  $bak = "$patch.bak-agent-$(Get-Date -f yyyyMMdd-HHmmss)"
  Copy-Item -LiteralPath $patch -Destination $bak -Force
  [IO.File]::WriteAllText($patch, $new, $utf8)

  # ---- 7. 写后复核 ----
  $chk = [IO.File]::ReadAllText($patch)
  $okMode = $chk -match "(?m)^\s*workerMode:\s*'?on'?\s*$"
  $okAllow = ($chk -match '(?m)^\s*agentAllowlist:\s*$') -and ($chk -match '(?m)^\s*-\s*id:\s*\S+')
  if (-not ($okMode -and $okAllow)) {
    Copy-Item -LiteralPath $bak -Destination $patch -Force
    Say "$dir ：复核失败，已回滚（备份 $bak）" -ForegroundColor Red
    continue
  }
  $anyWritten = $true
  Say "$dir ：已写盘（备份 $bak）" -ForegroundColor Green
}

if ($anyWritten) {
  Say ''
  Say '下一步：重启这台机器上的 DSH（桌面版关掉重开），然后 worker 心跳里 workerMode 应显示 on、agentAllowlist 至少 1 条。'
  Say '验证（在主机面板）：派工到这台机器、选一个模型，应能直接跑起来，不再报 agent-not-allowed。'
}
