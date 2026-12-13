/**
 * Session store for freeHands.
 *
 * Manages session JSONL files under data/sessions/.
 * Aligned with pi-web-main's session storage model.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync, unlinkSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const DATA = join(import.meta.dirname, "..", "data");
const SESSIONS_DIR = join(DATA, "sessions");

// Ensure sessions directory exists
if (!existsSync(SESSIONS_DIR)) {
  mkdirSync(SESSIONS_DIR, { recursive: true });
}

// ---- In-memory session registry (live sessions) ----

/** @type {Map<string, import('./session-types.mjs').SessionInfo>} */
const sessionCache = new Map();

/** @type {Map<string, { session: any; running: boolean; subscribers: Set<Function> }>} */
const liveSessions = new Map();

let sessionListVersion = 0;

// ---- Session file helpers ----

function getSessionFilePath(sessionId) {
  return join(SESSIONS_DIR, `${sessionId}.jsonl`);
}

function readSessionFile(sessionId) {
  const filePath = getSessionFilePath(sessionId);
  if (!existsSync(filePath)) return null;
  const content = readFileSync(filePath, "utf8");
  const lines = content.trim().split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line));
}

function appendToSessionFile(sessionId, entry) {
  const filePath = getSessionFilePath(sessionId);
  appendFileSync(filePath, JSON.stringify(entry) + "\n");
}

// ---- Session CRUD ----

export function createSession(options = {}) {
  const { cwd = process.cwd(), projectId, name } = options;
  const id = randomUUID();
  const now = new Date().toISOString();

  // Create JSONL file with header
  const header = {
    type: "session",
    version: 1,
    id,
    timestamp: now,
    cwd,
    projectId,
  };

  const filePath = getSessionFilePath(id);
  writeFileSync(filePath, JSON.stringify(header) + "\n");

  // Create session info
  const info = {
    id,
    cwd,
    name: name || undefined,
    created: now,
    modified: now,
    messageCount: 0,
    firstMessage: "",
    projectId,
    transient: false,
  };

  sessionCache.set(id, info);
  sessionListVersion++;

  return { sessionId: id, info };
}

export function listSessions(options = {}) {
  const { force = false } = options;

  // Scan disk for session files
  if (!existsSync(SESSIONS_DIR)) return [];

  const files = readdirSync(SESSIONS_DIR).filter((f) => f.endsWith(".jsonl"));
  const sessions = [];

  for (const file of files) {
    const sessionId = file.replace(".jsonl", "");
    const cached = sessionCache.get(sessionId);

    if (!force && cached) {
      sessions.push(cached);
      continue;
    }

    // Read from disk
    const entries = readSessionFile(sessionId);
    if (!entries || entries.length === 0) continue;

    const header = entries[0];
    if (header.type !== "session") continue;

    const messages = entries.filter((e) => e.type === "message");
    const userMessages = messages.filter((m) => m.message?.role === "user");
    const firstUserMessage = userMessages[0];
    const firstMessageText = firstUserMessage
      ? typeof firstUserMessage.message.content === "string"
        ? firstUserMessage.message.content
        : "(complex message)"
      : "";

    const filePath = getSessionFilePath(sessionId);
    const stat = statSync(filePath);

    const info = {
      id: sessionId,
      cwd: header.cwd || "",
      name: undefined,
      created: header.timestamp,
      modified: stat.mtime.toISOString(),
      messageCount: messages.length,
      firstMessage: firstMessageText.slice(0, 100),
      projectId: header.projectId,
      transient: false,
    };

    // Check for session_info entry (name)
    const infoEntry = entries.find((e) => e.type === "session_info");
    if (infoEntry && infoEntry.name) {
      info.name = infoEntry.name;
    }

    sessionCache.set(sessionId, info);
    sessions.push(info);
  }

  // Sort by modified date, newest first
  sessions.sort((a, b) => new Date(b.modified) - new Date(a.modified));

  return sessions;
}

export function getSession(sessionId) {
  const info = sessionCache.get(sessionId);
  const filePath = getSessionFilePath(sessionId);

  if (!existsSync(filePath)) {
    return null;
  }

  const entries = readSessionFile(sessionId);
  if (!entries || entries.length === 0) return null;

  const header = entries[0];
  const messages = entries.filter((e) => e.type === "message");
  const userMessages = messages.filter((m) => m.message?.role === "user");
  const firstUserMessage = userMessages[0];

  const stat = statSync(filePath);

  const sessionInfo = info || {
    id: sessionId,
    cwd: header.cwd || "",
    created: header.timestamp,
    modified: stat.mtime.toISOString(),
    messageCount: messages.length,
    firstMessage: "",
  };

  // Build context (paginated messages)
  const tail = 50;
  const recentMessages = messages.slice(-tail);
  const context = {
    messages: recentMessages.map((m) => m.message),
    entryIds: recentMessages.map((m) => m.id),
    oldestEntryId: recentMessages[0]?.id || null,
    hasMore: messages.length > tail,
    turnsBefore: Math.max(0, messages.length - tail),
  };

  // Compute stats
  const stats = computeStats(entries);

  return {
    sessionId,
    filePath,
    info: sessionInfo,
    context,
    stats,
    entryCount: entries.length,
  };
}

export function updateSessionName(sessionId, name) {
  const filePath = getSessionFilePath(sessionId);
  if (!existsSync(filePath)) {
    return { error: "Session not found" };
  }

  // Append session_info entry
  const entry = {
    type: "session_info",
    id: randomUUID().slice(0, 8),
    parentId: null,
    timestamp: new Date().toISOString(),
    name,
  };

  appendToSessionFile(sessionId, entry);

  // Update cache
  const cached = sessionCache.get(sessionId);
  if (cached) {
    cached.name = name;
  }

  sessionListVersion++;

  return { ok: true };
}

