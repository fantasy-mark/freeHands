// Node smoke for the state machine: drives the full flow loop through the
// public dispatch surface with the mock ports. No DOM, no browser.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const load = (path) => (0, eval)(readFileSync(new URL(path, import.meta.url), "utf8"));
load("../web/js/store.js");
load("../web/js/ports.js");
const FH = globalThis.FH;

const store = FH.createStore(FH.buildSeedState(), { now: () => Date.now() });
// The domain has no demo seeds anymore; the smoke owns its project fixture,
// added through the same flow/addProject seam the UI drives.
const MOCK_PROJECT = { id: "proj-mock", name: "模拟项目", root: "C:/tmp/mock-repo", git: true, checks: ["npm run lint", "npm test"], worktrees: [] };
const FAILING_PROJECT = { id: "proj-flaky", name: "易碎项目", root: "C:/tmp/flaky-repo", git: true, checks: ["npm test"], worktrees: [] };
const mocks = {
  implementer: new FH.MockImplementer({ speed: 500, checkpointMs: 100 }),
  checkRunner: new FH.MockCheckRunner({ speed: 500 }),
  projectApi: { create: async (root) => (root === FAILING_PROJECT.root ? { ...FAILING_PROJECT } : { ...MOCK_PROJECT }) },
};
FH.createEffectRunner(store, mocks);

const D = () => store.getState().domain;
const cur = () => D().current;
const stageOf = (r) => (r ? (r.stage === null ? "archived" : r.stage) : "none");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const waitStage = async (target) => {
  for (let i = 0; i < 400 && stageOf(cur()) !== target; i++) await wait(25);
  assert.equal(stageOf(cur()), target, `stage never reached ${target}`);
};
const waitAcceptanceAwaiting = async () => {
  await waitStage("acceptance");
  // Poll the LAST round: after a reject, rounds[0]'s phase stays "awaiting"
  // from its own acceptance and would let verdictPass fire mid-round-2.
  for (let i = 0; i < 200 && cur().rounds[cur().rounds.length - 1].acceptance.phase !== "awaiting"; i++) await wait(25);
  assert.equal(cur().rounds[cur().rounds.length - 1].acceptance.phase, "awaiting", "checks never finished");
};
const passAndArchive = async () => {
  store.dispatch({ type: "flow/verdictPass" });
  for (let i = 0; i < 200 && (cur() === null || cur().summary === null); i++) await wait(25);
  assert.ok(cur().summary && cur().summary.body.length > 0, "summary body written");
  store.dispatch({ type: "flow/archive" });
  assert.equal(D().current, null, "archived requirement left the slot");
};

// --- Unit 1: create parks at 需求 for both sources; release opens the round ---
// Own project fixture: no demo seeds in the domain anymore.
store.dispatch({ type: "flow/addProject", root: MOCK_PROJECT.root });
for (let i = 0; i < 100 && D().projects.length === 0; i++) await wait(25);
assert.equal(D().projects.length, 1, "mock project added via flow/addProject");
const projId = D().projects[0].id;store.dispatch({ type: "flow/create", payload: { title: "手动需求甲", body: "b", criteria: "c", projectId: projId } });
assert.equal(cur() !== null && cur().source, "manual", "manual requirement became current");
assert.equal(stageOf(cur()), "requirements", "manual parks at 需求 like external");
assert.equal(D().queue.length, 0, "queue drained by pump");
store.dispatch({ type: "flow/release" });
assert.equal(stageOf(cur()), "implementation", "release opened the round");

// --- Unit 2: agent streams lines and ends with a change summary (23, 26) ---
await waitStage("acceptance");
const req = cur();
assert.ok(req.rounds[0].log.length >= 5, `agent streamed lines: ${req.rounds[0].log.length}`);
assert.ok(req.rounds[0].changes && req.rounds[0].changes.additions === 38, "change summary recorded");

// --- Unit 3: checks auto-ran on entering acceptance (story 29) ---
await waitAcceptanceAwaiting();
assert.ok(req.rounds[0].acceptance.results.every((r) => r.exitCode === 0), "mock project checks passed");

// --- Unit 4: reject without reason is blocked by the machine (story 33) ---
assert.throws(() => store.dispatch({ type: "flow/verdictReject", reason: "  " }), "empty reason rejected by guard");
assert.equal(stageOf(cur()), "acceptance", "stage unchanged after blocked reject");

// --- Unit 5: reject with reason opens round 2, round 1 preserved (story 35) ---
store.dispatch({ type: "flow/verdictReject", reason: "缺边界用例" });
assert.equal(stageOf(cur()), "implementation", "reject moved back to implementation");
assert.equal(cur().rounds.length, 2, "new round opened");
assert.equal(cur().rounds[0].acceptance.verdict, "reject", "round 1 verdict kept");
assert.equal(cur().rounds[0].acceptance.verdictNote, "缺边界用例", "round 1 reason kept");
await waitAcceptanceAwaiting();
assert.equal(cur().rounds[1].log[0].text, "[续接] 上轮被打回：缺边界用例", "resume note emitted as first line");

