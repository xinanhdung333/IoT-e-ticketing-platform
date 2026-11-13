@echo off
cd /d "%~dp0.."
node scripts\smoke-momo-return.mjs > _to_delete\momo-smoke-log.txt 2>&1
type _to_delete\momo-smoke-log.txt
timeout /t 10 /nobreak >nul