export function deleteSession(sessionId) {
  const filePath = getSessionFilePath(sessionId);
  if (!existsSync(filePath)) {
    return { error: "Session not found", missing: [sessionId] };
  }

  // Check if running
  const live = liveSessions.get(sessionId);
  if (live?.running) {
    return { error: "Session is running", running: [sessionId] };
  }

  unlinkSync(filePath);
  sessionCache.delete(sessionId);
  sessionListVersion++;

  return { ok: true, deleted: [sessionId] };
}

export function bulkDeleteSessions(ids) {
  const deleted = [];
  const missing = [];
  const running = [];

  for (const id of ids) {
    const result = deleteSession(id);
    if (result.ok) {
      deleted.push(id);
    } else if (result.running) {
      running.push(id);
    } else {
      missing.push(id);
    }
  }

  return { deleted, missing, running };
}

// ---- Session search ----

export function searchSessions(query) {
  if (!query || query.length > 200) {
    return { results: [], truncated: false };
  }

  const sessions = listSessions();
  const results = [];
  const queryLower = query.toLowerCase();

  for (const session of sessions) {
    // Search in name
    if (session.name && session.name.toLowerCase().includes(queryLower)) {
      results.push({
        session,
        match: session.name,
        blockIndex: 0,
        titleMatch: true,
      });
      continue;
    }

    // Search in first message
    if (session.firstMessage && session.firstMessage.toLowerCase().includes(queryLower)) {
      results.push({
        session,
        match: session.firstMessage,
        blockIndex: 0,
      });
      continue;
    }

    // Search in session file content
    const entries = readSessionFile(session.id);
    if (!entries) continue;

    for (const entry of entries) {
      if (entry.type !== "message") continue;
      const content = typeof entry.message?.content === "string" ? entry.message.content : "";
      if (content.toLowerCase().includes(queryLower)) {
        results.push({
          session,
          entryId: entry.id,
          match: content.slice(0, 200),
          blockIndex: 0,
        });
        break; // One match per session
      }
    }

    if (results.length >= 30) break; // Limit results
  }

  return { results, truncated: results.length >= 30 };
}

// ---- Session stats ----

export function getSessionStats(ids) {
  const stats = {};

  for (const id of ids) {
    const entries = readSessionFile(id);
    if (!entries) continue;

    stats[id] = computeStats(entries);
  }

  return { stats };
}

function computeStats(entries) {
  const messages = entries.filter((e) => e.type === "message");
  const userMessages = messages.filter((m) => m.message?.role === "user");
  const assistantMessages = messages.filter((m) => m.message?.role === "assistant");
  const toolResults = messages.filter((m) => m.message?.role === "toolResult");

  // Count tool calls from assistant messages
  let toolCalls = 0;
  for (const msg of assistantMessages) {
    const content = msg.message.content;
    if (Array.isArray(content)) {
      toolCalls += content.filter((block) => block.type === "toolCall").length;
    }
  }

  return {
    messageCount: messages.length,
    userMessages: userMessages.length,
    assistantMessages: assistantMessages.length,
    toolCalls,
    toolResults: toolResults.length,
    totalActiveMs: 0, // Would need timestamps to compute
  };
}

// ---- Session fork ----

export function forkSession(sourceId) {
  const sourceEntries = readSessionFile(sourceId);
  if (!sourceEntries) {
    return { error: "Session not found" };
  }

  const { sessionId: newId, info } = createSession({
    cwd: sessionCache.get(sourceId)?.cwd || process.cwd(),
    projectId: sessionCache.get(sourceId)?.projectId,
  });

  // Copy entries to new session
  for (const entry of sourceEntries) {
    appendToSessionFile(newId, entry);
  }

  // Update message count
  const messages = sourceEntries.filter((e) => e.type === "message");
  const cached = sessionCache.get(newId);
  if (cached) {
    cached.messageCount = messages.length;
    cached.firstMessage = sessionCache.get(sourceId)?.firstMessage || "";
  }

  return { sessionId: newId, session: sessionCache.get(newId) };
}

// ---- Live session management ----

export function registerLiveSession(sessionId, session) {
  liveSessions.set(sessionId, {
    session,
    running: false,
    subscribers: new Set(),
  });
}

export function getLiveSession(sessionId) {
  return liveSessions.get(sessionId);
}

export function setSessionRunning(sessionId, running) {
  const live = liveSessions.get(sessionId);
  if (live) {
    live.running = running;
  }
}

export function getRunningSessionIds() {
  const ids = [];
  for (const [id, live] of liveSessions.entries()) {
    if (live.running) ids.push(id);
  }
  return ids;
}

export function getSessionListVersion() {
  return sessionListVersion;
}

// ---- Message append ----

export function appendMessage(sessionId, message) {
  const filePath = getSessionFilePath(sessionId);
  if (!existsSync(filePath)) return null;

  const entries = readSessionFile(sessionId);
  const lastEntry = entries[entries.length - 1];

  const entry = {
    type: "message",
    id: randomUUID().slice(0, 8),
    parentId: lastEntry?.id || null,
    timestamp: new Date().toISOString(),
    message,
  };

  appendToSessionFile(sessionId, entry);

  // Update cache
  const cached = sessionCache.get(sessionId);
  if (cached) {
    cached.messageCount = (cached.messageCount || 0) + 1;
    if (message.role === "user" && !cached.firstMessage) {
      cached.firstMessage = typeof message.content === "string"
        ? message.content.slice(0, 100)
        : "(complex message)";
    }
    cached.modified = new Date().toISOString();
  }

  return entry;
}
