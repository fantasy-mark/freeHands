"use strict";
// The two mock seams and the effect runner that binds them to the store.
// A real backend replaces this whole file; views and store stay untouched.
var FH = (globalThis.FH ??= {});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Scripted implementation round. The script is a fixed line list paced by
 * delayMs/speed with one intervention checkpoint that parks until send() or a
 * generous timeout, so the e2e can inject an intervention deterministically.
 * The resume note is emitted as the first line so the e2e can assert the
 * reject reason actually reached the agent (Readme story 36).
 */
FH.MockImplementer = function ({ speed, checkpointMs = 4000 }) {
  const SUMMARY = {
    files: [
      { path: "src/auth.js", add: 12, del: 3 },
      { path: "src/auth.test.js", add: 26, del: 0 },
    ],
    additions: 38,
    deletions: 3,
  };

  function startRound(spec) {
    const d = (ms) => ms / speed;
    let stopped = false;
    let sendResolve = null;
    const sentTexts = [];

    const send = (text) => {
      sentTexts.push(text);
      if (sendResolve) {
        sendResolve(text);
        sendResolve = null;
      }
    };
    const abort = () => { stopped = true; if (sendResolve) { sendResolve(null); sendResolve = null; } };

    const done = (async () => {
      const lines = [];
      if (spec.resumeNote) lines.push({ role: "agent", text: `[续接] 上轮被打回：${spec.resumeNote}` });
      lines.push({ role: "agent", text: `开始实施：《${spec.reqTitle}》` });
      lines.push({ role: "tool", text: `git checkout -b ${spec.branch}` });
      for (const line of lines) {
        if (stopped) return null;
        FH._pushLine(spec.roundId, line);
        await sleep(d(1200));
      }
      // Checkpoint: wait for an intervention or time out; advisory either way.
      // The window does NOT scale with speed, so fast-mode runs keep a real
      // second to send an intervention.
      await new Promise((resolve) => {
        sendResolve = resolve;
        setTimeout(resolve, checkpointMs);
      });
      if (stopped) return null;
      if (sentTexts.length > 0) {
        FH._pushLine(spec.roundId, { role: "agent", text: `收到干预，已调整：${sentTexts[sentTexts.length - 1]}` });
        await sleep(d(1200));
      }
      for (const line of [
        { role: "agent", text: "定位相关模块并实现改动" },
        { role: "tool", text: "运行项目检查脚本（本地模拟）" },
        { role: "agent", text: "自检完成，改动已提交到轮次分支" },
      ]) {
        if (stopped) return null;
        FH._pushLine(spec.roundId, line);
        await sleep(d(1200));
      }
      // Hold the final line on screen before auto-follow: unscaled, so a
      // 60ms-poll e2e reliably observes it ahead of the stage switch.
      await sleep(400);
      return stopped ? null : SUMMARY;
    })();

    return { send, abort, done };
  }

  async function draftSummary(req) {
    await sleep(1500 / speed);
    const parts = [`共 ${req.rounds.length} 轮。`];
    req.rounds.forEach((round, i) => {
      const reject = round.acceptance && round.acceptance.verdict === "reject" ? `，因「${round.acceptance.verdictNote}」被打回` : "";
      parts.push(`第 ${i + 1} 轮在 ${round.branch} 上实施${reject}。`);
    });
    parts.push("最终按验收标准确认通过，改动保留在轮次分支，等待人工合并。");
    return parts.join("");
  }

  return { startRound, draftSummary };
};

/**
 * HTTP-based implementer that calls the session-family agent API.
 * POST /api/agent/new → sessionId, then GET /api/agent/:id/events for SSE.
 */
FH.HttpImplementer = function ({ speed = 1 } = {}) {
  function startRound(spec) {
    let stopped = false;
    let abortController = new AbortController();
    let resolveDone;
    let rejectDone;

    const done = new Promise((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });

    const send = (text) => {
      if (stopped) return;
      if (FH._activeStore) {
        FH._pushLine(spec.roundId, { role: "user", text, at: Date.now() });
      }
    };

    const abort = () => {
      stopped = true;
      abortController.abort();
      resolveDone(null);
    };

    (async () => {
      try {
        const cwd = spec.projectPath || ".";
        const message = spec.resumeNote
          ? `[续接] 上轮被打回：${spec.resumeNote}\n\n开始实施：《${spec.reqTitle}》`
          : `开始实施：《${spec.reqTitle}》`;

        // Step 1: Create agent session
        const createRes = await fetch("/api/agent/new", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd, message, projectId: spec.projectId }),
        });

        if (!createRes.ok) {
          throw new Error(`Agent creation failed: ${createRes.status}`);
        }

        const { sessionId } = await createRes.json();

        // Step 2: Connect to SSE event stream
        const sseRes = await fetch(`/api/agent/${sessionId}/events`, {
          signal: abortController.signal,
          headers: { Accept: "text/event-stream" },
        });

        if (!sseRes.ok) {
          throw new Error(`SSE connection failed: ${sseRes.status}`);
        }

        const reader = sseRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done: readDone, value } = await reader.read();
          if (readDone) break;
          if (stopped) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (line.startsWith("data: ")) {
              let event;
              try {
                event = JSON.parse(line.slice(6));
              } catch (parseErr) {
                console.error("Failed to parse SSE event:", parseErr);
                continue;
              }
              if (event.type === "line") {
                FH._pushLine(spec.roundId, { role: event.role, text: event.text, at: Date.now() });
              } else if (event.type === "done") {
                resolveDone(event.summary);
                return;
              } else if (event.type === "error") {
                throw new Error(event.message);
              }
            }
          }
        }

        resolveDone(null);
      } catch (err) {
        if (err.name === "AbortError") {
          resolveDone(null);
        } else {
          rejectDone(err);
        }
      }
    })();

    return { send, abort, done };
  }

  async function draftSummary(req) {
    const parts = [`共 ${req.rounds.length} 轮。`];
    req.rounds.forEach((round, i) => {
      const reject = round.acceptance && round.acceptance.verdict === "reject" ? `，因「${round.acceptance.verdictNote}」被打回` : "";
      parts.push(`第 ${i + 1} 轮在 ${round.branch} 上实施${reject}。`);
    });
    parts.push("最终按验收标准确认通过，改动保留在轮次分支，等待人工合并。");
    return parts.join("");
  }

  return { startRound, draftSummary };
};

