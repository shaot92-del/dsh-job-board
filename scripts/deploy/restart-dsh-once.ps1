$ErrorActionPreference = 'Stop'
$src = Join-Path $PSScriptRoot 'restart-dsh-helper.ps1'
if (-not (Test-Path $src)) { throw "helper missing: $src" }
$helper = Join-Path $env:USERPROFILE 'Documents\restart-dsh-helper.ps1'
Copy-Item $src $helper -Force
$pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
if ($pwshCmd) { $pwsh = $pwshCmd.Source } else { $pwsh = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }
$act = New-ScheduledTaskAction -Execute $pwsh -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $helper + '"')
$pr = New-ScheduledTaskPrincipal -UserId ("$env:USERDOMAIN\" + $env:USERNAME) -LogonType Interactive -RunLevel Limited
$trg = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(2))
Register-ScheduledTask -TaskName 'DSHBounceNow' -Action $act -Trigger $trg -Principal $pr -Force | Out-Null
Start-ScheduledTask -TaskName 'DSHBounceNow'
"BOUNCE-SCHEDULED machine=$env:COMPUTERNAME user=$env:USERNAME"