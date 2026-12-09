@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
rem Релізний пакет «під ключ»: release\AI-Office-v<VER>\ + release\AI-Office-v<VER>.zip
rem   build_release.bat          - зібрати EXE, лише якщо його немає або він старший за вихідні файли
rem   build_release.bat rebuild  - завжди перезібрати EXE
set "VER=3.1"
set "NAME=AI-Office-v%VER%"
set "OUT=release\%NAME%"
set "ZIP=release\%NAME%.zip"

rem --- 1. Свіжий dist\AI-Office.exe ---
if /i "%~1"=="rebuild" goto :build
if not exist "dist\AI-Office.exe" goto :build
powershell -NoProfile -Command "$exe = (Get-Item 'dist\AI-Office.exe').LastWriteTime; $src = Get-Item tracker.py, activity.py, stats.py, index.html, game.js, sound.js, editor.js, progression.js, dialogues.json; if ($src | Where-Object { $_.LastWriteTime -gt $exe }) { exit 1 }; exit 0"
if errorlevel 1 (
  echo dist\AI-Office.exe старший за вихідні файли - перезбираю.
  goto :build
)
echo dist\AI-Office.exe актуальний - збірку пропущено.
goto :copy

:build
echo === Збірка dist\AI-Office.exe ===
call "%~dp0build_exe.bat"
if errorlevel 1 goto :fail
if not exist "dist\AI-Office.exe" goto :fail

:copy
rem --- 2. Чиста папка релізу ---
echo === Копіювання файлів у %OUT% ===
if exist release rmdir /s /q release
if exist release goto :fail
mkdir "%OUT%" || goto :fail

copy /y "dist\AI-Office.exe" "%OUT%\" >nul || goto :fail
rem Інтерфейс для Wallpaper Engine (у самому EXE ці файли вже вбудовані); dialogues.json поруч із EXE - репліки користувача
for %%f in (project.json index.html game.js sound.js editor.js progression.js dialogues.json README.md) do (
  copy /y "%%f" "%OUT%\" >nul || goto :fail
)
robocopy "integrations" "%OUT%\integrations" /E /XD __pycache__ node_modules /XF *.pyc *.log /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto :fail
rem Скрипти й інструкція для друзів
copy /y "packaging\*.bat" "%OUT%\" >nul || goto :fail
copy /y "packaging\*.txt" "%OUT%\" >nul || goto :fail

rem --- 3. Архів і перевірка вмісту ---
echo === Пакування %ZIP% ===
powershell -NoProfile -ExecutionPolicy Bypass -Command "Compress-Archive -Path '%OUT%' -DestinationPath '%ZIP%' -CompressionLevel Optimal -Force"
if errorlevel 1 goto :fail
if not exist "%ZIP%" goto :fail

echo === Перевірка архіву ===
powershell -NoProfile -ExecutionPolicy Bypass -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [IO.Compression.ZipFile]::OpenRead((Resolve-Path '%ZIP%')); $names = $z.Entries | ForEach-Object { $_.FullName -replace '\\', '/' }; $z.Dispose(); $need = 'AI-Office.exe','project.json','index.html','game.js','sound.js','editor.js','progression.js','dialogues.json','README.md','integrations/setup.js','integrations/claude/ai_office_hook.js','integrations/gemini/ai_office_hook.js','integrations/codex/ai_office_hook.js','integrations/antigravity/ai_office_hook.js','integrations/browser-extension/manifest.json','1_Увімкнути_фоновий_трекер.bat','2_Вимкнути_автозапуск.bat','3_Підключити_CLI_(Claude_і_Gemini).bat','ЯК_ЗАПУСТИТИ.txt'; $miss = $need | Where-Object { ('%NAME%/' + $_) -notin $names }; if ($miss) { 'БРАКУЄ: ' + ($miss -join ', '); exit 1 }; 'У архіві ' + $names.Count + ' записів, усі потрібні файли на місці.'"
if errorlevel 1 goto :fail

for %%z in ("%ZIP%") do echo.& echo Готово: %%~fz  (%%~zz байт)
exit /b 0

:fail
echo.
echo ЗБІРКА РЕЛІЗУ НЕ ВДАЛАСЯ
exit /b 1
