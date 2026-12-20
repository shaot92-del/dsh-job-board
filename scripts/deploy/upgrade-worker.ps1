# upgrade-worker.ps1 —— 副机一键升级（使用 PowerShell 7 执行）
#
# 做五件事（每步可回滚）：
#   1. 找到本机装了 dsh-job-board 的 profile，读当前版本与 team 块配置
#   2. 检查 / 补 `machine` 名（副机必须写成自己的名字，否则看板上会显示成 host）
#   3. 装新包（旧目录备份成 .bak-<时间戳>）
#   4. 只插入缺失的 agent 配置键（不动其它行；改前备份 cordis.patch.yml）
#   5. 问你要不要立刻重启 DSH；重启后自动复查版本并弹窗告诉你结果
#
# 用法（所有来源均强制 SHA256 校验，需提供 -ExpectedSha256 <64位hex>、$env:DSH_PKG_SHA256 或同目录 <包名>.sha256）：
#   pwsh -File scripts/deploy/upgrade-worker.ps1                                                # 交互式（自动读取同目录 <包名>.sha256 或 $env:DSH_PKG_SHA256）
#   pwsh -File scripts/deploy/upgrade-worker.ps1 -Yes -ExpectedSha256 <64位hex>                  # 不问，装完用定时任务自动重启
#   pwsh -File scripts/deploy/upgrade-worker.ps1 -NoRestart -ExpectedSha256 <64位hex>            # 装完不重启
#   pwsh -File scripts/deploy/upgrade-worker.ps1 -MachineName worker-1 -ExpectedSha256 <64位hex> # 指定机器名

param(
  [string]$ProfileDir = '',
  [string]$Tarball = '',
  [string]$ExpectedSha256 = '',
  [string]$CwdRoot = '',
  [string]$MachineName = '',
  [string]$Preset = 'standard',
  [string]$GoalPrefix = '只回答',
  [ValidateSet('confirm', 'auto')][string]$Approval = 'confirm',
  [int]$BudgetPerDay = 20,
  [switch]$Yes,
  [switch]$NoRestart,
  [switch]$Restart,
  [switch]$ForceRestart,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$HERE = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $Tarball) {
  # v2.8.0：以前这里硬编码 wfcj-dsh-job-board-2.7.14.tgz —— 目录里放了新包也永远装旧版
  # （就是交接里反复踩的「版本化文件名按基名整体替换」坑）。现在默认取本目录里版本号最大的包。
  $cands = @(Get-ChildItem -LiteralPath $HERE -ErrorAction SilentlyContinue | Where-Object { -not $_.PSIsContainer -and $_.Name -match '^wfcj-dsh-job-board-\d+\.\d+\.\d+\.(tgz|zip)$' })
  if (-not $cands) { Write-Host "找不到安装包（wfcj-dsh-job-board-<x.y.z>.tgz / .zip）：$HERE" -ForegroundColor Red; exit 1 }
  $pick = $cands | Sort-Object { [version]([regex]::Match($_.Name, '(\d+\.\d+\.\d+)').Groups[1].Value) } -Descending | Select-Object -First 1
  $Tarball = $pick.FullName
  Write-Host ("      自动选择最新包：" + [IO.Path]::GetFileName($Tarball)) -ForegroundColor DarkGray
}
if (-not (Test-Path -LiteralPath $Tarball)) {
  $zip = [IO.Path]::ChangeExtension($Tarball, '.zip')
  if (Test-Path -LiteralPath $zip) { $Tarball = $zip } else { Write-Host "找不到安装包：$Tarball" -ForegroundColor Red; exit 1 }
}
$installer = Join-Path $HERE 'install-agent-worker.ps1'
if (-not (Test-Path -LiteralPath $installer)) { Write-Host "找不到 install-agent-worker.ps1（应与本文件同目录）" -ForegroundColor Red; exit 1 }

function Line($c = '-') { Write-Host ('-' * 68) -ForegroundColor DarkGray }
function Step($n, $t) { Line; Write-Host ("[$n/5] " + $t) -ForegroundColor Cyan }
function Info($m) { Write-Host ("      " + $m) -ForegroundColor Gray }
function Ok($m) { Write-Host ("      OK  " + $m) -ForegroundColor Green }
function Warn($m) { Write-Host ("      !   " + $m) -ForegroundColor Yellow }
function Die($m) { Write-Host ("ERROR: " + $m) -ForegroundColor Red; exit 1 }
function Ask($q, $defaultYes = $true) {
  if ($Yes) { return $true }
  $hint = if ($defaultYes) { '[Y/n]' } else { '[y/N]' }
  $ans = Read-Host ("      " + $q + ' ' + $hint)
  if ([string]::IsNullOrWhiteSpace($ans)) { return $defaultYes }
  return ($ans -match '^(y|yes|是|好|确认)$')
}

