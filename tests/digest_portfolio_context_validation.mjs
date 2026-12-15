import assert from "node:assert/strict";
import {
  DIGEST_PORTFOLIO_CONTEXT_PATH,
  DIGEST_PORTFOLIO_CONTEXT_SCHEMA,
  buildPortfolioContext,
  digestPortfolioContextResponse,
} from "../web/strategy-switch-console/application/digest_portfolio_context/http.js";
import {
  computePortfolioDigestMetrics,
  parseOverviewFxToBase,
  readColdSafePortfolioSnapshot,
} from "../web/strategy-switch-console/application/digest_portfolio_context/live_snapshot.js";
import { buildFlowDiagnostics } from "../web/strategy-switch-console/application/digest_portfolio_context/diagnostics.js";
import { mirrorExternalFlowsToKv, readAccountCashFlows } from "../web/strategy-switch-console/application/runtime_control_config/http.js";
import { buildObservedCurves, readCohortHistories } from "../web/strategy-switch-console/application/desk/performance.js";
import { projectAccountFactsHistoryPositions } from "../web/strategy-switch-console/account_facts.js";
import { DESK_READ_DO_PATH } from "../web/strategy-switch-console/kv_directory.js";
import { resetDigestFxFallback } from "../web/strategy-switch-console/worker_deps.js";
import worker, { RuntimeInstances, __test } from "../web/strategy-switch-console/worker.js";

const TOKEN = "synthetic_digest_portfolio_context_read_token_0001";
const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const DAY = "2026-12-03";
const OTHER_TOKEN_NAMES = [
  "BINANCE_DIGEST_READ_TOKEN", "BINANCE_ACCOUNT_FACTS_SYNC_TOKEN", "ACCOUNT_FACTS_SYNC_TOKEN",
  "IBKR_ACCOUNT_FACTS_SYNC_TOKEN", "SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN", "FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN",
  "RECONCILIATION_RECOVERY_SYNC_TOKEN", "RECONCILIATION_RECOVERY_CONTROLLER_TOKEN",
  "STRATEGY_SWITCH_SYNC_TOKEN", "SESSION_SECRET", "RUNTIME_SETTINGS_DISPATCH_TOKEN",
];
const BASE_ENV = Object.freeze({
  DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: TOKEN,
  SESSION_SECRET: "synthetic_session_secret_000000000000000001",
  BINANCE_DIGEST_READ_TOKEN: "synthetic_binance_digest_read_token_0000001",
});

assert.match(TOKEN, /^[A-Za-z0-9_-]{32,256}$/);
assert.equal(DIGEST_PORTFOLIO_CONTEXT_PATH, "/api/internal/digest-portfolio-context");
assert.equal(DIGEST_PORTFOLIO_CONTEXT_SCHEMA, "qsl.digest_portfolio_context.v1");

function happyDeps(overrides = {}) {
  return {
    now: () => NOW,
    readRiskSummary: () => ({
      risk_tier: "balanced_compounding", exposure_pct: 65, risk_state: "normal",
      account_id: "acct-secret", broker_name: "SecretBroker", email: "secret@example.com",
    }),
    readPerformanceSummary: () => ({ return_1d_pct: 0.48, return_30d_pct: 3.18, drawdown_pct: -1.2 }),
    readFxToBase: () => ({ base_currency: "USD", fx_to_base: { HKD: 0.128205, USDT: 1, EUR: 0.92 } }),
    readCredentialExpiryDays: () => [45, 10, 2, 2, -1],
    ...overrides,
  };
}

function makeRequest({ day = DAY, method = "GET", authorization = `Bearer ${TOKEN}` } = {}) {
  const url = new URL(`https://console.example${DIGEST_PORTFOLIO_CONTEXT_PATH}`);
  if (day !== null) url.searchParams.set("business_day", day);
  return new Request(url, { method, headers: authorization === null ? {} : { Authorization: authorization } });
}

async function call(options = {}, overrides = {}) {
  const request = makeRequest(options);
  const response = await digestPortfolioContextResponse(
    request, overrides.env ?? BASE_ENV, new URL(request.url), overrides.deps ?? happyDeps(),
  );
  const text = await response.text();
  return { response, text, body: JSON.parse(text) };
}

function expectError(result, status, error) {
  assert.equal(result.response.status, status, result.text);
  assert.equal(result.response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(result.body, { ok: false, error });
}

// Method guard.
expectError(await call({ method: "POST" }), 405, "method_not_allowed");
expectError(await call({ method: "DELETE" }), 405, "method_not_allowed");

// Dedicated token isolation: missing, weak, non-string and every reused privileged token.
for (const [label, env] of [
  ["missing", { SESSION_SECRET: BASE_ENV.SESSION_SECRET }],
  ["weak", { DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: "too-short" }],
  ["non-string", { DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: 12345678901234567890123456789012 }],
  ...OTHER_TOKEN_NAMES.map((name) => [`reused:${name}`, {
    DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: TOKEN, [name]: TOKEN,
  }]),
]) {
  const result = await call({}, { env });
  expectError(result, 503, "digest_portfolio_context_unavailable");
  assert.equal(result.text.includes(TOKEN), false, label);
}

// Bearer header must match exactly; comparisons are constant time.
for (const [label, authorization] of [
  ["missing", null],
  ["wrong", "Bearer synthetic_wrong_read_token_000000000000000001"],
  ["no-prefix", TOKEN],
  ["extra-space", `Bearer  ${TOKEN}`],
]) {
  const result = await call({ authorization });
  expectError(result, 401, "digest_portfolio_context_unauthorized");
  assert.equal(result.text.includes(TOKEN), false, label);
}

// Strict SGT business-day window.
for (const day of [null, "", "2026-2-3", "20261203", "2026-02-30", "2025-13-01", "2026-12-04"]) {
  expectError(await call({ day }), 400, "digest_portfolio_context_window_invalid");
}

// Happy path: closed shape, sanitized projection, private caching and no leakage.
{
  const result = await call();
  assert.equal(result.response.status, 200);
  assert.deepEqual(Object.keys(result.body).sort(),
    ["as_of", "business_day", "ok", "portfolio_context", "schema_version"]);
  assert.deepEqual(result.body, {
    ok: true,
    schema_version: DIGEST_PORTFOLIO_CONTEXT_SCHEMA,
    business_day: DAY,
    as_of: "2026-12-04T12:00:00.000Z",
    portfolio_context: {
      risk_tier: "balanced_compounding",
      exposure_pct: 65,
      risk_state: "normal",
      return_1d_pct: 0.48,
      return_30d_pct: 3.18,
      drawdown_pct: -1.2,
      base_currency: "USD",
      fx_to_base: { HKD: 0.128205, USDT: 1, EUR: 0.92 },
      attention_items: [
        { kind: "credential_expiry", days_remaining: 2 },
        { kind: "credential_expiry", days_remaining: 2 },
        { kind: "credential_expiry", days_remaining: 10 },
      ],
    },
  });
  assert.equal(result.response.headers.get("Content-Type"), "application/json; charset=utf-8");
  assert.equal(result.response.headers.get("Cache-Control"), "private, no-store");
  for (const secret of [TOKEN, BASE_ENV.SESSION_SECRET, BASE_ENV.BINANCE_DIGEST_READ_TOKEN,
    "acct-secret", "SecretBroker", "secret@example.com"]) {
    assert.equal(result.text.includes(secret), false, `leaked ${secret}`);
  }
}

// One failing source omits only its fields; the rest of the projection survives.
{
  const result = await call({}, { deps: happyDeps({
    readPerformanceSummary: () => { throw new Error("raw SECRET performance failure"); },
  }) });
  assert.equal(result.response.status, 200);
  const context = result.body.portfolio_context;
  assert.equal(context.risk_tier, "balanced_compounding");
  assert.equal(context.base_currency, "USD");
  assert.equal(context.attention_items.length, 3);
  for (const field of ["return_1d_pct", "return_30d_pct", "drawdown_pct"]) {
    assert.equal(field in context, false, field);
  }
  assert.equal(result.text.includes("raw SECRET performance failure"), false);
}

// NaN, Infinity, unknown/non-exact enums, invalid FX base_currency, non-int expiry and oversized countdowns fail closed.
{
  const result = await call({}, { deps: happyDeps({
    readRiskSummary: () => ({ risk_tier: "not_a_tier", exposure_pct: Infinity, risk_state: "HALTED" }),
    readPerformanceSummary: () => ({ return_1d_pct: NaN, return_30d_pct: Infinity, drawdown_pct: true }),
    readFxToBase: () => ({
      base_currency: "eur",
      fx_to_base: { GBP: 1.18, JPY: 0.0068 },
    }),
    readCredentialExpiryDays: () => [31, -1, 1.5, { days_remaining: 3 }, 0],
  }) });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.portfolio_context, {
    attention_items: [{ kind: "credential_expiry", days_remaining: 0 }],
  });
}

