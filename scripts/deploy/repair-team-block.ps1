#requires -Version 7.0
<#
  repair-team-block.ps1 — 修复 profile 的 cordis.patch.yml 丢失 `- id: team` 的情况。

  背景（2026-11-24 worker-1 事故）：升级到 2.8.0 后 desktop profile 的 patch 里没有 team 块，
  插件按包内默认值跑：token 由 ~/.dsh/dsh-team/config.json 兜底（所以板子上「在线」、
  指标照报），但 workerMode 默认 off ⇒ 板子派的任务全部 queued、迟迟不认领。

  本脚本只做四件事（幂等、可重复执行）：
    1. 定位 profile（默认 desktop；-AllProfiles 处理所有装了 @wfcj/dsh-job-board 的）
    2. 从 ~/.dsh/dsh-team/config.json 读 token / boardUrl / machine
    3. patch 缺 `- id: team` 时追加副机 team 块（workerMode on；默认不开 agent，显式 -OpenAgent 才写 agent 三键）
    4. 可选 -FixDep：把 profile package.json 里钉住的旧 tgz 依赖改到磁盘上已安装版本
  写前一律留 .bak-team-<ts>；本脚本从不 Stop-Process，重启只通过 restart-dsh-once.ps1。

  用法（副机，普通用户）：
    pwsh -NoProfile -ExecutionPolicy Bypass -File repair-team-block.ps1
    pwsh -NoProfile -ExecutionPolicy Bypass -File repair-team-block.ps1 -FixDep -Restart
#>
[CmdletBinding()]
param(
  [string]$ProfileDir = '',
  [string]$NamedProfile = 'desktop',
  [switch]$AllProfiles,
  [switch]$FixDep,
  [switch]$Restart,
  [switch]$DryRun,
  # v2.8.7（外审 F-11）：默认保留人工审批；显式 -OpenAgentAuto 才把 agentApproval 设为 auto。
  [switch]$OpenAgentAuto,
  # v2.8.9（外审 R-14）：默认不替用户开 agent；显式 -OpenAgent 才写 agentEnabled/agentAllowlist。
  [switch]$OpenAgent
)

# v2.8.10（外审 A P3-6）：-OpenAgentAuto 是「开 agent 且 auto 审批」的简写，必须隐含 -OpenAgent，
# 否则只开 auto 不写 agent 键，用户会以为开了实则没开。
if ($OpenAgentAuto -and -not $OpenAgent) { $OpenAgent = $true }

$ErrorActionPreference = 'Stop'
$script:Problems = New-Object System.Collections.Generic.List[string]
$script:Notes = New-Object System.Collections.Generic.List[string]

# v2.8.17（F-03）：四个部署脚本共用同一份状态机；只处理预览/日志，写盘使用原始行。
function Get-RedactableYamlKeyPattern {
  $names = '(?:token|boardToken|npmToken|secret|password|privateKey|privateKeyB64|workerToken|agentToken|api[_-]?key|access[_-]?token|authorization|node[_-]?token|x-board-token|cookie)'
  $single = [string][char]39 + $names + [string][char]39
  $double = '"' + $names + '"'
  return '(?:' + $names + '|' + $single + '|' + $double + ')'
}
function Redact-YamlLine([string]$line) {
  if ($null -eq $line) { return '' }
  $key = Get-RedactableYamlKeyPattern
  $pattern = "(?i)^(\s*(?:-\s+)?$key\s*:\s*).+$"
  return [regex]::Replace($line, $pattern, '$1''<redacted>''')
}
function Redact-YamlText([string[]]$lines) {
  $out = New-Object System.Collections.Generic.List[string]
  $key = Get-RedactableYamlKeyPattern
  $blockHeader = "(?i)^(?<lead>\s*)(?<item>-\s+)?$key\s*:\s*[|>](?:[1-9][+-]?|[+-][1-9]?)?\s*(?:#.*)?$"
  $blockIndent = -1
  $blockRedacted = $false
  $contentIndent = -1
  foreach ($raw in $lines) {
    $line = if ($null -eq $raw) { '' } else { [string]$raw }
    if ($blockIndent -ge 0) {
      if ($line -match '^\s*$') { $out.Add($line); continue }
      $lineIndent = ([regex]::Match($line, '^\s*')).Length
      if ($lineIndent -gt $blockIndent) {
        if (-not $blockRedacted) {
          $contentIndent = $lineIndent
          $out.Add((' ' * $contentIndent) + '<redacted>')
          $blockRedacted = $true
        }
        continue
      }
      $blockIndent = -1
      $blockRedacted = $false
      $contentIndent = -1
    }
    $header = [regex]::Match($line, $blockHeader)
    if ($header.Success) {
      $itemIndent = if ($header.Groups['item'].Success) { $header.Groups['item'].Length } else { 0 }
      $blockIndent = $header.Groups['lead'].Length + $itemIndent
      $out.Add($line)
      continue
    }
    $out.Add((Redact-YamlLine $line))
  }
  return $out
}
# END v2.8.17 REDACTOR
function Redact-Text([string]$text) {
  return ((Redact-YamlText @($text -split '\r?\n')) -join [Environment]::NewLine)
}
function Say([string]$msg) {
  $ts = (Get-Date).ToString('HH:mm:ss')
  Write-Host "[$ts] $(Redact-Text $msg)"
}
function Note([string]$msg) { $script:Notes.Add($msg) }
function Problem([string]$msg) {
  $safe = Redact-Text $msg
  $script:Problems.Add($safe)
  Say "  [!] $safe"
}
function Esc([string]$s) { if ($null -eq $s) { return '' }; return ($s -replace "'", "''") }
function Utf8NoBom([string]$text) { New-Object System.Text.UTF8Encoding($false) }

