@echo off
setlocal
set "PS=%~dp0repair-team-block.ps1"
echo === Repair team block (worker config for this machine) ===
where pwsh >nul 2>nul
if errorlevel 1 (
  echo [fallback] pwsh not found, using Windows PowerShell 5.1 ...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS%" -FixDep -Restart
) else (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%PS%" -FixDep -Restart
)
echo.
echo Exit code: %ERRORLEVEL%
pause
