import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import { coverage, unknown } from "../web/strategy-switch-console/application/desk/n1.js";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";
import {
  isPlatformPaperAccountId, platformDailyProjectionPolicy, platformHasStoredCredentialMaintenance,
  platformUsesBrokerAccountId, validatePlatformAccountId,
} from "../web/strategy-switch-console/platform_adapters.js";
import { classifySql, createReadOnlyKv, createReadOnlyStorage } from "./helpers/read_only_storage.mjs";
import { NOW, account, historyDays, get, body, assertNoPrivate, conforms } from "./desk-n1-fixtures.mjs";

// ---------------------------------------------------------------- worker-level: exact routes, read allowlist, zero writes
{
  const accts = [account(0), account(1)];
  const actions = [];
  let kvPuts = 0;
  const kv = {
    async get(key) { return key === "account_facts_bindings" ? JSON.stringify({ schema_version: "qsl_account_facts_bindings.v1", bindings: accts.map(a => a.binding) }) : null; },
    async put() { kvPuts += 1; throw Error("no writes"); }, async delete() { kvPuts += 1; throw Error("no writes"); }, async list() { return { keys: [] }; },
  };
  const runtime = {
    idFromName: name => name,
    get: name => ({ async fetch(url, init = {}) {
      if (name === "console-kv-directory-v1") return Response.json({ ok: true, keys: [], list_complete: true });
      if (!init.body) return Response.json({ initialized: true, account_options: { firstrade: accts.map(a => a.option) }, revision: 3 });
      const command = JSON.parse(init.body);
      actions.push(command.action);
      if (command.action === "account_facts_list") return Response.json({ observations: accts.map(a => ({ platform: "firstrade", account_key: a.key, payload: a.current })) });
      if (command.action === "account_facts_history_read") return Response.json({ ok: true, days: historyDays(accts.find(a => a.key === command.account_key), ["1000", "1001"]) });
      if (command.action === "credential_maintenance_read") return Response.json({ id: "ibkr_flex", expires_at: null, phase: "unknown" });
      if (command.action === "desk_readback_latest") return Response.json({ readbacks: {} });
      return Response.json({ error: "not_allowed_in_test" }, { status: 500 });
    } }),
  };
  const env = { SESSION_SECRET: "fake-desk-session", ALLOWED_GITHUB_LOGINS: "fake-reader", ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    STRATEGY_SWITCH_CONFIG: kv, STRATEGY_SWITCH_RUNTIME_INSTANCES: runtime };
  const cookie = await __test.makeSession("fake-reader", [], env);
  const headers = { Cookie: `qsl_switch_session=${cookie}` };
  const realFetch = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound += 1; throw Error("no provider or network call"); };
  try {
    const paths = { ribbon: "/api/desk/ribbon", overview: "/api/desk/overview", accounts: "/api/desk/accounts",
      performance: "/api/desk/performance", "switch-strategies": "/api/desk/switch/targets/firstrade%2Ftarget0/strategies" };
    for (const [name, path] of Object.entries(paths)) {
      const response = await worker.fetch(get(path, { headers }), env, { waitUntil() {} });
      const payload = await body(response);
      assert.equal(payload.schema_version, `qsl.desk.${name.replace("-", "_")}.v2`, `${path} routes to the N1 handler`);
      conforms(name, payload);
      assertNoPrivate(payload);
      assert.equal((await worker.fetch(get(path), env, { waitUntil() {} })).status, 401, `${path} requires a session`);
      assert.equal((await worker.fetch(get(path, { method: "POST", headers }), env, { waitUntil() {} })).status, 404, `${path} is GET only`);
    }
    // Exact matching: neighbouring desk routes keep their own handlers and versions.
    const targets = await (await worker.fetch(get("/api/desk/switch/targets", { headers }), env, { waitUntil() {} })).json();
    assert.equal(targets.schema_version, "qsl.desk.switch_targets.v1");
    const trailing = await worker.fetch(get("/api/desk/ribbon/", { headers }), env, { waitUntil() {} });
    assert.notEqual(trailing.headers.get("Content-Type")?.includes("json") && (await trailing.clone().json().catch(() => ({}))).schema_version, "qsl.desk.ribbon.v2");
    // The read wrapper refuses everything outside the named allowlist before any transport.
    const before = actions.length;
    for (const action of ["account_facts_put", "account_facts_history_put", "desk_readback_start", "credential_maintenance_save", "account_period_return_read"]) {
      await assert.rejects(__test.deskN1ReadCommand(env, { action }), /desk_read_command_not_allowed/);
    }
    assert.equal(actions.length, before, "a refused command never reaches the store");
  } finally {
    globalThis.fetch = realFetch;
  }
  // The Desk totals follow the shared management cohort, read through the object's fixed read-only path.
  assert.deepEqual([...new Set(actions)].sort(), ["account_facts_history_read", "account_facts_list", "account_management_read", "credential_maintenance_read", "desk_readback_latest"]);
  assert.equal(kvPuts, 0, "zero config-store writes");
  assert.equal(outbound, 0, "zero outbound provider/collector fetches");
  assert.deepEqual([...__test.DESK_N1_READ_COMMANDS], ["account_facts_list", "account_facts_history_read", "credential_maintenance_read", "desk_readback_latest", "runtime_control_pilot_read"]);
}

