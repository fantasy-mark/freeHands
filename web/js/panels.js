"use strict";
// The four stage panels. Each renders interactively only when the requirement
// is actually AT that stage; otherwise it is a read-only projection (story 2).
var FH = (globalThis.FH ??= {});

let activeStream = null;
let sinkBound = false;
// 模版选择是视图辅助而非流程状态，留在模块级（同 activeStream 先例），
// 按需求 id 记忆；换需求即失效，避免上一条的填写串进下一条。
let tplState = { reqId: null, id: "", values: {} };
// 添加项目表单的路径草稿，同上：视图辅助、模块级、换需求即失效。
let addPathDraft = "";

FH.PANELS = {};

FH.renderPanel = (state, store) => {
  const req = state.domain.current;
  activeStream = null;
  if (!req || req.stage === null) {
    return FH.h("p", { class: "empty big" }, "当前没有进行中的需求");
  }
  const fn = FH.PANELS[state.ui.selectedStage] || FH.PANELS.requirements;
  return fn(req, state, store);
};

const logLine = (e) =>
  FH.h("div", { class: `log-${e.role}`, "data-time": String(e.at), "data-role": e.role }, `${FH.fmtTime(e.at)} [${e.role === "user" ? "人工" : e.role}] ${e.text}`);

const field = (label, value, testid) =>
  FH.h("div", { class: "field" }, [
    FH.h("span", { class: "field-label" }, label),
    testid ? FH.h("span", { "data-testid": testid }, value) : FH.h("span", {}, value),
  ]);

const bindStreamSink = (store) => {
  if (sinkBound) return;
  sinkBound = true;
  store.addStreamSink((roundId, entries) => {
    if (!activeStream || activeStream.dataset.roundId !== roundId) return;
    for (const e of entries) {
      // Try to merge with the last line if same timestamp and role
      const lastChild = activeStream.lastElementChild;
      if (lastChild && lastChild.dataset.time === String(e.at) && lastChild.dataset.role === e.role) {
        // Append text to existing line
        lastChild.textContent += e.text;
      } else {
        // Create new line
        const line = logLine(e);
        line.dataset.time = String(e.at);
        line.dataset.role = e.role;
        activeStream.append(line);
      }
    }
    activeStream.scrollTop = activeStream.scrollHeight;
  });
};

const renderTplArea = (req, store) => {
  if (tplState.reqId !== req.id) tplState = { reqId: req.id, id: "", values: {} };
  const tpl = FH.TEMPLATES.find((t) => t.id === tplState.id) || null;
  const rerender = () => FH.renderShell(FH.qs("#app"), store);
  const preview = FH.h("pre", { class: "tpl-preview", "data-testid": "prompt-preview" },
    tpl ? FH.assemblePrompt(tpl, tplState.values) : "");
  const track = (key) => (e) => { tplState.values[key] = e.target.value; if (tpl) preview.textContent = FH.assemblePrompt(tpl, tplState.values); };
  const select = FH.h("select", { "data-testid": "prompt-template",
    onchange: (e) => { tplState.id = e.target.value; tplState.values = {}; rerender(); } },
    [FH.h("option", { value: "" }, "选择指导模版…"),
      ...FH.TEMPLATES.map((t) => FH.h("option", { value: t.id }, t.name))]);
  select.value = tplState.id;
  const fields = tpl ? tpl.fields.map((f) => FH.h("label", { class: `tpl-field${f.multiline ? " wide" : ""}` }, [
    FH.h("span", { class: "field-label" }, f.label),
    f.multiline
      ? FH.h("textarea", { "data-testid": `tpl-field-${f.key}`, rows: 3, placeholder: f.placeholder, oninput: track(f.key) }, tplState.values[f.key])
      : FH.h("input", { "data-testid": `tpl-field-${f.key}`, value: tplState.values[f.key], placeholder: f.placeholder, oninput: track(f.key) }),
  ])) : [];
  const copy = FH.h("button", { class: "btn", "data-testid": "prompt-copy",
    onclick: async () => {
      const text = FH.assemblePrompt(tpl, tplState.values);
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; }
      catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.append(ta);
        ta.select();
        try { ok = document.execCommand("copy"); } catch { /* 不可复制时静默 */ }
        ta.remove();
      }
      if (ok) {
        copy.textContent = "已复制";
        setTimeout(() => { copy.textContent = "复制提示词"; }, 1500);
      }
    } }, "复制提示词");
  return FH.h("div", { class: "tpl-area" }, [
    FH.h("label", {}, "实施前指导模版"), select,
    tpl ? FH.h("div", { class: "tpl-fields" }, fields) : null,
    tpl ? preview : null,
    tpl ? copy : null,
  ]);
};

