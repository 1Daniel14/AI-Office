@echo off
chcp 65001 >nul
setlocal
title AI Office - вимкнути автозапуск
set "AIO_LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AI-Office-Tracker.lnk"

echo.
if exist "%AIO_LNK%" goto :del
echo  Ярлика автозапуску не було - нічого прибирати.
goto :stop
:del
del /f /q "%AIO_LNK%"
if exist "%AIO_LNK%" goto :delfail
echo  Ярлик автозапуску видалено.

:stop
rem Зупиняємо лише фоновий трекер (AI-Office.exe --headless); звичайне вікно офісу, якщо відкрите, не чіпаємо
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'AI-Office.exe' -and $_.CommandLine -match '--headless' }); if (-not $p.Count) { exit 3 }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; exit 0"
if errorlevel 3 goto :notrunning
echo  Фоновий трекер зупинено.
goto :done
:notrunning
echo  Фоновий трекер не був запущений.

:done
echo.
echo  Готово. Увімкнути знову: 1_Увімкнути_фоновий_трекер.bat
echo.
pause
exit /b 0

:delfail
echo  Не вдалося видалити ярлик:
echo    %AIO_LNK%
echo  Видаліть його вручну: Win+R - shell:startup
echo.
pause
exit /b 1
