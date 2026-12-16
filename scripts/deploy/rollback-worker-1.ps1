param(
  [switch]$DryRun,
  [switch]$Yes,
  [string]$ProfileDir = '',
  [switch]$SkipConfig
)
# 一键回滚：插件目录回到最近一次 .bak-*，配置按需回到最近一次 .bak-*
# 用法：双击 rollback-worker-1.cmd（会先打印计划，确认后再改；自动化可加 -Yes）
$ErrorActionPreference = "Stop"

$profilesRoot = if ($ProfileDir) { $ProfileDir } else { Join-Path $env:USERPROFILE ".dsh\profiles" }
if (-not (Test-Path -LiteralPath $profilesRoot)) { Write-Host "找不到目录：$profilesRoot" -ForegroundColor Red; exit 1 }
$pkgs = @(Get-ChildItem -Path $profilesRoot -Recurse -Directory -Filter "dsh-job-board" -ErrorAction SilentlyContinue | Where-Object { $_.Parent.Name -eq "@wfcj" })
if (-not $pkgs) { Write-Host "没找到已安装的 @wfcj/dsh-job-board" -ForegroundColor Red; exit 1 }

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$pkgPlan = @()
foreach ($pkg in $pkgs) {
  $parent = $pkg.Parent.FullName
  $cur = $pkg.FullName
  $ver = "?"
  $pj = Join-Path $cur "package.json"
  if (Test-Path -LiteralPath $pj) { try { $ver = (Get-Content -LiteralPath $pj -Raw | ConvertFrom-Json).version } catch { } }
  $baks = @(Get-ChildItem -Path $parent -Directory -Filter "dsh-job-board.bak-*" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
  if (-not $baks) {
    Write-Host ("== " + $cur + "  (当前 " + $ver + ") -> 没有 .bak-* 备份，跳过") -ForegroundColor Yellow
    continue
  }
  $bak = $baks[0]
  $bv = "?"
  $bpj = Join-Path $bak.FullName "package.json"
  if (Test-Path -LiteralPath $bpj) { try { $bv = (Get-Content -LiteralPath $bpj -Raw | ConvertFrom-Json).version } catch { } }
  Write-Host ("[计划] 插件回滚：" + $cur + " (" + $ver + ") <- " + $bak.Name + " (" + $bv + ")")
  $pkgPlan += [pscustomobject]@{ Cur = $cur; Parent = $parent; Bak = $bak; CurVer = $ver; BakVer = $bv }
}

$cfgPlan = @()
if (-not $SkipConfig) {
  $patches = @(Get-ChildItem -Path $profilesRoot -Recurse -Filter "cordis.patch.yml" -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike "*node_modules*" })
  foreach ($pf in $patches) {
    $dir = Split-Path -Parent $pf.FullName
    # 取最近的一份备份，避免把几周前的配置覆盖回来
    $cands = @()
    foreach ($pat in @("cordis.patch.yml.bak-maint-*","cordis.patch.yml.bak-agent-*","cordis.patch.yml.bak-machine-*")) {
      $cands += Get-ChildItem -Path $dir -Filter $pat -File -ErrorAction SilentlyContinue
    }
    $cands = @($cands | Sort-Object LastWriteTime -Descending)
    if (-not $cands.Count) { continue }
    $pick = $cands[0]
    Write-Host ("[计划] 配置回滚：" + $pf.FullName + " <- " + $pick.Name)
    $cfgPlan += [pscustomobject]@{ Patch = $pf; Pick = $pick }
  }
}

if (-not $pkgPlan.Count -and -not $cfgPlan.Count) {
  Write-Host "没有可回滚的项。" -ForegroundColor Yellow
  exit 0
}

if ($DryRun) {
  Write-Host "[dry] 以上为回滚计划，未改动任何文件。" -ForegroundColor DarkGray
  exit 0
}

if (-not $Yes) {
  $ans = Read-Host "确认执行以上回滚计划？[y/N]"
  if ($ans -notmatch '^(y|yes|是|好|确认)$') {
    Write-Host "已取消，未改动任何文件。" -ForegroundColor Yellow
    exit 0
  }
}

foreach ($item in $pkgPlan) {
  $brokenName = "dsh-job-board.broken-" + $stamp
  $brokenPath = Join-Path $item.Parent $brokenName
  Rename-Item -LiteralPath $item.Cur -NewName $brokenName
  try {
    Rename-Item -LiteralPath $item.Bak.FullName -NewName "dsh-job-board"
  } catch {
    Write-Host ("   回滚失败，正在恢复原目录：" + $_.Exception.Message) -ForegroundColor Red
    if ((Test-Path -LiteralPath $brokenPath) -and -not (Test-Path -LiteralPath $item.Cur)) {
      try { Rename-Item -LiteralPath $brokenPath -NewName "dsh-job-board" } catch { }
    }
    throw
  }
  Write-Host ("   完成：现在版本 " + $item.BakVer + "；坏的那份在 " + $brokenName) -ForegroundColor Green
}

foreach ($item in $cfgPlan) {
  Copy-Item -LiteralPath $item.Patch.FullName -Destination ($item.Patch.FullName + ".before-rollback-" + $stamp) -Force -ErrorAction SilentlyContinue
  Copy-Item -LiteralPath $item.Pick.FullName -Destination $item.Patch.FullName -Force
  Write-Host ("   配置已回滚：" + $item.Patch.FullName + " <- " + $item.Pick.Name) -ForegroundColor Green
}

Write-Host ""
Write-Host "回滚完成。现在双击桌面 DSH 图标启动；如果还起不来，把弹出窗口的报错文字发我。" -ForegroundColor Cyan