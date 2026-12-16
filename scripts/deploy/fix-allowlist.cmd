@echo off
setlocal
set "PS=%~dp0fix-allowlist.ps1"
echo === Fix worker.agentAllowlist in profile patch files ===
pwsh -NoProfile -ExecutionPolicy Bypass -File "%PS%" -Force -Restart
if errorlevel 1 (
  echo.
  echo [fallback] pwsh failed or missing, try Windows PowerShell 5.1 ...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS%" -Force -Restart
)
echo.
echo Done. A report was written to the diag directory (%DSH_DIAG_DIR% or \\fileserver\share\_diag) if reachable.
pause
