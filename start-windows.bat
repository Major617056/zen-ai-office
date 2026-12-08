@echo off
chcp 65001 >nul
title 築夢禪居 — AI 虛擬辦公室本機監控啟動器
cd /d "%~dp0"

where node >nul 2>&1
if %errorlevel% neq 0 (
  echo.
  echo [提示] 找不到 Node.js！請先安裝 Node.js 18 或更新版本 (LTS)：
  echo https://nodejs.org/
  echo.
  pause
  exit /b 1
)

echo.
echo 正在啟動「築夢禪居 AI 辦公室」本機即時監控伺服器...
echo 網址：http://127.0.0.1:3899
echo 關閉此視窗即可停止監控（所有資料僅在本機處理，不上傳雲端）。
echo.

start /b "" cmd /c "timeout /t 1 /nobreak >nul && start "" "http://127.0.0.1:3899""
node "%~dp0watcher.mjs"
pause
