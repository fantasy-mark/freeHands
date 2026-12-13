"use strict";
// State machine and store. No DOM here, so the same file drives the Node smoke.
var FH = (globalThis.FH ??= {});

FH._lastRound = (req) => req.rounds[req.rounds.length - 1];
FH._roundMatches = (req, roundId) => FH._lastRound(req).id === roundId;

FH._applyPatch = (req, action) => {
  for (const [key, value] of Object.entries(action.patch)) req[key] = value;
};

FH._openRound = (req, now, resumedFrom) => {
  const index = req.rounds.length + 1;
  req.rounds.push({
    id: `r${req.seq}:${index}`,
    index,
    branch: `onebyone/${req.seq}/${index}`,
    status: "pending",
    resumedFrom,
    startedAt: now(),
    endedAt: null,
    log: [],
    changes: null,
    acceptance: null,
  });
  return FH._lastRound(req);
};

FH._applyRelease = (req, action, now) => {
  req.releasedAt = now();
  FH._openRound(req, now, null);
};

FH._appendUserLine = (req, action, now) => {
  const round = FH._lastRound(req);
  round.log.push({ seq: round.log.length + 1, role: "user", text: action.text, at: now() });
};

FH._closeRoundWithChanges = (req, action, now) => {
  const round = FH._lastRound(req);
  round.status = "ended";
  round.endedAt = now();
  round.changes = action.changes;
  round.acceptance = { phase: "checking", unconfigured: false, results: null, runAt: null, verdict: null, verdictNote: "", decidedAt: null };
};

// Abort of an in-flight round closes it with a synthetic 人工中止 line. The
// Readme 中断 state belongs to process death (story 37), out of MVP scope.
FH._closeRoundAbort = (req, action, now) => {
  const round = FH._lastRound(req);
  if (round.status !== "ended") {
    round.status = "ended";
    round.endedAt = now();
  }
  round.log.push({ seq: round.log.length + 1, role: "user", text: "人工中止", at: now() });
};

FH._storeChecks = (req, action, now) => {
  const acc = FH._lastRound(req).acceptance;
  acc.phase = "awaiting";
  acc.unconfigured = action.unconfigured;
  acc.results = action.results;
  acc.runAt = now();
};

FH._closeAcceptance = (req, action, now) => {
  const acc = FH._lastRound(req).acceptance;
  acc.verdict = "pass";
  acc.verdictNote = action.note || "";
  acc.decidedAt = now();
};

FH._openRoundFromReject = (req, action, now) => {
  const round = FH._lastRound(req);
  round.acceptance.verdict = "reject";
  round.acceptance.verdictNote = action.reason;
  round.acceptance.decidedAt = now();
  round.status = "ended";
  round.endedAt = now();
  FH._openRound(req, now, action.reason);
};

FH._storeSummaryBody = (req, action) => {
  req.summary = { body: action.body };
};

