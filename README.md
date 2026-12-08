# 築夢禪居 — 台灣禪風 2.5D 像素 AI 虛擬辦公室

**0 張外部圖片、100% 純程式像素演算、雙模架構（單檔離線互動 + 本機即時 AI 對話監控）。**

> 🌐 **公開線上體驗版 (GitHub Pages)**：https://major617056.github.io/zen-ai-office/

這座虛擬辦公室專為日常多工與創作打造，內建 **4 大公私分離專區**：
1. **築夢資產分析區**：雙螢幕動態走勢／核心衛星配置圖、專屬資產策略師工位
2. **AI 創客工坊**：多台捲動程式碼終端機、LED 主機塔與全端／架構開發工位
3. **第二大腦智庫**：PARA 四層彩脊木製書架、構想白板與知識秘書工位
4. **太極茶席與錦鯉中庭**：會游動並起漣漪的錦鯉池、太極枯山水石庭、冒熱氣茶席、隨風搖曳的竹林與夜幕石燈籠，以及可切換的柴犬／橘貓／水豚療癒夥伴

---

## 🚀 使用方式

### 模式一：線上公開版／單檔離線直接開啟（手機／電腦皆可用）
1. 直接開啟公開網址 **https://major617056.github.io/zen-ai-office/**，或於本機以任何現代瀏覽器雙擊開啟 **`index.html`**。
2. 免安裝、免架設伺服器，即可：
   - 體驗台北／台灣各縣市的即時日夜天色、雲層與降雨變化
   - 點擊「⚙️ 調色與派工」抽屜自由調整木色／竹林／水色、切換寵物、開啟時間預覽滑桿
   - 新增臨時 AI 對話專員、切換狀態（寫程式 / 思考 / 等回覆 / 打太極休憩）、記錄今日額度（跨日自動歸零）

### 模式二：本機即時監控連線（Windows / macOS，自動偵測真實 AI 對話）
> **需求**：已安裝 [Node.js](https://nodejs.org/) 18 以上（無需 `npm install`，零第三方套件）。

- **Windows**：雙擊執行 **`start-windows.bat`**
- **macOS**：雙擊執行 **`start-macos.command`**（若首次遇到權限提示，於終端機執行 `chmod +x start-macos.command` 或右鍵「打開」）
- **命令列**：
  ```bash
  node watcher.mjs
  ```

啟動後會自動開啟 `http://127.0.0.1:3899`（也可直接從公開網頁 `https://major617056.github.io/zen-ai-office/` 點擊「🔌 本機連線與額度 → 連線本機監控」串接您個人電腦的 `127.0.0.1:3899`），每 2 秒掃描本機近期 AI 對話紀錄：
- **Claude Code**（預設 `~/.claude/projects/**/*.jsonl`）
- **Codex CLI**（預設 `~/.codex/sessions/**/*.jsonl`）
- **Gemini CLI / Antigravity**（預設 `~/.gemini/` 近期對話紀錄）

> 也可隨時透過環境變數自訂埠號、路徑或額外允許的網頁來源：  
> `PORT=3899 ALLOWED_ORIGIN=https://example.com CLAUDE_DIR=... CODEX_DIR=... GEMINI_DIR=... node watcher.mjs`

---

## 🔌 本機 HTTP Webhook API（進階整合）

任何本機腳本或自動化流程都可將 AI 任務即時推送到辦公室畫面：

```bash
# 回報或更新一位 AI 員工狀態
curl -X POST http://127.0.0.1:3899/api/report \
  -H "Content-Type: application/json" \
  -d '{
    "id": "custom-1",
    "name": "小嵐・策略分析",
    "tool": "claude",
    "zone": "dream",
    "state": "coding",
    "task": "驗證資產再平衡試算",
    "tokensDelta": 1850
  }'

# 移除指定回報員工
curl -X DELETE http://127.0.0.1:3899/api/agent/custom-1
```

- `zone` 支援：`dream`（築夢資產分析區）、`maker`（AI 創客工坊）、`brain`（第二大腦智庫）、`garden`（太極茶席與錦鯉中庭）
- `state` 支援：`coding`（寫程式）、`thinking`（思考中）、`waiting`（等我回覆）、`resting`（打太極休憩）、`done`（已完成）

---

## 🔒 資安防護與隱私設計
- **僅綁定本機迴路 `127.0.0.1` + Host 防 DNS Rebinding 檢查**：拒絕任何非 `127.0.0.1` / `localhost` 的 `Host` 標頭存取。
- **嚴格 CORS 白名單**：僅接受 `http://127.0.0.1:*`、`http://localhost:*`、離線開檔 `null`、以及 `https://major617056.github.io`；未授權跨網域存取一律回傳 `403`。
- **不讀不傳對話原文**：`watcher.mjs` 僅擷取狀態、工具類型、專案資料夾簡稱與 Token 統計數字，所有個人筆記、程式碼與對話內文皆不會離開本機或顯示在畫面上。
- **前端嚴格 CSP 與零 `innerHTML`**：網頁內建 `Content-Security-Policy` 僅允許氣象 API（`api.open-meteo.com`）與本機 `127.0.0.1`/`localhost` 連線，並強制檢核本機連線位址，全程不使用 `innerHTML`、`eval` 或外部圖片／音檔。
- **安全回應標頭與資源上限**：具備 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: SAMEORIGIN`、SSE 連線與手動員工數量上限保護，以及優雅關機清理。
