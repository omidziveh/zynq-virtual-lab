@echo off
REM Double-click launcher for the virtual AXPZ7010 lab.
REM Starts the local simulator server and opens the page in your browser.

setlocal
cd /d "%~dp0"

where python >nul 2>&1
if errorlevel 1 (
  echo Python was not found on PATH.
  pause
  exit /b 1
)

echo Starting the virtual board simulator...
start "" http://127.0.0.1:8765/
python server.py 8765

REM keep the window open if the server stops unexpectedly
echo.
echo Server stopped.
pause
