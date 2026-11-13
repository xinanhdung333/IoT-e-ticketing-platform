@echo off
cd /d "%~dp0.."
node scripts\smoke-rental-setup.mjs > _to_delete\rental-smoke-log.txt 2>&1
type _to_delete\rental-smoke-log.txt
timeout /t 10 /nobreak >nul
