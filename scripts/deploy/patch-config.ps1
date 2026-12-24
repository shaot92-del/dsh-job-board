#requires -Version 7.0
<#
  patch-config.ps1 — 把 worker 配置安全地写进 cordis.patch.yml 的 team.config 内。
  设计目标（每一类都对应一次真实翻车）：
    1. worker 写错位置（config 兄弟键）→ 搬进 config
    2. worker: {} / worker: {k: v} 内联写法 → 展开成多行块
    3. 重复的 worker 行 / 重复子键 → 只保留一份
    4. 没有 config: 行 → 在 team 块内补一个
    5. 只插入缺失键；已有键（含用户手改的值）一律不动
    6. 写盘前留 .bak-agent-<ts>；写出 LF + UTF-8 无 BOM
  返回 [pscustomobject]@{ Changed; Lines; Notes; BackupPath }
#>

function Get-Indent([string]$s) { ([regex]::Match($s, '^(\s*)')).Groups[1].Value }

function Split-InlineMap([string]$inline) {
  # "{ k: v, k2: 'x, y' }" → @([pscustomobject]@{Key='k';Value='v'}, ...)
  $inner = $inline.Trim()
  if ($inner.StartsWith('{')) { $inner = $inner.Substring(1) }
  if ($inner.EndsWith('}')) { $inner = $inner.Substring(0, $inner.Length - 1) }
  $inner = $inner.Trim()
  $out = New-Object System.Collections.Generic.List[object]
  if (-not $inner) { return $out }
  $parts = [regex]::Split($inner, ',(?=\s*[A-Za-z_][A-Za-z0-9_-]*\s*:)')
  foreach ($p in $parts) {
    if (-not $p.Trim()) { continue }
    $m = [regex]::Match($p.Trim(), '^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$')
    if (-not $m.Success) { throw "内联 map 里这一项解析不了：$($p.Trim())" }
    $out.Add([pscustomobject]@{ Key = $m.Groups[1].Value; Value = $m.Groups[2].Value.Trim() })
  }
  return $out
}

function Test-ItemKey($items, [string]$key) {
  foreach ($it in $items) { if ($it.Key -eq $key) { return $true } }
  return $false
}