FH.PANELS.requirements = (req, state, store) => {
  const project = FH.projectName(state, req.projectId);
  if (req.stage !== "requirements") {
    return FH.h("div", { class: "panel", "data-testid": "panel-requirements" }, [
      FH.h("h2", {}, `#${req.seq} ${req.title}`),
      field("标题", req.title, "req-title"),
      field("正文", req.body, "req-body"),
      field("验收标准", req.criteria, "req-criteria"),
      field("来源", req.sourceNote, "req-source"),
      field("项目", project, "req-project"),
    ]);
  }
  // The template fill is the requirement's content; the only choices left in
  // the default form are the project and, when the project exposes worktrees,
  // which git worktree the agent should work in. Both persist on change.
  // The path draft stays module-level (uncontrolled) so keystrokes never lose
  // focus to the full-shell rerender, same posture as tplState.
  if (tplState.reqId !== req.id) addPathDraft = "";
  const projectSelect = FH.h("select", { "data-testid": "req-project",
    onchange: (e) => {
      if (e.target.value === "__add__") {
        store.dispatch({ type: "ui/addProjectOpen", open: true });
        e.target.value = req.projectId;
        return;
      }
      store.dispatch({ type: "flow/editReq", id: req.id, patch: { projectId: e.target.value, worktree: null } });
    } },
    [...state.domain.projects.map((p) => FH.h("option", { value: p.id }, p.name)),
      FH.h("option", { value: "__add__" }, "➕ 添加本地目录…")]);
  projectSelect.value = req.projectId;

  // 项目删除按钮（仅在有项目时显示）
  const projectDeleteButtons = state.domain.projects.length > 0 ? FH.h("div", { class: "project-delete-list" }, [
    FH.h("span", { class: "field-label" }, "已添加项目："),
    ...state.domain.projects.map((p) =>
      FH.h("button", {
        class: "btn btn-small danger",
        "data-testid": `proj-delete-${p.id}`,
        onclick: () => {
          if (confirm(`确定要删除项目 "${p.name}" 吗？`)) {
            store.dispatch({ type: "flow/deleteProject", projectId: p.id });
          }
        }
      }, `❌ ${p.name}`)
    )
  ]) : null;
  const chosen = state.domain.projects.find((p) => p.id === req.projectId);
  const worktrees = chosen?.worktrees ?? [];
  const worktreeSelect = worktrees.length === 0 ? null : FH.h("select", { "data-testid": "req-worktree",
    onchange: (e) => store.dispatch({ type: "flow/editReq", id: req.id, patch: { worktree: e.target.value } }) },
    [FH.h("option", { value: "" }, "默认"), ...worktrees.map((w) => {
      const name = w.split(/[\\/]/).pop();
      return FH.h("option", { value: w }, name);
    })]);
  if (worktreeSelect) worktreeSelect.value = req.worktree ?? "";
  const addForm = state.ui.addProjectOpen ? FH.h("div", { class: "add-project" }, [
    FH.h("div", { class: "add-project-row" }, [
      FH.h("input", { "data-testid": "proj-add-path", placeholder: "本地目录绝对路径，如 C:/works/my-repo",
        value: addPathDraft,
        oninput: (e) => { addPathDraft = e.target.value; } }),
      FH.h("button", { class: "btn", "data-testid": "proj-add-browse",
        onclick: () => {
          store.dispatch({ type: "ui/openDirectoryBrowser", path: "" });
          FH.DirectoryApi().list("").then((result) => {
            store.dispatch({ type: "ui/directoryListReceived", path: result.path, parentPath: result.parent, entries: result.entries });
          }).catch((err) => {
            store.dispatch({ type: "ui/directoryListFailed", error: err.message });
          });
        } }, "浏览"),
    ]),
    FH.h("div", { class: "add-project-buttons" }, [
      FH.h("button", { class: "btn primary", "data-testid": "proj-add-submit",
        onclick: () => {
          store.dispatch({ type: "ui/addProjectOpen", open: false });
          store.dispatch({ type: "flow/addProject", root: addPathDraft.trim() });
          addPathDraft = "";
        } }, "添加"),
      FH.h("button", { class: "btn", "data-testid": "proj-add-cancel",
        onclick: () => store.dispatch({ type: "ui/addProjectOpen", open: false }) }, "取消"),
    ]),
  ]) : null;
  const addMessage = state.ui.addProjectMessage
    ? FH.h("span", { class: "error", "data-testid": "proj-add-message" }, state.ui.addProjectMessage)
    : null;

  // Directory browser modal
  const browser = state.ui.directoryBrowser;
  const dirBrowserModal = browser.open ? FH.h("div", { class: "modal-overlay", "data-testid": "dir-browser-modal",
    onclick: (e) => { if (e.target.classList.contains("modal-overlay")) store.dispatch({ type: "ui/closeDirectoryBrowser" }); } }, [
    FH.h("div", { class: "modal-content" }, [
      FH.h("div", { class: "modal-header" }, [
        FH.h("h3", {}, "选择目录"),
        FH.h("button", { class: "btn", onclick: () => store.dispatch({ type: "ui/closeDirectoryBrowser" }) }, "×"),
      ]),
      FH.h("div", { class: "dir-browser" }, [
        FH.h("div", { class: "dir-browser-nav" }, [
          FH.h("button", { class: "btn", "data-testid": "dir-browser-up",
            disabled: !browser.parentPath,
            onclick: () => {
              if (!browser.parentPath) return;
              store.dispatch({ type: "ui/openDirectoryBrowser", path: browser.parentPath });
              FH.DirectoryApi().list(browser.parentPath).then((result) => {
                store.dispatch({ type: "ui/directoryListReceived", path: result.path, parentPath: result.parent, entries: result.entries });
              }).catch((err) => {
                store.dispatch({ type: "ui/directoryListFailed", error: err.message });
              });
            } }, "⬆"),
          FH.h("input", { "data-testid": "dir-browser-navigate", placeholder: "输入路径",
            value: browser.currentPath,
            oninput: (e) => { /* uncontrolled for navigation */ } }),
          FH.h("button", { class: "btn", "data-testid": "dir-browser-go",
            onclick: () => {
              const input = document.querySelector('[data-testid="dir-browser-navigate"]');
              const path = input.value.trim();
              store.dispatch({ type: "ui/openDirectoryBrowser", path });
              FH.DirectoryApi().list(path).then((result) => {
                store.dispatch({ type: "ui/directoryListReceived", path: result.path, parentPath: result.parent, entries: result.entries });
              }).catch((err) => {
                store.dispatch({ type: "ui/directoryListFailed", error: err.message });
              });
            } }, "前往"),
        ]),
        FH.h("div", { class: "dir-browser-current", "data-testid": "dir-browser-current" }, browser.currentPath || "当前目录"),
        browser.loading ? FH.h("div", { class: "dir-browser-loading" }, "加载中...") : null,
        browser.error ? FH.h("div", { class: "dir-browser-error error" }, browser.error) : null,
        FH.h("div", { class: "dir-browser-list" },
          browser.entries.map((entry) =>
            FH.h("div", {
              class: `dir-entry ${browser.selectedPath === entry.path ? "selected" : ""}`,
              "data-testid": `dir-entry-${entry.name}`,
              onclick: () => {
                if (entry.isDir) {
                  store.dispatch({ type: "ui/selectDirectory", path: entry.path });
                } else {
                  store.dispatch({ type: "ui/selectDirectory", path: entry.path });
                }
              },
              ondblclick: () => {
                if (entry.isDir) {
                  store.dispatch({ type: "ui/openDirectoryBrowser", path: entry.path });
                  FH.DirectoryApi().list(entry.path).then((result) => {
                    store.dispatch({ type: "ui/directoryListReceived", path: result.path, parentPath: result.parent, entries: result.entries });
                  }).catch((err) => {
                    store.dispatch({ type: "ui/directoryListFailed", error: err.message });
                  });
                }
              },
            }, [
              FH.h("span", { class: "dir-entry-icon" }, entry.isDir ? "📁" : "📄"),
              FH.h("span", { class: "dir-entry-name" }, entry.name),
            ])
          )
        ),
        FH.h("div", { class: "modal-footer" }, [
          FH.h("button", { class: "btn primary", "data-testid": "dir-browser-select",
            onclick: () => {
              // 如果选择了子目录则使用子目录路径，否则使用当前目录路径
              const pathToUse = browser.selectedPath || browser.currentPath;
              if (pathToUse) {
                addPathDraft = pathToUse;
                store.dispatch({ type: "ui/closeDirectoryBrowser" });
              }
            } }, "选择此目录"),
          FH.h("button", { class: "btn", onclick: () => store.dispatch({ type: "ui/closeDirectoryBrowser" }) }, "取消"),
        ]),
      ]),
    ]),
  ]) : null;

  return FH.h("div", { class: "panel", "data-testid": "panel-requirements" }, [
    FH.h("h2", {}, `#${req.seq} ${req.title}（待放行）`),
    FH.h("div", { class: "req-meta" }, [
      field("来源", req.sourceNote, "req-source"),
      FH.h("label", { class: "meta-item" }, [FH.h("span", { class: "field-label" }, "项目"), projectSelect]),
      projectDeleteButtons,
      worktreeSelect ? FH.h("label", { class: "meta-item" }, [FH.h("span", { class: "field-label" }, "worktree"), worktreeSelect]) : null,
      chosen && chosen.git === false ? FH.h("span", { class: "badge badge-nongit", "data-testid": "proj-nongit-badge" }, "非 git") : null,
      chosen ? FH.h("button", { class: "btn", "data-testid": "proj-open-dir",
        onclick: () => {
          // Open worktree path if selected, otherwise project root
          const path = req.worktree || chosen.path;
          fetch("/api/open-directory", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path }),
          }).catch((err) => console.error("Failed to open directory:", err));
        } }, "📂 打开") : null,
    ]),
    addForm,
    addMessage,
    dirBrowserModal,
    renderTplArea(req, store),
    FH.h("div", { class: "release-row" }, [
      FH.h("div", { class: "release-inner" }, [
        FH.h("p", { class: "release-hint" }, [
          "放行后 agent 在分支 ",
          FH.h("code", {}, `onebyone/${req.seq}/${req.rounds.length + 1}`),
          " 上实施；实施中可随时中止。",
        ]),
        FH.h("button", {
          class: "btn btn-release", "data-testid": "req-release",
          onclick: () => store.dispatch({ type: "flow/release" }),
        }, [
          FH.icon("arrow"),
          FH.h("span", {}, "放行"),
        ]),
      ]),
    ]),
  ]);
};

