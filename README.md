# 築夢禪居 — 台灣禪風 2.5D 像素 AI 虛擬辦公室

**0 張外部圖片、100% 純程式像素演算、三模架構（單檔離線互動 + ☁️ 雲端試算表同步 + 🔌 本機 CLI 監控）。**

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
   - 使用底部「📱 Gemini」快捷打卡按鈕一鍵切換手機 Gemini 狀態
   - 新增臨時 AI 對話專員、切換狀態（寫程式 / 思考 / 等回覆 / 打太極休憩）、記錄今日額度（跨日自動歸零）

### 模式二：☁️ 雲端即時同步（雲端 Antigravity ＋ 手機 Gemini App 推薦）
1. 將 **`gas-sync.gs`** 部署至您個人的私人 Google 試算表 Apps Script，並執行 `setupOfficeToken` 取得專屬 32 碼隨機金鑰（完整步驟請見 **`GAS_雲端同步與手機Gemini設定指南.md`**）。
2. 在公開網頁「⚙️ 調色與派工 → ☁️ 雲端與本機連線」填入 GAS 網址與金鑰（僅存於您裝置瀏覽器的 `localStorage`），即可在手機與電腦瀏覽器每 6 秒自動同步：
   - 雲端 Antigravity 的真實工作狀態
   - 手機 Gemini App 一鍵打卡或 iOS 捷徑／Android MacroDroid 自動開關連動

### 模式三：🔌 本機即時監控連線（Windows / macOS，自動偵測電腦 CLI 對話）
> **需求**：已安裝 [Node.js](https://nodejs.org/) 18 以上（無需 `npm install`，零第三方套件）。

- **Windows**：雙擊執行 **`start-windows.bat`**
- **macOS**：雙擊執行 **`start-macos.command`**（若首次遇到權限提示，於終端機執行 `chmod +x start-macos.command` 或右鍵「打開」）
- **命令列**：
  ```bash
  node watcher.mjs
  ```

啟動後會自動開啟 `http://127.0.0.1:3899`（也可從公開網頁 `https://major617056.github.io/zen-ai-office/` 點擊連線本機 `127.0.0.1:3899`），每 2 秒掃描本機近期 **Claude Code**、**Codex CLI** 與 **Gemini CLI / Antigravity** 對話狀態。

---

## 🔒 資安防護與隱私設計
- **公私完全分離**：公開網頁與 GitHub 專案內不含任何試算表 ID、金鑰、帳號或個人資料。
- **GAS 專屬金鑰驗證**：`gas-sync.gs` 使用隨機 32 碼 `OFFICE_TOKEN` 進行恆定時間比對驗證，並以 `LockService` 保護並發寫入。
- **本機防 DNS Rebinding + 嚴格 CORS 白名單**：`watcher.mjs` 僅綁定 `127.0.0.1`，驗證 `Host` 標頭，僅允許 `localhost`、`127.0.0.1`、`file://` 與 `https://major617056.github.io`。
- **不讀不傳對話原文**：無論雲端狀態表或本機監控，僅記錄狀態、分區、簡短公開摘要與 Token 統計。
- **前端嚴格 CSP 與零 `innerHTML`**：網頁內建 `Content-Security-Policy` 限制連線範圍，全程不使用 `innerHTML`、`eval` 或外部圖片／音檔。
