@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Missing Python environment. See backend\README.md
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m backend.desktop
if errorlevel 1 pause
