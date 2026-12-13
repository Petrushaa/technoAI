@echo off
rem Установка TechnoAI для Windows. Запускать двойным щелчком.
chcp 65001 >nul
cd /d "%~dp0"
if not exist web\node_modules\next (
  echo [1/2] Пакеты сайта...
  call npm --prefix web ci || goto fail
) else (echo [1/2] Пакеты сайта уже стоят.)
echo [2/2] Python и библиотеки сервера...
if not exist .venv\Scripts\python.exe (
  py -3 -m venv .venv 2>nul || python -m venv .venv || goto fail
)
.venv\Scripts\python.exe -m pip install -q -r backend\requirements.txt || goto fail
echo.
echo Готово. Теперь запускай Launch-TechnoAI.cmd
pause
exit /b 0
:fail
echo.
echo Установка не удалась. Пришли текст ошибки выше.
pause
exit /b 1
