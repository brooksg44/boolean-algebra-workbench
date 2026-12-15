@echo off
setlocal
rem Boolean Algebra Workbench - Windows launcher.
rem First run creates .venv with Python 3.12 (PyEDA ships a prebuilt Windows
rem package only for Python 3.12, 64-bit), installs the requirements, then
rem starts the app and opens it in your browser.

cd /d "%~dp0"
if "%PORT%"=="" set "PORT=5050"

if exist ".venv\Scripts\python.exe" goto run

echo Setting up the Python 3.12 environment (first run only)...

where uv >nul 2>nul
if %errorlevel%==0 (
    uv venv --python 3.12 .venv || goto fail
    uv pip install --python .venv\Scripts\python.exe --only-binary pyeda -r requirements.txt || goto fail
    goto run
)

py -3.12 --version >nul 2>nul
if %errorlevel%==0 (
    py -3.12 -m venv .venv || goto fail
    .venv\Scripts\python.exe -m pip install --upgrade pip >nul
    .venv\Scripts\python.exe -m pip install --only-binary pyeda -r requirements.txt || goto fail
    goto run
)

echo.
echo Python 3.12 was not found.
echo Install ONE of these, then run this file again:
echo   - uv (it fetches Python 3.12 for you):
echo       powershell -c "irm https://astral.sh/uv/install.ps1 | iex"
echo   - Python 3.12 (64-bit) from https://www.python.org/downloads/
echo.
pause
exit /b 1

:run
echo Starting Boolean Algebra Workbench at http://127.0.0.1:%PORT%
echo Press Ctrl+C in this window to stop it.
start "" /min cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:%PORT%"
".venv\Scripts\python.exe" app.py
goto :eof

:fail
echo.
echo Setup failed. Delete the .venv folder and run this file again.
echo If it keeps failing, make sure you use 64-bit Python 3.12.
if exist ".venv" rmdir /s /q .venv
pause
exit /b 1