function Write-TextLf([string]$path, [string]$text, [string]$bakTag) {
  $dir = Split-Path -Parent $path
  if (-not (Test-Path -LiteralPath $dir)) { throw "目录不存在：$dir" }
  $bak = "$path.bak-team-$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
  Copy-Item -LiteralPath $path -Destination $bak -Force
  $lf = ($text -replace "`r`n", "`n")
  if (-not $lf.EndsWith("`n")) { $lf += "`n" }
  [System.IO.File]::WriteAllText($path, $lf, (Utf8NoBom ''))
  Say "  已写：$path（备份 $([System.IO.Path]::GetFileName($bak))）"
  return $bak
}

function Get-Profiles {
  $root = Join-Path $env:USERPROFILE '.dsh\profiles'
  if ($ProfileDir) {
    if (-not (Test-Path -LiteralPath $ProfileDir)) { throw "profile 不存在：$ProfileDir" }
    return @(Get-Item -LiteralPath $ProfileDir)
  }
  if (-not (Test-Path -LiteralPath $root)) { throw "没有 profile 目录：$root" }
  $dirs = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName 'cordis.patch.yml')
  })
  $withPlugin = @($dirs | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName 'node_modules\@wfcj\dsh-job-board\package.json')
  })
  if ($withPlugin.Count -eq 0) { throw "没有任何 profile 装了 @wfcj/dsh-job-board（$root）" }
  if ($AllProfiles) { return $withPlugin }
  $named = @($withPlugin | Where-Object { $_.Name -ieq $NamedProfile })
  if ($named.Count -gt 0) { return $named }
  Say "没找到名为 $NamedProfile 的 profile，退回最近修改的那个：$($withPlugin[0].Name)"
  return @($withPlugin | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
}

function Read-SavedConfig {
  $file = Join-Path $env:USERPROFILE '.dsh\dsh-team\config.json'
  $out = [ordered]@{ file = $file; exists = $false; token = ''; boardUrl = ''; machine = '' }
  if (Test-Path -LiteralPath $file) {
    $out.exists = $true
    try {
      $j = Get-Content -LiteralPath $file -Raw -Encoding utf8 | ConvertFrom-Json
      $out.token = [string]$j.token
      $out.boardUrl = [string]$j.boardUrl
      $out.machine = [string]$j.machine
    } catch {
      Problem "存档配置读不了（$file）：$($_.Exception.Message)"
    }
  }
  return [pscustomobject]$out
}

