# freeHands frontend MVP, candidate 2 design package

Candidate 2 of 3 in the architect arena. Zero-dependency, zero-build, `file://`-openable frontend MVP for the 需求 → 实施 → 验收 → 总结 flow, with a scripted mock agent and a scripted check runner standing in for the real backend.

## Problem

freeHands is a single-user local site that walks one requirement at a time through 需求 → 实施 → 验收 → 总结, driven by a global FIFO queue, with AI-agent implementation rounds on per-round git branches and human verdicts at acceptance. The MVP is frontend-only: every server concern (agent, checks, webhook, scheduler, persistence) becomes an in-browser mock behind a port, while the flow rules themselves must hold exactly (hard constraint 8).

Three constraints make the shape non-obvious.

1. The page must open directly over `file://`, so ES modules are out. Classic ordered `<script>` files or one inline script are the only organization options, and the code must still be navigable by agents and humans.
2. The state machine is strict and small (at most one in-flight requirement, reject is the only backward move, archive is terminal, browsing never mutates stage). A design that leaves these rules as prose checks invites the next contributor to break them one accidental `if` at a time.
3. The e2e harness is a bare CDP script with no framework. The UI must expose a stable, English-named `data-testid` surface and a deterministic speed control, or the flows F1-F8 cannot be asserted reliably.

Grounding artifacts: the brief at `brief.md` (MVP scope F1-F8, hard constraints 1-8) and the source spec `Readme.txt` (user stories 1-46, state machine section, data model section). Stories cited below refer to that file.

## Usage (caller's view)

### Quickstart

```
freeHands MVP
- Open index.html directly in Edge or Chrome over file://, or run `node server.js` and open http://localhost:8123.
- URL param ?speed=<n> divides every mock delay; the e2e harness uses ?speed=200 (fast mode).
- Left sidebar: 4 dots switch the stage panel you are VIEWING. They never change the requirement's stage.
- Top bar 需求列表 opens 队列 / 当前 / 历史 tabs; history entries open a read-only full record.
- 模拟外部触发 stands in for the webhook; both it and manual creation produce a requirement that stops at 需求 awaiting 放行 (unified paths, story 8 revised).
- No persistence. Reload resets everything. No login.
```

### Call site 1: boot wiring (js/app.js)

The whole app is assembled in one place. This is the only file that knows both the store and the mocks.

```js
// js/app.js
const speed = Number(new URLSearchParams(location.search).get("speed") ?? 1);
const store = createStore({ domain: seedDomain(), ui: initialUi() });
const implementer = new MockImplementer({ speed });      // scripted step engine
const checkRunner = new MockCheckRunner();                // preset results per project
const effects = createEffectRunner({ store, implementer, checkRunner });

store.subscribe(() => renderShell(document.getElementById("app"), store.getState()));
effects.attach();   // effect descriptors from the reducer get executed here
renderShell();      // first paint without a dispatch
```

### Call site 2: a panel reads state and dispatches (js/views/panel-implementation.js)

Panels are pure functions of state plus one dispatch call per user intent. The intervention box is an uncontrolled input; typing never dispatches, so timer-driven updates never wipe it.

```js
// js/views/panel-implementation.js
function renderImplementationPanel(root, state) {
  const req = state.domain.current;
  const round = req.rounds[req.rounds.length - 1];
  root.replaceChildren(
    h("div", { "data-testid": "panel-implementation" }, [
      h("pre", { "data-testid": "stream" }, round.log.map(fmtLogLine)),  // rebuilt from the log
      h("input", { "data-testid": "intervene-input" }),                  // uncontrolled
      h("button", { "data-testid": "intervene-send", onclick: send }),
      h("button", { "data-testid": "abort", onclick: abort }),
      round.changeSummary ? renderChangeSummary(round) : null,
    ]),
  );
}

function send() {
  const text = qs("[data-testid=intervene-input]").value.trim();
  if (!text) return;
  store.dispatch({ type: "flow/intervene", text });  // machine guard: round running
}
```

The agent's own output never goes through `dispatch`. It flows `handle.onOutput` → `store.appendStreamLines(roundId, lines)`, which appends to `round.log` and directly appends to the mounted `<pre>` (the stream sink). One dispatch per user intent, one append per agent line.

### Call site 3: the effect runner is the mock seam (js/effects.js)

Effects are declarative descriptors emitted by the reducer. This module is the only place that translates them into port calls and dispatches the completions back.

