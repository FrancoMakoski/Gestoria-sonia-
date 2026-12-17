@echo off
title Gestoria Sonia - Subir cambios al sitio
cd /d "%~dp0.."
for /f "delims=" %%B in ('git branch --show-current') do set "RAMA=%%B"
if not "%RAMA%"=="main" (
    echo No se subio nada. La rama activa no es main.
    pause
    exit /b 1
)

echo.
echo ============================================
echo    GESTORIA SONIA  -  Subir cambios
echo ============================================
echo.

echo Revisando cache de CSS, JS, fotos e iconos...
node scripts\cache-bust.js
if errorlevel 1 (
    echo.
    echo ERROR - No se pudo actualizar la version de cache.
    echo Revisa que Node.js y Git esten funcionando.
    echo.
    pause
    exit /b 1
)
echo.

echo Revisando que el contenido de las paginas de servicio este al dia...
node scripts\verificar-prerender.js
if errorlevel 1 (
    echo.
    echo No se subio nada. Corregi lo de arriba y volve a ejecutar este archivo.
    echo.
    pause
    exit /b 1
)
echo.

echo Comprobando cotizaciones, reservas y bandeja con datos de prueba...
call npm test
if errorlevel 1 (
    echo No se subio nada. Hubo errores en las pruebas.
    pause
    exit /b 1
)

echo Archivos modificados:
echo.
git status --short
echo.

echo Escribe un mensaje para los cambios:
echo Ejemplo: Mejoras mobile, footer corregido
echo.
set /p MENSAJE=Mensaje:

if "%MENSAJE%"=="" set MENSAJE=Actualizacion del sitio

echo.
echo Subiendo cambios a GitHub...
echo.

git add -A
if errorlevel 1 exit /b 1
git commit -m "%MENSAJE%"
if errorlevel 1 exit /b 1
git push origin main

echo.
if %errorlevel%==0 (
    echo OK - Cambios subidos correctamente.
    echo Hostinger revisa main cada dos minutos y prueba los cambios.
    echo Verifica la publicacion en https://gestoriasonia.ar/
) else (
    echo ERROR - Algo salio mal. Revisa tu conexion.
)

echo.
pause