// Every source unavailable still returns the closed empty context.
{
  const fail = () => { throw new Error("raw SECRET unavailable"); };
  const result = await call({}, { deps: {
    now: () => NOW, readRiskSummary: fail, readPerformanceSummary: fail,
    readFxToBase: fail, readCredentialExpiryDays: fail,
  } });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.portfolio_context, {});
  assert.equal(result.text.includes("raw SECRET unavailable"), false);
}

// Pure helper: strict field types, direct FX map support, sorted and capped attention.
assert.deepEqual(buildPortfolioContext(), {});
assert.deepEqual(buildPortfolioContext({
  risk: { risk_tier: "growth", exposure_pct: true, risk_state: "halted" },
  performance: { return_1d_pct: "1", return_30d_pct: 0, drawdown_pct: -0 },
  fx: { HKD: 0.13, USD: -1, EUR: 0, US: 1, USDT: "1" },
  credentialExpiryDays: [30, 0, { days_remaining: 5 }],
}), {
  risk_tier: "growth",
  risk_state: "halted",
  return_30d_pct: 0,
  drawdown_pct: -0,
  base_currency: "USD",
  fx_to_base: { HKD: 0.13 },
  attention_items: [
    { kind: "credential_expiry", days_remaining: 0 },
    { kind: "credential_expiry", days_remaining: 30 },
  ],
});
assert.deepEqual(buildPortfolioContext({
  risk: { risk_tier: " growth ", risk_state: "HALTED" },
  fx: { base_currency: "eur", fx_to_base: { GBP: 1.18 } },
}), {});
assert.deepEqual(buildPortfolioContext({
  risk: { exposure_pct: 100 }, performance: {}, fx: {}, credentialExpiryDays: [],
}), { exposure_pct: 100 });
assert.deepEqual(buildPortfolioContext({ risk: { exposure_pct: 101 }, fx: { USD: 0 } }), {});
const capped = buildPortfolioContext({
  credentialExpiryDays: Array.from({ length: 15 }, (_, index) => 29 - index),
});
assert.deepEqual(capped.attention_items.map((item) => item.days_remaining),
  [15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);

// Worker-level E2E: the real route over a cold RuntimeInstances read-only
// trap. The credential read must reach only DESK_READ_DO_PATH and never
// initialize storage or issue DDL/writes.
{
  const statements = [];
  const writes = [];
  const fetchedPaths = [];
  const cursor = (rows = []) => Object.assign(rows, { toArray: () => rows, one: () => rows[0] });
  const coldRuntime = (credentialRow = null) => {
    const sql = {
      exec(statement, ...bindings) {
        statements.push(statement);
        if (typeof statement !== "string" || !/^\s*SELECT\b/i.test(statement) || statement.includes(";")) {
          writes.push(statement);
          throw new Error("cold_runtime_write_blocked");
        }
        if (credentialRow && /FROM\s+credential_maintenance_metadata\b/i.test(statement)) {
          return cursor([credentialRow]);
        }
        return cursor();
      },
    };
    const trapWrite = (op) => async () => { writes.push(op); throw new Error("cold_runtime_storage_blocked"); };
    const storage = {
      sql,
      get: trapWrite("storage.get"),
      list: trapWrite("storage.list"),
      put: trapWrite("storage.put"),
      delete: trapWrite("storage.delete"),
      deleteAll: trapWrite("storage.deleteAll"),
      setAlarm: trapWrite("storage.setAlarm"),
      deleteAlarm: trapWrite("storage.deleteAlarm"),
      transaction: trapWrite("storage.transaction"),
      transactionSync() { writes.push("storage.transactionSync"); throw new Error("cold_runtime_storage_blocked"); },
    };
    const instance = new RuntimeInstances({ storage, id: { toString: () => "runtime-instances" } }, {});
    return {
      instance,
      namespace: {
        idFromName: () => ({ name: "runtime-instances" }),
        get: () => ({
          fetch: (url, init) => {
            fetchedPaths.push(new URL(url).pathname);
            return instance.fetch(new Request(url, init));
          },
        }),
      },
    };
  };

  const runtime = coldRuntime();
  const env = {
    ...BASE_ENV,
    DIGEST_PORTFOLIO_RISK_JSON: JSON.stringify({
      risk_tier: "balanced_compounding", exposure_pct: 40, risk_state: "normal",
    }),
    DIGEST_FX_TO_BASE_JSON: JSON.stringify({ base_currency: "USD", fx_to_base: { HKD: 0.128205 } }),
    STRATEGY_SWITCH_RUNTIME_INSTANCES: runtime.namespace,
  };
  const callRoute = (authorization, targetEnv = env) => worker.fetch(new Request(
    `https://console.example${DIGEST_PORTFOLIO_CONTEXT_PATH}?business_day=2026-12-03`,
    { headers: authorization === null ? {} : { Authorization: authorization } },
  ), targetEnv, {});

  const authorized = await callRoute(`Bearer ${TOKEN}`);
  assert.equal(authorized.status, 200, await authorized.clone().text());
  assert.equal(authorized.headers.get("Cache-Control"), "private, no-store");
  const body = await authorized.json();
  assert.deepEqual(Object.keys(body).sort(),
    ["as_of", "business_day", "ok", "portfolio_context", "schema_version"]);
  assert.equal(body.ok, true);
  assert.equal(body.schema_version, DIGEST_PORTFOLIO_CONTEXT_SCHEMA);
  assert.equal(body.business_day, DAY);
  assert.deepEqual(body.portfolio_context, {
    risk_tier: "balanced_compounding",
    exposure_pct: 40,
    risk_state: "normal",
    base_currency: "USD",
    fx_to_base: { HKD: 0.128205 },
  });
  assert.equal(runtime.instance.storageInitialized, false, "cold storage stays uninitialized");
  assert.deepEqual(writes, [], "no storage writes or DDL");
  assert.deepEqual(fetchedPaths, [DESK_READ_DO_PATH], "credential read must hit DESK_READ_DO_PATH");
  assert.ok(statements.length > 0 && statements.every(statement => /^\s*SELECT\b/i.test(statement)),
    "cold reads issue SELECT only");

  // Seeded credential expiry row surfaces attention_items via DESK_READ_DO_PATH with zero writes.
  const tenDaysIso = new Date(Date.now() + 10 * 86400000 - 30000).toISOString();
  const seededRuntime = coldRuntime({ revision: 2, expires_at: tenDaysIso, last_rotated_at: null });
  const seededRes = await callRoute(`Bearer ${TOKEN}`, { ...env, STRATEGY_SWITCH_RUNTIME_INSTANCES: seededRuntime.namespace });
  assert.equal(seededRes.status, 200);
  const seededBody = await seededRes.json();
  assert.deepEqual(seededBody.portfolio_context.attention_items, [{ kind: "credential_expiry", days_remaining: 10 }]);
  assert.equal(seededRuntime.instance.storageInitialized, false, "seeded cold read keeps storage uninitialized");
  assert.deepEqual(writes, [], "seeded cold read performs zero writes");
  assert.equal(fetchedPaths.at(-1), DESK_READ_DO_PATH);

  const unauthorized = await callRoute("Bearer synthetic_wrong_read_token_000000000000000001");
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await unauthorized.json(), { ok: false, error: "digest_portfolio_context_unauthorized" });

  const unavailable = await callRoute(`Bearer ${TOKEN}`, { STRATEGY_SWITCH_RUNTIME_INSTANCES: runtime.namespace });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { ok: false, error: "digest_portfolio_context_unavailable" });

  assert.equal(runtime.instance.storageInitialized, false, "rejected requests never initialize storage");
  assert.deepEqual(writes, [], "rejected requests never write");

  // Error & edge-case coverage: unbound DO vs configured DO error, malformed env JSON, date-only expiry.
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    assert.deepEqual(await __test.digestCredentialExpiryDays({}), []);
    assert.equal(warnings.length, 0, "unbound DO binding must not warn");

    const failingEnv = {
      ...env,
      DIGEST_PORTFOLIO_RISK_JSON: "{bad-json-secret-value",
      DIGEST_FX_TO_BASE_JSON: "[]",
      STRATEGY_SWITCH_RUNTIME_INSTANCES: {
        idFromName: () => "runtime-instances",
        get: () => ({ fetch: async () => { throw new Error("synthetic_do_outage"); } }),
      },
    };
    await assert.rejects(__test.digestCredentialExpiryDays(failingEnv), /runtime_instances_unavailable/);
    assert.ok(warnings.some((entry) => entry[0] === "digest_portfolio_context_credential_read_failed"));

    warnings.length = 0;
    const degradedRes = await callRoute(`Bearer ${TOKEN}`, failingEnv);
    assert.equal(degradedRes.status, 200);
    const degradedBody = await degradedRes.json();
    assert.deepEqual(degradedBody.portfolio_context, {});
    assert.ok(warnings.some((entry) => entry[0] === "digest_portfolio_context_env_invalid" && entry[1] === "DIGEST_PORTFOLIO_RISK_JSON"));
    assert.ok(warnings.some((entry) => entry[0] === "digest_portfolio_context_env_invalid" && entry[1] === "DIGEST_FX_TO_BASE_JSON"));
    assert.ok(warnings.some((entry) => entry[0] === "digest_portfolio_context_credential_read_failed"));
    assert.equal(warnings.flat().some((part) => String(part).includes("bad-json-secret-value")), false,
      "warnings must never leak raw env values");

    const dateOnlyIso = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const dateOnlyDays = await __test.digestCredentialExpiryDays({
      STRATEGY_SWITCH_RUNTIME_INSTANCES: {
        idFromName: () => "runtime-instances",
        get: () => ({ fetch: async () => Response.json({ expires_at: dateOnlyIso }) }),
      },
    });
    assert.equal(dateOnlyDays.length, 1);
    assert.ok(dateOnlyDays[0] >= 6 && dateOnlyDays[0] <= 7);
  } finally {
    console.warn = originalWarn;
  }
}

