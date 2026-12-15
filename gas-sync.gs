/**
 * 築夢禪居 — Google Apps Script 雲端同步與 Gemini 開會後端 (v2.1)
 *
 * 資安與隱私設計：
 * - 使用 SpreadsheetApp.getActiveSpreadsheet() 自動綁定目前試算表，不寫死試算表 ID。
 * - 透過 PropertiesService 儲存隨機 32 碼 OFFICE_TOKEN，並以恆定時間比對驗證所有請求。
 * - 選填指令碼屬性 GEMINI_API_KEY 僅存於您的個人 Apps Script 後端，可直接驅動 6 部門 Gemini 即時開會，絕不回傳前端。
 * - 使用 LockService 防止手機、網頁與雲端 Antigravity 並發寫入衝突（呼叫 Gemini 期間不鎖表）。
 * - 僅存取狀態、部門、簡短任務／會議摘要與今日 Token 統計，絕不儲存任何對話原文或金鑰。
 */

var OFFICE_PROP_KEY = 'OFFICE_TOKEN';
var GEMINI_API_KEY_PROP = 'GEMINI_API_KEY';
var GEMINI_MODEL_PROP = 'GEMINI_MODEL';
var DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
var OFFICE_TZ = 'Asia/Taipei';
var MAX_AGENT_ROWS = 16;
var MAX_MEETING_ROWS = 40;

var ALLOWED_TOOLS = { claude: true, codex: true, gemini: true, custom: true };
var ALLOWED_ZONES = {
  req: true, plan: true, design: true, dev: true, test: true, accept: true, meeting: true,
  dream: true, maker: true, brain: true, garden: true
};
var LEGACY_ZONE_MAP = { dream: 'req', brain: 'plan', maker: 'dev', garden: 'accept' };
var DEPT_KEYS = ['req', 'plan', 'design', 'dev', 'test', 'accept'];
var DEPT_NAMES = {
  req: '01 需求企劃部',
  plan: '02 系統規劃部',
  design: '03 介面設計部',
  dev: '04 程式開發部',
  test: '05 品質測試部',
  accept: '06 驗收交付部'
};
var DEPT_PERSONAS = {
  req: '你是「01 需求企劃部（小策）」，代表使用者價值與需求範圍控管。開會時優先確認痛點、目標族群、MVP 邊界與防過度設計。',
  plan: '你是「02 系統規劃部（思源）」，負責系統架構拆解、資料流向、相容性評估與技術取捨。開會時點出依賴順序與降級備案。',
  design: '你是「03 介面設計部（彩繪）」，負責視覺排版、雙主題一致性與手機單手拇指操作體驗。開會時關注資訊層級與互動直覺性。',
  dev: '你是「04 程式開發部（小碼）」，負責工程落地、效能與資安規範（純單檔零外部資源、CSP、零危險 DOM 注入）。開會時務實評估實作成本與資安紅線。',
  test: '你是「05 品質測試部（小檢）」，專責邊界條件、窄螢幕破版、斷線容錯與回歸驗證。開會時挑出其他部門遺漏的風險與失敗情境。',
  accept: '你是「06 驗收交付部（領航）」，負責整合各部門意見、收斂分歧、訂出清晰可執行的驗收標準與最終結論。'
};
var ALLOWED_STATES = { coding: true, thinking: true, waiting: true, resting: true, done: true, meeting: true };

function getGeminiApiKey_() {
  return String(PropertiesService.getScriptProperties().getProperty(GEMINI_API_KEY_PROP) || '').trim();
}

function getGeminiModel_() {
  var raw = String(PropertiesService.getScriptProperties().getProperty(GEMINI_MODEL_PROP) || '').trim();
  return /^[a-zA-Z0-9._-]{3,48}$/.test(raw) ? raw : DEFAULT_GEMINI_MODEL;
}

/**
 * 檢查指令碼屬性設定狀態（僅記錄長度，絕不印出真實金鑰）。
 */
function checkCloudGeminiStatus() {
  var props = PropertiesService.getScriptProperties();
  var tok = String(props.getProperty(OFFICE_PROP_KEY) || '');
  var gKey = getGeminiApiKey_();
  var model = getGeminiModel_();
  Logger.log('OFFICE_TOKEN：' + (tok.length >= 16 ? '已設定（' + tok.length + ' 碼）' : '尚未設定，請執行 setupOfficeToken'));
  Logger.log('GEMINI_API_KEY：' + (gKey ? '已設定（長度 ' + gKey.length + ' 字元）' : '尚未設定（請到 專案設定 -> 指令碼屬性 新增 GEMINI_API_KEY）'));
  Logger.log('GEMINI_MODEL：' + model);
  return { hasToken: tok.length >= 16, hasGeminiKey: Boolean(gKey), model: model };
}

