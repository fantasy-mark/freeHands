/**
 * Agent backend using pi-coding-agent SDK for freeHands.
 *
 * Implements real LLM streaming via SSE events.
 */

import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { execSync } from "node:child_process";

/**
 * Creates an agent backend that uses the real pi-coding-agent SDK.
 *
 * @returns {{ startRound: (spec: Object) => { events: AsyncIterable<Object>, abort: () => void } }}
 */
export function createAgentBackend() {
  return {
    /**
     * Start an implementation round.
     *
     * @param {Object} spec - StartRoundRequest
     * @returns {{ events: AsyncIterable<Object>, abort: () => void }}
     */
    startRound(spec) {
      let stopped = false;
      const eventQueue = [];
      let resolveNext = null;
      let done = false;
      let session = null;

      const pushEvent = (event) => {
        if (done) return;
        if (resolveNext) {
          resolveNext({ value: event, done: false });
          resolveNext = null;
        } else {
          eventQueue.push(event);
        }
      };

      const finish = (summary) => {
        if (done) return;
        done = true;
        pushEvent({ type: "done", summary });
        if (resolveNext) {
          resolveNext({ value: undefined, done: true });
          resolveNext = null;
        }
      };

      const abort = () => {
        stopped = true;
        if (session) {
          try {
            session.abort();
            session.dispose();
          } catch (err) {
            console.error("Error aborting session:", err);
          }
        }
        if (!done) {
          finish({ files: [], additions: 0, deletions: 0 });
        }
      };

      const events = {
        async *[Symbol.asyncIterator]() {
          while (!done || eventQueue.length > 0) {
            if (eventQueue.length > 0) {
              yield eventQueue.shift();
            } else if (!done) {
              const result = await new Promise((resolve) => {
                resolveNext = resolve;
              });
              if (result.done) break;
              yield result.value;
            }
          }
        },
      };

      // Run the agent session asynchronously
      (async () => {
        try {
          if (stopped) return finish({ files: [], additions: 0, deletions: 0 });

          // Build prompt from spec
          const promptParts = [];
          if (spec.resumeNote) {
            promptParts.push(`[续接] 上轮被打回：${spec.resumeNote}`);
          }
          promptParts.push(`开始实施：《${spec.reqTitle}》`);
          promptParts.push(`请在分支 ${spec.branch} 上完成实施。`);

          const fullPrompt = promptParts.join("\n\n");

          // Create agent session with in-memory storage
          const { session: agentSession } = await createAgentSession({
            cwd: spec.projectPath,
            sessionManager: SessionManager.inMemory(),
            thinkingLevel: "medium",
          });
          session = agentSession;

          // Buffer for agent text to ensure one LLM turn = one continuous output
          let agentTextBuffer = "";
          let lastFlushTime = Date.now();

          const flushAgentBuffer = () => {
            if (agentTextBuffer.length > 0) {
              pushEvent({
                type: "line",
                role: "agent",
                text: agentTextBuffer,
              });
              agentTextBuffer = "";
              lastFlushTime = Date.now();
            }
          };

          // Subscribe to streaming events
          const unsubscribe = session.subscribe((event) => {
            if (stopped) return;

            if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
              const delta = event.assistantMessageEvent.delta;
              // Accumulate text instead of sending immediately
              agentTextBuffer += delta;

              // Flush buffer every 500ms to maintain streaming feel
              const now = Date.now();
              if (now - lastFlushTime > 500) {
                flushAgentBuffer();
              }
            } else if (event.type === "tool_use") {
              // Flush any accumulated agent text before tool call
              flushAgentBuffer();

              const toolName = event.toolName || "unknown";
              const input = event.input || {};
              let toolText = `使用工具: ${toolName}`;

              if (toolName === "bash" && input.command) {
                toolText = `$ ${input.command}`;
              } else if (toolName === "read" && input.path) {
                toolText = `读取文件: ${input.path}`;
              } else if (toolName === "write" && input.path) {
                toolText = `写入文件: ${input.path}`;
              } else if (toolName === "edit" && input.path) {
                toolText = `编辑文件: ${input.path}`;
              }

              pushEvent({
                type: "line",
                role: "tool",
                text: toolText,
              });
            }
          });

          // Send prompt to agent and wait for completion
          await session.prompt(fullPrompt);

          // Flush any remaining agent text
          flushAgentBuffer();

          // Clean up subscription
          try {
            unsubscribe();
          } catch (err) {
            console.error("Error unsubscribing:", err);
          }

          // Compute change summary from git diff
          const summary = await computeChangeSummary(spec.projectPath);

          // Dispose session
          try {
            session.dispose();
          } catch (err) {
            console.error("Error disposing session:", err);
          }

          finish(summary);
        } catch (err) {
          console.error("Agent error:", err);
          pushEvent({ type: "error", message: err.message });
          finish({ files: [], additions: 0, deletions: 0 });
        }
      })();

      return { events, abort };
    },
  };
}

/**
 * Compute change summary from git diff between current branch and parent.
 *
 * @param {string} projectPath - Project directory
 * @returns {Promise<{files: Array, additions: number, deletions: number}>}
 */
async function computeChangeSummary(projectPath) {
  try {
    // Get diff stats between HEAD and its parent
    const output = execSync("git diff --numstat HEAD~1 HEAD", {
      cwd: projectPath,
      encoding: "utf-8",
    });

    const files = [];
    let additions = 0;
    let deletions = 0;

    for (const line of output.trim().split("\n")) {
      if (!line) continue;
      const parts = line.split("\t");
      if (parts.length === 3) {
        const add = parseInt(parts[0]) || 0;
        const del = parseInt(parts[1]) || 0;
        const path = parts[2];
        files.push({ path, add, del });
        additions += add;
        deletions += del;
      }
    }

    return { files, additions, deletions };
  } catch (err) {
    console.error("Error computing change summary:", err);
    return { files: [], additions: 0, deletions: 0 };
  }
}