// ------------------------------- worker-level E2E: cold real RuntimeInstances, zero writes on both named objects
{
  const { RuntimeInstances } = await import("../web/strategy-switch-console/application/runtime_instances/durable_object.js");
  const accts = [account(0), account(1)];
  const config = createReadOnlyKv({
    account_facts_bindings: JSON.stringify({ schema_version: "qsl_account_facts_bindings.v1", bindings: accts.map(acct => acct.binding) }),
  });
  const env = {
    SESSION_SECRET: "fake-desk-session",
    ALLOWED_GITHUB_LOGINS: "fake-reader",
    ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON: JSON.stringify({ firstrade: accts.map(acct => acct.option) }),
    STRATEGY_SWITCH_CONFIG: config.namespace,
  };
  const missingTable = query => {
    const table = /FROM\s+([a-z_]+)/i.exec(query)?.[1];
    throw new Error(`no such table: ${table || "unknown"}: SQLITE_ERROR`);
  };
  // Both named objects are real RuntimeInstances behind read-only traps: every
  // table is missing, every KV/SQL write and DDL throws and is recorded.
  const traps = new Map();
  const instances = new Map();
  const calls = new Map();
  const preambles = new Map();
  for (const name of ["runtime-instances", "console-kv-directory-v1"]) {
    const trap = createReadOnlyStorage({ sqlRows: missingTable });
    traps.set(name, trap);
    instances.set(name, new RuntimeInstances({ storage: trap.storage }, env));
    calls.set(name, 0);
    preambles.set(name, new Set());
  }
  env.STRATEGY_SWITCH_RUNTIME_INSTANCES = {
    idFromName: name => name,
    // A Durable Object stub accepts fetch(url, init); normalize it to the
    // Request the real RuntimeInstances class receives before dispatch.
    get: name => {
      const instance = instances.get(name);
      assert.ok(instance, `unknown named object ${name}`);
      return {
        fetch: (url, init) => {
          const request = url instanceof Request ? url : new Request(url, init);
          calls.set(name, calls.get(name) + 1);
          preambles.get(name).add(new URL(request.url).pathname);
          return instance.fetch(request);
        },
      };
    },
  };
  const cookie = await __test.makeSession("fake-reader", [], env);
  const headers = { Cookie: `qsl_switch_session=${cookie}` };
  const paths = {
    ribbon: "/api/desk/ribbon",
    overview: "/api/desk/overview",
    accounts: "/api/desk/accounts",
    performance: "/api/desk/performance",
    "switch-strategies": `/api/desk/switch/targets/firstrade%2F${accts[0].option.target_name}/strategies`,
  };
  for (const [name, path] of Object.entries(paths)) {
    const payload = await body(await worker.fetch(get(path, { headers }), env, { waitUntil() {} }));
    assert.equal(payload.schema_version, `qsl.desk.${name.replace("-", "_")}.v2`, `${path} answers from the cold objects`);
    conforms(name, payload);
  }
  // Both real objects serve the five routes, and every call stays on a
  // pre-initialization preamble: no N1 read reaches the ordinary `/` dispatch.
  assert.ok(calls.get("runtime-instances") > 0, "the runtime-instances object serves the routes");
  assert.ok(calls.get("console-kv-directory-v1") > 0, "the console-kv-directory-v1 object serves the routes");
  assert.deepEqual([...preambles.get("runtime-instances")].sort(), ["/internal/account-management-read", "/internal/desk-read"],
    "runtime-instances only sees the two read-only preambles");
  assert.deepEqual([...preambles.get("console-kv-directory-v1")], ["/internal/desk-read"],
    "console-kv-directory-v1 only sees the desk-read preamble");
  for (const [name, trap] of traps) {
    assert.deepEqual(trap.violations, [], `${name}: cold N1 GET performs no storage write or DDL`);
    assert.equal(trap.statements.some(statement => classifySql(statement) !== null), false, `${name}: only reads reach SQL`);
    assert.equal(instances.get(name).storageInitialized, false, `${name}: storage stays uninitialized`);
  }
  assert.deepEqual(config.violations, [], "cold N1 GET performs no config-store write");
}