/**
 * 一鍵測試雲端 Gemini 連線並觸發外部連線授權（請先於「專案設定 -> 指令碼屬性」填入 GEMINI_API_KEY）。
 */
function testCloudGeminiConnection() {
  setupOfficeToken();
  var apiKey = getGeminiApiKey_();
  if (!apiKey) {
    throw new Error('尚未設定指令碼屬性 GEMINI_API_KEY，請先到左側齒輪「專案設定 → 指令碼屬性」新增 GEMINI_API_KEY。');
  }
  var model = getGeminiModel_();
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': apiKey },
    payload: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: '請只回覆 OK' }] }],
      generationConfig: { maxOutputTokens: 16, temperature: 0.1 }
    }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var text = res.getContentText() || '';
  if (code < 200 || code >= 300) {
    var msg = 'HTTP ' + code;
    try {
      var errObj = JSON.parse(text);
      if (errObj && errObj.error && errObj.error.message) {
        msg += ' - ' + sanitizeText_(errObj.error.message, 120);
      }
    } catch (e) {}
    throw new Error('Gemini 連線測試失敗：' + msg);
  }
  Logger.log('✅ 雲端 Gemini API 連線成功！使用模型：' + model + '（HTTP ' + code + '）');
  return true;
}

/**
 * 初次安裝請執行一次此函式，會產生專屬 32 碼金鑰並顯示於「執行記錄」。
 * 若金鑰已存在則顯示現有金鑰（不會意外覆蓋）。
 */
function setupOfficeToken() {
  var props = PropertiesService.getScriptProperties();
  var existing = props.getProperty(OFFICE_PROP_KEY);
  if (existing && existing.length >= 24) {
    Logger.log('目前使用中的 OFFICE_TOKEN（請妥善保管，勿外流）：' + existing);
    return existing;
  }
  return rotateOfficeToken();
}

/**
 * 若需要更換新金鑰，可手動執行此函式（更換後請同步更新網頁與手機捷徑設定）。
 */
function rotateOfficeToken() {
  var seed = Utilities.getUuid() + ':' + Date.now() + ':' + Math.random();
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed);
  var hex = '';
  for (var i = 0; i < digest.length; i++) {
    var b = (digest[i] + 256) % 256;
    var h = b.toString(16);
    hex += (h.length === 1 ? '0' + h : h);
  }
  var token = hex.slice(0, 32);
  PropertiesService.getScriptProperties().setProperty(OFFICE_PROP_KEY, token);
  Logger.log('已產生新的 OFFICE_TOKEN（請複製貼到辦公室網頁「雲端與本機連線」）：' + token);
  return token;
}

function timingSafeEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  var lenA = a.length;
  var lenB = b.length;
  var maxLen = Math.max(lenA, lenB);
  var diff = lenA ^ lenB;
  for (var i = 0; i < maxLen; i++) {
    var ca = i < lenA ? a.charCodeAt(i) : 0;
    var cb = i < lenB ? b.charCodeAt(i) : 0;
    diff |= (ca ^ cb);
  }
  return diff === 0;
}

function sanitizeText_(raw, maxLen) {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen || 36);
}

function cellSafeText_(val) {
  var s = val === null || val === undefined ? '' : String(val);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function normalizeZone_(raw) {
  var z = String(raw || '').trim().toLowerCase();
  if (LEGACY_ZONE_MAP[z]) return LEGACY_ZONE_MAP[z];
  if (ALLOWED_ZONES[z]) return z;
  return 'dev';
}

function todayTaipei_() {
  return Utilities.formatDate(new Date(), OFFICE_TZ, 'yyyy-MM-dd');
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function ensureSheets_(ss) {
  var agentsSheet = ss.getSheetByName('Agents');
  if (!agentsSheet) {
    agentsSheet = ss.insertSheet('Agents');
    agentsSheet.getRange(1, 1, 1, 11).setValues([[
      'id', 'name', 'tool', 'model', 'zone', 'state', 'task', 'tokensToday', 'turnsToday', 'updatedAt', 'source'
    ]]);
  }
  var quotaSheet = ss.getSheetByName('DailyQuota');
  if (!quotaSheet) {
    quotaSheet = ss.insertSheet('DailyQuota');
    quotaSheet.getRange(1, 1, 1, 6).setValues([[
      'date', 'claudeTokens', 'codexTokens', 'geminiTokens', 'customTokens', 'totalTurns'
    ]]);
  }
  var meetingSheet = ss.getSheetByName('Meetings');
  if (!meetingSheet) {
    meetingSheet = ss.insertSheet('Meetings');
    meetingSheet.getRange(1, 1, 1, 8).setValues([[
      'meetingId', 'seq', 'dept', 'deptName', 'roleTag', 'summary', 'timestamp', 'topic'
    ]]);
  }
  return { agentsSheet: agentsSheet, quotaSheet: quotaSheet, meetingSheet: meetingSheet };
}

function parseDeptReplyGas_(rawText, isSummary) {
  var cleaned = String(rawText || '').trim();
  if (!cleaned) {
    return {
      tag: isSummary ? '決議' : '補充',
      text: '已評估本案，建議依各部門共識逐步推進並注意驗證標準。'
    };
  }

  var fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) cleaned = fence[1].trim();

  var tag = isSummary ? '決議' : '補充';
  var text = '';
  try {
    var parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') {
      var candidateTag = String(parsed.tag || parsed.roleTag || '').trim();
      if (/^(提案|補充|質疑|風險|決議)$/.test(candidateTag)) tag = candidateTag;
      text = String(parsed.message || parsed.text || parsed.summary || '').trim();
    }
  } catch (e) {}

  if (!text) {
    text = cleaned.replace(/\s+/g, ' ').trim();
    var tagMatch = cleaned.match(/^\[(提案|補充|質疑|風險|決議)\]\s*([\s\S]*)$/);
    if (tagMatch) {
      tag = tagMatch[1];
      text = String(tagMatch[2] || '').trim();
    }
  }

  if (isSummary) tag = '決議';
  text = sanitizeText_(text, 220) || '已評估本案，建議依各部門共識逐步推進並注意驗證標準。';
  return { tag: tag, text: text };
}

