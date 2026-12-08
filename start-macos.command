#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "[提示] 找不到 Node.js！請先安裝 Node.js 18 或更新版本 (LTS)："
  echo "https://nodejs.org/"
  echo ""
  read -r -p "按 Enter 結束..."
  exit 1
fi

echo ""
echo "正在啟動「築夢禪居 AI 辦公室」本機即時監控伺服器..."
echo "網址：http://127.0.0.1:3899"
echo "按 Ctrl+C 或關閉終端機視窗即可停止監控。"
echo ""

(sleep 1 && open "http://127.0.0.1:3899" >/dev/null 2>&1 || true) &
exec node "./watcher.mjs"