```js
// js/effects.js
function runEffect(effect, ctx) {
  switch (effect.type) {
    case "startRound": {
      const { roundId, projectId, branch, resumeNote } = effect;
      const { handle, started } = ctx.implementer.startRound({ roundId, projectId, branch, resumeNote, speed: ctx.speed });
      handle.onOutput((line) => ctx.store.appendStreamLines(roundId, [line]));
      handle.onEnded((changeSummary) => ctx.store.dispatchAsync({ type: "flow/roundEnded", roundId, changeSummary }));
      started.then(() => ctx.store.dispatchAsync({ type: "flow/roundStarted", roundId }));
      ctx.currentHandles.set(roundId, handle);
      return;
    }
    case "runChecks": {
      const project = findProject(effect.projectId);
      if (project.checkCommands.length === 0) {
        ctx.store.dispatchAsync({ type: "flow/checksFinished", roundId: effect.roundId, unconfigured: true, results: null });
        return;
      }
      ctx.checkRunner.run({ projectId: effect.projectId, branch: effect.branch })
        .then((results) => ctx.store.dispatchAsync({ type: "flow/checksFinished", roundId: effect.roundId, unconfigured: false, results }));
      return;
    }
    case "writeSummary":
      ctx.implementer.writeSummary(projectSnapshot(effect.reqId))
        .then((body) => ctx.store.dispatchAsync({ type: "flow/summaryWritten", reqId: effect.reqId, body }));
      return;
    case "abortRound":
      ctx.currentHandles.get(effect.roundId)?.abort();
      ctx.currentHandles.delete(effect.roundId);
      return;
  }
}
```

### Call site 4: the e2e harness as an external caller (e2e/flows.mjs)

The harness is not a code-level caller. It consumes only the URL, the speed param, and the testid surface, which is exactly what a real backend swap would preserve.

```js
// e2e/flows.mjs, flow F3 (gated path)
await evaluate("FH.externalTrigger({ title, body, criteria, projectId, sourceNote })");
await assertVisible("panel-requirements");
await editFields();                              // project + worktree via selects; content goes into the template fields
await click("req-release");
await waitFor("stream");                       // round 1 running
await click("verdict-reject");                 // no reason typed
await assertText("reject-reason-error", "打回必须写原因");   // F5 lives here too
await type("reject-reason-input", "登录页没有校验空密码");
await click("verdict-reject");
await assertText("round-branch", "onebyone/2/2");   // new round opened
```

## Shape

### The four structural decisions

1. **State ownership: one store, two slices, two reducers, disjoint action namespaces.** `state.domain` (queue / current slot / archived / projects) is reduced only by `reduceDomain` over `flow/*` actions. `state.ui` (selected dot, list tab, open overlays, create form) is reduced only by `reduceUi` over `ui/*` actions. `dispatch({type: "ui/selectStage"})` literally never reaches `reduceDomain`, because `reduceUi` receives only the ui slice. F1 ("clicking a dot never mutates the stage") is therefore unrepresentable as a bug, not just tested for (model-the-domain, encode-lessons-in-structure).
2. **The machine is a literal data table, interpreted by the store.** `machine.js` exports `TRANSITIONS`, keyed by composite stage string (`"implementation:running"`), mapping action type to `{guard, to, effects}`. The reducer is a thin interpreter: look up `(from, action)`, evaluate guard, apply effects, or throw on an illegal user dispatch. The table in this document and the table in the code are the same artifact; they cannot drift. Async completions use `dispatchAsync`, which drops stale completions silently instead of throwing (see Effects).
3. **Render strategy: full re-render of the visible region on every dispatch, plus one sanctioned append-only channel.** Panels are pure functions that rebuild their subtree. No diffing, no dirty regions. The single exception is the stream sink: agent log lines are append-only domain data (实施记录 is append-only by Readme law), so their DOM update is an append, bypassing re-render. Anything that re-renders the implementation panel rebuilds the `<pre>` from `round.log`, which stays the single source of truth. This two-channel shape (dispatch for structural state, append sink for the event stream) is deliberately the shape the real SSE backend will plug into.
4. **Code organization: ordered classic scripts over one `FH` namespace, load order equals layer order.** Each file attaches to `window.FH` and the boot sequence asserts the namespace members it needs exist. A `types.js` file carries only JSDoc and loads first, so the contract is visible before any behavior. Not one inline file: a ~2000-line single script is hostile to agent navigation, and classic scripts give the same zero-build property with explicit layer boundaries.

### Data structures first

The Readme's access patterns decide the shape.

- "队列中有哪些 / 当前是哪条 / 历史归档了哪些" (story 9) and the 队列/当前/历史 tabs: the domain state is **three buckets, not one array**. `queue` is an ordered array, `current` is a single nullable slot, `archived` is an append-only array. The list tabs and the buckets are the same shape.
- "同一时刻只有一个需求" (hard constraint 8): encoded as the **shape of `current`**, a single slot. No checked invariant, no possible second in-flight requirement.
- "归档是终态、不能重新放行" (story 43): encoded as **no action targeting the archived bucket**. Members of `archived` are never re-entered by any transition; the table has no row leaving `archived`.
- "完整只读地看到它每一轮" (story 11): encoded as **append-only `rounds` and `round.log`**. Nothing in the machine ever rewrites a closed round; the history view is a projection, not a copy.
- Requirement numbering with a separate internal id (constraint 8): `id` is an opaque string, `seq` is the display number. Both come from one counter; testids use `seq` only.