function callGeminiDeptGas_(deptKey, topic, history, roundNum, totalRounds, isSummary, isInterject) {
  var apiKey = getGeminiApiKey_();
  if (!apiKey) {
    throw new Error('NO_API_KEY');
  }
  var model = getGeminiModel_();
  var persona = DEPT_PERSONAS[deptKey] || DEPT_PERSONAS.req;

  var recent = Array.isArray(history) ? history.slice(-10) : [];
  var recentLines = [];
  for (var i = 0; i < recent.length; i++) {
    var item = recent[i] || {};
    var dn = sanitizeText_(item.deptName || item.dept || '', 24);
    var rt = sanitizeText_(item.roleTag || '補充', 12);
    var tx = sanitizeText_(item.text || item.summary || '', 220);
    if (tx) recentLines.push('[' + dn + '][' + rt + ']: ' + tx);
  }

  var promptParts = [
    '會議議題：' + topic,
    '目前進度：第 ' + roundNum + ' / ' + totalRounds + ' 輪' + (isSummary ? '（會議最終收斂決議）' : '') + (isInterject ? '（回應老闆追問）' : ''),
    recentLines.length > 0 ? ('目前會議對話紀錄：\n' + recentLines.join('\n')) : '目前會議剛開始，請率先發言破題。',
    isSummary
      ? '請以「06 驗收交付部」身分整合上述所有部門與老闆提問的意見，給出 2～3 條明確、可落地的最終決議與下一步分工（總字數 80～150 字繁體中文）。tag 請填 "決議"。'
      : '請依你的部門專業立場發言，若有前人發言請點名回應（認同補充或提出疑問/風險）。總字數控制在 70～135 字繁體中文，語氣像真實同事開會，不要寫 Markdown 標題或列表符號。請回傳 JSON：{"tag":"提案|補充|質疑|風險|決議","message":"發言內容"}。'
  ];

  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': apiKey },
    payload: JSON.stringify({
      systemInstruction: {
        parts: [{ text: persona }]
      },
      contents: [
        { role: 'user', parts: [{ text: promptParts.join('\n\n') }] }
      ],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 320,
        responseMimeType: 'application/json'
      }
    }),
    muteHttpExceptions: true
  });

  var code = res.getResponseCode();
  var rawBody = res.getContentText() || '';
  if (code < 200 || code >= 300) {
    var errMsg = 'Gemini API HTTP ' + code;
    try {
      var errObj = JSON.parse(rawBody);
      if (errObj && errObj.error && errObj.error.message) {
        errMsg = sanitizeText_(errObj.error.message, 120) || errMsg;
      }
    } catch (e) {}
    throw new Error(errMsg);
  }

  var data = JSON.parse(rawBody);
  var parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  var candidateText = '';
  for (var p = 0; p < parts.length; p++) {
    if (parts[p] && typeof parts[p].text === 'string') candidateText += parts[p].text;
  }
  var parsed = parseDeptReplyGas_(candidateText, isSummary);
  var tokens = Math.max(0, Number(data && data.usageMetadata && data.usageMetadata.totalTokenCount) || 260);
  return { tag: parsed.tag, text: parsed.text, tokens: tokens };
}

