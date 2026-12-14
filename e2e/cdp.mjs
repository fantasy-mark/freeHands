// Zero-dependency CDP driver for real Edge/Chrome. Node 24 built-in fetch +
// WebSocket only; no test framework.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const EDGE_CANDIDATES = [
  process.env.FH_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
];

export class Browser {
  static async launch(url) {
    const exe = EDGE_CANDIDATES.find(Boolean);
    if (!exe) throw new Error("no Edge/Chrome found; set FH_BROWSER");
    const dir = mkdtempSync(join(tmpdir(), "fh-e2e-"));
    this.proc = spawn(exe, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--user-data-dir=${dir}`, "--remote-debugging-port=0", url,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    const wsEndpoint = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("browser did not expose DevTools port")), 15000);
      this.proc.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      this.proc.on("exit", () => { clearTimeout(timer); reject(new Error("browser exited early")); });
    });
    const b = new Browser(wsEndpoint);
    await b.connect();
    return b;
  }

  constructor(port) {
    this.port = port;
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
  }

  async connect() {
    for (let i = 0; i < 50; i++) {
      try {
        const list = await fetch(`http://127.0.0.1:${this.port}/json/list`).then((r) => r.json());
        const page = list.find((t) => t.type === "page");
        if (page) { this.wsUrl = page.webSocketDebuggerUrl; break; }
      } catch { /* browser not accepting yet */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!this.wsUrl) throw new Error("no page target found");
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("websocket failed"));
    });
    this.ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        this.consoleErrors.push(msg.params.exceptionDetails.exception?.description || "exception");
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        this.consoleErrors.push(msg.params.args.map(String).join(" "));
      } else if (msg.method === "Page.javascriptDialogOpening") {
        // A native confirm() suspends the page's JS engine and deadlocks the
        // harness; accept so delete flows proceed.
        this.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
      }
    };
    await this.send("Runtime.enable");
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`page threw: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  async screenshot(path) {
    const shot = await this.send("Page.captureScreenshot", { format: "png" });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path, Buffer.from(shot.data, "base64"));
  }

  close() {
    try { this.proc.kill(); } catch { /* already gone */ }
  }
}

const TESTID = (id) => JSON.stringify(`[data-testid="${id}"]`);

export const makeApi = (browser) => ({
  evaluate: (expr) => browser.evaluate(expr),
  async click(id) {
    await browser.evaluate(`(() => { const el = document.querySelector(${TESTID(id)}); if (!el) throw new Error("no element ${id}"); el.click(); })()`);
  },
  async type(id, text) {
    await browser.evaluate(`(() => { const el = document.querySelector(${TESTID(id)}); if (!el) throw new Error("no element ${id}"); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  },
  async textOf(id) {
    return browser.evaluate(`document.querySelector(${TESTID(id)})?.textContent ?? null`);
  },
  async exists(id) {
    return browser.evaluate(`!!document.querySelector(${TESTID(id)})`);
  },
  async visible(id) {
    return browser.evaluate(`(() => { const el = document.querySelector(${TESTID(id)}); if (!el) return false; const s = getComputedStyle(el); return s.display !== "none" && s.visibility !== "hidden"; })()`);
  },
  async waitText(id, sub, timeout = 20000) {
    const start = Date.now();
    for (;;) {
      const text = await this.textOf(id);
      if (text !== null && (sub === undefined || text.includes(sub))) return text;
      if (Date.now() - start > timeout) throw new Error(`timeout waiting ${id} to include ${JSON.stringify(sub)}; last: ${JSON.stringify(text)}`);
      await new Promise((r) => setTimeout(r, 60));
    }
  },
  async waitTrue(fn, label, timeout = 20000) {
    const start = Date.now();
    for (;;) {
      if (await fn()) return;
      if (Date.now() - start > timeout) throw new Error(`timeout: ${label}`);
      await new Promise((r) => setTimeout(r, 60));
    }
  },
});
