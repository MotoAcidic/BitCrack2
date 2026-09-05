@echo off
setlocal
cd /d "%~dp0"

echo Building BitCrack2 GUI (Windows portable .exe)...
echo If this is the first build, or fails with a "symbolic link" error,
echo re-run this script from an Administrator terminal (right-click this
echo file's shortcut, or the terminal, and choose "Run as administrator"),
echo or enable Windows Developer Mode (Settings - Privacy ^& security -
echo For developers) so this stops being needed.
echo.

call npm run gui:build
set BUILD_RESULT=%ERRORLEVEL%

echo.
if %BUILD_RESULT% EQU 0 (
  echo Build succeeded. The .exe is in the dist\ folder.
) else (
  echo Build FAILED - see the error above.
)

pause
