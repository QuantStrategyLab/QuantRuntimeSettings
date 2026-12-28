// Home smoke test without a browser: every read the Desk home makes, served by the synthetic dev server,
// must pass the same runtime guards the live Desk applies (so the mock server cannot drift from the contracts),
// and the degraded scenario must carry degraded freshness on the ribbon and the overview.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createDeskApi } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { worstFreshness } from "../web/strategy-switch-console/frontend/src/desk/components/stateModel.ts";
import { validPilotRecord } from "../web/strategy-switch-console/contracts/pilot-status.js";
import { pilotScenarios } from "../web/strategy-switch-console/frontend/scripts/pilot-synthetic.mjs";
import { brokersFreshness } from "../web/strategy-switch-console/frontend/src/desk/home/freshnessModel.ts";

const port = process.env.QSL_CONTRACT_SMOKE_PORT || "4179";
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["web/strategy-switch-console/frontend/scripts/dev-synthetic.mjs"], {
  cwd: new URL("../", import.meta.url),
  env: { ...process.env, QSL_SYNTHETIC_PORT: port },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
server.stdout.on("data", chunk => { output += chunk; });
server.stderr.on("data", chunk => { output += chunk; });

// Every endpoint is live here: the same wiring as production, reading from the synthetic server.
const live = { session: "live", ribbon: "live", overview: "live", portfolio: "live", accounts: "live", credentials: "live", switchTargets: "live",
  switchStrategies: "live", performance: "live", alerts: "not_connected", alertDelivery: "live", logs: "not_connected" };
const api = createDeskApi({
  forcedScenario: null, delayMs: 0, sources: live,
  fetchJson: async path => {
    const response = await fetch(base + path);
    if (!response.ok) throw Object.assign(new Error(`http_${response.status}`), { status: response.status });
    return response.json();
  },
});

async function readHome(scenario) {
  await fetch(`${base}/v2/?qa=${scenario}`); // the dev server takes its scenario from the page request
  const reads = {};
  for (const name of ["session", "ribbon", "overview", "portfolio", "accounts", "credentials", "performance", "alertDelivery"]) {
    reads[name] = await api[name]();
    assert.equal(reads[name].source, "live", `${scenario}: ${name} is read from the server, not from a fixture`);
  }
  return reads;
}

try {
  const deadline = Date.now() + 20_000;
  while (!output.includes("Synthetic-only audit:")) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error(`Synthetic dev server did not start: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  const ready = await readHome("ready");
  assert.match(ready.session.data.server_time, /^\d{4}-\d{2}-\d{2}T/, "the session carries server_time (the guard fails closed without it)");
  assert.equal(ready.session.data.allowed, true);
  const readyDot = worstFreshness([{ kind: "read", ...ready.ribbon.data.freshness }, { kind: "read", ...ready.overview.data.freshness }, brokersFreshness(ready.accounts.data)]);
  assert.equal(readyDot.data_status, "ready", "ready: nothing on the home page is stale");

  const degraded = await readHome("degraded");
  assert.equal(degraded.ribbon.data.freshness.data_status, "stale", "degraded: the ribbon carries its own stale freshness");
  assert.equal(degraded.overview.data.freshness.data_status, "stale", "degraded: the overview is stale");
  const degradedDot = worstFreshness([{ kind: "read", ...degraded.ribbon.data.freshness }, { kind: "read", ...degraded.overview.data.freshness }, brokersFreshness(degraded.accounts.data)]);
  assert.equal(degradedDot.data_status, "stale", "degraded: the status dot is never fresh");

  // Every made-up trading state passes the contract of the real one.
  for (const scenario of pilotScenarios) {
    await fetch(`${base}/v2/?qa=${scenario}`);
    const { services, ops } = await (await fetch(`${base}/api/desk/pilot/status`)).json();
    for (const service of ["paper", "live"]) assert.ok(validPilotRecord(service, services[service]), `${scenario}: ${service}`);
    assert.ok(ops.intraday, scenario);
  }

  // Reads that have no backend route stay unavailable in live mode; they never fall back to fixtures.
  await assert.rejects(api.alerts(), /desk_not_connected:alerts/);
  await assert.rejects(api.logs(), /desk_not_connected:logs/);
  console.log("console_desk_synthetic_contract_validation: PASS (home reads pass the live guards; degraded freshness; no fixtures in live mode)");
} finally {
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}
