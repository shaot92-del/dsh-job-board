@echo off
setlocal
set "PS=%~dp0enable-exec-allowlist.ps1"
if not exist "%PS%" ( echo missing "%PS%" & pause & exit /b 1 )
where pwsh >nul 2>nul
if errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS%" -Force -Restart
) else (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%PS%" -Force -Restart
)
pause