// ---------------------------------------------------------------------------
// Transition table: composite stage keys name sub-states exactly as
// docs/design-base.md names them. A missing (state, action) pair throws, so an
// illegal user intent fails loudly instead of slipping in as a default branch.
// Special destinations interpreted by the reducer: "ARCHIVED_COMPLETED",
// "ARCHIVED_ABORTED". Edit and delete of queued or gated requirements are not
// table rows: they target members outside the current slot, so the reducer
// handles them in the dedicated branch below.
// ---------------------------------------------------------------------------
FH.TRANSITIONS = {
  "requirements": {
    "flow/release": { to: "implementation:pending", apply: FH._applyRelease, effect: "startRound" },
    "flow/abort": { to: "ARCHIVED_ABORTED" },
  },
  "implementation:pending": {
    "flow/roundStarted": { to: "implementation:running", guard: (r, a) => FH._roundMatches(r, a.roundId), apply: (req) => { FH._lastRound(req).status = "running"; } },
    "flow/abort": { to: "ARCHIVED_ABORTED", effect: "abortRound", apply: FH._closeRoundAbort },
  },
  "implementation:running": {
    "flow/intervene": { to: "implementation:running", guard: (r, a) => a.text.trim() !== "", apply: FH._appendUserLine },
    "flow/roundEnded": { to: "acceptance:checking", guard: (r, a) => FH._roundMatches(r, a.roundId), apply: FH._closeRoundWithChanges, effect: "runChecks" },
    "flow/abort": { to: "ARCHIVED_ABORTED", effect: "abortRound", apply: FH._closeRoundAbort },
  },
  "acceptance:checking": {
    "flow/checksFinished": { to: "acceptance:awaiting", guard: (r, a) => FH._roundMatches(r, a.roundId), apply: FH._storeChecks },
    "flow/abort": { to: "ARCHIVED_ABORTED" },
  },
  "acceptance:awaiting": {
    "flow/verdictPass": { to: "summary:drafting", apply: FH._closeAcceptance, effect: "writeSummary" },
    "flow/verdictReject": { to: "implementation:pending", guard: (r, a) => a.reason.trim() !== "", apply: FH._openRoundFromReject, effect: "startRound" },
    "flow/rerunChecks": { to: "acceptance:checking", apply: (req) => { FH._lastRound(req).acceptance.phase = "checking"; }, effect: "runChecks" },
    "flow/abort": { to: "ARCHIVED_ABORTED" },
  },
  "summary:drafting": {
    "flow/summaryWritten": { to: "summary:ready", guard: (r, a) => a.reqId === r.id, apply: FH._storeSummaryBody },
    "flow/abort": { to: "ARCHIVED_ABORTED" },
  },
  "summary:ready": {
    "flow/archive": { to: "ARCHIVED_COMPLETED", guard: (r) => r.summary !== null },
    "flow/abort": { to: "ARCHIVED_ABORTED" },
  },
};

// Composite stage key of a requirement; the reducer looks transitions up here.
FH._compositeOf = (req) => {
  if (req.stage === "implementation") {
    return FH._lastRound(req).status === "running" ? "implementation:running" : "implementation:pending";
  }
  if (req.stage === "acceptance") {
    return `acceptance:${FH._lastRound(req).acceptance.phase}`;
  }
  if (req.stage === "summary") {
    return req.summary === null ? "summary:drafting" : "summary:ready";
  }
  return req.stage;
};

// In-reducer pump: fill the empty current slot from the queue head, looping so
// archive-then-advance lands in one dispatch and one render. Every source
// parks at 需求; release is the single handover gate (unified paths).
FH._pump = (domain) => {
  while (domain.current === null && domain.queue.length > 0) {
    const req = domain.queue.shift();
    domain.current = req;
    req.stage = "requirements";
  }
};

FH._moveToArchive = (domain, req, outcome, now) => {
  req.stage = null;
  req.outcome = outcome;
  req.archivedAt = now();
  domain.archived.push(req);
  if (domain.current === req) domain.current = null;
};

FH._makeRequirement = (payload, seq, createdAt, source) => ({
  id: `req-${seq}-${Math.random().toString(36).slice(2, 8)}`,
  seq,
  title: payload.title,
  body: payload.body,
  criteria: payload.criteria,
  source,
  sourceNote: payload.sourceNote || (source === "manual" ? "手动创建" : "webhook"),
  projectId: payload.projectId,
  worktree: null,
  stage: "queued",
  outcome: null,
  rounds: [],
  summary: null,
  createdAt,
  releasedAt: null,
  archivedAt: null,
});

