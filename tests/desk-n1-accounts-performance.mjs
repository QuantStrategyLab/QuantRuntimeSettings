import assert from "node:assert/strict";
import { coverage, known, partial, unknown } from "../web/strategy-switch-console/application/desk/n1.js";
import { IBKR_ACCOUNT_ID_UNAVAILABLE, accountsProjection, deskAccountsResponse } from "../web/strategy-switch-console/application/desk/accounts.js";
import {
  buildObservedCurves, deskPerformanceResponse, performanceProjection, performanceQuery,
  performanceWindow, decimal,
} from "../web/strategy-switch-console/application/desk/performance.js";
import {
  getPlatformDescriptor, platformDefaultObservationRole, platformExternalFlowSource, platformLabel,
  platformShortCode, platformSupportsHistory,
} from "../web/strategy-switch-console/platform_adapters.js";
import { rangeStart } from "../web/strategy-switch-console/performance_math.js";
import { NOW, account, world, get, body, assertNoPrivate, conforms, golden } from "./desk-n1-fixtures.mjs";

// ---------------------------------------------------------------- C. accounts
{
  const { deps, env } = world();
  const ok = await body(await deskAccountsResponse(get("/api/desk/accounts"), env, deps));
  conforms("accounts", ok);
  const [broker] = ok.brokers.value;
  assert.equal(broker.connectivity.reason, "not_supported");
  assert.equal(broker.heartbeat.reason, "not_supported");
  assert.equal(broker.last_order.reason, "not_supported");
  assert.equal(broker.config.state, "unknown");
  assert.equal(broker.config.drift_count.status, "unknown", "no readback: drift is unknown, never synced/0");
  assert.equal(broker.data_freshness.data_status, "ready");
  assert.deepEqual(broker.credential.expiry, { status: "unknown", reason: "not_supported" }, "no expiry source for this platform");
  assertNoPrivate(ok);
  golden("accounts", "ok", ok);

  const staleWorld = world({ accounts: [account(0, { staleHours: 40 }), account(1)], credential: null });
  const degraded = await body(await deskAccountsResponse(get("/api/desk/accounts"), staleWorld.env, staleWorld.deps));
  conforms("accounts", degraded);
  assert.equal(degraded.brokers.value[0].data_freshness.data_status, "stale");
  golden("accounts", "degraded", degraded);

  const missing = account(1); delete missing.current;
  const partWorld = world({ accounts: [account(0), missing] });
  const partialBody = await body(await deskAccountsResponse(get("/api/desk/accounts"), partWorld.env, partWorld.deps));
  conforms("accounts", partialBody);
  assert.deepEqual(partialBody.brokers.value[0].data_freshness, { data_status: "unavailable", age_seconds: null },
    "one target without a stored snapshot: no ready freshness for the broker");
  golden("accounts", "partial", partialBody);

  const none = world({ accounts: [] });
  const emptyBody = await body(await deskAccountsResponse(get("/api/desk/accounts"), none.env, none.deps));
  conforms("accounts", emptyBody);
  assert.equal(emptyBody.brokers.coverage.state, "verified_empty");
  golden("accounts", "empty", emptyBody);

  const down = world({ config: false });
  const failed = await body(await deskAccountsResponse(get("/api/desk/accounts"), down.env, down.deps));
  conforms("accounts", failed);
  assert.equal(failed.brokers.status, "unknown", "an unreadable configuration is not zero brokers");
  const disabled = world();
  const off = await body(await deskAccountsResponse(get("/api/desk/accounts"), {}, disabled.deps));
  assert.equal(off.brokers.value[0].data_freshness.data_status, "unavailable", "a disabled facts model is not fresh");

  // Authenticated IBKR account refs are the validated native ID (U live, DU
  // paper), or an explicit bilingual unavailable text when the selector is
  // missing or invalid; target IDs stay platform/target_name and other
  // selectors stay masked.
  const ibkrOptions = {
    ibkr: [
      { key: "tqqq", label: "tqqq", target_name: "tqqq", account_scope: "live", account_selector: "U00000001" },
      { key: "soxl", label: "soxl", target_name: "soxl", broker_environment: "paper", account_scope: "paper", account_selector: "DU0000002" },
      { key: "invalid", label: "tqqq", target_name: "invalid", account_selector: "EXAMPLE0003" },
      { key: "unbound", label: "soxl", target_name: "unbound" },
    ],
    firstrade: [
      { key: "fake-9", target_name: "target9", account_selector: "U00000009" },
      { key: "default", target_name: "live_scope", account_scope: "live", account_selector: "default" },
    ],
    binance: [
      { key: "spot", target_name: "spot_main", account_scope: "spot", account_selector: "spot" },
      { key: "acct-bn", target_name: "raw_bn", account_selector: "88776655" },
      { key: "bad-scope", target_name: "bad_scope", account_scope: "99887766", account_selector: "99887766" },
    ],
    longbridge: [
      { key: "hk_slot", target_name: "hk_slot", account_scope: "hk", account_selector: "LB123456" },
      { key: "acct-lb", target_name: "raw_lb", account_selector: "LB123456" },
    ],
    schwab: [
      { key: "paper_slot", target_name: "paper_slot", broker_environment: "paper", account_selector: "99887766" },
      { key: "acct-sw", target_name: "raw_sw", account_selector: "44556677" },
    ],
  };
  const optionsBefore = JSON.stringify(ibkrOptions);
  const ibkrWorld = world();
  const ibkrDeps = { ...ibkrWorld.deps, options: async () => ({ options: ibkrOptions, revision: 3 }) };
  const ibkrBody = await body(await deskAccountsResponse(get("/api/desk/accounts"), {}, ibkrDeps));
  conforms("accounts", ibkrBody);
  const refs = Object.fromEntries(ibkrBody.brokers.value.flatMap(broker => broker.targets.map(row => [row.target_id, row.account_ref])));
  assert.deepEqual(refs, {
    "binance/bad_scope": "Binance ••••7766",
    "binance/raw_bn": "Binance ••••6655",
    "binance/spot_main": "spot",
    "firstrade/live_scope": "live",
    "firstrade/target9": "Firstrade ••••0009",
    "ibkr/tqqq": "U00000001",
    "ibkr/soxl": "DU0000002",
    "ibkr/invalid": IBKR_ACCOUNT_ID_UNAVAILABLE,
    "ibkr/unbound": IBKR_ACCOUNT_ID_UNAVAILABLE,
    "longbridge/hk_slot": "hk",
    "longbridge/raw_lb": "LongBridge ••••3456",
    "schwab/paper_slot": "paper",
    "schwab/raw_sw": "Schwab ••••6677",
  }, "IBKR refs are native IDs or explicitly unavailable even with safe scope; non-IBKR safe scopes match overviewAccountRef while raw or unrecognized scopes stay masked");
  assert.equal(IBKR_ACCOUNT_ID_UNAVAILABLE, refs["ibkr/unbound"]);
  assert.equal(JSON.stringify(ibkrOptions), optionsBefore, "the configured options are not rewritten");

  // Wave 2 backfill: verified current-revision readback_9a populates accounts[].config
  // (synced / drift / partial drift) while absent, stale-revision, or incomplete snapshots stay unknown.
  const rbTarget0 = { key: "fake-0", target_name: "target0", broker_environment: "live", account_selector: "U00001001" };
  const rbTarget1 = { key: "fake-1", target_name: "target1", broker_environment: "live", account_selector: "U00001002" };
  const rbConfig = { ok: true, value: { revision: 3, options: { ibkr: [rbTarget0, rbTarget1] } } };
  const makeRb = (targetId, suffix, { status = "match", observedAt = "2030-01-08T14:55:00Z", revision = 3, depStatus = "ready", ttl = 3600 } = {}) => ({
    target_id: targetId,
    read_at: observedAt,
    saved_revision: revision,
    overall: status,
    identity: { broker_environment: "live", account_suffix: suffix },
    fields: [{ key: "strategy_profile", saved: { status: "known" }, platform: { status: "known" }, state: status }],
    observed_deployment: { data_status: depStatus, observed_at: observedAt, ttl_seconds: ttl },
    comparisons: {
      saved_vs_platform: { status, compared_fields: ["strategy_profile"], mismatched_fields: status === "drift" ? ["strategy_profile"] : [], skipped_non_mutual_fields: [] },
      platform_vs_observed: { status, compared_fields: ["strategy_profile"], mismatched_fields: status === "drift" ? ["strategy_profile"] : [], skipped_non_mutual_fields: [] },
      saved_vs_observed: { status, compared_fields: ["strategy_profile"], mismatched_fields: status === "drift" ? ["strategy_profile"] : [], skipped_non_mutual_fields: [] },
    },
  });
  const syncedAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", observedAt: "2030-01-08T14:50:00Z" }),
      "ibkr/target1": makeRb("ibkr/target1", "1002", { status: "match", observedAt: "2030-01-08T14:55:00Z" }),
    },
  });
  assert.deepEqual(syncedAccts.brokers.value[0].config, {
    state: "synced",
    drift_count: known(0, "2030-01-08T14:50:00Z", coverage("complete", 2, 2)),
    checked_at: "2030-01-08T14:50:00Z",
  });
  const fullDriftAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: "2030-01-08T14:52:00Z" }),
      "ibkr/target1": makeRb("ibkr/target1", "1002", { status: "match", observedAt: "2030-01-08T14:55:00Z" }),
    },
  });
  assert.deepEqual(fullDriftAccts.brokers.value[0].config, {
    state: "drift",
    drift_count: known(1, "2030-01-08T14:52:00Z", coverage("complete", 2, 2)),
    checked_at: "2030-01-08T14:52:00Z",
  });
  const partialDriftAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: "2030-01-08T14:52:00Z" }),
    },
  });
  assert.deepEqual(partialDriftAccts.brokers.value[0].config, {
    state: "drift",
    drift_count: partial(1, "2030-01-08T14:52:00Z", coverage("partial", 1, 2, ["coverage_incomplete"])),
    checked_at: "2030-01-08T14:52:00Z",
  });
  const incompleteMatchAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", observedAt: "2030-01-08T14:52:00Z" }),
    },
  });
  assert.deepEqual(incompleteMatchAccts.brokers.value[0].config, {
    state: "unknown",
    drift_count: unknown("coverage_incomplete", coverage("unavailable", 0, 2, ["coverage_incomplete"])),
    checked_at: null,
  });
  const staleRevAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", revision: 2 }),
    },
  });
  assert.deepEqual(staleRevAccts.brokers.value[0].config, {
    state: "unknown",
    drift_count: unknown("source_unavailable", coverage("unavailable", 0, 2, ["source_unavailable"])),
    checked_at: null,
  });
  const expiredTimeAccts = accountsProjection({
    config: { ok: true, value: { revision: 3, options: { ibkr: [rbTarget0] } } },
    facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", observedAt: null }),
    },
  });
  assert.equal(expiredTimeAccts.brokers.value[0].config.state, "unknown");
  assert.equal(expiredTimeAccts.brokers.value[0].config.drift_count.reason, "coverage_incomplete");
  const missingTimeDriftAccts = accountsProjection({
    config: { ok: true, value: { revision: 3, options: { ibkr: [rbTarget0] } } },
    facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: null, depStatus: "unavailable" }),
    },
  });
  assert.equal(missingTimeDriftAccts.brokers.value[0].config.state, "unknown");
  assert.equal(missingTimeDriftAccts.brokers.value[0].config.drift_count.reason, "time_basis_unavailable");
  // End-to-end schema check via deskAccountsResponse with readbacks9a.
  const rbWorld = world({ accounts: [account(0)] });
  rbWorld.deps.options = async () => rbConfig.value;
  rbWorld.deps.readbacks9a = async () => ({
    "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: "2030-01-08T14:52:00Z" }),
    "ibkr/target1": makeRb("ibkr/target1", "1002", { status: "match", observedAt: "2030-01-08T14:55:00Z" }),
  });
  const rbResponse = await body(await deskAccountsResponse(get("/api/desk/accounts"), rbWorld.env, rbWorld.deps));
  conforms("accounts", rbResponse);
  assert.equal(rbResponse.brokers.value[0].config.state, "drift");
  assert.equal(rbResponse.brokers.value[0].config.drift_count.status, "known");
  assert.equal(rbResponse.brokers.value[0].config.drift_count.value, 1);
  assert.equal(rbResponse.brokers.value[0].config.checked_at, "2030-01-08T14:52:00Z");
}