// Only withdrawals inside matched portfolio intervals explain the adjusted drawdown.
{
  const targets = ["schwab", "ibkr"].map(platform => ({ platform, id: platform + "/example", config: {} }));
  const dates = ["2026-09-29", "2026-09-30", "2026-10-01"];
  const point = (date, value = 100) => ({ date, value, observed_at: date + "T22:21:00Z" });
  const member = (target, points) => ({ target_id: target.id, platform: target.platform, series: [{ currency: "USD", points }] });
  const ibkr = member(targets[1], dates.map(date => point(date)));
  for (const [start, end, matched] of [[0, 1, true], [1, 2, true], [0, 2, false]]) {
    const schwab = member(targets[0], [point(dates[start]), point(dates[end], 50)]);
    const flows = ["22:20:59", "22:21:01"].map(time => ({
      date: dates[end], effective_at: dates[end] + "T" + time + "Z", type: "withdrawal", currency: "USD", amount: 50,
    }));
    const { portfolio } = await buildFlowDiagnostics({ targets, members: [schwab, ibkr], cashFlowsByTarget: { "schwab/example": flows } });
    assert.equal(portfolio.raw.drawdown_pct, matched ? -25 : 0);
    assert.equal(portfolio.flow_adjusted.drawdown_pct, 0);
    assert.equal(portfolio.flows_in_peak_to_last_window.flow_count, matched ? 1 : 0);
  }
}