Derived, never stored (single source of truth per invariant): dot progress markers, summary structured fields (round count, total duration, verdict, check results), queue-overview counts. These are selectors over immutable history.

### Module map (load order is the layer order)

All page files are classic scripts attaching to `FH`, loaded by `index.html` in this order.

| # | File | Responsibility |
|---|------|----------------|
| 1 | `index.html` | Shell markup, `<script>` tags in this exact order, `<div id=app>`. Parses nothing. |
| 2 | `js/types.js` | JSDoc typedefs only, no runtime code. The contract every other file reads first. |
| 3 | `js/util.js` | `h(tag, attrs, children)` DOM builder, `qs`, `fmtDuration`, `uid`. No state. |
| 4 | `js/machine.js` | `TRANSITIONS` table (data), `enterFlow` rule, guard helpers, effect descriptor definitions. Pure. |
| 5 | `js/store.js` | `createStore`: state, `dispatch` (user, throws on illegal), `dispatchAsync` (completions, drops stale), `appendStreamLines`, `addStreamSink`/`removeStreamSink`, `subscribe`. Contains `reduceDomain` (machine interpreter + content actions) and `reduceUi`. |
| 6 | `js/ports.js` | `ImplementerPort`, `CheckRunnerPort` interfaces. JSDoc + `not implemented` bodies only. No mock logic. |
| 7 | `js/mocks.js` | `MockImplementer` (scripted step engine, speed divisor, intervention checkpoint, change summary), `MockCheckRunner` (preset per project). The only file a real backend replaces. |
| 8 | (in `js/store.js`) | One pre-archived two-round seed requirement (projectId null) so history (F6) is demonstrable without driving a reject first. No demo projects: the domain starts with an empty project registry and real projects hydrate from the server. |
| 9 | `js/effects.js` | `createEffectRunner`. Translates effect descriptors into port calls, wires port callbacks back into the store. Owns the live handle registry for abort. |
| 10 | `js/views/shell.js` | Layout, horizontal stepper band (brand lockup with the stage badge as its second line, 4 numbered steps with markers), left-edge floating handle holding 需求列表 and 新建需求, delegates to the active panel. |
| 11 | `js/views/panel-requirements.js` | 需求 stage: meta toolbar (source, project select, worktree select when the project has worktrees), template area as the content, 放行 (every source parks here). |
| 12 | `js/views/panel-implementation.js` | 实施 stage: stream, intervention box, abort, change summary. Registers the stream sink on mount. |
| 13 | `js/views/panel-acceptance.js` | 验收 stage: criteria, check results or 未配置检查, re-run, verdicts, reject-reason error. |
| 14 | `js/views/panel-summary.js` | 总结 stage: agent body, derived structured fields, 归档 button. |
| 15 | `js/views/list.js` | Top-bar overlay: 队列/当前/历史 tabs, queue edit/delete, read-only history detail across rounds. |
| 16 | `server.mjs` (repo root) | Zero-dependency Node server: static hosting with the serve.json route semantics plus the project API - `GET /api/projects` returns the persisted registry, `POST /api/projects` validates the directory, probes `git rev-parse --is-inside-work-tree` and `git worktree list --porcelain` (labels are path basenames), and persists to `data/projects.json`. |
| 16 | `js/views/create.js` | Create form (title, body, criteria, project select) and the 模拟外部触发 button. |
| 17 | `js/app.js` | Bootstrap: parse `?speed=`, seed, build store, build mocks, attach effects, first render. The only file knowing everything. |
| 18 | `e2e/cdp.mjs` | Zero-dependency CDP client: launch Edge/Chrome with `--remote-debugging-port`, connect over `fetch` + `WebSocket` (Node 24 globals), `click(testid)`, `type(testid, text)`, `waitFor(testid, text?)`, `textOf(testid)`, `assertVisible(testid)`. |
| 19 | `e2e/flows.mjs` | F1-F8 as named async functions with assertions, one runner that prints per-flow pass/fail and exits nonzero on failure. |
| 20 | `server.js` | Optional convenience: zero-dependency static server (node builtins only). The app must work without it. |

Call chains stay flat by rule: view → dispatch → reducer, and view → state, never view → view. Answering "what changes the stage?" takes two files (machine.js, store.js) (minimize-reader-load, laziness-protocol).

### Core data types (js/types.js)

