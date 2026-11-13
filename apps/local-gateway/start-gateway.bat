@echo off
setlocal
cd /d "%~dp0"
if not exist gateway-config.json (
  node --disable-warning=ExperimentalWarning gateway.mjs init
  echo.
  echo Mo gateway-config.json, dan device_token cua cong lan-gateway roi chay lai file nay.
  echo Muon demo khong can server online: node gateway.mjs demo-seed
  pause
  exit /b 0
)
node --disable-warning=ExperimentalWarning gateway.mjs start
pause