// Schwab reads balances before positions. A withdrawal between the two arrives in the next backfill.
{
  const option = { key: "example", target_name: "example", service_name: "synthetic-service",
    deployment_selector: "example", account_selector: "live", account_scope: "live", broker_environment: "live" };
  const binding = { ...option, platform: "schwab", account_key: option.key, target_id: "synthetic-target",
    broker_account_hash: "synthetic-account-hash", source_binding: { kind: "deployment_runtime_account", id: "a".repeat(64) } };
  const days = ["2026-09-29", "2026-09-30", "2026-10-01"].map((date, i) => ({
    target_id: binding.target_id, source_binding_id: binding.source_binding.id, account_scope: "live", observation_date: date,
    payload: {
      schema_version: "schwab_account_snapshot_history.v1", snapshot_schema_version: "schwab_account_snapshot.v1",
      target_id: binding.target_id, source_binding: { ...binding.source_binding, status: "bound" }, account_scope: "live",
      account_hash: binding.broker_account_hash, observation_date: date, snapshot_atomic: false,
      observed_started_at: date + "T22:21:00Z", observed_finished_at: date + "T22:21:03Z",
      broker_reported_balances: [{ currency: "USD", net_assets: i === 2 ? "50" : "100",
        source_tag: "liquidationValue", currency_source: "owner_confirmed" }], cash: [],
    },
  }));
  Object.assign(days[1].payload, {
    broker_reported_positions_scope: "stocks_only", broker_reported_positions_complete: true,
    broker_reported_positions: [{ symbol: "FAKE", quantity: "1", market_value: "10", currency: "USD" }],
  });
  const members = await readCohortHistories({}, { command: async () => ({ ok: true, days }) }, {
    config: { value: { options: { schwab: [option] } } },
    facts: { ok: true, bindings: { bindings: [binding] }, model: { accounts: [
      { platform: "schwab", account_key: option.key, binding_status: "bound" },
    ] } },
  });
  const flow = { date: "2026-09-30", effective_at: "2026-09-30T22:21:02Z", type: "withdrawal", currency: "USD", amount: 50 };
  const curves = buildObservedCurves(members, { "schwab/example": [flow] });
  for (const curve of [curves.by_target["schwab/example"], curves.portfolio]) {
    assert.deepEqual(curve.indexed, ["100", "100", "100"]);
    assert.equal(curve.day_change.ratio, "0");
  }
  assert.equal(projectAccountFactsHistoryPositions({ days, binding })[1].observed_finished_at, "2026-09-30T22:21:03Z");
}

// A Schwab withdrawal after the snapshot belongs to the next actual valuation.
{
  const target = { id: "schwab/example", platform: "schwab", key: "example", config: {} };
  const point = (day, value) => ({ date: day, value, observed_at: day + "T22:17:00Z" });
  const points = [point("2026-09-28", 100), point("2026-09-29", 100), point("2026-09-30", 50)];
  const cash = { type: "withdrawal", currency: "USD", amount: 50 };
  for (const [at, series] of [
    ["2026-09-29T23:00:00Z", points],
    ["2026-09-29T22:17:00.001Z", points],
    ["2026-09-30T00:00:00Z", points],
    ["2026-09-30T22:17:00Z", points],
    ["2026-09-29T23:00:00Z", [points[1], point("2026-10-02", 50)]],
    ["2026-09-29T22:16:59Z", [points[0], point("2026-09-29", 50), points[2]]],
  ]) {
    const kv = new Map();
    const readConfigJson = async (_, key) => kv.get(key);
    const writeConfigJson = async (_, key, rows) => kv.set(key, rows);
    const mirror = record => mirrorExternalFlowsToKv({}, {
      targetId: target.id, readConfigJson, writeConfigJson,
      externalFlow: { windows: [{ source: "schwab_transactions", currency: "USD", records: [
        { ...record, source_ref: "a".repeat(64), type: "transfer_out", amount: "-50" },
      ] }] },
    });
    await mirror({ effective_at: at });
    await mirror({ effective_date: at.slice(0, 10) });
    const cashFlowsByTarget = await readAccountCashFlows({}, [target.id], readConfigJson);
    assert.equal(cashFlowsByTarget[target.id][0].effective_at, at);
    const members = [{ target_id: target.id, platform: "schwab", series: [{ currency: "USD", points: series }] }];
    const data = { targets: [target], members, cashFlowsByTarget };
    const curves = buildObservedCurves(members, cashFlowsByTarget);
    assert.deepEqual(curves.by_target[target.id].indexed.map(Number), series.map(() => 100));
    assert.equal(curves.by_target[target.id].day_change.amount, "0");
    const { return_1d_from: _from, history_start: _start, ...perf } = computePortfolioDigestMetrics({ ...data, nowMs: Date.parse(`${series.at(-1).date}T00:00:00Z`) }).performance;
    assert.deepEqual(perf,
      { return_1d_pct: 0, return_1d_as_of: series.at(-1).date, drawdown_pct: 0 });
    const details = await buildFlowDiagnostics(data);
    assert.equal(details.accounts[0].flow_adjusted.drawdown_pct, 0);
    assert.equal(details.accounts[0].flows.in_history_range_count, 1);
    assert.equal(details.portfolio.flows_in_peak_to_last_window.flow_count, 1);
  }
  const members = [{ target_id: target.id, series: [{ currency: "USD", points }] }];
  const curve = flow => buildObservedCurves(members, { [target.id]: [{ ...cash, ...flow }] }).portfolio;
  assert.deepEqual(curve({ date: "2026-09-30" }).indexed.map(Number), [100, 100, 100]);
  assert.deepEqual(curve({ date: "2026-09-30", effective_at: "2026-09-30T23:00:00Z" }).indexed.map(Number), [100, 100, 50]);
}

