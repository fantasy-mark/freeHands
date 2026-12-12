"use strict";
// Boot: parse speed, wire store + mocks + effects, mount the shell.
const speed = Number(new URLSearchParams(location.search).get("speed") || 1);
const useMock = new URLSearchParams(location.search).get("mock") === "true";
const store = FH.createStore(FH.buildSeedState(), {});
const mocks = {
  implementer: useMock ? new FH.MockImplementer({ speed }) : new FH.HttpImplementer({ speed }),
  checkRunner: new FH.MockCheckRunner({ speed }),
  projectApi: FH.ProjectApi(),
};
FH.createEffectRunner(store, mocks);
FH.mount(document.getElementById("app"), store);

// Real projects added through the UI persist server-side; hydrate them once
// on mount. Silently keeps the seeds when no backend exists (file://).
FH.ProjectApi().list().then((projects) => {
  store.dispatch({ type: "flow/projectsHydrated", projects });
}).catch(() => {});

// The webhook stand-in: external systems create requirements through this
// interface; the requirement parks at 需求 for human review. The planned LLM
// template auto-fill hooks in between trigger and review, with no UI change.
FH.externalTrigger = (payload) => {
  const fallbackProject = store.getState().domain.projects[0]?.id;
  store.dispatch({ type: "flow/simulateExternal", payload: { projectId: fallbackProject, ...payload } });
};
