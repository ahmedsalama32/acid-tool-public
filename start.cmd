@echo off
title ACID Tool starting
cd /d "%~dp0app"

rem Stop any running copy: the server on port 4780 with its browser, then its old window.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":4780 .*LISTENING"') do (
    echo Stopping the running ACID Tool ^(PID %%p^)...
    taskkill /PID %%p /T /F >nul 2>nul
)
taskkill /FI "WINDOWTITLE eq ACID Tool (Nafeza1 sandbox)*" /T /F >nul 2>nul
timeout /t 1 /nobreak >nul

rem Get the latest version before starting (skipped if git or the network is missing).
if exist "%LOCALAPPDATA%\ACID-Tool\git\cmd\git.exe" set "PATH=%LOCALAPPDATA%\ACID-Tool\git\cmd;%PATH%"
rem Use the computer's proxy for GitHub, if the network has one.
if not defined HTTPS_PROXY for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "$u=[Uri]'https://github.com'; $p=[Net.WebRequest]::GetSystemWebProxy().GetProxy($u); if ($p.Host -ne $u.Host) { $p.AbsoluteUri.TrimEnd('/') }"`) do set "HTTPS_PROXY=%%p"
if exist "%~dp0.git" (
    where git >nul 2>nul && (
        echo Checking for updates...
        set GIT_TERMINAL_PROMPT=0
        git -C "%~dp0." pull --ff-only --quiet || echo Update skipped, starting the current copy.
    )
)

title ACID Tool (Nafeza1 sandbox)

call :findnode
if not defined NODE (
    echo Node.js was not found. Installing Node.js LTS with winget...
    winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
    call :findnode
)
if not defined NODE (
    echo.
    echo Could not install Node.js automatically.
    echo Install it from https://nodejs.org then run start.cmd again.
    pause
    exit /b 1
)

rem First run on this machine: make the local settings from the defaults.
if not exist config.json copy /y config.default.json config.json >nul

start "" http://localhost:4780
"%NODE%" server.js
pause
exit /b

:findnode
set "NODE="
where node >nul 2>nul && set "NODE=node" && exit /b
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe" && exit /b
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
exit /b