// --- Unit 6: pass, summary, archive, queue auto-advance (32, 40-42) ---
await passAndArchive();
assert.equal(D().archived.length, 2, "seed + this requirement archived");

// --- Unit 7: external trigger waits at 需求 until edited and released (6-7) ---
store.dispatch({
  type: "flow/simulateExternal",
  payload: { title: "监控告警：接口错误率超阈值", body: "来自 webhook 的告警负载，请排查并修复。", criteria: "错误率回到阈值以下，补充回归用例。", projectId: projId, sourceNote: "webhook:monitoring" },
});
assert.equal(stageOf(cur()), "requirements", "external waits for release");
store.dispatch({ type: "flow/editReq", id: cur().id, patch: { title: "外部需求乙（改）", body: "b2", criteria: "c2" } });
assert.equal(cur().title, "外部需求乙（改）", "gated requirement editable");
store.dispatch({ type: "flow/release" });
assert.equal(stageOf(cur()), "implementation", "release opened the round");

// --- Unit 8: intervention lands as 人工 entry in the stream (24-25) ---
store.dispatch({ type: "flow/intervene", text: "先补测试再改实现" });
const log = cur().rounds[0].log;
assert.ok(log.some((e) => e.role === "user" && e.text === "先补测试再改实现"), "intervention recorded as 人工 entry");

// --- Unit 9: browsing never mutates the stage (2-3) ---
const stageBefore = stageOf(cur());
store.dispatch({ type: "ui/selectStage", stage: "summary" });
assert.equal(store.getState().ui.selectedStage, "summary", "view switched");
assert.equal(stageOf(cur()), stageBefore, "stage untouched by viewing");

// --- Unit 10: abort mid-implementation archives and advances the queue (38-39) ---
store.dispatch({ type: "flow/create", payload: { title: "手动需求丙", body: "b", criteria: "c", projectId: projId } });
await wait(50);
store.dispatch({ type: "flow/abort" });
assert.equal(D().archived[D().archived.length - 1].outcome, "aborted", "aborted archived");
assert.equal(stageOf(cur()), "requirements", "queued manual parks at 需求 after slot frees");
assert.equal(cur().title, "手动需求丙", "earliest queued requirement took the slot");
store.dispatch({ type: "flow/release" });
assert.equal(stageOf(cur()), "implementation", "release started 丙's round");

// --- Unit 11: 丙 completes normally ---
await waitAcceptanceAwaiting();
await passAndArchive();

// --- Unit 12: project without checks shows 未配置检查, still passable (30, 34) ---
store.dispatch({ type: "flow/create", payload: { title: "手动需求丁", body: "b", criteria: "c", projectId: "proj-none" } });
store.dispatch({ type: "flow/release" });
await waitAcceptanceAwaiting();
assert.equal(cur().rounds[0].acceptance.unconfigured, true, "未配置检查 flagged");
store.dispatch({ type: "flow/verdictPass" });
assert.equal(stageOf(cur()), "summary", "pass with no checks allowed");

// --- Unit 13: failing checks do not block pass (34) ---
for (let i = 0; i < 200 && (cur() === null || cur().summary === null); i++) await wait(25);
store.dispatch({ type: "flow/archive" });
store.dispatch({ type: "flow/addProject", root: FAILING_PROJECT.root });
for (let i = 0; i < 100 && !D().projects.some((p) => p.id === "proj-flaky"); i++) await wait(25);
const projFlakyId = D().projects.find((p) => p.id === "proj-flaky").id;
store.dispatch({ type: "flow/create", payload: { title: "手动需求戊", body: "b", criteria: "c", projectId: projFlakyId } });
store.dispatch({ type: "flow/release" });
await waitAcceptanceAwaiting();
assert.equal(cur().rounds[0].acceptance.results[0].exitCode, 1, "failing checks recorded");
store.dispatch({ type: "flow/verdictPass" });
assert.equal(stageOf(cur()), "summary", "pass despite failing checks allowed");

// --- Unit 14: archive terminal, illegal transitions throw ---
for (let i = 0; i < 200 && (cur() === null || cur().summary === null); i++) await wait(25);
store.dispatch({ type: "flow/archive" });
assert.throws(() => store.dispatch({ type: "flow/release" }), "no release outside 需求 stage");
assert.ok(D().archived.every((r) => r.stage === null), "archived requirements have no stage");

console.log("smoke: all assertions passed");