// Live snapshot helpers: FX inversion, multi-currency live equity cohort, observed returns & drawdown, and readLiveSnapshot wiring.
{
  const parsedFx = parseOverviewFxToBase({ base: "USD", rates: { HKD: 8, SGD: 1.25, KRW: 1400, BAD: 0, lower: 2 } });
  assert.equal(parsedFx.base_currency, "USD");
  assert.equal(parsedFx.fx_to_base.HKD, 0.125);
  assert.equal(parsedFx.fx_to_base.SGD, 0.8);
  assert.equal(parsedFx.fx_to_base.KRW, 1 / 1400, "preserves full IEEE-754 precision for high-rate currencies");
  assert.equal("BAD" in parsedFx.fx_to_base, false);
  assert.equal("lower" in parsedFx.fx_to_base, false);
  assert.equal(parseOverviewFxToBase({ base: "EUR", rates: { USD: 1.1 } }), undefined);

  const targets = [
    { id: "ibkr/a", platform: "ibkr", key: "a", config: { broker_environment: "live", account_selector: "U00000001" } },
    { id: "longbridge/hk", platform: "longbridge", key: "hk", config: { broker_environment: "live", account_selector: "hk" } },
    { id: "longbridge/paper", platform: "longbridge", key: "paper", config: { broker_environment: "PAPER", account_selector: "paper" } },
    { id: "ibkr/du", platform: "ibkr", key: "du", config: { account_selector: "DU0000001" } },
    { id: "binance/spot", platform: "binance", key: "spot", config: { broker_environment: "live" } },
  ];
  const factsModel = {
    accounts: [
      { platform: "ibkr", account_key: "a", binding_status: "bound", identity_mismatch: false, data_status: "fresh", balances: [{ currency: "USD", net_assets: "1000.00" }] },
      { platform: "longbridge", account_key: "hk", binding_status: "bound", identity_mismatch: false, data_status: "fresh", balances: [{ currency: "HKD", net_assets: "800.00" }] },
      { platform: "longbridge", account_key: "paper", binding_status: "bound", identity_mismatch: false, data_status: "fresh", balances: [{ currency: "HKD", net_assets: "99999.00" }] },
      { platform: "ibkr", account_key: "du", binding_status: "bound", identity_mismatch: false, data_status: "fresh", balances: [{ currency: "USD", net_assets: "50000.00" }] },
    ],
  };
  const members = [
    {
      target_id: "ibkr/a", platform: "ibkr", failure: null,
      series: [{ currency: "USD", points: [
        { date: "2026-11-01", value: 1000 },
        { date: "2026-12-02", value: 1100 },
        { date: "2026-12-03", value: 1045 },
      ] }],
    },
    {
      target_id: "longbridge/hk", platform: "longbridge", failure: null,
      series: [{ currency: "HKD", points: [
        { date: "2026-11-01", value: 800 },
        { date: "2026-12-02", value: 800 },
        { date: "2026-12-03", value: 800 },
      ] }],
    },
    // Paper member must be excluded from live portfolio returns even if passed in members.
    {
      target_id: "ibkr/du", platform: "ibkr", failure: null,
      series: [{ currency: "USD", points: [
        { date: "2026-11-01", value: 50000 },
        { date: "2026-12-02", value: 50000 },
        { date: "2026-12-03", value: 100000 },
      ] }],
    },
  ];
  const metrics = computePortfolioDigestMetrics({ targets, factsModel, members, fxToBase: { HKD: 0.125 }, nowMs: NOW });
  assert.deepEqual(metrics.equity, { total_equity: 1100, currency: "USD", covered_accounts: 2, total_accounts: 2 });
  assert.equal(metrics.performance.return_1d_pct, Number((((1145 / 1200) - 1) * 100).toFixed(4)));
  assert.equal(metrics.performance.return_30d_pct, Number((((1145 / 1100) - 1) * 100).toFixed(4)));
  assert.equal(metrics.performance.drawdown_pct, Number((((1145 / 1200) - 1) * 100).toFixed(4)));

  // A recorded withdrawal must not read as a loss in return or drawdown.
  const flowMetrics = computePortfolioDigestMetrics({ nowMs: NOW,
    targets, factsModel, fxToBase: { HKD: 0.125 },
    members: [{
      target_id: "ibkr/a", platform: "ibkr", failure: null,
      series: [{ currency: "USD", points: [
        { date: "2026-11-01", value: 1000 },
        { date: "2026-12-02", value: 1000 },
        { date: "2026-12-03", value: 500 },
      ] }],
    }],
    cashFlowsByTarget: { "ibkr/a": [{ date: "2026-12-03", type: "withdrawal", amount: 500, currency: "USD" }] },
  });
  assert.equal(flowMetrics.performance.drawdown_pct, 0);
  assert.equal(flowMetrics.performance.return_1d_pct, 0);
  // Both legs use their own USD multiplier. Include a deposit between observations.
  const mixedFlows = {
    "longbridge/hk": [
      { date: "2026-11-12", type: "deposit", amount: 125, currency: "SGD", fx_conversion: { to: "HKD", rate: 6.4 } },
      { date: DAY, type: "withdrawal", amount: 100, currency: "USD", fx_conversion: { to: "HKD", rate: 8 } },
    ],
  };
  const cross = {
    targets, factsModel, fxToBase: { HKD: 0.125, SGD: 0.8 },
    members: [{ ...members[1], series: [{ currency: "HKD", points: [
      { date: "2026-11-01", value: 800 }, { date: "2026-12-02", value: 1600 }, { date: DAY, value: 800 },
    ] }] }],
    cashFlowsByTarget: mixedFlows,
  };
  assert.deepEqual(computePortfolioDigestMetrics({ ...cross, nowMs: NOW }).performance, {
    return_1d_pct: 0, return_1d_as_of: DAY, return_30d_pct: 0, drawdown_pct: 0,
  });
  const diagnostics = await buildFlowDiagnostics(cross);
  const account = diagnostics.accounts.find(a => a.platform === "longbridge" && a.in_digest_cohort);
  assert.equal(account.flow_adjusted.drawdown_pct, 0);
  assert.equal(account.flows_in_peak_to_last_window.flows[0].pct_of_equity, 100);
  assert.equal(diagnostics.portfolio.flow_adjusted.drawdown_pct, 0);

  const rebased = await call({}, { deps: happyDeps({
    readPerformanceSummary: () => undefined,
    readFxToBase: () => ({ base_currency: "HKD", fx_to_base: { USD: 8, SGD: 6.4 } }),
    readLiveSnapshot: (_env, _day, fxToBase) => computePortfolioDigestMetrics({ ...cross, fxToBase, nowMs: NOW }),
  }) });
  assert.equal(rebased.body.portfolio_context.base_currency, "HKD");
  assert.equal(rebased.body.portfolio_context.return_1d_pct, 0);
  assert.equal(rebased.body.portfolio_context.return_30d_pct, 0);
  // total_equity stays in USD (labelled by `currency`, which the digest reads), equal to the USD-base result.
  const usdEquity = computePortfolioDigestMetrics(cross).equity;
  assert.equal(rebased.body.portfolio_context.currency, "USD");
  assert.equal(rebased.body.portfolio_context.total_equity, usdEquity.total_equity);

  const missing = await call({}, { deps: happyDeps({
    readPerformanceSummary: () => undefined,
    readFxToBase: () => ({ HKD: 0.125, SGD: 0 }),
    readLiveSnapshot: (_env, _day, fxToBase) => computePortfolioDigestMetrics({ nowMs: NOW,
      ...cross, fxToBase, cashFlowsByTarget: {
        "longbridge/hk": [...mixedFlows["longbridge/hk"],
          { date: "2026-11-05", type: "deposit", amount: 5, currency: "EUR" }],
      },
    }),
  }) });
  const context = missing.body.portfolio_context;
  assert.equal(context.return_1d_pct, 0, "known USD withdrawal is still deducted");
  const warning = context.attention_items[0];
  // A flow in a currency other than the account's, without a documented conversion, is reported and not applied.
  assert.match(warning.en, /1 .*currency differs from the account currency/);
  assert.equal(context.attention_items[1].kind, "credential_expiry");
  assert.ok(!JSON.stringify(warning).includes("longbridge/hk"));

  const nativeFlow = { date: DAY, type: "withdrawal", amount: 10, currency: "HKD" };
  const allFlows = [...mixedFlows["longbridge/hk"], nativeFlow];
  for (const [fx, flows, count] of [
    [{ SGD: 0.8 }, [nativeFlow], 1],
    [{ SGD: 0.8 }, allFlows, 3],
    [{ base_currency: "HKD", fx_to_base: { SGD: 6.4 } }, allFlows, 3],
  ]) {
    const missingAccount = await call({}, { deps: happyDeps({
      readPerformanceSummary: () => undefined,
      readFxToBase: () => fx,
      readLiveSnapshot: (_env, _day, fxToBase) => computePortfolioDigestMetrics({ nowMs: NOW,
        ...cross, targets: [targets[1]], fxToBase, cashFlowsByTarget: {
          "longbridge/hk": [...flows, { date: "2026-11-01", type: "deposit", amount: 5, currency: "HKD" }],
        },
      }),
    }) });
    const skipped = missingAccount.body.portfolio_context;
    assert.equal(skipped.total_equity, undefined);
    assert.equal(skipped.return_1d_pct, undefined);
    assert.match(skipped.attention_items[0].en, new RegExp(`^${count} .*exchange rate`));
  }

  const rawMetrics = computePortfolioDigestMetrics({ nowMs: NOW,
    targets, factsModel, fxToBase: { HKD: 0.125 },
    members: [{
      target_id: "ibkr/a", platform: "ibkr", failure: null,
      series: [{ currency: "USD", points: [
        { date: "2026-11-01", value: 1000 },
        { date: "2026-12-02", value: 1000 },
        { date: "2026-12-03", value: 500 },
      ] }],
    }],
  });
  assert.equal(rawMetrics.performance.drawdown_pct, -50);

  // Sparse history whose only point <= cutoff is > 7 days stale omits return_30d_pct instead of mislabeling.
  const sparseMetrics = computePortfolioDigestMetrics({ nowMs: NOW,
    targets: [targets[0]],
    factsModel,
    members: [{
      target_id: "ibkr/a", platform: "ibkr", failure: null,
      series: [{ currency: "USD", points: [
        { date: "2026-09-01", value: 800 },
        { date: "2026-12-02", value: 1000 },
        { date: "2026-12-03", value: 1050 },
      ] }],
    }],
    fxToBase: {},
  });
  assert.equal(sparseMetrics.performance.return_1d_pct, 5);
  assert.equal("return_30d_pct" in sparseMetrics.performance, false, "base point older than 7d tolerance omits return_30d_pct");

  // Stale multi-day gap (> 4 days) between the last two points omits return_1d_pct instead of mislabeling.
  const gappedMetrics = computePortfolioDigestMetrics({ nowMs: NOW,
    targets: [targets[0]],
    factsModel,
    members: [{
      target_id: "ibkr/a", platform: "ibkr", failure: null,
      series: [{ currency: "USD", points: [
        { date: "2026-11-20", value: 1000 },
        { date: "2026-12-03", value: 1050 },
      ] }],
    }],
    fxToBase: {},
  });
  assert.equal("return_1d_pct" in gappedMetrics.performance, false, "gap > 4d between last two observations omits return_1d_pct");
  assert.equal(gappedMetrics.performance.drawdown_pct, 0);

  // Last observation older than RETURN_1D_MAX_GAP_DAYS before now: no 1-day return or as-of date.
  const staleMembers = [{
    target_id: "ibkr/a", platform: "ibkr", failure: null,
    series: [{ currency: "USD", points: [
      { date: "2026-12-02", value: 1000 },
      { date: "2026-12-03", value: 1050 },
    ] }],
  }];
  const staleArgs = { targets: [targets[0]], factsModel, members: staleMembers, fxToBase: {} };
  const staleMetrics = computePortfolioDigestMetrics({ ...staleArgs, nowMs: Date.parse("2026-12-08T00:00:00Z") });
  assert.equal("return_1d_pct" in staleMetrics.performance, false, "last observation > 4d before now omits return_1d_pct");
  assert.equal("return_1d_as_of" in staleMetrics.performance, false);
  assert.equal(staleMetrics.performance.drawdown_pct, 0);
  const freshMetrics = computePortfolioDigestMetrics({ ...staleArgs, nowMs: Date.parse("2026-12-07T00:00:00Z") });
  assert.equal(freshMetrics.performance.return_1d_pct, 5);
  assert.equal(freshMetrics.performance.return_1d_as_of, "2026-12-03");
  assert.equal(computePortfolioDigestMetrics(staleArgs).performance.return_1d_pct, undefined, "missing nowMs fails closed");
  const asOfRes = await call({}, {
    deps: { ...happyDeps(), readPerformanceSummary: () => freshMetrics.performance },
  });
  assert.equal(asOfRes.body.portfolio_context.return_1d_as_of, "2026-12-03");
  const badAsOf = await call({}, {
    deps: { ...happyDeps(), readPerformanceSummary: () => ({ return_1d_pct: 1, return_1d_as_of: "12/03" }) },
  });
  assert.equal(badAsOf.body.portfolio_context.return_1d_as_of, undefined);
  const orphanAsOf = await call({}, {
    deps: { ...happyDeps(), readPerformanceSummary: () => ({ return_1d_as_of: "2026-12-03", drawdown_pct: -1 }) },
  });
  assert.equal(orphanAsOf.body.portfolio_context.return_1d_as_of, undefined);

  // Missing FX for foreign account fails closed on that account (covered 1/2, never treats HKD as USD).
  const noFxMetrics = computePortfolioDigestMetrics({ targets, factsModel, members, fxToBase: {}, nowMs: NOW });
  assert.deepEqual(noFxMetrics.equity, { total_equity: 1000, currency: "USD", covered_accounts: 1, total_accounts: 2, fx_missing_accounts: 1 });

  // Integration: digestFxToBase fallback uses overviewFxResponse (cached) and warns cleanly on upstream failure.
  const fxWarnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => fxWarnings.push(args);
  try {
    __test.resetOverviewFxCache();
    const okFx = await __test.digestFxToBase(
      { STRATEGY_SWITCH_CONFIG: {} },
      async () => new Response(JSON.stringify({ base: "USD", rates: { HKD: 8, SGD: 1.25 } }), { status: 200 }),
    );
    assert.deepEqual(okFx, { base_currency: "USD", fx_to_base: { HKD: 0.125, SGD: 0.8 } });

    // Regression: passing a business-day string as 2nd arg (via readOptional(deps.readFxToBase, env, day))
    // must never override fetchImpl with a string; verify through digestPortfolioContextResponse + digestPortfolioContextDeps.
    const origGlobalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ base: "USD", rates: { HKD: 8, SGD: 1.25 } }), { status: 200 });
    try {
      __test.resetOverviewFxCache();
      const wiredDeps = __test.digestPortfolioContextDeps();
      const viaDeps = await digestPortfolioContextResponse(
        makeRequest(),
        { ...BASE_ENV, STRATEGY_SWITCH_CONFIG: {} },
        new URL(`https://console.example${DIGEST_PORTFOLIO_CONTEXT_PATH}?business_day=${DAY}`),
        { ...wiredDeps, now: () => NOW, readLiveSnapshot: () => undefined, readCredentialExpiryDays: () => [] },
      );
      assert.equal(viaDeps.status, 200);
      const viaDepsBody = await viaDeps.json();
      assert.deepEqual(viaDepsBody.portfolio_context, { base_currency: "USD", fx_to_base: { HKD: 0.125, SGD: 0.8 } });
      // Also verify direct non-function 2nd argument falls back to global fetch cleanly.
      __test.resetOverviewFxCache();
      const nonFnArg = await __test.digestFxToBase({ STRATEGY_SWITCH_CONFIG: {} }, DAY);
      assert.deepEqual(nonFnArg, { base_currency: "USD", fx_to_base: { HKD: 0.125, SGD: 0.8 } });
    } finally {
      globalThis.fetch = origGlobalFetch;
    }

    __test.resetOverviewFxCache();
    resetDigestFxFallback();
    const failedFx = await __test.digestFxToBase(
      { STRATEGY_SWITCH_CONFIG: {} },
      async () => { throw new Error("upstream_down"); },
    );
    assert.equal(failedFx, undefined);
    assert.ok(fxWarnings.some(entry => entry[0] === "digest_portfolio_context_fx_fetch_failed"), "FX fetch failures emit sanitized warning");
  } finally {
    console.warn = origWarn;
    __test.resetOverviewFxCache();
  }

  // Integration: readColdSafePortfolioSnapshot reads KV + DESK_READ_DO_PATH with zero writes.
  const doCalls = [];
  const coldEnv = {
    ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    STRATEGY_SWITCH_CONFIG: {
      get: async () => null,
    },
    STRATEGY_SWITCH_RUNTIME_INSTANCES: {
      idFromName: () => "runtime-instances",
      get: () => ({ fetch: async () => new Response("{}", { status: 200 }) }),
    },
  };
  const SB_ID = "1".repeat(64);
  const makeSnap = (obsDate, amount, finishedAt) => ({
    schema_version: "firstrade_account_snapshot_history.v1",
    snapshot_schema_version: "firstrade_account_snapshot.v1",
    account_scope: "live",
    target_id: "fake-0",
    broker_account_id: "fake-native-0",
    source_binding: { id: SB_ID, kind: "deployment_runtime_account", status: "bound" },
    observed_started_at: new Date(Date.parse(finishedAt) - 60000).toISOString(),
    observed_finished_at: finishedAt,
    observation_date: obsDate,
    snapshot_atomic: false,
    broker_reported_balances: [{ currency: "USD", net_assets: amount }],
    cash: [],
  });
  const liveSnap = await readColdSafePortfolioSnapshot(coldEnv, {
    now: () => NOW,
    options: async () => ({
      revision: 1,
      options: {
        firstrade: [{
          key: "fake-0", target_name: "target0", service_name: "fake-0-service", deployment_selector: "fake-0",
          account_selector: "default", account_scope: "live", broker_environment: "live", supported_domains: ["us_equity"],
        }],
      },
    }),
    factsBindings: async () => ({
      schema_version: "qsl_account_facts_bindings.v1",
      bindings: [{
        platform: "firstrade", account_key: "fake-0", target_name: "target0", service_name: "fake-0-service",
        deployment_selector: "fake-0", account_selector: "default", account_scope: "live",
        target_id: "fake-0", broker_account_id: "fake-native-0", source_binding: { id: SB_ID, kind: "deployment_runtime_account" },
      }],
    }),
    factsStored: async () => new Map([["firstrade:fake-0", makeSnap("2026-12-04", "1234.56", "2026-12-04T11:55:00.000Z")]]),
    command: async (_e, cmd) => {
      doCalls.push(cmd.action);
      if (cmd.action === "account_facts_history_read") {
        return {
          ok: true,
          days: [
            { observation_date: "2026-12-02", target_id: "fake-0", account_scope: "live", source_binding_id: SB_ID, payload: makeSnap("2026-12-02", "1200.00", "2026-12-02T21:00:00.000Z") },
            { observation_date: "2026-12-03", target_id: "fake-0", account_scope: "live", source_binding_id: SB_ID, payload: makeSnap("2026-12-03", "1234.56", "2026-12-03T21:00:00.000Z") },
          ],
        };
      }
      throw new Error(`unexpected command ${cmd.action}`);
    },
  }, { fxToBase: {} });
  assert.deepEqual(doCalls, ["account_facts_history_read"]);
  assert.deepEqual(liveSnap.equity, { total_equity: 1234.56, currency: "USD", covered_accounts: 1, total_accounts: 1 });
  assert.equal(liveSnap.performance.return_1d_pct, Number((((1234.56 / 1200) - 1) * 100).toFixed(4)));
  assert.equal(liveSnap.performance.drawdown_pct, 0);

  // Response merges readLiveSnapshot equity & performance cleanly when direct sources are absent.
  const snapRes = await call({}, {
    deps: {
      now: () => NOW,
      readRiskSummary: () => ({ risk_tier: "growth_compounding", risk_state: "normal" }),
      readPerformanceSummary: () => undefined,
      readFxToBase: () => ({ base_currency: "USD", fx_to_base: { HKD: 0.125 } }),
      readLiveSnapshot: (_e, _d, fxMap) => computePortfolioDigestMetrics({ targets, factsModel, members, fxToBase: fxMap, nowMs: NOW }),
      readCredentialExpiryDays: () => [],
    },
  });
  assert.equal(snapRes.response.status, 200);
  assert.equal(snapRes.body.portfolio_context.total_equity, 1100);
  assert.equal(snapRes.body.portfolio_context.currency, "USD");
  assert.equal(snapRes.body.portfolio_context.covered_accounts, 2);
  assert.equal(snapRes.body.portfolio_context.total_accounts, 2);
  assert.equal(snapRes.body.portfolio_context.return_1d_pct, metrics.performance.return_1d_pct);
  assert.equal(snapRes.body.portfolio_context.return_30d_pct, metrics.performance.return_30d_pct);
}

