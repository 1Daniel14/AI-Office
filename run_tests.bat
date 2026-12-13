@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Python: логіка трекінгу, HTTP API, процеси, регресії ===
uv run --no-project --python 3.12 --with-requirements requirements.txt python -m unittest discover -s tests -v
if errorlevel 1 goto :fail
echo.
echo === JavaScript: синтаксис ===
for %%f in (game.js sound.js editor.js progression.js integrations\*.js integrations\common\*.js integrations\claude\*.js integrations\gemini\*.js integrations\codex\*.js integrations\antigravity\*.js integrations\browser-extension\*.js tests\js\*.js tests\e2e\*.js) do (
  node --check "%%f" || goto :fail
)
echo === JavaScript: тести ===
node --test tests/js/
if errorlevel 1 goto :fail
if /i not "%~1"=="e2e" goto :ok
echo.
echo === E2E: розширення у справжньому Edge/Chrome (локальна заглушка сайтів) ===
node tests\e2e\run_extension_e2e.js
if errorlevel 1 goto :fail
:ok
echo.
echo УСІ ТЕСТИ ПРОЙДЕНО
exit /b 0
:fail
echo.
echo ТЕСТИ НЕ ПРОЙДЕНО
exit /b 1
