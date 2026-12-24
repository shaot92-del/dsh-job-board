param(
  [Parameter(Mandatory=$true)][string]$StopFile,
  [Parameter(Mandatory=$true)][string]$LogPath,
  [Parameter(Mandatory=$true)][string]$ReadyFile,
  [int]$IntervalMs = 80
)
$ErrorActionPreference = 'Continue'
$utf8 = [System.Text.UTF8Encoding]::new($false)
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$startedAt = (Get-Date).ToString('o')

$events = [System.Collections.Generic.List[object]]::new()
$seen = @{}
$dirs = @{}            # userDataDir -> state object
$pollDurations = [System.Collections.Generic.List[double]]::new()
$pollCount = 0
$errors = 0

[IO.File]::WriteAllText($ReadyFile, "ready $startedAt`n", $utf8)

function Add-Event([hashtable]$obj) {
  $obj['at'] = (Get-Date).ToString('o')
  $obj['elapsedMs'] = [math]::Round($sw.Elapsed.TotalMilliseconds, 1)
  $script:events.Add([pscustomobject]$obj)
}

function Probe-Cdp([string]$dir) {
  $state = $script:dirs[$dir]
  if ($null -eq $state) {
    $state = [ordered]@{
      userDataDir = $dir
      basename = Split-Path -Leaf $dir
      firstDirAliveAt = (Get-Date).ToString('o')
      dirAliveFirstSeen = $true
      dirAliveLastSeen = $null
      dirGoneDetectedAt = $null
      devToolsActivePortSeen = $false
      devToolsActivePortFirstSeenAt = $null
      devToolsActivePortContentLength = 0
      devToolsActivePortPort = $null
      cdpHttpAttempts = 0
      cdpHttpReachable = $false
      cdpHttpStatus = $null
      cdpHttpFirstReachableAt = $null
      cdpHttpError = $null
    }
    $script:dirs[$dir] = $state
  }
  if (-not (Test-Path -LiteralPath $dir)) {
    if ($state.dirAliveFirstSeen -and -not $state.dirGoneDetectedAt) {
      $state.dirGoneDetectedAt = (Get-Date).ToString('o')
    }
    return
  }
  $state.dirAliveLastSeen = (Get-Date).ToString('o')
  $pf = Join-Path $dir 'DevToolsActivePort'
  if (Test-Path -LiteralPath $pf) {
    $text = $null
    try { $text = [IO.File]::ReadAllText($pf) } catch { $text = $null }
    if ($null -ne $text) {
      $lines = @($text -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
      if ($lines.Count -ge 2) {
        if (-not $state.devToolsActivePortSeen) {
          $state.devToolsActivePortSeen = $true
          $state.devToolsActivePortFirstSeenAt = (Get-Date).ToString('o')
        }
        $state.devToolsActivePortContentLength = $text.Length
        $portNum = 0
        if ([int]::TryParse($lines[0], [ref]$portNum) -and $portNum -ge 1 -and $portNum -le 65535) {
          $state.devToolsActivePortPort = $portNum
          if (-not $state.cdpHttpReachable -and $state.cdpHttpAttempts -lt 5) {
            $state.cdpHttpAttempts++
            try {
              $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$portNum/json/version")
              $req.Method = 'GET'
              $req.Timeout = 500
              $req.ReadWriteTimeout = 500
              $req.Proxy = $null
              $resp = $req.GetResponse()
              try {
                $state.cdpHttpStatus = [int]$resp.StatusCode
                if ([int]$resp.StatusCode -eq 200) {
                  $state.cdpHttpReachable = $true
                  $state.cdpHttpFirstReachableAt = (Get-Date).ToString('o')
                }
              } finally { $resp.Close() }
            } catch {
              $msg = $_.Exception.Message
              if ($msg.Length -gt 160) { $msg = $msg.Substring(0, 160) }
              $state.cdpHttpError = $msg
            }
          }
        }
      }
    }
  }
}

try {
  while (-not (Test-Path -LiteralPath $StopFile)) {
    $iterSw = [System.Diagnostics.Stopwatch]::StartNew()
    $pollCount++
    try {
      $procs = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction Stop)
      foreach ($p in $procs) {
        $cmd = [string]$p.CommandLine
        if ([string]::IsNullOrEmpty($cmd)) { continue }
        if ($cmd -notmatch 'dsh-cu-cdp-') { continue }
        $m = [regex]::Match($cmd, '--user-data-dir=(?:"([^"]+)"|([^\s]+))')
        $udd = $null
        if ($m.Success) {
          if ($m.Groups[1].Success) { $udd = $m.Groups[1].Value } else { $udd = $m.Groups[2].Value }
        }
        $typeM = [regex]::Match($cmd, '--type=([^\s]+)')
        $procType = if ($typeM.Success) { $typeM.Groups[1].Value } else { 'browser-root' }
        $isHeadless = ($cmd -match '--headless=new')
        $isPort0 = ($cmd -match '--remote-debugging-port=0')
        $pidInt = [int]$p.ProcessId
        $key = "$pidInt|$udd"
        if (-not $seen.ContainsKey($key)) {
          $seen[$key] = $true
          $basename = if ($udd) { Split-Path -Leaf $udd } else { $null }
          Add-Event ([ordered]@{
            event = 'msedge-match'
            pid = $pidInt
            ppid = [int]$p.ParentProcessId
            processType = $procType
            isHeadlessNew = $isHeadless
            hasRemoteDebuggingPort0 = $isPort0
            userDataDir = $udd
            userDataDirBasename = $basename
          })
        }
        if ($udd -and $isHeadless -and $isPort0 -and -not $typeM.Success) {
          Probe-Cdp $udd
        }
      }
      # also probe any previously discovered dir until it disappears
      foreach ($d in @($dirs.Keys)) {
        if (-not $dirs[$d].dirGoneDetectedAt) { Probe-Cdp $d }
      }
    } catch {
      $errors++
    }
    $iterSw.Stop()
    $pollDurations.Add($iterSw.Elapsed.TotalMilliseconds)
    $inline = [math]::Round($sw.Elapsed.TotalMilliseconds, 1)
    $sleepMs = [math]::Max(0, $IntervalMs - [int]$iterSw.ElapsedMilliseconds)
    if ($sleepMs -gt 0) { Start-Sleep -Milliseconds $sleepMs }
  }
} finally {
  $endedAt = (Get-Date).ToString('o')
  $sorted = @($pollDurations | Sort-Object)
  $median = if ($sorted.Count -gt 0) { [math]::Round($sorted[[int][math]::Floor($sorted.Count / 2)], 1) } else { $null }
  $max = if ($sorted.Count -gt 0) { [math]::Round($sorted[-1], 1) } else { $null }
  $dirList = @($dirs.Values | ForEach-Object { $_ })
  $summary = [ordered]@{
    startedAt = $startedAt
    endedAt = $endedAt
    wallMs = [math]::Round($sw.Elapsed.TotalMilliseconds, 1)
    configuredIntervalMs = $IntervalMs
    pollCount = $pollCount
    pollDurationMedianMs = $median
    pollDurationMaxMs = $max
    cimErrors = $errors
    totalMsedgeMatchProcessRows = $events.Count
    rootProfileDirCount = $dirList.Count
    devToolsActivePortSeenCount = @($dirList | Where-Object { $_.devToolsActivePortSeen }).Count
    cdpHttpReachableCount = @($dirList | Where-Object { $_.cdpHttpReachable }).Count
    events = $events
    profiles = $dirList
  }
  $json = $summary | ConvertTo-Json -Depth 10
  [IO.File]::WriteAllText($LogPath, $json + "`n", $utf8)
}
