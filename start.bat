@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal

rem 1) uv: сам завантажить Python і залежності (рекомендовано)
where uv >nul 2>nul
if not errorlevel 1 goto :run_uv

rem 2) справжній Python (py-launcher або python, але не заглушка Microsoft Store)
py -3 -c "import sys" >nul 2>nul
if not errorlevel 1 (
  set "PY=py -3"
  goto :run_py
)
python -c "import sys" >nul 2>nul
if not errorlevel 1 (
  set "PY=python"
  goto :run_py
)

echo Не знайдено ні uv, ні Python 3.
echo Встановіть uv:   winget install astral-sh.uv
echo або Python:      winget install Python.Python.3.12
pause
exit /b 1

:run_uv
uv run --no-project --with-requirements requirements.txt python tracker.py %*
if errorlevel 1 pause
exit /b

:run_py
%PY% -c "import psutil, pygetwindow, pynput" >nul 2>nul
if errorlevel 1 %PY% -m pip install -r requirements.txt
%PY% tracker.py %*
if errorlevel 1 pause
exit /b
