---
name: dept-meeting
description: "Orchestrate a structured multi-department discussion across the 6 Zen AI Office departments (01 需求企劃部 through 06 驗收交付部) using Google Antigravity (/swarm or custom subagents) and optionally sync sanitized meeting summaries to the user's Zen AI Office cloud sheet or local watcher."
---

# 築夢禪居 6 部門跨部門會議協定（dept-meeting）

當使用者要求「召開跨部門會議」、「讓部門互相開會討論」或針對某項議題需要多部門協作決策時，請使用本 Skill 以 **Google AI / Antigravity** 主持 6 大部門進行結構化討論。

## 1. 與會部門清單（`.agents/agents/dept-01..06.md`）

| 部門代碼 | 代理名稱 | 部門名稱 | 核心審查立場 |
|---|---|---|---|
| `req` | `dept-01-req` | `01 需求企劃部` | 使用者價值、需求範圍、MVP 邊界 |
| `plan` | `dept-02-plan` | `02 系統規劃部` | 架構拆解、資料契約、相容與降級 |
| `design` | `dept-03-design` | `03 介面設計部` | 2D／2.5D 配置、暖燈／極簡雙主題、手機單手體驗 |
| `dev` | `dept-04-dev` | `04 程式開發部` | 零外部資源、CSP／零 `innerHTML`、效能與安全性 |
| `test` | `dept-05-test` | `05 品質測試部` | 邊界防呆、尋路／破版風險、回歸驗證 |
| `accept` | `dept-06-accept` | `06 驗收交付部` | 統整共識、決議拍板、行動清單 |

---

## 2. 開會執行方式（依情境擇一）

### 方式 A：在 `/swarm` 共享討論板開會（即時互相 `@mention` 交鋒）
若使用者使用 `/swarm` 發起討論：
1. 依議題規模邀請 2～6 個對應部門（如 `dept-01-req`、`dept-02-plan`、`dept-04-dev`、`dept-05-test`、`dept-06-accept`）加入 Swarm 共享訊息板。
2. 要求每位成員發言時遵守標籤格式（`[提案]` / `[補充]` / `[質疑]` / `[風險]` / `[決議]`），並明確針對前一位發言部門的論點提出回應或修正。
3. 最後由 `dept-06-accept` 收斂成最終決議清單向使用者匯報。

### 方式 B：子代理多輪主持開會（標準對話內快速召開）
若使用者直接在一般對話中下達「讓 6 個部門開會討論 `<議題>`」：
1. **決定出席部門與輪數**：小議題挑 3～4 個相關部門、大決策找齊 6 個部門，預設進行 2 輪討論（第 1 輪各自提出觀點 → 第 2 輪交叉回應分歧 → 最後由 `dept-06-accept` 總結決議）。
2. **第一輪（並發獨立評估）**：以 `invoke_subagent` 同時呼叫出席的自訂部門代理，請各自依專業立場針對 `<議題>` 輸出 80～140 字內的簡明意見與風險標籤。
3. **第二輪（交叉交鋒回應）**：將第一輪的重點爭議與互補建議彙整後，再次 `send_message` 給關鍵部門進行互相回應與妥協調整。
4. **第三步（驗收收斂）**：交由 `dept-06-accept` 整合成「會議結論、爭議與拍板建議、下一步行動清單」，呈現給使用者。

---

## 3. 同步會議實況至「築夢禪居」辦公室（Best-Effort 與隱私紅線）

> ⚠️ **隱私紅線**：同步至雲端試算表或本機監控伺服器時，**嚴禁寫入**任何帳號密碼、API Key、私人金額、試算表 ID 進公開程式碼、對話原文或敏感程式片段；僅可傳送去敏後的簡短公開摘要。

### 若本機 `watcher.mjs`（`http://127.0.0.1:3899`）運行中
- 可用本機 `POST /api/report` 更新目前發言部門的狀態為 `meeting`、`zone: "meeting"`，使 2D／2.5D 畫布上的機器人同步移至會議室亮燈。

### 若環境已設定私人雲端試算表（參照使用者環境中的 `zen-office-status` 設定與 `gas-sync.gs` v2.0）
1. 切換目前發言部門時，可同步更新試算表 `Agents` 分頁對應列（`state: "meeting"`, `zone: "meeting"`, `task` 不超過 48 字元且不含 `<`、`>`）。
2. 每完成一則部門發言或最終決議時，可將去敏摘要（`summary` ≤ 160 字元、`topic` ≤ 80 字元）寫入私人試算表的 `Meetings` 分頁（欄位順序：`['meetingId', 'seq', 'dept', 'deptName', 'roleTag', 'summary', 'timestamp', 'topic']`），讓手機端開啟「築夢禪居 → 💬 會議中心」也能即時看到各部門開會過程。
3. 散會後記得將部門狀態回復為 `waiting` 或 `coding`、`zone` 回復各自部門代碼（`req`～`accept`），讓辦公室畫面與實際工作狀態保持一致。
