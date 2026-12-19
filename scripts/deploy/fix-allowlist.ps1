# fix-allowlist.ps1 - repair worker.agentAllowlist in every profile's cordis.patch.yml
# v2.8.0 hotfix: rebuild the team block's config children canonically (worker: subtree is
# regenerated with a valid agentAllowlist; other keys are preserved verbatim). Tolerant to
# quoted ids / trailing comments / stray list items left by earlier broken writers.
# Writes a report to DSH_DIAG_DIR (or <UNC_SHARE>) if reachable.

param(
  [switch]$Force,
  [switch]$DryRun,
  [switch]$Restart,
  # v2.8.7（外审 F-11）：默认保留原有 agentApproval；显式 -OpenAgentAuto 才设为 auto。
  [switch]$OpenAgentAuto,
  [string[]]$ProfileDir
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$log = New-Object System.Collections.Generic.List[string]

# v2.8.17（F-03）：四个部署脚本共用同一份状态机；只处理预览/日志，写盘使用原始行。
function Get-RedactableYamlKeyPattern {
  $names = '(?:token|boardToken|npmToken|secret|password|privateKey|privateKeyB64|workerToken|agentToken|api[_-]?key|access[_-]?token|authorization|node[_-]?token|x-board-token|cookie)'
  $single = [string][char]39 + $names + [string][char]39
  $double = '"' + $names + '"'
  return '(?:' + $names + '|' + $single + '|' + $double + ')'
}
function Redact-YamlLine([string]$line) {
  if ($null -eq $line) { return '' }
  $key = Get-RedactableYamlKeyPattern
  $pattern = "(?i)^(\s*(?:-\s+)?$key\s*:\s*).+$"
  return [regex]::Replace($line, $pattern, '$1''<redacted>''')
}
function Redact-YamlText([string[]]$lines) {
  $out = New-Object System.Collections.Generic.List[string]
  $key = Get-RedactableYamlKeyPattern
  $blockHeader = "(?i)^(?<lead>\s*)(?<item>-\s+)?$key\s*:\s*[|>](?:[1-9][+-]?|[+-][1-9]?)?\s*(?:#.*)?$"
  $blockIndent = -1
  $blockRedacted = $false
  $contentIndent = -1
  foreach ($raw in $lines) {
    $line = if ($null -eq $raw) { '' } else { [string]$raw }
    if ($blockIndent -ge 0) {
      if ($line -match '^\s*$') { $out.Add($line); continue }
      $lineIndent = ([regex]::Match($line, '^\s*')).Length
      if ($lineIndent -gt $blockIndent) {
        if (-not $blockRedacted) {
          $contentIndent = $lineIndent
          $out.Add((' ' * $contentIndent) + '<redacted>')
          $blockRedacted = $true
        }
        continue
      }
      $blockIndent = -1
      $blockRedacted = $false
      $contentIndent = -1
    }
    $header = [regex]::Match($line, $blockHeader)
    if ($header.Success) {
      $itemIndent = if ($header.Groups['item'].Success) { $header.Groups['item'].Length } else { 0 }
      $blockIndent = $header.Groups['lead'].Length + $itemIndent
      $out.Add($line)
      continue
    }
    $out.Add((Redact-YamlLine $line))
  }
  return $out
}
# END v2.8.17 REDACTOR
function Redact-Text([string]$text) {
  return ((Redact-YamlText @($text -split '\r?\n')) -join [Environment]::NewLine)
}
function Say([string]$m) { $m = Redact-Text $m; Write-Host $m; $log.Add($m) }
function Get-Indent([string]$s) { return ([regex]::Match($s, '^(\s*)')).Groups[1].Value }
function IsBlank([string]$s) { return [string]::IsNullOrWhiteSpace($s) }
function Normalize-Lines([string]$text) { return @((($text -replace "`r`n", "`n") -split "`n")) }

# v2.8.10（外审 A P3-5）：剥掉行尾注释与成对引号，避免把 "auto # 注释" 当值用。
function Get-CleanYamlScalarValue {
  param([string]$RawLine)
  if ($null -eq $RawLine) { return '' }
  $noComment = ($RawLine -split '#', 2)[0].Trim()
  if ($noComment.Length -ge 2) {
    if (($noComment.StartsWith("'") -and $noComment.EndsWith("'")) -or
        ($noComment.StartsWith('"') -and $noComment.EndsWith('"'))) {
      return $noComment.Substring(1, $noComment.Length - 2).Trim()
    }
  }
  return $noComment
}

# Parse "key: rest" children of a mapping at a given indent; each item keeps its subtree.
# A block scalar's more-indented continuation stays inside that Raw subtree and is never a sibling key.
# List items at that level ("- xxx") are dropped: they are never valid mapping children.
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
    $key = $m.Groups[2].Value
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
    $items.Add([pscustomobject]@{ Key = $key; Raw = $raw })
    $k = $e
  }
  return $items
}

