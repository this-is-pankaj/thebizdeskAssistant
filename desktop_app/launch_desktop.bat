@echo off
setlocal
set "APP_DIR=%~dp0.."
set "PYTHONW=%APP_DIR%\extractor\.venv\Scripts\pythonw.exe"
if exist "%PYTHONW%" (
    start "" "%PYTHONW%" "%APP_DIR%\desktop_app\app.py"
) else (
    start "" pythonw "%APP_DIR%\desktop_app\app.py"
)
