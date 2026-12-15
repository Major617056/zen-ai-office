#!/usr/bin/env node
/**
 * 築夢禪居 — 本機 AI 辦公室與跨部門會議監控伺服器 (Zero-Dependency Node.js ESM v2.0)
 *
 * 隱私承諾：
 * - 僅綁定 127.0.0.1 (本機迴路)，絕不對外網開放。
 * - 僅讀取對話狀態 (coding / thinking / waiting / resting / meeting)、部門與今日 Token 統計，
 *   絕不讀取或輸出本機對話原文、程式碼片段或個人機密內容。
 * - GEMINI_API_KEY 僅於本機記憶體或 .env.local 讀取並直接傳送至 Google Gemini API，絕不回傳前端。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadLocalEnvFile() {
  const envPath = path.join(__dirname, '.env.local');
  let raw = '';
  try {
    raw = fs.readFileSync(envPath, 'utf8');
  } catch {
    return;
  }
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined && process.env[key] !== '') continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

loadLocalEnvFile();

const HOST = '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT || '3899', 10) || 3899;
const WATCHER_VERSION = '2.0.0';
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';

const CLAUDE_DIR = process.env.CLAUDE_DIR || path.join(os.homedir(), '.claude', 'projects');
const CODEX_DIR = process.env.CODEX_DIR || path.join(os.homedir(), '.codex', 'sessions');
const GEMINI_DIR = process.env.GEMINI_DIR || path.join(os.homedir(), '.gemini');

const DAY_MS = 24 * 60 * 60 * 1000;
const MANUAL_TTL_MS = 15 * 60 * 1000;
const SCAN_INTERVAL_MS = 2000;
const MAX_MANUAL_AGENTS = 32;
const MAX_SSE_CLIENTS = 16;
const MAX_MEETING_MESSAGES = 60;
const EXTRA_ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);
const ALLOW_FILE_ORIGIN = process.env.ALLOW_FILE_ORIGIN === '1';

const DEPARTMENTS = [
  {
    key: 'req',
    num: '01',
    name: '需求企劃部',
    shortName: '企劃・小策',
    agentId: 'dept-req',
    skin: 'manager',
    persona: '你是「01 需求企劃部（小策）」，代表使用者價值與需求範圍控管。開會時優先確認痛點、目標族群、MVP 邊界與防過度設計。'
  },
  {
    key: 'plan',
    num: '02',
    name: '系統規劃部',
    shortName: '規劃・思源',
    agentId: 'dept-plan',
    skin: 'scholar',
    persona: '你是「02 系統規劃部（思源）」，負責系統架構拆解、資料流向、相容性評估與技術取捨。開會時點出依賴順序與降級備案。'
  },
  {
    key: 'design',
    num: '03',
    name: '介面設計部',
    shortName: '設計・彩繪',
    agentId: 'dept-design',
    skin: 'canva',
    persona: '你是「03 介面設計部（彩繪）」，負責視覺排版、雙主題一致性與手機單手拇指操作體驗。開會時關注資訊層級與互動直覺性。'
  },
  {
    key: 'dev',
    num: '04',
    name: '程式開發部',
    shortName: '開發・小碼',
    agentId: 'dept-dev',
    skin: 'coder',
    persona: '你是「04 程式開發部（小碼）」，負責工程落地、效能與資安規範（純單檔零外部資源、CSP、零危險 DOM 注入）。開會時務實評估實作成本與資安紅線。'
  },
  {
    key: 'test',
    num: '05',
    name: '品質測試部',
    shortName: '測試・小檢',
    agentId: 'dept-test',
    skin: 'gemini',
    persona: '你是「05 品質測試部（小檢）」，專責邊界條件、窄螢幕破版、斷線容錯與回歸驗證。開會時挑出其他部門遺漏的風險與失敗情境。'
  },
  {
    key: 'accept',
    num: '06',
    name: '驗收交付部',
    shortName: '驗收・領航',
    agentId: 'dept-accept',
    skin: 'antigravity',
    persona: '你是「06 驗收交付部（領航）」，負責整合各部門意見、收斂分歧、訂出清晰可執行的驗收標準與最終結論。'
  }
];

const DEPT_MAP = Object.fromEntries(DEPARTMENTS.map((d) => [d.key, d]));
const DEPT_KEYS = DEPARTMENTS.map((d) => d.key);
const LEGACY_ZONE_MAP = {
  dream: 'req',
  brain: 'plan',
  maker: 'dev',
  garden: 'accept'
};

const VALID_STATES = new Set(['coding', 'thinking', 'waiting', 'resting', 'done', 'meeting']);
const VALID_ZONES = new Set([...DEPT_KEYS, 'meeting', 'dream', 'maker', 'brain', 'garden']);
const ALLOWED_ROLE_TAGS = new Set(['提案', '補充', '質疑', '風險', '決議']);

const manualAgents = new Map();
let manualTokensDate = getLocalDateKey();
let manualTokensByTool = { claude: 0, codex: 0, gemini: 0, custom: 0 };
let manualTokensByDept = { req: 0, plan: 0, design: 0, dev: 0, test: 0, accept: 0 };
let manualTurnsToday = 0;

let cachedSnapshot = null;
let lastScanAt = 0;
const sseClients = new Set();

let meetingRunSeq = 0;
let meetingAbortController = null;
const meetingState = {
  active: false,
  running: false,
  status: 'idle', // idle | running | concluded | stopped | error
  meetingId: '',
  topic: '',
  participants: [...DEPT_KEYS],
  rounds: 1,
  currentRound: 0,
  speakingDept: '',
  mode: 'gemini',
  error: '',
  startedAt: '',
  updatedAt: '',
  messages: []
};

function getLocalDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isTodayTimestamp(ts, fallbackMtimeMs) {
  const today = getLocalDateKey();
  if (typeof ts === 'number' && Number.isFinite(ts)) {
    const ms = ts < 1e12 ? ts * 1000 : ts;
    return getLocalDateKey(new Date(ms)) === today;
  }
  if (typeof ts === 'string' && ts.trim()) {
    const parsed = Date.parse(ts);
    if (!Number.isNaN(parsed)) {
      return getLocalDateKey(new Date(parsed)) === today;
    }
  }
  if (typeof fallbackMtimeMs === 'number') {
    return getLocalDateKey(new Date(fallbackMtimeMs)) === today;
  }
  return false;
}

function resetDailyManualIfNeeded() {
  const today = getLocalDateKey();
  if (manualTokensDate !== today) {
    manualTokensDate = today;
    manualTokensByTool = { claude: 0, codex: 0, gemini: 0, custom: 0 };
    manualTokensByDept = { req: 0, plan: 0, design: 0, dev: 0, test: 0, accept: 0 };
    manualTurnsToday = 0;
  }
}

function sanitizeLabel(raw, maxLen = 48) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

function normalizeZone(rawZone, task = '') {
  const z = String(rawZone || '').trim().toLowerCase();
  if (LEGACY_ZONE_MAP[z]) return LEGACY_ZONE_MAP[z];
  if (DEPT_MAP[z] || z === 'meeting') return z;
  const m = String(task || '').match(/^\[(T[23])・(企劃|規劃|設計|開發|實作|測試|驗證|驗收|完成)\]/);
  if (m) {
    const stageMap = {
      '企劃': 'req',
      '規劃': 'plan',
      '設計': 'design',
      '開發': 'dev',
      '實作': 'dev',
      '測試': 'test',
      '驗證': 'test',
      '驗收': 'accept',
      '完成': 'accept'
    };
    if (stageMap[m[2]]) return stageMap[m[2]];
  }
  return 'dev';
}

function inferZone(project = '', tool = '') {
  const p = String(project).toLowerCase();
  if (/(req|dream|asset|wealth|finance|invest|stock|portfolio|需求|企劃|築夢|資產|理財|投資)/.test(p)) {
    return 'req';
  }
  if (/(plan|second-brain|brain|para|note|knowledge|vault|arch|規劃|架構|大腦|筆記|知識)/.test(p)) {
    return 'plan';
  }
  if (/(design|ui|ux|css|figma|stitch|設計|介面|視覺)/.test(p)) {
    return 'design';
  }
  if (/(test|qa|spec|verify|audit|測試|品質|驗證)/.test(p)) {
    return 'test';
  }
  if (/(accept|release|deploy|delivery|驗收|交付)/.test(p)) {
    return 'accept';
  }
  if (tool === 'gemini' && !p) return 'plan';
  return 'dev';
}

function normalizeProjectName(rawName) {
  let s = String(rawName || '').trim();
  if (!s) return '本機工作區';
  if (s.includes('/') || s.includes('\\')) {
    const parts = s.split(/[\\/]+/).filter(Boolean);
    s = parts[parts.length - 1] || s;
  }
  if (s.startsWith('-') && s.includes('-')) {
    const segs = s.split('-').filter(Boolean);
    if (segs.length >= 2) {
      s = segs.slice(-2).join('-');
    } else if (segs.length === 1) {
      s = segs[0];
    }
  }
  return sanitizeLabel(s, 26) || '本機工作區';
}

function makeAgentDisplayName(tool, project, index) {
  const prefixMap = {
    claude: ['克勞德', '小嵐', '墨竹', '星瀾'],
    codex: ['柯德斯', '阿翰', '青松', '追風'],
    gemini: ['吉米尼', '玄曜', '清茶', '流雲'],
    custom: ['協作員', '特派員', '小助手', '旅人']
  };
  const pool = prefixMap[tool] || prefixMap.custom;
  const base = pool[index % pool.length];
  const proj = sanitizeLabel(project, 18);
  return proj ? `${base}・${proj}` : base;
}

function defaultLocalTask(tool, state) {
  const map = {
    coding: '本機終端機實作中',
    thinking: '本機終端機思考中',
    waiting: '等待本機回覆確認',
    meeting: '跨部門會議討論中',
    done: '本機任務已完成'
  };
  return map[state] || '本機待機休憩中';
}

function walkRecentFiles(rootDir, exts, maxDepth = 5, maxAgeMs = DAY_MS) {
  const results = [];
  if (!rootDir) return results;
  let rootStat;
  try {
    rootStat = fs.statSync(rootDir);
  } catch {
    return results;
  }
  if (!rootStat.isDirectory()) return results;

  const now = Date.now();
  const stack = [{ dir: rootDir, depth: 0 }];

  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const fullPath = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth < maxDepth) {
          stack.push({ dir: fullPath, depth: depth + 1 });
        }
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!exts.has(ext)) continue;
        try {
          const st = fs.statSync(fullPath);
          if (now - st.mtimeMs <= maxAgeMs) {
            results.push({ path: fullPath, mtimeMs: st.mtimeMs, size: st.size, dir });
          }
        } catch {
          // ignore unreadable file
        }
      }
    }
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

function readTailText(filePath, fileSize, maxBytes = 262144) {
  const bytesToRead = Math.min(fileSize, maxBytes);
  if (bytesToRead <= 0) return '';
  const start = Math.max(0, fileSize - bytesToRead);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(bytesToRead);
    const readBytes = fs.readSync(fd, buf, 0, bytesToRead, start);
    let text = buf.subarray(0, readBytes).toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      if (nl !== -1) text = text.slice(nl + 1);
    }
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

function parseJsonLines(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // skip incomplete tail line
    }
  }
  return out;
}

function extractUsageSum(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const input = Number(usage.input_tokens || usage.inputTokens || 0) || 0;
  const output = Number(usage.output_tokens || usage.outputTokens || 0) || 0;
  const cacheRead = Number(usage.cache_read_input_tokens || usage.cached_input_tokens || 0) || 0;
  const cacheCreate = Number(usage.cache_creation_input_tokens || 0) || 0;
  const total = Number(usage.total_tokens || usage.totalTokenCount || 0) || 0;
  const summed = input + output + cacheRead + cacheCreate;
  return Math.max(summed, total);
}

const CODING_TOOL_NAMES = new Set([
  'write', 'edit', 'multiedit', 'bash', 'notebookedit',
  'apply_patch', 'exec_command', 'local_shell_call', 'write_to_file',
  'replace_file_content', 'run_command', 'shell'
]);

function scanClaudeSessions() {
  const files = walkRecentFiles(CLAUDE_DIR, new Set(['.jsonl']), 4, DAY_MS).slice(0, 24);
  const now = Date.now();
  const agents = [];
  let totalTokensToday = 0;
  let totalTurnsToday = 0;

  files.forEach((f, idx) => {
    let text = '';
    try {
      text = readTailText(f.path, f.size, 262144);
    } catch {
      return;
    }
    const entries = parseJsonLines(text);
    if (entries.length === 0) return;

    const usageByMsg = new Map();
    let anonymousUsage = 0;
    let turns = 0;
    let model = 'Claude';
    let projectRaw = path.basename(f.dir);
    let lastMeaningful = null;

    for (const item of entries) {
      if (item.cwd) projectRaw = item.cwd;
      const msg = item.message || item;
      if (msg && typeof msg.model === 'string' && msg.model) {
        model = sanitizeLabel(msg.model, 24);
      }

      const todayFlag = isTodayTimestamp(item.timestamp || msg?.timestamp, f.mtimeMs);
      if (todayFlag) {
        if (item.type === 'user' || item.type === 'assistant' || msg?.role === 'user' || msg?.role === 'assistant') {
          turns += 1;
        }
        const usageObj = msg?.usage || item.usage;
        if (usageObj) {
          const tok = extractUsageSum(usageObj);
          const msgId = msg?.id || item.requestId || item.uuid;
          if (msgId) {
            usageByMsg.set(String(msgId), Math.max(usageByMsg.get(String(msgId)) || 0, tok));
          } else {
            anonymousUsage += tok;
          }
        }
      }

      if (item.type === 'user' || item.type === 'assistant' || item.type === 'tool_use' || msg?.role) {
        lastMeaningful = item;
      }
    }

    let fileTokens = anonymousUsage;
    for (const val of usageByMsg.values()) fileTokens += val;
    totalTokensToday += fileTokens;
    totalTurnsToday += turns;

    const ageSec = Math.max(0, Math.round((now - f.mtimeMs) / 1000));
    let state = 'resting';
    let hasToolUse = false;
    let hasThinking = false;
    let isAssistantTextEnd = false;
    let isUserWait = false;

    if (lastMeaningful) {
      const msg = lastMeaningful.message || lastMeaningful;
      const role = msg?.role || lastMeaningful.type;
      const content = msg?.content;
      const blocks = Array.isArray(content) ? content : [];
      for (const b of blocks) {
        if (b && b.type === 'tool_use') {
          hasToolUse = true;
          const tName = String(b.name || '').toLowerCase();
          if (CODING_TOOL_NAMES.has(tName)) hasToolUse = true;
        }
        if (b && b.type === 'thinking') hasThinking = true;
      }
      if (lastMeaningful.type === 'tool_use') hasToolUse = true;
      if (role === 'user') isUserWait = true;
      if (role === 'assistant' && !hasToolUse) {
        if (msg?.stop_reason === 'end_turn' || (!hasThinking && (typeof content === 'string' || blocks.some((b) => b?.type === 'text')))) {
          isAssistantTextEnd = true;
        }
      }
    }

    if (hasToolUse && ageSec <= 25) {
      state = 'coding';
    } else if ((isUserWait || hasThinking) && ageSec <= 45) {
      state = 'thinking';
    } else if (isAssistantTextEnd && (lastMeaningful?.message?.stop_reason === 'end_turn' ? ageSec <= 600 : (ageSec > 45 && ageSec <= 600))) {
      state = 'waiting';
    } else if (ageSec <= 45) {
      state = 'thinking';
    } else if (ageSec <= 600) {
      state = 'waiting';
    } else {
      state = 'resting';
    }

    const project = normalizeProjectName(projectRaw);
    agents.push({
      id: `claude-${path.basename(f.path, '.jsonl').slice(0, 14)}`,
      name: makeAgentDisplayName('claude', project, idx),
      tool: 'claude',
      model,
      project,
      zone: inferZone(project, 'claude'),
      state,
      task: defaultLocalTask('claude', state),
      tokensToday: fileTokens,
      turnsToday: turns,
      updatedAt: new Date(f.mtimeMs).toISOString(),
      elapsedSec: ageSec,
      source: 'local'
    });
  });

  return { agents, tokens: totalTokensToday, turns: totalTurnsToday };
}

function scanCodexSessions() {
  const files = walkRecentFiles(CODEX_DIR, new Set(['.jsonl']), 5, DAY_MS).slice(0, 20);
  const now = Date.now();
  const agents = [];
  let totalTokensToday = 0;
  let totalTurnsToday = 0;

  files.forEach((f, idx) => {
    let text = '';
    try {
      text = readTailText(f.path, f.size, 262144);
    } catch {
      return;
    }
    const entries = parseJsonLines(text);
    if (entries.length === 0) return;

    let projectRaw = path.basename(f.dir);
    let model = 'Codex';
    let maxCumulativeTokens = 0;
    let deltaTokens = 0;
    let turns = 0;
    let lastKind = 'unknown';

    for (const item of entries) {
      const payload = item.payload || item;
      if (item.type === 'session_meta' && payload) {
        if (payload.cwd) projectRaw = payload.cwd;
        if (payload.model) model = sanitizeLabel(payload.model, 24);
      }
      if (payload?.model) model = sanitizeLabel(payload.model, 24);

      const todayFlag = isTodayTimestamp(item.timestamp, f.mtimeMs);
      if (todayFlag) {
        if (item.type === 'event_msg' && payload?.type === 'token_count') {
          const totalUsage = payload.info?.total_token_usage;
          const lastUsage = payload.info?.last_token_usage;
          if (totalUsage) {
            maxCumulativeTokens = Math.max(maxCumulativeTokens, extractUsageSum(totalUsage));
          } else if (lastUsage) {
            deltaTokens += extractUsageSum(lastUsage);
          }
        } else if (item.usage || payload?.usage) {
          deltaTokens += extractUsageSum(item.usage || payload.usage);
        }

        if (
          payload?.type === 'user_message' ||
          payload?.type === 'agent_message' ||
          payload?.type === 'message' ||
          item.type === 'user' ||
          item.type === 'assistant'
        ) {
          turns += 1;
        }
      }

      const kind = payload?.type || item.type || '';
      if (kind && kind !== 'token_count' && kind !== 'session_meta') {
        lastKind = String(kind).toLowerCase();
      }
      if (payload?.role === 'assistant' && kind === 'message') {
        lastKind = 'agent_message';
      } else if (payload?.role === 'user' && kind === 'message') {
        lastKind = 'user_message';
      }
    }

    const fileTokens = Math.max(maxCumulativeTokens, deltaTokens);
    totalTokensToday += fileTokens;
    totalTurnsToday += turns;

    const ageSec = Math.max(0, Math.round((now - f.mtimeMs) / 1000));
    let state = 'resting';
    if (
      (lastKind.includes('function_call') || lastKind.includes('exec_command') || lastKind.includes('shell') || lastKind.includes('patch') || lastKind === 'coding') &&
      ageSec <= 25
    ) {
      state = 'coding';
    } else if ((lastKind.includes('reasoning') || lastKind.includes('user_message') || lastKind === 'thinking') && ageSec <= 45) {
      state = 'thinking';
    } else if ((lastKind.includes('agent_message') || lastKind === 'waiting') && ageSec <= 600) {
      state = 'waiting';
    } else if (ageSec <= 45) {
      state = 'thinking';
    } else if (ageSec <= 600) {
      state = 'waiting';
    } else {
      state = 'resting';
    }

    const project = normalizeProjectName(projectRaw);
    agents.push({
      id: `codex-${path.basename(f.path, '.jsonl').slice(0, 14)}`,
      name: makeAgentDisplayName('codex', project, idx),
      tool: 'codex',
      model,
      project,
      zone: inferZone(project, 'codex'),
      state,
      task: defaultLocalTask('codex', state),
      tokensToday: fileTokens,
      turnsToday: turns,
      updatedAt: new Date(f.mtimeMs).toISOString(),
      elapsedSec: ageSec,
      source: 'local'
    });
  });

  return { agents, tokens: totalTokensToday, turns: totalTurnsToday };
}

function scanGeminiSessions() {
  const roots = [
    path.join(GEMINI_DIR, 'tmp'),
    path.join(GEMINI_DIR, 'antigravity', 'brain'),
    path.join(GEMINI_DIR, 'jetski', 'brain')
  ];
  const files = [];
  for (const r of roots) {
    const found = walkRecentFiles(r, new Set(['.json', '.jsonl']), 5, DAY_MS);
    for (const f of found) {
      const base = path.basename(f.path);
      if (base === 'transcript_full.jsonl') continue;
      files.push(f);
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const now = Date.now();
  const agents = [];
  let totalTokensToday = 0;
  let totalTurnsToday = 0;

  files.slice(0, 18).forEach((f, idx) => {
    const ext = path.extname(f.path).toLowerCase();
    let entries = [];
    let metaProject = '';
    let metaModel = 'Gemini';
    let fileTokens = 0;

    try {
      if (ext === '.jsonl') {
        const text = readTailText(f.path, f.size, 131072);
        entries = parseJsonLines(text);
      } else {
        if (f.size > 512 * 1024) return;
        const raw = JSON.parse(fs.readFileSync(f.path, 'utf8'));
        if (Array.isArray(raw)) {
          entries = raw;
        } else if (raw && typeof raw === 'object') {
          if (raw.project || raw.workspace) metaProject = raw.project || raw.workspace;
          if (raw.model) metaModel = sanitizeLabel(raw.model, 24);
          if (raw.usage || raw.usageMetadata || raw.tokens) {
            if (isTodayTimestamp(raw.updatedAt || raw.timestamp, f.mtimeMs)) {
              fileTokens += extractUsageSum(raw.usage || raw.usageMetadata || { total_tokens: raw.tokens });
            }
          }
          if (Array.isArray(raw.messages)) entries = raw.messages;
          else if (Array.isArray(raw.history)) entries = raw.history;
          else if (Array.isArray(raw.events)) entries = raw.events;
          else entries = [raw];
        }
      }
    } catch {
      return;
    }

    if (entries.length === 0) return;

    let turns = 0;
    let lastItem = null;
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      if (item.project || item.cwd) metaProject = item.project || item.cwd;
      if (item.model) metaModel = sanitizeLabel(item.model, 24);
      if (isTodayTimestamp(item.timestamp || item.createdAt, f.mtimeMs)) {
        const r = String(item.role || item.type || '').toLowerCase();
        if (r === 'user' || r === 'model' || r === 'assistant' || r === 'gemini') {
          turns += 1;
        }
        const u = item.usage || item.usageMetadata;
        if (u) fileTokens += extractUsageSum(u);
        else if (typeof item.tokens === 'number') fileTokens += item.tokens;
      }
      lastItem = item;
    }

    if (turns === 0 && isTodayTimestamp(null, f.mtimeMs)) {
      turns = Math.min(entries.length, 4);
    }

    totalTokensToday += fileTokens;
    totalTurnsToday += turns;

    const ageSec = Math.max(0, Math.round((now - f.mtimeMs) / 1000));
    let state = 'resting';
    const lastStr = JSON.stringify(lastItem || {}).slice(0, 1200).toLowerCase();
    const hasTool = lastStr.includes('functioncall') || lastStr.includes('tool_use') || lastStr.includes('"state":"coding"');
    const isWait = lastStr.includes('"state":"waiting"') || lastStr.includes('"role":"model"') || lastStr.includes('"role":"assistant"');
    const isThink = lastStr.includes('"state":"thinking"') || lastStr.includes('"role":"user"');

    if (hasTool && ageSec <= 25) state = 'coding';
    else if (isThink && ageSec <= 45) state = 'thinking';
    else if (isWait && ageSec <= 600) state = 'waiting';
    else if (ageSec <= 45) state = 'thinking';
    else if (ageSec <= 600) state = 'waiting';
    else state = 'resting';

    const fallbackDir = path.basename(f.dir);
    const project = normalizeProjectName(metaProject || (fallbackDir === 'chats' || fallbackDir === 'logs' ? 'Gemini工作區' : fallbackDir));

    agents.push({
      id: `gemini-${path.basename(f.path, ext).slice(0, 14)}-${idx}`,
      name: makeAgentDisplayName('gemini', project, idx),
      tool: 'gemini',
      model: metaModel,
      project,
      zone: inferZone(project, 'gemini'),
      state,
      task: defaultLocalTask('gemini', state),
      tokensToday: fileTokens,
      turnsToday: turns,
      updatedAt: new Date(f.mtimeMs).toISOString(),
      elapsedSec: ageSec,
      source: 'local'
    });
  });

  return { agents, tokens: totalTokensToday, turns: totalTurnsToday };
}

function getCapabilities() {
  return {
    geminiMeeting: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()),
    model: GEMINI_MODEL
  };
}

function getPublicMeetingState() {
  return {
    active: meetingState.active,
    running: meetingState.running,
    status: meetingState.status,
    meetingId: meetingState.meetingId,
    topic: meetingState.topic,
    participants: [...meetingState.participants],
    rounds: meetingState.rounds,
    currentRound: meetingState.currentRound,
    speakingDept: meetingState.speakingDept,
    mode: meetingState.mode,
    error: meetingState.error,
    startedAt: meetingState.startedAt,
    updatedAt: meetingState.updatedAt,
    messages: meetingState.messages.map((m) => ({ ...m }))
  };
}

function collectState(force = false) {
  const now = Date.now();
  if (!force && cachedSnapshot && now - lastScanAt < SCAN_INTERVAL_MS) {
    return cachedSnapshot;
  }

  resetDailyManualIfNeeded();

  for (const [id, entry] of manualAgents.entries()) {
    if (entry.expiresAt && entry.expiresAt <= now) {
      manualAgents.delete(id);
    }
  }

  const claude = scanClaudeSessions();
  const codex = scanCodexSessions();
  const gemini = scanGeminiSessions();

  const manualList = Array.from(manualAgents.values()).map((a) => ({
    id: a.id,
    name: a.name,
    tool: a.tool,
    model: a.model,
    project: a.project,
    zone: normalizeZone(a.zone, a.task),
    state: a.state,
    task: a.task,
    tokensToday: a.tokensToday,
    turnsToday: a.turnsToday,
    updatedAt: a.updatedAt,
    elapsedSec: Math.max(0, Math.round((now - a.updatedMs) / 1000)),
    source: 'webhook'
  }));

  const meetingVirtualList = [];
  if (meetingState.active) {
    meetingState.participants.forEach((deptKey) => {
      const dept = DEPT_MAP[deptKey];
      if (!dept) return;
      const isSpeaking = meetingState.speakingDept === deptKey;
      const latestMsg = [...meetingState.messages].reverse().find((m) => m.dept === deptKey);
      const taskTxt = isSpeaking
        ? sanitizeLabel(`會議發言中：${meetingState.topic}`, 48)
        : (latestMsg ? sanitizeLabel(`[${latestMsg.roleTag}] ${latestMsg.text}`, 48) : sanitizeLabel(`跨部門會議：${meetingState.topic}`, 48));
      meetingVirtualList.push({
        id: dept.agentId,
        name: `${dept.num} ${dept.shortName}`,
        tool: 'gemini',
        model: GEMINI_MODEL,
        project: '跨部門會議室',
        zone: 'meeting',
        dept: deptKey,
        state: 'meeting',
        task: taskTxt,
        tokensToday: manualTokensByDept[deptKey] || 0,
        turnsToday: meetingState.messages.filter((m) => m.dept === deptKey).length,
        updatedAt: meetingState.updatedAt || new Date(now).toISOString(),
        elapsedSec: isSpeaking ? 0 : 2,
        source: 'meeting'
      });
    });
  }

  const rawCombined = [...meetingVirtualList, ...manualList, ...claude.agents, ...codex.agents, ...gemini.agents];
  const seenIds = new Set();
  const combined = [];
  for (const item of rawCombined) {
    if (!item || !item.id || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    combined.push(item);
  }

  const rank = { meeting: 0, waiting: 1, coding: 2, thinking: 3, done: 4, resting: 5 };
  combined.sort((a, b) => {
    const rDiff = (rank[a.state] ?? 6) - (rank[b.state] ?? 6);
    if (rDiff !== 0) return rDiff;
    return a.elapsedSec - b.elapsedSec;
  });

  const activeAgents = combined.slice(0, 8);

  const byTool = {
    claude: {
      tokens: claude.tokens + manualTokensByTool.claude,
      turns: claude.turns,
      agents: claude.agents.length
    },
    codex: {
      tokens: codex.tokens + manualTokensByTool.codex,
      turns: codex.turns,
      agents: codex.agents.length
    },
    gemini: {
      tokens: gemini.tokens + manualTokensByTool.gemini,
      turns: gemini.turns,
      agents: gemini.agents.length
    },
    custom: {
      tokens: manualTokensByTool.custom,
      turns: manualTurnsToday,
      agents: manualList.length
    }
  };

  const byDept = {};
  for (const k of DEPT_KEYS) {
    byDept[k] = { tokens: manualTokensByDept[k] || 0, turns: 0, agents: 0 };
  }
  for (const ag of combined) {
    const dKey = DEPT_MAP[ag.dept] ? ag.dept : (DEPT_MAP[ag.zone] ? ag.zone : 'dev');
    if (ag.source !== 'meeting') {
      byDept[dKey].tokens += ag.tokensToday || 0;
    }
    byDept[dKey].turns += ag.turnsToday || 0;
    byDept[dKey].agents += 1;
  }

  const todayTokens = byTool.claude.tokens + byTool.codex.tokens + byTool.gemini.tokens + byTool.custom.tokens;
  const todayTurns = byTool.claude.turns + byTool.codex.turns + byTool.gemini.turns + byTool.custom.turns;

  cachedSnapshot = {
    ok: true,
    mode: 'local-live',
    updatedAt: new Date(now).toISOString(),
    agents: activeAgents,
    quota: {
      todayTokens,
      todayTurns,
      byTool,
      byDept
    },
    capabilities: getCapabilities(),
    meeting: getPublicMeetingState(),
    watcherVersion: WATCHER_VERSION
  };
  lastScanAt = now;
  return cachedSnapshot;
}

function broadcastSse(snapshot) {
  if (sseClients.size === 0) return;
  const payload = `event: state\ndata: ${JSON.stringify(snapshot)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function broadcastMeeting() {
  const snapshot = collectState(true);
  if (sseClients.size === 0) return;
  const mtgPayload = `event: meeting\ndata: ${JSON.stringify(getPublicMeetingState())}\n\n`;
  const statePayload = `event: state\ndata: ${JSON.stringify(snapshot)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(mtgPayload);
      res.write(statePayload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseDepartmentReply(rawText, isSummary) {
  const cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  let tag = isSummary ? '決議' : '補充';
  let text = cleaned;

  try {
    const obj = JSON.parse(cleaned);
    if (obj && typeof obj === 'object') {
      if (typeof obj.tag === 'string' && ALLOWED_ROLE_TAGS.has(obj.tag.trim())) {
        tag = obj.tag.trim();
      }
      if (typeof obj.message === 'string' && obj.message.trim()) {
        text = obj.message.trim();
      }
    }
  } catch {
    const tagMatch = cleaned.match(/^\[(提案|補充|質疑|風險|決議)\]\s*(.*)$/s);
    if (tagMatch) {
      tag = tagMatch[1];
      text = tagMatch[2].trim();
    }
  }

  if (isSummary) tag = '決議';
  text = sanitizeLabel(text, 220) || '已評估本案，建議依各部門共識逐步推進並注意驗證標準。';
  return { tag, text };
}

async function callGeminiDepartment(dept, topic, history, roundNum, totalRounds, isSummary, signal) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('本機尚未設定 GEMINI_API_KEY');
  }

  const recentLines = history.slice(-10).map((m) => `[${m.deptName}][${m.roleTag}]: ${m.text}`).join('\n');
  const promptParts = [
    `會議議題：${topic}`,
    `目前進度：第 ${roundNum} / ${totalRounds} 輪${isSummary ? '（會議最終收斂決議）' : ''}`,
    recentLines ? `目前會議對話紀錄：\n${recentLines}` : '目前會議剛開始，請率先發言破題。',
    isSummary
      ? '請以「06 驗收交付部」身分整合上述所有部門與老闆提問的意見，給出 2～3 條明確、可落地的最終決議與下一步分工（總字數 80～150 字繁體中文）。tag 請填 "決議"。'
      : '請依你的部門專業立場發言，若有前人發言請點名回應（認同補充或提出疑問/風險）。總字數控制在 70～135 字繁體中文，語氣像真實同事開會，不要寫 Markdown 標題或列表符號。請回傳 JSON：{"tag":"提案|補充|質疑|風險|決議","message":"發言內容"}。'
  ];

  const timeoutSig = AbortSignal.timeout(25000);
  const combinedSignal = signal && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([signal, timeoutSig])
    : (signal || timeoutSig);

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    signal: combinedSignal,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: dept.persona }]
      },
      contents: [
        { role: 'user', parts: [{ text: promptParts.join('\n\n') }] }
      ],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 320,
        responseMimeType: 'application/json'
      }
    })
  });

  if (!res.ok) {
    let errMsg = `Gemini API HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      if (errJson?.error?.message) {
        errMsg = sanitizeLabel(String(errJson.error.message), 120) || errMsg;
      }
    } catch {
      // ignore non-json error
    }
    throw new Error(errMsg);
  }

  const data = await res.json();
  const candidateText = data?.candidates?.[0]?.content?.parts
    ?.map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .join('') || '';
  const parsed = parseDepartmentReply(candidateText, isSummary);
  const tokens = Math.max(0, Number(data?.usageMetadata?.totalTokenCount || 0) || 260);
  return { ...parsed, tokens };
}

function appendMeetingMessage(entry) {
  const msg = {
    id: `msg-${Date.now()}-${meetingState.messages.length + 1}`,
    seq: meetingState.messages.length + 1,
    dept: entry.dept,
    deptName: entry.deptName,
    roleTag: entry.roleTag,
    text: sanitizeLabel(entry.text, 240),
    timestamp: new Date().toISOString(),
    round: entry.round || meetingState.currentRound || 1,
    source: entry.source || 'gemini'
  };
  meetingState.messages.push(msg);
  if (meetingState.messages.length > MAX_MEETING_MESSAGES) {
    meetingState.messages.splice(0, meetingState.messages.length - MAX_MEETING_MESSAGES);
  }
  meetingState.updatedAt = msg.timestamp;
  return msg;
}

async function runMeetingTurns(runSeq, deptQueue, startRound, totalRounds, controller) {
  try {
    for (let r = startRound; r <= totalRounds; r++) {
      for (const deptKey of deptQueue) {
        if (runSeq !== meetingRunSeq || controller.signal.aborted) return;
        const dept = DEPT_MAP[deptKey];
        if (!dept) continue;

        const isLastSpeakerOverall = (r === totalRounds && deptKey === deptQueue[deptQueue.length - 1]);
        const isSummary = isLastSpeakerOverall && deptKey === 'accept';

        meetingState.currentRound = r;
        meetingState.speakingDept = deptKey;
        meetingState.updatedAt = new Date().toISOString();
        broadcastMeeting();

        const reply = await callGeminiDepartment(
          dept,
          meetingState.topic,
          meetingState.messages,
          r,
          totalRounds,
          isSummary,
          controller.signal
        );
        if (runSeq !== meetingRunSeq || controller.signal.aborted) return;

        resetDailyManualIfNeeded();
        manualTokensByTool.gemini += reply.tokens;
        manualTokensByDept[deptKey] = (manualTokensByDept[deptKey] || 0) + reply.tokens;
        manualTurnsToday += 1;

        appendMeetingMessage({
          dept: deptKey,
          deptName: `${dept.num} ${dept.name}`,
          roleTag: reply.tag,
          text: reply.text,
          round: r,
          source: 'gemini'
        });
        broadcastMeeting();
        await sleepAbortable(450, controller.signal);
      }
    }

    const lastMsg = meetingState.messages[meetingState.messages.length - 1];
    if (runSeq === meetingRunSeq && !controller.signal.aborted && (!lastMsg || lastMsg.roleTag !== '決議')) {
      const wrapKey = meetingState.participants.includes('accept')
        ? 'accept'
        : meetingState.participants[meetingState.participants.length - 1];
      const wrapDept = DEPT_MAP[wrapKey] || DEPT_MAP.accept;
      meetingState.speakingDept = wrapDept.key;
      meetingState.updatedAt = new Date().toISOString();
      broadcastMeeting();

      const summaryReply = await callGeminiDepartment(
        wrapDept,
        meetingState.topic,
        meetingState.messages,
        totalRounds,
        totalRounds,
        true,
        controller.signal
      );
      if (runSeq !== meetingRunSeq || controller.signal.aborted) return;

      resetDailyManualIfNeeded();
      manualTokensByTool.gemini += summaryReply.tokens;
      manualTokensByDept[wrapDept.key] = (manualTokensByDept[wrapDept.key] || 0) + summaryReply.tokens;
      manualTurnsToday += 1;

      appendMeetingMessage({
        dept: wrapDept.key,
        deptName: `${wrapDept.num} ${wrapDept.name}`,
        roleTag: '決議',
        text: summaryReply.text,
        round: totalRounds,
        source: 'gemini'
      });
    }

    if (runSeq === meetingRunSeq) {
      meetingState.running = false;
      meetingState.status = 'concluded';
      meetingState.speakingDept = '';
      meetingState.updatedAt = new Date().toISOString();
      broadcastMeeting();
    }
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted || runSeq !== meetingRunSeq) {
      return;
    }
    meetingState.running = false;
    meetingState.status = 'error';
    meetingState.speakingDept = '';
    meetingState.error = sanitizeLabel(String(err?.message || 'Gemini API 呼叫失敗'), 140);
    meetingState.updatedAt = new Date().toISOString();
    broadcastMeeting();
  }
}

function stopActiveMeeting(keepMessages = true) {
  meetingRunSeq += 1;
  if (meetingAbortController) {
    try {
      meetingAbortController.abort();
    } catch {}
    meetingAbortController = null;
  }
  meetingState.active = false;
  meetingState.running = false;
  meetingState.status = keepMessages && meetingState.messages.length > 0 ? 'stopped' : 'idle';
  meetingState.speakingDept = '';
  meetingState.error = '';
  meetingState.updatedAt = new Date().toISOString();
  if (!keepMessages) {
    meetingState.topic = '';
    meetingState.meetingId = '';
    meetingState.currentRound = 0;
    meetingState.messages = [];
  }
  broadcastMeeting();
}

function isAllowedHost(hostHeader) {
  if (typeof hostHeader !== 'string') return false;
  return /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i.test(hostHeader.trim());
}

function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  if (origin === 'null') return ALLOW_FILE_ORIGIN;
  if (origin === 'https://major617056.github.io') return true;
  if (EXTRA_ALLOWED_ORIGINS.has(origin)) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/i.test(origin);
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
}

function sendJson(req, res, status, data, skipCors = false) {
  setSecurityHeaders(res);
  if (!skipCors) setCorsHeaders(req, res);
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBodyJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > 65536) {
        settled = true;
        req.pause();
        reject(new Error('Payload too large'));
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function verifyJsonPostRequest(req, res) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    sendJson(req, res, 415, { ok: false, error: 'Content-Type must be application/json' });
    return false;
  }
  const contentLen = Number(req.headers['content-length']);
  if (Number.isFinite(contentLen) && contentLen > 65536) {
    res.setHeader('Connection', 'close');
    sendJson(req, res, 413, { ok: false, error: 'Payload too large' });
    return false;
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  if (!isAllowedHost(req.headers.host)) {
    sendJson(req, res, 403, { ok: false, error: 'Forbidden host' }, true);
    return;
  }

  let reqUrl;
  try {
    reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  } catch {
    sendJson(req, res, 400, { ok: false, error: 'Invalid URL' }, true);
    return;
  }
  const pathname = reqUrl.pathname;

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0 && !isAllowedOrigin(origin)) {
    if (req.method === 'OPTIONS' || pathname.startsWith('/api/')) {
      sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' }, true);
      return;
    }
  }

  if (req.method === 'OPTIONS') {
    setSecurityHeaders(res);
    setCorsHeaders(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const htmlPath = path.join(__dirname, 'index.html');
    try {
      const html = fs.readFileSync(htmlPath, 'utf8');
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(html);
    } catch {
      sendJson(req, res, 404, { ok: false, error: 'index.html not found next to watcher.mjs' });
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    const snapshot = collectState(false);
    sendJson(req, res, 200, snapshot);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/meeting') {
    sendJson(req, res, 200, {
      ok: true,
      meeting: getPublicMeetingState(),
      capabilities: getCapabilities()
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      sendJson(req, res, 429, { ok: false, error: 'Too many event stream connections' });
      return;
    }
    setSecurityHeaders(res);
    setCorsHeaders(req, res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    const initial = collectState(false);
    res.write(`event: state\ndata: ${JSON.stringify(initial)}\n\n`);
    res.write(`event: meeting\ndata: ${JSON.stringify(getPublicMeetingState())}\n\n`);
    sseClients.add(res);
    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/meeting/start') {
    if (!verifyJsonPostRequest(req, res)) return;
    try {
      const body = await readBodyJson(req);
      const caps = getCapabilities();
      if (!caps.geminiMeeting) {
        sendJson(req, res, 503, {
          ok: false,
          code: 'NO_API_KEY',
          error: '本機尚未設定 GEMINI_API_KEY 環境變數，可切換「單機模擬會議」體驗或於終端機設定後重啟 watcher.mjs。'
        });
        return;
      }

      const topic = sanitizeLabel(String(body.topic || ''), 120);
      if (!topic) {
        sendJson(req, res, 400, { ok: false, error: '請輸入會議議題' });
        return;
      }

      const requestedDepts = Array.isArray(body.departments)
        ? body.departments.map((d) => normalizeZone(d)).filter((d) => Boolean(DEPT_MAP[d]))
        : [];
      const participants = Array.from(new Set(requestedDepts));
      if (participants.length < 2) {
        sendJson(req, res, 400, { ok: false, error: '請至少選擇 2 個出席部門' });
        return;
      }

      const rounds = Math.max(1, Math.min(3, Number.parseInt(body.rounds || '1', 10) || 1));

      meetingRunSeq += 1;
      if (meetingAbortController) {
        try {
          meetingAbortController.abort();
        } catch {}
      }
      const controller = new AbortController();
      meetingAbortController = controller;

      const nowIso = new Date().toISOString();
      meetingState.active = true;
      meetingState.running = true;
      meetingState.status = 'running';
      meetingState.meetingId = `mtg-${Date.now()}`;
      meetingState.topic = topic;
      meetingState.participants = participants;
      meetingState.rounds = rounds;
      meetingState.currentRound = 1;
      meetingState.speakingDept = participants[0];
      meetingState.mode = 'gemini';
      meetingState.error = '';
      meetingState.startedAt = nowIso;
      meetingState.updatedAt = nowIso;
      meetingState.messages = [];

      appendMeetingMessage({
        dept: 'boss',
        deptName: '老闆・主席',
        roleTag: '議題',
        text: topic,
        round: 1,
        source: 'boss'
      });
      broadcastMeeting();

      runMeetingTurns(meetingRunSeq, participants, 1, rounds, controller);
      sendJson(req, res, 202, { ok: true, meeting: getPublicMeetingState() });
    } catch (err) {
      const status = err && err.message === 'Payload too large' ? 413 : 400;
      if (status === 413) res.setHeader('Connection', 'close');
      sendJson(req, res, status, { ok: false, error: err?.message || 'Bad request' });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/meeting/interject') {
    if (!verifyJsonPostRequest(req, res)) return;
    try {
      const body = await readBodyJson(req);
      const caps = getCapabilities();
      if (!caps.geminiMeeting) {
        sendJson(req, res, 503, {
          ok: false,
          code: 'NO_API_KEY',
          error: '本機尚未設定 GEMINI_API_KEY 環境變數，可直接使用單機模擬會議追問。'
        });
        return;
      }
      const msgText = sanitizeLabel(String(body.message || ''), 120);
      if (!msgText) {
        sendJson(req, res, 400, { ok: false, error: '請輸入老闆追問或指示內容' });
        return;
      }
      if (!meetingState.topic) {
        meetingState.topic = msgText;
      }

      const requestedDepts = Array.isArray(body.departments)
        ? body.departments.map((d) => normalizeZone(d)).filter((d) => Boolean(DEPT_MAP[d]))
        : [];
      const participants = requestedDepts.length >= 1
        ? Array.from(new Set(requestedDepts))
        : (meetingState.participants.length >= 1 ? meetingState.participants : [...DEPT_KEYS]);

      meetingRunSeq += 1;
      if (meetingAbortController) {
        try {
          meetingAbortController.abort();
        } catch {}
      }
      const controller = new AbortController();
      meetingAbortController = controller;

      const nextRound = Math.max(1, (meetingState.currentRound || 1) + 1);
      meetingState.active = true;
      meetingState.running = true;
      meetingState.status = 'running';
      meetingState.currentRound = nextRound;
      meetingState.totalRounds = Math.max(meetingState.totalRounds || 1, nextRound);
      meetingState.participants = participants;
      meetingState.error = '';
      meetingState.speakingDept = participants[0];
      appendMeetingMessage({
        dept: 'boss',
        deptName: '老闆・主席',
        roleTag: '提問',
        text: msgText,
        round: nextRound,
        source: 'boss'
      });
      broadcastMeeting();

      runMeetingTurns(meetingRunSeq, participants, nextRound, nextRound, controller);
      sendJson(req, res, 202, { ok: true, meeting: getPublicMeetingState() });
    } catch (err) {
      const status = err && err.message === 'Payload too large' ? 413 : 400;
      if (status === 413) res.setHeader('Connection', 'close');
      sendJson(req, res, status, { ok: false, error: err?.message || 'Bad request' });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/meeting/stop') {
    if (!verifyJsonPostRequest(req, res)) return;
    stopActiveMeeting(true);
    sendJson(req, res, 200, { ok: true, meeting: getPublicMeetingState(), state: collectState(true) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/meeting/clear') {
    if (!verifyJsonPostRequest(req, res)) return;
    stopActiveMeeting(false);
    sendJson(req, res, 200, { ok: true, meeting: getPublicMeetingState(), state: collectState(true) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/report') {
    if (!verifyJsonPostRequest(req, res)) return;
    try {
      const body = await readBodyJson(req);
      resetDailyManualIfNeeded();
      const id = sanitizeLabel(String(body.id || `manual-${Date.now()}`), 36);
      if (!id) {
        sendJson(req, res, 400, { ok: false, error: 'Missing id' });
        return;
      }
      const toolRaw = String(body.tool || 'gemini').toLowerCase();
      const tool = ['claude', 'codex', 'gemini', 'custom'].includes(toolRaw) ? toolRaw : 'gemini';
      const stateRaw = String(body.state || 'coding').toLowerCase();
      const state = VALID_STATES.has(stateRaw) ? stateRaw : 'coding';
      const project = sanitizeLabel(String(body.project || ''), 24);
      const task = sanitizeLabel(String(body.task ?? '處理部門任務中'), 48);
      const zoneRaw = String(body.zone || '').toLowerCase();
      const zone = VALID_ZONES.has(zoneRaw) ? normalizeZone(zoneRaw, task) : inferZone(project, tool);
      const tokensDelta = Math.max(0, Math.min(5000000, Number(body.tokensDelta || 0) || 0));

      const existing = manualAgents.get(id);
      if (!existing && manualAgents.size >= MAX_MANUAL_AGENTS) {
        const oldestKey = manualAgents.keys().next().value;
        if (oldestKey !== undefined) manualAgents.delete(oldestKey);
      }

      const now = Date.now();
      if (tokensDelta > 0) {
        manualTokensByTool[tool] = (manualTokensByTool[tool] || 0) + tokensDelta;
        const deptBucket = DEPT_MAP[zone] ? zone : 'dev';
        manualTokensByDept[deptBucket] = (manualTokensByDept[deptBucket] || 0) + tokensDelta;
      }
      manualTurnsToday += 1;

      const record = {
        id,
        name: sanitizeLabel(String(body.name || ''), 24) || existing?.name || makeAgentDisplayName(tool, project, manualAgents.size),
        tool,
        model: sanitizeLabel(String(body.model || existing?.model || 'Google AI'), 24),
        project: project || existing?.project || '部門工作區',
        zone,
        state,
        task: sanitizeLabel(String(body.task ?? existing?.task ?? '處理部門任務中'), 48),
        tokensToday: (existing?.tokensToday || 0) + tokensDelta,
        turnsToday: (existing?.turnsToday || 0) + 1,
        updatedAt: new Date(now).toISOString(),
        updatedMs: now,
        expiresAt: now + MANUAL_TTL_MS
      };

      manualAgents.set(id, record);
      const snapshot = collectState(true);
      broadcastSse(snapshot);
      sendJson(req, res, 200, { ok: true, agent: record, state: snapshot });
    } catch (err) {
      const status = err && err.message === 'Payload too large' ? 413 : 400;
      if (status === 413) res.setHeader('Connection', 'close');
      sendJson(req, res, status, { ok: false, error: err?.message || 'Bad request' });
    }
    return;
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/agent/')) {
    let id;
    try {
      id = decodeURIComponent(pathname.slice('/api/agent/'.length));
    } catch {
      sendJson(req, res, 400, { ok: false, error: 'Invalid agent ID encoding' });
      return;
    }
    id = sanitizeLabel(id, 36);
    if (!id) {
      sendJson(req, res, 400, { ok: false, error: 'Missing agent id' });
      return;
    }
    const existed = manualAgents.delete(id);
    const snapshot = collectState(true);
    broadcastSse(snapshot);
    sendJson(req, res, 200, { ok: true, removed: existed, id, state: snapshot });
    return;
  }

  sendJson(req, res, 404, { ok: false, error: 'Not Found' });
});

const scanTimer = setInterval(() => {
  if (sseClients.size > 0) {
    const snapshot = collectState(true);
    broadcastSse(snapshot);
  }
}, SCAN_INTERVAL_MS);
scanTimer.unref();

function shutdown() {
  clearInterval(scanTimer);
  meetingRunSeq += 1;
  if (meetingAbortController) {
    try {
      meetingAbortController.abort();
    } catch {}
  }
  for (const res of sseClients) {
    try {
      res.end();
    } catch {}
  }
  sseClients.clear();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`[築夢禪居 AI 辦公室 v${WATCHER_VERSION}] 本機監控與會議引擎已啟動：http://${HOST}:${PORT}`);
  console.log(`[Google AI 會議] 模型：${GEMINI_MODEL}（${getCapabilities().geminiMeeting ? '已偵測 GEMINI_API_KEY，可即時開會' : '未偵測 GEMINI_API_KEY，網頁將提供模擬會議模式'}）`);
  console.log('[隱私安全] 僅綁定本機 127.0.0.1，啟用 Host／來源白名單，對話原文與金鑰絕不上傳公開端。');
});
