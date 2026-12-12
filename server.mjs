"use strict";
// freeHands 本地服务：静态托管 web/，并提供最小项目 API（零 npm 依赖）。
// 路由语义与原 serve.json 一致："/" 跳 /web/，"/web" 与 "/web/" 出 index.html。
import { createServer } from "node:http";
import { dirname } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve, basename, extname, sep } from "node:path";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createAgentBackend } from "./server/agent.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WEB = join(HERE, "web");
const DATA = join(HERE, "data");
const REGISTRY = join(DATA, "projects.json");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const run = (cmd, args, opts) =>
  new Promise((resolvePromise) => {
    execFile(cmd, args, opts, (err, stdout) => resolvePromise({ ok: !err, stdout }));
  });

const readRegistry = () => {
  if (!existsSync(REGISTRY)) return [];
  try {
    const parsed = JSON.parse(readFileSync(REGISTRY, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const parseWorktrees = (porcelain) =>
  porcelain
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim().replace(/\\/g, "/"));

const json = (res, code, body) => {
  res.writeHead(code, { "Content-Type": MIME[".json"] });
  res.end(JSON.stringify(body));
};

const addProject = async (body) => {
  const root = resolve(String(body.root || "").trim());
  if (!root || root === sep) throw new Error("请填写本地目录路径");
  let info;
  try {
    info = statSync(root);
  } catch {
    throw new Error("目录不存在，请检查路径");
  }
  if (!info.isDirectory()) throw new Error("该路径不是目录");
  const inside = await run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root });
  const git = inside.ok && inside.stdout.trim() === "true";
  let worktrees = [];
  if (git) {
    const list = await run("git", ["worktree", "list", "--porcelain"], { cwd: root });
    if (list.ok) worktrees = parseWorktrees(list.stdout);
  }
  const project = {
    id: `proj-${basename(root)}-${randomBytes(3).toString("hex")}`,
    name: basename(root),
    path: root,
    root,
    git,
    checks: [],
    worktrees,
  };
  mkdirSync(DATA, { recursive: true });
  writeFileSync(REGISTRY, JSON.stringify([...readRegistry(), project], null, 2));
  return project;
};

const deleteProject = (id) => {
  const registry = readRegistry();
  const filtered = registry.filter((p) => p.id !== id);
  if (filtered.length === registry.length) throw new Error("项目不存在");
  writeFileSync(REGISTRY, JSON.stringify(filtered, null, 2));
  return { ok: true };
};

const listDirectory = (path) => {
  const target = path ? resolve(path) : resolve(".");
  if (!existsSync(target)) throw new Error("目录不存在");
  const stat = statSync(target);
  if (!stat.isDirectory()) throw new Error("路径不是目录");

  const entries = [];
  try {
    const items = readdirSync(target);
    for (const name of items) {
      const fullPath = join(target, name);
      try {
        const itemStat = statSync(fullPath);
        entries.push({
          name,
          path: fullPath,
          isDir: itemStat.isDirectory(),
        });
      } catch {
        // Skip inaccessible entries
      }
    }
    // Sort: directories first, then files, alphabetically
    entries.sort((a, b) => {
      if (a.isDir && !b.isDir) return -1;
      if (!a.isDir && b.isDir) return 1;
      return a.name.localeCompare(b.name);
    });
  } catch {
    throw new Error("无法读取目录");
  }

  return { path: target, parent: target !== dirname(target) ? dirname(target) : null, entries };
};

const serveStatic = async (res, pathname) => {
  if (pathname === "/") {
    res.writeHead(302, { Location: "/web/" });
    res.end();
    return;
  }
  if (pathname === "/web" || pathname === "/web/") {
    res.writeHead(200, { "Content-Type": MIME[".html"] });
    res.end(readFileSync(join(WEB, "index.html")));
    return;
  }
  if (!pathname.startsWith("/web/")) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  const target = join(WEB, pathname.slice("/web/".length));
  if (!resolve(target).startsWith(resolve(WEB))) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  try {
    const file = await readFile(target);
    res.writeHead(200, { "Content-Type": MIME[extname(target)] || "application/octet-stream" });
    res.end(file);
  } catch {
    res.writeHead(404);
    res.end("not found");
  }
};

const PORT = Number(process.env.PORT || 8000);

// Initialize agent backend
const agentBackend = createAgentBackend();

const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://x");
  try {
    // Agent endpoint: start implementation round with SSE stream
    if (req.method === "POST" && pathname === "/api/agent/round/start") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const spec = JSON.parse(raw || "{}");

      // Validate required fields
      if (!spec.roundId || !spec.projectId || !spec.branch || !spec.reqTitle) {
        json(res, 400, { error: "Missing required fields: roundId, projectId, branch, reqTitle" });
        return;
      }

      // Get project path from registry
      const registry = readRegistry();
      const project = registry.find(p => p.id === spec.projectId);
      if (!project) {
        json(res, 404, { error: "Project not found" });
        return;
      }

      spec.projectPath = project.root;

      // Set up SSE stream
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      });

      // Start the agent round
      const { events, abort } = agentBackend.startRound(spec);

      // Stream events to client
      (async () => {
        try {
          for await (const event of events) {
            res.write(`data: ${JSON.stringify(event)}\n\n`);
          }
          res.end();
        } catch (err) {
          const errorEvent = { type: "error", message: err.message };
          res.write(`data: ${JSON.stringify(errorEvent)}\n\n`);
          res.end();
        }
      })();

      // Handle client disconnect
      req.on("close", () => {
        abort();
      });

      return;
    }

    if (req.method === "GET" && pathname === "/api/projects") {
      json(res, 200, readRegistry());
    } else if (req.method === "POST" && pathname === "/api/projects") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const project = await addProject(JSON.parse(raw || "{}"));
      json(res, 200, project);
    } else if (req.method === "DELETE" && pathname.startsWith("/api/projects/")) {
      const id = pathname.slice("/api/projects/".length);
      if (!id) { json(res, 400, { error: "id required" }); return; }
      const result = deleteProject(id);
      json(res, 200, result);
    } else if (req.method === "POST" && pathname === "/api/open-directory") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || "{}");
      const path = body.path;
      if (!path) { json(res, 400, { error: "path required" }); return; }
      const target = resolve(path);
      if (!existsSync(target)) { json(res, 400, { error: "路径不存在" }); return; }
      // Open directory in OS file browser
      let cmd, args;
      if (process.platform === "win32") {
        cmd = "cmd.exe";
        args = ["/c", "start", "", target.replace(/\//g, "\\")];
      } else if (process.platform === "darwin") {
        cmd = "open";
        args = [target];
      } else {
        cmd = "xdg-open";
        args = [target];
      }
      execFile(cmd, args, (err) => {
        if (err) { json(res, 500, { error: err.message }); return; }
        json(res, 200, { ok: true });
      });
    } else if (req.method === "GET" && pathname === "/api/directories") {
      const path = searchParams.get("path") || "";
      const result = listDirectory(path);
      json(res, 200, result);
    } else if (req.method === "GET") {
      await serveStatic(res, pathname);
    } else {
      res.writeHead(405);
      res.end();
    }
  } catch (err) {
    json(res, 400, { error: err.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`freeHands serving on http://127.0.0.1:${PORT}`);
});