Line
Write-Host '  dsh-job-board 副机升级' -ForegroundColor White
Info ("主机名：" + $env:COMPUTERNAME)
Info ("安装包：" + $Tarball)
Info ("执行者：" + $env:USERNAME)

# ── 1. 找 profile、读现状 ────────────────────────────────────────────────────
Step 1 '定位 profile 与当前版本'
$hits = @()
if ($ProfileDir) {
  if (-not (Test-Path -LiteralPath $ProfileDir)) { Die "profile 目录不存在：$ProfileDir" }
  $hits = @(Get-Item -LiteralPath $ProfileDir)
} else {
  $homeDir = if ($env:USERPROFILE) { $env:USERPROFILE } elseif ($env:HOME) { $env:HOME } else { '' }
  if (-not $homeDir) { Die '无法确定用户主目录（USERPROFILE/HOME 为空），请用 -ProfileDir 指定 profile 目录' }
  $root = [IO.Path]::Combine($homeDir, '.dsh', 'profiles')
  if (-not (Test-Path -LiteralPath $root)) { Die "找不到 $root" }
  $hits = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object {
      $pj = [IO.Path]::Combine($_.FullName, 'node_modules', '@wfcj', 'dsh-job-board', 'package.json')
      $cp = [IO.Path]::Combine($_.FullName, 'cordis.patch.yml')
      (Test-Path -LiteralPath $pj) -or ((Test-Path -LiteralPath $cp) -and (Select-String -LiteralPath $cp -Pattern 'dsh-job-board' -Quiet))
    })
}
if ($hits.Count -eq 0) { Die "没找到装了 dsh-job-board 的 profile，请用 -ProfileDir 指定" }
if ($hits.Count -gt 1) { Die ("找到多个 profile：" + (($hits | ForEach-Object { $_.Name }) -join ', ') + "，请用 -ProfileDir 指定一个") }
$ProfileDir = $hits[0].FullName
Ok ("profile：" + $ProfileDir)

$patchPath = [IO.Path]::Combine($ProfileDir, 'cordis.patch.yml')
if (-not (Test-Path -LiteralPath $patchPath)) { Die "找不到 $patchPath" }
$instPkg = [IO.Path]::Combine($ProfileDir, 'node_modules', '@wfcj', 'dsh-job-board', 'package.json')
$before = if (Test-Path -LiteralPath $instPkg) { (Get-Content -LiteralPath $instPkg -Raw | ConvertFrom-Json).version } else { '(未安装)' }
$wantVer = ''
if ($Tarball -like '*.tgz') {
  # 从 .tgz 包里读 package.json 版本
  $tmpBase = if ($env:TEMP) { $env:TEMP } elseif ($env:TMP) { $env:TMP } else { [IO.Path]::GetTempPath() }
  $tmpRead = [IO.Path]::Combine($tmpBase, ('jb-read-' + [guid]::NewGuid().ToString('N').Substring(0, 8)))
  New-Item -ItemType Directory -Force -Path $tmpRead | Out-Null
  try {
    & tar -xzf $Tarball -C $tmpRead package/package.json 2>$null
    if ($LASTEXITCODE -eq 0) {
      $pj = [IO.Path]::Combine($tmpRead, 'package', 'package.json')
      if (Test-Path -LiteralPath $pj) { $wantVer = (Get-Content -LiteralPath $pj -Raw | ConvertFrom-Json).version }
    }
  } catch { }
  try { [IO.Directory]::Delete($tmpRead, $true) } catch { }
} elseif ($Tarball -like '*.zip') {
  # 从 .zip 包里读 package/package.json 或 package.json 版本
  try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction SilentlyContinue
    $zf = [System.IO.Compression.ZipFile]::OpenRead($Tarball)
    try {
      $ent = $zf.Entries | Where-Object { $_.FullName -eq 'package/package.json' -or $_.FullName -eq 'package.json' } | Select-Object -First 1
      if ($ent) {
        $sr = New-Object System.IO.StreamReader($ent.Open())
        try { $wantVer = ($sr.ReadToEnd() | ConvertFrom-Json).version } finally { $sr.Dispose() }
      }
    } finally { $zf.Dispose() }
  } catch { }
}
if (-not $wantVer) {
  $fnm = [regex]::Match([IO.Path]::GetFileName($Tarball), '(\d+\.\d+\.\d+)')
  if ($fnm.Success) { $wantVer = $fnm.Groups[1].Value }
}
$wantVerKnown = [bool]$wantVer
if (-not $wantVerKnown) { $wantVer = '(未知)' }
Info ("当前版本：" + $before + "   目标版本：" + $wantVer)