function Test-HasTeamBlock([string]$text) {
  return [bool]($text -match "(?m)^\s*-\s*id:\s*['`"]?team['`"]?\s*(#.*)?$")
}

function New-TeamBlock([string]$boardUrl, [string]$machine, [string]$token, [bool]$OpenAgentAuto, [bool]$OpenAgent) {
  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('# 由 repair-team-block.ps1 追加：副机 worker 配置（丢失 team 块会导致「在线但不认领任务」）')
  $lines.Add('- id: team')
  $lines.Add('  config:')
  $lines.Add("    boardUrl: '$(Esc $boardUrl)'")
  $lines.Add("    machine: '$(Esc $machine)'")
  $lines.Add("    token: '$(Esc $token)'")
  $lines.Add("    workerMode: 'on'")
  $lines.Add('    approvalMode: manual')
  $lines.Add('    worker:')
  # v2.8.9（外审 R-14）：默认不替用户开 agent，要 agent 请显式 -OpenAgent。
  if ($OpenAgent) {
    $lines.Add('      agentEnabled: true')
    $lines.Add("      agentApproval: '$(if ($OpenAgentAuto) { 'auto' } else { 'manual' })'")
    $lines.Add('      agentAllowlist:')
    $lines.Add('        - id: any')
    $lines.Add('          matchAll: true')
  } else {
    $lines.Add('      pollMs: 2000')
  }
  return ($lines -join "`n")
}

function Repair-Profile($profile) {
  $dir = $profile.FullName
  $patch = Join-Path $dir 'cordis.patch.yml'
  Say "== profile：$dir"
  $text = [System.IO.File]::ReadAllText($patch)
  if (Test-HasTeamBlock $text) {
    Say '  已有 - id: team，跳过（不覆盖现有配置）'
    Note "$($profile.Name)：team 块已存在"
    return
  }
  if (-not $script:Saved.exists) {
    Problem "缺少存档配置 $($script:Saved.file)，拿不到 token；先在这台机器上跑一次 DSH 或手工填 team 块"
    return
  }
  if (-not $script:Saved.token) { Problem "存档配置里 token 为空，拒绝生成空 token 的 team 块"; return }
  if (-not $script:Saved.boardUrl) { Problem '存档配置里 boardUrl 为空（应在主控机同一网段，如 http://192.0.2.40:8965）'; return }
  if (-not $script:Saved.machine) { Problem '存档配置里 machine 为空（副机名，如 worker-1）'; return }

  $block = New-TeamBlock -boardUrl $script:Saved.boardUrl -machine $script:Saved.machine -token $script:Saved.token -OpenAgentAuto ([bool]$OpenAgentAuto) -OpenAgent ([bool]$OpenAgent)
  Say "  准备追加 team 块：boardUrl=$($script:Saved.boardUrl) machine=$($script:Saved.machine) token=<len $($script:Saved.token.Length)>"
  if ($DryRun) {
    Say '  -DryRun：不写盘。将要追加的块：'
    foreach ($line in (Redact-YamlText @($block -split '\r?\n'))) { Say $line }
    return
  }
  $merged = $text
  if (-not $merged.EndsWith("`n")) { $merged += "`n" }
  $merged += "`n" + $block + "`n"
  $null = Write-TextLf -path $patch -text $merged
  $check = [System.IO.File]::ReadAllText($patch)
  if (-not (Test-HasTeamBlock $check) -or $check -notmatch "(?m)^\s*workerMode:\s*'on'") {
    Problem "写后复核失败：$patch 里仍看不到 team 块或 workerMode on"
    return
  }
  Say '  写后复核通过（team 块 + workerMode on 都在）'
  Note "$($profile.Name)：已追加 team 块"
}

function Find-PackageCopy([string]$version) {
  $name = "wfcj-dsh-job-board-$version.tgz"
  $targetDir = Join-Path $env:LOCALAPPDATA 'dsh-job-board'
  $target = Join-Path $targetDir $name
  if (Test-Path -LiteralPath $target) { return $target }
  $dirs = @($PSScriptRoot, $env:DSH_SHARE_DIR)
  if (-not $env:DSH_SHARE_DIR) { Say 'DSH_SHARE_DIR is not set; skipping shared package lookup' }
  foreach ($d in $dirs) {
    if (-not $d) { continue }
    $f = $null
    try { $f = Join-Path $d $name } catch { continue }
    if (-not $f) { continue }
    $exists = $false
    try { $exists = Test-Path -LiteralPath $f } catch { $exists = $false }
    if (-not $exists) { continue }
    if ($DryRun) { Say "  -DryRun：会从 $f 取包（不复制）"; return $f }
    try {
      if (-not (Test-Path -LiteralPath $targetDir)) { $null = New-Item -ItemType Directory -Path $targetDir -Force }
      Copy-Item -LiteralPath $f -Destination $target -Force
      Say "  已把包复制到本地：$target（来自 $f）"
      return $target
    } catch {
      Say "  [i] 复制包失败（$f → $target）：$($_.Exception.Message)；改用共享盘路径"
      return $f
    }
  }
  return $null
}

function Repair-Dep($profile) {
  $pkgPath = Join-Path $profile.FullName 'package.json'
  $pluginPkg = Join-Path $profile.FullName 'node_modules\@wfcj\dsh-job-board\package.json'
  if (-not (Test-Path -LiteralPath $pkgPath) -or -not (Test-Path -LiteralPath $pluginPkg)) { return }
  $installed = (Get-Content -LiteralPath $pluginPkg -Raw -Encoding utf8 | ConvertFrom-Json).version
  $raw = [System.IO.File]::ReadAllText($pkgPath)
  $pkg = $raw | ConvertFrom-Json
  $dep = [string]$pkg.dependencies.'@wfcj/dsh-job-board'
  if (-not $dep) { return }
  Say "== 依赖：$installed 已安装；profile 钉的是 $dep"
  if ($dep -match "wfcj-dsh-job-board-$([regex]::Escape($installed))\.(tgz|zip)") {
    Say '  依赖与已安装版本一致，无需修改'
    return
  }
  $cand = Find-PackageCopy -version $installed
  if (-not $cand) {
    Say "  [i] 依赖仍指向旧包（$dep），本地与共享盘都没有 wfcj-dsh-job-board-$installed.tgz；本次不动它（不影响当前运行，只影响以后 npm install）。"
    Note "$($profile.Name)：依赖钉旧包，未自动修（找不到 $installed 的包）"
    return
  }
  $newDep = 'file:' + ($cand -replace '\\', '/')
  if ($DryRun) { Say "  -DryRun：依赖将改为 $newDep"; return }
  $pkg.dependencies.'@wfcj/dsh-job-board' = $newDep
  $json = $pkg | ConvertTo-Json -Depth 20
  $null = Write-TextLf -path $pkgPath -text $json
  $after = [System.IO.File]::ReadAllText($pkgPath) | ConvertFrom-Json
  if ([string]$after.dependencies.'@wfcj/dsh-job-board' -ne $newDep) { Problem '依赖写后复核失败'; return }
  Say "  依赖已改：$newDep"
  Note "$($profile.Name)：依赖已指向 $installed"
}

function Write-Report {
  $dir = Join-Path $env:TEMP ("repair-team-" + (Get-Date).ToString('yyyyMMdd-HHmmss'))
  $null = New-Item -ItemType Directory -Path $dir -Force
  $file = Join-Path $dir 'report.txt'
  $lines = @(
    'repair-team-block.ps1',
    "time   = $((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))",
    "host   = $env:COMPUTERNAME",
    "user   = $env:USERNAME",
    "dryRun = $($DryRun.IsPresent)",
    "ok     = $($script:Problems.Count -eq 0)",
    '',
    '--- notes ---'
  ) + @($script:Notes) + @('', '--- problems ---') + @($script:Problems)
  # v2.8.15（G-02）：报告整体再过一遍多行脱敏（Note/Problem 可能带入原始块）。
  $flat = @($lines | ForEach-Object { ([string]$_) -split '\r?\n' })
  $safeLines = Redact-YamlText $flat
  [System.IO.File]::WriteAllText($file, (($safeLines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
  Say "报告：$file"
  $zroot = if ($env:DSH_DIAG_DIR) { $env:DSH_DIAG_DIR } else { '<UNC_SHARE>' }
  $hasZ = $false
  try { $hasZ = Test-Path -LiteralPath $zroot } catch { $hasZ = $false }
  if ($hasZ) {
    try {
      $zd = Join-Path $zroot ("repair-team-" + $env:COMPUTERNAME + "-" + (Get-Date).ToString('yyyyMMdd-HHmmss'))
      $null = New-Item -ItemType Directory -Path $zd -Force
      Copy-Item -LiteralPath $file -Destination (Join-Path $zd 'report.txt') -Force
      Say "已复制到共享盘：$zd"
    } catch {
      Say "复制到诊断目录失败（不影响修复）：$($_.Exception.Message)"
    }
  }
}

try {
  Say "repair-team-block.ps1  host=$env:COMPUTERNAME user=$env:USERNAME dryRun=$($DryRun.IsPresent)"
  $script:Saved = Read-SavedConfig
  Say ("存档配置：exists={0} boardUrl='{1}' machine='{2}' tokenLen={3}" -f $script:Saved.exists, $script:Saved.boardUrl, $script:Saved.machine, $script:Saved.token.Length)
  $profiles = Get-Profiles
  foreach ($p in $profiles) { Repair-Profile $p }
  if ($FixDep) { foreach ($p in $profiles) { Repair-Dep $p } }
  Write-Report
  if ($script:Problems.Count -gt 0) {
    Say '有未解决的问题，见上面的 [!] 行；未重启 DSH。'
    exit 1
  }
  if ($Restart) {
    $rst = Join-Path $PSScriptRoot 'restart-dsh-once.ps1'
    if (-not (Test-Path -LiteralPath $rst)) {
      Say '没有 restart-dsh-once.ps1，跳过重启；请手动从开始菜单重开 DSH。'
    } elseif ($DryRun) {
      Say '-DryRun：不重启。'
    } else {
      $pw = (Get-Command pwsh.exe -ErrorAction SilentlyContinue).Source
      if (-not $pw) { $pw = (Get-Process -Id $PID).Path }
      & $pw -NoProfile -ExecutionPolicy Bypass -File $rst
      if ($LASTEXITCODE -ne 0) { Say "重启器返回 $LASTEXITCODE，请手动重开 DSH。" } else {
        Say '已排定：约 2 分钟后 DSH 自动重启（定时任务 DSHBounceNow）。'
      }
    }
  } else {
    Say '下一步：重启 DSH（桌面版关掉重开，或加 -Restart 重跑本脚本）。'
  }
  exit 0
} catch {
  Say "失败：$($_.Exception.Message)"
  Problem $_.Exception.Message
  try { Write-Report } catch { }
  exit 1
}