function readMeetingSnapshot_(meetingSheet) {
  var out = {
    active: false,
    running: false,
    status: 'idle',
    meetingId: '',
    topic: '',
    speakingDept: '',
    participants: [],
    messages: []
  };
  if (!meetingSheet) return out;
  var lastRow = meetingSheet.getLastRow();
  if (lastRow < 2) return out;

  var totalRows = lastRow - 1;
  var startRow = totalRows > MAX_MEETING_ROWS ? (lastRow - MAX_MEETING_ROWS + 1) : 2;
  var numRows = lastRow - startRow + 1;
  var rows = meetingSheet.getRange(startRow, 1, numRows, 8).getValues();
  var messages = [];

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var mId = sanitizeText_(r[0], 36);
    var summary = sanitizeText_(r[5], 220);
    if (!mId && !summary) continue;
    var rawDept = String(r[2] || '').trim().toLowerCase();
    var dept = rawDept === 'boss' ? 'boss' : normalizeZone_(rawDept);
    var deptName = sanitizeText_(r[3], 24) || (DEPT_NAMES[dept] || (dept === 'boss' ? '老闆・主席' : dept));
    var roleTag = sanitizeText_(r[4], 12) || '補充';
    var ts = r[6] instanceof Date ? r[6].toISOString() : sanitizeText_(r[6], 36);
    var topic = sanitizeText_(r[7], 80);
    messages.push({
      id: mId + '-' + (Number(r[1]) || (i + 1)),
      meetingId: mId,
      seq: Number(r[1]) || (i + 1),
      dept: dept,
      deptName: deptName,
      roleTag: roleTag,
      text: summary,
      summary: summary,
      timestamp: ts || new Date().toISOString(),
      topic: topic,
      source: 'cloud'
    });
  }

  if (messages.length === 0) return out;

  var latest = messages[messages.length - 1];
  out.meetingId = latest.meetingId;
  out.topic = latest.topic;
  out.messages = messages;

  var seenPart = {};
  for (var j = 0; j < messages.length; j++) {
    var msg = messages[j];
    if (msg.meetingId !== out.meetingId) continue;
    if (msg.topic && !out.topic) out.topic = msg.topic;
    if (DEPT_NAMES[msg.dept] && !seenPart[msg.dept]) {
      seenPart[msg.dept] = true;
      out.participants.push(msg.dept);
    }
  }

  var latestMs = Date.parse(latest.timestamp);
  var within10Min = !isNaN(latestMs) && (Date.now() - latestMs <= 10 * 60 * 1000);
  if (latest.roleTag === '結束') {
    out.active = false;
    out.running = false;
    out.status = 'stopped';
    out.speakingDept = '';
  } else if (within10Min) {
    out.active = true;
    out.running = false;
    if (latest.roleTag === '決議') {
      out.status = 'concluded';
      out.speakingDept = '';
    } else {
      out.status = 'active';
      out.speakingDept = DEPT_NAMES[latest.dept] ? latest.dept : '';
    }
  }

  return out;
}

