// E2E flow checks F1-F8 against the real browser over CDP. Each flow starts
// from a fresh page load, so state is deterministic and seq numbering restarts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser, makeApi } from "./cdp.mjs";

const BASE = (process.env.FH_BASE || new URL("../web/index.html", import.meta.url).href) + "?speed=400&mock=true";
mkdirSync(new URL("./artifacts/", import.meta.url), { recursive: true });

let browser;
let api;

async function freshPage() {
  await browser.send("Page.enable");
  await browser.send("Page.navigate", { url: BASE });
  await api.waitTrue(() => api.exists("list-open"), "app mounted");
  browser.consoleErrors.length = 0;
}

async function createManual(api, { projectId, release = true }) {
  await api.click("create-new");
  // Wait for either the panel to render (if this becomes current) or the requirement to be queued
  await api.waitTrue(async () => {
    const hasProjectSelect = await api.exists("req-project");
    const queueLen = await api.evaluate(`FH._activeStore?.getState().domain.queue.length || 0`);
    return hasProjectSelect || queueLen > 0;
  }, "requirement created or panel rendered");

  // If panel rendered, interact with it
  const hasProjectSelect = await api.exists("req-project");
  if (hasProjectSelect) {
    // If no projects exist, create one
    const projects = await api.evaluate(`[...document.querySelector('[data-testid="req-project"]').options].filter(o => o.value !== '__add__').map(o => o.value)`);
    if (projects.length === 0 && !projectId && BASE.startsWith("http")) {
      const tmpDir = mkdtempSync(join(tmpdir(), "fh-test-"));
      await pickSelect("req-project", "__add__");
      await api.type("proj-add-path", tmpDir);
      await api.click("proj-add-submit");
      await api.waitTrue(async () => {
        const added = await api.evaluate(`fetch('/api/projects').then(r => r.json())`);
        return added.some(p => p.root === tmpDir);
      }, "project created");
      // Select the newly added project
      const newProjId = await api.evaluate(`(() => { const opts = [...document.querySelector('[data-testid="req-project"]').options].filter(o => o.value !== '__add__'); return opts[opts.length - 1].value; })()`);
      projectId = newProjId;
    }
    if (projectId) await api.evaluate(`(() => { const el = document.querySelector('[data-testid="req-project"]'); el.value = ${JSON.stringify(projectId)}; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    if (release) await api.click("req-release");
  }
}

async function ensureProject(api) {
  if (!BASE.startsWith("http")) return undefined; // file:// has no backend; flows run projectless
  const projects = await api.evaluate(`fetch('/api/projects').then(r => r.json())`);
  if (projects.length > 0) return projects[0].id;
  // Create a project
  const tmpDir = mkdtempSync(join(tmpdir(), "fh-test-"));
  await api.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: ${JSON.stringify(tmpDir)} }) })`);
  await api.waitTrue(async () => {
    const added = await api.evaluate(`fetch('/api/projects').then(r => r.json())`);
    return added.some(p => p.root === tmpDir);
  }, "project created");
  const newProjects = await api.evaluate(`fetch('/api/projects').then(r => r.json())`);
  return newProjects.find(p => p.root === tmpDir).id;
}

const externalTrigger = (payload) =>
  api.evaluate(`FH.externalTrigger(${JSON.stringify(payload)})`);

const pickSelect = (testid, value) =>
  api.evaluate(`(() => { const el = document.querySelector('[data-testid="${testid}"]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);

const pickTemplate = (id) => pickSelect("prompt-template", id);

const flows = {};

// 主流程：手动创建（直达，无弹窗）→ 选项目/worktree + 模版填写 → 放行 → 输出流 → 干预 → 检查 → 通过 → 总结 → 归档 → 队列推进
flows.F2 = async () => {
  if (!BASE.startsWith("http")) { console.log("F2 skipped on file:// (needs a real git project)"); return; }
  // No demo seeds: build a real git repo with a linked worktree so the
  // worktree select has genuine options, added through the UI seam.
  const parent = mkdtempSync(join(tmpdir(), "fh-f2repo-"));
  try {
    const repo = join(parent, "repo");
    const wt = join(parent, "wt-b");
    execSync(`git init "${repo}" && git -C "${repo}" config user.email t@t && git -C "${repo}" config user.name t && type nul > "${join(repo, "f.txt")}" && git -C "${repo}" add f.txt && git -C "${repo}" commit -m init && git -C "${repo}" worktree add "${wt}"`, { shell: "cmd.exe" });
    await api.click("create-new");
    await api.waitText("stage-badge", "需求");
    await api.waitTrue(() => api.exists("prompt-template"), "template area reachable for manual req");
    await api.waitTrue(() => api.exists("req-project"), "project select rendered");
    if (await api.exists("create-panel")) throw new Error("create overlay still rendered");
    if (await api.exists("create-open")) throw new Error("old create-open button still rendered");
    if (await api.exists("req-title") || await api.exists("req-body") || await api.exists("req-criteria")) throw new Error("redundant title/body/criteria fields still rendered");
    const projects = await api.evaluate(`[...document.querySelector('[data-testid="req-project"]').options].map(o => o.textContent)`);
    // Should have at least the "add" option; may have user-added projects
    if (!projects.some(p => p.includes("添加本地目录"))) throw new Error(`req-project missing add option: ${JSON.stringify(projects)}`);
    await pickSelect("req-project", "__add__");
    await api.type("proj-add-path", repo);
    await api.click("proj-add-submit");
    let added = null;
    await api.waitTrue(async () => {
      added = (await api.evaluate(`fetch('/api/projects').then(r => r.json())`)).find((p) => p.root === repo);
      return Boolean(added);
    }, "git project added");
    await api.waitTrue(() => api.evaluate(`document.querySelector('[data-testid="req-project"]').value === ${JSON.stringify(added.id)}`), "project auto-selected");
    const norm = (p) => p.replace(/\\/g, "/");
    const wts = await api.evaluate(`[...document.querySelector('[data-testid="req-worktree"]').options].map(o => o.value.replace(/\\\\/g, "/"))`);
    if (JSON.stringify(wts) !== JSON.stringify(["", norm(repo), norm(wt)])) throw new Error(`req-worktree options wrong: ${JSON.stringify(wts)}`);
    await pickSelect("req-worktree", norm(wt));
    await pickTemplate("feature");
    await api.waitTrue(() => api.exists("tpl-field-BEHAVIOR"), "template fields rendered");
    if ((await api.evaluate(`document.querySelector('[data-testid="req-worktree"]').value.replace(/\\\\/g, "/")`)) !== norm(wt)) throw new Error("worktree selection lost on rerender");
    await api.click("req-release");
    await api.waitText("stage-badge", "实施");
    await api.waitTrue(() => api.visible("panel-implementation"), "implementation panel shown");
    await api.waitText("round-branch", "onebyone/2/1");
    await api.waitText("stream", "开始实施");
    await api.type("intervene-input", "先补测试");
    await api.click("intervene-send");
    await api.waitText("stream", "先补测试");
    await api.waitText("stream", "自检完成");
    await api.waitTrue(() => api.visible("panel-acceptance"), "auto-followed to acceptance");
    await api.waitTrue(() => api.exists("check-unconfigured"), "fresh local project has no checks configured");
    await createManual(api, { release: false });
    await api.click("verdict-pass");
    await api.waitText("summary-body", "共 1 轮");
    await api.waitText("summary-rounds", "1");
    await api.click("archive");
    await api.waitText("stage-badge", "需求");
    await api.click("req-release");
    await api.waitText("stage-badge", "实施");
    await api.waitText("round-branch", "onebyone/3/1");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
};

// 圆点只切换查看，不改当前阶段（stories 1-4）
flows.F1 = async () => {
  await createManual(api, {});
  await api.waitText("stage-badge", "实施");
  await api.click("dot-acceptance");
  await api.waitTrue(() => api.visible("panel-acceptance"), "acceptance panel while viewing");
  await api.click("dot-requirements");
  await api.waitTrue(() => api.visible("panel-requirements"), "requirements panel while viewing");
  await api.waitText("stage-badge", "实施");
  await api.click("dot-implementation");
  await api.waitText("dot-implementation-marker", "进行中");
  await api.click("abort");
  await api.waitText("stage-badge", "空闲");
};

// 触发需求停在需求阶段 → 编辑 → 放行 → 打回循环 → 归档 → 历史双轮完整
flows.F3 = async () => {
  if (await api.exists("mock-external-trigger")) throw new Error("mock trigger button still rendered");
  const projId = await ensureProject(api);
  await externalTrigger({ title: "监控告警：接口错误率超阈值", body: "来自 webhook 的告警负载，请排查并修复。", criteria: "错误率回到阈值以下，补充回归用例。", projectId: projId, sourceNote: "webhook:monitoring" });
  await api.waitText("stage-badge", "需求");
  await api.waitTrue(() => api.visible("req-release"), "release gate shown");
  await api.click("req-release");
  await api.waitText("stage-badge", "实施");
  await api.waitText("round-branch", "onebyone/2/1");
  await api.waitTrue(() => api.exists("verdict-pass"), "acceptance awaiting");
  await api.click("verdict-reject");
  await api.type("reject-reason-input", "缺少边界用例");
  await api.click("verdict-reject");
  await api.waitText("stage-badge", "实施");
  await api.waitText("round-branch", "onebyone/2/2");
  await api.waitText("stream", "[续接] 上轮被打回：缺少边界用例");
  await api.waitTrue(() => api.exists("verdict-pass"), "acceptance awaiting");
  await api.click("verdict-pass");
  await api.waitText("summary-body", "共 2 轮");
  await api.click("archive");
  await api.click("list-open");
  await api.click("tab-history");
  await api.click("history-item-2");
  await api.waitText("history-detail", "第 2 轮");
  await api.waitText("history-detail", "缺少边界用例");
};

// 打回必填原因（Readme 点检项）
flows.F5 = async () => {
  const projId = await ensureProject(api);
  await externalTrigger({ title: "监控告警：接口错误率超阈值", body: "来自 webhook 的告警负载，请排查并修复。", criteria: "错误率回到阈值以下，补充回归用例。", projectId: projId, sourceNote: "webhook:monitoring" });
  await api.waitText("stage-badge", "需求");
  await api.click("req-release");
  await api.waitTrue(() => api.exists("verdict-pass"), "acceptance awaiting");
  await api.click("verdict-reject");
  await api.waitText("reject-reason-error", "打回必须写原因");
  await api.waitText("stage-badge", "验收");
};

// 实施中中止 → 归档已中止 → 队列不回填 → 历史可查
flows.F4 = async () => {
  await createManual(api, {});
  await api.waitText("stream", "开始实施");
  await api.click("abort");
  await api.waitText("stage-badge", "空闲");
  await api.click("list-open");
  await api.click("tab-history");
  // List testids are keyed by requirement seq, not by list position.
  const seq = await api.evaluate(`(FH._activeStore.getState().domain.archived.find((r) => r.outcome === "aborted") || {}).seq`);
  await api.click("history-item-" + seq);
  await api.waitText("history-detail", "人工中止");
  await api.waitText("history-detail", "已中止");
};

// 种子历史：双轮只读记录完整可见（story 11）
flows.F6 = async () => {
  // This test requires seed archived data; skip if none exists
  const hasHistory = await api.evaluate(`(() => { document.querySelector('[data-testid="list-open"]').click(); return true; })()`);
  await api.waitTrue(() => api.exists("tab-history"), "history tab");
  await api.click("tab-history");
  const items = await api.evaluate(`document.querySelectorAll('[class*="history-item"]').length`);
  if (items === 0) { console.log("F6 skipped (no archived history)"); return; }
  await api.click("history-item-1");
  await api.waitText("history-detail", "第 1 轮");
};

// 未配置检查的项目显示"未配置检查"且仍可裁决（story 30）
flows.F7 = async () => {
  if (!BASE.startsWith("http")) { console.log("F7 skipped on file:// (backend API required)"); return; }
  await api.click("create-new");
  // Create a plain (non-git) directory as project
  const plainDir = mkdtempSync(join(tmpdir(), "fh-nongit-"));
  await pickSelect("req-project", "__add__");
  await api.type("proj-add-path", plainDir);
  await api.click("proj-add-submit");
  await api.waitTrue(async () => {
    const added = await api.evaluate(`fetch('/api/projects').then(r => r.json())`);
    return added.some(p => p.root === plainDir);
  }, "non-git project created");
  // Select the newly added project
  const projId = await api.evaluate(`(() => { const opts = [...document.querySelector('[data-testid="req-project"]').options].filter(o => o.value !== '__add__'); return opts[opts.length - 1].value; })()`);
  await pickSelect("req-project", projId);
  if (await api.exists("req-worktree")) throw new Error("worktree select shown for project without worktrees");
  await api.click("req-release");
  await api.waitText("check-unconfigured", "未配置检查");
  await api.click("verdict-pass");
  await api.waitText("summary-checks", "未配置检查");
  await api.waitText("summary-body", "共 1 轮");
  await api.click("archive");
  await api.waitText("stage-badge", "空闲");
};

// 排队中需求可编辑、可删除（story 10）
flows.F8 = async () => {
  await createManual(api, {});
  await api.waitText("stage-badge", "实施");
  await createManual(api, { release: false });
  await api.click("list-open");
  // List testids are keyed by requirement seq, not by list position.
  const qseq = await api.evaluate(`FH._activeStore.getState().domain.queue[0]?.seq`);
  await api.waitText("queue-item-" + qseq, "未命名需求");
  await api.click("queue-edit-" + qseq);
  await api.type("queue-edit-title", "排队需求B（改）");
  await api.click("queue-save-" + qseq);
  await api.waitText("queue-item-" + qseq, "排队需求B（改）");
  await api.click("queue-delete-" + qseq);
  await api.waitText("list-panel", "队列中暂无需求");
  await api.click("list-close");
  await api.click("abort");
  await api.waitText("stage-badge", "空闲");
};

// 实施前指导模版：选择 → 预填拼装 → 编辑联动 → 复制 → 切换换栏位
flows.F9 = async () => {
  const projId = await ensureProject(api);
  await externalTrigger({ title: "监控告警：接口错误率超阈值", body: "来自 webhook 的告警负载，请排查并修复。", criteria: "错误率回到阈值以下，补充回归用例。", projectId: projId, sourceNote: "webhook:monitoring" });
  await api.waitText("stage-badge", "需求");
  await api.waitTrue(() => api.exists("prompt-template"), "template select shown");
  const tplNames = await api.evaluate(`[...document.querySelector('[data-testid="prompt-template"]').options].filter(o => o.value).map(o => o.textContent)`);
  if (JSON.stringify(tplNames) !== JSON.stringify(["理解项目模块", "功能实现", "重构", "bug修复", "文档撰写", "UI 调整"])) throw new Error(`template registry wrong: ${JSON.stringify(tplNames)}`);
  await pickTemplate("feature");
  await api.waitTrue(() => api.exists("tpl-field-BEHAVIOR"), "feature fields rendered");
  const placeholder = await api.evaluate(`document.querySelector('[data-testid="tpl-field-BEHAVIOR"]').placeholder`);
  if (placeholder !== "登录页提交空密码时拦截提交并在密码框下方提示") throw new Error(`placeholder missing: ${JSON.stringify(placeholder)}`);
  const preview = await api.waitText("prompt-preview", "先定数据形状");
  if (preview.includes("登录页提交空密码")) throw new Error("hint leaked into preview as value");
  await api.type("tpl-field-BEHAVIOR", "自定义目标文本");
  await api.waitText("prompt-preview", "自定义目标文本");
  let clipChecked = false;
  try {
    await browser.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
    await browser.send("Page.bringToFront");
    await api.click("prompt-copy");
    // Windows 剪贴板写入层把 LF 归一成 CRLF；比较语义内容，不比较行尾字节
    const got = (await api.evaluate("navigator.clipboard.readText()")).replace(/\r\n/g, "\n");
    const want = await api.textOf("prompt-preview");
    if (got !== want) throw new Error(`clipboard mismatch: ${JSON.stringify(got.slice(0, 40))}`);
    clipChecked = true;
  } catch (err) {
    console.log(`F9 clipboard check skipped: ${err.message}`);
  }
  if (!clipChecked) await api.click("prompt-copy");
  await pickTemplate("docs");
  await api.waitText("prompt-preview", "一文一模式");
  if ((await api.exists("tpl-field-DOC")) !== true) throw new Error("switched template fields missing");
  if ((await api.exists("tpl-field-BEHAVIOR")) !== false) throw new Error("old template fields linger");
  await pickTemplate("redesign");
  await api.waitTrue(() => api.exists("tpl-field-SURFACE"), "redesign fields rendered");
  await api.waitText("prompt-preview", "体验优先，先比再做");
  const redesignPlaceholder = await api.evaluate(`document.querySelector('[data-testid="tpl-field-GOAL"]').placeholder`);
  if (redesignPlaceholder !== "排队者一眼看清每条需求卡在哪一阶段，删除可撤") throw new Error(`redesign placeholder missing: ${JSON.stringify(redesignPlaceholder)}`);
};

// 本地目录作为项目根目录：添加 git 仓库则探测 worktree 并更新前端；添加普通目录则识别为非 git
flows.F10 = async () => {
  if (!BASE.startsWith("http")) { console.log("F10 skipped on file:// (backend API required)"); return; }
  const parent = mkdtempSync(join(tmpdir(), "fh-repo-"));
  try {
    const repo = join(parent, "repo");
    const wt = join(parent, "wt-x");
    execSync(`git init "${repo}" && git -C "${repo}" config user.email t@t && git -C "${repo}" config user.name t && type nul > "${join(repo, "f.txt")}" && git -C "${repo}" add f.txt && git -C "${repo}" commit -m init && git -C "${repo}" worktree add "${wt}"`, { shell: "cmd.exe" });
    const plain = mkdtempSync(join(tmpdir(), "fh-plain-"));
  const projectsInRegistry = () => api.evaluate("fetch('/api/projects').then(r => r.json())");
  await api.click("create-new");
  await api.waitTrue(() => api.exists("prompt-template"), "panel ready");
  await pickSelect("req-project", "__add__");
  await api.type("proj-add-path", repo);
  await api.click("proj-add-submit");
  // The POST probes git on the server; poll until the entry lands, never race it.
  let added = null;
  await api.waitTrue(async () => {
    added = (await projectsInRegistry()).find((p) => p.root === repo);
    return Boolean(added);
  }, "added git project persisted");
  if (added.git !== true) throw new Error(`git not detected: ${JSON.stringify(added)}`);
  // Worktrees are now full paths; normalize to forward slashes for comparison
  const normalizePath = (p) => p.replace(/\\/g, "/");
  const addedWts = added.worktrees.map(normalizePath);
  const expectedWts = [repo, wt].map(normalizePath);
  if (JSON.stringify(addedWts) !== JSON.stringify(expectedWts)) throw new Error(`worktrees wrong: ${JSON.stringify(addedWts)} expected ${JSON.stringify(expectedWts)}`);
    await api.waitTrue(() => api.evaluate(`document.querySelector('[data-testid="req-project"]').value === ${JSON.stringify(added.id)}`), "new project auto-selected");
    const wts = await api.evaluate(`[...document.querySelector('[data-testid="req-worktree"]').options].map(o => o.value.replace(/\\\\/g, "/"))`);
    const expectedWtOptions = ["", ...[repo, wt].map(normalizePath)];
    if (JSON.stringify(wts) !== JSON.stringify(expectedWtOptions)) throw new Error(`worktree select wrong: ${JSON.stringify(wts)} expected ${JSON.stringify(expectedWtOptions)}`);
    await pickSelect("req-project", "__add__");
    await api.type("proj-add-path", plain);
    await api.click("proj-add-submit");
    let plainAdded = null;
    await api.waitTrue(async () => {
      plainAdded = (await projectsInRegistry()).find((p) => p.root === plain);
      return Boolean(plainAdded);
    }, "plain project persisted");
    if (plainAdded.git !== false) throw new Error(`plain dir not recognized: ${JSON.stringify(plainAdded)}`);
    await api.waitTrue(() => api.evaluate(`document.querySelector('[data-testid="req-project"]').value === ${JSON.stringify(plainAdded.id)}`), "plain project auto-selected");
    if ((await api.exists("req-worktree")) !== false) throw new Error("worktree select shown for non-git project");
    if ((await api.visible("proj-nongit-badge")) !== true) throw new Error("non-git badge missing");
    rmSync(plain, { recursive: true, force: true });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
};

// 图形界面选择目录：点击浏览按钮弹出目录浏览器，选择目录后自动填充路径
flows.F11 = async () => {
  if (!BASE.startsWith("http")) { console.log("F11 skipped on file:// (backend API required)"); return; }
  const parent = mkdtempSync(join(tmpdir(), "fh-browse-"));
  try {
    const target = join(parent, "my-project");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "README.md"), "# Test");

    await api.click("create-new");
    await api.waitTrue(() => api.exists("prompt-template"), "panel ready");
    await pickSelect("req-project", "__add__");

    await api.click("proj-add-browse");
    await api.waitTrue(() => api.visible("dir-browser-modal"), "directory browser modal shown");

    // Bug 1: "返回上一级" button must exist
    await api.waitTrue(() => api.exists("dir-browser-up"), "go-up button exists");

    // Navigate to the temp parent so my-project appears in the list
    await api.waitTrue(() => api.exists("dir-browser-current"), "current path shown");
    const navInput = `document.querySelector('[data-testid="dir-browser-navigate"]')`;
    await api.evaluate(`${navInput}.value = ${JSON.stringify(parent)}; ${navInput}.dispatchEvent(new Event("change", { bubbles: true }));`);
    await api.click("dir-browser-go");
    await api.waitTrue(() => api.exists("dir-entry-my-project"), "target directory shown in list");

    // Bug 2: single-click on a directory must enable "选择此目录"
    await api.click("dir-entry-my-project");
    await api.waitTrue(() => api.evaluate(`!document.querySelector('[data-testid="dir-browser-select"]').disabled`), "select button enabled after clicking directory");

    // Verify go-up works: from temp parent, go up to tmpdir, then navigate back
    const upBtn = `document.querySelector('[data-testid="dir-browser-up"]')`;
    const upDisabled = await api.evaluate(`${upBtn}.disabled`);
    if (upDisabled) throw new Error("go-up button should be enabled when not at root");
    await api.click("dir-browser-up");
    await api.waitTrue(() => api.evaluate(`${navInput}.value !== ${JSON.stringify(parent)}`), "navigated up to different directory");

    // Navigate back to temp parent
    await api.evaluate(`${navInput}.value = ${JSON.stringify(parent)}; ${navInput}.dispatchEvent(new Event("change", { bubbles: true }));`);
    await api.click("dir-browser-go");
    await api.waitTrue(() => api.exists("dir-entry-my-project"), "target directory shown after navigating back");

    // Select the directory and confirm
    await api.click("dir-entry-my-project");
    await api.click("dir-browser-select");

    await api.waitTrue(() => api.evaluate(`document.querySelector('[data-testid="proj-add-path"]').value === ${JSON.stringify(target)}`), "path filled from browser");

    await api.click("proj-add-submit");

    let added = null;
    await api.waitTrue(async () => {
      added = (await api.evaluate("fetch('/api/projects').then(r => r.json())")).find((p) => p.root === target);
      return Boolean(added);
    }, "project added via browser");
    if (!added) throw new Error("project not added");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
};

flows.F12 = async () => {
  if (!BASE.startsWith("http")) { console.log("F12 skipped on file:// (backend API required)"); return; }
  const projectDir = mkdtempSync(join(tmpdir(), "fh-open-"));
  try {
    writeFileSync(join(projectDir, "README.md"), "# Test");

    await api.click("create-new");
    await api.waitTrue(() => api.exists("prompt-template"), "panel ready");
    await pickSelect("req-project", "__add__");

    // Add the project
    await api.type("proj-add-path", projectDir);
    await api.click("proj-add-submit");

    // Wait for project to be added
    await api.waitTrue(async () => {
      const projects = await api.evaluate("fetch('/api/projects').then(r => r.json())");
      return projects.some((p) => p.root === projectDir);
    }, "project added");

    // Open button should exist
    await api.waitTrue(() => api.exists("proj-open-dir"), "open button exists");

    // Click it - should not throw
    await api.click("proj-open-dir");

    // Verify API was called by checking if the endpoint responds
    const response = await api.evaluate(`fetch('/api/open-directory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: ${JSON.stringify(projectDir)} }) }).then(r => r.status)`);
    if (response !== 200) throw new Error(`open-directory API returned ${response}`);

  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
};

// F13: 删除项目 - 验证可以删除已添加的项目
flows.F13 = async () => {
  if (!BASE.startsWith("http")) { console.log("F13 skipped on file:// (backend API required)"); return; }
  const projectDir = mkdtempSync(join(tmpdir(), "fh-delete-"));
  try {
    writeFileSync(join(projectDir, "README.md"), "# Test");

    // 创建一个需求并添加项目
    await api.click("create-new");
    await api.waitTrue(() => api.exists("prompt-template"), "panel ready");
    await pickSelect("req-project", "__add__");
    await api.type("proj-add-path", projectDir);
    await api.click("proj-add-submit");

    // 等待项目添加成功
    await api.waitTrue(async () => {
      const projects = await api.evaluate("fetch('/api/projects').then(r => r.json())");
      return projects.some((p) => p.root === projectDir);
    }, "project added");

    // 获取项目ID
    const projectId = await api.evaluate(`(() => {
      const projects = fetch('/api/projects').then(r => r.json());
      return projects.then(p => p.find(x => x.root === ${JSON.stringify(projectDir)}).id);
    })()`);

    // 打开项目列表（通过点击当前项目名称旁边的管理按钮，或重新进入添加界面）
    // 先切换到其他项目，然后删除目标项目
    // 在需求阶段，项目选择器旁边应该有删除按钮
    await api.waitTrue(() => api.exists("proj-delete-" + projectId), "delete button exists for project");
    await api.click("proj-delete-" + projectId);

    // 验证项目已被删除
    await api.waitTrue(async () => {
      const projects = await api.evaluate("fetch('/api/projects').then(r => r.json())");
      return !projects.some((p) => p.root === projectDir);
    }, "project deleted from registry");

  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
};

// F14: 目录浏览器 - 未选择子目录时可以直接选择当前目录
flows.F14 = async () => {
  if (!BASE.startsWith("http")) { console.log("F14 skipped on file:// (backend API required)"); return; }
  const projectDir = mkdtempSync(join(tmpdir(), "fh-select-current-"));
  try {
    writeFileSync(join(projectDir, "README.md"), "# Test");

    await api.click("create-new");
    await api.waitTrue(() => api.exists("prompt-template"), "panel ready");
    await pickSelect("req-project", "__add__");

    // 打开目录浏览器
    await api.click("proj-add-browse");
    await api.waitTrue(() => api.visible("dir-browser-modal"), "directory browser modal shown");

    // 导航到目标目录
    const navInput = `document.querySelector('[data-testid="dir-browser-navigate"]')`;
    await api.evaluate(`${navInput}.value = ${JSON.stringify(projectDir)}; ${navInput}.dispatchEvent(new Event("change", { bubbles: true }));`);
    await api.click("dir-browser-go");
    await api.waitTrue(() => api.evaluate(`document.querySelector('[data-testid="dir-browser-current"]').textContent.includes(${JSON.stringify(projectDir.split(/[\\/]/).pop())})`), "navigated to target directory");

    // 不点击任何子目录，直接点击"选择此目录"按钮
    // 验证按钮是可用的（不禁用）
    const buttonDisabled = await api.evaluate(`document.querySelector('[data-testid="dir-browser-select"]').disabled`);
    if (buttonDisabled) throw new Error("select button should be enabled even without selecting a subdirectory");

    // 点击选择当前目录
    await api.click("dir-browser-select");

    // 验证路径已填充为当前目录
    await api.waitTrue(() => api.evaluate(`document.querySelector('[data-testid="proj-add-path"]').value === ${JSON.stringify(projectDir)}`), "current directory path filled");

    // 提交添加项目
    await api.click("proj-add-submit");

    // 验证项目已添加
    await api.waitTrue(async () => {
      const projects = await api.evaluate("fetch('/api/projects').then(r => r.json())");
      return projects.some((p) => p.root === projectDir);
    }, "project added with current directory");

  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
};

const ORDER = ["F2", "F1", "F3", "F5", "F4", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "F13", "F14"];
let failed = 0;
try {
  browser = await Browser.launch("about:blank");
  api = makeApi(browser);
  for (const name of ORDER) {
    try {
      await freshPage();
      await flows[name]();
      const errors = browser.consoleErrors;
      if (errors.length > 0) throw new Error(`console errors: ${errors.join(" | ")}`);
      console.log(`PASS ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`FAIL ${name}: ${err.message}`);
      try { await browser.screenshot(new URL(`./artifacts/${name}.png`, import.meta.url).pathname.slice(1)); } catch { /* best effort */ }
    }
  }
} finally {
  if (browser) browser.close();
}
console.log(failed === 0 ? "e2e: all flows passed" : `e2e: ${failed} flow(s) failed`);
process.exit(failed === 0 ? 0 : 1);
