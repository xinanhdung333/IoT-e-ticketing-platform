@echo off
cd /d "%~dp0"
echo Running SmartQR premium smoke test... (log: smoke-log.txt)
node scripts\smoke-premium.mjs > smoke-log.txt 2>&1
type smoke-log.txt
timeout /t 15 /nobreak >nul
