"use strict";
// Boot: parse speed, wire store + mocks + effects, mount the shell.
const speed = Number(new URLSearchParams(location.search).get("speed") || 1);
const store = FH.createStore(FH.buildSeedState(), {});
const mocks = {
  implementer: new FH.MockImplementer({ speed }),
  checkRunner: new FH.MockCheckRunner({ speed }),
};
FH.createEffectRunner(store, mocks);
FH.mount(document.getElementById("app"), store);
