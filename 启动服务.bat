@echo off
setlocal
title My Checklist

cd /d "%~dp0"

echo.
echo ========================================
echo        My Checklist - Start Server
echo ========================================
echo.

where node.exe >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found.
    echo Install Node.js 24 or later first.
    exit /b 1
)

where npm.cmd >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm.cmd was not found.
    echo Reinstall Node.js 24 or later.
    exit /b 1
)

powershell.exe -NoProfile -Command ^
  "try { $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/v1/health' -TimeoutSec 2; if ($health.status -eq 'ok') { exit 0 } } catch {}; exit 1"
if not errorlevel 1 (
    echo [INFO] The service is already running.
    echo Open: http://127.0.0.1:8787
    exit /b 0
)

if not exist "node_modules\" (
    echo [1/4] Installing dependencies...
    call npm.cmd install --no-audit --no-fund
    if errorlevel 1 (
        echo [ERROR] Dependency installation failed.
        exit /b 1
    )
) else (
    echo [1/4] Dependencies are ready.
)

if not exist ".env" (
    echo [2/4] Generating local security configuration...
    node.exe "scripts\generate-env.mjs"
    if errorlevel 1 (
        echo [ERROR] Configuration generation failed.
        exit /b 1
    )
) else (
    echo [2/4] Security configuration is ready.
)

echo [3/4] Building the latest version...
call npm.cmd run build
if errorlevel 1 (
    echo [ERROR] Build failed.
    exit /b 1
)

echo [4/4] Starting the service...
echo.
echo Open: http://127.0.0.1:8787
echo Press Ctrl+C to stop the service.
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-server.ps1"
set "APP_EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%APP_EXIT_CODE%"=="0" echo [ERROR] Service exited with code %APP_EXIT_CODE%.
exit /b %APP_EXIT_CODE%
