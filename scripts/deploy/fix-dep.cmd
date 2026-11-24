@echo off
setlocal
set "PS=%~dp0repair-team-block.ps1"
echo === Fix profile dependency pin only (no restart) ===
where pwsh >nul 2>nul
if errorlevel 1 (
  echo [fallback] pwsh not found, using Windows PowerShell 5.1 ...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS%" -FixDep
) else (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%PS%" -FixDep
)
echo.
echo Exit code: %ERRORLEVEL%
pause