```js
/** In-flow positions. `archived` is not a Stage; it is a bucket plus a verdict. */
/** @typedef {"queued"|"requirements"|"implementation"|"acceptance"|"summary"} Stage */

/** @typedef {"manual"|"trigger"|"scheduled"} Origin */

/** @typedef {"completed"|"aborted"} ArchiveVerdict */

/**
 * @typedef {Object} LogEntry
 * @property {number} seq                    // 1-based within the round, assigned on append
 * @property {"agent"|"tool"|"human"} role   // 干预消息 lands as "human" (story 25)
 * @property {string} text
 * @property {number} at                     // epoch ms
 */

/** @typedef {{path: string, additions: number, deletions: number}} FileStat */

/** @typedef {{files: FileStat[], additions: number, deletions: number}} ChangeSummary */

/** @typedef {{command: string, exitCode: number, outputTail: string, at: number}} CheckResult */

/**
 * @typedef {Object} Acceptance
 * @property {"checking"|"awaiting"} phase
 * @property {boolean} unconfigured          // true when the project has no check commands (story 30)
 * @property {CheckResult[]|null} results    // null while checking or unconfigured
 * @property {number|null} runAt
 * @property {"pass"|"reject"|null} verdict
 * @property {string} opinion                // pass: optional note; reject: required reason
 * @property {number|null} decidedAt
 */

/**
 * One implementation round. Closed rounds are immutable.
 * @typedef {Object} Round
 * @property {string} id                     // "r3:2" (requirement 3, round 2); staleness token
 * @property {number} index                  // 1-based within the requirement
 * @property {string} branch                 // `onebyone/<seq>/<index>` (constraint: naming fixed)
 * @property {"pending"|"running"|"ended"} status
 * @property {string|null} resumedFrom       // null for round 1; else the reject reason that opened it
 * @property {LogEntry[]} log                // append-only
 * @property {ChangeSummary|null} changeSummary
 * @property {Acceptance|null} acceptance
 * @property {number} startedAt
 * @property {number|null} endedAt
 */

/**
 * @typedef {Object} Summary
 * @property {string|null} body              // agent-written; null while drafting
 * // Structured fields (round count, duration, verdict, checks) are DERIVED at render
 * // time by deriveSummaryFields(); never stored, so they cannot drift (story 40).
 */

/**
 * @typedef {Object} Requirement
 * @property {string} id                     // internal opaque id
 * @property {number} seq                    // display number, increments globally, never reused
 * @property {string} title
 * @property {string} body
 * @property {string} acceptanceCriteria
 * @property {Origin} origin                 // every origin parks at 需求; release is the one gate (story 8 revised)
 * @property {string} source                 // "" for manual; payload digest or schedule id otherwise
 * @property {string} projectId
 * @property {Stage|null} stage              // null iff the requirement sits in the archived bucket
 * @property {Round[]} rounds                // append-only
 * @property {Summary|null} summary
 * @property {number} createdAt
 * @property {number|null} releasedAt
 * @property {number|null} archivedAt
 */

/** @typedef {{id: string, name: string, path: string, checkCommands: string[], mainBranch: string}} Project */

/**
 * @typedef {Object} DomainState
 * @property {Requirement[]} queue           // FIFO; queue[0] is next
 * @property {Requirement|null} current      // the single in-flight requirement
 * @property {Requirement[]} archived        // append-only, ordered by archivedAt
 * @property {Project[]} projects
 * @property {number} nextSeq
 */

/** @typedef {"requirements"|"implementation"|"acceptance"|"summary"} ViewedStage */

/**
 * @typedef {Object} UiState
 * @property {ViewedStage} selectedStage     // which dot is lit; never the requirement's stage
 * @property {boolean} listOpen
 * @property {"queue"|"current"|"history"} listTab
 * @property {string|null} openHistoryId     // seq of the history entry open read-only, else null
 * @property {string|null} editingQueueId    // queue row in edit mode, else null
 */

/** @typedef {{domain: DomainState, ui: UiState}} AppState */

/**
 * Effect descriptors. Pure data emitted by reducers, executed by js/effects.js.
 * @typedef {{type: "startRound", roundId: string, projectId: string, branch: string, resumeNote: string|null}
 *         | {type: "runChecks", roundId: string, projectId: string, branch: string}
 *         | {type: "writeSummary", reqId: string}
 *         | {type: "abortRound", roundId: string}} Effect
 */

/**
 * Scripted mock step (js/mocks.js).
 * @typedef {{say: string, delayMs: number}
 *         | {tool: string, delayMs: number}
 *         | {awaitIntervention: true, timeoutMs: number}
 *         | {finish: ChangeSummary}} MockStep
 */
```

### State machine: the transition table

Composite stage keys name sub-states. "current" below means `state.domain.current`. `pump` is an in-reducer pure step (no async): while `current` is null and `queue` is non-empty, shift the head and apply `enterFlow`, which may append further effects to the same dispatch. That makes archive-then-advance atomic in one dispatch and one render.

`FH._pump(domain)` is the single source of truth for "a requirement becomes current":

```
stage = "requirements"      (every origin waits for 放行, stories 6-7 and 8 revised)
```

