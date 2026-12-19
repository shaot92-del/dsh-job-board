# enable-exec-allowlist.ps1 - add exec allowlist entries to every profile's cordis.patch.yml
#
# Why this exists: `allowlist` is the exec-mode script whitelist. v2.8.0 (FIX-09) removed it
# from the REMOTE config-set whitelist on purpose (writing it remotely == arbitrary code
# execution), so it can only be changed locally. Run this on the secondary machine.
#
# It only touches the `allowlist:` child of the team block's `config:`; every other line is
# preserved byte-for-byte. Writes .bak-exec-<ts>, validates YAML when a js-yaml CLI is
# available, and writes a report to %TEMP% plus DSH_SHARE_DIR\_diag (when present) so the host can read
# it without asking.

param(
  [string[]]$Path = @($env:DSH_SHARE_DIR),
  [string[]]$ProfileDir,
  [string]$CwdRoot = (Join-Path $env:USERPROFILE 'Documents'),
  [switch]$Force,
  [switch]$DryRun,
  [switch]$Restart
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$log = New-Object System.Collections.Generic.List[string]

function Say([string]$m) { Write-Host $m; $log.Add($m) }
function Get-Indent([string]$s) { return ([regex]::Match($s, '^(\s*)')).Groups[1].Value }
function IsBlank([string]$s) { return [string]::IsNullOrWhiteSpace($s) }
function Normalize-Lines([string]$text) { return @((($text -replace "`r`n", "`n") -split "`n")) }
function Esc([string]$s) { return $s.Replace("'", "''") }

function Get-Children([string[]]$lines, [int]$start, [int]$stop, [int]$indent) {
  $items = New-Object System.Collections.Generic.List[object]
  $k = $start
  while ($k -le $stop) {
    $ln = $lines[$k]
    if (IsBlank $ln) { $k++; continue }
    $ind = (Get-Indent $ln).Length
    if ($ind -ne $indent) { $k++; continue }
    $m = [regex]::Match($ln, '^(\s*)([A-Za-z_][A-Za-z0-9_-]*)\s*:')
    if (-not $m.Success) { $k++; continue }
    $raw = New-Object System.Collections.Generic.List[string]
    $raw.Add($ln.TrimEnd())
    $e = $k + 1
    while ($e -le $stop) {
      $l2 = $lines[$e]
      if (IsBlank $l2) { $e++; continue }
      if ((Get-Indent $l2).Length -le $indent) { break }
      $raw.Add($l2.TrimEnd())
      $e++
    }
    $items.Add([pscustomobject]@{ Key = $m.Groups[2].Value; Raw = $raw })
    $k = $e
  }
  return $items
}

function Test-Yaml([string]$text, [string]$profileDir) {
  $cands = @(
    (Join-Path $profileDir 'node_modules\js-yaml\bin\js-yaml.js'),
    (Join-Path $env:APPDATA 'npm\node_modules\js-yaml\bin\js-yaml.js')
  )
  $cli = $null
  foreach ($c in $cands) {
    if ($c) { try { if (Test-Path -LiteralPath $c) { $cli = $c; break } } catch { } }
  }
  if (-not $cli) { return 'skip' }
  $tmp = Join-Path $env:TEMP ('yamllint-' + [guid]::NewGuid().ToString('N') + '.yml')
  try {
    [IO.File]::WriteAllText($tmp, $text, $utf8)
    & node $cli $tmp *> $null
    if ($LASTEXITCODE -eq 0) { return 'ok' }
    return "fail($LASTEXITCODE)"
  } catch {
    return ('error: ' + $_.Exception.Message)
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

# Ensure worker.execCwdRoot exists. Since v2.6.27 the exec channel is fail-closed when
# execCwdRoot is unset (stage=exec reason=cwd-root-unset), and that key is NOT remotely
# writable either - so the local entry point has to set it together with the allowlist.
function Ensure-WorkerExecCwdRoot {
  param(
    [object[]]$Lines,
    [int]$CfgIdx,
    [int]$End,
    [int]$CfgIndent,
    [string]$CwdRoot
  )
  # v2.8.7（外审 F-04）：从现有子行推导缩进，兼容 4 空格 YAML。
  $childInd = $CfgIndent + 2
  for ($k = $CfgIdx + 1; $k -le $End; $k++) {
    if (IsBlank $Lines[$k]) { continue }
    $ind = (Get-Indent $Lines[$k]).Length
    if ($ind -gt $CfgIndent) { $childInd = $ind; break }
  }
  $stepLen = [Math]::Max(2, $childInd - $CfgIndent)
  $keyIndent = $childInd
  $workerIndent = $keyIndent + $stepLen
  $wIdx = -1
  for ($k = $CfgIdx + 1; $k -le $End; $k++) {
    if ($Lines[$k] -match '^\s*worker\s*:\s*$' -and (Get-Indent $Lines[$k]).Length -eq $keyIndent) { $wIdx = $k; break }
  }
  if ($wIdx -lt 0) { return [pscustomobject]@{ Lines = $Lines; Action = 'no-worker'; Value = '' } }
  $wEnd = $End
  for ($k = $wIdx + 1; $k -le $End; $k++) {
    $ln = $Lines[$k]
    if (IsBlank $ln) { continue }
    if ((Get-Indent $ln).Length -le $keyIndent) { $wEnd = $k - 1; break }
  }
  $cur = ''
  for ($k = $wIdx + 1; $k -le $wEnd; $k++) {
    $ln = $Lines[$k]
    if ($ln -match '^\s*execCwdRoot\s*:\s*(.*)$' -and (Get-Indent $ln).Length -eq $workerIndent) { $cur = $Matches[1].Trim(); break }
  }
  if ($cur) { return [pscustomobject]@{ Lines = $Lines; Action = 'existing'; Value = $cur } }
  $ins = (' ' * $workerIndent) + "execCwdRoot: '" + (Esc $CwdRoot) + "'"
  $out = New-Object System.Collections.Generic.List[string]
  for ($k = 0; $k -lt $Lines.Count; $k++) {
    $out.Add($Lines[$k])
    if ($k -eq $wIdx) { $out.Add($ins) }
  }
  return [pscustomobject]@{ Lines = $out.ToArray(); Action = 'added'; Value = $CwdRoot }
}

# ---- normalize requested paths ----
if (-not $Path -or (@($Path | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) }).Count -eq 0)) {
  if (-not $env:DSH_SHARE_DIR) {
    Say 'ERR DSH_SHARE_DIR is not set; set the environment variable or explicitly pass -Path'
    exit 1
  }
}
$wanted = New-Object System.Collections.Generic.List[string]
foreach ($p in $Path) {
  $v = [string]$p
  if ($null -eq $v) { continue }
  $v = $v.Trim()
  if (-not $v) { continue }
  if ($v -notmatch '^(?:[A-Za-z]:\\|\\\\)') {
    Say "ERR path is not absolute (drive or UNC): $v"
    exit 1
  }
  if (-not $v.EndsWith('\')) { $v = $v + '\' }
  $exists = $false
  try { $exists = Test-Path -LiteralPath $v } catch { $exists = $false }
  if (-not $exists -and -not $Force) {
    Say "ERR path does not exist: $v (pass -Force to write it anyway)"
    exit 1
  }
  if (-not $exists) { Say "  warn: path does not exist here: $v" }
  if (-not ($wanted | Where-Object { $_.ToLowerInvariant() -eq $v.ToLowerInvariant() })) {
    $wanted.Add($v)
  }
}
if ($wanted.Count -eq 0) { Say 'ERR no usable -Path'; exit 1 }
Say ('paths=' + ($wanted -join '; '))

# ---- profiles ----
if (-not $ProfileDir -or $ProfileDir.Count -eq 0) {
  $root = Join-Path $env:USERPROFILE '.dsh\profiles'
  if (-not (Test-Path -LiteralPath $root)) { Say "ERR no profiles dir: $root"; exit 1 }
  $ProfileDir = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object {
      $p = Join-Path $_.FullName 'cordis.patch.yml'
      (Test-Path -LiteralPath $p) -and ((Get-Content -LiteralPath $p -Raw) -match 'dsh-job-board')
    } | ForEach-Object { $_.FullName })
}
Say ('profiles=' + ($ProfileDir -join '; '))
if ($ProfileDir.Count -eq 0) { Say 'ERR no profile with dsh-job-board'; exit 1 }

$anyWritten = $false
$anyOk = $true

foreach ($dir in $ProfileDir) {
  $patch = Join-Path $dir 'cordis.patch.yml'
  Say ''
  Say "== $patch"
  if (-not (Test-Path -LiteralPath $patch)) { Say '  skip: no cordis.patch.yml'; continue }

  $orig = [IO.File]::ReadAllText($patch)
  $origLf = $orig -replace "`r`n", "`n"
  $lines = Normalize-Lines $origLf

  $teamIdx = -1
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -match '^\s*-\s*id:\s*[''"]?team[''"]?\s*(#.*)?$') { $teamIdx = $i; break }
  }
  if ($teamIdx -lt 0) { Say '  skip: no "- id: team" line'; continue }
  $teamIndent = (Get-Indent $lines[$teamIdx]).Length
  $end = $lines.Count - 1
  for ($j = $teamIdx + 1; $j -lt $lines.Count; $j++) {
    if ($lines[$j] -match '^(\s*)-\s' -and (Get-Indent $lines[$j]).Length -le $teamIndent) { $end = $j - 1; break }
  }

  $cfgIdx = -1
  for ($k = $teamIdx + 1; $k -le $end; $k++) {
    if ($lines[$k] -match '^\s*config:\s*$') { $cfgIdx = $k; break }
  }
  if ($cfgIdx -lt 0) { Say '  skip: team block has no config:'; continue }
  $cfgIndent = (Get-Indent $lines[$cfgIdx]).Length
  # v2.8.9（外审 R-04）：子键缩进从现有子行推导 —— 4 空格 YAML 按 +2 写会把 allowlist 写错层。
  $keyIndent = $cfgIndent + 2
  for ($k = $cfgIdx + 1; $k -le $end; $k++) {
    if ($lines[$k].Trim() -eq '') { continue }
    $ind = (Get-Indent $lines[$k]).Length
    if ($ind -gt $cfgIndent) { $keyIndent = $ind; break }
  }
  $stepLen = [Math]::Max(2, $keyIndent - $cfgIndent)
  $itemIndent = $keyIndent + $stepLen

  $children = Get-Children $lines ($cfgIdx + 1) $end $keyIndent
  $existing = New-Object System.Collections.Generic.List[string]
  $allow = $children | Where-Object { $_.Key -eq 'allowlist' } | Select-Object -First 1
  if ($allow) {
    foreach ($raw in $allow.Raw) {
      if ($raw -match '^\s*-\s*(.+?)\s*$') {
        $v = $Matches[1].Trim()
        if (($v.StartsWith("'") -and $v.EndsWith("'")) -or ($v.StartsWith('"') -and $v.EndsWith('"'))) {
          $v = $v.Substring(1, $v.Length - 2)
        }
        $v = $v.Replace("''", "'").Trim()
        if ($v -and -not ($existing | Where-Object { $_.ToLowerInvariant() -eq $v.ToLowerInvariant() })) {
          $existing.Add($v)
        }
      }
    }
  }

  $merged = New-Object System.Collections.Generic.List[string]
  foreach ($v in $existing) { $merged.Add($v) }
  $added = 0
  foreach ($v in $wanted) {
    if (-not ($merged | Where-Object { $_.ToLowerInvariant() -eq $v.ToLowerInvariant() })) { $merged.Add($v); $added++ }
  }
  Say ("  existing=$($existing.Count) added=$added total=$($merged.Count)")

  $block = New-Object System.Collections.Generic.List[string]
  $block.Add((' ' * $keyIndent) + 'allowlist:')
  foreach ($v in $merged) { $block.Add((' ' * $itemIndent) + "- '" + (Esc $v) + "'") }

  if ($allow) {
    $s = -1
    for ($k = $cfgIdx + 1; $k -le $end; $k++) {
      if ($lines[$k] -match '^(\s*)allowlist\s*:' -and (Get-Indent $lines[$k]).Length -eq $keyIndent) { $s = $k; break }
    }
    if ($s -lt 0) { Say '  ERR internal: allowlist child not found'; $anyOk = $false; continue }
    $e = $s + 1
    while ($e -le $end) {
      $ln = $lines[$e]
      if (IsBlank $ln) { $e++; continue }
      if ((Get-Indent $ln).Length -le $keyIndent) { break }
      $e++
    }
    while ($e -gt $s + 1 -and (IsBlank $lines[$e - 1])) { $e-- }
    $newLines = @()
    if ($s -gt 0) { $newLines += $lines[0..($s - 1)] }
    $newLines += $block.ToArray()
    if ($e -lt $lines.Count) { $newLines += $lines[$e..($lines.Count - 1)] }
  } else {
    $cfgEnd = $end
    for ($k = $cfgIdx + 1; $k -le $end; $k++) {
      $ln = $lines[$k]
      if (IsBlank $ln -or $ln.TrimStart().StartsWith('#')) { continue }
      if ((Get-Indent $ln).Length -le $cfgIndent) { $cfgEnd = $k - 1; break }
    }
    $newLines = @()
    if ($cfgEnd + 1 -gt 0) { $newLines += $lines[0..$cfgEnd] }
    $newLines += $block.ToArray()
    if ($cfgEnd + 1 -lt $lines.Count) { $newLines += $lines[($cfgEnd + 1)..($lines.Count - 1)] }
  }

  # worker.execCwdRoot: 没有就补（exec 通道 fail-closed 的另一个必填项）；已有则原样保留。
  $teamIdx2 = -1
  for ($i = 0; $i -lt $newLines.Count; $i++) {
    if ($newLines[$i] -match '^\s*-\s*id:\s*[''"]?team[''"]?\s*(#.*)?$') { $teamIdx2 = $i; break }
  }
  $execRes = [pscustomobject]@{ Lines = $newLines; Action = 'no-team'; Value = '' }
  if ($teamIdx2 -ge 0) {
    $teamInd2 = (Get-Indent $newLines[$teamIdx2]).Length
    $teamEnd2 = $newLines.Count - 1
    for ($j = $teamIdx2 + 1; $j -lt $newLines.Count; $j++) {
      if ($newLines[$j] -match '^(\s*)-\s' -and (Get-Indent $newLines[$j]).Length -le $teamInd2) { $teamEnd2 = $j - 1; break }
    }
    $cfgIdx2 = -1
    for ($k = $teamIdx2 + 1; $k -le $teamEnd2; $k++) {
      if ($newLines[$k] -match '^\s*config:\s*(?:#.*)?$') { $cfgIdx2 = $k; break }
    }
    if ($cfgIdx2 -ge 0) {
      $cfgInd2 = (Get-Indent $newLines[$cfgIdx2]).Length
      $cfgEnd2 = $teamEnd2
      for ($k = $cfgIdx2 + 1; $k -le $teamEnd2; $k++) {
        $ln = $newLines[$k]
        if (IsBlank $ln -or $ln.TrimStart().StartsWith('#')) { continue }
        if ((Get-Indent $ln).Length -le $cfgInd2) { $cfgEnd2 = $k - 1; break }
      }
      $execRes = Ensure-WorkerExecCwdRoot -Lines $newLines -CfgIdx $cfgIdx2 -End $cfgEnd2 -CfgIndent $cfgInd2 -CwdRoot $CwdRoot
      $newLines = $execRes.Lines
    }
  }
  Say ("  execCwdRoot=$($execRes.Action) value=$($execRes.Value)")

  $newText = ($newLines -join "`n")
  if (-not $newText.EndsWith("`n")) { $newText += "`n" }

  $teams = ([regex]::Matches($newText, '(?m)^\s*-\s*id:\s*[''"]?team[''"]?\s*(#.*)?$')).Count
  $okAllow = [regex]::IsMatch($newText, '(?m)^\s*allowlist:\s*\n\s+-\s+\S+')
  $okExec = ($execRes.Action -eq 'no-worker') -or [regex]::IsMatch($newText, '(?m)^\s+execCwdRoot:\s*\S')
  $yaml = 'skipped'
  if (-not $DryRun) { $yaml = Test-Yaml $newText $dir }
  Say ("  verify team=$teams allowlist=$okAllow execCwdRoot=$okExec yaml=$yaml")
  $anyOk = $anyOk -and ($teams -eq 1) -and $okAllow -and $okExec -and ($yaml -in @('ok', 'skip', 'skipped'))

  if ($newText -eq $origLf) { Say '  NO-CHANGE'; continue }
  if ($DryRun) { Say '  [dry] not written'; continue }
  if (-not (($teams -eq 1) -and $okAllow -and $okExec -and ($yaml -in @('ok', 'skip', 'skipped')))) { Say '  ERR verification failed; not written'; continue }

  $bak = "$patch.bak-exec-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
  [IO.File]::WriteAllText($bak, $orig, $utf8)
  [IO.File]::WriteAllText($patch, $newText, $utf8)
  $anyWritten = $true
  Say "  WROTE (backup: $bak)"
}

