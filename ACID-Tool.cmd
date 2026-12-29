@echo off
setlocal
title ACID Tool
rem One file to install, update and run the ACID Tool.
set "REPO_URL="
set "LOCK=Jzc79K8ERCyK1E0w95tv6A==:6wyJckxNKzEEgZHebx90zO4Z7jWVR3m7P9r35EuTzjndGN2pDI2mfRcHQYy8hVnuHi20hqGvZjgcjHMVe4/MZw=="

rem Run from a temporary copy, because the update replaces this file too.
if /i not "%~1"=="run" (
    copy /y "%~f0" "%TEMP%\acid-tool-setup.cmd" >nul
    "%TEMP%\acid-tool-setup.cmd" run "%~dp0."
)

rem First run on this computer only: one question. The right answer unlocks the download, then it is remembered.
set "SAVED=%LOCALAPPDATA%\ACID-Tool\setup.txt"
if exist "%SAVED%" set /p REPO_URL=<"%SAVED%"
if not defined REPO_URL call :question
if not defined REPO_URL exit /b 1

rem Where the tool is: this folder if the file is inside the tool, otherwise the ACID-Tool folder beside it (made if missing).
set "HERE=%~f2"
for %%d in ("%HERE%") do set "NAME=%%~nxd"
set "TOOL=%HERE%\ACID-Tool"
if /i "%NAME%"=="ACID-Tool" set "TOOL=%HERE%"
if exist "%HERE%\app\server.js" set "TOOL=%HERE%"
if /i "%NAME%"=="app" if exist "%HERE%\server.js" for %%d in ("%HERE%\..") do set "TOOL=%%~fd"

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
set GIT_TERMINAL_PROMPT=0

rem A developer's copy is never replaced (git config acid.dev true).
set "DEV="
if exist "%TOOL%\.git" for /f %%v in ('git -C "%TOOL%" config acid.dev') do set "DEV=%%v"
if /i "%DEV%"=="true" goto run

rem Replace the program files in place, or make the folder if it is missing.
rem Personal data stays: docs, screenshots, guides and app\config.json are not in the repository.
if exist "%TOOL%\app\server.js" (echo Updating the ACID Tool in %TOOL% ...) else (echo Downloading the ACID Tool into %TOOL% ...)
if not exist "%TOOL%" mkdir "%TOOL%"
if not exist "%TOOL%\.git" git -C "%TOOL%" init -q -b main || goto failed
git -C "%TOOL%" remote add origin "%REPO_URL%" 2>nul || git -C "%TOOL%" remote set-url origin "%REPO_URL%"
git -C "%TOOL%" fetch -q origin main || goto failed
rem Changes someone made to the program files are kept in git stash.
git -C "%TOOL%" rev-parse -q --verify HEAD >nul 2>nul && git -C "%TOOL%" -c user.name=acid -c user.email=acid@localhost stash push -q >nul 2>nul
git -C "%TOOL%" checkout -q -f -B main origin/main || goto failed
git -C "%TOOL%" branch -q --set-upstream-to=origin/main main

:run
rem start.cmd pulls the latest version, installs Node if needed and runs the tool.
call "%TOOL%\start.cmd"
exit /b

:failed
if exist "%TOOL%\app\server.js" (
    echo Update failed, starting the current copy.
    goto run
)
echo.
echo Download failed. Check the network and that github.com opens, then run this file again.
pause
exit /b 1

:question
for /l %%i in (1,1,5) do if not defined REPO_URL call :ask
if not defined REPO_URL pause
exit /b

:ask
set "ANSWER="
set /p "ANSWER=Who made this app? "
if not defined ANSWER exit /b
for /f "usebackq delims=" %%u in (`powershell -NoProfile -Command "try { $p=$env:LOCK.Split(':'); $k=New-Object Security.Cryptography.Rfc2898DeriveBytes($env:ANSWER.Trim().ToLowerInvariant(),[Convert]::FromBase64String($p[0]),200000); $a=[Security.Cryptography.Aes]::Create(); $a.Key=$k.GetBytes(32); $a.IV=$k.GetBytes(16); $d=[Convert]::FromBase64String($p[1]); $t=[Text.Encoding]::UTF8.GetString($a.CreateDecryptor().TransformFinalBlock($d,0,$d.Length)); if ($t -match '[.]git$') { $t } } catch { }" ^<nul`) do set "REPO_URL=%%u"
if not defined REPO_URL (
    echo Wrong answer, try again.
    exit /b
)
if not exist "%LOCALAPPDATA%\ACID-Tool" mkdir "%LOCALAPPDATA%\ACID-Tool"
>"%SAVED%" echo %REPO_URL%
exit /b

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