| From state | Action | Guard | To state | Effects |
|---|---|---|---|---|
| (slot empty) | `flow/create` | fields valid | member of `queue`, then `pump` | via pump |
| (slot empty) | `flow/simulateExternal` | - | member of `queue`, then `pump` | via pump |
| (slot empty, pump) | `pump` | queue non-empty | head becomes current via `enterFlow` | `startRound` iff manual |
| `queued` | `flow/editReq` | - | `queued` (content updated) | - |
| `queued` | `flow/deleteReq` | - | removed | - |
| `requirements` | `flow/release` | `origin !== "manual"` | `implementation:pending`, `releasedAt=now` | `startRound` |
| `requirements` | `flow/editReq` | - | `requirements` (content updated) | - |
| `requirements` | `flow/deleteReq` | - | removed, slot freed | `pump` |
| `requirements` | `flow/abort` | - | `archived(aborted)` | `pump` |
| `implementation:pending` | `flow/roundStarted` | `roundId` matches | `implementation:running` | - |
| `implementation:pending` | `flow/abort` | - | `archived(aborted)`, round ends | `abortRound`, `pump` |
| `implementation:running` | `flow/intervene` | `text.trim() !== ""` | `implementation:running` (log + human entry) | - |
| `implementation:running` | `flow/roundEnded` | `roundId` matches | `acceptance:checking`, round closed with summary | `runChecks` (story 29 auto-run) |
| `implementation:running` | `flow/abort` | - | `archived(aborted)`, round closed + synthetic human log line "人工中止" | `abortRound`, `pump` |
| `acceptance:checking` | `flow/checksFinished` | `roundId` matches | `acceptance:awaiting` | - |
| `acceptance:checking` | `flow/abort` | - | `archived(aborted)` | `pump` |
| `acceptance:awaiting` | `flow/verdict {pass}` | - | `summary:drafting`, acceptance closed | `writeSummary` |
| `acceptance:awaiting` | `flow/verdict {reject, reason}` | `reason.trim() !== ""` (story 33) | round 1 closed with reject opinion; new round `implementation:pending`, `resumedFrom=reason` | `startRound(resumeNote=reason)` |
| `acceptance:awaiting` | `flow/rerunChecks` | - | `acceptance:checking` | `runChecks` (story 31) |
| `acceptance:awaiting` | `flow/abort` | - | `archived(aborted)` | `pump` |
| `summary:drafting` | `flow/summaryWritten` | `reqId` matches | `summary:ready` | - |
| `summary:drafting` | `flow/abort` | - | `archived(aborted)` | `pump` |
| `summary:ready` | `flow/archive` | `summary.body !== null` | `archived(completed)`, `archivedAt=now` | `pump` (story 42) |
| `summary:ready` | `flow/abort` | - | `archived(aborted)` | `pump` |
| `archived` | (none) | terminal; no action applies | - | - |

Explicitly rejected transitions (the table has no row, so dispatch throws): release from any state but `requirements`; any backward move other than `verdict reject`; any action against an archived requirement.

Checks that fail do NOT block `verdict pass` (story 34). The guard list contains no check-status condition; the failure is surfaced by the view (`check-failed-warning`) and recorded in the derived summary.

Idempotency and staleness (make-operations-idempotent): every async completion carries the `roundId` or `reqId` it belongs to. `dispatchAsync` runs the same table lookup; if the guard fails because the world moved on (round already closed, requirement archived), the completion is dropped, not thrown. Running the same user action twice cannot happen silently: a second `verdict` or `archive` finds no matching row and throws in the console, which the e2e treats as a defect. `pump` is idempotent by construction: with a full slot it does nothing.

### Ports (the two mock seams)

```js
// js/ports.js: interfaces only. js/mocks.js implements them; a real backend replaces mocks.js.
class ImplementerPort {
  /**
   * Start one implementation round on its own branch.
   * @param {{roundId: string, projectId: string, branch: string,
   *           resumeNote: string|null, speed: number}} spec
   * @returns {{handle: RoundHandle, started: Promise<void>}}
   */
  startRound(spec) { throw new Error("not implemented"); }

  /**
   * Draft the 总结 body for a finished requirement (story 40). One-shot, after verdict pass.
   * @param {Requirement} reqView  // projection with closed rounds + acceptance
   * @returns {Promise<string>}
   */
  writeSummary(reqView) { throw new Error("not implemented"); }
}

/**
 * @typedef {Object} RoundHandle
 * @property {(cb: (line: {role: "agent"|"tool", text: string}) => void) => void} onOutput
 * @property {(cb: (summary: ChangeSummary) => void) => void} onEnded
 * @property {(text: string) => void} send       // releases the awaitIntervention checkpoint
 * @property {() => void} abort                  // stops the script; round ends without a summary
 */
```

MockImplementer is a **scripted step list on a timer**, not a free-running emitter. A script is an ordered `MockStep[]`; each step waits `delayMs / speed`; `{awaitIntervention}` stalls until `send()` or `timeoutMs` elapses; `{finish: summary}` resolves `onEnded`. The mock emits the `resumeNote` as its first output line, so the e2e can assert the reject reason actually reached the agent (story 36). Determinism is why the script wins over a random word generator: F2's assertions need a fixed stream, a fixed summary, and a fixed intervention checkpoint.

