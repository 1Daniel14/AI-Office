@echo off
chcp 65001 >nul
cd /d "%~dp0"

where uv >nul 2>nul
if errorlevel 1 (
  echo uv не знайдено. Встановіть: winget install astral-sh.uv
  pause
  exit /b 1
)

rem --noconsole: без чорного вікна; лог пишеться в ai_office.log поруч із .exe
rem Для відладки з консоллю: build_exe.bat console
set "MODE=--noconsole"
if /i "%~1"=="console" set "MODE=--console"

uv run --no-project --python 3.12 --with-requirements requirements.txt --with pyinstaller ^
  pyinstaller --noconfirm --clean --onefile %MODE% --name AI-Office ^
  --add-data "index.html;." --add-data "game.js;." --add-data "sound.js;." --add-data "editor.js;." --add-data "progression.js;." --add-data "dialogues.json;." ^
  --hidden-import activity --hidden-import stats --hidden-import sqlite3 --hidden-import pynput.keyboard._win32 --hidden-import pynput.mouse._win32 ^
  --exclude-module tkinter --exclude-module webview ^
  tracker.py
if errorlevel 1 (
  echo.
  echo ЗБІРКА НЕ ВДАЛАСЯ
  pause
  exit /b 1
)

echo.
echo Готово: %~dp0dist\AI-Office.exe
