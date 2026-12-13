#!/usr/bin/env node
/**
 * 築夢禪居 — 本機 AI 辦公室即時監控伺服器 (Zero-Dependency Node.js ESM)
 *
 * 隱私承諾：
 * - 僅綁定 127.0.0.1 (本機迴路)，絕不對外網開放。
 * - 僅讀取對話狀態 (coding / thinking / waiting / resting)、模型名稱與今日 Token 統計，
 *   絕不讀取或輸出任何對話原文、程式碼片段或個人機密內容。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOST = '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT || '3899', 10) || 3899;
const WATCHER_VERSION = '1.0.0';

const CLAUDE_DIR = process.env.CLAUDE_DIR || path.join(os.homedir(), '.claude', 'projects');
const CODEX_DIR = process.env.CODEX_DIR || path.join(os.homedir(), '.codex', 'sessions');
const GEMINI_DIR = process.env.GEMINI_DIR || path.join(os.homedir(), '.gemini');

const DAY_MS = 24 * 60 * 60 * 1000;
const MANUAL_TTL_MS = 15 * 60 * 1000;
const SCAN_INTERVAL_MS = 2000;
const MAX_MANUAL_AGENTS = 32;
const MAX_SSE_CLIENTS = 16;
const EXTRA_ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);
const ALLOW_FILE_ORIGIN = process.env.ALLOW_FILE_ORIGIN === '1';

const VALID_STATES = new Set(['coding', 'thinking', 'waiting', 'resting', 'done']);
const VALID_ZONES = new Set(['dream', 'maker', 'brain', 'garden']);

const manualAgents = new Map();
let manualTokensDate = getLocalDateKey();
let manualTokensByTool = { claude: 0, codex: 0, gemini: 0, custom: 0 };
let manualTurnsToday = 0;

let cachedSnapshot = null;
let lastScanAt = 0;
const sseClients = new Set();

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
    manualTurnsToday = 0;
  }
}

function sanitizeLabel(raw, maxLen = 28) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

function inferZone(project = '', tool = '') {
  const p = String(project).toLowerCase();
  if (/(dream|asset|wealth|finance|invest|stock|portfolio|築夢|資產|理財|投資)/.test(p)) {
    return 'dream';
  }
  if (/(second-brain|brain|para|note|knowledge|vault|expense|card|doc|大腦|筆記|知識|記帳)/.test(p)) {
    return 'brain';
  }
  if (/(garden|taichi|tea|庭園|太極|茶席)/.test(p)) {
    return 'garden';
  }
  if (tool === 'gemini' && !p) return 'brain';
  return 'maker';
}

function normalizeProjectName(rawName) {
  let s = String(rawName || '').trim();
  if (!s) return '本機工作區';
  if (s.includes('/') || s.includes('\\')) {
    const parts = s.split(/[\\/]+/).filter(Boolean);
    s = parts[parts.length - 1] || s;
  }
  // Claude Code encodes paths like "-Users-name-projects-my-app"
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
      // skip incomplete/malformed tail line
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

function collectState(force = false) {
  const now = Date.now();
  if (!force && cachedSnapshot && now - lastScanAt < SCAN_INTERVAL_MS) {
    return cachedSnapshot;
  }

  resetDailyManualIfNeeded();

  // Purge expired manual agents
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
    zone: a.zone,
    state: a.state,
    task: a.task,
    tokensToday: a.tokensToday,
    turnsToday: a.turnsToday,
    updatedAt: a.updatedAt,
    elapsedSec: Math.max(0, Math.round((now - a.updatedMs) / 1000)),
    source: 'webhook'
  }));

  const rawCombined = [...manualList, ...claude.agents, ...codex.agents, ...gemini.agents];
  const seenIds = new Set();
  const combined = [];
  for (const item of rawCombined) {
    if (!item || !item.id || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    combined.push(item);
  }

  // Prioritize active agents first, then most recently updated, capped at 8
  const rank = { waiting: 0, coding: 1, thinking: 2, done: 3, resting: 4 };
  combined.sort((a, b) => {
    const rDiff = (rank[a.state] ?? 5) - (rank[b.state] ?? 5);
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
      byTool
    },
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
    sseClients.add(res);
    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/report') {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      sendJson(req, res, 415, { ok: false, error: 'Content-Type must be application/json' });
      return;
    }
    const contentLen = Number(req.headers['content-length']);
    if (Number.isFinite(contentLen) && contentLen > 65536) {
      res.setHeader('Connection', 'close');
      sendJson(req, res, 413, { ok: false, error: 'Payload too large' });
      return;
    }
    try {
      const body = await readBodyJson(req);
      resetDailyManualIfNeeded();
      const id = sanitizeLabel(String(body.id || `manual-${Date.now()}`), 36);
      if (!id) {
        sendJson(req, res, 400, { ok: false, error: 'Missing id' });
        return;
      }
      const toolRaw = String(body.tool || 'custom').toLowerCase();
      const tool = ['claude', 'codex', 'gemini', 'custom'].includes(toolRaw) ? toolRaw : 'custom';
      const stateRaw = String(body.state || 'coding').toLowerCase();
      const state = VALID_STATES.has(stateRaw) ? stateRaw : 'coding';
      const project = sanitizeLabel(String(body.project || ''), 24);
      const zoneRaw = String(body.zone || '').toLowerCase();
      const zone = VALID_ZONES.has(zoneRaw) ? zoneRaw : inferZone(project, tool);
      const tokensDelta = Math.max(0, Math.min(5000000, Number(body.tokensDelta || 0) || 0));

      const existing = manualAgents.get(id);
      if (!existing && manualAgents.size >= MAX_MANUAL_AGENTS) {
        const oldestKey = manualAgents.keys().next().value;
        if (oldestKey !== undefined) manualAgents.delete(oldestKey);
      }

      const now = Date.now();
      if (tokensDelta > 0) {
        manualTokensByTool[tool] = (manualTokensByTool[tool] || 0) + tokensDelta;
      }
      manualTurnsToday += 1;

      const record = {
        id,
        name: sanitizeLabel(String(body.name || ''), 24) || existing?.name || makeAgentDisplayName(tool, project, manualAgents.size),
        tool,
        model: sanitizeLabel(String(body.model || existing?.model || tool.toUpperCase()), 24),
        project: project || existing?.project || '自訂工作區',
        zone,
        state,
        task: sanitizeLabel(String(body.task ?? existing?.task ?? '處理專區任務中'), 48),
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
  console.log(`[築夢禪居 AI 辦公室] 本機監控已啟動：http://${HOST}:${PORT}`);
  console.log(`[隱私安全] 僅綁定本機 127.0.0.1，啟用 Host／來源白名單（預設阻擋 Origin: null，file:// 需設定 ALLOW_FILE_ORIGIN=1），對話原文不上雲。`);
});
