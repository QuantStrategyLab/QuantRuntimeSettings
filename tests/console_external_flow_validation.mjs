import "./daily_calendar_method_validation.mjs";
import "./console_history_only_return_validation.mjs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { account_factsMethods } from "../web/strategy-switch-console/application/runtime_instances/durable_object/account_facts.js";
import { initializeExternalFlow, normalizeExternalFlow, mergeExternalFlow, externalFlowEnabled, readExternalFlow } from "../web/strategy-switch-console/application/account_facts/external_flow.js";
import { cashflowCurrencyResult, applyCashflowPerformance, intervalFlows } from "../web/strategy-switch-console/application/console_api/cashflow_performance.js";
import { performanceBlocks } from "../web/strategy-switch-console/application/console_api/performance.js";

const env = { CONSOLE_EXTERNAL_FLOW_ENABLED: "true" };
const start = "2026-01-01T12:00:00.000Z", end = "2026-01-02T12:00:00.000Z";
const record = { source_ref: "a".repeat(64), type: "deposit", amount: "100", effective_at: "2026-01-02T00:00:00.000Z", settlement_date: "2026-01-02", transfer_ref: null };
const window = { currency: "USD", date: "2026-01-02", period_start: start, period_end: end, source: "schwab_transactions", coverage: "complete", records: [record] };
const payload = w => ({ schema_version: "external_flow.v1", windows: Array.isArray(w) ? w : [w] });
const flow = normalizeExternalFlow(payload(window));
assert.equal(externalFlowEnabled({}), false);
for (const value of [true, "1", "TRUE", "false"]) assert.equal(externalFlowEnabled({ CONSOLE_EXTERNAL_FLOW_ENABLED: value }), false);
assert.equal(normalizeExternalFlow(payload({ ...window, records: [record, record] })).windows[0].records.length, 1);
assert.deepEqual(mergeExternalFlow(flow, flow), flow);
const mutate = fn => { const copy = structuredClone(flow); fn(copy.windows[0]); return copy; };
for (const invalid of [
  mutate(w => { w.records[0].amount = "NaN"; }),
  mutate(w => { w.records[0].amount = "-1"; }),
  mutate(w => { w.records[0].amount = true; }),
  mutate(w => { w.records[0].amount = "0"; }),
  mutate(w => { w.records[0].source_ref = "private-native-id"; }),
  mutate(w => { w.records[0].effective_at = start; }),
  mutate(w => { w.records[0].effective_at = "2026-01-02T13:00:00Z"; }),
  mutate(w => { w.records[0].effective_at = null; }),
  mutate(w => { w.records[0].settlement_date = "2026-02-30"; }),
  mutate(w => { w.date = "2026-01-03"; }),
  mutate(w => { w.extra = "forbidden"; }),
  payload(Array.from({ length: 32 }, () => window)),
  mutate(w => { w.records = Array.from({ length: 257 }, () => record); }),
]) assert.throws(() => normalizeExternalFlow(invalid));
assert.throws(() => mergeExternalFlow(flow, mutate(w => { w.records[0].amount = "101"; })), /conflict/);
assert.throws(() => normalizeExternalFlow(payload([window, { ...window, period_start: "2026-01-01T13:00:00Z" }])), /overlap/);
// Equal instants can use zero to three fractional digits. Ordering those strings
// lexically does not necessarily order the actual start instants.
const preciseWindow = (a, b, currency = "USD") => ({ currency, date: "2026-01-02",
  period_start: `2026-01-02T12:00:00${a}Z`, period_end: `2026-01-02T12:00:00${b}Z`,
  source: "schwab_transactions", coverage: "complete", records: [] });