```js
// js/ports.js
class CheckRunnerPort {
  /**
   * Run the project's check commands on the round branch, in order.
   * The caller decides the 未配置检查 case BEFORE calling: the port contract
   * requires at least one command (boundary check at the seam, boundary-discipline).
   * @param {{projectId: string, branch: string}} spec
   * @returns {Promise<CheckResult[]>}
   */
  run(spec) { throw new Error("not implemented"); }
}
```

MockCheckRunner returns presets per project id: `proj-mock` (checks pass) and `proj-flaky` (checks fail, exercising the story-34 "pass despite failing check" path). Both ids are fixtures the smoke itself adds through `flow/addProject` with a mock `ProjectApi`; the domain ships no demo projects, and real local-directory projects carry no checks, so their acceptance reaches the unconfigured path (`check-unconfigured`, verdict still possible).

### Derived selectors

Stored nowhere, computed at render.

- `deriveDotMarkers(domain)` → marker per dot. Priority per dot: 被打回 (current round opened by reject, not yet passed) > 进行中 (that stage is current) > 已完成 (stage passed) > 未开始. With no current requirement, all dots read 未开始.
- `deriveSummaryFields(req)` → `{roundCount: req.rounds.length, totalDurationMs: sum of round durations, verdict: last acceptance verdict, checks: last acceptance results}`.
- `deriveStageBadge(domain)` → the top-bar label (当前阶段) the e2e reads for F1.

### Render and update flow

```
user intent ──▶ dispatch(flow/* | ui/*)
                 │
                 ├─ flow/* ─▶ reduceDomain ─▶ TRANSITIONS lookup
                 │                             ├─ guard fails (user action) ─▶ throw
                 │                             ├─ new domain state + Effect[]
                 │                             └─ pump (pure, may add startRound effects)
                 ├─ ui/*  ─▶ reduceUi (cannot see domain state)
                 └─ effects runner executes Effect[] against ports
                        └─ port completions ─▶ dispatchAsync ─▶ same table, stale guard ─▶ drop

every state change ─▶ subscribers ─▶ renderShell(getState())
  ├─ dots + markers from deriveDotMarkers
  ├─ top bar: stage badge + 需求列表 entry
  ├─ exactly one active panel (by ui.selectedStage), rebuilt wholesale
  └─ overlays: list (queue/current/history), history detail, create form

agent output line ─▶ handle.onOutput ─▶ store.appendStreamLines(roundId, lines)
  ├─ append LogEntry to round.log (append-only, assigned seq)
  └─ notify stream sinks: the mounted implementation panel appends to <pre> + autoscroll;
     if unmounted (user is viewing another dot), DOM append is skipped, log still truth
```

Invariants held by this flow: `round.log` is the single source of truth for stream text; the sink is an append fast-path, and any dispatch-driven rebuild projects the log, so the two channels converge. Inputs are uncontrolled and typing dispatches nothing, so a re-render mid-typing cannot occur; the intervention box only ever changes on send.

### data-testid inventory

Naming: English, dot/panel names match stage keys, dynamic ids embed `seq`. Actions use the verb the Readme names, in English.