// The frozen v1 contract stays byte-for-byte recoverable from its indented copy.
{
  const frozen = readFileSync(new URL("../docs/desk-api-contract-v1-frozen.md", import.meta.url), "utf8");
  const start = frozen.indexOf("checks.\n\n") + "checks.\n\n".length;
  const recovered = frozen.slice(start).split(/(?<=\n)/).map(line => (line.trim() ? line.slice(4) : line)).join("");
  assert.equal(createHash("sha256").update(recovered, "utf8").digest("hex"),
    "45e5b9f79ad623425becc6b506b6b082086f2e98a905a6c7e7193cab948a91fe", "frozen v1 contract bytes changed");
}

// Observation-role KV overlay via loadAccountOptionsConfig: whitelist, archived guard, explicit DO precedence, malformed KV fail-closed.
{
  const { loadAccountOptionsConfig } = await import("../web/strategy-switch-console/application/worker/runtime_support.js");
  const { resolveRuntimeControlConfig } = await import("../web/strategy-switch-console/application/runtime_control_config/http.js");
  const baseOptions = {
    longbridge: [
      { key: "sg", label: "LongBridge SG", target_name: "sg", supported_domains: ["us_equity"] },
      { key: "hk", label: "LongBridge HK", target_name: "hk", supported_domains: ["hk_equity"], observation_role: "active" },
      { key: "snap", label: "LongBridge Snap", target_name: "snap", supported_domains: ["us_equity"],
        snapshot_only: true, default_execution_mode: "live", default_strategy_profile: "core_portfolio" },
      { key: "old", label: "LongBridge Old", target_name: "old", supported_domains: ["us_equity"], observation_role: "archived" },
    ],
    ibkr: [
      { key: "live", label: "IBKR", target_name: "live", supported_domains: ["us_equity"] },
    ],
  };
  const envWithKv = (rolesPayload, extra = {}, perTarget = {}) => ({
    STRATEGY_SWITCH_CONFIG: {
      async get(key) {
        if (key === "account_options") return JSON.stringify(baseOptions);
        if (key === "account_observation_roles") return rolesPayload;
        if (typeof key === "string" && key.startsWith("account_observation_role:")) {
          return perTarget[key] ?? null;
        }
        return null;
      },
      async put() { throw new Error("read-only"); },
    },
    ...extra,
  });
  const rolesJson = JSON.stringify({
    "longbridge/sg": "PAUSED",
    "longbridge/hk": "paused",
    "longbridge/snap": "active",
    "longbridge/old": "active",
    "ibkr/live": "not_a_role",
  });
  const overlaid = (await loadAccountOptionsConfig(envWithKv(rolesJson))).options;
  assert.equal(overlaid.longbridge[0].observation_role, "paused", "valid KV role applies when target omits observation_role");
  assert.equal(overlaid.longbridge[1].observation_role, "active", "explicit observation_role takes precedence over KV");
  assert.equal(overlaid.longbridge[2].observation_role, undefined,
    "the legacy whole-table map cannot override a snapshot_only target");
  assert.equal(overlaid.longbridge[2].snapshot_only, true,
    "the legacy whole-table map cannot clear the snapshot_only marker");
  const legacySnapshotControl = resolveRuntimeControlConfig({
    platform: "longbridge", account: "snap", accountOptions: overlaid,
  });
  assert.equal(legacySnapshotControl.observation_role, "snapshot_only",
    "a legacy active entry never promotes a snapshot-only target");
  assert.equal(legacySnapshotControl.trading_enabled, false,
    "reading a legacy active entry never enables trading on a snapshot-only target");
  assert.equal(overlaid.longbridge[3].observation_role, "archived", "archived target ignores the KV override");
  assert.equal(overlaid.ibkr[0].observation_role, undefined, "invalid role is ignored");

  // The per-account override can change the stored role while the dormant gate stays paused.
  const perAccount = (await loadAccountOptionsConfig(envWithKv(rolesJson, {}, {
    "account_observation_role:longbridge/snap": JSON.stringify({ observation_role: "active" }),
  }))).options;
  assert.equal(perAccount.longbridge[2].observation_role, "active",
    "a per-account override promotes a snapshot_only target to active");
  assert.equal(perAccount.longbridge[2].snapshot_only, false,
    "a per-account override clears the dormant snapshot_only marker");
  const promotedControl = resolveRuntimeControlConfig({
    platform: "longbridge", account: "snap", accountOptions: perAccount,
  });
  assert.equal(promotedControl.observation_role, "active");
  assert.equal(promotedControl.trading_enabled, true,
    "the per-account override is the only path that enables trading on a managed snapshot-only target");

  // Durable Object path also applies the read-only KV overlay without mutating DO state.
  const doEnv = envWithKv(rolesJson, {
    STRATEGY_SWITCH_RUNTIME_INSTANCES: {
      idFromName: () => "id",
      get: () => ({
        async fetch() {
          return new Response(JSON.stringify({ ok: true, initialized: true, revision: 3, account_options: baseOptions }), { status: 200 });
        },
      }),
    },
  });
  const doLoaded = await loadAccountOptionsConfig(doEnv);
  assert.equal(doLoaded.source, "durable_object");
  assert.equal(doLoaded.options.longbridge[0].observation_role, "paused", "DO path applies valid KV role when target omits observation_role");
  assert.equal(doLoaded.options.longbridge[1].observation_role, "active", "DO path preserves explicit observation_role");
  assert.equal(baseOptions.longbridge[0].observation_role, undefined, "overlay does not mutate input options");

  const malformed = (await loadAccountOptionsConfig(envWithKv("{bad json"))).options;
  assert.equal(malformed.longbridge[0].observation_role, undefined, "malformed KV payload fails closed without breaking config read");
  const missingRoles = (await loadAccountOptionsConfig(envWithKv(null))).options;
  assert.equal(missingRoles.longbridge[0].observation_role, undefined, "absent KV key leaves options unchanged");
}

