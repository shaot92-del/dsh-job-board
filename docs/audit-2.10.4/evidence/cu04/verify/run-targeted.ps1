param(
  [Parameter(Mandatory=$true)][string]$Label
)
$ErrorActionPreference = 'Stop'
$repo = '<CANDIDATE>'
$verify = '<PHASE_B_EVIDENCE>\cu04-remediation\verify'
$utf8 = [System.Text.UTF8Encoding]::new($false)

function Snapshot-Proc([string]$phase) {
  $procs = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'")
  $cuProcs = @($procs | Where-Object { $_.CommandLine -and $_.CommandLine -match '--user-data-dir' -and $_.CommandLine -match 'dsh-cu-cdp-' })
  $dDirs = @(Get-ChildItem -LiteralPath '<TEST_TEMP_ROOT>' -Directory -Filter 'dsh-cu-cdp-*' -ErrorAction SilentlyContinue)
  $lDirs = @(Get-ChildItem -LiteralPath '<USER_LOCAL_TEMP>' -Directory -Filter 'dsh-cu-cdp-*' -ErrorAction SilentlyContinue)
  return [ordered]@{
    capturedAt = (Get-Date).ToString('o')
    phase = $phase
    totalMsedgeCount = $procs.Count
    cuCdpMsedgeCount = $cuProcs.Count
    cuCdpMsedgePids = @($cuProcs | ForEach-Object { [int]$_.ProcessId })
    dTempCuCdpDirCount = $dDirs.Count
    dTempCuCdpDirs = @($dDirs | ForEach-Object { $_.Name })
    localTempCuCdpDirCount = $lDirs.Count
    localTempCuCdpDirs = @($lDirs | ForEach-Object { $_.Name })
  }
}

function Hash-File([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) {
    return [ordered]@{ path = $path; exists = $false; bytes = $null; sha256 = $null }
  }
  $fi = Get-Item -LiteralPath $path
  $h = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  return [ordered]@{ path = $path; exists = $true; bytes = [long]$fi.Length; sha256 = $h }
}

$outLog = Join-Path $verify "$Label.stdout.log"
$errLog = Join-Path $verify "$Label.stderr.log"
$metaLog = Join-Path $verify "$Label.meta.json"
$sidecarLog = Join-Path $verify "$Label.sidecar-cdp.json"
$sidecarOut = Join-Path $verify "$Label.sidecar-stdout.log"
$sidecarErr = Join-Path $verify "$Label.sidecar-stderr.log"
$readyFile = Join-Path $verify "$Label.sidecar.ready"
$stopFile = Join-Path $verify "$Label.sidecar.stop"
foreach ($p in @($outLog,$errLog,$metaLog,$sidecarLog,$sidecarOut,$sidecarErr,$readyFile,$stopFile)) {
  if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
}

$env:TEMP = '<TEST_TEMP_ROOT>'
$env:TMP = '<TEST_TEMP_ROOT>'

$pre = Snapshot-Proc "$Label-pre"
[IO.File]::WriteAllText((Join-Path $verify "$Label.pre-snapshot.json"), ($pre | ConvertTo-Json -Depth 6) + "`n", $utf8)

$sidecarProc = Start-Process -FilePath 'pwsh' -ArgumentList @(
  '-NoLogo','-NoProfile','-NonInteractive','-File', (Join-Path $verify 'sidecar-cdp-monitor.ps1'),
  '-StopFile', $stopFile, '-LogPath', $sidecarLog, '-ReadyFile', $readyFile, '-IntervalMs','80'
) -RedirectStandardOutput $sidecarOut -RedirectStandardError $sidecarErr -WindowStyle Hidden -PassThru

$readyDeadline = (Get-Date).AddSeconds(15)
while (-not (Test-Path -LiteralPath $readyFile) -and (Get-Date) -lt $readyDeadline) { Start-Sleep -Milliseconds 50 }
if (-not (Test-Path -LiteralPath $readyFile)) { throw 'sidecar did not become ready' }
$sidecarReadyAt = (Get-Date).ToString('o')

$startAt = Get-Date
$p = Start-Process -FilePath 'node' -ArgumentList @('--test','test/worker/console-update-notice.test.mjs') -WorkingDirectory $repo -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru
$p.WaitForExit()
$endAt = Get-Date
$exitCode = $p.ExitCode
$durationMs = [math]::Round(($endAt - $startAt).TotalMilliseconds, 1)

$extraSleep = 0
if ($durationMs -lt 1500) {
  $wait = 1500 - [int]$durationMs
  Start-Sleep -Milliseconds $wait
  $extraSleep = $wait
}

[IO.File]::WriteAllText($stopFile, "stop`n", $utf8)
if (-not $sidecarProc.WaitForExit(15000)) {
  throw 'sidecar did not exit after stop file'
}
$sidecarExit = $sidecarProc.ExitCode
$sidecarReadyEnd = (Get-Date).ToString('o')

$post = Snapshot-Proc "$Label-post"
[IO.File]::WriteAllText((Join-Path $verify "$Label.post-snapshot.json"), ($post | ConvertTo-Json -Depth 6) + "`n", $utf8)

$meta = [ordered]@{
  label = $Label
  command = 'node --test test/worker/console-update-notice.test.mjs'
  cwd = $repo
  freshProcess = $true
  startedAt = $startAt.ToString('o')
  endedAt = $endAt.ToString('o')
  durationMs = $durationMs
  exitCode = $exitCode
  stdout = Hash-File $outLog
  stderr = Hash-File $errLog
  sidecar = [ordered]@{
    script = 'sidecar-cdp-monitor.ps1'
    intervalMs = 80
    readyAt = $sidecarReadyAt
    stopSentAt = $sidecarReadyEnd
    exitCode = $sidecarExit
    extraMonitorWindowAfterNodeExitMs = $extraSleep
    log = Hash-File $sidecarLog
    stdout = Hash-File $sidecarOut
    stderr = Hash-File $sidecarErr
  }
  nodeVersion = (& node --version)
  preSnapshot = $pre
  postSnapshot = $post
  residueDelta = [ordered]@{
    cuCdpMsedgeBefore = $pre.cuCdpMsedgeCount
    cuCdpMsedgeAfter = $post.cuCdpMsedgeCount
    dTempCuCdpDirsBefore = $pre.dTempCuCdpDirCount
    dTempCuCdpDirsAfter = $post.dTempCuCdpDirCount
    localTempCuCdpDirsBefore = $pre.localTempCuCdpDirCount
    localTempCuCdpDirsAfter = $post.localTempCuCdpDirCount
  }
}
[IO.File]::WriteAllText($metaLog, ($meta | ConvertTo-Json -Depth 8) + "`n", $utf8)
Write-Output "label=$Label exit=$exitCode durationMs=$durationMs stdoutBytes=$($meta.stdout.bytes) stderrBytes=$($meta.stderr.bytes) stdoutSha=$($meta.stdout.sha256) stderrSha=$($meta.stderr.sha256)"
Write-Output "pre: totalMsedge=$($pre.totalMsedgeCount) cuCdp=$($pre.cuCdpMsedgeCount) dTempDirs=$($pre.dTempCuCdpDirCount) localTempDirs=$($pre.localTempCuCdpDirCount)"
Write-Output "post: totalMsedge=$($post.totalMsedgeCount) cuCdp=$($post.cuCdpMsedgeCount) dTempDirs=$($post.dTempCuCdpDirCount) localTempDirs=$($post.localTempCuCdpDirCount)"
Write-Output "sidecarExit=$sidecarExit sidecarBytes=$($meta.sidecar.log.bytes) sidecarSha=$($meta.sidecar.log.sha256)"