| Region | testid | Element / note |
|---|---|---|
| Sidebar | `dot-requirements`, `dot-implementation`, `dot-acceptance`, `dot-summary` | the 4 dots (stories 1-3) |
| Sidebar | `dot-<stage>-marker` | progress marker span inside each dot (story 4) |
| Top bar | `stage-badge` | current requirement's actual stage label (F1 observability) |
| Header band + left handle | `list-open`, `create-new`, `stage-badge`, `list-panel` | the band keeps brand lockup (second line is the `stage-badge` chip) and the 4-step stepper (`dot-*`, `dot-*-marker` testids kept from the dot era); `list-open` (需求列表 soft pill) and `create-new` (新建需求 primary) sit in a fixed handle on the left edge, vertically centered; `list-panel` is the overlay root |
| List | `tab-queue`, `tab-current`, `tab-history` | the 3 tabs (story 9) |
| List | `queue-item-<seq>`, `queue-edit-<seq>`, `queue-delete-<seq>` | queued rows, edit/delete (story 10, F8) |
| List | `history-item-<seq>` | history rows (F6) |
| List | `history-detail`, `history-detail-round-<n>`, `history-detail-close` | read-only full record incl. per-round log, checks, opinions, summary |
| Create | `create-new` | direct manual creation, no dialog; lands parked at 需求 with title 未命名需求 |
| Interface | `FH.externalTrigger(payload)` | webhook stand-in; payload {title, body, criteria, projectId, sourceNote}, projectId defaults to the first project (F3/F5/F9) |
| 需求 panel | `panel-requirements`, `req-source`, `req-project`, `req-worktree` | meta toolbar (story 5): `req-project` is an editable select at 需求 (persists via flow/editReq on change, read-only span elsewhere); `req-worktree` renders only when the project's `worktrees` list is non-empty - the stand-in for `git worktree list` until the backend lands. Title/body/criteria live on as read-only projections and queue-edit fields, not in this form |
| 需求 panel | `prompt-template`, `tpl-field-<KEY>`, `prompt-preview`, `prompt-copy` | pre-implementation template area (F9) |
| 添加项目 | `req-project` (`__add__` option), `proj-add-path`, `proj-add-submit`, `proj-add-cancel`, `proj-add-message`, `proj-nongit-badge` | inline add form under the meta toolbar; the path input is uncontrolled (module draft) so keystrokes survive the full-shell rerender; errors surface as `proj-add-message` (F10) |
| 需求 panel | `req-release` | the single handover gate; every source parks here first (story 8 revised) |
| 实施 panel | `panel-implementation`, `stream` | output stream `<pre>` (story 23) |
| 实施 panel | `intervene-input`, `intervene-send` | intervention (stories 24-25) |
| 实施 panel | `abort`, `change-summary`, `round-branch` | abort, files+diff stats, branch name (stories 26, 38, 21-22) |
| 验收 panel | `panel-acceptance`, `acceptance-criteria` | criteria display (story 28) |
| 验收 panel | `check-results`, `check-rerun`, `check-unconfigured`, `check-failed-warning` | results area, re-run, 未配置检查, failure flag (stories 29-31, 34) |
| 验收 panel | `verdict-area`, `verdict-pass`, `verdict-reject`, `reject-reason-input`, `reject-reason-error` | verdicts + reason validation (stories 32-33, F5) |
| 总结 panel | `panel-summary`, `summary-body`, `summary-rounds`, `summary-duration`, `summary-verdict`, `summary-checks`, `archive` | agent body + derived fields + terminal archive (stories 40-41) |

The harness asserts only through this list, never through internals.

### E2E flow list mapped to user stories

| Flow | Steps (harness view) | Stories |
|---|---|---|
| F1 | click each dot; assert the matching `panel-*` appears, `stage-badge` and markers unchanged | 1-4 |
| F2 | (http face only) harness builds a real temp git repo with a linked worktree → `create-new` → census assertions (no create overlay, no legacy title/body/criteria fields) → add the repo through ➕ → poll registry → auto-select asserted → `req-worktree` options are the full normalized paths → pick worktree → template switch must not lose it → `req-release` → stream → intervention → 验收 shows `check-unconfigured` (fresh project has no checks) → `verdict-pass` → summary → archive → queued req promotes and releases on `onebyone/3/1` | 8 revised, 23-26, 29, 30, 32, 40-43 |
| F3 | `FH.externalTrigger(payload)` → waits at 需求 → edit → `req-release` → round 1 → `verdict-reject` without reason blocked (`reject-reason-error`) → with reason → `round-branch` = `onebyone/<seq>/2`, resume line contains reason → pass → summary → archive → history shows both rounds | 6, 7, 21-22, 33, 35-36 |
| F4 | during 实施 `stream`, click `abort` → archived 已中止 → queue advances → `history-item` present | 38-39, 42 |
| F5 | `verdict-reject` with empty reason shows `reject-reason-error`, no state change | 33 |
| F6 | open `history-item-1` (seeded 2-round record) → read-only detail shows round logs, acceptance opinions, check results, summary | 11 |
| F7 | (http face) add a plain non-git directory through ➕ → `req-worktree` hidden → release → 验收 shows `check-unconfigured`, `verdict-pass` still allowed, summary marks 未配置检查 | 30, 32 |
| F8 | create second req while flow busy → `queue-edit-<seq>` rename → assert → `queue-delete-<seq>` → gone | 10 |
| F9 | externalTrigger web告警 → 需求 → template census (exactly the six scenario names 理解项目模块/功能实现/重构/bug修复/文档撰写/UI 调整, old skill-named entries gone) → pick 功能实现 → field placeholder attribute present, hint absent from preview → type into field updates preview → copy to clipboard (compare with CRLF normalized: Windows Chromium converts LF at the clipboard write layer) → pick 文档撰写 → fields swap, preview shows the docs body → pick UI 调整 → fields swap, placeholder present, hint absent from preview | 8 |
| F10 | harness builds a real temp git repo (init + commit + linked worktree) → pick ➕ 添加本地目录… → type repo path → 添加 → poll `/api/projects` until persisted (never race the POST) → assert git detected, worktrees are full forward-slash paths, project auto-selected, worktree select lists them → add a plain temp dir → assert git:false, worktree select hidden, 非 git badge visible | 18, 30, 32 |
| F11 | (http face) ➕ → 浏览 opens the directory browser → navigate into a child dir → select → `proj-add-path` carries the chosen path → submit adds the project | 18 |
| F12 | (http face) ➕ → 浏览 → select current directory without descending → `proj-add-path` filled with the current dir → submit adds it | 18 |
| F13 | (http face) add a plain temp-dir project → click its `proj-delete-<id>` button → confirm dialog auto-accepted by the harness → registry no longer lists it | 18 |
| F14 | (http face) directory browser: selecting the current directory directly fills `proj-add-path` with it | 18 |

