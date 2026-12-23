@echo off
setlocal
title KittyBro
cd /d "%~dp0"
set "LOG=%~dp0launch-cmd.log"
echo [%date% %time%] launcher start > "%LOG%"

set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE (
  echo Node.js 18+ not found. Please install Node.js first.
  pause
  exit /b 1
)

if exist "node_modules\electron\dist\electron.exe" if exist "node_modules\vite\bin\vite.js" goto deps_ok
echo Installing dependencies...
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
call npm install >> "%LOG%" 2>&1
if errorlevel 1 (
  echo npm install failed. See launch-cmd.log
  pause
  exit /b 1
)

:deps_ok
echo Building UI...
"%NODE%" "node_modules\vite\bin\vite.js" build >> "%LOG%" 2>&1
if errorlevel 1 (
  echo UI build failed. See launch-cmd.log
  pause
  exit /b 1
)

echo Launching KittyBro...
"node_modules\electron\dist\electron.exe" . >> "%LOG%" 2>&1
exit /b 0