# ---- profiles ----
if (-not $ProfileDir -or $ProfileDir.Count -eq 0) {
  $root = Join-Path $env:USERPROFILE '.dsh\profiles'
  if (-not (Test-Path -LiteralPath $root)) { Say "ERR no profiles dir: $root"; exit 1 }
  $ProfileDir = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object {
      $p = Join-Path $_.FullName 'cordis.patch.yml'
      (Test-Path -LiteralPath $p) -and ((Get-Content -LiteralPath $p -Raw) -match 'dsh-job-board')
    } | ForEach-Object { $_.FullName })
}
Say ("profiles=" + ($ProfileDir -join '; '))
if ($ProfileDir.Count -eq 0) { Say 'ERR no profile with dsh-job-board'; exit 1 }

$anyWritten = $false
$anyOk = $false

foreach ($dir in $ProfileDir) {
  $patch = Join-Path $dir 'cordis.patch.yml'
  Say ''
  Say "== $patch"
  if (-not (Test-Path -LiteralPath $patch)) { Say '  skip: no cordis.patch.yml'; continue }

  $orig = ([IO.File]::ReadAllText($patch)) -replace "`r`n", "`n"
  $lines = Normalize-Lines $orig

  # ---- locate the team block (tolerant: quotes / trailing comment) ----
  $teamIdx = -1
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -match '^\s*-\s*id:\s*[''"]?team[''"]?\s*(#.*)?$') { $teamIdx = $i; break }
  }
  if ($teamIdx -lt 0) { Say '  skip: no "- id: team" line'; continue }
  $teamIndent = (Get-Indent $lines[$teamIdx]).Length
  $end = $lines.Count - 1
  for ($j = $teamIdx + 1; $j -lt $lines.Count; $j++) {
    if ($lines[$j] -match '^(\s*)-\s') {
      if ((Get-Indent $lines[$j]).Length -le $teamIndent) { $end = $j - 1; break }
    }
  }
  Say ("  team-block lines {0}..{1}" -f ($teamIdx + 1), ($end + 1))

  # ---- config: ----
  $cfgIdx = -1
  for ($k = $teamIdx + 1; $k -le $end; $k++) {
    if ($lines[$k] -match '^\s*config:\s*$') { $cfgIdx = $k; break }
  }
  if ($cfgIdx -lt 0) { Say '  skip: team block has no config:'; continue }
  $cfgIndent = (Get-Indent $lines[$cfgIdx]).Length
  $teamHead = @($lines[$teamIdx..($cfgIdx - 1)]) | Where-Object { -not (IsBlank $_) }

  # v2.8.12（外审 A P2-A）：子缩进从实际子行推导，不能写死 +2。
  # 4 空格 YAML 上 cfgIndent+2 命中不到 config 子键，-Force 会把 boardUrl/machine/token 全删掉。
  $cfgChildIndent = $cfgIndent + 2
  for ($z = $cfgIdx + 1; $z -le $end; $z++) {
    if (IsBlank $lines[$z]) { continue }
    $zi = (Get-Indent $lines[$z]).Length
    if ($zi -gt $cfgIndent) { $cfgChildIndent = $zi }
    break
  }

  # ---- split config children: keep all except worker; rebuild worker ----
  $children = Get-Children $lines ($cfgIdx + 1) $end $cfgChildIndent
  $kept = New-Object System.Collections.Generic.List[object]
  $worker = $null
  foreach ($c in $children) {
    if ($c.Key -eq 'worker') { $worker = $c } else { $kept.Add($c) }
  }
  Say ("  config children kept: " + (($kept | ForEach-Object { $_.Key }) -join ','))

  # preserved worker children (everything except the keys we regenerate)
  $managed = @('agentEnabled', 'agentApproval', 'agentAllowlist')
  $curApproval = ''
  $curEnabled = ''
  $preserved = New-Object System.Collections.Generic.List[string]
  $preservedKeys = New-Object System.Collections.Generic.List[string]
  $wIndentLen = $cfgChildIndent
  $wChildIndent = $wIndentLen + 2
  if ($null -ne $worker) {
    $wIndentLen = (Get-Indent $worker.Raw[0]).Length
    $wChildIndent = $wIndentLen + 2
    for ($z = 1; $z -lt $worker.Raw.Count; $z++) {
      if (IsBlank $worker.Raw[$z]) { continue }
      $zi = (Get-Indent $worker.Raw[$z]).Length
      if ($zi -gt $wIndentLen) { $wChildIndent = $zi }
      break
    }
    $wItems = Get-Children $worker.Raw.ToArray() 1 ($worker.Raw.Count - 1) $wChildIndent
    Say ("  worker children: " + (($wItems | ForEach-Object { $_.Key }) -join ','))
    foreach ($it in $wItems) {
      if ($it.Key -eq 'agentApproval') {
        $vv = (($it.Raw[0] -split ':', 2)[1])
        if ($vv) { $curApproval = Get-CleanYamlScalarValue $vv }
        continue
      }
      if ($it.Key -eq 'agentEnabled') {
        $vv2 = (($it.Raw[0] -split ':', 2)[1])
        if ($vv2) { $curEnabled = Get-CleanYamlScalarValue $vv2 }
        continue
      }
      if ($managed -contains $it.Key) { continue }
      $preservedKeys.Add($it.Key)
      foreach ($r in $it.Raw) { $preserved.Add($r) }
    }
  }
  Say ("  preserved worker keys: " + ($preservedKeys -join ','))

  # ---- rebuild ----
  $body = New-Object System.Collections.Generic.List[string]
  foreach ($h in $teamHead) { if ($h -match '^\s*-\s*id:') { $body.Add((' ' * $teamIndent) + '- id: team') } else { $body.Add($h) } }
  $body.Add((' ' * $cfgIndent) + 'config:')
  foreach ($c in $kept) { foreach ($r in $c.Raw) { $body.Add($r) } }

  $wi = ' ' * $wIndentLen
  $wStep = ' ' * ($wChildIndent - $wIndentLen)
  $body.Add($wi + 'worker:')
  # v2.8.9（外审 R-14）：默认不替用户开 agent —— 只重建 allowlist；原 agentEnabled 有则原样保留。
  $enabled = $curEnabled
  $approval = if ($OpenAgentAuto) { 'auto' } elseif ($curApproval) { $curApproval } else { 'manual' }
  if ($enabled) { $body.Add($wi + $wStep + 'agentEnabled: ' + $enabled) }
  if ($curApproval -or $OpenAgentAuto) { $body.Add($wi + $wStep + 'agentApproval: ''' + $approval + '''') }
  foreach ($p in $preserved) { $body.Add($p) }
  $body.Add($wi + $wStep + 'agentAllowlist:')
  $body.Add($wi + $wStep + '  - id: any')
  $body.Add($wi + $wStep + '    matchAll: true')

  # splice: prefix + body + suffix
  $prefix = if ($teamIdx -gt 0) { @($lines[0..($teamIdx - 1)]) } else { @() }
  $suffix = if ($end -lt $lines.Count - 1) { @($lines[($end + 1)..($lines.Count - 1)]) } else { @() }
  $newLines = @($prefix) + @($body) + @($suffix)
  $new = ($newLines -join "`n")
  if (-not $new.EndsWith("`n")) { $new += "`n" }

  # ---- verify shape ----
  $okWorker = ([regex]::Matches($new, '(?m)^\s*worker:\s*$')).Count -eq 1
  $okAllow = $new -match '(?m)^\s*agentAllowlist:\s*\n\s+-\s*id:\s*\S+'
  $okMatch = $new -match '(?m)^\s+matchAll:\s*true\s*$'
  Say ("  verify worker=$okWorker allowlist=$okAllow matchAll=$okMatch")
  if (-not ($okWorker -and $okAllow -and $okMatch)) { Say '  ERR verification failed; not writing'; continue }

  if ($new.TrimEnd("`n") -eq $orig.TrimEnd("`n")) { Say '  no change needed'; $anyOk = $true; continue }

  if ($DryRun -or -not $Force) {
    Say '  preview only (add -Force to write); new team block:'
    foreach ($b in (Redact-YamlText $body)) { Say ('    ' + $b) }
    continue
  }

  $bak = "$patch.bak-allow-$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
  Copy-Item -LiteralPath $patch -Destination $bak -Force
  [IO.File]::WriteAllText($patch, $new, $utf8)
  $anyWritten = $true
  $anyOk = $true
  Say ("  WROTE (backup {0})" -f (Split-Path $bak -Leaf))
}

Say ''
if ($anyWritten) { Say 'RESULT: written (restart DSH to apply)' }
elseif ($anyOk) { Say 'RESULT: already ok (no change)' }
else { Say 'RESULT: no profile was fixed' }

$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
# v2.8.15（G-02）：报告整体再过一遍多行脱敏（Say 已脱敏，这里防未来漏走的日志行）。
$safeLog = Redact-YamlText @($log | ForEach-Object { ([string]$_) -split '\r?\n' })
$text = ($safeLog -join "`r`n") + "`r`n"
$report = Join-Path $env:TEMP ("fix-allowlist-" + $stamp + ".txt")
[IO.File]::WriteAllText($report, $text, $utf8)
Say ("report: " + $report)
try {
  $diagDir = if ($env:DSH_DIAG_DIR) { $env:DSH_DIAG_DIR } else { '<UNC_SHARE>' }
  if ($diagDir -and (Test-Path -LiteralPath $diagDir)) {
    $dst = Join-Path $diagDir ('fix-allowlist-' + $stamp + '.txt')
    [IO.File]::WriteAllText($dst, $text, $utf8)
    Say ("report(share): " + $dst)
  }
} catch { Say ("report(share) failed: " + $_.Exception.Message) }

if ($Restart -and $anyWritten) {
  $rs = Join-Path $PSScriptRoot 'restart-dsh-once.ps1'
  if (Test-Path -LiteralPath $rs) { Say 'scheduling DSH restart (DSHBounceNow, ~2 min)'; & $rs }
  else { Say 'restart-dsh-once.ps1 not found; start DSH manually' }
}

if ($anyOk) { exit 0 }
exit 1