Harness determinism: all flows run against `?speed=200`; waits are `waitFor(testid, text?)` polling with a timeout backstop, never fixed sleeps (test-behavior-not-implementation posture: assertions read literal DOM text the user would see).

## Tradeoffs accepted

- We accept a wholesale panel rebuild on every dispatch in exchange for having zero diff machinery; the stream sink is the single sanctioned exception, justified by the append-only law of 实施记录 rather than by performance taste.
- We accept three buckets that each hold "requirements" (a requirement exists in exactly one) in exchange for structural invariants: one current slot, terminal archive, tabs that mirror state. Moving a requirement between buckets happens only inside reducer moves, so no duplicate-membership state is representable.
- We accept table-as-data indirection (a lookup where a switch would do) in exchange for the document's transition table and the code being the same artifact, and for illegal transitions failing loudly instead of slipping in as a new default branch.
- We accept one non-reducer mutation path (`appendStreamLines`) in exchange for a typing-safe intervention box and an SSE-shaped seam the real backend can occupy unchanged; the log remains the single source of truth, and the sink writes exactly what the log records.
- We accept a fixed default mock script (no variation, no per-project scripts) in exchange for deterministic e2e assertions; variety is a demo nicety, determinism is a verification requirement.
- We accept `?speed=` as the fast-mode control with no settings UI in exchange for keeping global settings (Readme story 45) out of MVP scope while still giving the harness a deterministic knob.
- We accept derived-everything for markers and summary fields in exchange for never syncing a copy; the cost is recomputing a few selectors per render, trivial at this scale.
- We treat abort of an in-flight round as closing it `ended` with a synthetic human log line "人工中止", not as the Readme's `中断` state, because 中断 belongs to story 37 (process death and 重新实施), which is out of MVP scope; a future reader should not mistake this for a dropped requirement.
- We accept deleting a gated requirement at 需求 stage as plain removal plus queue advance, leaving no archive record, because the requirement never touched implementation; flagged below for the human to confirm.

## Synthesis decision

Left empty for the orchestrator.

## Alternatives considered

- **Single event-sourced log as the only truth, all views folded.** Every action appended as an event; queue, current, and history rebuilt by projection. It lost on interface depth: it exposes an event vocabulary and projection layer to every consumer while delivering the same capability the buckets already give. Append-only rounds plus append-only archived bucket preserve history verbatim without replay machinery, and the one place replay-like semantics matter (archive-then-advance) is already atomic via in-reducer `pump`.
- **Per-panel state with an event bus.** Each panel owns its slice and emits intents. It lost because the machine is global and cross-panel: per-panel state would scatter the transition table across files and make F1 violations representable again, the exact failure the split-reducer design encodes away.
- **Single inline script in index.html.** Same zero-build property, but one ~2000-line file maximizes reader load for agents navigating by file; ordered scripts keep the layer boundary visible in the load order at near-zero cost.
- **Targeted dirty-region rendering (slice version counters, per-panel subscriptions).** It lost because the only genuinely high-frequency update (agent output) is already handled by the append-only sink; dirty regions would add a second update mechanism to reason about for panels that re-render in well under a millisecond.

## Open questions and risks

- Readme line 100 opens edit AND delete for both 排队 and 需求 stages. I designed delete at 需求 stage as hard removal with no archive trace. Should a deleted gated requirement instead archive as 已中止 so the audit trail shows it existed?
- Story 38 says abort works "in any stage". I scoped `flow/abort` to the current requirement only; aborting a queued requirement is expressed as delete. Should queued requirements also archive as 已中止 on removal?
- Is the 需求 dot's 已完成 marker (shown once the requirement is released) the reading you want for story 4, or should 已完成 on that dot mean "acceptance criteria were approved"?
- Seed ships a third project (易碎库, failing checks) so story 34's "pass despite failing check, prominently flagged" is demonstrable. The brief said at least two. Keep three?
- Risk: full re-render rebuilds the 需求 edit form after `flow/editReq` save; if a later round adds per-keystroke validation, the uncontrolled-input discipline must be revisited deliberately, not drifted into.
- Risk: the mock's `awaitIntervention` checkpoint has a real-time timeout; if the e2e is slow to send, the script proceeds and a later send still lands mid-round. Harmless for assertions, but worth knowing the checkpoint is advisory, not a hard barrier.

## Next implementation step

Write `machine.js` with the literal `TRANSITIONS` table and `store.js` as its interpreter, then drive a console-only smoke sequence (create → 需求 → release → roundStarted → roundEnded → checksFinished → verdict pass → summaryWritten → archive → pump) asserting every hop against the table above before any view code exists.
