@echo off
where node.exe >nul 2>&1
if errorlevel 1 (
    echo Node.js is required. Install it from https://nodejs.org/ and open this launcher again.
    pause
    exit /b 1
)
node.exe "%~dp0finalize\finalize.mjs" %*
set "brightwheelExitCode=%errorlevel%"
if "%~1"=="" pause
exit /b %brightwheelExitCode%