# ---- report ----
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$report = Join-Path $env:TEMP ("enable-exec-allowlist-$stamp.txt")
$body = ($log -join "`n") + "`n"
[IO.File]::WriteAllText($report, $body, $utf8)
Say ''
Say ("report: " + $report)
$shareDir = [string]$env:DSH_SHARE_DIR
if ($shareDir) {
  $diagDir = Join-Path $shareDir '_diag'
  $dst = Join-Path $diagDir ("enable-exec-allowlist-" + $stamp + '.txt')
  try {
    if (Test-Path -LiteralPath $diagDir) {
      [IO.File]::WriteAllText($dst, $body, $utf8)
      Say ("report copied: " + $dst)
    }
  } catch { Say ('  warn: cannot copy report to DSH_SHARE_DIR: ' + $_.Exception.Message) }
} else {
  Say 'report copy skipped: DSH_SHARE_DIR is not set (report remains in %TEMP%)'
}

if (-not $anyOk) { exit 2 }
if ($Restart -and $anyWritten -and -not $DryRun) {
  $restarter = Join-Path $PSScriptRoot 'restart-dsh-once.ps1'
  if (Test-Path -LiteralPath $restarter) {
    $exe = Get-Command pwsh -ErrorAction SilentlyContinue
    if ($exe) { & $exe.Source -NoProfile -ExecutionPolicy Bypass -File $restarter }
    else { & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $restarter }
    Say 'restart: scheduled (DSHBounceNow)'
  } else {
    Say 'restart: skipped (restart-dsh-once.ps1 not found)'
  }
} else {
  Say 'restart: skipped'
}
