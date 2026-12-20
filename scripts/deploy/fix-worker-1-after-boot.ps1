param([string]$Version = "", [string]$ExpectedSha256 = "")
# worker-1 开机后的一键恢复：回滚配置备份 -> 装指定版本（默认自动选同目录最新包）-> 重启 DSH
# 用法：双击 fix-worker-1-after-boot.cmd（同目录需有 <包名>.sha256 或设 $env:DSH_PKG_SHA256）；或 pwsh -File fix-worker-1-after-boot.ps1 -Version 2.10.3 -ExpectedSha256 <64位hex>
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

$homeDir = if ($env:USERPROFILE) { $env:USERPROFILE } elseif ($env:HOME) { $env:HOME } else { "" }
if (-not $homeDir) { Write-Host "找不到用户主目录（USERPROFILE/HOME 为空）" -ForegroundColor Red; exit 1 }
$profiles = [IO.Path]::Combine($homeDir, ".dsh", "profiles")
if (-not (Test-Path -LiteralPath $profiles)) { Write-Host "找不到 profile 目录：$profiles" -ForegroundColor Red; exit 1 }

$patches = Get-ChildItem -Path $profiles -Recurse -Filter "cordis.patch.yml" -File -ErrorAction SilentlyContinue
if (-not $patches) { Write-Host "找不到 cordis.patch.yml" -ForegroundColor Red; exit 1 }

foreach ($p in $patches) {
  Write-Host ("profile: " + $p.FullName)
  $dir = Split-Path -Parent $p.FullName
  $baks = Get-ChildItem -Path $dir -Filter "cordis.patch.yml.bak-maint-*" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime
  if ($baks) {
    $oldest = $baks[0]
    Copy-Item -LiteralPath $oldest.FullName -Destination $p.FullName -Force
    Write-Host ("  已用最早的维护备份回滚：" + $oldest.Name) -ForegroundColor Yellow
  } else {
    Write-Host "  没有 .bak-maint-* 备份（配置没被改过，跳过）"
  }
}

$tgz = ""
if ($Version) {
  $tgz = Join-Path $here ("wfcj-dsh-job-board-" + $Version + ".tgz")
  if (-not (Test-Path -LiteralPath $tgz)) {
    $zip = Join-Path $here ("wfcj-dsh-job-board-" + $Version + ".zip")
    if (Test-Path -LiteralPath $zip) { $tgz = $zip }
  }
} else {
  $cands = @(Get-ChildItem -LiteralPath $here -ErrorAction SilentlyContinue | Where-Object { -not $_.PSIsContainer -and $_.Name -match '^wfcj-dsh-job-board-\d+\.\d+\.\d+\.(tgz|zip)$' })
  if ($cands.Count -gt 0) {
    $pick = $cands | Sort-Object { [version]([regex]::Match($_.Name, '(\d+\.\d+\.\d+)').Groups[1].Value) } -Descending | Select-Object -First 1
    $tgz = $pick.FullName
    $Version = [regex]::Match($pick.Name, '(\d+\.\d+\.\d+)').Groups[1].Value
  }
}
if (-not $tgz -or -not (Test-Path -LiteralPath $tgz)) { Write-Host ("找不到包（目录：$here，版本：" + $(if ($Version) { $Version } else { '自动' }) + "）") -ForegroundColor Red; exit 1 }
Write-Host ""
Write-Host ("下一步：安装 " + $Version + " 并重启 DSH") -ForegroundColor Cyan
$upArgs = @{ Yes = $true; Tarball = $tgz }
if ($ExpectedSha256) { $upArgs.ExpectedSha256 = $ExpectedSha256 }
$global:LASTEXITCODE = 0
& (Join-Path $here "upgrade-worker.ps1") @upArgs
if ($LASTEXITCODE -ne 0) {
  Write-Host ("升级失败（exit=" + $LASTEXITCODE + "），未完成恢复。") -ForegroundColor Red
  exit $LASTEXITCODE
}

Write-Host ""
Write-Host "完成。回到主机面板确认 worker-1 在线、插件版本对应。" -ForegroundColor Green
