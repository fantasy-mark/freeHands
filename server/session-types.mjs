/**
 * Session family types for freeHands.
 *
 * Aligned with pi-web-main's session data shapes.
 */

// ---- SessionInfo: the catalogue row returned by list/detail ----

export interface SessionInfo {
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  projectId?: string;
  branch?: string;
  transient?: boolean;
}

// ---- SessionEntry: one JSONL line ----

export interface SessionHeader {
  type: 'session';
  version: number;
  id: string;
  timestamp: string;
  cwd: string;
  projectId?: string;
}

export interface SessionEntryBase {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
}

export interface SessionMessageEntry extends SessionEntryBase {
  type: 'message';
  message: {
    role: 'user' | 'assistant' | 'toolResult';
    content: unknown;
    model?: string;
    provider?: string;
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
  };
}

export interface SessionInfoEntry extends SessionEntryBase {
  type: 'session_info';
  name?: string;
}

export interface CompactionEntry extends SessionEntryBase {
  type: 'compaction';
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
}

export type SessionEntry = SessionMessageEntry | SessionInfoEntry | CompactionEntry | SessionEntryBase;

// ---- SessionContext: paginated messages ----

export interface SessionContext {
  messages: Array<{ role: string; content: unknown; [key: string]: unknown }>;
  entryIds: string[];
  oldestEntryId: string | null;
  hasMore: boolean;
  turnsBefore: number;
}

// ---- SessionUsageSummary: stats ----

export interface SessionUsageSummary {
  messageCount: number;
  totalActiveMs: number;
  toolCalls: number;
}

// ---- AgentStreamEvent: SSE events ----

export type AgentStreamEvent =
  | { type: 'line'; role: 'agent' | 'tool' | 'user'; text: string }
  | { type: 'done'; summary: { files: Array<{ path: string; add: number; del: number }>; additions: number; deletions: number } }
  | { type: 'error'; message: string }
  | { type: 'status'; status: 'running' | 'idle' | 'error' };
