@echo off
cd /d "%~dp0.."
node --disable-warning=ExperimentalWarning scripts\smoke-complete.mjs > _to_delete\complete-log.txt 2>&1
type _to_delete\complete-log.txt
timeout /t 10 /nobreak >nul