FH._reduceDomain = (domain, action, now) => {
  const effects = [];

  if (action.type === "flow/create" || action.type === "flow/simulateExternal") {
    const source = action.type === "flow/create" ? "manual" : "external";
    domain.queue.push(FH._makeRequirement(action.payload, domain.nextSeq, now(), source));
    domain.nextSeq += 1;
  } else if (action.type === "flow/addProject") {
    // Registry request: the server probes git and the completion re-enters
    // through flow/projectAdded (auto-select) or ui/addProjectResult (error).
    effects.push({ type: "createProject", root: action.root });
  } else if (action.type === "flow/deleteProject") {
    effects.push({ type: "deleteProject", projectId: action.projectId });
  } else if (action.type === "flow/projectDeleted") {
    domain.projects = domain.projects.filter((p) => p.id !== action.projectId);
    // Clear projectId from any requirements that referenced this project
    if (domain.current && domain.current.projectId === action.projectId) {
      domain.current.projectId = null;
      domain.current.worktree = null;
    }
    for (const req of domain.queue) {
      if (req.projectId === action.projectId) {
        req.projectId = null;
        req.worktree = null;
      }
    }
  } else if (action.type === "flow/projectAdded") {
    domain.projects.push(action.project);
    const cur = domain.current;
    if (cur && cur.stage === "requirements") {
      cur.projectId = action.project.id;
      cur.worktree = null;
    }
  } else if (action.type === "flow/projectsHydrated") {
    for (const p of action.projects) {
      if (!domain.projects.some((s) => s.id === p.id)) domain.projects.push(p);
    }
  } else if (action.type === "flow/editReq" || action.type === "flow/deleteReq") {
    const inQueue = domain.queue.find((r) => r.id === action.id);
    const gatedCurrent = domain.current !== null && domain.current.id === action.id && domain.current.stage === "requirements" ? domain.current : null;
    const target = inQueue || gatedCurrent;
    if (!target) throw new Error(`no editable requirement ${action.id}`);
    if (action.type === "flow/editReq") {
      FH._applyPatch(target, action);
    } else {
      if (target === domain.current) domain.current = null;
      domain.queue = domain.queue.filter((r) => r.id !== action.id);
    }
  } else {
    const req = domain.current;
    if (!req) throw new Error(`no current requirement for ${action.type}`);
    const key = FH._compositeOf(req);
    const table = FH.TRANSITIONS[key];
    const row = table && table[action.type];
    if (!row) throw new Error(`illegal transition: ${key} x ${action.type}`);
    if (row.guard && !row.guard(req, action)) throw new Error(`guard failed: ${action.type}`);

    if (row.to === "ARCHIVED_ABORTED" || row.to === "ARCHIVED_COMPLETED") {
      if (row.apply) row.apply(req, action, now);
      FH._moveToArchive(domain, req, row.to === "ARCHIVED_COMPLETED" ? "completed" : "aborted", now);
    } else {
      const [stage] = row.to.split(":");
      req.stage = stage;
      if (row.apply) row.apply(req, action, now);
      const round = FH._lastRound(req);
      if (row.effect === "startRound") {
        const project = domain.projects.find((p) => p.id === req.projectId);
        const projectPath = project ? (project.root || project.path) : null;
        effects.push({ type: "startRound", roundId: round.id, projectId: req.projectId, projectPath, branch: round.branch, resumeNote: round.resumedFrom, reqTitle: req.title });
      } else if (row.effect === "runChecks") {
        effects.push({ type: "runChecks", roundId: round.id, projectId: req.projectId, branch: round.branch });
      } else if (row.effect === "writeSummary") {
        effects.push({ type: "writeSummary", reqId: req.id });
      }
    }
  }

  FH._pump(domain);
  return effects;
};

FH.deriveDotMarkers = (domain) => {
  const order = ["requirements", "implementation", "acceptance", "summary"];
  const markers = {};
  for (const stage of order) markers[stage] = "未开始";
  const req = domain.current;
  if (!req) return markers;
  const pos = order.indexOf(req.stage);
  for (let i = 0; i < order.length; i++) {
    if (i < pos) markers[order[i]] = "已完成";
    else if (i === pos) {
      let m = "进行中";
      if (req.stage === "implementation" && FH._lastRound(req).resumedFrom !== null) m = "被打回";
      markers[order[i]] = m;
    }
  }
  return markers;
};

FH.deriveStageBadge = (domain) => {
  const req = domain.current;
  if (!req) return "空闲";
  const labels = { queued: "排队中", requirements: "需求", implementation: "实施", acceptance: "验收", summary: "总结" };
  return labels[req.stage] || "已归档";
};

FH.deriveSummaryFields = (req) => {
  const last = FH._lastRound(req);
  const acc = last ? last.acceptance : null;
  let checks = "未配置检查";
  if (acc && acc.results !== null && acc.results.length > 0) {
    checks = acc.results.every((r) => r.exitCode === 0) ? "检查通过" : "检查失败";
  }
  const duration = req.rounds.reduce((sum, r) => sum + ((r.endedAt ?? Date.now()) - r.startedAt), 0);
  return {
    rounds: req.rounds.length,
    duration,
    verdict: acc && acc.verdict === "pass" ? "通过" : acc && acc.verdict === "reject" ? "打回" : "无",
    checks,
  };
};