/** Preset results per project; the caller handles the no-commands case. */
FH.MockCheckRunner = function ({ speed }) {
  const PRESETS = {
    "proj-web": [
      { command: "npm run lint", exitCode: 0, tail: "✓ lint 通过，无告警" },
      { command: "npm test", exitCode: 0, tail: "42 tests passed" },
    ],
    "proj-fragile": [
      { command: "npm test", exitCode: 1, tail: "2 tests failed: auth.spec.js" },
    ],
  };
  return {
    async run(spec) {
      await sleep(2000 / speed);
      return PRESETS[spec.projectId].map((r) => ({ ...r }));
    },
  };
};

// Bridge for the mock agent: its output flows into the store's append-only
// stream channel, mirroring how an SSE backend would push lines.
FH._pushLine = (roundId, line) => {
  if (FH._activeStore) FH._activeStore.appendStreamLines(roundId, [line]);
};

/**
 * Local project registry API. The server owns git recognition and
 * persistence; on file:// both methods reject and the store keeps its seeds.
 */
FH.ProjectApi = () => ({
  async list() {
    const r = await fetch("/api/projects");
    if (!r.ok) throw new Error(`读取项目失败: ${r.status}`);
    return r.json();
  },
  async create(root) {
    const r = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ root }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `添加项目失败: ${r.status}`);
    return body;
  },
  async delete(id) {
    const r = await fetch(`/api/projects/${id}`, { method: "DELETE" });
    if (!r.ok) throw new Error(`删除项目失败: ${r.status}`);
    return r.json();
  },
});

/**
 * Directory browser API. The server lists directory contents for the
 * graphical picker; on file:// this rejects and the browser falls back
 * to text input.
 */
FH.DirectoryApi = () => ({
  async list(path) {
    const url = path ? `/api/directories?path=${encodeURIComponent(path)}` : "/api/directories";
    const r = await fetch(url);
    if (!r.ok) throw new Error(`读取目录失败: ${r.status}`);
    return r.json();
  },
});

/**
 * Executes reducer-emitted effect descriptors against the ports and feeds
 * completions back through dispatchAsync, which drops completions that lose
 * their race against abort or archive.
 */
FH.createEffectRunner = (store, { implementer, checkRunner, projectApi }) => {
  FH._activeStore = store;
  const handles = new Map();

  const run = (effects) => {
    for (const effect of effects) {
      if (effect.type === "startRound") {
        const handle = implementer.startRound(effect);
        handles.set(effect.roundId, handle);
        store.dispatchAsync({ type: "flow/roundStarted", roundId: effect.roundId });
        handle.done.then((summary) => {
          handles.delete(effect.roundId);
          if (summary !== null) {
            store.dispatchAsync({ type: "flow/roundEnded", roundId: effect.roundId, changes: summary });
          }
        });
      } else if (effect.type === "runChecks") {
        const project = store.getState().domain.projects.find((p) => p.id === effect.projectId);
        if (!project || project.checks.length === 0) {
          store.dispatchAsync({ type: "flow/checksFinished", roundId: effect.roundId, unconfigured: true, results: null });
          continue;
        }
        checkRunner.run({ projectId: effect.projectId, branch: effect.branch }).then((results) => {
          store.dispatchAsync({ type: "flow/checksFinished", roundId: effect.roundId, unconfigured: false, results });
        });
      } else if (effect.type === "writeSummary") {
        const req = store.getState().domain.current;
        if (req && req.id === effect.reqId) {
          implementer.draftSummary(req).then((body) => {
            store.dispatchAsync({ type: "flow/summaryWritten", reqId: effect.reqId, body });
          });
        }
      } else if (effect.type === "abortRound") {
        const handle = handles.get(effect.roundId);
        if (handle) handle.abort();
        handles.delete(effect.roundId);
      } else if (effect.type === "createProject") {
        projectApi.create(effect.root).then((project) => {
          store.dispatchAsync({ type: "flow/projectAdded", project });
          store.dispatch({ type: "ui/addProjectResult", message: null });
        }).catch((err) => {
          store.dispatch({ type: "ui/addProjectResult", message: err.message });
        });
      } else if (effect.type === "deleteProject") {
        projectApi.delete(effect.projectId).then(() => {
          store.dispatchAsync({ type: "flow/projectDeleted", projectId: effect.projectId });
        }).catch((err) => {
          console.error("Failed to delete project:", err);
        });
      }
    }
  };

  store.setOnEffects(run);
  return { run };
};