// Platform adapter capability helpers: single source of truth for broker ID rules,
// stored credential maintenance, and runtime-daily projection policy.
{
  assert.equal(platformUsesBrokerAccountId("ibkr"), true);
  assert.equal(platformUsesBrokerAccountId("longbridge"), false);
  assert.equal(platformUsesBrokerAccountId("unknown"), false);
  assert.equal(validatePlatformAccountId("ibkr", "U00000000"), "U00000000");
  assert.equal(validatePlatformAccountId("ibkr", "DU123456"), "DU123456");
  assert.equal(validatePlatformAccountId("ibkr", "bad-id"), null);
  assert.equal(validatePlatformAccountId("schwab", "U00000000"), null);
  assert.equal(isPlatformPaperAccountId("ibkr", "DU123456"), true);
  assert.equal(isPlatformPaperAccountId("ibkr", "U00000000"), false);
  assert.equal(isPlatformPaperAccountId("longbridge", "DU123456"), false);
  assert.equal(platformHasStoredCredentialMaintenance("ibkr"), true);
  assert.equal(platformHasStoredCredentialMaintenance("schwab"), false);
  assert.deepEqual(platformDailyProjectionPolicy("schwab"), { strictReceiptValidation: true, allowUnboundLegacyRecord: false });
  assert.deepEqual(platformDailyProjectionPolicy("longbridge"), { strictReceiptValidation: false, allowUnboundLegacyRecord: true });
  assert.deepEqual(platformDailyProjectionPolicy("unknown"), { strictReceiptValidation: false, allowUnboundLegacyRecord: false });
}

