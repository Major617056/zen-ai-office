# 築夢禪居（zen-ai-office）專案開發規範與三檔作業流程

本檔案為專案層級規則（適用 Antigravity、Codex CLI 等支援 `AGENTS.md` 的代理工具；若本機使用 Claude Code，亦可於本機 `CLAUDE.md` 引用本檔）。

## 1. 專案定位與架構紅線

- **Google AI × 6 大常設部門統一架構**：
  - 全系統以 **Google AI（Antigravity + Gemini）× 6 大功能部門** 為主軸，統一貫穿 `2D 部門分房`、`2.5D 會議空間`、`會議中心` 與 `流程大樓` 四視圖。
  - **標準部門分區碼 (`zone`)**：
    - `req`（01 需求企劃部）、`plan`（02 系統規劃部）、`design`（03 介面設計部）、`dev`（04 程式開發部）、`test`（05 品質測試部）、`accept`（06 驗收交付部）、`meeting`（中央聯合會議室）。
    - 舊版分區（`dream`、`brain`、`maker`、`garden`）於前／後端統一透過相容對照自動歸一化至 `req` / `plan` / `dev` / `accept`。
  - **跨部門會議代理與技能**：專案內建 `.agents/agents/dept-01-req.md` ～ `dept-06-accept.md` 與 `.agents/skills/dept-meeting/SKILL.md`，可供 Antigravity `/swarm` 或子代理接力召開跨部門會議。
- **純前端單檔架構（`index.html`）**：
  - **0 外部資源**：禁止引入外部圖片、外部音檔或第三方 CDN／npm 套件，維持 100% 純程式 SVG／Canvas 與單檔離線可用性。
  - **嚴格資安與 CSP**：遵守內建 `Content-Security-Policy`；全程禁止使用 `innerHTML`、`outerHTML`、`document.write`、`eval` 與 `new Function`，DOM 更新請使用 `textContent` 與安全節點建構。
- **本機監控伺服器（`watcher.mjs` v2.0）**：
  - 維持零依賴 Node.js ESM（無 `package.json`／外部套件）。
  - 僅綁定 `127.0.0.1`、保留 `Host` 標頭防 DNS Rebinding 檢查與嚴格 CORS 白名單；僅統計狀態與 Token 數，絕不讀取或輸出對話原文、程式碼片段或個人機密。
  - `/api/meeting/*`（`GET /api/meeting`、`POST /api/meeting/start|interject|stop|clear`）僅於本機存在環境變數或未追蹤 `.env.local` 中的 `GEMINI_API_KEY` 時呼叫 Gemini API；金鑰絕不出現在前端網頁或 `/api/state` 回傳內容中。
- **雲端同步與無伺服器開會後端（`gas-sync.gs` v2.1）**：
  - 維持公私分離、隨機金鑰恆定時間比對（`timingSafeEqual_`）、`LockService` 並發保護（呼叫外部 Gemini API 期間不鎖表）與輸入淨化（`sanitizeText_`），並支援 `Meetings` 分頁寫入（`meetinglog`／`meetingclear`）與各部門統計（`byDept`）。
  - 選填指令碼屬性 `GEMINI_API_KEY` 僅存於個人 Apps Script `PropertiesService`，可透過 `action: "meeting_turn"` 無需電腦直接由雲端驅動 Gemini 6 部門開會（提供 `testCloudGeminiConnection`／`checkCloudGeminiStatus` 診斷函式）；金鑰與試算表 ID 絕不出現在回傳快照或公開程式碼。
- **公開 Repo 隱私紅線**：
  - **嚴禁**將任何個人 Google 試算表 ID、Apps Script 部署網址、`OFFICE_TOKEN`、`GEMINI_API_KEY`、`.env`／`.env.local` 檔案、Email、個人帳號或對話原文寫入公開程式碼、設定檔或 Git 提交紀錄。

## 2. 三檔任務自動分級作業規範（Auto Task Tiers）

