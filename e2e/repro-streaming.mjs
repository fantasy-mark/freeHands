/**
 * Reproduction: startRound effect carries no projectPath.
 *
 * RED: HttpImplementer reads spec.projectPath as undefined → POST /api/agent/new returns 400.
 * GREEN: After fix, spec.projectPath = project root.
 */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const load = (path) => (0, eval)(readFileSync(new URL(path, import.meta.url), "utf8"));
load("../web/js/store.js");
load("../web/js/ports.js");
const FH = globalThis.FH;

const store = FH.createStore(FH.buildSeedState(), { now: () => Date.now() });

// Add a project
store.dispatch({
  type: "flow/projectAdded",
  project: {
    id: "proj-test",
    name: "test-project",
    path: "/tmp/test-project",
    root: "/tmp/test-project",
    git: false,
    checks: [],
    worktrees: [],
  },
});

// Create a requirement
store.dispatch({
  type: "flow/create",
  payload: { title: "Test requirement", body: "body", criteria: "criteria", projectId: "proj-test" },
});

// Capture effects via the effect runner
let capturedEffects = [];
FH.createEffectRunner(store, {
  implementer: {
    startRound(spec) {
      capturedEffects.push({ type: "startRound", spec: { ...spec } });
      return {
        send() {},
        abort() {},
        done: new Promise(() => {}), // never resolves
      };
    },
    draftSummary() { return Promise.resolve(""); },
  },
  checkRunner: { run() { return Promise.resolve([]); } },
  projectApi: { list() { return Promise.resolve([]); }, create() { return Promise.resolve({}); }, delete() { return Promise.resolve({}); } },
});

// Release → triggers startRound effect
store.dispatch({ type: "flow/release" });

// Small delay to let effects propagate
await new Promise((r) => setTimeout(r, 50));

// Find the startRound effect
assert.ok(capturedEffects.length > 0, "startRound effect should be produced");
const spec = capturedEffects[0].spec;

console.log("startRound spec:", JSON.stringify(spec, null, 2));

// THE BUG: projectPath is missing from the spec
if (spec.projectPath === undefined) {
  console.log("\nRED: spec.projectPath is undefined");
  console.log("HttpImplementer sends cwd=undefined → POST /api/agent/new returns 400");
  console.log("No streaming output reaches the UI.");
  process.exit(1);
} else {
  console.log("\nGREEN: spec.projectPath =", spec.projectPath);
  assert.equal(spec.projectPath, "/tmp/test-project");
  console.log("PASS: HttpImplementer will send the correct cwd");
  process.exit(0);
}
