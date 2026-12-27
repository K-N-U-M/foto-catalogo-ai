@echo off
chcp 65001 >nul
title FotoCatálogo IA - Servidor Local

if not exist ".venv\Scripts\python.exe" (
    echo [AVISO] No se encontro el entorno virtual .venv.
    echo Ejecuta primero "instalar_windows.bat".
    pause
    exit /b 1
)

call ".venv\Scripts\activate.bat"
python run.py
if errorlevel 1 (
    echo.
    echo [ERROR] El servidor se detuvo con un error.
    pause
)
