$ErrorActionPreference = 'Continue'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$log = Join-Path $env:TEMP ("dsh-rescue-start-$stamp.log")
function L($m) { try { "$(Get-Date -Format 'HH:mm:ss') $m" | Out-File -FilePath $log -Append -Encoding utf8 } catch {} }
# v2.8.12（外审 A P1-A）：绝不能在这里注销自己所属的计划任务 ——
# Task Scheduler 会在 10–20 秒内终止本动作进程，第一次 60s 复查永远到不了，
# restart-guard 也就永远执行不到（2.8.10 的看门狗修复在生产路径上不可达）。
# 清理留给 arm-rescue.ps1 下次 -Force 同名重注册；本进程只做事、不删任务。
L "rescue-v2 start host=$env:COMPUTERNAME user=$env:USERNAME"
$exe = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
$cfgPath = Join-Path $env:USERPROFILE '.dsh\dsh-team\config.json'
$token = ''; $boardUrl = ''; $machineName = ''
try {
  $cfg = Get-Content -LiteralPath $cfgPath -Raw -ErrorAction Stop | ConvertFrom-Json
  $token = [string]$cfg.token; $boardUrl = [string]$cfg.boardUrl; $machineName = [string]$cfg.machine
} catch { L "config unreadable: $($_.Exception.Message)" }
if (-not $boardUrl) { $boardUrl = 'http://127.0.0.1:8965' }
L "board=$boardUrl machine=$machineName tokenLen=$($token.Length)"

function Get-HeartbeatAge {
  if (-not $token) { return $null }
  try {
    $h = @{ 'x-board-token' = $token }
    $b = Invoke-RestMethod -Uri ($boardUrl.TrimEnd('/') + '/api/board') -Headers $h -TimeoutSec 8
    $key = if ($machineName) { $machineName } else { $env:COMPUTERNAME }
    $m = $null
    foreach ($p in $b.machines.PSObject.Properties) {
      if ($p.Name -ieq $key -or $p.Name -ieq $env:COMPUTERNAME) { $m = $p.Value; break }
    }
    if (-not $m) { return 99999 }
    return ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - [int64]$m.last_seen)
  } catch { return $null }
}

# v2.8.10（外审 A P1-1）：重启进度判定改成独立模块 restart-guard.ps1 的**运行态**判断。
# 旧实现只看任务「是否存在」——任务跑完不注销就永久当作在重启，看门狗从此再也不会拉起 DSH。
$guardPath = Join-Path $PSScriptRoot 'restart-guard.ps1'
$guardMissing = $false
if (Test-Path -LiteralPath $guardPath) {
  . $guardPath
} else {
  # v2.8.12（外审 A P2-B）：缺 guard 不能 fail-open —— 重启窗口里照常杀进程会把副机弄成无进程。
  $guardMissing = $true
  L "restart-guard.ps1 missing: $guardPath (fail-closed: treat as restart in progress)"
}
$deadline = (Get-Date).AddSeconds(600)
$started = $false
while ((Get-Date) -lt $deadline) {
  $age = Get-HeartbeatAge
  if ($null -eq $age) {
    $procs = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)
    L "heartbeat unavailable; dsh procs=$($procs.Count)"
    if ($procs.Count -ge 2) { Start-Sleep -Seconds 10; continue }
  } elseif ($age -lt 180) {
    Start-Sleep -Seconds 10
    continue
  } else {
    L "heartbeat stale age=${age}s"
  }
  L "suspected dead — recheck in 60s"
  Start-Sleep -Seconds 60
  $age2 = Get-HeartbeatAge
  if ($null -ne $age2 -and $age2 -lt 180) { L "recovered by itself (age=${age2}s)"; Start-Sleep -Seconds 10; continue }
  $restartGuard = $null
  if ($guardMissing) {
    $restartGuard = [PSCustomObject]@{ InProgress = $true; TaskName = 'restart-guard-missing'; State = 'Unknown'; Reason = 'GuardMissing' }
  } elseif (Get-Command Test-RestartInProgress -ErrorAction SilentlyContinue) {
    $restartGuard = Test-RestartInProgress
  }
  if ($restartGuard -and $restartGuard.InProgress) {
    L ("restart in progress (task={0}, state={1}, reason={2}) - skip kill" -f $restartGuard.TaskName, $restartGuard.State, $restartGuard.Reason)
    Start-Sleep -Seconds 15
    continue
  }
  L "confirmed dead (age=$age2) — restarting DSH"
  Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 4
  if (-not (Test-Path -LiteralPath $exe)) { L "exe missing: $exe"; break }
  for ($i = 1; $i -le 3; $i++) {
    try { Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) | Out-Null; L "start ok attempt $i"; break }
    catch { L ("start failed attempt ${i}: " + $_.Exception.Message); Start-Sleep -Seconds 4 }
  }
  Start-Sleep -Seconds 25
  $age3 = Get-HeartbeatAge
  L "after start: heartbeatAge=$age3 procs=$(@(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue).Count)"
  if ($null -ne $age3 -and $age3 -lt 180) { $started = $true; break }
  Start-Sleep -Seconds 20
}
$diagDir = if ($env:DSH_DIAG_DIR) { $env:DSH_DIAG_DIR } else { '\\fileserver\share\_diag' }
if ($diagDir -and (Test-Path -LiteralPath $diagDir)) { try { Copy-Item $log (Join-Path $diagDir (Split-Path -Leaf $log)) -Force } catch {} }
if ($started) { exit 0 } else { L 'rescue-v2 end: no action needed or not started'; exit 1 }