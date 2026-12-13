@echo off
rem Перезапуск TechnoAI: закрывает то, что занимает порты 3000 и 8010, и запускает эту папку.
chcp 65001 >nul
cd /d "%~dp0"
echo Кто сейчас занимает порты 3000 и 8010:
powershell -NoProfile -Command "Get-NetTCPConnection -State Listen -LocalPort 3000,8010 -ErrorAction SilentlyContinue | ForEach-Object { $p=Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; \"  порт $($_.LocalPort): $($p.ProcessName) (PID $($_.OwningProcess)) $($p.Path)\" }"
echo Закрываю их...
powershell -NoProfile -Command "Get-NetTCPConnection -State Listen -LocalPort 3000,8010 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"
timeout /t 2 >nul
node Launch-TechnoAI.mjs
if errorlevel 1 pause
