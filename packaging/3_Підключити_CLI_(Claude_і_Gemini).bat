@echo off
chcp 65001 >nul
setlocal
title AI Office - підключення Claude Code і Gemini CLI
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto :nonode
if not exist "integrations\setup.js" goto :nosetup

set "FOUND=0"
where claude >nul 2>nul
if errorlevel 1 goto :noclaude
set "FOUND=1"
echo.
echo  === Claude Code знайдено - підключаю hooks AI Office ===
echo  Майстер покаже зміни й спитає підтвердження; settings.json буде збережено в резервну копію.
node integrations\setup.js install claude
goto :gemini
:noclaude
echo.
echo  Claude Code не знайдено - пропускаю.

:gemini
where gemini >nul 2>nul
if errorlevel 1 goto :nogemini
set "FOUND=1"
echo.
echo  === Gemini CLI знайдено - підключаю hooks AI Office ===
node integrations\setup.js install gemini
goto :summary
:nogemini
echo.
echo  Gemini CLI не знайдено - пропускаю.

:summary
echo.
if "%FOUND%"=="0" goto :nothing
echo  === Поточний стан інтеграцій ===
node integrations\setup.js status
echo.
echo  Перезапустіть Claude Code / Gemini CLI, щоб hooks почали працювати.
echo  Не переносьте папку AI Office після підключення - hooks запам'ятовують її шлях.
echo  Якщо перенесли - запустіть цей файл ще раз з нового місця.
echo.
pause
exit /b 0

:nothing
echo  На цьому ПК немає ні Claude Code, ні Gemini CLI - підключати нічого.
echo  Для ChatGPT / Gemini / Claude у браузері є розширення: integrations\browser-extension\README.md
echo.
pause
exit /b 0

:nonode
echo.
echo  Node.js не знайдено. Він потрібен для hooks Claude Code / Gemini CLI.
echo  Встановіть його командою:  winget install OpenJS.NodeJS.LTS
echo  і запустіть цей файл ще раз.
echo.
pause
exit /b 1

:nosetup
echo.
echo  Не знайдено integrations\setup.js - розпакуйте архів повністю.
echo.
pause
exit /b 1
