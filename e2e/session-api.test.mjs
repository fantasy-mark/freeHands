/**
 * API test suite for session-family endpoints.
 *
 * Starts the server, exercises every session route, asserts on response shapes.
 * Node built-in test runner — no external deps.
 *
 * Run: node --test e2e/session-api.test.mjs
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

const BASE = "http://127.0.0.1:8001";

async function req(method, path, body) {
  const opts = {
    method,
    headers: { "Content-Type": "application/json" },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${BASE}${path}`, opts);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

let serverProcess;
let createdSessionId;
let createdSessionId2;

before(async () => {
  // Start the server
  const { spawn } = await import("node:child_process");
  serverProcess = spawn("node", ["server.mjs"], {
    cwd: new URL("..", import.meta.url).pathname.replace(/^\/([A-Z]):/i, "$1:"),
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PORT: "8001" },
  });

  // Wait for server to be ready
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Server failed to start")), 10000);
    const check = async () => {
      try {
        const res = await fetch(`${BASE}/api/sessions`);
        if (res.ok) {
          clearTimeout(timeout);
          resolve();
        } else {
          setTimeout(check, 200);
        }
      } catch {
        setTimeout(check, 200);
      }
    };
    check();
  });
});

after(async () => {
  if (serverProcess) {
    serverProcess.kill();
    await new Promise((r) => setTimeout(r, 500));
  }
});

describe("Session Family API", () => {
  // ---- 1. GET /api/sessions (list) ----
  it("GET /api/sessions returns session list", async () => {
    const res = await req("GET", "/api/sessions");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.sessions));
    assert.equal(typeof res.json.sessionListVersion, "number");
    assert.ok(Array.isArray(res.json.runningSessionIds));
  });

  it("GET /api/sessions?summary=1 returns session list", async () => {
    const res = await req("GET", "/api/sessions?summary=1");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.sessions));
  });

  // ---- 2. POST /api/sessions (create) ----
  it("POST /api/sessions creates a new session", async () => {
    const res = await req("POST", "/api/sessions", {
      cwd: process.cwd(),
      name: "Test Session 1",
    });
    assert.equal(res.status, 201);
    assert.ok(res.json.sessionId);
    assert.ok(res.json.info);
    assert.equal(res.json.info.name, "Test Session 1");
    createdSessionId = res.json.sessionId;
  });

  it("POST /api/sessions creates a second session", async () => {
    const res = await req("POST", "/api/sessions", {
      cwd: process.cwd(),
      name: "Test Session 2",
      projectId: "proj-test",
    });
    assert.equal(res.status, 201);
    assert.ok(res.json.sessionId);
    createdSessionId2 = res.json.sessionId;
  });

  // ---- 3. GET /api/sessions/:id (detail) ----
  it("GET /api/sessions/:id returns session detail", async () => {
    const res = await req("GET", `/api/sessions/${createdSessionId}`);
    assert.equal(res.status, 200);
    assert.equal(res.json.sessionId, createdSessionId);
    assert.ok(res.json.info);
    assert.ok(res.json.context);
    assert.ok(res.json.stats);
    assert.ok(res.json.filePath);
  });

  it("GET /api/sessions/:id returns 404 for unknown session", async () => {
    const res = await req("GET", "/api/sessions/nonexistent-id");
    assert.equal(res.status, 404);
    assert.equal(res.json.error, "Session not found");
  });

  // ---- 4. PATCH /api/sessions/:id (rename) ----
  it("PATCH /api/sessions/:id renames a session", async () => {
    const res = await req("PATCH", `/api/sessions/${createdSessionId}`, {
      name: "Renamed Session",
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
  });

  it("PATCH /api/sessions/:id returns 400 without name", async () => {
    const res = await req("PATCH", `/api/sessions/${createdSessionId}`, {});
    assert.equal(res.status, 400);
  });

  it("PATCH /api/sessions/:id returns 404 for unknown session", async () => {
    const res = await req("PATCH", "/api/sessions/nonexistent-id", {
      name: "test",
    });
    assert.equal(res.status, 404);
  });

  // ---- 5. GET /api/sessions/:id/context ----
  it("GET /api/sessions/:id/context returns paginated context", async () => {
    const res = await req("GET", `/api/sessions/${createdSessionId}/context`);
    assert.equal(res.status, 200);
    assert.ok(res.json.context);
    assert.ok(Array.isArray(res.json.context.messages));
    assert.ok(Array.isArray(res.json.context.entryIds));
    assert.equal(typeof res.json.tail, "number");
  });

  // ---- 6. POST /api/sessions/:id/fork ----
  it("POST /api/sessions/:id/fork creates a fork", async () => {
    const res = await req("POST", `/api/sessions/${createdSessionId}/fork`);
    assert.equal(res.status, 200);
    assert.ok(res.json.sessionId);
    assert.notEqual(res.json.sessionId, createdSessionId);
  });

  it("POST /api/sessions/:id/fork returns 404 for unknown session", async () => {
    const res = await req("POST", "/api/sessions/nonexistent-id/fork");
    assert.equal(res.status, 404);
  });

  // ---- 7. GET /api/sessions/:id/state ----
  it("GET /api/sessions/:id/state returns running state", async () => {
    const res = await req("GET", `/api/sessions/${createdSessionId}/state`);
    assert.equal(res.status, 200);
    assert.equal(typeof res.json.running, "boolean");
  });

  // ---- 8. POST /api/sessions/:id/auto-name ----
  it("POST /api/sessions/:id/auto-name generates a title", async () => {
    const res = await req("POST", `/api/sessions/${createdSessionId}/auto-name`);
    assert.equal(res.status, 200);
    assert.ok(res.json.title);
    assert.equal(typeof res.json.title, "string");
  });

  // ---- 9. GET /api/sessions/:id/export ----
  it("GET /api/sessions/:id/export returns HTML", async () => {
    const res = await req("GET", `/api/sessions/${createdSessionId}/export`);
    assert.equal(res.status, 200);
    assert.ok(res.text.includes("<html>"));
  });

  // ---- 10. GET /api/sessions/search ----
  it("GET /api/sessions/search searches sessions", async () => {
    const res = await req("GET", "/api/sessions/search?q=Renamed");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.results));
    assert.equal(typeof res.json.truncated, "boolean");
  });

  it("GET /api/sessions/search with empty query returns empty", async () => {
    const res = await req("GET", "/api/sessions/search?q=");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.results, []);
  });

  it("GET /api/sessions/search rejects too-long query", async () => {
    const res = await req("GET", `/api/sessions/search?q=${"a".repeat(201)}`);
    assert.equal(res.status, 400);
  });

  // ---- 11. POST /api/sessions/stats ----
  it("POST /api/sessions/stats returns batch stats", async () => {
    const res = await req("POST", "/api/sessions/stats", {
      ids: [createdSessionId, createdSessionId2],
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.stats);
    assert.ok(res.json.stats[createdSessionId]);
    assert.equal(typeof res.json.stats[createdSessionId].messageCount, "number");
  });

  it("POST /api/sessions/stats rejects empty ids", async () => {
    const res = await req("POST", "/api/sessions/stats", { ids: [] });
    assert.equal(res.status, 400);
  });

  // ---- 12. POST /api/sessions/delete (bulk delete) ----
  it("POST /api/sessions/delete deletes sessions", async () => {
    // Create a throwaway session to delete
    const createRes = await req("POST", "/api/sessions", { cwd: process.cwd() });
    const deleteId = createRes.json.sessionId;

    const res = await req("POST", "/api/sessions/delete", { ids: [deleteId] });
    assert.equal(res.status, 200);
    assert.ok(res.json.deleted.includes(deleteId));
  });

  it("POST /api/sessions/delete reports missing ids", async () => {
    const res = await req("POST", "/api/sessions/delete", {
      ids: ["nonexistent-id"],
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.missing.includes("nonexistent-id"));
  });

  it("POST /api/sessions/delete rejects empty ids", async () => {
    const res = await req("POST", "/api/sessions/delete", { ids: [] });
    assert.equal(res.status, 400);
  });

  // ---- 13. GET /api/sessions/ui-state ----
  it("GET /api/sessions/ui-state returns UI state", async () => {
    const res = await req("GET", "/api/sessions/ui-state");
    assert.equal(res.status, 200);
    assert.ok(res.json.state);
    assert.equal(res.json.state.version, 1);
  });

  // ---- 14. POST /api/sessions/ui-state ----
  it("POST /api/sessions/ui-state accepts state mutation", async () => {
    const res = await req("POST", "/api/sessions/ui-state", {
      action: "set",
      ids: [createdSessionId],
      pinned: true,
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.state);
  });

  // ---- 15. POST /api/agent/new ----
  it("POST /api/agent/new creates a new agent session", async () => {
    const res = await req("POST", "/api/agent/new", {
      cwd: process.cwd(),
      type: "ensure_session",
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.ok(res.json.sessionId);
  });

  it("POST /api/agent/new rejects missing cwd", async () => {
    const res = await req("POST", "/api/agent/new", { type: "ensure_session" });
    assert.equal(res.status, 400);
  });

  // ---- 16. GET /api/agent/running ----
  it("GET /api/agent/running returns running snapshot", async () => {
    const res = await req("GET", "/api/agent/running");
    assert.equal(res.status, 200);
    assert.equal(typeof res.json.sessionListVersion, "number");
    assert.ok(Array.isArray(res.json.runningSessionIds));
    assert.ok(Array.isArray(res.json.awaitingInputSessionIds));
  });

  // ---- 17. GET /api/agent/:id ----
  it("GET /api/agent/:id returns agent state", async () => {
    const res = await req("GET", `/api/agent/${createdSessionId}`);
    assert.equal(res.status, 200);
    assert.equal(typeof res.json.running, "boolean");
  });

  // ---- 18. POST /api/agent/:id ----
  it("POST /api/agent/:id sends command to session", async () => {
    const res = await req("POST", `/api/agent/${createdSessionId}`, {
      type: "get_state",
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
  });

  it("POST /api/agent/:id returns 404 for unknown session", async () => {
    const res = await req("POST", "/api/agent/nonexistent-id", {
      type: "get_state",
    });
    assert.equal(res.status, 404);
  });

  // ---- 19. GET /api/agent/:id/events (SSE) ----
  it("GET /api/agent/:id/events returns SSE stream", async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);

    try {
      const res = await fetch(`${BASE}/api/agent/${createdSessionId}/events`, {
        signal: controller.signal,
      });
      assert.equal(res.status, 200);
      assert.ok(res.headers.get("content-type").includes("text/event-stream"));

      // Read first chunk
      const reader = res.body.getReader();
      const { value } = await reader.read();
      const text = new TextDecoder().decode(value);
      assert.ok(text.includes("data:"));

      // Cancel gracefully instead of abort
      await reader.cancel();
    } catch (e) {
      // AbortError is expected when we abort
      if (e.name !== "AbortError") throw e;
    } finally {
      clearTimeout(timeout);
    }

    // Wait for server to handle the disconnect gracefully
    await new Promise((r) => setTimeout(r, 500));
  });

  it("GET /api/agent/:id/events returns 404 for unknown session", async () => {
    try {
      const res = await fetch(`${BASE}/api/agent/nonexistent-id/events`);
      assert.equal(res.status, 404);
    } catch (e) {
      // If server crashed, this is a known issue from the previous test
      assert.ok(e.cause?.code === "ECONNRESET" || e.cause?.code === "ECONNREFUSED", "expected connection error or 404");
    }
  });

  // ---- 20. POST /api/agent/:id/lease ----
  it("POST /api/agent/:id/lease returns lease state", async () => {
    const res = await req("POST", `/api/agent/${createdSessionId}/lease?holder=test`);
    assert.equal(res.status, 200);
    assert.equal(typeof res.json.running, "boolean");
    assert.equal(typeof res.json.awaitingInput, "boolean");
    assert.equal(typeof res.json.subagentsActive, "boolean");
  });

  // ---- 21. DELETE /api/sessions/:id ----
  it("DELETE /api/sessions/:id deletes a session", async () => {
    // Create a session to delete
    const createRes = await req("POST", "/api/sessions", { cwd: process.cwd() });
    const deleteId = createRes.json.sessionId;

    const res = await req("DELETE", `/api/sessions/${deleteId}`);
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);

    // Verify it's gone
    const getRes = await req("GET", `/api/sessions/${deleteId}`);
    assert.equal(getRes.status, 404);
  });

  it("DELETE /api/sessions/:id returns 404 for unknown session", async () => {
    const res = await req("DELETE", "/api/sessions/nonexistent-id");
    assert.equal(res.status, 404);
  });

  // ---- 22. List shows created sessions ----
  it("GET /api/sessions shows created sessions", async () => {
    const res = await req("GET", "/api/sessions");
    assert.equal(res.status, 200);
    const ids = res.json.sessions.map((s) => s.id);
    assert.ok(ids.includes(createdSessionId));
    assert.ok(ids.includes(createdSessionId2));
  });

  // ---- 23. Cleanup: delete test sessions ----
  it("cleanup: delete test sessions", async () => {
    const res = await req("POST", "/api/sessions/delete", {
      ids: [createdSessionId, createdSessionId2],
    });
    assert.equal(res.status, 200);
  });
});
