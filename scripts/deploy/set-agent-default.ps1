param(
  [string]$ProfileDir = (Join-Path $env:USERPROFILE '.dsh\profiles\desktop'),
  [string]$Provider = 'deepseek-account',
  [string]$Model = 'deepseek-flash',
  [switch]$Restart,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
function Say($m) { Write-Output $m }
function Get-Indent([string]$l) { return [regex]::Match($l, '^(\s*)').Groups[1].Value }
function IsBlank([string]$l) { return ($l.Trim() -eq '') }

$patch = Join-Path $ProfileDir 'cordis.patch.yml'
if (-not (Test-Path $patch)) { Say "NO-PATCH $patch"; exit 1 }
$list = New-Object 'System.Collections.Generic.List[string]'
foreach ($l in [IO.File]::ReadAllLines($patch)) { $list.Add($l) }
$n = $list.Count

$team = -1; $teamInd = ''
for ($i = 0; $i -lt $n; $i++) {
  if ($list[$i] -match "^\s*-\s*id:\s*['`"]?team['`"]?\s*(#.*)?$") { $team = $i; $teamInd = (Get-Indent $list[$i]); break }
}
if ($team -lt 0) { Say 'NO-TEAM-BLOCK'; exit 2 }

$cfg = -1; $cfgInd = ''
for ($i = $team + 1; $i -lt $n; $i++) {
  if (IsBlank $list[$i]) { continue }
  $ind = Get-Indent $list[$i]
  if ($ind.Length -le $teamInd.Length) { break }
  if ($list[$i] -match '^(\s+)config:\s*(#.*)?$') { $cfg = $i; $cfgInd = $Matches[1]; break }
}
if ($cfg -lt 0) { Say 'NO-CONFIG'; exit 3 }

$wk = -1; $wkInd = ''
for ($i = $cfg + 1; $i -lt $n; $i++) {
  if (IsBlank $list[$i]) { continue }
  $ind = Get-Indent $list[$i]
  if ($ind.Length -le $cfgInd.Length) { break }
  if ($list[$i] -match '^(\s+)worker:\s*(#.*)?$') { $wk = $i; $wkInd = $Matches[1]; break }
}
if ($wk -lt 0) { Say 'NO-WORKER'; exit 4 }

$childInd = $wkInd + '  '
for ($i = $wk + 1; $i -lt $n; $i++) {
  if (IsBlank $list[$i]) { continue }
  $ind = Get-Indent $list[$i]
  if ($ind.Length -le $wkInd.Length) { break }
  $childInd = $ind; break
}

function Set-KeyAt([System.Collections.Generic.List[string]]$lst, [int]$workerIdx, [string]$workerInd, [string]$childIndent, [string]$key, [string]$value) {
  $cnt = $lst.Count
  $found = -1
  for ($i = $workerIdx + 1; $i -lt $cnt; $i++) {
    if (IsBlank $lst[$i]) { continue }
    $ind = Get-Indent $lst[$i]
    if ($ind.Length -le $workerInd.Length) { break }
    if ($ind.Length -eq $childIndent.Length -and $lst[$i] -match ('^' + [regex]::Escape($childIndent) + [regex]::Escape($key) + ':\s*(.*)$')) { $found = $i; break }
  }
  $newLine = $childIndent + $key + ": '" + ($value -replace "'", "''") + "'"
  if ($found -ge 0) {
    Say ("SET " + $key + " (was: " + $lst[$found].Trim() + ")")
    $lst[$found] = $newLine
    return
  }
  $at = $workerIdx + 1
  for ($i = $workerIdx + 1; $i -lt $cnt; $i++) {
    if (IsBlank $lst[$i]) { continue }
    $ind = Get-Indent $lst[$i]
    if ($ind.Length -le $workerInd.Length) { break }
    $at = $i + 1
  }
  Say ("ADD " + $key + " at " + $at)
  $lst.Insert($at, $newLine)
}

$before = ($list -join "`n")
Set-KeyAt $list $wk $wkInd $childInd 'agentProvider' $Provider
Set-KeyAt $list $wk $wkInd $childInd 'agentModel' $Model
$after = ($list -join "`n")
if ($after -eq $before) { Say 'NO-CHANGE'; exit 0 }
if ($DryRun) { Say 'DRY-RUN would write'; exit 0 }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item -LiteralPath $patch -Destination ($patch + '.bak-agentdef-' + $stamp) -Force
$enc = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($patch, $after + "`n", $enc)
Say ('WROTE ' + $patch)

$jsy = Join-Path $ProfileDir 'node_modules\js-yaml'
if (Test-Path $jsy) {
  $js = "const y=require(process.argv[2]);const fs=require('fs');const d=y.load(fs.readFileSync(process.argv[3],'utf8'));console.log('YAML-OK entries='+(Array.isArray(d)?d.length:'?'))"
  $tmp = Join-Path $env:TEMP ('yamlchk-' + [guid]::NewGuid().ToString('N') + '.cjs')
  [IO.File]::WriteAllText($tmp, $js, $enc)
  $out = & node $tmp $jsy $patch 2>&1
  Say ('YAMLCHECK ' + ($out -join ' '))
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}

if ($Restart) {
  $restarter = Join-Path $PSScriptRoot 'restart-dsh-once.ps1'
  if (Test-Path $restarter) {
    $pw = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
    if (-not $pw) { $pw = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }
    & $pw -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $restarter
    Say 'RESTART-SCHEDULED'
  } else { Say 'NO-RESTARTER (manual restart needed)' }
}