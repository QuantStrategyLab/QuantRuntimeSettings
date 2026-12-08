import assert from "node:assert/strict";
import { normalizeAccountOptionsPayload } from "../web/strategy-switch-console/account_options_schema.js";
import {
  OBSERVATION_ROLES_PATH,
  RUNTIME_CONTROL_CONFIG_PATH,
  RUNTIME_CONTROL_CONFIG_SCHEMA,
  resolveRuntimeControlConfig,
  runtimeControlConfigResponse,
  saveAccountObservationRoleResponse,
} from "../web/strategy-switch-console/application/runtime_control_config/http.js";
import worker from "../web/strategy-switch-console/worker.js";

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

// 3. Resolution logic pinned against real normalizeAccountOptionsPayload schema
{
  const accountOptions = normalizeAccountOptionsPayload({
    ibkr: [
      {
        key: "example-ibkr-1",
        label: "Example IBKR 1",
        target_name: "example-ibkr-1",
        observation_role: "active",
        default_execution_mode: "live",
        default_strategy_profile: "core_portfolio",
      },
      {
        key: "example-ibkr-2",
        label: "Example IBKR 2",
        target_name: "example-ibkr-2",
        observation_role: "paused",
        default_execution_mode: "live",
        default_strategy_profile: "core_portfolio",
      },
      {
        key: "example-ibkr-paper",
        label: "Example IBKR Paper",
        target_name: "example-ibkr-paper",
        observation_role: "active",
        default_execution_mode: "paper",
        default_strategy_profile: "core_portfolio",
      },
    ],
    schwab: [
      {
        key: "live",
        label: "Schwab Live",
        target_name: "live",
        observation_role: "paused",
        default_execution_mode: "live",
        default_strategy_profile: "schd_dividend",
      },
    ],
    longbridge: [
      {
        key: "sg",
        label: "LongBridge SG",
        target_name: "sg",
        snapshot_only: true,
        default_execution_mode: "dry_run",
        default_strategy_profile: "snapshot_only",
      },
    ],
  });
  const riskBindings = [
    {
      platform: "ibkr",
      target_name: "example-ibkr-1",
      scope_id: "ibkr:example-ibkr-1",
      profile_selection: { risk_preference: "GROWTH_COMPOUNDING" },
    },
    {
      platform: "ibkr",
      target_name: "team-acct-1",
      scope_id: "ibkr:team:1",
      profile_selection: { risk_preference: "CAPITAL_PRESERVATION" },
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

  // Active paper account -> trading_enabled: false (live-only gate)
  const paperRes = resolveRuntimeControlConfig({
    platform: "ibkr",
    account: "example-ibkr-paper",
    accountOptions,
    riskBindings,
    revision: 7,
  });
  assert.equal(paperRes.execution_mode, "paper");
  assert.equal(paperRes.trading_enabled, false);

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

  // Snapshot-only LongBridge account -> fail-closed trading_enabled: false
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

  // No loose suffix cross-matching on riskBindings (account "1" must not match "ibkr:team:1")
  const noCrossMatch = resolveRuntimeControlConfig({
    platform: "ibkr",
    account: "1",
    accountOptions: normalizeAccountOptionsPayload({
      ibkr: [{ key: "1", label: "Short", target_name: "1", observation_role: "active", default_execution_mode: "live", default_strategy_profile: "core_portfolio" }],
    }),
    riskBindings,
    revision: 7,
  });
  assert.equal(noCrossMatch.risk_tier, null);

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

// 4. End-to-end worker.fetch integration with real STRATEGY_SWITCH_CONFIG KV store
{
  const kvStore = new Map([
    [
      "account_options",
      JSON.stringify({
        schwab: [
          {
            key: "live",
            label: "Schwab Live",
            target_name: "live",
            default_execution_mode: "live",
            default_strategy_profile: "schd_dividend",
          },
        ],
      }),
    ],
    ["account_observation_roles", JSON.stringify({ "schwab/live": "paused" })],
  ]);
  const env = {
    RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN,
    STRATEGY_SWITCH_CONFIG: {
      async get(key, type) {
        const raw = kvStore.get(key);
        if (raw === undefined) return null;
        return type === "json" ? JSON.parse(raw) : raw;
      },
      async put() {},
    },
  };
  const { request } = makeRequest("?platform=schwab&account=live");
  const res = await worker.fetch(request, env, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.schema_version, RUNTIME_CONTROL_CONFIG_SCHEMA);
  assert.equal(body.control.found, true);
  assert.equal(body.control.observation_role, "paused");
  assert.equal(body.control.strategy_profile, "schd_dividend");
  assert.equal(body.control.trading_enabled, false);
}

// 5. Interactive observation-role toggle command (POST /api/desk/observation-roles)
{
  const kv = new Map([["account_observation_roles", { "ibkr/example-ibkr-1": "paused" }]]);
  const audits = [];
  const options = {
    ibkr: [{ key: "example-ibkr-1", broker_environment: "live", observation_role: "paused" }],
    longbridge: [
      { key: "example-lb-ro", broker_environment: "live", snapshot_only: true, observation_role: "snapshot_only" },
      { key: "example-lb-paper", broker_environment: "paper" },
    ],
  };
  const makeDeps = (session) => ({
    requireSameOrigin: () => {},
    readSession: async () => session,
    loadAccountOptions: async () => ({ options, revision: 1 }),
    readConfigJson: async (_env, key) => kv.get(key) ?? null,
    writeConfigJson: async (_env, key, value) => { kv.set(key, value); },
    appendAuditLog: async (_env, entry) => { audits.push(entry); },
    now: () => Date.parse("2026-12-08T14:00:00Z"),
  });
  const postRole = (body, session = { login: "example-owner", admin: true }) => saveAccountObservationRoleResponse(
    new Request(`https://console.example${OBSERVATION_ROLES_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://console.example" },
      body: JSON.stringify(body),
    }),
    {},
    makeDeps(session),
  );

  // Unauthenticated & non-admin rejected
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "active" }, null)).status, 401);
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "active" }, { login: "viewer", admin: false })).status, 403);

  // Snapshot-only & paper targets cannot be toggled
  assert.equal((await postRole({ target_id: "longbridge/example-lb-ro", observation_role: "active" })).status, 409);
  assert.equal((await postRole({ target_id: "longbridge/example-lb-paper", observation_role: "paused" })).status, 409);
  assert.equal((await postRole({ target_id: "ibkr/unknown-account", observation_role: "paused" })).status, 404);
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "snapshot_only" })).status, 400);

  // Valid toggle active -> paused persists to KV and records audit
  const res = await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "active" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.target_id, "ibkr/example-ibkr-1");
  assert.equal(body.observation_role, "active");
  assert.equal(body.trading_enabled, true);
  assert.equal(kv.get("account_observation_roles")["ibkr/example-ibkr-1"], "active");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, "save_account_observation_role");
}

console.log("runtime_control_config_validation: OK");
