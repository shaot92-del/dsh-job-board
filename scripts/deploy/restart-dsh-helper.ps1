param([string]$ProfileName = '')
$log = Join-Path $env:TEMP 'restart-dsh.log'
"[{0}] start profile={1}" -f (Get-Date -Format 'HH:mm:ss'), $ProfileName | Add-Content $log
Start-Sleep -Seconds 5
$procs = @(Get-Process 'DeepSeek Harness' -ErrorAction SilentlyContinue)
$targetProcs = $procs
$launchArgs = @()
if ($ProfileName) {
  if ($ProfileName -notmatch '^[A-Za-z0-9._-]{1,64}$' -or $ProfileName -eq '.' -or $ProfileName -eq '..') {
    "invalid profile rejected: $ProfileName" | Add-Content $log
    exit 2
  }
  try {
    $cim = @(Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction Stop)
    $matched = @($cim | Where-Object { $_.CommandLine -and ($_.CommandLine -match ('profiles[\\/]' + [regex]::Escape($ProfileName) + '(\b|[\\/"]|$)')) })
    if ($matched.Count -gt 0) {
      $ids = @($matched | ForEach-Object { $_.ProcessId })
      $targetProcs = @($procs | Where-Object { $ids -contains $_.Id })
      $launchArgs = @('--profile', $ProfileName)
    }
  } catch { }
}
$exe = $null
if ($targetProcs.Count -gt 0) { $exe = $targetProcs[0].Path }
if (-not $exe -and $procs.Count -gt 0) { $exe = $procs[0].Path }
if (-not $exe) {
  foreach ($c in @("$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe", "$env:ProgramFiles\DeepSeek Harness\DeepSeek Harness.exe")) {
    if (Test-Path $c) { $exe = $c; break }
  }
}
"exe=$exe procs=$($targetProcs.Count)/$($procs.Count) args=$($launchArgs -join ' ')" | Add-Content $log
$targetProcs | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 8
if ($exe -and (Test-Path $exe)) {
  if ($launchArgs.Count -gt 0) { Start-Process -FilePath $exe -ArgumentList $launchArgs } else { Start-Process -FilePath $exe }
  "relaunched" | Add-Content $log
} else { "NO-EXE" | Add-Content $log }