FH._buildSeedArchived = (now) => {
  const baseTime = now() - 86400000; // 1 day ago
  return [{
    id: "req-seed-1",
    seq: 1,
    title: "种子需求示例（双轮）",
    body: "这是一个用于演示历史查看功能的种子需求。",
    criteria: "功能正常工作并通过测试",
    source: "manual",
    sourceNote: "种子数据",
    projectId: "proj-web",
    worktree: null,
    stage: null,
    outcome: "completed",
    rounds: [
      {
        id: "r1:1",
        index: 1,
        branch: "onebyone/1/1",
        status: "ended",
        resumedFrom: null,
        startedAt: baseTime,
        endedAt: baseTime + 2000,
        log: [
          { seq: 1, role: "agent", text: "开始实施", at: baseTime + 500 },
          { seq: 2, role: "tool", text: "git checkout -b onebyone/1/1", at: baseTime + 1000 },
          { seq: 3, role: "agent", text: "完成第一轮实现", at: baseTime + 1500 },
        ],
        changes: { files: [{ path: "src/feature.js", additions: 15, deletions: 3 }], additions: 15, deletions: 3 },
        acceptance: {
          phase: "awaiting",
          unconfigured: false,
          results: [{ command: "npm test", exitCode: 1, tail: "2 tests failed" }],
          runAt: baseTime + 1800,
          verdict: "reject",
          verdictNote: "测试未通过，需要补充边界用例",
          decidedAt: baseTime + 2000,
        },
      },
      {
        id: "r1:2",
        index: 2,
        branch: "onebyone/1/2",
        status: "ended",
        resumedFrom: "测试未通过，需要补充边界用例",
        startedAt: baseTime + 3000,
        endedAt: baseTime + 6000,
        log: [
          { seq: 1, role: "agent", text: "[续接] 上轮被打回：测试未通过，需要补充边界用例", at: baseTime + 3500 },
          { seq: 2, role: "tool", text: "git checkout -b onebyone/1/2", at: baseTime + 4000 },
          { seq: 3, role: "agent", text: "补充边界测试用例", at: baseTime + 5000 },
          { seq: 4, role: "agent", text: "自检完成，改动已提交", at: baseTime + 5500 },
        ],
        changes: { files: [{ path: "src/feature.js", additions: 8, deletions: 2 }, { path: "tests/feature.test.js", additions: 25, deletions: 0 }], additions: 33, deletions: 2 },
        acceptance: {
          phase: "awaiting",
          unconfigured: false,
          results: [{ command: "npm test", exitCode: 0, tail: "42 tests passed" }],
          runAt: baseTime + 5800,
          verdict: "pass",
          verdictNote: "",
          decidedAt: baseTime + 6000,
        },
      },
    ],
    summary: {
      body: "共 2 轮。第 1 轮在 onebyone/1/1 上实施，因「测试未通过，需要补充边界用例」被打回。第 2 轮在 onebyone/1/2 上实施。最终按验收标准确认通过，改动保留在轮次分支，等待人工合并。",
    },
    createdAt: baseTime,
    releasedAt: baseTime + 500,
    archivedAt: baseTime + 6500,
  }];
};

FH.buildSeedState = (now = Date.now) => {
  return {
    domain: {
      queue: [],
      current: null,
      archived: FH._buildSeedArchived(now),
      projects: [
        { id: "proj-web", name: "示例 Web", root: "C:/project/freeHands", git: true, checks: ["npm run lint", "npm test"], worktrees: ["main", "wt-login"] },
        { id: "proj-none", name: "无检查项目", root: "C:/project/freeHands", git: true, checks: [], worktrees: [] },
        { id: "proj-fragile", name: "易碎库", root: "C:/project/freeHands", git: true, checks: ["npm test"], worktrees: [] },
      ],
      nextSeq: 2,
    },
    ui: { selectedStage: "requirements", listOpen: false, listTab: "queue", openHistoryId: null, editingQueueId: null, addProjectOpen: false, addProjectMessage: null, directoryBrowser: { open: false, currentPath: "", parentPath: null, entries: [], loading: false, error: null, selectedPath: null } },
    version: 0,
    streamVersion: 0,
  };
};

