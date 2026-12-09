import assert from "node:assert/strict";
import { normalizeAccountOptionsPayload } from "../web/strategy-switch-console/account_options_schema.js";
import {
  CASH_FLOWS_PATH,
  OBSERVATION_ROLES_PATH,
  RUNTIME_CONTROL_CONFIG_PATH,
  RUNTIME_CONTROL_CONFIG_SCHEMA,
  mirrorExternalFlowsToKv,
  readAccountCashFlows,
  resolveRuntimeControlConfig,
  runtimeControlConfigResponse,
  saveAccountCashFlowResponse,
  saveAccountObservationRoleResponse,
} from "../web/strategy-switch-console/application/runtime_control_config/http.js";
import { buildObservedCurves } from "../web/strategy-switch-console/application/desk/performance.js";
import { normalizeExternalFlow } from "../web/strategy-switch-console/application/account_facts/external_flow.js";
import worker from "../web/strategy-switch-console/worker.js";
import { loadAccountOptionsConfig } from "../web/strategy-switch-console/application/worker/runtime_support.js";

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
      {
        key: "paused-snapshot",
        label: "Schwab Paused Snapshot",
        target_name: "paused-snapshot",
        observation_role: "paused",
        default_execution_mode: "live",
        default_strategy_profile: "snapshot_only",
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

  // Paused wins over a snapshot_only default strategy: read-only and paused never collapse.
  const pausedSnapshotRes = resolveRuntimeControlConfig({
    platform: "schwab",
    account: "paused-snapshot",
    accountOptions,
    riskBindings,
    revision: 7,
  });
  assert.equal(pausedSnapshotRes.observation_role, "paused");
  assert.equal(pausedSnapshotRes.execution_mode, "paused");
  assert.equal(pausedSnapshotRes.trading_enabled, false);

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
  const kv = new Map([["account_observation_roles", { "ibkr/example-ibkr-1": "paused", "ibkr/example-ibkr-2": "paused" }]]);
  const audits = [];
  const options = {
    ibkr: [
      { key: "example-ibkr-1", broker_environment: "live", observation_role: "paused" },
      { key: "example-ibkr-archived", broker_environment: "live", observation_role: "archived" },
      { key: "example-ibkr-writefail", broker_environment: "live", observation_role: "paused" },
      // Paper classification comes from the key/label/execution mode too, not only broker_environment/account_scope.
      { key: "example-ibkr-paper", label: "Example IBKR Paper", target_name: "example-ibkr-paper" },
      { key: "example-neutral-key", label: "Example Neutral", target_name: "example-neutral-key", execution_mode: "paper" },
    ],
    longbridge: [
      { key: "example-lb-ro", broker_environment: "live", snapshot_only: true, observation_role: "snapshot_only" },
      { key: "example-lb-paper", broker_environment: "paper" },
    ],
  };
  const makeDeps = (session, overrides = {}) => ({
    requireSameOrigin: () => {},
    readSession: async () => session,
    loadAccountOptions: async () => ({ options, revision: 1 }),
    readConfigJson: async (_env, key) => kv.get(key) ?? null,
    writeConfigJson: async (_env, key, value) => { kv.set(key, value); },
    appendAuditLog: async (_env, entry) => { audits.push(entry); },
    now: () => Date.parse("2026-12-08T14:00:00Z"),
    ...overrides,
  });
  const postRole = (body, session = { login: "example-owner", admin: true }, overrides = {}) => saveAccountObservationRoleResponse(
    new Request(`https://console.example${OBSERVATION_ROLES_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://console.example" },
      body: JSON.stringify(body),
    }),
    {},
    makeDeps(session, overrides),
  );

  // Missing origin guard fails closed; unauthenticated & non-admin rejected
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "active" }, { login: "example-owner", admin: true }, { requireSameOrigin: undefined })).status, 503);
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "active" }, null)).status, 401);
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "active" }, { login: "viewer", admin: false })).status, 403);

  // All three live modes are mutable, including on a snapshot_only target.
  for (const [targetId, role] of [
    ["ibkr/example-ibkr-1", "snapshot_only"],
    ["ibkr/example-ibkr-1", "paused"],
    ["ibkr/example-ibkr-1", "active"],
    ["longbridge/example-lb-ro", "paused"],
    ["longbridge/example-lb-ro", "active"],
    ["longbridge/example-lb-ro", "snapshot_only"],
  ]) {
    const res = await postRole({ target_id: targetId, observation_role: role });
    assert.equal(res.status, 200, `${targetId} accepts ${role}`);
    assert.equal((await res.json()).observation_role, role, `${targetId} returns ${role}`);
  }

  // Archived is immutable; paper is always locked to its own mode.
  for (const role of ["snapshot_only", "paused", "active"]) {
    const res = await postRole({ target_id: "ibkr/example-ibkr-archived", observation_role: role });
    assert.equal(res.status, 409, `archived target rejects ${role}`);
    assert.equal((await res.json()).error, "observation_role_not_mutable");
  }
  for (const role of ["snapshot_only", "paused", "active"]) {
    const res = await postRole({ target_id: "longbridge/example-lb-paper", observation_role: role });
    assert.equal(res.status, 409, `paper target rejects ${role}`);
    assert.equal((await res.json()).error, "paper_target_cannot_toggle");
  }
  for (const role of ["snapshot_only", "paused", "active"]) {
    const res = await postRole({ target_id: "ibkr/example-ibkr-paper", observation_role: role });
    assert.equal(res.status, 409, `paper key/label rejects ${role} without broker_environment or account_scope`);
    assert.equal((await res.json()).error, "paper_target_cannot_toggle");
  }
  for (const role of ["snapshot_only", "paused", "active"]) {
    const res = await postRole({ target_id: "ibkr/example-neutral-key", observation_role: role });
    assert.equal(res.status, 409, `paper execution_mode rejects ${role} without broker_environment or account_scope`);
    assert.equal((await res.json()).error, "paper_target_cannot_toggle");
  }
  assert.equal((await postRole({ target_id: "ibkr/unknown-account", observation_role: "paused" })).status, 404);
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "not_a_role" })).status, 400);

  // Write failure fails closed (503) without mutating stored keys
  assert.equal((await postRole({ target_id: "ibkr/example-ibkr-writefail", observation_role: "active" }, { login: "example-owner", admin: true }, {
    writeConfigJson: async () => { throw new Error("kv_write_timeout"); },
  })).status, 503);
  assert.equal(kv.has("account_observation_role:ibkr/example-ibkr-writefail"), false);

  // Valid toggle paused -> active writes per-target KV key and records audit
  const auditsBefore = audits.length;
  const res = await postRole({ target_id: "ibkr/example-ibkr-1", observation_role: "active" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.target_id, "ibkr/example-ibkr-1");
  assert.equal(body.observation_role, "active");
  assert.equal("trading_enabled" in body, false);
  assert.equal(kv.get("account_observation_role:ibkr/example-ibkr-1").observation_role, "active");
  assert.equal(audits.length, auditsBefore + 1);
  assert.equal(audits.at(-1).action, "save_account_observation_role");

  // 6. Concurrent per-target toggles + real loadAccountOptionsConfig(env) -> runtime-control-config round-trip
  const kvStore = new Map([
    ["account_options", JSON.stringify({
      ibkr: [
        {
          key: "example-ibkr-rt-1",
          label: "IBKR RT 1",
          target_name: "example-ibkr-rt-1",
          default_strategy_profile: "core_portfolio",
          default_execution_mode: "live",
          broker_environment: "live",
        },
        {
          key: "example-ibkr-rt-2",
          label: "IBKR RT 2",
          target_name: "example-ibkr-rt-2",
          default_strategy_profile: "schd_dividend",
          default_execution_mode: "live",
          broker_environment: "live",
        },
      ],
    })],
    ["account_observation_roles", JSON.stringify({
      "ibkr/example-ibkr-rt-1": "paused",
      "ibkr/example-ibkr-rt-2": "paused",
    })],
  ]);
  const rtEnv = {
    RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN,
    STRATEGY_SWITCH_CONFIG: {
      async get(key, type) {
        const raw = kvStore.get(key) ?? null;
        if (raw === null) return null;
        return type === "json" ? JSON.parse(raw) : raw;
      },
      async put(key, value) {
        kvStore.set(key, typeof value === "string" ? value : JSON.stringify(value));
      },
    },
  };
  const beforeLoaded = await loadAccountOptionsConfig(rtEnv);
  assert.equal(beforeLoaded.options.ibkr[0].observation_role, "paused");
  assert.equal(beforeLoaded.options.ibkr[1].observation_role, "paused");

  const rtAudits = [];
  const rtDeps = {
    requireSameOrigin: () => {},
    readSession: async () => ({ login: "example-owner", admin: true }),
    loadAccountOptions: (e) => loadAccountOptionsConfig(e),
    writeConfigJson: async (e, k, v) => e.STRATEGY_SWITCH_CONFIG.put(k, JSON.stringify(v)),
    appendAuditLog: async (_e, entry) => { rtAudits.push(entry); },
  };
  // Concurrent toggles on two different targets must both persist without overwriting each other
  const [toggle1, toggle2] = await Promise.all([
    saveAccountObservationRoleResponse(
      new Request(`https://console.example${OBSERVATION_ROLES_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://console.example" },
        body: JSON.stringify({ target_id: "ibkr/example-ibkr-rt-1", observation_role: "active" }),
      }),
      rtEnv,
      rtDeps,
    ),
    saveAccountObservationRoleResponse(
      new Request(`https://console.example${OBSERVATION_ROLES_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://console.example" },
        body: JSON.stringify({ target_id: "ibkr/example-ibkr-rt-2", observation_role: "paused" }),
      }),
      rtEnv,
      rtDeps,
    ),
  ]);
  assert.equal(toggle1.status, 200);
  assert.equal(toggle2.status, 200);
  assert.equal(rtAudits.length, 2);

  const afterLoaded = await loadAccountOptionsConfig(rtEnv);
  assert.equal(afterLoaded.options.ibkr[0].observation_role, "active");
  assert.equal(afterLoaded.options.ibkr[1].observation_role, "paused");

  const readRes1 = await worker.fetch(
    new Request(`https://console.example${RUNTIME_CONTROL_CONFIG_PATH}?platform=ibkr&account=example-ibkr-rt-1`, {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN}` },
    }),
    rtEnv,
  );
  assert.equal(readRes1.status, 200);
  const readBody1 = await readRes1.json();
  assert.equal(readBody1.control.observation_role, "active");
  assert.equal(readBody1.control.trading_enabled, true);

  const readRes2 = await worker.fetch(
    new Request(`https://console.example${RUNTIME_CONTROL_CONFIG_PATH}?platform=ibkr&account=example-ibkr-rt-2`, {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN}` },
    }),
    rtEnv,
  );
  assert.equal(readRes2.status, 200);
  const readBody2 = await readRes2.json();
  assert.equal(readBody2.control.observation_role, "paused");
  assert.equal(readBody2.control.trading_enabled, false);

  // 7. Declared active/paused role is overridden by per-target KV key; transient KV read error fails closed to paused
  const declaredEnv = {
    RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN,
    STRATEGY_SWITCH_CONFIG: {
      async get(key, type) {
        if (key === "account_options") {
          const val = {
            ibkr: [{
              key: "example-ibkr-declared",
              default_strategy_profile: "core_portfolio",
              default_execution_mode: "live",
              broker_environment: "live",
              observation_role: "active",
            }],
          };
          return type === "json" ? val : JSON.stringify(val);
        }
        if (key === "account_observation_role:ibkr/example-ibkr-declared") {
          const val = { observation_role: "paused" };
          return type === "json" ? val : JSON.stringify(val);
        }
        return null;
      },
      async put() {},
    },
  };
  const declaredLoaded = await loadAccountOptionsConfig(declaredEnv);
  assert.equal(declaredLoaded.options.ibkr[0].observation_role, "paused");

  const failClosedEnv = {
    RUNTIME_CONTROL_CONFIG_READ_TOKEN: TOKEN,
    STRATEGY_SWITCH_CONFIG: {
      async get(key, type) {
        if (key === "account_options") {
          const val = {
            ibkr: [{
              key: "example-ibkr-failclosed",
              default_strategy_profile: "core_portfolio",
              default_execution_mode: "live",
              broker_environment: "live",
            }],
          };
          return type === "json" ? val : JSON.stringify(val);
        }
        if (key === "account_observation_role:ibkr/example-ibkr-failclosed") {
          throw new Error("transient_kv_error");
        }
        return null;
      },
      async put() {},
    },
  };
  const failClosedRes = await worker.fetch(
    new Request(`https://console.example${RUNTIME_CONTROL_CONFIG_PATH}?platform=ibkr&account=example-ibkr-failclosed`, {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN}` },
    }),
    failClosedEnv,
  );
  assert.equal(failClosedRes.status, 200);
  const failClosedBody = await failClosedRes.json();
  assert.equal(failClosedBody.control.observation_role, "paused");
  assert.equal(failClosedBody.control.trading_enabled, false);
}

