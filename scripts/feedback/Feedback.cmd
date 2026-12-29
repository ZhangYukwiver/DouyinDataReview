@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
if not exist "runtime\node.exe" (
  echo Please extract the complete Windows x64 package first.
  pause
  exit /b 1
)
"runtime\node.exe" "scripts\feedback\windows.mjs"
set "result=%errorlevel%"
popd
pause
exit /b %result%