function Update-BoardWorkerConfig {
  param(
    [Parameter(Mandatory)][string]$PatchPath,
    [Parameter(Mandatory)][hashtable]$Values,      # 键 → 值（字符串原样写，标量不加引号）
    [string[]]$ScalarKeys = @('agentEnabled', 'agentBudgetMaxPerDay', 'pollMs', 'autoDispatch'),
    [string[]]$AllowlistIds = @('dispatch-smoke'),
    [string]$GoalPrefix = '只回答',
    [switch]$MatchAll,
    [switch]$DryRun,
    [switch]$NoBackup
  )

  $notes = New-Object System.Collections.Generic.List[string]
  if (-not (Test-Path -LiteralPath $PatchPath)) { throw "找不到 $PatchPath" }
  $raw = [IO.File]::ReadAllText($PatchPath)
  $lines = New-Object System.Collections.Generic.List[string]
  ($raw -replace "`r`n", "`n").Split("`n") | ForEach-Object { $lines.Add($_) }
  if ($lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') { $lines.RemoveAt($lines.Count - 1) }

  # ── 找 team 块 ─────────────────────────────────────────────────────────
  $teamIdx = -1
  for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '^\s*-\s*id:\s*[''"]?team[''"]?\s*(?:#.*)?$') { $teamIdx = $i; break } }
  if ($teamIdx -lt 0) { throw "$PatchPath 里没有 `- id: team` 行" }
  $endIdx = $lines.Count - 1
  for ($j = $teamIdx + 1; $j -lt $lines.Count; $j++) { if ($lines[$j] -match '^- ') { $endIdx = $j - 1; break } }
  $block = New-Object System.Collections.Generic.List[string]
  for ($k = $teamIdx; $k -le $endIdx; $k++) { $block.Add($lines[$k]) }

  $teamIndent = Get-Indent $block[0]
  $keyIndent = $teamIndent + '  '

  # ── 找 config:（没有就补）──────────────────────────────────────────────
  $cfgIdx = -1
  for ($k = 0; $k -lt $block.Count; $k++) { if ($block[$k] -match '^(\s+)config:\s*(?:#.*)?$') { $cfgIdx = $k; break } }
  if ($cfgIdx -lt 0) {
    # v2.8.9（外审 R-04D）：追加到 team 块末尾，不再插在 name/boardUrl 之前。
    $block.Add($keyIndent + 'config:')
    $cfgIdx = $block.Count - 1
    $notes.Add('add: config:（team 块内原来没有）')
  }
  $cfgIndent = Get-Indent $block[$cfgIdx]
  # v2.8.7（外审 F-04）：子键缩进从现有子行推导，不再硬编码 2 空格（4 空格 YAML 会被写坏）。
  $step = '  '
  for ($k = $cfgIdx + 1; $k -lt $block.Count; $k++) {
    if ([string]::IsNullOrWhiteSpace($block[$k])) { continue }
    $ind = (Get-Indent $block[$k]).Length
    if ($ind -gt $cfgIndent.Length) { $delta = $ind - $cfgIndent.Length; if ($delta -ge 2) { $step = ' ' * $delta }; break }
  }
  $childIndent = $cfgIndent + $step

  # ── 收集已有 worker 的条目（整条保留原始行，含嵌套列表/子 map），并把所有 worker 相关行删掉 ──
  # 注意：不能只留标量键——agentAllowlist / allowlist / allowedPresets 这类列表的子行不属于
  # 「键: 值」形式，一旦丢弃就会把用户配置清成空列表（空列表=全拒，重装一次就掉线）。
  $items = New-Object System.Collections.Generic.List[object]
  $drop = New-Object System.Collections.Generic.List[int]
  for ($k = 0; $k -lt $block.Count; $k++) {
    if ($k -eq $cfgIdx) { continue }
    $mw = [regex]::Match($block[$k], '^(\s+)worker:\s*(.*)$')
    if (-not $mw.Success) { continue }
    $drop.Add($k)
    $inline = $mw.Groups[2].Value.Trim()
    if ($inline) {
      if ($inline -ne '{}') {
        foreach ($kv in (Split-InlineMap $inline)) {
          if (-not (Test-ItemKey $items $kv.Key)) {
            $items.Add([pscustomobject]@{ Key = $kv.Key; Value = $kv.Value; RawLines = $null })
          }
        }
      }
      continue
    }
    # 多行块：键行开新条目；更深缩进的子行（列表项/子 map）并入上一条目的原始行
    $wm = $mw.Groups[1].Value
    # v2.8.7（外审 F-04）：worker 子项的缩进步长必须从文件里推导，不能硬编码 2
    # （4 空格 YAML 的子键在父缩进 +4，写死 +2 会认不出键、随后被 $drop 删掉）。
    $wStep = '  '
    for ($z = $k + 1; $z -lt $block.Count; $z++) {
      if ([string]::IsNullOrWhiteSpace($block[$z])) { continue }
      $zi = Get-Indent $block[$z]
      if ($zi.Length -le $wm.Length) { break }
      $wStep = ' ' * ($zi.Length - $wm.Length)
      break
    }
    $cur = $null
    for ($q = $k + 1; $q -lt $block.Count; $q++) {
      $ln = $block[$q]
      if ([string]::IsNullOrWhiteSpace($ln)) { continue }
      $ind = Get-Indent $ln
      if ($ind.Length -le $wm.Length) { break }
      $drop.Add($q)
      $mk = [regex]::Match($ln, '^(\s+)([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$')
      if ($mk.Success -and $ind.Length -eq ($wm.Length + $wStep.Length)) {
        $key = $mk.Groups[2].Value
        if (Test-ItemKey $items $key) { $cur = $null; continue }
        $cur = [pscustomobject]@{
          Key = $key
          Value = $mk.Groups[3].Value.Trim()
          RawLines = (New-Object System.Collections.Generic.List[string])
          OrigIndent = $ind.Length
        }
        $cur.RawLines.Add($ln)
        $items.Add($cur)
      } elseif ($null -ne $cur) {
        $cur.RawLines.Add($ln)
      }
    }
  }
  for ($i = $drop.Count - 1; $i -ge 0; $i--) { $block.RemoveAt($drop[$i]) }

  # ── 合并：只补缺失键 ──────────────────────────────────────────────────
  $merged = New-Object System.Collections.Generic.List[object]
  foreach ($it in $items) { $merged.Add($it) }
  foreach ($k in $Values.Keys) {
    if (Test-ItemKey $merged $k) { $notes.Add("skip: $k（已存在，保留现值）"); continue }
    $v = [string]$Values[$k]
    if ($v -match '[\r\n\0]') { throw "参数 $k 不允许包含换行或空字符" }
    if ($k -eq 'agentCwdRoot' -and -not $v) { $notes.Add('skip: agentCwdRoot（没给值）'); continue }
    if ($ScalarKeys -contains $k) { $merged.Add([pscustomobject]@{ Key = $k; Value = $v; RawLines = $null }) }
    else { $merged.Add([pscustomobject]@{ Key = $k; Value = "'" + ($v -replace "'", "''") + "'"; RawLines = $null }) }
    $notes.Add("add: $k = $v")
  }
  if (-not (Test-ItemKey $merged 'agentAllowlist')) {
    $merged.Add([pscustomobject]@{ Key = '__allowlist__'; Value = ''; RawLines = $null })
    if ($MatchAll) { $notes.Add('add: agentAllowlist = [any/matchAll]') }
    else { $notes.Add("add: agentAllowlist = [$($AllowlistIds -join ', ')]（goalPrefix=$GoalPrefix）") }
  } else {
    # 已有 agentAllowlist，但列表为空（例如被旧版重建逻辑清掉）⇒ 补默认规则；
    # 有条目则原样保留（空列表=全拒，重装一次就再也派不动 agent）。
    $allow = $null
    foreach ($m in $merged) { if ($m.Key -eq 'agentAllowlist') { $allow = $m; break } }
    $hasIds = $false
    if ($null -ne $allow -and $null -ne $allow.RawLines) {
      foreach ($rl in $allow.RawLines) { if ($rl -match '^\s*-\s*id:') { $hasIds = $true; break } }
    }
    if (-not $hasIds) {
      $allow.RawLines = $null
      $allow.Key = '__allowlist__'
      $notes.Add("repair: agentAllowlist 为空 → 补默认规则 [$($AllowlistIds -join ', ')]（goalPrefix=$GoalPrefix）")
    } else {
      $notes.Add('skip: agentAllowlist（已存在且有条目，保持原样）')
    }
  }

  # ── 重建 config 子树：config: 行 + 其它既有子键（worker 之外）+ 新 worker 块 + post-config 同级键 ──
  $cfgChildren = New-Object System.Collections.Generic.List[string]
  $postCfgLines = New-Object System.Collections.Generic.List[string]
  $pastCfg = $false
  for ($k = $cfgIdx + 1; $k -lt $block.Count; $k++) {
    $ln = $block[$k]
    if ([string]::IsNullOrWhiteSpace($ln)) { continue }
    if (-not $pastCfg -and (Get-Indent $ln).Length -le $cfgIndent.Length) { $pastCfg = $true }
    if ($pastCfg) { $postCfgLines.Add($ln) }
    else { $cfgChildren.Add($ln) }
  }
  $body = New-Object System.Collections.Generic.List[string]
  for ($k = 0; $k -le $cfgIdx; $k++) { $body.Add($block[$k]) }
  foreach ($c in $cfgChildren) { $body.Add($c) }
  $wkIndent = $childIndent + $step
  $itemIndent = $wkIndent + $step
  # 列表项子键必须比 "- " 多缩进 2 格（不是 $step，否则 4 空格 YAML 会写坏）
  $subIndent = $itemIndent + '  '
  $body.Add($childIndent + 'worker:')
  foreach ($m in $merged) {
    if ($m.Key -eq '__allowlist__') {
      $body.Add($wkIndent + 'agentAllowlist:')
      if ($MatchAll) {
        $body.Add($itemIndent + '- id: any')
        $body.Add($subIndent + 'matchAll: true')
      } else {
        if ($GoalPrefix -match '[\r\n\0]') { throw "参数 GoalPrefix 不允许包含换行或空字符" }
        foreach ($id in $AllowlistIds) {
          if ($id -match '[\r\n\0]') { throw "AllowlistId 不允许包含换行或空字符" }
          # 安全 id 保持裸写（旧输出不变）；含特殊字符再单引号包起来（外审 R-11）
          $idText = if ($id -match '^[A-Za-z0-9._-]+$') { $id } else { "'" + ($id -replace "'", "''") + "'" }
          $body.Add($itemIndent + '- id: ' + $idText)
          $body.Add($subIndent + "goalPrefix: '" + ($GoalPrefix -replace "'", "''") + "'")
        }
      }
    } elseif ($null -ne $m.RawLines) {
      # 保留嵌套列表/子 map，并在 worker 发生缩进搬迁时同步平移缩进
      $origInd = if ($null -ne $m.PSObject.Properties['OrigIndent']) { [int]$m.OrigIndent } else { $wkIndent.Length }
      $delta = $wkIndent.Length - $origInd
      foreach ($rl in $m.RawLines) {
        if ($delta -gt 0) { $body.Add((' ' * $delta) + $rl) }
        elseif ($delta -lt 0) {
          $trim = [Math]::Min(-$delta, (Get-Indent $rl).Length)
          $body.Add($rl.Substring($trim))
        } else { $body.Add($rl) }
      }
    } else {
      $body.Add($wkIndent + $m.Key + ': ' + $m.Value)
    }
  }
  foreach ($pl in $postCfgLines) { $body.Add($pl) }

  $changed = -not (($block -join "`n") -eq ($body -join "`n"))
  $outLines = New-Object System.Collections.Generic.List[string]
  for ($k = 0; $k -lt $teamIdx; $k++) { $outLines.Add($lines[$k]) }
  foreach ($b in $body) { $outLines.Add($b) }
  for ($k = $endIdx + 1; $k -lt $lines.Count; $k++) { $outLines.Add($lines[$k]) }

  $backup = $null
  if ($changed -and -not $DryRun) {
    if (-not $NoBackup) {
      $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      $backup = "$PatchPath.bak-agent-$stamp"
      Copy-Item -LiteralPath $PatchPath -Destination $backup -Force
    }
    [IO.File]::WriteAllText($PatchPath, (($outLines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
  }
  return [pscustomobject]@{ Changed = $changed; Lines = $body; Notes = $notes; BackupPath = $backup }
}