收到指令後，依改動範圍、影響檔案與風險自動判定執行檔位，並於回覆開頭標註目前檔位（極短問答可省略）：

| 檔位 | 本專案對應情境 | 作業流程 |
|---|---|---|
| **🟢 一檔（直出快打）** | 文案／標籤錯字、單點配色／CSS 微調、單純程式碼解釋或查詢 | **直接完成並回覆結果**，不寫多餘規劃與階段打卡。 |
| **🟡 二檔（精簡 3 關）** | 新增單一獨立小功能（如新色票、縣市氣象、設定開關、單模組除錯或小幅優化） | 依序執行 **`規劃 → 實作 → 驗證`**；需求明確且低風險時連續完成並驗證，有重大設計取捨再先詢問。 |
| **🔴 三檔（完整流水線）** | 畫布／視圖大改版（如新增流程流水線視圖或跨部門會議架構）、修改 `gas-sync.gs`／`watcher.mjs` 同步協定、資安與 CSP 調整、跨多區整合 | 依序執行 **`企劃 → 規劃 → 設計 → 開發 → 測試 → 驗收`**；先完成企劃與規劃並**等使用者確認後再動手**（除非使用者要求直接跑完）。 |

### 手動覆寫口令
- **降為一檔**：`直接改就好`、`快一點`、`一檔`、`不用規劃`、`直接做`
- **指定二檔**：`二檔`、`簡短規劃後直接做`
- **升為三檔**：`先規劃`、`走完整流程`、`三檔`、`嚴謹一點`、`先給我確認`

## 3. 狀態摘要階段前綴公開協定

為讓本機 CLI 與雲端代理的回報格式一致，並保留未來前端擴充「流程流水線亮燈視圖」的解析相容性，寫入狀態欄位 `task` 時遵循以下公開協定：

- **長度與字元規範**：`task` 總長上限 **48 字元**（對應 `gas-sync.gs` 與 `watcher.mjs` 的淨化上限），嚴禁 `<`、`>`、換行與任何敏感內容。
- **固定前綴格式**：`^\[(T[23])・(企劃|規劃|設計|開發|實作|測試|驗證|驗收|完成)\]\s*(.*)$`
- **階段與 `state` 對應**：
  - **一檔**：不加前綴，維持純中文簡短摘要（純問答免回報）。
  - **二檔**：`[T2・規劃]` → `thinking`；`[T2・實作]`／`[T2・驗證]` → `coding`；`[T2・完成]` → `waiting`。
  - **三檔**：`[T3・企劃]`／`[T3・規劃]`／`[T3・設計]` → `thinking`；`[T3・開發]`／`[T3・測試]` → `coding`；`[T3・驗收]`／`[T3・完成]` → `waiting`。
- **節流原則**：僅於開工、主要階段切換與完工時更新，避免短時間高頻寫入。

## 4. 修改後驗證清單

每次修改專案檔案後，依改動對象完成對應檢查再提交：

1. **修改 `watcher.mjs` / `gas-sync.gs`**：執行 `node --check watcher.mjs` 確認 ESM 語法正確，且未放寬 `127.0.0.1` 綁定或 CORS／Host 驗證；並同步更新 `index.html` 內的 `<script id="watcher-source">` 與 `<script id="gas-source">` 嵌入範本。
2. **修改 `index.html`**：
   - 確認未引入外部圖片／音檔／CDN 腳本。
   - 確認無新增 `innerHTML`、`outerHTML`、`document.write`、`eval` 或 `new Function`。
   - 抽出 `<script>` 區塊以 `node --check` 驗證語法無誤，並在電腦／手機視窗寬度確認 4 視圖（2D／2.5D／會議中心／流程大樓）與雙主題顯示正常。
3. **提交前檢查**：檢視 `git diff` 與 `git status`，確認沒有任何試算表 ID、金鑰、Token、`.env.local`、`GEMINI_API_KEY` 或個人私密資訊混入。
