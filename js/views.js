"use strict";
// DOM helpers, shell (sidebar dots, top bar, overlays) and their event wiring.
var FH = (globalThis.FH ??= {});

FH.h = (tag, attrs = {}, children = []) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of [children].flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
};

FH.qs = (sel) => document.querySelector(sel);

FH.fmtTime = (at) => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });

FH.fmtDuration = (ms) => {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}秒`;
  return `${Math.floor(s / 60)}分${s % 60}秒`;
};

FH.STAGES = ["requirements", "implementation", "acceptance", "summary"];
FH.STAGE_LABELS = { requirements: "需求", implementation: "实施", acceptance: "验收", summary: "总结" };
FH.MARKER_CLASSES = { "未开始": "marker-idle", "进行中": "marker-running", "已完成": "marker-done", "被打回": "marker-rejected" };

FH.mount = (root, store) => {
  let prevStageKey = null;

  store.subscribe(() => {
    const state = store.getState();
    const req = state.domain.current;
    const key = req && req.stage ? `${req.id}:${req.stage}` : null;
    if (key !== prevStageKey) {
      prevStageKey = key;
      // The view follows the requirement's stage; a dot click overrides it
      // only until the next real stage change (stories 2-3).
      if (req && FH.STAGES.includes(req.stage)) {
        store.dispatch({ type: "ui/selectStage", stage: req.stage });
      }
    }
    FH.renderShell(root, store);
  });
  FH.renderShell(root, store);
};

FH.renderShell = (root, store) => {
  const state = store.getState();
  const markers = FH.deriveDotMarkers(state.domain);

  const dots = FH.STAGES.map((stage) =>
    FH.h("button", {
      class: `dot${state.ui.selectedStage === stage ? " active" : ""}`,
      "data-testid": `dot-${stage}`,
      onclick: () => store.dispatch({ type: "ui/selectStage", stage }),
    }, [
      FH.h("span", { class: "dot-name" }, FH.STAGE_LABELS[stage]),
      FH.h("span", { class: `dot-marker ${FH.MARKER_CLASSES[markers[stage]]}`, "data-testid": `dot-${stage}-marker` }, markers[stage]),
    ]),
  );

  const topbar = FH.h("header", { class: "fh-topbar" }, [
    FH.h("span", { class: "fh-stage-badge", "data-testid": "stage-badge" }, `当前：${FH.deriveStageBadge(state.domain)}`),
    FH.h("div", { class: "fh-topbar-actions" }, [
      FH.h("button", { class: "btn", "data-testid": "list-open", onclick: () => store.dispatch({ type: "ui/openList" }) }, "需求列表"),
      FH.h("button", { class: "btn primary", "data-testid": "create-open", onclick: () => store.dispatch({ type: "ui/openCreate" }) }, "新建需求"),
    ]),
  ]);

  const panel = FH.h("div", { class: "fh-panel" }, [FH.renderPanel(state, store)]);

  root.replaceChildren(FH.h("div", { class: "fh-app" }, [
    FH.h("aside", { class: "fh-sidebar" }, [
      FH.h("div", { class: "fh-brand" }, "freeHands"),
      FH.h("div", { class: "fh-dots" }, dots),
    ]),
    FH.h("div", { class: "fh-main" }, [topbar, panel]),
    state.ui.listOpen ? FH.renderListOverlay(state, store) : null,
    state.ui.createOpen ? FH.renderCreateOverlay(state, store) : null,
  ]));
};

FH.renderListOverlay = (state, store) => {
  const { domain, ui } = state;
  const tab = (key, label) =>
    FH.h("button", {
      class: `tab${ui.listTab === key ? " active" : ""}`,
      "data-testid": `tab-${key}`,
      onclick: () => store.dispatch({ type: "ui/setListTab", tab: key }),
    }, label);

  let body;
  if (ui.openHistoryId) {
    body = FH.renderHistoryDetail(domain, ui.openHistoryId, store);
  } else if (ui.listTab === "queue") {
    body = FH.h("div", { class: "list-body" }, domain.queue.length === 0
      ? [FH.h("p", { class: "empty" }, "队列中暂无需求")]
      : domain.queue.map((req) => FH.renderQueueRow(req, state, store)));
  } else if (ui.listTab === "current") {
    body = FH.h("div", { class: "list-body" }, domain.current
      ? [FH.renderReqCard(domain.current, state)]
      : [FH.h("p", { class: "empty" }, "当前没有进行中的需求")]);
  } else {
    body = FH.h("div", { class: "list-body" }, domain.archived.length === 0
      ? [FH.h("p", { class: "empty" }, "暂无归档需求")]
      : domain.archived.map((req) =>
        FH.h("button", {
          class: "row history-row",
          "data-testid": `history-item-${req.seq}`,
          onclick: () => store.dispatch({ type: "ui/openHistory", id: req.id }),
        }, [
          FH.h("span", {}, `#${req.seq} ${req.title}`),
          FH.h("span", { class: `badge ${req.outcome === "completed" ? "badge-done" : "badge-aborted"}` }, req.outcome === "completed" ? "已完成" : "已中止"),
        ])));
  }

  return FH.h("div", { class: "overlay", "data-testid": "list-panel" }, [
    FH.h("div", { class: "overlay-head" }, [
      FH.h("span", { class: "overlay-title" }, "需求列表"),
      FH.h("button", { class: "btn", "data-testid": "list-close", onclick: () => store.dispatch({ type: "ui/closeList" }) }, "关闭"),
    ]),
    FH.h("div", { class: "tabs" }, [tab("queue", "队列"), tab("current", "当前"), tab("history", "历史")]),
    body,
  ]);
};

