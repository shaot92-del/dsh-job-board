$ErrorActionPreference = 'Stop'
$src = Join-Path $PSScriptRoot 'restart-dsh-helper.ps1'
if (-not (Test-Path $src)) { throw "helper missing: $src" }
$helper = Join-Path $env:USERPROFILE 'Documents\restart-dsh-helper.ps1'
$srcHash = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash
Copy-Item $src $helper -Force
# v2.8.12（外审 A P3-5）：复制到 Documents 的 helper 必须与仓库副本逐字节一致，
# 否则计划任务会跑一份被截断/污染的脚本（之前从未校验副本）。
$dstHash = (Get-FileHash -LiteralPath $helper -Algorithm SHA256).Hash
if ($srcHash -ne $dstHash) { throw "helper copy mismatch: $helper" }
$pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
if ($pwshCmd) { $pwsh = $pwshCmd.Source } else { $pwsh = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }
$act = New-ScheduledTaskAction -Execute $pwsh -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $helper + '"')
$pr = New-ScheduledTaskPrincipal -UserId ("$env:USERDOMAIN\" + $env:USERNAME) -LogonType Interactive -RunLevel Limited
$trg = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(2))
Register-ScheduledTask -TaskName 'DSHBounceNow' -Action $act -Trigger $trg -Principal $pr -Force | Out-Null
# v2.8.7（外审 F-10）：不再立即 Start。旧写法「立即启动 + 2 分钟后触发器」= DSH 被重启两次；
# 现在只保留 2 分钟后的触发器（与文案「约 2 分钟后」一致）。
"BOUNCE-SCHEDULED machine=$env:COMPUTERNAME user=$env:USERNAME"