// Opt-in flow diagnostics: dates, counts and percentages only, with exclusion reasons.
{
  const dTargets = [
    { id: "ibkr/acct-one", platform: "ibkr", key: "acct-one", config: { broker_environment: "live", account_selector: "U00000001" } },
    { id: "schwab/manual", platform: "schwab", key: "manual", config: { broker_environment: "live", account_selector: "manual" } },
    { id: "longbridge/paper", platform: "longbridge", key: "paper", config: { broker_environment: "paper", account_selector: "paper" } },
    { id: "firstrade/short", platform: "firstrade", key: "short", config: { broker_environment: "live", account_selector: "default" } },
  ];
  const dFacts = { accounts: [
    { platform: "ibkr", account_key: "acct-one", binding_status: "bound", data_status: "fresh", balances: [{ currency: "USD", net_assets: "123456.78" }] },
  ] };
  const dMembers = [
    { target_id: "ibkr/acct-one", platform: "ibkr", failure: null, series: [{ currency: "USD", points: [
      { date: "2026-12-01", value: 1000 }, { date: "2026-12-05", value: 1200 },
      { date: "2026-12-06", value: 600 }, { date: "2026-12-07", value: 610 },
    ] }] },
    { target_id: "schwab/manual", platform: "schwab", failure: "read_failed", series: [] },
    { target_id: "longbridge/paper", platform: "longbridge", failure: null, series: [{ currency: "HKD", points: [{ date: "2026-12-01", value: 5 }, { date: "2026-12-02", value: 6 }] }] },
    { target_id: "firstrade/short", platform: "firstrade", failure: null, series: [{ currency: "USD", points: [{ date: "2026-12-07", value: 50 }] }] },
  ];
  const flows = { "ibkr/acct-one": [
    { id: "auto:abc", source_ref: "abc", date: "2026-12-06", type: "withdrawal", amount: 600, currency: "USD", source: "ibkr_flex" },
    { id: "manual:1", date: "2026-12-02", type: "deposit", amount: 10, currency: "USD" },
  ] };
  const diag = await buildFlowDiagnostics({ targets: dTargets, factsModel: dFacts, members: dMembers, fxToBase: {}, cashFlowsByTarget: flows });
  assert.equal(diag.schema_version, "qsl.digest_flow_diagnostics.v1");
  const byPlatform = Object.fromEntries(diag.accounts.map(a => [a.platform, a]));
  const ib = byPlatform.ibkr;
  assert.match(ib.account, /^ibkr:[0-9a-f]{4}$/);
  assert.equal(ib.in_digest_cohort, true);
  assert.equal(ib.in_equity_total, true);
  assert.equal(ib.first_observed_date, "2026-12-01");
  assert.equal(ib.observations, 4);
  assert.equal(ib.raw.peak_date, "2026-12-05");
  assert.equal(ib.raw.drawdown_pct, -49.17);
  assert.equal(ib.flow_adjusted.basis, "cash_flow_adjusted");
  assert.ok(ib.flow_adjusted.drawdown_pct > -2, "withdrawal netted out of drawdown");
  assert.deepEqual(ib.raw.max_daily_change, { date: "2026-12-06", prev_date: "2026-12-05", pct: -50 });
  assert.equal(ib.flows.auto_count, 1);
  assert.equal(ib.flows.auto_withdrawal_count, 1);
  assert.equal(ib.flows.manual_count, 1);
  assert.equal(ib.flows.latest_auto_flow_date, "2026-12-06");
  assert.deepEqual(ib.flows_in_peak_to_last_window.flows, [{ date: "2026-12-06", type: "withdrawal", pct_of_equity: 100 }]);
  assert.equal(ib.max_gap_days, 4);
  assert.equal(byPlatform.schwab.exclusion_reason, "history_failure:read_failed");
  assert.equal(byPlatform.longbridge.exclusion_reason, "paper");
  assert.equal(byPlatform.firstrade.exclusion_reason, "fewer_than_2_observations");
  assert.equal(diag.portfolio.accounts_in_cohort, 1);
  assert.equal(diag.portfolio.raw.drawdown_pct, -49.17);
  assert.ok(diag.portfolio.flow_adjusted.drawdown_pct > -2);
  const text = JSON.stringify(diag);
  for (const secret of ["acct-one", "U00000001", "123456.78", "1200", "manual"]) {
    if (secret === "manual") continue; // "manual_count" key is intentional
    assert.equal(text.includes(secret), false, `diagnostics leak ${secret}`);
  }

  // Endpoint: absent by default, present only with diagnostics=1, and never errors the digest.
  const diagDeps = happyDeps({ readFlowDiagnostics: () => diag });
  const plain = await call({}, { deps: diagDeps });
  assert.equal("diagnostics" in plain.body, false);
  const reqUrl = new URL(`https://console.example${DIGEST_PORTFOLIO_CONTEXT_PATH}?business_day=${DAY}&diagnostics=1`);
  const withDiag = await digestPortfolioContextResponse(
    new Request(reqUrl, { headers: { Authorization: `Bearer ${TOKEN}` } }), BASE_ENV, reqUrl, diagDeps);
  assert.equal(withDiag.status, 200);
  assert.equal((await withDiag.json()).diagnostics.schema_version, "qsl.digest_flow_diagnostics.v1");
  const unavailable = await digestPortfolioContextResponse(
    new Request(reqUrl, { headers: { Authorization: `Bearer ${TOKEN}` } }), BASE_ENV, reqUrl,
    happyDeps({ readFlowDiagnostics: () => { throw new Error("boom"); } }));
  assert.deepEqual((await unavailable.json()).diagnostics, { error: "diagnostics_unavailable" });
  const unauth = await digestPortfolioContextResponse(
    new Request(reqUrl, { headers: { Authorization: "Bearer wrong" } }), BASE_ENV, reqUrl, diagDeps);
  assert.equal(unauth.status, 401);
}

console.log("digest_portfolio_context_validation: PASS");
