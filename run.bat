@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    where py >nul 2>nul
    if not errorlevel 1 (
        py -3 -m venv .venv
    ) else (
        where python >nul 2>nul
        if errorlevel 1 goto :python_missing
        python -m venv .venv
    )
    if errorlevel 1 goto :setup_failed
)

".venv\Scripts\python.exe" -c "import flask" >nul 2>nul
if errorlevel 1 (
    ".venv\Scripts\python.exe" -m pip install -r Backend\requirements.txt
    if errorlevel 1 goto :setup_failed
)

echo Starting the Flask app at http://127.0.0.1:5000
".venv\Scripts\python.exe" Backend\app.py
goto :end

:python_missing
echo Python 3.9 or newer is required. Install Python and enable the Python launcher, then run this file again.
pause
exit /b 1

:setup_failed
echo Could not set up the Flask app. Check the Python installation and internet connection, then try again.
pause
exit /b 1

:end
endlocal