FH.createStore = (seed, { now = () => Date.now() } = {}) => {
  let state = seed;
  let onEffects = null;
  const subscribers = new Set();
  const streamSinks = new Set();

  const notify = () => { for (const fn of subscribers) fn(state); };
  const notifySinks = (roundId, entries) => { for (const fn of streamSinks) fn(roundId, entries); };

  const commit = (action) => {
    const effects = FH._reduceDomain(state.domain, action, now);
    state = { ...state, version: state.version + 1 };
    // Reducer-appended lines (intervention, synthetic abort) must reach the
    // mounted stream the same way port lines do, or the log and the DOM diverge.
    if (action.type === "flow/intervene" && state.domain.current && state.domain.current.stage === "implementation") {
      const round = FH._lastRound(state.domain.current);
      notifySinks(round.id, [round.log[round.log.length - 1]]);
    }
    notify();
    if (effects.length > 0 && onEffects) onEffects(effects);
    return effects;
  };

  const store = {
    getState: () => state,
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    addStreamSink(fn) { streamSinks.add(fn); return () => streamSinks.delete(fn); },
    setOnEffects(fn) { onEffects = fn; },

    dispatch(action) {
      if (action.type.startsWith("ui/")) {
        state = { ...state, ui: FH._reduceUi(state.ui, action), version: state.version + 1 };
        notify();
        return;
      }
      commit(action);
    },

    // Async completions may lose their race against abort/archive. Dropping a
    // stale completion is the designed behavior; throwing would punish a
    // legitimate world-change.
    dispatchAsync(action) {
      try {
        commit(action);
      } catch (err) {
        void err;
      }
    },

    appendStreamLines(roundId, lines) {
      const req = state.domain.current;
      if (!req || req.stage === null) return;
      const round = FH._lastRound(req);
      if (!round || round.id !== roundId) return;
      const at = now();
      const entries = lines.map((line, i) => ({ seq: round.log.length + 1 + i, role: line.role, text: line.text, at }));
      round.log.push(...entries);
      state = { ...state, streamVersion: state.streamVersion + 1 };
      notifySinks(roundId, entries);
    },
  };
  return store;
};

FH._reduceUi = (ui, action) => {
  switch (action.type) {
    case "ui/selectStage": return { ...ui, selectedStage: action.stage, openHistoryId: null };
    case "ui/openList": return { ...ui, listOpen: true, editingQueueId: null };
    case "ui/closeList": return { ...ui, listOpen: false, openHistoryId: null };
    case "ui/setListTab": return { ...ui, listTab: action.tab, openHistoryId: null };
    case "ui/openHistory": return { ...ui, openHistoryId: action.id };
    case "ui/editQueue": return { ...ui, editingQueueId: action.id };
    case "ui/addProjectOpen": return { ...ui, addProjectOpen: action.open, addProjectMessage: null };
    case "ui/addProjectResult": return { ...ui, addProjectMessage: action.message };
    case "ui/openDirectoryBrowser": return { ...ui, directoryBrowser: { ...ui.directoryBrowser, open: true, currentPath: action.path || "", entries: [], loading: true, error: null, selectedPath: null } };
    case "ui/closeDirectoryBrowser": return { ...ui, directoryBrowser: { ...ui.directoryBrowser, open: false, currentPath: "", entries: [], loading: false, error: null, selectedPath: null } };
    case "ui/directoryListReceived": return { ...ui, directoryBrowser: { ...ui.directoryBrowser, currentPath: action.path, parentPath: action.parentPath, entries: action.entries, loading: false, error: null } };
    case "ui/directoryListFailed": return { ...ui, directoryBrowser: { ...ui.directoryBrowser, loading: false, error: action.error } };
    case "ui/selectDirectory": return { ...ui, directoryBrowser: { ...ui.directoryBrowser, selectedPath: action.path } };
    default: throw new Error(`unknown ui action ${action.type}`);
  }
};
