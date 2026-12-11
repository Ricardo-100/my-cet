@echo off
setlocal EnableExtensions
title CET Translation Trainer
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found. Install Node.js 20 or newer first.
    pause
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm was not found. Check your Node.js installation.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [INFO] Installing dependencies for the first run...
    call npm install
    if errorlevel 1 (
        echo [ERROR] Dependency installation failed. Check your network and retry.
        pause
        exit /b 1
    )
)

if not exist ".env.local" (
    if exist ".env.example" (
        copy /y ".env.example" ".env.local" >nul
        echo [INFO] Created .env.local. Set STEPFUN_API_KEY and restart to enable AI grading.
    ) else (
        echo [WARN] .env.local is missing. AI grading will not work.
    )
)

if not defined PORT set "PORT=3000"
echo [START] CET Translation Trainer: http://localhost:%PORT%
echo [INFO] Press Ctrl+C to stop the server.

if not defined NO_BROWSER start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 4; Start-Process 'http://localhost:%PORT%'"
call npm run dev
echo.
echo [INFO] Server stopped.
pause
