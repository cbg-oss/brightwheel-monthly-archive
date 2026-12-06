@echo off
where node.exe >nul 2>&1
if errorlevel 1 (
    echo Node.js is required for this local repair.
    pause
    exit /b 1
)
node.exe "%~dp0repair.mjs" %* --apply
set "brightwheelExitCode=%errorlevel%"
pause
exit /b %brightwheelExitCode%
