param(
  [Parameter(Mandatory=$true)][ValidateSet('gate','prepublishOnly')][string]$Step
)
$ErrorActionPreference = 'Stop'
$repo = '<CANDIDATE>'
$verify = '<PHASE_B_EVIDENCE>\cu04-remediation\verify'
$utf8 = [System.Text.UTF8Encoding]::new($false)

foreach ($name in @('DSH_SKIP_RELEASE_AUDIT','DSH_SKIP_RELEASE_AUDIT_ALLOW','DSH_ALLOW_SHARE_SKIP','DSH_HEAVY_EXEC_TESTS')) {
  [Environment]::SetEnvironmentVariable($name, $null, 'Process')
}
# Do NOT print or log the value of DSH_INTERNAL_IDENTIFIERS.
$env:DSH_INTERNAL_IDENTIFIERS = Get-Content -Raw -LiteralPath '<IDENTIFIER_RULE_REPO>\.internal-identifiers.local.json'
$env:DSH_SHARE_DIR = '<SHARE_TEST_ROOT>'
$env:TEMP = '<TEST_TEMP_ROOT>'
$env:TMP = '<TEST_TEMP_ROOT>'
Set-Location -LiteralPath $repo

$outLog = Join-Path $verify "$Step.stdout.log"
$errLog = Join-Path $verify "$Step.stderr.log"
$metaLog = Join-Path $verify "$Step.meta.json"
foreach ($p in @($outLog,$errLog,$metaLog)) { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force } }

$envCheck = [ordered]@{
  clearedSkipVarsAbsent = -not (@('DSH_SKIP_RELEASE_AUDIT','DSH_SKIP_RELEASE_AUDIT_ALLOW','DSH_ALLOW_SHARE_SKIP','DSH_HEAVY_EXEC_TESTS') | Where-Object { [Environment]::GetEnvironmentVariable($_, 'Process') })
  internalIdentifiersSet = -not [string]::IsNullOrEmpty($env:DSH_INTERNAL_IDENTIFIERS)
  internalIdentifiersLength = if ($env:DSH_INTERNAL_IDENTIFIERS) { $env:DSH_INTERNAL_IDENTIFIERS.Length } else { 0 }
  shareDirSet = ($env:DSH_SHARE_DIR -eq '<SHARE_TEST_ROOT>')
  temp = $env:TEMP
  tmp = $env:TMP
  cwd = (Get-Location).Path
  nodeVersion = (& node --version)
  npmVersion = (& npm --version)
}

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = 'cmd.exe'
$psi.ArgumentList.Add('/d')
$psi.ArgumentList.Add('/s')
$psi.ArgumentList.Add('/c')
$psi.ArgumentList.Add("npm run $Step")
$psi.WorkingDirectory = $repo
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.CreateNoWindow = $true

$startAt = Get-Date
$proc = [System.Diagnostics.Process]::new()
$proc.StartInfo = $psi
$sw = [System.Diagnostics.Stopwatch]::StartNew()
[void]$proc.Start()

$outFs = [System.IO.File]::Open($outLog, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
$errFs = [System.IO.File]::Open($errLog, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
try {
  $outTask = $proc.StandardOutput.BaseStream.CopyToAsync($outFs)
  $errTask = $proc.StandardError.BaseStream.CopyToAsync($errFs)
  $proc.WaitForExit()
  [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($outTask, $errTask))
  $exitCode = $proc.ExitCode
} finally {
  $sw.Stop()
  $endAt = Get-Date
  $outFs.Flush(); $outFs.Close()
  $errFs.Flush(); $errFs.Close()
  $proc.Dispose()
}

function Hash-File([string]$path) {
  $fi = Get-Item -LiteralPath $path
  $h = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  return [ordered]@{ path = $path; exists = $true; bytes = [long]$fi.Length; sha256 = $h }
}

$meta = [ordered]@{
  step = $Step
  command = "cmd.exe /d /s /c `"npm run $Step`""
  workingDirectory = $repo
  freshProcess = $true
  startedAt = $startAt.ToString('o')
  endedAt = $endAt.ToString('o')
  durationMs = [math]::Round($sw.Elapsed.TotalMilliseconds, 1)
  exitCode = $exitCode
  stdout = Hash-File $outLog
  stderr = Hash-File $errLog
  envCheck = $envCheck
}
[IO.File]::WriteAllText($metaLog, ($meta | ConvertTo-Json -Depth 6) + "`n", $utf8)
Write-Output "step=$Step exit=$exitCode durationMs=$($meta.durationMs) stdoutBytes=$($meta.stdout.bytes) stderrBytes=$($meta.stderr.bytes) stdoutSha=$($meta.stdout.sha256) stderrSha=$($meta.stderr.sha256)"