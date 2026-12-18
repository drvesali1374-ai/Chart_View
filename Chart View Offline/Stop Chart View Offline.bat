@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul
set "ROOT=%~dp0"
set "WIN_NODE=%ROOT%runtime\win-x64\node.exe"
if exist "%WIN_NODE%" (
  set "NODE_BIN=%WIN_NODE%"
) else (
  set "NODE_BIN=node"
)
"%NODE_BIN%" "%ROOT%app\launcher.mjs" stop
if errorlevel 1 pause
exit /b 0