function readSnapshot_(ss) {
  var sheets = ensureSheets_(ss);
  var agentsSheet = sheets.agentsSheet;
  var quotaSheet = sheets.quotaSheet;
  var meetingSheet = sheets.meetingSheet;

  var agents = [];
  var lastRow = agentsSheet.getLastRow();
  if (lastRow >= 2) {
    var rows = agentsSheet.getRange(2, 1, lastRow - 1, 11).getValues();
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var id = sanitizeText_(r[0], 36);
      if (!id) continue;
      var tool = ALLOWED_TOOLS[String(r[2]).toLowerCase()] ? String(r[2]).toLowerCase() : 'gemini';
      var zone = normalizeZone_(r[4]);
      var state = ALLOWED_STATES[String(r[5]).toLowerCase()] ? String(r[5]).toLowerCase() : 'resting';
      agents.push({
        id: id,
        name: sanitizeText_(r[1], 24) || id,
        tool: tool,
        model: sanitizeText_(r[3], 24) || 'Google AI',
        zone: zone,
        state: state,
        task: sanitizeText_(r[6], 48),
        tokensToday: Math.max(0, Number(r[7]) || 0),
        turnsToday: Math.max(0, Number(r[8]) || 0),
        updatedAt: r[9] instanceof Date ? r[9].toISOString() : (r[9] ? String(r[9]) : new Date().toISOString()),
        source: sanitizeText_(r[10], 16) || 'cloud'
      });
    }
  }

  var today = todayTaipei_();
  var byTool = {
    claude: { tokens: 0, turns: 0, agents: 0 },
    codex: { tokens: 0, turns: 0, agents: 0 },
    gemini: { tokens: 0, turns: 0, agents: 0 },
    custom: { tokens: 0, turns: 0, agents: 0 }
  };
  var byDept = {};
  for (var d = 0; d < DEPT_KEYS.length; d++) {
    byDept[DEPT_KEYS[d]] = { tokens: 0, turns: 0, agents: 0 };
  }
  var totalTurns = 0;

  var qLastRow = quotaSheet.getLastRow();
  if (qLastRow >= 2) {
    var qRows = quotaSheet.getRange(2, 1, qLastRow - 1, 6).getValues();
    for (var q = qRows.length - 1; q >= 0; q--) {
      var dStr = qRows[q][0] instanceof Date
        ? Utilities.formatDate(qRows[q][0], OFFICE_TZ, 'yyyy-MM-dd')
        : String(qRows[q][0] || '').trim();
      if (dStr === today) {
        byTool.claude.tokens = Math.max(0, Number(qRows[q][1]) || 0);
        byTool.codex.tokens = Math.max(0, Number(qRows[q][2]) || 0);
        byTool.gemini.tokens = Math.max(0, Number(qRows[q][3]) || 0);
        byTool.custom.tokens = Math.max(0, Number(qRows[q][4]) || 0);
        totalTurns = Math.max(0, Number(qRows[q][5]) || 0);
        break;
      }
    }
  }

  for (var aIdx = 0; aIdx < agents.length; aIdx++) {
    var ag = agents[aIdx];
    if (byTool[ag.tool]) {
      byTool[ag.tool].agents += 1;
      byTool[ag.tool].turns += ag.turnsToday;
    }
    var deptBucket = byDept[ag.zone] ? ag.zone : 'dev';
    byDept[deptBucket].tokens += ag.tokensToday;
    byDept[deptBucket].turns += ag.turnsToday;
    byDept[deptBucket].agents += 1;
  }

  var todayTokens = byTool.claude.tokens + byTool.codex.tokens + byTool.gemini.tokens + byTool.custom.tokens;
  if (todayTokens === 0 && agents.length > 0) {
    var todayAgentTokens = { claude: 0, codex: 0, gemini: 0, custom: 0 };
    var todayAgentTurns = 0;
    var allAgentTokens = { claude: 0, codex: 0, gemini: 0, custom: 0 };
    var allAgentTurns = 0;
    var matchedToday = false;

    for (var fIdx = 0; fIdx < agents.length; fIdx++) {
      var fag = agents[fIdx];
      var fTool = byTool[fag.tool] ? fag.tool : 'custom';
      allAgentTokens[fTool] += fag.tokensToday;
      allAgentTurns += fag.turnsToday;
      var agDate = '';
      try {
        if (fag.updatedAt) {
          var parsedDt = new Date(fag.updatedAt);
          if (!isNaN(parsedDt.getTime())) {
            agDate = Utilities.formatDate(parsedDt, OFFICE_TZ, 'yyyy-MM-dd');
          }
        }
      } catch (e) {}
      if (agDate === today) {
        matchedToday = true;
        todayAgentTokens[fTool] += fag.tokensToday;
        todayAgentTurns += fag.turnsToday;
      }
    }

    var srcTokens = matchedToday ? todayAgentTokens : allAgentTokens;
    var srcTurns = matchedToday ? todayAgentTurns : allAgentTurns;
    byTool.claude.tokens = srcTokens.claude;
    byTool.codex.tokens = srcTokens.codex;
    byTool.gemini.tokens = srcTokens.gemini;
    byTool.custom.tokens = srcTokens.custom;
    if (totalTurns === 0) totalTurns = srcTurns;
    todayTokens = byTool.claude.tokens + byTool.codex.tokens + byTool.gemini.tokens + byTool.custom.tokens;
  }

  return {
    ok: true,
    mode: 'cloud-gas',
    updatedAt: new Date().toISOString(),
    agents: agents.slice(0, 8),
    quota: {
      todayTokens: todayTokens,
      todayTurns: totalTurns,
      byTool: byTool,
      byDept: byDept
    },
    capabilities: {
      geminiMeeting: Boolean(getGeminiApiKey_()),
      model: getGeminiModel_(),
      meetingsTab: true
    },
    meeting: readMeetingSnapshot_(meetingSheet),
    version: '2.1.0'
  };
}

function addQuota_(quotaSheet, tool, tokensDelta, turnsDelta) {
  if (tokensDelta <= 0 && turnsDelta <= 0) return;
  var today = todayTaipei_();
  var lastRow = quotaSheet.getLastRow();
  var targetRow = -1;
  var cur = [today, 0, 0, 0, 0, 0];

  if (lastRow >= 2) {
    var rows = quotaSheet.getRange(2, 1, lastRow - 1, 6).getValues();
    for (var i = rows.length - 1; i >= 0; i--) {
      var dStr = rows[i][0] instanceof Date
        ? Utilities.formatDate(rows[i][0], OFFICE_TZ, 'yyyy-MM-dd')
        : String(rows[i][0] || '').trim();
      if (dStr === today) {
        targetRow = i + 2;
        cur = [
          today,
          Math.max(0, Number(rows[i][1]) || 0),
          Math.max(0, Number(rows[i][2]) || 0),
          Math.max(0, Number(rows[i][3]) || 0),
          Math.max(0, Number(rows[i][4]) || 0),
          Math.max(0, Number(rows[i][5]) || 0)
        ];
        break;
      }
    }
  }

  var colIdx = tool === 'claude' ? 1 : tool === 'codex' ? 2 : tool === 'gemini' ? 3 : 4;
  cur[colIdx] += tokensDelta;
  cur[5] += turnsDelta;

  if (targetRow === -1) {
    quotaSheet.appendRow(cur);
  } else {
    quotaSheet.getRange(targetRow, 1, 1, 6).setValues([cur]);
  }
}

