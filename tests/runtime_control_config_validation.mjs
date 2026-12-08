import assert from "node:assert/strict";
import {
  RUNTIME_CONTROL_CONFIG_PATH,
  RUNTIME_CONTROL_CONFIG_SCHEMA,
  resolveRuntimeControlConfig,
  runtimeControlConfigResponse,
} from "../web/strategy-switch-console/application/runtime_control_config/http.js";

const TOKEN = "synthetic_runtime_control_config_read_token_0001";

function makeRequest(query = "?platform=ibkr&account=example-ibkr-1", { method = "GET", auth = `Bearer ${TOKEN}` } = {}) {
  const headers = new Headers();
  if (auth !== null) headers.set("Authorization", auth);
  const url = new URL(`https://console.example${RUNTIME_CONTROL_CONFIG_PATH}${query}`);
  return { request: new Request(url, { method, headers }), url };
}

// 1. Auth & token hardening
{
  const { request, url } = makeRequest();
  const missing = await runtimeControlConfigResponse(request, {}, url);
  assert.equal(missing.status, 503);

  const colliding = await runtimeControlConfigResponse(request, {
    RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN,
    DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: TOKEN,
  }, url);
  assert.equal(colliding.status, 503);

  const badAuth = makeRequest("?platform=ibkr&account=example-ibkr-1", { auth: "Bearer wrong" });
  const unauth = await runtimeControlConfigResponse(badAuth.request, { RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN }, badAuth.url);
  assert.equal(unauth.status, 401);

  const badMethod = makeRequest("?platform=ibkr&account=example-ibkr-1", { method: "POST" });
  const mna = await runtimeControlConfigResponse(badMethod.request, { RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN }, badMethod.url);
  assert.equal(mna.status, 405);
}

// 2. Query validation
{
  for (const query of ["", "?platform=unknown&account=live-1", "?platform=ibkr&account=bad%20space"]) {
    const { request, url } = makeRequest(query);
    const res = await runtimeControlConfigResponse(request, { RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN }, url);
    assert.equal(res.status, 400, `Expected 400 for ${query}`);
  }
}

// 3. Resolution logic (fail-closed defaults + active live + paused + snapshot_only)
{
  const accountOptions = {
    ibkr: [
      { key: "example-ibkr-1", observation_role: "active", execution_mode: "live", strategy_profile: "core_portfolio" },
      { key: "example-ibkr-2", observation_role: "paused", execution_mode: "live", strategy_profile: "core_portfolio" },
    ],
    schwab: [
      { key: "live", observation_role: "paused", execution_mode: "live", strategy_profile: "schd_dividend" },
    ],
    longbridge: [
      { key: "sg", observation_role: "active", snapshot_only: true, execution_mode: "live", strategy_profile: "snapshot_only" },
    ],
  };
  const riskBindings = [
    {
      platform: "ibkr",
      target_name: "example-ibkr-1",
      scope_id: "ibkr:example-ibkr-1",
      profile_selection: { risk_preference: "GROWTH_COMPOUNDING" },
    },
  ];

  // Active live IBKR account -> trading_enabled: true + risk_tier
  const activeRes = resolveRuntimeControlConfig({
    platform: "ibkr",
    account: "example-ibkr-1",
    accountOptions,
    riskBindings,
    revision: 7,
  });
  assert.deepEqual(activeRes, {
    found: true,
    observation_role: "active",
    execution_mode: "live",
    strategy_profile: "core_portfolio",
    trading_enabled: true,
    risk_tier: "GROWTH_COMPOUNDING",
    revision: 7,
  });

  // Paused IBKR account -> fail-closed trading_enabled: false
  const pausedRes = resolveRuntimeControlConfig({
    platform: "ibkr",
    account: "example-ibkr-2",
    accountOptions,
    riskBindings,
    revision: 7,
  });
  assert.equal(pausedRes.trading_enabled, false);
  assert.equal(pausedRes.execution_mode, "paused");
  assert.equal(pausedRes.strategy_profile, "core_portfolio");

  // Snapshot-only LongBridge account -> fail-closed trading_enabled: false even if raw role says active
  const snapRes = resolveRuntimeControlConfig({
    platform: "longbridge",
    account: "sg",
    accountOptions,
    riskBindings,
    revision: 7,
  });
  assert.equal(snapRes.trading_enabled, false);
  assert.equal(snapRes.observation_role, "snapshot_only");
  assert.equal(snapRes.execution_mode, "snapshot_only");

  // Unknown account -> fail-closed found: false, trading_enabled: false
  const unknownRes = resolveRuntimeControlConfig({
    platform: "ibkr",
    account: "nonexistent",
    accountOptions,
    riskBindings,
    revision: 7,
  });
  assert.equal(unknownRes.found, false);
  assert.equal(unknownRes.trading_enabled, false);
  assert.equal(unknownRes.observation_role, "paused");
}

// 4. End-to-end HTTP 200 response shape & fail-closed on store read error
{
  const { request, url } = makeRequest("?platform=schwab&account=live");
  const res = await runtimeControlConfigResponse(
    request,
    { RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN },
    url,
    {
      loadAccountOptions: async () => ({
        revision: 12,
        options: {
          schwab: [{ key: "live", observation_role: "paused", execution_mode: "live", strategy_profile: "schd_dividend" }],
        },
      }),
      loadRiskBindings: async () => ({ revision: 12, bindings: [] }),
      now: () => Date.parse("2026-12-08T10:50:00.000Z"),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.schema_version, RUNTIME_CONTROL_CONFIG_SCHEMA);
  assert.equal(body.control.strategy_profile, "schd_dividend");
  assert.equal(body.control.trading_enabled, false);

  const errRes = await runtimeControlConfigResponse(
    request,
    { RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN },
    url,
    { loadAccountOptions: async () => { throw new Error("kv_down"); } },
  );
  assert.equal(errRes.status, 503);
}

console.log("runtime_control_config_validation: OK");