# 运行中的 DSH 版本（能找到端口就看一眼）
$runVer = ''
try {
  $ports = @(Get-NetTCPConnection -State Listen -ErrorAction Stop |
      Where-Object OwningProcess -in (Get-Process 'DeepSeek Harness' -ErrorAction Stop).Id |
      Where-Object LocalPort -gt 1000 | Sort-Object LocalPort)
  if ($ports.Count -gt 0) {
    $p = $ports[0].LocalPort
    $d = Invoke-RestMethod ("http://127.0.0.1:$p/api/board/ui/doctor") -TimeoutSec 5
    $runVer = "$($d.version)（机器名 $($d.machine)，角色 $($d.role)，端口 $p）"
    Info ("运行中 DSH：" + $runVer)
  } else { Info '运行中 DSH：未检测到' }
} catch { Info '运行中 DSH：未检测到（可能没开）' }

# ── 2. 检查 machine 名 ──────────────────────────────────────────────────────
Step 2 '检查 team 块的 machine 名'
$lines = @(Get-Content -LiteralPath $patchPath)
$teamIdx = -1
for ($i = 0; $i -lt $lines.Count; $i++) {
  # v2.8.0：容忍引号与行尾注释（- id: "team"  # 作业板）
  if ($lines[$i] -match '^\s*-\s*id:\s*[''"]?team[''"]?\s*(#.*)?$') { $teamIdx = $i; break }
}
$teamMissing = $teamIdx -lt 0
if ($teamMissing) {
  # 换包是主目标，team 块缺失不该把它一起挡死（旧版这里直接 Die，worker-1 就卡在这一步）。
  Warn "没有找到 `- id: team` 行：$patchPath"
  $ids = @($lines | Where-Object { $_ -match '^\s*-\s*id:\s*\S+' } | ForEach-Object { ($_ -replace '^\s*-\s*id:\s*', '').Trim() })
  if ($ids.Count) { Warn ('该文件现有的 id：' + ($ids -join ', ')) }
  else { Warn '该文件里一个 - id: 行都没有（可能是空文件或被覆盖过）' }
  Warn '→ 跳过 machine 名检查，继续安装包。装完若要跑 worker，请先修 team 块（README-升级.md「team 块缺失」）。'
  $endIdx = -1
  $block = @()
} else {
  $endIdx = $lines.Count - 1
  for ($j = $teamIdx + 1; $j -lt $lines.Count; $j++) { if ($lines[$j] -match '^- ') { $endIdx = $j - 1; break } }
  $block = @($lines[$teamIdx..$endIdx])
}

$machineIdx = -1
for ($k = 0; $k -lt $block.Count; $k++) { if ($block[$k] -match '^\s+machine:\s*(.*)$') { $machineIdx = $k; break } }
$curMachine = if ($machineIdx -ge 0) { ($block[$machineIdx] -replace '^\s*machine:\s*', '').Trim().Trim("'", '"') } else { '' }