// overviewProjection propagates verified broker_account_type ("cash" | "margin") from account_facts
// and omits it on absent/null/malformed inputs.
{
  const projected = overviewProjection({
    runtimeTargets: {},
    config: {
      ok: true,
      value: {
        options: {
          schwab: [
            { key: "cash_acct", label: "Schwab Cash", target_name: "cash_acct", supported_domains: ["us_equity"] },
            { key: "margin_acct", label: "Schwab Margin", target_name: "margin_acct", supported_domains: ["us_equity"] },
            { key: "malformed_acct", label: "Schwab Bad", target_name: "malformed_acct", supported_domains: ["us_equity"] },
            { key: "absent_acct", label: "Schwab Absent", target_name: "absent_acct", supported_domains: ["us_equity"] },
          ],
        },
      },
    },
    facts: {
      ok: true,
      model: {
        totals: { status: "unavailable", reason: "coverage_incomplete", by_currency: [] },
        accounts: [
          {
            platform: "schwab", account_key: "cash_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            broker_account_type: { value: "CASH", source_tag: "schwab_trader_api_account_type" },
            balances: [{ currency: "USD", net_assets: "100" }],
          },
          {
            platform: "schwab", account_key: "margin_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            broker_account_type: { value: "MARGIN", source_tag: "schwab_trader_api_account_type" },
            balances: [{ currency: "USD", net_assets: "200" }],
          },
          {
            platform: "schwab", account_key: "malformed_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            broker_account_type: { value: "PORTFOLIO_UNKNOWN", source_tag: "schwab_trader_api_account_type" },
            balances: [{ currency: "USD", net_assets: "300" }],
          },
          {
            platform: "schwab", account_key: "absent_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            balances: [{ currency: "USD", net_assets: "400" }],
          },
        ],
      },
    },
    credential: { ok: false },
    summary: null,
    businessDate: "2030-01-08",
    performance: {
      range: "6M", history: { first_date: null }, return_basis: { kind: "unavailable", per_target: {} },
      equity: unknown("source_unavailable", coverage("unavailable", 0, 4, ["source_unavailable"])),
    },
    now: NOW,
  });
  const byTarget = new Map(projected.book.value.map(item => [item.target_id, item]));
  assert.equal(byTarget.get("schwab/cash_acct").broker_account_type, "cash", "CASH account_facts normalizes to cash");
  assert.equal(byTarget.get("schwab/margin_acct").broker_account_type, "margin", "MARGIN account_facts normalizes to margin");
  assert.equal("broker_account_type" in byTarget.get("schwab/malformed_acct"), false, "unrecognized broker_account_type is omitted");
  assert.equal("broker_account_type" in byTarget.get("schwab/absent_acct"), false, "absent broker_account_type is omitted");

  // Overview config_drift projection from stored readbacks9a: empty -> source_unavailable; all match -> known(0); partial drift -> partial(1).
  const cfgTwo = {
    ok: true,
    value: {
      revision: 7,
      options: {
        schwab: [
          { key: "a", label: "A", target_name: "a", broker_environment: "live", account_selector: "1111" },
          { key: "b", label: "B", target_name: "b", broker_environment: "live", account_selector: "2222" },
        ],
      },
    },
  };
  const emptyPerf = {
    range: "6M", history: { first_date: null }, return_basis: { kind: "unavailable", per_target: {} },
    equity: unknown("source_unavailable", coverage("unavailable", 0, 2, ["source_unavailable"])),
  };
  const baseOv = { runtimeTargets: {}, config: cfgTwo, facts: { ok: false }, credential: { ok: false }, summary: null, businessDate: "2030-01-08", performance: emptyPerf, now: NOW };
  const uncheckedOv = overviewProjection({ ...baseOv, readbacks9a: {} });
  assert.equal(uncheckedOv.totals.config_drift.status, "unknown");
  assert.equal(uncheckedOv.totals.config_drift.reason, "source_unavailable");

  const makeRb = (suffix, status) => ({
    saved_revision: 7,
    identity: { broker_environment: "live", account_suffix: suffix },
    read_at: "2030-01-08T14:55:00Z",
    overall: status,
    observed_deployment: { data_status: "ready", observed_at: "2030-01-08T14:55:00Z", ttl_seconds: 3600 },
    comparisons: {
      saved_vs_platform: { status, compared_fields: ["enabled"], mismatched_fields: status === "drift" ? ["enabled"] : [] },
      platform_vs_observed: { status: "match", compared_fields: ["execution_mode"], mismatched_fields: [] },
      saved_vs_observed: { status: "match", compared_fields: ["execution_mode"], mismatched_fields: [] },
    },
  });
  const syncedOv = overviewProjection({ ...baseOv, readbacks9a: { "schwab/a": makeRb("1111", "match"), "schwab/b": makeRb("2222", "match") } });
  assert.equal(syncedOv.totals.config_drift.status, "known");
  assert.deepEqual(syncedOv.totals.config_drift.value, { count: 0, target_ids: [] });
  assert.equal(syncedOv.book.value[0].config.state, "synced");

  const partialDriftOv = overviewProjection({ ...baseOv, readbacks9a: { "schwab/a": makeRb("1111", "drift") } });
  assert.equal(partialDriftOv.totals.config_drift.status, "partial");
  assert.deepEqual(partialDriftOv.totals.config_drift.value, { count: 1, target_ids: ["schwab/a"] });
  assert.equal(partialDriftOv.book.value.find(r => r.target_id === "schwab/a").config.state, "drift");
}
