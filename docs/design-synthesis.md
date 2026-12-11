# freeHands frontend MVP — arena synthesis note

## Candidates

- Candidate A: `candidate-1\design-package.md` (parent-authored after two runner-seat dropouts).
- Candidate B: `candidate-2\design-package.md` (runner-produced).
- Candidate C: dropped. Two `poteto-agent` runner seats and their retries produced no output
  (empty task results, no file). Noted per arena Phase B. The cross-judge seat also dropped
  (empty result); Phase C was executed by the parent instead, recorded here.

## Scoring (parent, cross-judge seat vacant)

Rubric R1 state-machine fidelity, R2 seam quality, R3 reader load, R4 e2e drivability,
R5 zero-dep file://, R6 scope fit. Scores A vs B:

- R1: A 4, B 5. B's composite-stage transition table plus explicit rejected-transition list and
  `dispatchAsync` stale-drop is the more complete formalization; A derives acceptance sub-states
  from data fields, which is elegant but leaves the phase reading implicit.
- R2: A 4, B 5. B separates port interfaces (`ports.js`) from mocks (`mocks.js`) and shapes the
  stream append channel after the SSE pattern the real backend will occupy.
- R3: A 5, B 4. A's four-file map and two-hop call chains beat B's seventeen-file map.
- R4: A 5, B 5. Equivalent testid inventories and deterministic waits.
- R5: A 5, B 5.
- R6: A 4, B 5. B's package is more prescriptive for an implementer (effect list, staleness
  semantics, seeded history).

Totals: A 27, B 29. **Base: B.**

## Grafts (from A)

1. Module-map consolidation. B's 17 page files collapse to 7: `types.js` (JSDoc only),
   `store.js` (TRANSITIONS table + store + pump + selectors, merged from machine.js/store.js),
   `ports.js` (port contracts + mocks, merged from ports.js/mocks.js), `views.js` (DOM helpers,
   shell, dots, top bar, list overlay, history detail, create form), `panels.js` (the 4 stage
   panels + stream sink), `app.js` (boot, seed, effect runner), plus `index.html`/`styles.css`.
   Load order still equals layer order. Dropped: `util.js` (into views.js), `effects.js` (into
   app.js), `seed.js` (into app.js), the per-panel view files.
2. Reminder that acceptance sub-states could be derived rather than stored — evaluated, REJECTED:
   B's stored `Acceptance.phase` is explicit and reads clearly in the table.

## Rejections (from A)

- View state outside the store: B's disjoint ui-slice reducer gives the same F1 guarantee with a
  more conventional shape.
- One requirements array + `location` field: B's three buckets encode the 队列/当前/历史 tabs
  structurally and make duplicate membership unrepresentable.
- Dirty-check region rendering: B's full re-render plus the single append-only stream channel
  already covers the one high-frequency surface.
- `flowToken` staleness: B's per-roundId/per-reqId staleness matching is finer-grained.

## Decisions on open questions (operator defaults, reported)

- Deleting a queued or gated requirement is hard removal with no archive record. The Readme opens
  edit/delete only for 排队 and 需求 stages and defines 已中止 for the flow path, which a deleted
  requirement never entered. An operator can override by asking for delete-to-archive.
- Abort applies to the current (in-flight) requirement only; removing a queued requirement is
  delete, not abort.
- The 需求 dot's 已完成 marker means "the requirement left the 需求 stage" (released).
- Three seed projects: checks-pass, no-checks (未配置检查), checks-fail (story 34 demonstrable).
- One pre-archived two-round requirement is seeded so F6 history works before any reject is driven.

## Red-flag screen of the synthesized shape

Shallow module: none (store hides the machine; ports hide the mocks). Information leakage: the
`data-testid` vocabulary is the sanctioned contract surface between views and e2e. Pass-through:
none. Split ownership: the stream sink writes DOM directly while `round.log` stays truth; the two
converge because the sink writes exactly what the log records (documented exception). Importable
internals: classic scripts share one namespace; enforced by convention only — accepted limitation
of the no-build constraint. Hand-synced list: the testid inventory can drift from the DOM, but the
e2e asserts through testids, so drift fails the suite.

## Implementation contract (what the code must satisfy)

Base design = candidate B's package, with the consolidated module map above. Canonical pieces it
defines and that carry into implementation unchanged: the composite-stage transition table, the
unified park-at-需求 rule with `release` as the single gate (story 8 revised), in-reducer `pump`
for archive-then-advance atomicity,
`dispatchAsync` stale-drop, the append-only stream channel, the testid inventory, the seeded data,
`?speed=` fast mode, the MockImplementer scripted-step shape with the `resumeNote` first line.