FH.renderQueueRow = (req, state, store) => {
  const ui = state.ui;
  if (ui.editingQueueId === req.id) {
    const title = FH.h("input", { "data-testid": "queue-edit-title", value: req.title });
    const body = FH.h("textarea", { "data-testid": "queue-edit-body" }, req.body);
    const criteria = FH.h("textarea", { "data-testid": "queue-edit-criteria" }, req.criteria);
    return FH.h("div", { class: "row edit-form" }, [
      title, body, criteria,
      FH.h("div", { class: "row-actions" }, [
        FH.h("button", {
          class: "btn primary", "data-testid": `queue-save-${req.seq}`,
          onclick: () => {
            store.dispatch({ type: "flow/editReq", id: req.id, patch: { title: title.value, body: body.value, criteria: criteria.value } });
            store.dispatch({ type: "ui/editQueue", id: null });
          },
        }, "保存"),
        FH.h("button", { class: "btn", "data-testid": `queue-cancel-${req.seq}`, onclick: () => store.dispatch({ type: "ui/editQueue", id: null }) }, "取消"),
      ]),
    ]);
  }
  return FH.h("div", { class: "row", "data-testid": `queue-item-${req.seq}` }, [
    FH.h("span", {}, `#${req.seq} ${req.title}`),
    FH.h("span", { class: "badge" }, req.source === "manual" ? "手动" : "触发"),
    FH.h("span", { class: "muted" }, FH.projectName(state, req.projectId)),
    FH.h("div", { class: "row-actions" }, [
      FH.h("button", { class: "btn", "data-testid": `queue-edit-${req.seq}`, onclick: () => store.dispatch({ type: "ui/editQueue", id: req.id }) }, "编辑"),
      FH.h("button", { class: "btn danger", "data-testid": `queue-delete-${req.seq}`, onclick: () => store.dispatch({ type: "flow/deleteReq", id: req.id }) }, "删除"),
    ]),
  ]);
};

FH.projectName = (state, id) => {
  const p = state.domain.projects.find((x) => x.id === id);
  return p ? p.name : id;
};

FH.renderReqCard = (req, state) =>
  FH.h("div", { class: "card" }, [
    FH.h("div", {}, `#${req.seq} ${req.title}`),
    FH.h("div", { class: "muted" }, `阶段：${FH.deriveStageBadge({ current: req })}`),
    FH.h("div", { class: "muted" }, `项目：${FH.projectName(state, req.projectId)}`),
  ]);

