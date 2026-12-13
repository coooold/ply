@echo off
setlocal EnableExtensions DisableDelayedExpansion

set "exitCode=1"
pushd "%~dp0"
if errorlevel 1 (
    echo Could not open the Ply2 repository folder.
    goto finish
)

where npm.cmd >nul 2>&1
if errorlevel 1 (
    echo npm.cmd was not found. Install Node.js 24 and add it to PATH.
    goto restoreDirectory
)

echo Installing dependencies from package-lock.json...
call npm.cmd ci
set "exitCode=%errorlevel%"
if not "%exitCode%"=="0" (
    echo Dependency installation failed with exit code %exitCode%.
    goto restoreDirectory
)

echo Building Ply2 for Windows...
call npm.cmd run package
set "exitCode=%errorlevel%"
if "%exitCode%"=="0" (
    echo Package ready: "%CD%\artifacts\Ply2.exe"
) else (
    echo Packaging failed with exit code %exitCode%.
)

:restoreDirectory
popd

:finish
if /i not "%~1"=="/no-pause" pause
exit /b %exitCode%