FH.PANELS.implementation = (req, state, store) => {
  const round = req.rounds[req.rounds.length - 1];
  const running = req.stage === "implementation" && round.status === "running";
  bindStreamSink(store);
  const pre = FH.h("pre", { class: "stream", "data-testid": "stream", "data-round-id": round.id },
    round.log.map(logLine));
  activeStream = pre;
  const input = FH.h("input", { "data-testid": "intervene-input", placeholder: "向 agent 发送干预消息", disabled: running ? null : "" });
  return FH.h("div", { class: "panel", "data-testid": "panel-implementation" }, [
    FH.h("h2", {}, `#${req.seq} ${req.title}`),
    field("轮次分支", round.branch, "round-branch"),
    pre,
    FH.h("div", { class: "row-actions" }, [
      input,
      FH.h("button", {
        class: "btn", "data-testid": "intervene-send", disabled: running ? null : "",
        onclick: () => {
          const text = input.value.trim();
          if (!text) return;
          store.dispatch({ type: "flow/intervene", text });
        },
      }, "发送干预"),
      FH.h("button", {
        class: "btn danger", "data-testid": "abort", disabled: running ? null : "",
        onclick: () => store.dispatch({ type: "flow/abort" }),
      }, "中止需求"),
    ]),
    round.changes ? FH.renderChanges(round.changes) : null,
  ]);
};

