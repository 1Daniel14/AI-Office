@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
title AI OFFICE - налаштування інтеграцій

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js не знайдено. Він потрібен для hooks Claude Code / Gemini CLI.
  echo  Встановіть:  winget install OpenJS.NodeJS.LTS
  echo  і запустіть цей файл ще раз.
  echo.
  pause
  exit /b 1
)

:menu
echo.
echo  ==================================================
echo    AI OFFICE v2.1.1 - налаштування інтеграцій
echo  ==================================================
echo    1. Перевірити стан усіх інтеграцій
echo    2. Підключити Claude Code
echo    3. Підключити Gemini CLI
echo    4. Інструкція: браузерне розширення
echo    5. Відключити інтеграцію Claude Code
echo    6. Відключити інтеграцію Gemini CLI
echo    7. Вихід
echo  ==================================================
set "CH="
set /p "CH=  Оберіть дію [1-7]: "
if "%CH%"=="1" node integrations\setup.js status & goto :pause
if "%CH%"=="2" node integrations\setup.js install claude & goto :pause
if "%CH%"=="3" node integrations\setup.js install gemini & goto :pause
if "%CH%"=="4" node integrations\setup.js browser & goto :pause
if "%CH%"=="5" node integrations\setup.js uninstall claude & goto :pause
if "%CH%"=="6" node integrations\setup.js uninstall gemini & goto :pause
if "%CH%"=="7" exit /b 0
echo  Невідомий вибір: "%CH%"
goto :menu

:pause
echo.
pause
goto :menu
