"use strict";
// freeHands 本地服务：静态托管 web/，并提供最小项目 API（零 npm 依赖）。
// 路由语义与原 serve.json 一致："/" 跳 /web/，"/web" 与 "/web/" 出 index.html。
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve, basename, extname, sep } from "node:path";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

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
    .map((line) => basename(line.slice("worktree ".length).trim().replace(/\\/g, "/")));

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

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  try {
    if (req.method === "GET" && pathname === "/api/projects") {
      json(res, 200, readRegistry());
    } else if (req.method === "POST" && pathname === "/api/projects") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const project = await addProject(JSON.parse(raw || "{}"));
      json(res, 200, project);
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

const PORT = Number(process.env.PORT || 8000);
server.listen(PORT, "127.0.0.1", () => {
  console.log(`freeHands serving on http://127.0.0.1:${PORT}`);
});