$hostName = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } elseif ($env:HOSTNAME) { $env:HOSTNAME } else { 'host' }
$suggest = if ($MachineName) { $MachineName } else { ($hostName -split '\.')[0].ToLower() }
if ($suggest -match "[\r\n]") { Die 'machine 名不能包含换行符' }
$suggestYaml = "'" + $suggest.Replace("'", "''") + "'"
if (-not $teamMissing -and -not $curMachine) {
  Warn 'machine 是空的（会按 hostname 猜，看板上可能显示成 host）'
  if (-not $DryRun) {
    if (Ask ("把 machine 写成 " + $suggestYaml + " ?") ) {
      if ($machineIdx -ge 0) {
        # 已有 machine 行但值为空 → 原地替换（用字面拼接防 $ 展开与换行注入）
        $mPrefix = [regex]::Match($block[$machineIdx], '^(\s*machine:\s*)').Groups[1].Value
        $block[$machineIdx] = $mPrefix + $suggestYaml
        Ok ("machine 已就地改为 " + $suggestYaml)
      } else {
        $cfgIdx = -1
        for ($k = 0; $k -lt $block.Count; $k++) { if ($block[$k] -match '^(\s+)config:\s*$') { $cfgIdx = $k; break } }
        if ($cfgIdx -lt 0) { Warn 'team 块里没有 config: 行，跳过 machine 写入（请手工补）' }
        else {
          $cfgIndent = ([regex]::Match($block[$cfgIdx], '^(\s+)config:')).Groups[1].Value
          $block = @($block[0..$cfgIdx]) + @($cfgIndent + '  machine: ' + $suggestYaml) + @($block[($cfgIdx + 1)..($block.Count - 1)])
          $machineIdx = $cfgIdx + 1
          Ok ("已在 config 下插入 machine: " + $suggestYaml)
        }
      }
      $curMachine = $suggest
    } else { Warn '保持空值（后续 agent 任务仍可能因 machine 不符被拦）' }
  }
} elseif ($curMachine -eq 'host') {
  Warn "machine 当前是 'host' —— 如果这台是副机，应该改成自己的名字"
  if (-not $DryRun) {
    if (Ask ("改成 " + $suggestYaml + " ?") ) {
      $mPrefix = [regex]::Match($block[$machineIdx], '^(\s*machine:\s*)').Groups[1].Value
      $block[$machineIdx] = $mPrefix + $suggestYaml
      $curMachine = $suggest
      Ok ("machine 已改为 " + $suggestYaml)
    }
  }
} elseif (-not $teamMissing) {
  Ok ("machine = '" + $curMachine + "'")
}

