@echo off
cd /d "%~dp0.."
node scripts\smoke-rental-setup.mjs > _to_delete\regression-log.txt 2>&1
node scripts\smoke-momo-return.mjs >> _to_delete\regression-log.txt 2>&1
timeout /t 5 /nobreak >nul
