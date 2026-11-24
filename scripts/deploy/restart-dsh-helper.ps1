$log = Join-Path $env:TEMP 'restart-dsh.log'
"[{0}] start" -f (Get-Date -Format 'HH:mm:ss') | Add-Content $log
Start-Sleep -Seconds 5
$procs = @(Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue)
$exe = $null
if ($procs.Count -gt 0) { $exe = $procs[0].Path }
if (-not $exe) {
  foreach ($c in @("$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe", "$env:ProgramFiles\DeepSeek Harness\DeepSeek Harness.exe")) {
    if (Test-Path $c) { $exe = $c; break }
  }
}
"exe=$exe procs=$($procs.Count)" | Add-Content $log
$procs | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 8
if ($exe -and (Test-Path $exe)) { Start-Process -FilePath $exe; "relaunched" | Add-Content $log } else { "NO-EXE" | Add-Content $log }