param([int]$DelaySeconds = 120, [int]$WindowSeconds = 600)
$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$report = Join-Path 'Z:\_diag' ("arm-rescue-$stamp.txt")
function Write-ArmLog($m) { $m | Out-File -FilePath $report -Append -Encoding utf8 }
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