function upsertAgent_(ss, payload) {
  var sheets = ensureSheets_(ss);
  var sheet = sheets.agentsSheet;
  var quotaSheet = sheets.quotaSheet;

  var id = sanitizeText_(payload.id || ('cloud-' + Date.now()), 36);
  if (!id) throw new Error('Missing id');

  var nowIso = new Date().toISOString();
  var lastRow = sheet.getLastRow();
  var foundRow = -1;
  var prev = null;

  if (lastRow >= 2) {
    var rows = sheet.getRange(2, 1, lastRow - 1, 11).getValues();
    for (var i = 0; i < rows.length; i++) {
      var rowId = String(rows[i][0]);
      if (rowId === id || rowId === "'" + id) {
        foundRow = i + 2;
        prev = rows[i];
        break;
      }
    }
  }

  var toolRaw = String(payload.tool || (prev ? prev[2] : 'gemini')).toLowerCase();
  var tool = ALLOWED_TOOLS[toolRaw] ? toolRaw : 'gemini';
  var zone = normalizeZone_(payload.zone || (prev ? prev[4] : 'dev'));
  var stateRaw = String(payload.state || (prev ? prev[5] : 'coding')).toLowerCase();
  var state = ALLOWED_STATES[stateRaw] ? stateRaw : 'coding';

  var name = sanitizeText_(payload.name || (prev ? prev[1] : id), 24) || id;
  var model = sanitizeText_(payload.model || (prev ? prev[3] : 'Google AI'), 24) || 'Google AI';
  var task = payload.task !== undefined ? sanitizeText_(payload.task, 48) : (prev ? sanitizeText_(prev[6], 48) : '處理雲端任務中');
  var source = sanitizeText_(payload.source || (prev ? prev[10] : 'cloud'), 16) || 'cloud';

  var tokensDelta = Math.max(0, Math.min(5000000, Number(payload.tokensDelta || 0) || 0));
  var turnsDelta = Math.max(0, Math.min(1000, Number(payload.turnsDelta || 0) || 0));
  var prevTok = prev ? Math.max(0, Number(prev[7]) || 0) : 0;
  var prevTurns = prev ? Math.max(0, Number(prev[8]) || 0) : 0;

  var nextRow = [
    cellSafeText_(id),
    cellSafeText_(name),
    cellSafeText_(tool),
    cellSafeText_(model),
    cellSafeText_(zone),
    cellSafeText_(state),
    cellSafeText_(task),
    prevTok + tokensDelta,
    prevTurns + turnsDelta,
    nowIso,
    cellSafeText_(source)
  ];

  if (foundRow !== -1) {
    sheet.getRange(foundRow, 1, 1, 11).setValues([nextRow]);
  } else {
    if (lastRow - 1 >= MAX_AGENT_ROWS) {
      var allRows = sheet.getRange(2, 1, lastRow - 1, 11).getValues();
      var evictIdx = -1;
      for (var k = 0; k < allRows.length; k++) {
        var rid = String(allRows[k][0]);
        if (rid !== 'cloud-antigravity' && rid !== 'mobile-gemini') {
          evictIdx = k + 2;
          break;
        }
      }
      if (evictIdx !== -1) sheet.deleteRow(evictIdx);
    }
    sheet.appendRow(nextRow);
  }

  addQuota_(quotaSheet, tool, tokensDelta, turnsDelta);
}