// ---------------------------------------------------------------- D. performance
{
  // Closed-window date table (Asia/Shanghai business dates).
  for (const [range, end, start] of [["6M", "2024-08-31", "2024-02-29"], ["6M", "2025-08-31", "2025-02-28"], ["1M", "2025-03-31", "2025-02-28"],
    ["6M", "2025-01-15", "2024-07-15"], ["3M", "2026-05-31", "2026-02-28"], ["1Y", "2024-02-29", "2023-02-28"], ["YTD", "2030-01-08", "2030-01-01"]]) {
    assert.equal(performanceWindow(range, end, null).start, start, `${range} from ${end}`);
  }
  assert.deepEqual(performanceWindow("ALL", "2030-01-08", "2029-06-01"), { start: "2029-06-01", end: "2030-01-08" });
  assert.deepEqual(performanceWindow("ALL", "2030-01-08", null), { start: null, end: "2030-01-08" });
  for (const [range, end, start] of [["1m", "2026-03-31", "2026-02-28"], ["3m", "2026-05-31", "2026-02-28"], ["1y", "2024-02-29", "2023-02-28"],
    ["ytd", "2026-05-31", "2026-01-01"], ["all", "2026-05-31", "0000-01-01"]]) assert.equal(rangeStart(range, end), start, "legacy ranges unchanged");
  assert.deepEqual(performanceQuery(new URL("https://x/api/desk/performance")), { range: "6M", scope: "all" }, "Desk default is 6M");
  for (const [query, status] of [["?scope=strategy", 422], ["?scope=strategy&target_id=firstrade%2Ftarget0", 422], ["?scope=account", 400],
    ["?range=2M", 400], ["?range=6m", 400], ["?range=6M&range=1M", 400], ["?x=1", 400], ["?target_id=firstrade%2Ftarget0", 400]]) {
    const { deps } = world();
    assert.equal((await deskPerformanceResponse(get(`/api/desk/performance${query}`), {}, deps)).status, status, query);
  }
  assert.equal(decimal(-0.0000001), "0");
  assert.equal(decimal(0.1 + 0.2), "0.3");

  // Stored history without qualified cash flows: never a return curve.
  const series = { "fake-0": ["1000", "1010", "1005", "1020"], "fake-1": ["2000", "2010", "2020", "2030"] };
  const { deps, env, calls } = world({ history: series });
  const ok = await body(await deskPerformanceResponse(get("/api/desk/performance"), env, deps));
  conforms("performance", ok);
  assert.equal(ok.range, "6M");
  assert.equal(ok.equity.status, "unknown");
  assert.equal(ok.equity.reason, "source_unavailable", "asset change is not presented as TWR");
  assert.deepEqual(ok.return_basis, { kind: "nav_change_unadjusted", per_target: { "firstrade/target0": "nav_change_unadjusted", "firstrade/target1": "nav_change_unadjusted" } });
  for (const key of ["sharpe", "sortino", "volatility_ann_ratio", "time_under_water_days", "vs_benchmark_pts"]) assert.equal(ok.risk[key].reason, "not_supported");
  for (const key of ["scorecard", "contribution", "monthly"]) assert.equal(ok[key].status, "unknown", `${key} is unknown, not []`);
  assert.equal(ok.history.retention_days, 366);
  assert.equal(ok.history.truncated_by, "inception", "4 stored days cannot claim a complete 6M window");
  assert.ok(calls.filter(call => call === "account_facts_history_read").length === 2);
  golden("performance", "ok", ok);

  // Mixed currency: no combined curve, no FX.
  const mixed = world({ accounts: [account(0), account(1, { currency: "HKD" })], history: series });
  const degraded = await body(await deskPerformanceResponse(get("/api/desk/performance?range=1M"), mixed.env, mixed.deps));
  conforms("performance", degraded);
  assert.equal(degraded.equity.reason, "mixed_currency");
  golden("performance", "degraded", degraded);

  // One cohort member unreadable: incomplete cohort, never a shrunken total.
  const half = world({ history: { "fake-0": series["fake-0"], "fake-1": "fail" } });
  const partialBody = await body(await deskPerformanceResponse(get("/api/desk/performance?range=3M"), half.env, half.deps));
  conforms("performance", partialBody);
  assert.equal(partialBody.equity.status, "unknown");
  assert.deepEqual([partialBody.equity.coverage.included, partialBody.equity.coverage.total], [1, 2]);
  assert.equal(partialBody.return_basis.kind, "mixed");
  golden("performance", "partial", partialBody);

  const none = world({ accounts: [] });
  const emptyBody = await body(await deskPerformanceResponse(get("/api/desk/performance?range=ALL"), none.env, none.deps));
  conforms("performance", emptyBody);
  assert.equal(emptyBody.history.requested_from, null);
  golden("performance", "empty", emptyBody);

  // The qualified builder: known flows, single currency, complete cohort.
  const points = (values, flows) => values.map((value, index) => ({ date: `2030-01-0${index + 1}`, value, externalFlow: flows[index], observed_at: `2030-01-0${index + 1}T21:00:00Z` }));
  const member = { target_id: "firstrade/target0", failure: null, truncated: false,
    series: [{ currency: "USD", points: points([100, 110, 99, 120], [0, 0, 0, 10]) }] };
  const q = performanceProjection({ members: [member], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(q.equity.status, "known");
  assert.deepEqual(q.equity.value.portfolio_indexed, ["100", "110", "99", "110"], "rebased to 100, flow-adjusted");
  assert.deepEqual(q.equity.value.drawdown_ratio, ["0", "0", "-0.1", "0"]);
  assert.equal(q.risk.return_ratio.value, "0.1");
  assert.equal(q.risk.max_drawdown_ratio.value, "-0.1", "loss is non-positive");
  assert.equal(q.risk.worst_day_ratio.value, "-0.1");
  assert.equal(q.equity.observed_at, "2030-01-04T21:00:00Z", "stored observation, not generated_at");
  const gapMember = { ...member, series: [{ currency: "USD", points: points([100, 110, 99, 120], [0, 0, 0, 10]).map((p, i) => i === 2 ? { ...p, date: "2030-01-10" } : i === 3 ? { ...p, date: "2030-01-11" } : p) }] };
  const gapped = performanceProjection({ members: [gapMember], range: "ALL", end: "2030-01-12", now: NOW });
  assert.deepEqual(gapped.equity.value.gap_dates, ["2030-01-10"], "break before the observation after a gap");
  assert.equal(gapped.equity.value.gap_semantics, "break_before_observation");
  const truncated = performanceProjection({ members: [member], range: "6M", end: "2030-01-05", now: NOW });
  assert.equal(truncated.equity.status, "partial", "a window before inception is partial, never a full 6M");
  const staleQ = performanceProjection({ members: [member], range: "ALL", end: "2030-01-20", now: NOW });
  assert.equal(staleQ.equity.status, "stale");
  const unknownFlow = performanceProjection({ members: [{ ...member, series: [{ currency: "USD", points: points([100, 110, 99, 120], [0, null, 0, 0]) }] }], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(unknownFlow.equity.status, "unknown");
  assert.equal(unknownFlow.risk.return_ratio.status, "unknown", "no UI-side fallback source exists");

  // Platform adapter registry & matched-pair observed curve chaining (late-joining account never spikes index).
  assert.equal(platformLabel("ibkr"), "IBKR");
  assert.equal(platformLabel("longbridge"), "LongBridge");
  assert.equal(platformShortCode("firstrade"), "FT");
  assert.equal(platformExternalFlowSource("schwab"), "schwab_transactions");
  assert.equal(platformExternalFlowSource("firstrade"), "firstrade_history");
  assert.equal(platformSupportsHistory("binance"), false);
  assert.equal(platformDefaultObservationRole("binance"), "snapshot_only");
  assert.equal(getPlatformDescriptor("ibkr")?.identityStyle, "account_id");
  const lateJoin = buildObservedCurves([
    { target_id: "ibkr/a", platform: "ibkr", failure: null, series: [{ currency: "USD", points: [
      { date: "2030-01-02", value: 100 }, { date: "2030-01-03", value: 110 }, { date: "2030-01-04", value: 110 },
    ] }] },
    { target_id: "firstrade/b", platform: "firstrade", failure: null, series: [{ currency: "USD", points: [
      { date: "2030-01-03", value: 500 }, { date: "2030-01-04", value: 550 },
    ] }] },
  ]);
  assert.ok(lateJoin?.portfolio, "matched-pair observed portfolio curve built");
  assert.deepEqual(lateJoin.portfolio.dates, ["2030-01-02", "2030-01-03", "2030-01-04"]);
  // Day 2->3 matches A only (100->110 = +10%, index 110); Day 3->4 matches A+B (610->660, +8.1967%, index 119.0164).
  assert.equal(lateJoin.portfolio.indexed[0], "100");
  assert.equal(lateJoin.portfolio.indexed[1], "110");
  assert.equal(lateJoin.portfolio.indexed[2], "119.0164");
  assert.equal(lateJoin.by_target["firstrade/b"].day_change.amount, "50");
  assert.equal(lateJoin.by_target["firstrade/b"].day_change.ratio, "0.1");

  // The last qualified day's observation is the chronologically newest instant
  // across members, never the lexically last string. Two identity-distinct
  // synthetic members with known zero flows enter the qualified branch.
  const WRAPPED = ["return_ratio", "max_drawdown_ratio", "best_day_ratio", "worst_day_ratio"];
  const lastDayMember = (index, lastAt, flow = 0) => ({ target_id: `firstrade/target${index}`, failure: null, truncated: false,
    series: [{ currency: "USD", points: [100, 105, 110, 120].map((value, day) => ({ date: `2030-01-0${day + 1}`, value, externalFlow: flow,
      observed_at: day === 3 ? lastAt : `2030-01-0${day + 1}T21:00:00Z` })) }] });
  const observedOf = (projection) => [projection.equity, ...WRAPPED.map(key => projection.risk[key])]
    .map(read => [read.status, read.observed_at, read.age_seconds ?? null]);
  const allAt = (status, at, age = null) => Array(5).fill([status, at, age]);
  const lastDay = (times, options = {}) => performanceProjection({ members: times.map((at, index) => lastDayMember(index, at, options.flow)),
    range: options.range ?? "ALL", end: options.end ?? "2030-01-05", now: options.now ?? NOW });

  // Whole second vs a later fractional instant, in both member orders.
  for (const times of [["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], ["2030-01-04T14:00:00.500Z", "2030-01-04T14:00:00Z"]]) {
    assert.deepEqual(observedOf(lastDay(times)), allAt("known", "2030-01-04T14:00:00.500Z"),
      "known: the later fractional instant is the newest, not the lexically last whole second");
  }
  // An offset instant later in UTC than a lexically larger Z string.
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00Z", "2030-01-04T09:30:00-05:00"])), allAt("known", "2030-01-04T14:30:00Z"),
    "an offset is honoured: 09:30-05:00 is 14:30Z, newer than 14:00Z");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T22:30:00+08:00", "2030-01-04T14:15:00Z"])), allAt("known", "2030-01-04T14:30:00Z"),
    "an offset is honoured: 22:30+08:00 is 14:30Z, newer than 14:15Z");
  // Equal instants in different spellings yield one normalized instant.
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00.5Z", "2030-01-04T09:00:00.500-05:00"])), allAt("known", "2030-01-04T14:00:00.500Z"),
    "equal instants normalize to the same observation");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.000Z"])), allAt("known", "2030-01-04T14:00:00Z"));

  // Stale-age boundary: a fractional request instant 0.1 s short of four whole days after the newest observation.
  const staleNow = Date.parse("2030-01-08T14:00:00.400Z");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], { end: "2030-01-08", now: staleNow })),
    allAt("stale", "2030-01-04T14:00:00.500Z", 345599), "stale age counts from the newest instant: 345599, not 345600");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00.500Z"], { end: "2030-01-08", now: Date.parse("2030-01-08T14:00:00.500Z") })),
    allAt("stale", "2030-01-04T14:00:00.500Z", 345600), "an exact four-day age is whole");

  // Partial (window before inception / truncated history) keeps the same newest instant.
  const partialLast = lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], { range: "6M" });
  assert.equal(partialLast.history.truncated_by, "inception");
  assert.deepEqual(observedOf(partialLast), allAt("partial", "2030-01-04T14:00:00.500Z"));
  const retained = performanceProjection({ members: [lastDayMember(0, "2030-01-04T14:00:00Z"), { ...lastDayMember(1, "2030-01-04T14:00:00.500Z"), truncated: true }],
    range: "6M", end: "2030-01-05", now: NOW });
  assert.equal(retained.history.truncated_by, "retention");
  assert.deepEqual(observedOf(retained), allAt("partial", "2030-01-04T14:00:00.500Z"));

  // A missing or unusable observation on the last day leaves no time basis, in either order.
  for (const times of [["2030-01-04T14:00:00.500Z", null], [null, "2030-01-04T14:00:00.500Z"], ["2030-01-04T14:00:00.500Z", undefined],
    ["2030-01-04T14:00:00.500Z", "2030-01-04 14:00"]]) {
    assert.deepEqual(observedOf(lastDay(times)).map(([status, at]) => [status, at]), Array(5).fill(["unknown", null]),
      "no observation instant is invented for the last day");
    assert.equal(lastDay(times).equity.reason, "time_basis_unavailable");
  }

  // Current null-flow control (the live reader's path): unknown, no instant, and the
  // minimum-set metadata (history, return basis) is identical to the qualified case.
  const qualifiedLast = lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"]);
  const nullFlow = lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], { flow: null });
  assert.deepEqual([nullFlow.equity.status, nullFlow.equity.reason, nullFlow.equity.observed_at], ["unknown", "source_unavailable", null]);
  for (const key of WRAPPED) assert.deepEqual([nullFlow.risk[key].status, nullFlow.risk[key].observed_at], ["unknown", null]);
  assert.deepEqual(nullFlow.history, qualifiedLast.history, "history metadata does not depend on the observation pick");
  assert.deepEqual(nullFlow.return_basis, qualifiedLast.return_basis, "return basis does not depend on the observation pick");
  assert.deepEqual(nullFlow.history, { first_date: "2030-01-01", requested_from: "2030-01-01", truncated_by: null, retention_days: qualifiedLast.history.retention_days });
  assert.deepEqual(nullFlow.return_basis, { kind: "nav_change_unadjusted", per_target: { "firstrade/target0": "nav_change_unadjusted", "firstrade/target1": "nav_change_unadjusted" } });

  // Wave 2 backfill: default observation-plane Binance (snapshot_only / not_supported) stays
  // visible in return_basis.per_target as unavailable without poisoning the active cohort curve.
  const obsBinance = { target_id: "binance/spot", platform: "binance", observation_role: "snapshot_only", failure: "not_supported", truncated: false, series: [] };
  const withObsBinance = performanceProjection({ members: [member, obsBinance], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(withObsBinance.equity.status, "known", "snapshot-only Binance does not poison qualified equity curve");
  assert.deepEqual([withObsBinance.equity.coverage.included, withObsBinance.equity.coverage.total], [1, 1]);
  assert.deepEqual(withObsBinance.return_basis, {
    kind: "mixed",
    per_target: { "firstrade/target0": "nav_change_unadjusted", "binance/spot": "unavailable" },
  });
  // An explicitly active Binance target still fails closed on unsupported history.
  const activeBinance = { ...obsBinance, observation_role: "active" };
  const withActiveBinance = performanceProjection({ members: [member, activeBinance], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(withActiveBinance.equity.status, "unknown");
  assert.equal(withActiveBinance.equity.reason, "coverage_incomplete");
  assert.deepEqual([withActiveBinance.equity.coverage.included, withActiveBinance.equity.coverage.total], [1, 2]);
  // Only unsupported observation-plane targets: unknown(not_supported), never insufficient_history.
  const onlyObsBinance = performanceProjection({ members: [obsBinance], range: "ALL", end: "2030-01-05", now: NOW });
  assert.deepEqual([onlyObsBinance.equity.status, onlyObsBinance.equity.reason, onlyObsBinance.equity.coverage.total],
    ["unknown", "not_supported", 0]);
  // End-to-end deskPerformanceResponse with active Firstrade + default Binance snapshot-only target.
  const bnPerfWorld = world({ accounts: [account(0)], history: { "fake-0": ["1000", "1010", "1005", "1020"] } });
  const baseOpt = account(0).option;
  bnPerfWorld.deps.options = async () => ({
    options: {
      firstrade: [baseOpt],
      binance: [{ key: "spot", target_name: "spot", account_scope: "spot", account_selector: "spot", broker_environment: "live" }],
    },
    revision: 3,
  });
  const bnPerf = await body(await deskPerformanceResponse(get("/api/desk/performance"), bnPerfWorld.env, bnPerfWorld.deps));
  conforms("performance", bnPerf);
  assert.equal(bnPerf.equity.reason, "source_unavailable", "null cash flow reason surfaces instead of Binance coverage_incomplete");
  assert.deepEqual([bnPerf.equity.coverage.included, bnPerf.equity.coverage.total], [0, 1]);
  assert.deepEqual(bnPerf.return_basis.per_target, { "firstrade/target0": "nav_change_unadjusted", "binance/spot": "unavailable" });
}