const checkRow = (r) =>
  FH.h("div", { class: "check-row" }, [
    FH.h("span", { class: "mono" }, r.command),
    FH.h("span", { class: `badge ${r.exitCode === 0 ? "badge-done" : "badge-fail"}` }, r.exitCode === 0 ? "通过" : "失败"),
    FH.h("span", { class: "muted" }, r.tail),
  ]);

FH.PANELS.acceptance = (req, state, store) => {
  const round = req.rounds[req.rounds.length - 1];
  const acc = round.acceptance;
  const interactive = req.stage === "acceptance";
  const reason = FH.h("input", { "data-testid": "reject-reason-input", placeholder: "打回原因（必填）" });
  const passNote = FH.h("input", { "data-testid": "pass-note-input", placeholder: "通过意见（可选）" });
  const error = FH.h("span", { class: "error hidden", "data-testid": "reject-reason-error" }, "打回必须写原因");

  let checkArea;
  if (!acc) {
    checkArea = FH.h("p", { class: "muted", "data-testid": "check-results" }, "检查尚未开始");
  } else if (acc.phase === "checking") {
    checkArea = FH.h("p", { class: "muted", "data-testid": "check-results" }, "检查中…");
  } else if (acc.unconfigured) {
    checkArea = FH.h("p", { class: "muted", "data-testid": "check-unconfigured" }, "未配置检查");
  } else {
    const failed = acc.results.some((r) => r.exitCode !== 0);
    checkArea = FH.h("div", { "data-testid": "check-results" }, [
      failed ? FH.h("div", { class: "warn", "data-testid": "check-failed-warning" }, "检查失败：仍可人工通过，结果将如实记入总结") : null,
      acc.results.map(checkRow),
    ]);
  }

  const verdictArea = !interactive || !acc || acc.phase !== "awaiting" ? null : FH.h("div", { class: "verdict", "data-testid": "verdict-area" }, [
    FH.h("div", { class: "row-actions" }, [
      passNote,
      FH.h("button", { class: "btn primary", "data-testid": "verdict-pass", onclick: () => store.dispatch({ type: "flow/verdictPass", note: passNote.value }) }, "通过"),
    ]),
    FH.h("div", { class: "row-actions" }, [
      reason,
      FH.h("button", {
        class: "btn danger", "data-testid": "verdict-reject",
        onclick: () => {
          const text = reason.value.trim();
          if (!text) { error.classList.remove("hidden"); return; }
          store.dispatch({ type: "flow/verdictReject", reason: text });
        },
      }, "打回"),
      error,
    ]),
  ]);

  return FH.h("div", { class: "panel", "data-testid": "panel-acceptance" }, [
    FH.h("h2", {}, `#${req.seq} ${req.title}`),
    field("验收标准", req.criteria, "acceptance-criteria"),
    round.changes ? FH.renderChanges(round.changes) : null,
    FH.h("h3", {}, "检查结果"),
    checkArea,
    interactive && acc && acc.phase === "awaiting"
      ? FH.h("button", { class: "btn", "data-testid": "check-rerun", onclick: () => store.dispatch({ type: "flow/rerunChecks" }) }, "重新检查")
      : null,
    FH.h("h3", {}, "裁决"),
    verdictArea || FH.h("p", { class: "muted", "data-testid": "verdict-record" },
      acc && acc.verdict ? `已裁决：${acc.verdict === "pass" ? "通过" : "打回"}${acc.verdictNote ? `（${acc.verdictNote}）` : ""}` : "等待裁决"),
  ]);
};

FH.PANELS.summary = (req, state, store) => {
  const fields = FH.deriveSummaryFields(req);
  const ready = req.summary !== null;
  return FH.h("div", { class: "panel", "data-testid": "panel-summary" }, [
    FH.h("h2", {}, `#${req.seq} ${req.title}`),
    FH.h("h3", {}, "总结正文"),
    FH.h("p", { "data-testid": "summary-body" }, ready ? req.summary.body : "总结生成中…"),
    FH.h("h3", {}, "结构化字段"),
    field("轮次数", String(fields.rounds), "summary-rounds"),
    field("总耗时", FH.fmtDuration(fields.duration), "summary-duration"),
    field("验收结论", fields.verdict, "summary-verdict"),
    field("检查结果", fields.checks, "summary-checks"),
    req.stage === "summary" && ready
      ? FH.h("button", { class: "btn primary", "data-testid": "archive", onclick: () => store.dispatch({ type: "flow/archive" }) }, "归档")
      : null,
  ]);
};
