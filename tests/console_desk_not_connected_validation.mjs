// Alerts and logs have no backend route: live mode must say "not connected" and never render fixture data.
import assert from "node:assert/strict";
import { DESK_SOURCES, DeskNotConnectedError, createDeskApi } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";

let fetched = 0;
const api = createDeskApi({ forcedScenario: null, delayMs: 0, fetchJson: async () => { fetched += 1; return {}; } });
for (const [endpoint, call] of [["alerts", () => api.alerts()], ["logs", () => api.logs()]]) {
  assert.equal(DESK_SOURCES[endpoint], "not_connected");
  await assert.rejects(call, error => error instanceof DeskNotConnectedError && error.endpoint === endpoint, `${endpoint} rejects as not connected`);
}
assert.equal(fetched, 0, "a not-connected source makes no request and loads no fixture");

// An explicit ?mock= preview is the only way to see fixtures.
const preview = createDeskApi({ forcedScenario: "ok", delayMs: 0 });
assert.equal((await preview.alerts()).source, "mock");
assert.equal((await preview.logs()).source, "mock");
console.log("console_desk_not_connected_validation: PASS");
