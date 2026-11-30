@echo off
chcp 65001 >nul
setlocal
title AI Office - фоновий трекер
cd /d "%~dp0"
set "AIO_DIR=%~dp0"
if "%AIO_DIR:~-1%"=="\" set "AIO_DIR=%AIO_DIR:~0,-1%"
set "AIO_LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AI-Office-Tracker.lnk"

if not exist "%AIO_DIR%\AI-Office.exe" goto :noexe
rem Запуск прямо з архіву (тимчасова папка) - ярлик зламається, щойно Windows очистить Temp
echo "%AIO_DIR%" | findstr /i /c:"\Temp\" >nul
if not errorlevel 1 goto :temp

echo.
echo  Додаю AI Office в автозапуск Windows...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:AIO_LNK); $s.TargetPath = Join-Path $env:AIO_DIR 'AI-Office.exe'; $s.Arguments = '--headless'; $s.WorkingDirectory = $env:AIO_DIR; $s.WindowStyle = 7; $s.Description = 'AI Office background tracker'; $s.Save()"
if errorlevel 1 goto :lnkfail

echo  Запускаю фоновий трекер...
start "" /D "%AIO_DIR%" "%AIO_DIR%\AI-Office.exe" --headless
powershell -NoProfile -Command "for ($i = 0; $i -lt 30; $i++) { foreach ($p in 8765..8775) { try { $h = Invoke-RestMethod -TimeoutSec 1 ('http://127.0.0.1:' + $p + '/api/health'); if ($h.app -eq 'AI Office') { exit 0 } } catch {} }; Start-Sleep -Milliseconds 500 }; exit 1"
if errorlevel 1 goto :nostart

echo.
echo  ============================================================
echo   Готово! Трекер запущено і додано в автозапуск.
echo   Тепер відкрийте project.json у Wallpaper Engine.
echo  ============================================================
echo.
echo  Wallpaper Engine: «Відкрити шпалери» - «Відкрити з файлу» - project.json з цієї папки:
echo    %AIO_DIR%
echo  Без Wallpaper Engine просто запустіть AI-Office.exe - відкриється вікно офісу.
echo.
pause
exit /b 0

:noexe
echo.
echo  Не знайдено AI-Office.exe поруч із цим файлом.
echo  Розпакуйте весь архів AI-Office-v3.0.zip і запустіть цей файл з розпакованої папки.
echo.
pause
exit /b 1

:temp
echo.
echo  Схоже, ви запустили файл прямо з архіву - з тимчасової папки:
echo    %AIO_DIR%
echo  Спершу розпакуйте архів у постійне місце, наприклад C:\AI-Office,
echo  і запустіть 1_Увімкнути_фоновий_трекер.bat уже звідти.
echo.
pause
exit /b 1

:lnkfail
echo.
echo  Не вдалося створити ярлик автозапуску:
echo    %AIO_LNK%
echo  Трекер можна запускати вручну: AI-Office.exe --headless
echo.
pause
exit /b 1

:nostart
echo.
echo  Ярлик автозапуску створено, але трекер не відповів за 15 секунд.
echo  Подивіться журнал ai_office.log у цій папці або просто запустіть AI-Office.exe.
echo.
pause
exit /b 1
