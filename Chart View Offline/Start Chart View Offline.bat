@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul
set "ROOT=%~dp0"
set "WIN_NODE=%ROOT%runtime\win-x64\node.exe"
set "WIN_NODE_ZIP=%ROOT%runtime\win-x64\node.exe.zip"

if not exist "%WIN_NODE%" (
  if exist "%WIN_NODE_ZIP%" (
    echo Extracting portable Node.js runtime offline for first launch...
    tar -xf "%WIN_NODE_ZIP%" -C "%ROOT%runtime\win-x64" >nul 2>nul
    if not exist "%WIN_NODE%" (
      powershell -NoProfile -Command "Expand-Archive -LiteralPath '%WIN_NODE_ZIP%' -DestinationPath '%ROOT%runtime\win-x64' -Force" >nul 2>nul
    )
  )
)

if exist "%WIN_NODE%" (
  set "NODE_BIN=%WIN_NODE%"
) else (
  where node >nul 2>nul
  if errorlevel 1 (
    echo [Error] Portable Node.js runtime not found in runtime\win-x64 and Node.js is not installed on system.
    pause
    exit /b 1
  )
  set "NODE_BIN=node"
)

"%NODE_BIN%" "%ROOT%app\launcher.mjs" start
if errorlevel 1 (
  echo.
  echo Failed to start Chart View Offline. See user-data\logs\server.log
  pause
  exit /b 1
)
exit /b 0