FH.renderHistoryDetail = (domain, id, store) => {
  const req = domain.archived.find((r) => r.id === id);
  if (!req) return FH.h("div", {}, "未找到该需求");
  const rounds = req.rounds.map((round) => FH.h("div", { class: "round-block" }, [
    FH.h("div", { class: "round-head" }, [
      FH.h("strong", {}, `第 ${round.index} 轮`),
      FH.h("span", { class: "muted", "data-testid": `history-round-branch-${round.index}` }, round.branch),
      FH.h("span", { class: "muted" }, `${FH.fmtTime(round.startedAt)} - ${round.endedAt ? FH.fmtTime(round.endedAt) : ""}`),
    ]),
    round.resumedFrom ? FH.h("div", { class: "reject-note" }, `打回原因：${round.resumedFrom}`) : null,
    FH.h("pre", { class: "log" }, round.log.map((e) => `${FH.fmtTime(e.at)} [${e.role === "user" ? "人工" : e.role}] ${e.text}`).join("\n")),
    round.changes ? FH.renderChanges(round.changes) : null,
    round.acceptance ? FH.renderAcceptanceRecord(round.acceptance) : null,
  ]));
  return FH.h("div", { class: "history-detail", "data-testid": "history-detail" }, [
    FH.h("div", { class: "overlay-head" }, [
      FH.h("span", {}, `#${req.seq} ${req.title}（只读）`),
      FH.h("span", { class: `badge ${req.outcome === "completed" ? "badge-done" : "badge-aborted"}` },
        req.outcome === "completed" ? "已完成" : "已中止"),
      FH.h("button", { class: "btn", "data-testid": "history-detail-close", onclick: () => store.dispatch({ type: "ui/setListTab", tab: "history" }) }, "返回"),
    ]),
    rounds,
    req.summary ? FH.h("div", { class: "card" }, [FH.h("strong", {}, "总结"), FH.h("p", {}, req.summary.body)]) : null,
  ]);
};

FH.renderChanges = (changes) =>
  FH.h("div", { class: "changes" }, [
    FH.h("div", {}, `改动摘要：${changes.files.map((f) => f.path).join("、")}（+${changes.additions} -${changes.deletions}）`),
    FH.h("ul", {}, changes.files.map((f) => FH.h("li", {}, `${f.path} +${f.add} -${f.del}`))),
  ]);

FH.renderAcceptanceRecord = (acc) => {
  if (acc.unconfigured) return FH.h("div", { class: "muted" }, `检查：未配置检查；裁决：${acc.verdict === "pass" ? "通过" : "打回"}${acc.verdictNote ? `（${acc.verdictNote}）` : ""}`);
  const lines = (acc.results || []).map((r) => `${r.command} → ${r.exitCode === 0 ? "通过" : "失败"}（${r.tail}）`);
  return FH.h("div", { class: "muted" }, [
    `检查：${lines.join("；")}`,
    FH.h("div", {}, `裁决：${acc.verdict === "pass" ? "通过" : "打回"}${acc.verdictNote ? `（${acc.verdictNote}）` : ""}`),
  ]);
};

FH.renderCreateOverlay = (state, store) => {
  const title = FH.h("input", { "data-testid": "create-title", placeholder: "标题" });
  const body = FH.h("textarea", { "data-testid": "create-body", placeholder: "正文" });
  const criteria = FH.h("textarea", { "data-testid": "create-criteria", placeholder: "验收标准" });
  const project = FH.h("select", { "data-testid": "create-project" },
    state.domain.projects.map((p) => FH.h("option", { value: p.id }, p.name)));
  return FH.h("div", { class: "overlay", "data-testid": "create-panel" }, [
    FH.h("div", { class: "overlay-head" }, [
      FH.h("span", { class: "overlay-title" }, "新建需求"),
      FH.h("button", { class: "btn", "data-testid": "create-close", onclick: () => store.dispatch({ type: "ui/closeCreate" }) }, "关闭"),
    ]),
    FH.h("div", { class: "form" }, [
      title, body, criteria, project,
      FH.h("div", { class: "row-actions" }, [
        FH.h("button", {
          class: "btn primary", "data-testid": "create-submit",
          onclick: () => {
            if (!title.value.trim()) return;
            store.dispatch({ type: "flow/create", payload: { title: title.value, body: body.value, criteria: criteria.value, projectId: project.value } });
            store.dispatch({ type: "ui/closeCreate" });
          },
        }, "创建（手动，轮到即自动放行）"),
        FH.h("button", {
          class: "btn", "data-testid": "mock-external-trigger",
          onclick: () => {
            store.dispatch({
              type: "flow/simulateExternal",
              payload: { title: "监控告警：接口错误率超阈值", body: "来自 webhook 的告警负载，请排查并修复。", criteria: "错误率回到阈值以下，补充回归用例。", projectId: "proj-web", sourceNote: "webhook:monitoring" },
            });
            store.dispatch({ type: "ui/closeCreate" });
          },
        }, "模拟外部触发"),
      ]),
    ]),
  ]);
};