function appendMeetingLog_(ss, payload) {
  var sheets = ensureSheets_(ss);
  var meetingSheet = sheets.meetingSheet;

  var meetingId = sanitizeText_(payload.meetingId || ('mtg-' + todayTaipei_()), 36);
  var rawDept = String(payload.dept || 'req').trim().toLowerCase();
  var dept = rawDept === 'boss' ? 'boss' : normalizeZone_(rawDept);
  var deptName = sanitizeText_(payload.deptName || (DEPT_NAMES[dept] || (dept === 'boss' ? '老闆・主席' : dept)), 24);
  var roleTag = sanitizeText_(payload.roleTag || '補充', 12) || '補充';
  var summary = sanitizeText_(payload.summary !== undefined ? payload.summary : payload.text, 220);
  var topic = sanitizeText_(payload.topic || '', 80);
  var ts = sanitizeText_(payload.timestamp || new Date().toISOString(), 36) || new Date().toISOString();

  var lastRow = meetingSheet.getLastRow();
  var seq = Number(payload.seq) || (lastRow >= 2 ? lastRow : 1);

  if (lastRow - 1 >= MAX_MEETING_ROWS) {
    var overflow = (lastRow - 1) - MAX_MEETING_ROWS + 1;
    meetingSheet.deleteRows(2, overflow);
  }

  meetingSheet.appendRow([
    cellSafeText_(meetingId),
    seq,
    cellSafeText_(dept),
    cellSafeText_(deptName),
    cellSafeText_(roleTag),
    cellSafeText_(summary),
    ts,
    cellSafeText_(topic)
  ]);

  if (payload.updateAgent && DEPT_NAMES[dept]) {
    var isClosing = (roleTag === '結束' || roleTag === '決議');
    upsertAgent_(ss, {
      id: payload.agentId || ('dept-' + dept),
      name: payload.agentName || deptName,
      tool: 'gemini',
      model: 'Google AI',
      zone: isClosing ? dept : 'meeting',
      state: isClosing ? 'waiting' : 'meeting',
      task: sanitizeText_(summary || (isClosing ? '會議結束歸位' : '跨部門會議發言中'), 48),
      source: 'cloud'
    });
  }

  return {
    id: meetingId + '-' + seq,
    meetingId: meetingId,
    seq: seq,
    dept: dept,
    deptName: deptName,
    roleTag: roleTag,
    text: summary,
    summary: summary,
    timestamp: ts,
    topic: topic,
    round: Number(payload.round) || 1,
    source: sanitizeText_(payload.source || 'cloud', 16) || 'cloud'
  };
}

function clearMeetingLog_(ss) {
  var sheets = ensureSheets_(ss);
  var meetingSheet = sheets.meetingSheet;
  var lastRow = meetingSheet.getLastRow();
  if (lastRow >= 2) {
    meetingSheet.deleteRows(2, lastRow - 1);
  }
}

function deleteAgent_(ss, id, allowCoreDelete) {
  var cleanId = sanitizeText_(id, 36);
  if (!cleanId) return false;
  if (!allowCoreDelete && (cleanId === 'cloud-antigravity' || cleanId === 'mobile-gemini')) {
    return false;
  }
  var sheet = ensureSheets_(ss).agentsSheet;
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return false;
  var rows = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = rows.length - 1; i >= 0; i--) {
    var rowId = String(rows[i][0]);
    if (rowId === cleanId || rowId === "'" + cleanId) {
      sheet.deleteRow(i + 2);
      return true;
    }
  }
  return false;
}

function batchUpdateState_(ss, nextState, includeIds) {
  var st = String(nextState || '').toLowerCase();
  if (!ALLOWED_STATES[st]) throw new Error('Invalid state');
  var sheet = ensureSheets_(ss).agentsSheet;
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  var idFilter = Array.isArray(includeIds) && includeIds.length > 0 ? {} : null;
  if (idFilter) {
    for (var j = 0; j < includeIds.length; j++) idFilter[String(includeIds[j])] = true;
  }
  var nowIso = new Date().toISOString();
  var range = sheet.getRange(2, 1, lastRow - 1, 11);
  var rows = range.getValues();
  for (var i = 0; i < rows.length; i++) {
    var rid = String(rows[i][0]);
    var src = String(rows[i][10] || '');
    if (idFilter ? idFilter[rid] : src !== 'local') {
      rows[i][5] = st;
      rows[i][9] = nowIso;
    }
  }
  range.setValues(rows);
}

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  var expected = PropertiesService.getScriptProperties().getProperty(OFFICE_PROP_KEY) || '';
  if (!expected || expected.length < 16 || !timingSafeEqual_(String(params.token || ''), expected)) {
    return jsonOut_({ ok: false, error: 'Unauthorized' });
  }

  var action = String(params.action || 'state').toLowerCase();
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  if (action === 'state') {
    return jsonOut_(readSnapshot_(ss));
  }

  if (action === 'ping') {
    var lock = LockService.getScriptLock();
    lock.waitLock(5000);
    try {
      var stateParam = String(params.state || 'thinking').toLowerCase();
      var defaultTask = stateParam === 'thinking'
        ? '手機 Gemini App 對話進行中'
        : stateParam === 'waiting'
          ? '手機 Gemini App 回覆待確認'
          : '待命休憩中';
      upsertAgent_(ss, {
        id: params.id || 'mobile-gemini',
        name: params.name || '吉米尼・手機App',
        tool: params.tool || 'gemini',
        model: params.model || 'Gemini App',
        zone: normalizeZone_(params.zone || 'req'),
        state: stateParam,
        task: params.task !== undefined ? params.task : defaultTask,
        tokensDelta: Number(params.tokensDelta || 0) || 0,
        turnsDelta: params.turnsDelta !== undefined ? (Number(params.turnsDelta) || 0) : (stateParam === 'thinking' ? 1 : 0),
        source: 'mobile'
      });
      return jsonOut_(readSnapshot_(ss));
    } finally {
      lock.releaseLock();
    }
  }

  return jsonOut_({ ok: false, error: 'Unsupported action' });
}

