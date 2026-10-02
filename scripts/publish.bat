@echo off
rem ===========================================================================
rem  Release V.I.P.E.R. Supervisor Edition to GitHub Releases.
rem
rem  Usage (from anywhere):   scripts\publish.bat
rem
rem  Expected sequence before running this:
rem      npm version <x.y.z> --no-git-tag-version
rem      git commit -am "Release <x.y.z>"
rem      git tag v<x.y.z>
rem      git push origin master
rem      git push origin v<x.y.z>      <-- the tag MUST be on the remote first
rem
rem  The token is read from the OS keyring (service "workshop", key
rem  VIPER_GITHUB_TOKEN) into GH_TOKEN for the life of this script only. Echo
rem  stays off so it never reaches the console or a log, and it is passed to
rem  child processes through the environment rather than on a command line,
rem  where it would be visible in the process list.
rem ===========================================================================
setlocal
cd /d "%~dp0.."

for /f "delims=" %%i in ('uvx --quiet keyring get workshop VIPER_GITHUB_TOKEN 2^>nul') do set "GH_TOKEN=%%i"
if "%GH_TOKEN%"=="" (
  echo.
  echo   VIPER_GITHUB_TOKEN not found in the keyring.
  echo   Add it in Workshop ^(Secrets^) or run:  uvx keyring set workshop VIPER_GITHUB_TOKEN
  echo.
  exit /b 1
)

node scripts\release-guard.mjs
if errorlevel 1 exit /b 1

call npm run release
if errorlevel 1 (
  echo.
  echo   BUILD/PUBLISH FAILED -- see the output above.
  exit /b 1
)

node scripts\verify-release.mjs
if errorlevel 1 exit /b 1

endlocal
