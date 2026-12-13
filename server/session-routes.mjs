/**
 * Session family API routes for freeHands.
 *
 * Implements the session-family API surface aligned with pi-web-main.
 */

import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import {
  createSession,
  listSessions,
  getSession,
  updateSessionName,
  deleteSession,
  bulkDeleteSessions,
  searchSessions,
  getSessionStats,
  forkSession,
  getRunningSessionIds,
  getSessionListVersion,
  registerLiveSession,
  getLiveSession,
  setSessionRunning,
  appendMessage,
} from "./session-store.mjs";
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";

const NO_STORE = { "Cache-Control": "no-store" };

function json(res, code, body, extraHeaders = {}) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(JSON.stringify(body));
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

/**
 * Route handler for session-family APIs.
 * Returns true if the route was handled, false otherwise.
 */
export async function handleSessionRoute(req, res, pathname, searchParams) {
  // ---- GET /api/sessions ----
  if (req.method === "GET" && pathname === "/api/sessions") {
    const force = searchParams.get("force") === "1";
    const summary = searchParams.get("summary") === "1";
    const sessions = listSessions({ force });
    return json(res, 200, {
      sessions,
      sessionListVersion: getSessionListVersion(),
      runningSessionIds: getRunningSessionIds(),
    }, NO_STORE);
  }

  // ---- GET /api/sessions/search ----
  if (req.method === "GET" && pathname === "/api/sessions/search") {
    const query = searchParams.get("q") || "";
    if (query.length > 200) {
      return json(res, 400, { error: "Search query exceeds 200 characters" }, NO_STORE);
    }
    const results = searchSessions(query);
    return json(res, 200, results, NO_STORE);
  }

  // ---- POST /api/sessions/delete ----
  if (req.method === "POST" && pathname === "/api/sessions/delete") {
    const body = await readBody(req);
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0) {
      return json(res, 400, { error: "ids must be a non-empty array" }, NO_STORE);
    }
    if (ids.length > 500) {
      return json(res, 400, { error: "ids may hold at most 500 session ids" }, NO_STORE);
    }
    const result = bulkDeleteSessions(ids);
    return json(res, 200, result, NO_STORE);
  }

  // ---- POST /api/sessions/stats ----
  if (req.method === "POST" && pathname === "/api/sessions/stats") {
    const body = await readBody(req);
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0) {
      return json(res, 400, { error: "ids must be a non-empty array" }, NO_STORE);
    }
    if (ids.length > 200) {
      return json(res, 400, { error: "ids may hold at most 200 session ids" }, NO_STORE);
    }
    const result = getSessionStats(ids);
    return json(res, 200, result, NO_STORE);
  }

  // ---- GET/POST /api/sessions/ui-state ----
  if (req.method === "GET" && pathname === "/api/sessions/ui-state") {
    // Simplified: return empty state
    return json(res, 200, {
      state: {
        version: 1,
        revision: 1,
        sessions: {},
        projects: {},
        projectOrder: [],
        projectNames: {},
      },
    }, NO_STORE);
  }
  if (req.method === "POST" && pathname === "/api/sessions/ui-state") {
    // Simplified: accept and return same state
    return json(res, 200, {
      state: {
        version: 1,
        revision: 1,
        sessions: {},
        projects: {},
        projectOrder: [],
        projectNames: {},
      },
    }, NO_STORE);
  }

  // ---- POST /api/sessions (create new session) ----
  if (req.method === "POST" && pathname === "/api/sessions") {
    const body = await readBody(req);
    const { cwd, projectId, name } = body;
    const result = createSession({ cwd, projectId, name });
    return json(res, 201, result, NO_STORE);
  }

  // ---- Routes with session ID ----
  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (sessionMatch) {
    const sessionId = sessionMatch[1];

    // GET /api/sessions/:id
    if (req.method === "GET") {
      const session = getSession(sessionId);
      if (!session) {
        return json(res, 404, { error: "Session not found" }, NO_STORE);
      }
      return json(res, 200, session, NO_STORE);
    }

    // PATCH /api/sessions/:id
    if (req.method === "PATCH") {
      const body = await readBody(req);
      const { name } = body;
      if (typeof name !== "string") {
        return json(res, 400, { error: "name is required" }, NO_STORE);
      }
      const result = updateSessionName(sessionId, name.trim());
      if (result.error) {
        return json(res, 404, result, NO_STORE);
      }
      return json(res, 200, result, NO_STORE);
    }

    // DELETE /api/sessions/:id
    if (req.method === "DELETE") {
      const result = deleteSession(sessionId);
      if (result.error) {
        return json(res, result.running ? 409 : 404, result, NO_STORE);
      }
      return json(res, 200, result, NO_STORE);
    }
  }

  // ---- GET /api/sessions/:id/context ----
  const contextMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context$/);
  if (contextMatch && req.method === "GET") {
    const sessionId = contextMatch[1];
    const session = getSession(sessionId);
    if (!session) {
      return json(res, 404, { error: "Session not found" }, NO_STORE);
    }
    const tail = Number(searchParams.get("tail")) || 50;
    return json(res, 200, {
      context: session.context,
      tail,
      before: null,
    }, NO_STORE);
  }

  // ---- POST /api/sessions/:id/fork ----
  const forkMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/fork$/);
  if (forkMatch && req.method === "POST") {
    const sessionId = forkMatch[1];
    const result = forkSession(sessionId);
    if (result.error) {
      return json(res, 404, result, NO_STORE);
    }
    return json(res, 200, result, NO_STORE);
  }

  // ---- GET /api/sessions/:id/state ----
  const stateMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/state$/);
  if (stateMatch && req.method === "GET") {
    const sessionId = stateMatch[1];
    const live = getLiveSession(sessionId);
    if (!live || !live.running) {
      return json(res, 200, { running: false }, NO_STORE);
    }
    return json(res, 200, { running: true, state: {} }, NO_STORE);
  }

  // ---- POST /api/sessions/:id/auto-name ----
  const autoNameMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/auto-name$/);
  if (autoNameMatch && req.method === "POST") {
    const sessionId = autoNameMatch[1];
    const session = getSession(sessionId);
    if (!session) {
      return json(res, 404, { error: "Session not found" }, NO_STORE);
    }
    // Generate a simple auto-name
    const title = `Session ${sessionId.slice(0, 8)}`;
    updateSessionName(sessionId, title);
    return json(res, 200, { title }, NO_STORE);
  }

  // ---- GET /api/sessions/:id/export ----
  const exportMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
  if (exportMatch && req.method === "GET") {
    const sessionId = exportMatch[1];
    const session = getSession(sessionId);
    if (!session) {
      return json(res, 404, { error: "Session not found" }, NO_STORE);
    }
    // Return simple HTML export
    const html = `<html><body><h1>Session ${sessionId}</h1><pre>${JSON.stringify(session.context, null, 2)}</pre></body></html>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(html);
  }

  // ---- Agent lifecycle routes ----

  // ---- POST /api/agent/new ----
  if (req.method === "POST" && pathname === "/api/agent/new") {
    const body = await readBody(req);
    const { cwd, type, message, projectId } = body;

    if (!cwd || typeof cwd !== "string") {
      return json(res, 400, { error: "cwd is required" });
    }

    const { sessionId } = createSession({ cwd, projectId });

    // Register live session with event queue
    const eventQueue = [];
    let eventResolve = null;
    let eventsDone = false;
    let piSession = null;

    const pushEvent = (event) => {
      if (eventsDone) return;
      if (eventResolve) {
        eventResolve({ value: event, done: false });
        eventResolve = null;
      } else {
        eventQueue.push(event);
      }
    };

    const finishEvents = () => {
      if (eventsDone) return;
      eventsDone = true;
      if (eventResolve) {
        eventResolve({ value: undefined, done: true });
        eventResolve = null;
      }
    };

    const events = {
      async *[Symbol.asyncIterator]() {
        while (!eventsDone || eventQueue.length > 0) {
          if (eventQueue.length > 0) {
            yield eventQueue.shift();
          } else if (!eventsDone) {
            const result = await new Promise((resolve) => { eventResolve = resolve; });
            if (result.done) break;
            yield result.value;
          }
        }
      },
    };

    registerLiveSession(sessionId, {
      id: sessionId,
      events,
      pushEvent,
      finishEvents,
      getPiSession: () => piSession,
      setPiSession: (s) => { piSession = s; },
    });

    // Start agent asynchronously
    (async () => {
      try {
        setSessionRunning(sessionId, true);

        // Build prompt
        const prompt = message || "开始实施。";

        // Create pi-coding-agent session
        const { session: agentSession } = await createAgentSession({
          cwd,
          sessionManager: SessionManager.inMemory(),
          thinkingLevel: "medium",
        });
        const live = getLiveSession(sessionId);
        if (live?.session?.setPiSession) live.session.setPiSession(agentSession);

        // Buffer for text to batch stream output
        let textBuffer = "";
        let lastFlush = Date.now();

        const flushBuffer = () => {
          if (textBuffer.length > 0) {
            pushEvent({ type: "line", role: "agent", text: textBuffer });
            textBuffer = "";
            lastFlush = Date.now();
          }
        };

        // Subscribe to agent events
        const unsubscribe = agentSession.subscribe((event) => {
          if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
            textBuffer += event.assistantMessageEvent.delta;
            const now = Date.now();
            if (now - lastFlush > 500) flushBuffer();
          } else if (event.type === "tool_use") {
            flushBuffer();
            const toolName = event.toolName || "unknown";
            const input = event.input || {};
            let toolText = `使用工具: ${toolName}`;
            if (toolName === "bash" && input.command) toolText = `$ ${input.command}`;
            else if (toolName === "read" && input.path) toolText = `读取文件: ${input.path}`;
            else if (toolName === "write" && input.path) toolText = `写入文件: ${input.path}`;
            else if (toolName === "edit" && input.path) toolText = `编辑文件: ${input.path}`;
            pushEvent({ type: "line", role: "tool", text: toolText });
          }
        });

        // Send prompt with timeout to prevent hanging in test environments
        const promptPromise = agentSession.prompt(prompt);
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Agent prompt timeout - check API configuration')), 120000)
        );

        try {
          await Promise.race([promptPromise, timeoutPromise]);
        } catch (err) {
          // If it's a timeout, abort the session
          if (err.message.includes('timeout')) {
            try { agentSession.abort(); } catch {}
          }
          throw err;
        }
        flushBuffer();

        try { unsubscribe(); } catch {}

        // Compute change summary
        let summary = { files: [], additions: 0, deletions: 0 };
        try {
          const output = execSync("git diff --numstat HEAD~1 HEAD", { cwd, encoding: "utf-8" });
          const files = [];
          let additions = 0, deletions = 0;
          for (const line of output.trim().split("\n")) {
            if (!line) continue;
            const parts = line.split("\t");
            if (parts.length === 3) {
              const add = parseInt(parts[0]) || 0;
              const del = parseInt(parts[1]) || 0;
              files.push({ path: parts[2], add, del });
              additions += add;
              deletions += del;
            }
          }
          summary = { files, additions, deletions };
        } catch {}

        // Record in session file
        appendMessage(sessionId, { role: "assistant", content: prompt });

        try { agentSession.dispose(); } catch {}

        pushEvent({ type: "done", summary });
        finishEvents();
        setSessionRunning(sessionId, false);
      } catch (err) {
        pushEvent({ type: "error", message: err.message });
        pushEvent({ type: "done", summary: { files: [], additions: 0, deletions: 0 } });
        finishEvents();
        setSessionRunning(sessionId, false);
      }
    })();

    return json(res, 200, {
      success: true,
      sessionId,
      data: null,
      model: null,
      thinkingLevel: "medium",
    });
  }

  // ---- GET /api/agent/running ----
  if (req.method === "GET" && pathname === "/api/agent/running") {
    return json(res, 200, {
      sessionListVersion: getSessionListVersion(),
      runningSessionIds: getRunningSessionIds(),
      awaitingInputSessionIds: [],
      completionNotificationSuppressedSessionIds: [],
      sessionUiStateRevision: 1,
    }, NO_STORE);
  }

  // ---- Routes with agent ID ----
  const agentMatch = pathname.match(/^\/api\/agent\/([^/]+)$/);
  if (agentMatch) {
    const agentId = agentMatch[1];

    // GET /api/agent/:id
    if (req.method === "GET") {
      const live = getLiveSession(agentId);
      if (!live || !live.running) {
        return json(res, 200, { running: false });
      }
      return json(res, 200, { running: true, state: {} });
    }

    // POST /api/agent/:id - send intervention/command
    if (req.method === "POST") {
      const body = await readBody(req);
      const session = getSession(agentId);
      if (!session) {
        return json(res, 404, { error: "Session not found" });
      }
      // If it's a prompt/intervention, append to session file
      if (body.type === "prompt" && body.message) {
        appendMessage(agentId, { role: "user", content: body.message });
      }
      return json(res, 200, { success: true, data: { sessionId: agentId } });
    }
  }

  // ---- GET /api/agent/:id/events (SSE) ----
  const eventsMatch = pathname.match(/^\/api\/agent\/([^/]+)\/events$/);
  if (eventsMatch && req.method === "GET") {
    const agentId = eventsMatch[1];
    const session = getSession(agentId);
    if (!session) {
      res.writeHead(404);
      return res.end("Session not found");
    }

    // Set up SSE stream
    let closed = false;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const safeWrite = (data) => {
      if (closed) return;
      try { res.write(data); } catch { closed = true; }
    };

    // Stream events from the live session
    const live = getLiveSession(agentId);
    if (live?.session?.events) {
      (async () => {
        try {
          for await (const event of live.session.events) {
            if (closed) break;
            safeWrite(`data: ${JSON.stringify(event)}\n\n`);
            if (event.type === "done" || event.type === "error") {
              // Send done event, then close after a short delay
              if (event.type === "done") {
                setTimeout(() => { if (!closed) { try { res.end(); } catch {} closed = true; } }, 100);
              }
              break;
            }
          }
        } catch (err) {
          if (!closed) {
            safeWrite(`data: ${JSON.stringify({ type: "error", message: err.message })}\n\n`);
          }
        }
        if (!closed) {
          try { res.end(); } catch {}
          closed = true;
        }
      })();
    } else {
      // No live session, just send idle status
      safeWrite(`data: ${JSON.stringify({ type: "status", status: "idle" })}\n\n`);
    }

    // Keep connection alive with heartbeat
    const interval = setInterval(() => {
      safeWrite(`: heartbeat\n\n`);
    }, 30000);

    req.on("close", () => {
      closed = true;
      clearInterval(interval);
    });
    res.on("error", () => {
      closed = true;
      clearInterval(interval);
    });

    return true;
  }

  // ---- POST /api/agent/:id/lease ----
  const leaseMatch = pathname.match(/^\/api\/agent\/([^/]+)\/lease$/);
  if (leaseMatch && req.method === "POST") {
    const agentId = leaseMatch[1];
    const session = getSession(agentId);
    if (!session) {
      return json(res, 404, { error: "Session not found" });
    }
    const live = getLiveSession(agentId);
    return json(res, 200, {
      running: live?.running || false,
      awaitingInput: false,
      subagentsActive: false,
    });
  }

  return false; // Not handled
}
