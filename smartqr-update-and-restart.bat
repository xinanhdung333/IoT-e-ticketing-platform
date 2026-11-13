@echo off
setlocal EnableExtensions
REM SmartQR: stop app services, apply new DB migrations (safe: migrate deploy never resets data),
REM regenerate Prisma client, then start api / services / web / scanner again. Log: restart-log.txt
cd /d "%~dp0"
set "LOG=%~dp0restart-log.txt"
echo ==== %date% %time% ==== > "%LOG%"

REM Each service reads its own .env files (apps\api\.env, packages\database\.env), same as npm run dev.

echo [1/4] Stopping app services (ports 4000 3000 3003 3004 3005 3100)...
echo [1/4] stop >> "%LOG%"
for %%P in (4000 3000 3003 3004 3005 3100) do (
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%%P .*LISTENING"') do taskkill /F /T /PID %%p >> "%LOG%" 2>&1
)
timeout /t 3 /nobreak >nul

echo [2/4] Applying migrations (prisma migrate deploy)...
echo [2/4] migrate deploy >> "%LOG%"
call npm run db:migrate:deploy >> "%LOG%" 2>&1
if errorlevel 1 (echo MIGRATE_FAILED >> "%LOG%" & echo Migration failed - see restart-log.txt & pause & exit /b 1)

echo [3/4] Generating Prisma client...
echo [3/4] generate >> "%LOG%"
call npm run db:generate >> "%LOG%" 2>&1
if errorlevel 1 (echo GENERATE_FAILED >> "%LOG%" & echo Prisma generate failed - see restart-log.txt & pause & exit /b 1)

echo [4/4] Starting services...
echo [4/4] start >> "%LOG%"
start "SmartQR Ticket :3003" cmd /k "set PORT=3003&& npm run dev -w @smartqr/ticket-service"
start "SmartQR Rental :3004" cmd /k "set PORT=3004&& npm run dev -w @smartqr/rental-service"
start "SmartQR QR :3005" cmd /k "set PORT=3005&& npm run dev -w @smartqr/qr-service"
start "SmartQR API :4000" cmd /k "set PORT=4000&& npm run dev -w @smartqr/api"
start "SmartQR Web :3000" cmd /k "npm run dev -w @smartqr/web"
start "SmartQR Scanner :3100" cmd /k "npm run dev -w @smartqr/scanner"
echo DONE >> "%LOG%"
echo Done. Services are starting in their own windows.
timeout /t 5 /nobreak >nul