function doPost(e) {
  var body = {};
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '';
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    return jsonOut_({ ok: false, error: 'Invalid JSON payload' });
  }

  var expected = PropertiesService.getScriptProperties().getProperty(OFFICE_PROP_KEY) || '';
  if (!expected || expected.length < 16 || !timingSafeEqual_(String(body.token || ''), expected)) {
    return jsonOut_({ ok: false, error: 'Unauthorized' });
  }

  var action = String(body.action || 'state').toLowerCase();
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  if (action === 'state') {
    return jsonOut_(readSnapshot_(ss));
  }

  if (action === 'meeting_turn') {
    if (!getGeminiApiKey_()) {
      return jsonOut_({
        ok: false,
        code: 'NO_API_KEY',
        error: 'Apps Script 尚未設定指令碼屬性 GEMINI_API_KEY，請先於「專案設定 → 指令碼屬性」新增金鑰。'
      });
    }
    var rawTurnDept = normalizeZone_(body.dept || 'req');
    var turnDept = DEPT_NAMES[rawTurnDept] ? rawTurnDept : 'req';
    var turnTopic = sanitizeText_(body.topic, 80) || '跨部門討論';
    var turnMtgId = sanitizeText_(body.meetingId || ('mtg-' + todayTaipei_()), 36);
    var turnRound = Math.max(1, Math.min(10, Number(body.round) || 1));
    var turnTotal = Math.max(turnRound, Math.min(10, Number(body.totalRounds) || turnRound));
    var isSum = Boolean(body.isSummary);
    var isInt = Boolean(body.isInterject);
    var turnHistory = Array.isArray(body.history) ? body.history : [];

    var geminiReply;
    try {
      geminiReply = callGeminiDeptGas_(turnDept, turnTopic, turnHistory, turnRound, turnTotal, isSum, isInt);
    } catch (err) {
      return jsonOut_({
        ok: false,
        code: err && err.message === 'NO_API_KEY' ? 'NO_API_KEY' : 'GEMINI_ERROR',
        error: err && err.message ? sanitizeText_(err.message, 160) : 'Gemini API error'
      });
    }

    var mtLock = LockService.getScriptLock();
    mtLock.waitLock(5000);
    try {
      var savedMsg = appendMeetingLog_(ss, {
        meetingId: turnMtgId,
        dept: turnDept,
        deptName: DEPT_NAMES[turnDept],
        roleTag: geminiReply.tag,
        summary: geminiReply.text,
        topic: turnTopic,
        round: turnRound,
        source: 'cloud-gemini',
        updateAgent: Boolean(body.updateAgent)
      });
      addQuota_(ensureSheets_(ss).quotaSheet, 'gemini', geminiReply.tokens, 1);
      var postSnap = readSnapshot_(ss);
      return jsonOut_({
        ok: true,
        message: savedMsg,
        tokens: geminiReply.tokens,
        quota: postSnap.quota,
        capabilities: postSnap.capabilities
      });
    } catch (err) {
      return jsonOut_({ ok: false, error: err && err.message ? err.message : 'Server error' });
    } finally {
      mtLock.releaseLock();
    }
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    if (action === 'upsert') {
      upsertAgent_(ss, body);
      return jsonOut_(readSnapshot_(ss));
    }
    if (action === 'delete') {
      var removed = deleteAgent_(ss, body.id, Boolean(body.force));
      var snap = readSnapshot_(ss);
      snap.removed = removed;
      return jsonOut_(snap);
    }
    if (action === 'batchstate') {
      batchUpdateState_(ss, body.state, body.includeIds);
      return jsonOut_(readSnapshot_(ss));
    }
    if (action === 'meetinglog') {
      appendMeetingLog_(ss, body);
      return jsonOut_(readSnapshot_(ss));
    }
    if (action === 'meetingclear') {
      clearMeetingLog_(ss);
      return jsonOut_(readSnapshot_(ss));
    }
    return jsonOut_({ ok: false, error: 'Unsupported action' });
  } catch (err) {
    return jsonOut_({ ok: false, error: err && err.message ? err.message : 'Server error' });
  } finally {
    lock.releaseLock();
  }
}
