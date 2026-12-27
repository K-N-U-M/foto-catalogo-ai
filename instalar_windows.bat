@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

title Instalador de FotoCatálogo IA (Windows)
echo =====================================================================
echo   FotoCatálogo IA - Instalador para Windows
echo   Arquitectura Ultraligera (A) + Arquitectura Híbrida ONNX CLIP (B)
echo =====================================================================
echo.

where python >nul 2>&1
if errorlevel 1 (
    echo [ERROR] No se encontro Python en el PATH.
    echo Instala Python 3.11 o 3.12 desde https://www.python.org/downloads/
    echo y marca la casilla "Add python.exe to PATH".
    pause
    exit /b 1
)

python --version
echo.

if not exist ".venv" (
    echo [1/3] Creando entorno virtual .venv...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] No se pudo crear el entorno virtual.
        pause
        exit /b 1
    )
) else (
    echo [1/3] Entorno virtual .venv ya existente, reutilizando...
)

call ".venv\Scripts\activate.bat"
echo.
echo [2/3] Actualizando pip...
python -m pip install --upgrade pip

echo.
echo Selecciona el modo de instalacion:
echo   [1] Arquitectura Ultraligera (rapida, solo APIs + duplicados locales)
echo   [2] Ambas Arquitecturas - CPU i7 (Ultraligera + Hibrida ONNX CLIP en CPU)
echo   [3] Ambas Arquitecturas - GPU Windows DirectML (Ultraligera + Hibrida con GPU)
echo.
set /p OPCION="Introduce tu opcion (1, 2 o 3) [por defecto 2]: "
if "%OPCION%"=="" set OPCION=2

echo.
echo [3/3] Instalando dependencias...
if "%OPCION%"=="1" (
    python -m pip install -r requirements-base.txt
) else if "%OPCION%"=="3" (
    python -m pip install -r requirements-hybrid-gpu-win.txt
) else (
    python -m pip install -r requirements-hybrid.txt
)

if errorlevel 1 (
    echo.
    echo [AVISO] Hubo un error instalando dependencias.
    echo Si fallaste en la opcion 3 (GPU DirectML), prueba a ejecutar de nuevo con la opcion 2 (CPU i7).
    pause
    exit /b 1
)

echo.
echo =====================================================================
echo   Instalacion completada con exito.
echo   Ejecuta "iniciar_windows.bat" para abrir la aplicacion.
echo =====================================================================
pause
