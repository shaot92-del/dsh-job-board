param([int]$DelaySeconds = 120, [int]$WindowSeconds = 600, [int]$VerifySeconds = 20)
$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$report = $null
try {
  $diagDir = if ($env:DSH_DIAG_DIR) { $env:DSH_DIAG_DIR } else { '\\fileserver\share\_diag' }
  if ($diagDir -and (Test-Path -LiteralPath $diagDir)) {
    $report = Join-Path $diagDir ("arm-rescue-$stamp.txt")
  }
} catch { }
if (-not $report) {
  try {
    $tempDir = if ($env:TEMP) { $env:TEMP } else { [System.IO.Path]::GetTempPath() }
    $report = Join-Path $tempDir ("arm-rescue-$stamp.txt")
  } catch { $report = $null }
}
function Write-ArmLog($m) {
  if (-not $report) { return }
  try { $m | Out-File -FilePath $report -Append -Encoding utf8 -ErrorAction Stop } catch { }
}
$helper = Join-Path $PSScriptRoot 'rescue-start-helper.ps1'
Write-ArmLog "arm host=$env:COMPUTERNAME at=$(Get-Date -Format s) helper=$helper helperExists=$(Test-Path $helper)"
$pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
if ($pwshCmd) { $pwsh = $pwshCmd.Source } else { $pwsh = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }
$act = New-ScheduledTaskAction -Execute $pwsh -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $helper + '"')
$pr = New-ScheduledTaskPrincipal -UserId ("$env:USERDOMAIN\" + $env:USERNAME) -LogonType Interactive -RunLevel Limited
$trg = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddSeconds($DelaySeconds))
Register-ScheduledTask -TaskName 'DSHRescueStart' -Action $act -Trigger $trg -Principal $pr -Force | Out-Null
$t = Get-ScheduledTask -TaskName 'DSHRescueStart'
$i = Get-ScheduledTaskInfo -TaskName 'DSHRescueStart'
Write-ArmLog ("registered state=" + $t.State + " nextRun=" + $i.NextRunTime + " action=" + ($t.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }))
Write-ArmLog "armed delay=$DelaySeconds window=$WindowSeconds"
"RESCUE-ARMED delay=$DelaySeconds nextRun=$($i.NextRunTime)"

if ($VerifySeconds -gt 0) {
  Start-Sleep -Seconds $VerifySeconds
  $state = 'unknown'
  $lastResult = 'unknown'
  $nextRun = 'unknown'
  $logPath = 'none'
  $reason = 'dead'
  $verifiedTask = $null
  try {
    $verifiedTask = Get-ScheduledTask -TaskName 'DSHRescueStart' -ErrorAction Stop
  } catch {
    $reason = 'missing'
    Write-ArmLog ("verify missing=" + $_.Exception.Message)
  }
  if ($verifiedTask) {
    $state = [string]$verifiedTask.State
    try {
      $verifiedInfo = Get-ScheduledTaskInfo -TaskName 'DSHRescueStart' -ErrorAction Stop
      $lastResult = [string]$verifiedInfo.LastTaskResult
      $nextRun = [string]$verifiedInfo.NextRunTime
      Write-ArmLog ("verify state=$state lastResult=$lastResult lastRun=$($verifiedInfo.LastRunTime) nextRun=$nextRun")
    } catch {
      Write-ArmLog ("verify info-error=" + $_.Exception.Message)
    }

    $latestLog = $null
    try {
      $tempPath = if ($env:TEMP) { $env:TEMP } else { [System.IO.Path]::GetTempPath() }
      $latestLog = Get-ChildItem -Path (Join-Path $tempPath 'dsh-rescue-start-*.log') -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    } catch {
      Write-ArmLog ("verify log-error=" + $_.Exception.Message)
    }
    $freshLog = $false
    if ($latestLog) {
      $logAgeSeconds = ((Get-Date) - $latestLog.LastWriteTime).TotalSeconds
      $freshLog = $logAgeSeconds -ge 0 -and $logAgeSeconds -le ($VerifySeconds + 5)
      if ($freshLog) { $logPath = $latestLog.FullName }
    }

    $nextRunFuture = $false
    if ($nextRun -ne 'unknown') {
      try { $nextRunFuture = ([datetime]$nextRun) -gt (Get-Date) } catch { }
    }
    if ($state -eq 'Disabled') {
      $reason = 'disabled'
    } elseif ($state -in @('Ready', 'Running') -and
      ($nextRunFuture -or $lastResult -eq '0' -or $lastResult -eq '267011' -or $freshLog)) {
      Write-ArmLog "RESCUE-VERIFIED state=$state lastResult=$lastResult nextRun=$nextRun log=$logPath"
      "RESCUE-VERIFIED state=$state lastResult=$lastResult nextRun=$nextRun log=$logPath"
      exit 0
    }
  }

  Write-ArmLog "RESCUE-UNVERIFIED reason=$reason state=$state lastResult=$lastResult nextRun=$nextRun log=$logPath"
  "RESCUE-UNVERIFIED reason=$reason state=$state lastResult=$lastResult nextRun=$nextRun log=$logPath"
  exit 3
}

Write-ArmLog 'verification skipped'