// 8. Manual external cash-flow recording (POST /api/desk/cash-flows) + TWR curve adjustment
{
  const cfStore = new Map();
  const cfAudits = [];
  const cfOptions = {
    longbridge: [{ key: "example-lb-hk", broker_environment: "live", snapshot_only: true }],
    ibkr: [{ key: "example-ibkr-usd", broker_environment: "live" }],
  };
  const postCf = (body, session = { login: "example-owner", admin: true }, overrides = {}) => saveAccountCashFlowResponse(
    new Request(`https://console.example${CASH_FLOWS_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://console.example" },
      body: JSON.stringify(body),
    }),
    {},
    {
      requireSameOrigin: () => {},
      readSession: async () => session,
      loadAccountOptions: async () => ({ options: cfOptions, revision: 1 }),
      readConfigJson: async (_e, k) => cfStore.get(k) ?? null,
      writeConfigJson: async (_e, k, v) => { cfStore.set(k, v); },
      appendAuditLog: async (_e, entry) => { cfAudits.push(entry); },
      now: () => Date.parse("2026-12-08T15:00:00Z"),
      ...overrides,
    },
  );

  // Auth (401/403), validation (400/404), and fail-closed (503) checks
  assert.equal((await postCf({ target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" }, null)).status, 401);
  assert.equal((await postCf({ target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" }, { login: "viewer", admin: false })).status, 403);
  assert.equal((await postCf({ target_id: "longbridge/unknown", date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" })).status, 404);
  assert.equal((await postCf({ target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "withdrawal", amount: -10, currency: "HKD" })).status, 400);
  assert.equal((await postCf({ target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" }, { login: "example-owner", admin: true }, {
    readConfigJson: async () => { throw new Error("kv_err"); },
  })).status, 503);
  assert.equal((await postCf({ target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" }, { login: "example-owner", admin: true }, {
    readConfigJson: async () => ({ corrupt: true }),
  })).status, 503);

  // Save a 500 HKD withdrawal on 2026-12-08 and verify buildObservedCurves marks basis="cash_flow_adjusted"
  const addRes = await postCf({ target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD", note: "withdrawal" });
  assert.equal(addRes.status, 200);
  const addBody = await addRes.json();
  assert.equal(cfAudits.length, 1);
  assert.equal(cfAudits[0].amount, 500);
  assert.equal(cfAudits[0].note, "withdrawal");

  const flowsByTarget = await readAccountCashFlows({}, ["longbridge/example-lb-hk"], async (_e, k) => cfStore.get(k) ?? null);
  const seriesMembers = [
    {
      target_id: "longbridge/example-lb-hk",
      failure: null,
      series: [{ currency: "HKD", points: [{ date: "2026-12-07", value: 1000 }, { date: "2026-12-08", value: 520 }] }],
    },
  ];
  const unadjusted = buildObservedCurves(seriesMembers, null);
  assert.equal(unadjusted.by_target["longbridge/example-lb-hk"].basis, "nav_change_unadjusted");

  const curves = buildObservedCurves(seriesMembers, flowsByTarget);
  // NAV dropped from 1000 to 520 with a 500 withdrawal => true gain is +20 (+2.00%), indexed 102
  assert.equal(curves.by_target["longbridge/example-lb-hk"].basis, "cash_flow_adjusted");
  assert.equal(curves.by_target["longbridge/example-lb-hk"].indexed[1], "102");
  assert.equal(curves.by_target["longbridge/example-lb-hk"].day_change.amount, "20");
  assert.equal(curves.by_target["longbridge/example-lb-hk"].day_change.ratio, "0.02");

  // Delete entry removes it from KV and logs the deleted amount
  const delRes = await postCf({ action: "delete", target_id: "longbridge/example-lb-hk", id: addBody.entry.id });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.count, 0);
  assert.equal(delBody.audit_logged, true);
  assert.equal(cfAudits.length, 2);
  assert.equal(cfAudits[1].amount, 500);

  // Reject add with 409 at the 250-entry cap instead of silently evicting oldest entries
  const fullList = Array.from({ length: 250 }, (_, idx) => ({
    id: `cf_seed_${idx}`,
    date: "2026-01-01",
    type: "deposit",
    amount: 10,
    currency: "HKD",
  }));
  cfStore.set("account_cash_flows:longbridge/example-lb-hk", fullList);
  const capRes = await postCf({ target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "deposit", amount: 100, currency: "HKD" });
  assert.equal(capRes.status, 409);
  const capBody = await capRes.json();
  assert.equal(capBody.error, "cash_flow_limit_reached");
  assert.equal(cfStore.get("account_cash_flows:longbridge/example-lb-hk").length, 250);
  assert.equal(cfStore.get("account_cash_flows:longbridge/example-lb-hk")[0].id, "cf_seed_0");

  // Surface audit_logged=false when audit append fails after KV write
  cfStore.delete("account_cash_flows:longbridge/example-lb-hk");
  const degradedAuditRes = await postCf(
    { target_id: "longbridge/example-lb-hk", date: "2026-12-08", type: "deposit", amount: 50, currency: "HKD" },
    { login: "example-owner", admin: true },
    { appendAuditLog: async () => { throw new Error("audit_kv_timeout"); } },
  );
  assert.equal(degradedAuditRes.status, 200);
  assert.equal((await degradedAuditRes.json()).audit_logged, false);

  // Read-only boundary check: readAccountCashFlows only issues point KV gets (zero put/delete/list)
  const kvReads = [];
  const readOnlyKv = {
    async get(key) {
      kvReads.push(key);
      return key === "account_cash_flows:longbridge/example-lb-hk"
        ? JSON.stringify([{ date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" }])
        : null;
    },
    async put() { throw new Error("forbidden_kv_write_on_observation_read"); },
    async delete() { throw new Error("forbidden_kv_delete_on_observation_read"); },
    async list() { throw new Error("forbidden_kv_list_on_observation_read"); },
  };
  const roMap = await readAccountCashFlows(
    { STRATEGY_SWITCH_KV: readOnlyKv },
    ["longbridge/example-lb-hk", "ibkr/example-ibkr-usd"],
    async (e, k) => {
      const raw = await e.STRATEGY_SWITCH_KV.get(k);
      return raw ? JSON.parse(raw) : null;
    },
  );
  assert.deepEqual(kvReads.sort(), [
    "account_cash_flows:ibkr/example-ibkr-usd",
    "account_cash_flows:longbridge/example-lb-hk",
    "account_external_flows_auto:ibkr/example-ibkr-usd",
    "account_external_flows_auto:longbridge/example-lb-hk",
  ]);
  assert.equal(roMap["longbridge/example-lb-hk"].length, 1);
  assert.equal(roMap["ibkr/example-ibkr-usd"], undefined);
}

// 9. Platform-default live execution_mode fallback + paper guard + auto external-flow KV mirroring & dedup
{
  // When a live account option omits default_execution_mode/broker_environment, active role inherits platform default ("live")
  const ftActive = resolveRuntimeControlConfig({
    platform: "firstrade",
    account: "live",
    accountOptions: {
      firstrade: [{ key: "live", observation_role: "active", default_strategy_profile: "ibit_smart_dca" }],
    },
  });
  assert.equal(ftActive.found, true);
  assert.equal(ftActive.execution_mode, "live");
  assert.equal(ftActive.trading_enabled, true);

  // Paper / sim / DU accounts NEVER inherit live execution_mode even if role=active
  for (const [plat, acct, opt] of [
    ["longbridge", "paper", { key: "paper", observation_role: "active", default_strategy_profile: "core_portfolio" }],
    ["ibkr", "DU123456", { key: "DU123456", observation_role: "active", default_strategy_profile: "core_portfolio" }],
    ["schwab", "PaperTrading", { key: "PaperTrading", observation_role: "active", default_strategy_profile: "schd_dividend" }],
    ["firstrade", "sim-1", { key: "sim-1", observation_role: "active", default_strategy_profile: "ibit_smart_dca" }],
    ["schwab", "live", { key: "live", broker_environment: "paper", observation_role: "active", default_strategy_profile: "schd_dividend" }],
  ]) {
    const res = resolveRuntimeControlConfig({
      platform: plat,
      account: acct,
      accountOptions: { [plat]: [opt] },
    });
    assert.equal(res.execution_mode, "paper", `${plat}/${acct} must stay paper`);
    assert.equal(res.trading_enabled, false, `${plat}/${acct} must never enable live trading`);
  }

  // Normalize firstrade_history external_flow.v2 and mirror into auto KV + dedup against manual entry
  const ref = "f".repeat(64);
  const flow = normalizeExternalFlow({
    schema_version: "external_flow.v2",
    windows: [{
      currency: "USD",
      date: "2026-12-08",
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      coverage: "reported",
      source: "firstrade_history",
      time_precision: "date",
      records: [{
        source_ref: ref,
        type: "deposit",
        amount: "200.00",
        effective_date: "2026-12-08",
        settlement_date: null,
        transfer_ref: null,
      }],
    }],
  }, { now: Date.parse("2026-12-09T00:00:00Z") });
  const kv = new Map([
    ["account_cash_flows:firstrade/live", [
      // Duplicate of auto-synced 200 USD deposit on 2026-12-08 (must be deduped)
      { id: "cf_manual_dup", date: "2026-12-08", type: "deposit", amount: 200, currency: "USD" },
      // Distinct manual entry on earlier date (must be preserved)
      { id: "cf_manual_old", date: "2026-12-01", type: "deposit", amount: 50, currency: "USD" },
    ]],
  ]);
  const r1 = await mirrorExternalFlowsToKv({}, {
    targetId: "firstrade/live",
    externalFlow: flow,
    readConfigJson: async (_e, k) => kv.get(k) ?? null,
    writeConfigJson: async (_e, k, v) => { kv.set(k, v); },
  });
  assert.equal(r1.mirrored, true);
  assert.equal(r1.unchanged, false);
  assert.equal(r1.count, 1);

  // Re-mirroring identical payload is idempotent (unchanged=true)
  const r2 = await mirrorExternalFlowsToKv({}, {
    targetId: "firstrade/live",
    externalFlow: flow,
    readConfigJson: async (_e, k) => kv.get(k) ?? null,
    writeConfigJson: async (_e, k, v) => { kv.set(k, v); },
  });
  assert.equal(r2.unchanged, true);

  const merged = await readAccountCashFlows({}, ["firstrade/live"], async (_e, k) => kv.get(k) ?? null);
  assert.equal(merged["firstrade/live"].length, 2);
  assert.deepEqual(
    merged["firstrade/live"].map((x) => `${x.date}:${x.amount}`),
    ["2026-12-01:50", "2026-12-08:200"],
  );
}

// 10. Real worker /api/account-facts/external-flow/sync selector guard (firstrade & longbridge) + auto KV mirror
{
  const ftTok = "synthetic_ft_sync_token_0000000000000001";
  const lbTok = "synthetic_lb_sync_token_0000000000000001";
  const ftHash = "c".repeat(64);
  const lbHash = "d".repeat(64);
  const kvMap = new Map([
    ["account_options", JSON.stringify({
      firstrade: [{ key: "live", label: "FT", target_name: "firstrade-homepage", service_name: "ft-svc", deployment_selector: "firstrade", account_scope: "US", account_selector: "default", supported_domains: ["us_equity"] }],
      longbridge: [{ key: "hk", label: "LB HK", target_name: "hk-live", service_name: "lb-hk-svc", deployment_selector: "hk", account_scope: "HK", account_selector: "HK", supported_domains: ["us_equity"] }],
    })],
    ["account_facts_bindings", JSON.stringify({
      schema_version: "qsl_account_facts_bindings.v1",
      bindings: [
        { platform: "firstrade", account_key: "live", target_id: "firstrade-homepage", target_name: "firstrade-homepage", service_name: "ft-svc", deployment_selector: "firstrade", account_scope: "US", account_selector: "default", broker_account_id: "synthetic-ft-acct-1", source_binding: { kind: "deployment_runtime_account", id: ftHash } },
        { platform: "longbridge", account_key: "hk", target_id: "hk-live", target_name: "hk-live", service_name: "lb-hk-svc", deployment_selector: "hk", account_scope: "HK", account_selector: "HK", source_binding: { kind: "deployment_scope_token_version", id: lbHash } },
      ],
    })],
  ]);
  const fakeEnv = {
    ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN: ftTok,
    ACCOUNT_FACTS_SYNC_TOKEN: lbTok,
    STRATEGY_SWITCH_CONFIG: {
      async get(k, type) {
        const raw = kvMap.get(k);
        if (raw == null) return null;
        return type === "json" ? JSON.parse(raw) : raw;
      },
      async put(k, v) { kvMap.set(k, v); },
    },
    STRATEGY_SWITCH_RUNTIME_INSTANCES: {
      idFromName() { return "do-id"; },
      get() {
        return {
          async fetch() {
            return new Response(JSON.stringify({ ok: true, unchanged: false, readback_verified: true }), { status: 200, headers: { "Content-Type": "application/json" } });
          },
        };
      },
    },
  };
  const postFlow = (tok, body) => worker.fetch(
    new Request("https://console.example/api/account-facts/external-flow/sync", {
      method: "POST",
      headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    fakeEnv,
  );
  const mkFlow = (source, currency, amt) => ({
    schema_version: "external_flow.v2",
    windows: [{
      currency, date: "2026-12-08", period_start: "2026-12-01", period_end: "2026-12-08",
      coverage: "reported", source, time_precision: "date",
      records: [{ source_ref: "e".repeat(64), type: "deposit", amount: amt, effective_date: "2026-12-08", settlement_date: null, transfer_ref: null }],
    }],
  });

  // Firstrade accepts exact binding selector ("default") and broker_account_id, rejects wrong/empty selector (409)
  assert.equal((await postFlow(ftTok, { schema_version: "account_external_flow.v1", target_id: "firstrade-homepage", source_binding_id: ftHash, account_scope: "US", account_selector: "wrong-acct", externalFlow: mkFlow("firstrade_history", "USD", "100") })).status, 409);
  assert.equal((await postFlow(ftTok, { schema_version: "account_external_flow.v1", target_id: "firstrade-homepage", source_binding_id: ftHash, account_scope: "US", account_selector: "", externalFlow: mkFlow("firstrade_history", "USD", "100") })).status, 409);
  const ftOk = await postFlow(ftTok, { schema_version: "account_external_flow.v1", target_id: "firstrade-homepage", source_binding_id: ftHash, account_scope: "US", account_selector: "default", externalFlow: mkFlow("firstrade_history", "USD", "100") });
  assert.equal(ftOk.status, 200);
  assert.equal(JSON.parse(kvMap.get("account_external_flows_auto:firstrade/live")).length, 1);

  // LongBridge accepts uppercase scope selector ("HK") matching lowercase binding ("hk"), rejects "default" (409)
  assert.equal((await postFlow(lbTok, { schema_version: "account_external_flow.v1", target_id: "hk-live", source_binding_id: lbHash, account_scope: "HK", account_selector: "default", externalFlow: mkFlow("longbridge_cashflow", "HKD", "500") })).status, 409);
  const lbOk = await postFlow(lbTok, { schema_version: "account_external_flow.v1", target_id: "hk-live", source_binding_id: lbHash, account_scope: "HK", account_selector: "HK", externalFlow: mkFlow("longbridge_cashflow", "HKD", "500") });
  assert.equal(lbOk.status, 200);
  assert.equal(JSON.parse(kvMap.get("account_external_flows_auto:longbridge/hk")).length, 1);
}

// 11. Bulk KV subrequest budget: readConfigJsonBatch + readAccountCashFlows + loadAccountOptionsConfig
{
  const { loadAccountOptionsConfig, readConfigJson } = await import(
    "../web/strategy-switch-console/application/worker/runtime_support.js"
  );
  const { readConfigJsonBatch } = await import(
    "../web/strategy-switch-console/application/config_kv.js"
  );
  const bulkData = {
    account_options: JSON.stringify({
      firstrade: [{ key: "live", label: "Firstrade Live" }],
      longbridge: [{ key: "hk", label: "LongBridge HK" }, { key: "sg", label: "LongBridge SG" }],
    }),
    account_observation_roles: JSON.stringify({ "longbridge/hk": "paused", "longbridge/sg": "paused" }),
    "account_observation_role:firstrade/live": JSON.stringify({ observation_role: "active" }),
    "account_external_flows_auto:longbridge/hk": JSON.stringify([
      { date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" },
    ]),
    "account_cash_flows:longbridge/hk": JSON.stringify([
      { date: "2026-12-08", type: "withdrawal", amount: 500, currency: "HKD" },
      { date: "2026-12-07", type: "deposit", amount: 200, currency: "HKD" },
    ]),
    "account_cash_flows:firstrade/live": "{corrupt-json",
  };
  let kvCalls = 0;
  const bulkEnv = {
    STRATEGY_SWITCH_CONFIG: {
      async get(keyOrKeys) {
        kvCalls += 1;
        if (Array.isArray(keyOrKeys)) {
          return new Map(keyOrKeys.map((k) => [k, bulkData[k] ?? null]));
        }
        return bulkData[keyOrKeys] ?? null;
      },
      async getWithMetadata() { return { value: null, metadata: null }; },
      async put() {},
    },
  };

  // readAccountCashFlows uses 1 bulk KV call for all targets and isolates corrupt JSON per key
  kvCalls = 0;
  const cfMap = await readAccountCashFlows(
    bulkEnv,
    ["longbridge/hk", "longbridge/sg", "firstrade/live"],
    readConfigJson,
    readConfigJsonBatch,
  );
  assert.equal(kvCalls, 1);
  assert.equal(cfMap["longbridge/hk"].length, 2);
  assert.equal(cfMap["longbridge/sg"], undefined);
  assert.equal(cfMap["firstrade/live"], undefined);

  // loadAccountOptionsConfig reads account_options (1) + all observation roles in 1 bulk call (total 2)
  kvCalls = 0;
  const loaded = await loadAccountOptionsConfig(bulkEnv);
  assert.equal(kvCalls, 2);
  assert.equal(loaded.options.firstrade[0].observation_role, "active");
  assert.equal(loaded.options.longbridge[0].observation_role, "paused");
  assert.equal(loaded.options.longbridge[1].observation_role, "paused");

  // Fail closed to paused when bulk KV read throws a transient error (exercises kvFailed bulk branch)
  let bulkThrowCalls = 0;
  const brokenEnv = {
    STRATEGY_SWITCH_CONFIG: {
      async get(keyOrKeys) {
        if (keyOrKeys === "account_options") return bulkData.account_options;
        if (Array.isArray(keyOrKeys)) {
          bulkThrowCalls += 1;
          throw new Error("kv_transient_outage");
        }
        throw new Error("unexpected_single_key_fallback");
      },
      async getWithMetadata() { return { value: null, metadata: null }; },
      async put() {},
    },
  };
  const degraded = await loadAccountOptionsConfig(brokenEnv);
  assert.equal(bulkThrowCalls, 1);
  assert.equal(degraded.options.firstrade[0].observation_role, "paused");
  assert.equal(degraded.options.longbridge[0].observation_role, "paused");

  // Bulk TypeError fallback (store with getWithMetadata that rejects array keys) degrades safely to per-key reads
  let typeErrorBulkAttempts = 0;
  const typeErrorFallbackEnv = {
    STRATEGY_SWITCH_CONFIG: {
      async get(keyOrKeys) {
        if (Array.isArray(keyOrKeys)) {
          typeErrorBulkAttempts += 1;
          throw new TypeError("array_not_supported");
        }
        return bulkData[keyOrKeys] ?? null;
      },
      async getWithMetadata() { return { value: null, metadata: null }; },
      async put() {},
    },
  };
  const teBatch = await readConfigJsonBatch(typeErrorFallbackEnv, [
    "account_observation_roles",
    "account_observation_role:firstrade/live",
  ]);
  assert.equal(typeErrorBulkAttempts, 1);
  assert.equal(teBatch.get("account_observation_role:firstrade/live").value.observation_role, "active");

  // Legacy string-only KV mock fallback (without getWithMetadata) never passes arrays to store.get
  const stringOnlyEnv = {
    STRATEGY_SWITCH_CONFIG: {
      async get(key) {
        if (typeof key !== "string") throw new TypeError("string_key_required");
        return bulkData[key] ?? null;
      },
      async put() {},
    },
  };
  const fallbackBatch = await readConfigJsonBatch(stringOnlyEnv, [
    "account_observation_roles",
    "account_observation_role:firstrade/live",
  ]);
  assert.equal(fallbackBatch.get("account_observation_role:firstrade/live").value.observation_role, "active");

  // Real Cloudflare workerd/Miniflare KV binding verification: confirms store.get(arrayOfKeys) returns a Map natively
  const { createRequire } = await import("node:module");
  const consoleRequire = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
  const { Miniflare } = consoleRequire(process.env.QRT_MINIFLARE_MODULE || "miniflare");
  const mf = new Miniflare({
    modules: true,
    compatibilityDate: "2026-06-08",
    kvNamespaces: ["STRATEGY_SWITCH_CONFIG"],
    script: `export default { async fetch() { return new Response("ok"); } }`,
  });
  try {
    const kvBinding = await mf.getKVNamespace("STRATEGY_SWITCH_CONFIG");
    await kvBinding.put("account_observation_roles", JSON.stringify({ "longbridge/hk": "paused" }));
    await kvBinding.put("account_observation_role:firstrade/live", JSON.stringify({ observation_role: "active" }));
    assert.equal(typeof kvBinding.getWithMetadata, "function");
    const rawMap = await kvBinding.get(["account_observation_roles", "account_observation_role:firstrade/live", "missing_key"]);
    assert.equal(rawMap instanceof Map, true);
    const realBatch = await readConfigJsonBatch(
      { STRATEGY_SWITCH_CONFIG: kvBinding },
      ["account_observation_roles", "account_observation_role:firstrade/live", "missing_key"],
    );
    assert.equal(realBatch.get("account_observation_roles").value["longbridge/hk"], "paused");
    assert.equal(realBatch.get("account_observation_role:firstrade/live").value.observation_role, "active");
    assert.equal(realBatch.get("missing_key").value, null);
  } finally {
    await mf.dispose();
  }
}

console.log("runtime_control_config_validation: OK");
