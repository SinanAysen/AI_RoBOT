@echo off
title Crypto Ultimate Cockpit v8
echo ==========================================================
echo  Crypto Ultimate Cockpit v8 Baslatiliyor...
echo ==========================================================
echo.
cd /d "%~dp0"

:: Tarayiciyi 3 saniye sonra otomatik acmak icin arka planda bekletme komutu
start "" cmd /c "timeout /t 3 >nul && start http://localhost:3000"

:: Uygulamayi baslat
npm run dev
pause
