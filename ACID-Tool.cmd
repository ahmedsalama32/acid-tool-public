@echo off
setlocal
title ACID Tool
rem One file to install, update and run the ACID Tool.
set "REPO_URL=https://github.com/ahmedsalama32/acid-tool-public.git"

rem The tool lives next to this file: this folder if the file is inside the tool, otherwise an ACID-Tool folder beside it.
if exist "%~dp0app\server.js" (set "TOOL=%~dp0.") else (set "TOOL=%~dp0ACID-Tool")

call :findgit
if not defined GIT call :getgit
if not defined GIT (
    echo.
    echo Could not download Git automatically.
    echo Install it from https://git-scm.com then run this file again.
    pause
    exit /b 1
)

rem Use the computer's proxy for GitHub, if the network has one.
if not defined HTTPS_PROXY for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "$u=[Uri]'https://github.com'; $p=[Net.WebRequest]::GetSystemWebProxy().GetProxy($u); if ($p.Host -ne $u.Host) { $p.AbsoluteUri.TrimEnd('/') }"`) do set "HTTPS_PROXY=%%p"
if exist "%TOOL%\.git" goto run
if exist "%TOOL%\app\server.js" goto adopt
echo Downloading the ACID Tool into %TOOL% ...
git clone "%REPO_URL%" "%TOOL%" || goto failed
goto run

:adopt
rem An older copy without git: replace the program files in place.
rem Personal data stays: docs, screenshots, guides and app\config.json are not in the repository.
echo Updating the ACID Tool already in %TOOL% ...
git -C "%TOOL%" init -q -b main || goto failed
git -C "%TOOL%" remote add origin "%REPO_URL%" 2>nul
git -C "%TOOL%" fetch -q origin main || goto failed
git -C "%TOOL%" checkout -q -f -B main origin/main || goto failed
git -C "%TOOL%" branch -q --set-upstream-to=origin/main main

:run
rem start.cmd pulls the latest version, installs Node if needed and runs the tool.
call "%TOOL%\start.cmd"
exit /b

:failed
echo.
echo Download failed. Check the network and that you can open %REPO_URL%
pause
exit /b 1

:getgit
rem A private copy of Git for this tool only: no installer, no administrator prompt.
echo Git was not found. Downloading a private copy of Git for the tool (about 40 MB)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; $r=Invoke-RestMethod -UseBasicParsing https://api.github.com/repos/git-for-windows/git/releases/latest; $a=$r.assets | Where-Object { $_.name -match '^MinGit-[0-9.]+-64-bit[.]zip$' } | Select-Object -First 1; $z=Join-Path $env:TEMP 'acid-mingit.zip'; Invoke-WebRequest -UseBasicParsing $a.browser_download_url -OutFile $z; Expand-Archive $z -DestinationPath (Join-Path $env:LOCALAPPDATA 'ACID-Tool\git') -Force; Remove-Item $z"
call :findgit
exit /b

:findgit
set "GIT="
for %%g in (git.exe) do if not "%%~$PATH:g"=="" set "GIT=%%~$PATH:g"
if not defined GIT if exist "%ProgramFiles%\Git\cmd\git.exe" set "GIT=%ProgramFiles%\Git\cmd\git.exe"
if not defined GIT if exist "%LOCALAPPDATA%\Programs\Git\cmd\git.exe" set "GIT=%LOCALAPPDATA%\Programs\Git\cmd\git.exe"
if not defined GIT if exist "%LOCALAPPDATA%\ACID-Tool\git\cmd\git.exe" set "GIT=%LOCALAPPDATA%\ACID-Tool\git\cmd\git.exe"
if defined GIT for %%d in ("%GIT%") do set "PATH=%%~dpd;%PATH%"
exit /b