if (-not $teamMissing -and (($block -join "`n") -ne ($lines[$teamIdx..$endIdx] -join "`n"))) {
  if ($DryRun) { Info '[dry] machine 改动不会写入' }
  else {
    $stamp0 = Get-Date -Format 'yyyyMMdd-HHmmss'
    Copy-Item -LiteralPath $patchPath -Destination ("$patchPath.bak-machine-$stamp0") -Force
    $out = @()
    if ($teamIdx -gt 0) { $out += $lines[0..($teamIdx - 1)] }
    $out += $block
    if ($endIdx -lt $lines.Count - 1) { $out += $lines[($endIdx + 1)..($lines.Count - 1)] }
    [IO.File]::WriteAllText($patchPath, (($out -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    Ok ("已写回 machine（备份 cordis.patch.yml.bak-machine-$stamp0）")
  }
}

# ── 3. 装包 ────────────────────────────────────────────────────────────────
# 找 DSH 可执行文件（当前进程 → 常见安装位置 → 开始菜单快捷方式）
function Resolve-DshExe {
  $proc = Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($proc -and $proc.Path -and (Test-Path -LiteralPath $proc.Path)) { return $proc.Path }
  $cands = @()
  if ($env:LOCALAPPDATA) { $cands += [IO.Path]::Combine($env:LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe') }
  if ($env:ProgramFiles) { $cands += [IO.Path]::Combine($env:ProgramFiles, 'DeepSeek Harness', 'DeepSeek Harness.exe') }
  if ($env:APPDATA) { $cands += [IO.Path]::Combine($env:APPDATA, 'DeepSeek Harness', 'DeepSeek Harness.exe') }
  foreach ($c in $cands) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  try {
    $sh = New-Object -ComObject WScript.Shell
    $dir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    foreach ($l in @(Get-ChildItem -LiteralPath $dir -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'DeepSeek|Harness' })) {
      $tp = $sh.CreateShortcut($l.FullName).TargetPath
      if ($tp -and (Test-Path -LiteralPath $tp)) { return $tp }
    }
  } catch { }
  return ''
}
Step 3 ("安装 " + $wantVer + "（当前 " + $before + "）")
if (-not (Ask '开始装包？')) { Info '已取消'; exit 0 }
$instArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer, '-ProfileDir', $ProfileDir, '-Tarball', $Tarball, '-Preset', $Preset, '-GoalPrefix', $GoalPrefix, '-Approval', $Approval, '-BudgetPerDay', "$BudgetPerDay", '-SkipConfig')
if (-not $ExpectedSha256 -and $env:DSH_PKG_SHA256) {
  $ExpectedSha256 = $env:DSH_PKG_SHA256.Trim()
}
if (-not $ExpectedSha256 -and $Tarball -and (Test-Path -LiteralPath "$Tarball.sha256")) {
  $rawSha = [IO.File]::ReadAllText("$Tarball.sha256").Trim()
  $mSha = [regex]::Match($rawSha, '(?i)^([0-9a-f]{64})(?:\s|$)')
  if (-not $mSha.Success) { Die "sidecar SHA256 格式非法：$Tarball.sha256" }
  $ExpectedSha256 = $mSha.Groups[1].Value.ToLowerInvariant()
}
if (-not $ExpectedSha256) {
  Die '升级校验失败：缺少 SHA256（任何来源均须提供 -ExpectedSha256、环境变量 DSH_PKG_SHA256 或同目录 <包名>.sha256 sidecar）'
}
$instArgs += @('-ExpectedSha256', $ExpectedSha256)
if ($CwdRoot) { $instArgs += @('-CwdRoot', $CwdRoot) }
if ($DryRun) { $instArgs += '-DryRun' }
# v2.7.3: 装包走原子切换，由安装脚本代停 DSH（步骤 5 负责重启）
# v2.8.0 热修：-DryRun 绝不能停 DSH（2026-11-24 两次把自己干崩就是这条 -
# 干跑时 installer 先执行 -StopDsh 再判 DryRun，结果杀掉正在用的 DSH）。
if (-not $DryRun) { $instArgs += '-StopDsh' }
$pw = Get-Command pwsh -ErrorAction SilentlyContinue
if (-not $pw) { $pw = Get-Command powershell -ErrorAction SilentlyContinue }
if (-not $pw) { Die '找不到 pwsh / powershell' }
& $pw.Source @instArgs
if ($LASTEXITCODE -ne 0) {
  Warn '装包失败（安装脚本已回滚到旧目录）。'
  $exeNow = Resolve-DshExe
  if ($exeNow -and -not (Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue)) {
    Warn ("DSH 已被本次安装停掉，正在帮你重新拉起：{0}" -f $exeNow)
    Start-Process -LiteralPath $exeNow | Out-Null
  }
  Die "装包失败（exit=$LASTEXITCODE）；旧目录备份在 <安装目录>.bak-* ，可手工还原"
}
$verFile = [IO.Path]::Combine($ProfileDir, 'node_modules', '@wfcj', 'dsh-job-board', 'package.json')
$instNow = if (Test-Path -LiteralPath $verFile) { (Get-Content -LiteralPath $verFile -Raw | ConvertFrom-Json).version } else { '' }
# v2.8.0 热修：-DryRun 根本不写盘，别拿「磁盘版本」判失败（干跑就该 exit 0）
# 若无法确定期望版本则仅告警；若确定版本不符且已停 DSH，退出前必须把 DSH 拉起，防止副机离线。
if (-not $DryRun) {
  if (-not $wantVerKnown) {
    Warn ("无法预先解析包内目标版本，跳过版本一致性断言（磁盘当前版本：$instNow）")
  } elseif ($instNow -ne $wantVer) {
    $exeNow = Resolve-DshExe
    if ($exeNow -and -not (Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue)) {
      Warn ("装完版本不符，正在帮你重新拉起 DSH：{0}" -f $exeNow)
      Start-Process -LiteralPath $exeNow | Out-Null
    }
    Die ("装完版本不符：磁盘 $instNow / 期望 $wantVer（安装脚本应已回滚，检查 .bak-*）")
  }
}

# ── 4. 补配置 ──────────────────────────────────────────────────────────────
Step 4 '补齐 agent 配置（只插入缺失键）'
$cfgArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer, '-ProfileDir', $ProfileDir, '-SkipPackage', '-Preset', $Preset, '-GoalPrefix', $GoalPrefix, '-Approval', $Approval, '-BudgetPerDay', "$BudgetPerDay")
if ($CwdRoot) { $cfgArgs += @('-CwdRoot', $CwdRoot) }
if ($DryRun) { $cfgArgs += '-DryRun' }
& $pw.Source @cfgArgs
if ($LASTEXITCODE -ne 0) {
  Warn '改配置失败（配置文件已保留备份 cordis.patch.yml.bak-agent-*）。'
  $exeNow = Resolve-DshExe
  if ($exeNow -and -not (Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue)) {
    Warn ("DSH 当前是停着的，先帮你拉起来：{0}" -f $exeNow)
    Start-Process -LiteralPath $exeNow | Out-Null
  }
  Die "改配置失败（exit=$LASTEXITCODE）；备份在同目录 cordis.patch.yml.bak-agent-*"
}

$instVer = if (Test-Path -LiteralPath $instPkg) { (Get-Content -LiteralPath $instPkg -Raw | ConvertFrom-Json).version } else { '(未安装)' }
Line
if ($DryRun) { Write-Host ("  [dry] 未写盘（仍是 $before；预计会到 $wantVer）") -ForegroundColor DarkGray }
else { Write-Host ("  装好了：$before -> $instVer") -ForegroundColor Green }
Info ("profile：$ProfileDir")
Info ("备份：<安装目录>.bak-* 与 cordis.patch.yml.bak-agent-*")

# ── 5. 重启 ────────────────────────────────────────────────────────────────
Step 5 '重启 DSH 让新代码与配置生效'
# v2.8.0 热修：-DryRun 永不重启（2026-11-24 两次自伤事故）。
if ($DryRun) { Info '[dry] 跳过重启（-DryRun 永不重启 DSH）。'; exit 0 }
if ($NoRestart) { Info '按 -NoRestart 跳过。之后自己重启 DSH 即可。'; exit 0 }

# 目标 profile 必须就是当前正在跑的那个，否则拒绝杀进程（防止误伤正在用的 DSH）
$runProfile = ''
try {
  $hostProc = Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction Stop |
    Where-Object { $_.CommandLine -match 'profiles[\\/]' } | Select-Object -First 1
  if ($hostProc -and $hostProc.CommandLine -match 'profiles[\\/]([^\\/"]+)') { $runProfile = $Matches[1] }
} catch { }
$wantProfile = Split-Path -Leaf (Resolve-Path -LiteralPath $ProfileDir).Path
if ($runProfile -and $wantProfile -and ($runProfile -ne $wantProfile) -and -not $ForceRestart) {
  Warn ("拒绝重启：当前运行的是 profile '$runProfile'，本次升级的是 '$wantProfile'。")
  Warn '装完请手动重启那台机器上的 DSH；确实要重启请加 -ForceRestart。'
  exit 1
}

# v2.8.0 热修（恢复 2.6.x 的一键体验）：用「计划任务」重启器，而不是把 helper 作为
# 本进程的子进程。2.6.x 的 prep-upgrade-262x 一直这么做，实测稳定：
#   restart-dsh-once.ps1   注册 DSHBounceNow（Interactive/Limited）并立即启动
#   restart-dsh-helper.ps1 sleep 5 → 杀 DSH → sleep 8 → Start-Process exe
# 计划任务是独立进程，不随 DSH 一起被杀，所以「杀进程成功、拉起失败」不会再发生。
$restarter = $null
foreach ($c in @(
    (Join-Path $HERE 'restart-dsh-once.ps1'),
    (Join-Path (Split-Path -Parent $HERE) 'restart-dsh-once.ps1'))) {
  if ($c -and (Test-Path -LiteralPath $c)) { $restarter = $c; break }
}
if ($restarter) {
  Info ('用定时任务重启器：' + $restarter)
  & $pw.Source -NoProfile -ExecutionPolicy Bypass -File $restarter
  if ($LASTEXITCODE -ne 0) {
    Warn '重启器返回非零 —— 请从开始菜单手动启动 DSH（或运行 scripts\worker-patches\start-dsh-now.cmd）。'
    exit 1
  }
  Write-Host ''
  Write-Host '      已排定：约 2 分钟后 DSH 自动重启（定时任务 DSHBounceNow）' -ForegroundColor Yellow
  Write-Host '      重启后重开面板，确认 plugin 版本与实例号；无需手动启动。' -ForegroundColor Yellow
  Write-Host ''
  exit 0
}

# 没有定时任务重启器：绝不在这里用内联 helper 兜底 —— 若本进程在 DSH 进程树里，
# helper 会随 DSH 一起被杀（2.7.24 事故机制）。直接提示用手动启动器。
Warn '没找到 restart-dsh-once.ps1（计划任务重启器）。'
Warn '请从开始菜单手动启动 DSH（或运行 scripts\worker-patches\start-dsh-now.cmd）；或把 restart-dsh-once.ps1 / restart-dsh-helper.ps1 放到本目录后重跑。'
exit 1
