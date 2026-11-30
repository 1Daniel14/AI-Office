@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Python: логіка трекінгу та HTTP API ===
uv run --no-project --python 3.12 --with-requirements requirements.txt python -m unittest discover -s tests -v
if errorlevel 1 goto :fail
echo.
echo === JavaScript: синтаксис ===
for %%f in (game.js integrations\common\*.js integrations\claude\*.js integrations\gemini\*.js integrations\browser-extension\*.js) do (
  node --check "%%f" || goto :fail
)
echo === JavaScript: тести ===
node --test tests/js/
if errorlevel 1 goto :fail
echo.
echo УСІ ТЕСТИ ПРОЙДЕНО
exit /b 0
:fail
echo.
echo ТЕСТИ НЕ ПРОЙДЕНО
exit /b 1