const permutations = ([a, b, c]) => [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
const overlapError = error => error.code === "external_flow_overlap" && error.status === 409;
for (const zero of ["", ".0", ".00", ".000"]) {
  for (const tenth of [".1", ".10", ".100"]) {
    const outer = preciseWindow(zero, ".200");
    const inner = preciseWindow(tenth, ".150");
    const later = preciseWindow(".300", ".400");
    for (const rows of permutations([outer, inner, later])) {
      assert.throws(() => normalizeExternalFlow(payload(rows)), overlapError);
    }
    assert.throws(() => mergeExternalFlow(normalizeExternalFlow(payload([outer, later])), payload(inner)), overlapError);
  }
}
const adjacent = [preciseWindow("", ".100"), preciseWindow(".1", ".200"),
  preciseWindow(".10", ".150", "EUR")];
const adjacentResult = normalizeExternalFlow(payload(adjacent));
assert.equal(adjacentResult.windows.length, 3, "touching windows and separate currencies are valid");
assert.deepEqual(adjacentResult.windows, [...adjacent].sort((a, b) =>
  `${a.currency}:instant:${a.period_start}:${a.period_end}`.localeCompare(`${b.currency}:instant:${b.period_start}:${b.period_end}`)),
"public normalization order remains unchanged");
const dated = { currency: "USD", date: "2026-01-02", period_start: "2026-01-01", period_end: "2026-01-02",
  source: "ibkr_flex", coverage: "reported", time_precision: "date", records: [] };
const datedOverlap = { ...dated, period_start: "2026-01-02" };
// A Schwab daily replay can include a transaction already stored with an exact timestamp.
const { effective_at, ...datedFields } = record;
const replay = normalizeExternalFlow({ schema_version: "external_flow.v2", windows: [{
  ...datedOverlap, source: window.source, records: [
    { ...datedFields, effective_date: effective_at.slice(0, 10) },
    { ...datedFields, effective_date: effective_at.slice(0, 10), source_ref: "b".repeat(64) },
  ],
}] });
const upgraded = mergeExternalFlow(flow, replay);
assert.equal(upgraded.windows.flatMap(w => w.records).length, 2);
assert.deepEqual(mergeExternalFlow(upgraded, replay), upgraded);
assert.deepEqual(intervalFlows(upgraded, "USD", start, end), intervalFlows(flow, "USD", start, end));
const different = structuredClone(replay);
different.windows[0].records[0].amount = "110";
assert.throws(() => mergeExternalFlow(flow, different), /conflict/);
const mixed = mergeExternalFlow(adjacentResult, { schema_version: "external_flow.v2", windows: [dated, datedOverlap] });
assert.equal(mixed.windows.length, 5, "date-only overlapping reports and mixed precision remain accepted");
const context = { platform: "schwab", account_key: "synthetic", target_id: "t", source_binding_id: "s",
  account_scope: "live", account_selector: "selector", broker_account_hash: "synthetic-hash" };
// The standalone command must verify what was retained, in either write order.
for (const [first, second] of [[flow, replay], [replay, flow]]) {
  const db = new DatabaseSync(":memory:");
  const sql = { exec(query, ...args) {
    const rows = db.prepare(query).all(...args);
    return { toArray: () => rows };
  } };
  initializeExternalFlow(sql);
  const store = { ...account_factsMethods, sql, externalFlowEnabled: true };
  const put = externalFlow => store.accountFactsCommand({ ...context, action: "account_external_flow_put", externalFlow });
  assert.equal(put(first).readback_verified, true);
  const conflict = structuredClone(second);
  conflict.windows[0].records[0].amount = "99";
  assert.throws(() => put(conflict), /external_flow_conflict/);
  assert.deepEqual(readExternalFlow(sql, context), first);
  assert.equal(put(second).readback_verified, true);
  assert.deepEqual(put(replay), { ok: true, unchanged: true, readback_verified: true });
  assert.deepEqual(put(flow), { ok: true, unchanged: true, readback_verified: true });
  assert.deepEqual(readExternalFlow(sql, context), upgraded);
  for (const patch of [{ amount: "110" }, { type: "transfer_in" }, { settlement_date: null }, { transfer_ref: "d".repeat(64) }]) {
    const bad = structuredClone(replay);
    Object.assign(bad.windows[0].records[0], patch);
    assert.throws(() => put(bad), /external_flow_conflict/);
  }
  const shifted = structuredClone(replay);
  shifted.windows[0].period_start = shifted.windows[0].records[0].effective_date = "2026-01-01";
  assert.throws(() => put(shifted), /external_flow_conflict/);
  assert.deepEqual(readExternalFlow(sql, context), upgraded);
  db.close();
}

// A completed UTC day supersedes the earlier partial day or a legacy rolling probe,
// retaining every previously accepted instant. A missing or changed fact still fails.
const daily = { schema_version: "external_flow.v2", windows: [
  { ...window, coverage: "incomplete", date: "2026-01-01", period_start: "2025-12-31T23:59:59.999Z",
    period_end: "2026-01-01T23:59:59.999Z", records: [] },
  { ...window, coverage: "incomplete", period_start: "2026-01-01T23:59:59.999Z", period_end: "2026-01-02T23:59:59.999Z" },
] };
for (const old of [payload({ ...window, coverage: "incomplete" }),
  { ...daily, windows: [{ ...daily.windows[1], period_end: end }] }]) {
  assert.deepEqual(mergeExternalFlow(normalizeExternalFlow(old), normalizeExternalFlow(daily)), daily);
  for (const records of [[], [{ ...record, amount: "101" }]]) {
    const bad = structuredClone(daily);
    bad.windows[1].records = records;
    assert.throws(() => mergeExternalFlow(old, bad), /external_flow_conflict/);
  }
}
assert.throws(() => mergeExternalFlow(flow, daily), overlapError);

const earlierRecord = { ...record, source_ref: "c".repeat(64), effective_at: "2026-01-01T16:00:00.000Z" };
const spanning = payload({ ...window, coverage: "incomplete", records: [record, earlierRecord] });
const clipped = mergeExternalFlow(spanning, { ...daily, windows: [daily.windows[1]] });
assert.deepEqual(clipped.windows[0].records, [earlierRecord]);
assert.equal(clipped.windows[0].period_end, daily.windows[1].period_start);
assert.deepEqual(clipped.windows[1], daily.windows[1]);

// A rolling probe can overlap a date report, but only the probe can be incomplete.
const report = { ...replay.windows[0], period_start: "2026-01-01", records: [replay.windows[0].records[1]] };
assert.throws(() => normalizeExternalFlow({ ...replay, windows: [{ ...report, coverage: "incomplete" }] }), /invalid_external_flow/);
const priorMixed = normalizeExternalFlow({ ...replay, windows: [report, ...spanning.windows] });
const lookback = normalizeExternalFlow({ ...daily, windows: [daily.windows[1]] });
const merged = mergeExternalFlow(priorMixed, lookback);
assert.deepEqual(merged.windows, [report, ...clipped.windows]);
assert.deepEqual(mergeExternalFlow(merged, lookback), merged);

const invalidStored = payload([preciseWindow("", ".200"), preciseWindow(".100", ".150"), preciseWindow(".300", ".400")]);
let reads = 0;
const sql = { exec(query) {
  assert.ok(query.startsWith("SELECT"), "invalid stored facts must not be mutated");
  reads++;
  return { toArray: () => [{ context_json: JSON.stringify(["t", "s", "live", "selector", "synthetic-hash", null]),
    payload_json: JSON.stringify(invalidStored) }] };
} };
assert.throws(() => readExternalFlow(sql, context), overlapError);
assert.equal(reads, 1);
const incomplete = normalizeExternalFlow(mutate(w => { w.coverage = "incomplete"; w.records = []; }));
assert.deepEqual(mergeExternalFlow(incomplete, flow), flow);
assert.equal(intervalFlows(incomplete, "USD", start, end), null);
assert.equal(intervalFlows(flow, "USDT", start, end), null);
assert.equal(intervalFlows(flow, "USD", start, end)[0].weight, .5);
assert.equal(intervalFlows(flow, "USD", "2026-01-01T11:00:00Z", end), null);

const input = {
  accounts: [{ account_key: "synthetic", platform: "schwab" }],
  histories: [{ id: "synthetic", currency: "USD", externalFlow: flow,
    points: [{ date: "2026-01-01", value: 100, observed_at: start, externalFlow: null },
      { date: "2026-01-02", value: 215, observed_at: end, externalFlow: null }] }],
  range: "ALL", today: "2026-01-03", year: 2026, month: 1, benchmarks: [], failed: [],
};
const result = cashflowCurrencyResult(input.histories, input);
assert.ok(Math.abs(result.twr_return_percent - 10) < 1e-10, "midperiod deposit: 15/(100+0.5*100)");
assert.equal(result.approximate, true);
assert.equal(result.max_drawdown.percent, 0);
const legacy = performanceBlocks(input);
assert.equal(legacy.summary.twr_return_percent, null, "reproduces missing-flow main");
assert.deepEqual(applyCashflowPerformance(structuredClone(legacy), input, {}), legacy, "OFF preserves complete old response");
const none = { ...input, histories: input.histories.map(({ externalFlow, ...h }) => h) };
assert.deepEqual(applyCashflowPerformance(performanceBlocks(none), none, env), performanceBlocks(none), "ON with no source preserves complete old response");
const on = applyCashflowPerformance(structuredClone(legacy), input, env);
assert.ok(Math.abs(on.summary.twr_return_percent - 10) < 1e-10);
assert.deepEqual(on.assets, legacy.assets);
assert.equal(on.calendar.cells.find(cell => cell.date === "2026-01-02").amount, 15);
assert.ok(Math.abs(on.calendar.cells.find(cell => cell.date === "2026-01-02").return_percent - 10) < 1e-10, "calendar must match the same interval return as the curve");
assert.equal(on.calendar.value_kind, "pnl");
assert.equal(on.returns.return_kind, "twr");
if (on.summary.metric_reasons) assert.equal(on.summary.metric_reasons.twr, null);
if (on.summary.per_currency) assert.equal(on.summary.per_currency[0].max_drawdown.percent, 0);
const change = fn => { const x = structuredClone(input); fn(x); return cashflowCurrencyResult(x.histories, x); };
for (const fn of [
  x => { x.histories[0].externalFlow = null; },
  x => { x.histories[0].externalFlow.windows[0].coverage = "incomplete"; },
  x => { x.histories[0].points[1].forwardFilled = true; },
  x => { x.histories[0].points[1].forward_filled_accounts = ["synthetic"]; },
  x => { x.histories[0].points[1].observed_at = null; },
  x => { x.failed = ["missing"]; },
  x => { x.histories.push({ id: "missing", currency: "USD", points: [] }); },
  x => { x.histories[0].points.push({ ...x.histories[0].points[1], value: 999 }); },
]) assert.equal(change(fn).twr_return_percent, null);
assert.equal(change(x => { x.histories[0].points[0].value = 0; }).unavailable_reason, "invalid_return_period");
const withdrawal = change(x => {
  x.histories[0].externalFlow.windows[0].records[0] = { ...record, type: "withdrawal", amount: "-50" };
  x.histories[0].points[1].value = 42.5;
});
assert.ok(Math.abs(withdrawal.twr_return_percent + 10) < 1e-10);
assert.ok(Math.abs(withdrawal.max_drawdown.percent - 10) < 1e-10);
const zero = change(x => {
  x.histories[0].externalFlow.windows[0].records = [];
  x.histories[0].points[1].value = 110;
});
assert.ok(Math.abs(zero.twr_return_percent - 10) < 1e-10, "only explicit complete zero is zero");
const terminal = change(x => { x.histories[0].points[1].value = 0; x.histories[0].externalFlow.windows[0].records = []; });
assert.equal(terminal.twr_return_percent, -100);
assert.equal(terminal.max_drawdown.percent, 100);
const endFlow = change(x => {
  x.histories[0].externalFlow.windows[0].records[0].effective_at = end;
  x.histories[0].points[1].value = 200;
});
assert.equal(endFlow.twr_return_percent, 0, "end-flow weight is zero");
assert.equal(change(x => {
  x.histories[0].externalFlow.windows[0].records[0] = { ...record, type: "withdrawal", amount: "-300" };
}).unavailable_reason, "invalid_return_period");
const linked = change(x => {
  x.histories[0].points.push({ date: "2026-01-03", value: 193.5, observed_at: "2026-01-03T12:00:00.000Z", externalFlow: null });
  x.histories[0].externalFlow.windows.push({ ...window, date: "2026-01-03", period_start: end,
    period_end: "2026-01-03T12:00:00.000Z", records: [] });
});
assert.ok(Math.abs(linked.twr_return_percent + 1) < 1e-10, "chain 10% then -10% gives -1%");
assert.ok(Math.abs(linked.max_drawdown.percent - 10) < 1e-10);
const singleTransfer = change(x => { x.histories[0].externalFlow.windows[0].records[0].type = "transfer_in"; });
assert.ok(Math.abs(singleTransfer.twr_return_percent - 10) < 1e-10);
const two = structuredClone(input);
two.histories.push({ ...structuredClone(two.histories[0]), id: "second", currency: "USDT", externalFlow: payload({ ...window, currency: "USDT", records: [] }) });
assert.equal(applyCashflowPerformance(performanceBlocks(two), two, env).summary.twr_return_percent, null, "no cross-currency total");
two.histories[1].currency = "USD";
two.histories[1].points[1].observed_at = "2026-01-02T12:01:00.000Z";
assert.equal(cashflowCurrencyResult(two.histories, two).twr_return_percent, null, "same date alone is not simultaneous NAV");

// A complete source can still have an invalid Dietz denominator. Consumers must
// receive that reason rather than the legacy missing-cashflow placeholder.
const invalidInput = structuredClone(input);
invalidInput.histories[0].externalFlow.windows[0].records[0] = { ...record, type: "withdrawal", amount: "-300" };
const invalidLegacy = performanceBlocks(invalidInput);
const invalidBlocks = applyCashflowPerformance(structuredClone(invalidLegacy), invalidInput, env);
assert.equal(invalidBlocks.summary.cashflow_per_currency[0].unavailable_reason, "invalid_return_period");
assert.equal(invalidBlocks.summary.metric_reasons.twr, "invalid_return_period");
assert.equal(invalidBlocks.summary.unavailable_reason, "invalid_return_period");
assert.equal(invalidBlocks.returns.unavailable_reason, "invalid_return_period");
assert.equal(invalidBlocks.summary.twr_return_percent, null);
assert.equal(invalidBlocks.summary.max_drawdown.percent, null);
assert.equal(invalidBlocks.summary.max_drawdown.unavailable_reason, "invalid_return_period");
assert.deepEqual(invalidBlocks.returns.points, []);
assert.deepEqual(invalidBlocks.assets, invalidLegacy.assets);
assert.deepEqual(invalidBlocks.calendar, invalidLegacy.calendar);
if (invalidBlocks.summary.per_currency.length) {
  assert.equal(invalidBlocks.summary.per_currency[0].max_drawdown.unavailable_reason, "invalid_return_period");
}
const staleInput = { ...invalidInput, today: "2026-02-01" };
const staleBlocks = applyCashflowPerformance(performanceBlocks(staleInput), staleInput, env);
assert.equal(staleBlocks.summary.status, "stale");
assert.equal(staleBlocks.returns.status, "stale");
const incompleteInput = structuredClone(invalidInput);
incompleteInput.histories[0].externalFlow.windows[0].coverage = "incomplete";
const incompleteBlocks = applyCashflowPerformance(performanceBlocks(incompleteInput), incompleteInput, env);
assert.equal(incompleteBlocks.summary.metric_reasons.twr, "external_cashflow_required");
assert.equal(incompleteBlocks.returns.unavailable_reason, "external_cashflow_required");
const mixedInput = structuredClone(invalidInput);
mixedInput.histories.push({ ...structuredClone(input.histories[0]), id: "valid-usdt", currency: "USDT",
  externalFlow: payload({ ...window, currency: "USDT" }) });
const mixedLegacy = performanceBlocks(mixedInput);
const mixedBlocks = applyCashflowPerformance(structuredClone(mixedLegacy), mixedInput, env);
assert.equal(mixedBlocks.summary.unavailable_reason, "mixed_currency");
assert.equal(mixedBlocks.summary.metric_reasons.twr, "mixed_currency");
assert.equal(mixedBlocks.summary.twr_return_percent, null);
assert.equal(mixedBlocks.returns.unavailable_reason, "mixed_currency");
assert.deepEqual(mixedBlocks.returns.points, []);
const invalidCurrency = mixedBlocks.returns.per_currency.find(r => r.currency === "USD");
const validCurrency = mixedBlocks.returns.per_currency.find(r => r.currency === "USDT");
assert.equal(invalidCurrency.unavailable_reason, "invalid_return_period");
assert.deepEqual(invalidCurrency.points, []);
assert.equal(invalidCurrency.max_drawdown.percent, null);
assert.equal(validCurrency.unavailable_reason, null);
assert.ok(Math.abs(validCurrency.twr_return_percent - 10) < 1e-10);
assert.equal(validCurrency.max_drawdown.percent, 0);
assert.deepEqual(mixedBlocks.assets, mixedLegacy.assets);
assert.deepEqual(mixedBlocks.calendar, mixedLegacy.calendar);

// Calculation failures must preserve the existing benchmark date-alignment fact.
// A shared date (or no benchmark) lets the empty curve show the real reason;
// genuinely disjoint benchmark dates must still be reported as such.
for (const [source, reason] of [
  [invalidInput, "invalid_return_period"],
  [incompleteInput, "external_cashflow_required"],
]) {
  for (const [dates, noCommonDate] of [
    [["2026-01-01", "2026-01-02"], false],
    [[], false],
    [["2026-01-03"], true],
  ]) {
    const alignedInput = structuredClone(source);
    alignedInput.benchmarks = dates.length
      ? [{ id: "synthetic-benchmark", points: dates.map(date => ({ date, value: 100 })) }] : [];
    const before = performanceBlocks(alignedInput);
    assert.equal(before.returns.no_common_date, noCommonDate, "fixture has the intended date alignment");
    const after = applyCashflowPerformance(structuredClone(before), alignedInput, env);
    assert.equal(after.returns.no_common_date, noCommonDate, `${reason}: preserve benchmark date alignment`);
    assert.equal(after.returns.unavailable_reason, reason);
    assert.equal(after.summary.twr_return_percent, null);
    assert.equal(after.summary.max_drawdown.percent, null);
    assert.deepEqual(after.returns.points, []);
    assert.deepEqual(after.assets, before.assets);
    assert.deepEqual(after.calendar, before.calendar);
  }
}
// A zero opening NAV empties the legacy return chain even when real observation
// dates intersect. Date facts must survive both kinds of cashflow failure.
for (const reason of ["invalid_return_period", "external_cashflow_required"]) {
  const zeroOpeningInput = structuredClone(input);
  zeroOpeningInput.histories[0].points[0].value = 0;
  zeroOpeningInput.histories[0].points[1].value = 100;
  zeroOpeningInput.histories[0].externalFlow.windows[0].records[0].effective_at = end;
  if (reason === "external_cashflow_required") {
    zeroOpeningInput.histories[0].externalFlow.windows[0].coverage = "incomplete";
  }
  zeroOpeningInput.benchmarks = [{ id: "synthetic-benchmark", points: [
    { date: "2026-01-01", value: 100 }, { date: "2026-01-02", value: 100 },
  ] }];
  const before = performanceBlocks(zeroOpeningInput);
  const after = applyCashflowPerformance(structuredClone(before), zeroOpeningInput, env);
  assert.equal(after.returns.no_common_date, false, `${reason}: zero opening NAV still has shared observation dates`);
  assert.equal(after.returns.unavailable_reason, reason);
  assert.equal(after.summary.metric_reasons.twr, reason);
  assert.equal(after.summary.twr_return_percent, null);
  assert.equal(after.summary.max_drawdown.percent, null);
  assert.deepEqual(after.returns.points, []);
  assert.deepEqual(after.returns.benchmarks, []);
  assert.deepEqual(after.assets, before.assets);
  assert.deepEqual(after.calendar, before.calendar);
}
// Root-required direct core compatibility input: the extra empty history member
// does not represent a selected production account or establish route reachability.
const emptyCompatInput = {
  "accounts": [
    {
      "account_key": "synthetic",
      "platform": "schwab"
    }
  ],
  "histories": [
    {
      "id": "synthetic",
      "currency": "USD",
      "externalFlow": {
        "schema_version": "external_flow.v1",
        "windows": [
          {
            "currency": "USD",
            "date": "2026-10-17",
            "period_start": "2026-10-16T14:06:32.000Z",
            "period_end": "2026-10-17T14:06:32.000Z",
            "source": "schwab_transactions",
            "coverage": "incomplete",
            "records": [
              {
                "source_ref": "9174db243ce072454686a90cd10869c3e24b417f13e67b9d0b642fdc48ac701f",
                "type": "deposit",
                "amount": "100",
                "effective_at": "2026-10-17T02:06:32.000Z",
                "settlement_date": "2026-10-17",
                "transfer_ref": null
              }
            ]
          }
        ]
      },
      "points": [
        {
          "date": "2026-10-16",
          "observed_at": "2026-10-16T14:06:32.000Z",
          "value": 100,
          "externalFlow": null
        },
        {
          "date": "2026-10-17",
          "observed_at": "2026-10-17T14:06:32.000Z",
          "value": 215,
          "externalFlow": null
        }
      ]
    },
    {
      "id": "missing",
      "currency": "USD",
      "points": []
    }
  ],
  "benchmarks": [
    {
      "id": "标普500",
      "points": [
        {
          "date": "2026-10-16",
          "value": 100
        },
        {
          "date": "2026-10-17",
          "value": 100
        }
      ]
    }
  ],
  "range": "ALL",
  "today": "2026-10-17",
  "year": 2026,
  "month": 10,
  "failed": []
};
const emptyCompatCore = cashflowCurrencyResult(emptyCompatInput.histories, emptyCompatInput);
assert.equal(emptyCompatCore.unavailable_reason, "snapshot_history_missing");
assert.equal(emptyCompatCore.twr_return_percent, null);
assert.equal(emptyCompatCore.max_drawdown.percent, null);
assert.equal(emptyCompatCore.max_drawdown.unavailable_reason, "snapshot_history_missing");
assert.deepEqual(emptyCompatCore.points, []);
assert.deepEqual(emptyCompatCore.index, []);
const emptyCompatLegacy = performanceBlocks(emptyCompatInput);
assert.equal(emptyCompatLegacy.returns.no_common_date, false);
const emptyCompatBlocks = applyCashflowPerformance(structuredClone(emptyCompatLegacy), emptyCompatInput, env);
assert.equal(emptyCompatBlocks.returns.no_common_date, false, "root requires historical EMPTY false compatibility");
assert.equal(emptyCompatBlocks.returns.no_common_date, emptyCompatLegacy.returns.no_common_date);
assert.equal(emptyCompatBlocks.summary.metric_reasons.twr, "snapshot_history_missing");
assert.equal(emptyCompatBlocks.summary.twr_return_percent, null);
assert.equal(emptyCompatBlocks.summary.max_drawdown.percent, null);
assert.equal(emptyCompatBlocks.summary.max_drawdown.unavailable_reason, "snapshot_history_missing");
for (const block of [emptyCompatBlocks.summary, emptyCompatBlocks.returns]) {
  assert.equal(block.status, "partial");
  assert.equal(block.unavailable_reason, "snapshot_history_missing");
  assert.equal(block.cashflow_per_currency[0].unavailable_reason, "snapshot_history_missing");
  assert.equal(block.cashflow_per_currency[0].twr_return_percent, null);
  assert.equal(block.cashflow_per_currency[0].max_drawdown.percent, null);
  assert.equal(block.cashflow_per_currency[0].max_drawdown.unavailable_reason, "snapshot_history_missing");
}
assert.deepEqual(emptyCompatBlocks.returns.points, []);
assert.deepEqual(emptyCompatBlocks.returns.benchmarks, []);
assert.equal(emptyCompatBlocks.returns.aligned_start, null);
assert.deepEqual(emptyCompatBlocks.assets, emptyCompatLegacy.assets);
assert.deepEqual(emptyCompatBlocks.calendar, emptyCompatLegacy.calendar);
console.log("console_external_flow_validation: ok (synthetic only)");

// Coverage diagnostics read stored metadata without enabling computation or leaking records.
const { readExternalFlowCoverage } = await import('../web/strategy-switch-console/application/account_facts/external_flow.js');
const coverageSql = rows => ({ exec: () => ({ toArray: () => rows }) });
const contextJson = JSON.stringify(['t','s','live','selector','synthetic-hash',null]);
const coverage = raw => readExternalFlowCoverage(coverageSql([{context_json:contextJson,payload_json:JSON.stringify(raw)}]),context);
assert.deepEqual(readExternalFlowCoverage(coverageSql([]),context),{read_status:'absent',precision:null,window_count:0,record_count:0,observed_from:null,observed_to:null,groups:[]});
assert.equal(readExternalFlowCoverage(coverageSql([{context_json:JSON.stringify(['different','s','live','selector','synthetic-hash',null]),payload_json:'{}'}]),context).read_status,'identity_mismatch');
assert.equal(readExternalFlowCoverage(coverageSql([{context_json:contextJson,payload_json:'{'}]),context).read_status,'read_error');
const sameSourceMixed = { ...mixed, windows: mixed.windows.map(w => ({ ...w, source: "schwab_transactions" })) };
const observed = coverage(sameSourceMixed);
assert.equal(observed.read_status,'stored');assert.equal(observed.precision,'mixed');assert.equal(observed.window_count,5);
assert.equal(observed.observed_from,null);assert.equal(observed.observed_to,null);
assert.ok(observed.groups.some(g=>g.precision==='date' && g.coverage==='reported' && g.record_count===0));
assert.ok(!JSON.stringify(observed).includes('source_ref'));
const dateRecord={source_ref:'b'.repeat(64),type:'deposit',amount:'123.45',effective_date:'2026-01-02',settlement_date:null,transfer_ref:'c'.repeat(64)};
const datedWithRecord={...dated,source:"schwab_transactions",records:[dateRecord]};
const dateOverlapWithSame={...datedOverlap,source:"schwab_transactions",records:[dateRecord]};
const repeated=coverage(mergeExternalFlow(flow,{schema_version:'external_flow.v2',windows:[datedWithRecord,dateOverlapWithSame]}));
assert.equal(repeated.record_count,2,'duplicate source record is counted once across overlapping windows');
assert.equal(repeated.groups.find(g=>g.precision==='date').record_count,1);
assert.doesNotMatch(JSON.stringify(repeated),/123\.45|source_ref|transfer_ref|[abc]{64}/);
assert.equal(coverage(flow).precision,'instant');assert.equal(coverage({schema_version:'external_flow.v2',windows:[{...dated,source:'schwab_transactions'}]}).precision,'date');

assert.equal(readExternalFlowCoverage(coverageSql([{context_json:'broken',payload_json:'{}'}]),context).read_status,'read_error');
const { RuntimeInstances } = await import('../web/strategy-switch-console/worker.js');
const fakeInstance=Object.create(RuntimeInstances.prototype);
fakeInstance.externalFlowEnabled=false;
const boundContext={...context,account_key:'synthetic'};
fakeInstance.sql=coverageSql([{context_json:contextJson,payload_json:JSON.stringify(flow)}]);
const offlineStored=fakeInstance.readAccountFactsDailyHistory({action:'account_facts_history_read',projection:'external-flow-coverage',...boundContext});
assert.equal(offlineStored.read_status,'stored');assert.equal(offlineStored.precision,'instant');
assert.equal(offlineStored.record_count,1,'v1 remains inspectable while calculation is off');
assert.doesNotMatch(JSON.stringify(offlineStored),/123\.45|source_ref|transfer_ref|[abc]{64}/);
assert.equal(coverage({schema_version:'external_flow.v2',windows:[dated]}).read_status,'read_error','wrong platform source is invalid');

// ADR-0002 B0 step 1: cold-store read-only missing-table safety for external_flow & account_facts reads.
{
  const { createReadOnlyStorage } = await import("./helpers/read_only_storage.mjs");
  const { readExternalFlow } = await import("../web/strategy-switch-console/application/account_facts/external_flow.js");
  const missingFlowTrap = createReadOnlyStorage({
    sqlRows: () => { throw new Error("no such table: account_external_flow: SQLITE_ERROR"); },
  });
  assert.equal(readExternalFlow(missingFlowTrap.storage.sql, context, { allowMissingTable: true }), null);
  assert.equal(readExternalFlowCoverage(missingFlowTrap.storage.sql, context).read_status, "absent");
  assert.deepEqual(missingFlowTrap.violations, [], "missing external_flow table read performs zero writes/DDL");
  assert.throws(
    () => readExternalFlow(missingFlowTrap.storage.sql, context),
    /no such table/,
    "default readExternalFlow (used by putExternalFlow) stays fail-closed",
  );
  const ioFlowTrap = createReadOnlyStorage({ sqlRows: () => { throw new Error("disk I/O error"); } });
  assert.throws(() => readExternalFlow(ioFlowTrap.storage.sql, context, { allowMissingTable: true }), /disk I\/O error/);
  assert.equal(readExternalFlowCoverage(ioFlowTrap.storage.sql, context).read_status, "read_error");

  const coldFactsTrap = createReadOnlyStorage({
    sqlRows: (query) => {
      if (query.includes("account_facts_observation")) throw new Error("no such table: account_facts_observation: SQLITE_ERROR");
      if (query.includes("account_facts_daily")) throw new Error("no such table: account_facts_daily: SQLITE_ERROR");
      if (query.includes("account_external_flow")) throw new Error("no such table: account_external_flow: SQLITE_ERROR");
      return [];
    },
  });
  const coldDo = Object.create(RuntimeInstances.prototype);
  coldDo.externalFlowEnabled = false;
  coldDo.sql = coldFactsTrap.storage.sql;
  assert.deepEqual(coldDo.listAccountFactsObservations({ action: "account_facts_list", accounts: [boundContext] }), { ok: true, observations: [] });
  assert.deepEqual(coldDo.readAccountFactsObservation({ action: "account_facts_read", ...boundContext }), { ok: true, observation: null });
  assert.deepEqual(coldDo.readAccountFactsDailyHistory({ action: "account_facts_history_read", ...boundContext }), { ok: true, days: [], externalFlow: null });
  assert.equal(coldDo.readAccountFactsDailyHistory({ action: "account_facts_history_read", projection: "external-flow-coverage", ...boundContext }).read_status, "absent");
  assert.deepEqual(coldFactsTrap.violations, [], "cold account_facts reads perform zero writes/DDL");
}

// Equal UTC instants with different valid fractional spellings must pair.
const pairStart = "2026-10-26T12:00:00.000Z", pairEnd = "2026-10-27T12:00:00.000Z";
const pairFlow = (type, amount, effective_at, ref) => normalizeExternalFlow({ schema_version: "external_flow.v1", windows: [{
  currency: "USD", date: "2026-10-27", period_start: pairStart, period_end: pairEnd,
  source: "longbridge_cashflow", coverage: "complete", records: [{ source_ref: ref.repeat(64), type, amount,
    effective_at, settlement_date: null, transfer_ref: "c".repeat(64) }],
}] });
const { performanceResponse } = await import("../web/strategy-switch-console/application/console_api/performance_routes.js");
async function transferSummary(incomingTime, other = {}) {
  const members = [
    { key: "synthetic-a", begin: 100, end: 50, flow: pairFlow("transfer_out", "-50", "2026-10-27T00:00:00.000Z", "a") },
    { key: "synthetic-b", begin: 100, end: 150, flow: pairFlow("transfer_in", "50", incomingTime, "b") },
  ];
  if (other.amount) members[1].flow.windows[0].records[0].amount = other.amount;
  if (other.ref) members[1].flow.windows[0].records[0].transfer_ref = other.ref.repeat(64);
  if (other.type) members[1].flow.windows[0].records[0].type = other.type;
  const deps = {
    json: (body, status = 200) => Response.json(body, { status }),
    readSession: async () => ({ allowed: true }),
    accountOptions: async () => ({ options: { longbridge: members.map(m => ({ key: m.key, broker_environment: "live" })) } }),
    facts: async () => Response.json({ accounts: members.map(m => ({ platform: "longbridge", account_key: m.key,
      binding_status: "bound", aggregation_status: "included", broker_environment: "live", balances: [{ currency: "USD", net_assets: String(m.end) }] })) }),
    benchmarks: async () => Response.json({ points: [] }),
    history: async request => {
      const m = members.find(member => member.key === new URL(request.url).searchParams.get("account_key"));
      return Response.json({ platform: "longbridge", account_key: m.key, currencies: ["USD"], externalFlow: m.flow,
        series: { currency: "USD", points: [
          { currency: "USD", observation_date: "2026-10-26", net_assets: String(m.begin), observed_finished_at: pairStart },
          { currency: "USD", observation_date: "2026-10-27", net_assets: String(m.end), observed_finished_at: pairEnd },
        ] } });
    },
  };
  const response = await performanceResponse(new Request("https://synthetic.invalid/api/performance/summary?scope=all&range=ALL"), env, deps);
  assert.equal(response.status, 200);
  return response.json();
}
const equivalentPair = await transferSummary("2026-10-27T00:00:00Z");
assert.equal(equivalentPair.twr_return_percent, 0, "same instant and equal opposite transfer leaves cohort return at zero");
for (const body of [await transferSummary("2026-10-27T00:00:00.001Z"),
  await transferSummary("2026-10-27T00:00:00Z", { amount: "49" }),
  await transferSummary("2026-10-27T00:00:00Z", { ref: "d" }),
  await transferSummary("2026-10-27T00:00:00Z", { type: "deposit" })]) {
  assert.equal(body.twr_return_percent, null, "different instant, amount, direction, or transfer reference stays unknown");
}
