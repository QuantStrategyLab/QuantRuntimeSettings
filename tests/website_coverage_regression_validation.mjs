import assert from "node:assert/strict";
import { test } from "node:test";
import { accountFreshness, currencyTotals, currencyDrawdowns } from "../web/strategy-switch-console/application/console_api/performance_snapshots.js";
import { performanceResponse } from "../web/strategy-switch-console/application/console_api/performance_routes.js";
import { aggregateEquity } from "../web/strategy-switch-console/performance_math.js";
import { maxDrawdown, performanceBlocks } from "../web/strategy-switch-console/application/console_api/performance.js";

const now = Date.parse("2026-10-27T12:00:00Z");
const account = (key, date = "2026-10-27", changes = {}) => ({
  platform: "synthetic", account_key: key, binding_status: "bound", broker_environment: "live",
  observed_finished_at: `${date}T10:00:00Z`, observation_date: date,
  balances: [{ currency: "USD", net_assets: "100" }], ...changes,
});
const row = accounts => currencyTotals(accounts, accountFreshness(accounts, now))[0];

test("three accounts crossing a UTC day cannot remove five fresh known balances from the current total", () => {
  const accounts = Array.from({ length: 8 }, (_, i) => account(`synthetic-${i}`, "2026-10-26"));
  assert.equal(row(accounts).total, 800);
  assert.equal(row(accounts).account_count, 8);
  for (const current of accounts.slice(0, 3)) {
    current.observation_date = "2026-10-27";
    current.observed_finished_at = "2026-10-27T10:00:00Z";
  }
  const total = row(accounts);
  assert.equal(total.total, 800);
  assert.equal(total.account_count, 8);
  assert.equal(total.expected_account_count, 8);
  assert.equal(total.status, "ok");
  assert.equal(total.unavailable_reason, null);
  assert.equal(total.observation_date, null, "different observation days do not become a fabricated common date");
  assert.equal(total.as_of, "2026-10-26T10:00:00Z");
  assert.equal(total.latest_as_of, "2026-10-27T10:00:00Z");
  assert.equal(total.account_coverage.length, 8);
  assert.equal(total.account_coverage.filter(entry => entry.included).length, 8);
  for (const entry of total.account_coverage.slice(3)) {
    assert.equal(entry.unavailable_reason, null);
    assert.equal(entry.observation_date, "2026-10-26");
    assert.equal(entry.freshness, "fresh", "a different valuation date is not automatically stale");
    assert.equal(entry.account_ref, `synthetic:${entry.account_alias}`);
  }
});

test("snapshot exclusions distinguish missing, identity, invalid amount/date and stale evidence", () => {
  const accounts = [account("current"), account("bad-amount", undefined, { balances: [{ currency: "USD", net_assets: "" }] }),
    account("bad-date", undefined, { observation_date: "not-a-date" }),
    account("duplicate", undefined, { balances: [{ currency: "USD", net_assets: "100" }, { currency: "USD", net_assets: "100" }] }),
    { platform: "synthetic", account_key: "missing", snapshot_unavailable_reason: "identity_mismatch" }];
  const total = row(accounts);
  assert.equal(total.total, 100);
  assert.deepEqual(total.account_coverage.map(entry => entry.unavailable_reason),
    [null, "invalid_balance", "invalid_valuation_date", "duplicate_currency", "identity_mismatch"]);
  assert.equal(total.account_coverage.at(-1).as_of, null);
  assert.equal(total.account_coverage.at(-1).freshness, "unknown");
  const old = row([account("old", "2026-10-20")]);
  assert.equal(old.total, 100, "existing stale subtotal policy is retained");
  assert.equal(old.status, "stale");
  assert.equal(old.account_coverage[0].included, true);
  assert.equal(old.account_coverage[0].unavailable_reason, "snapshot_stale");
  const mixedAges = row([account("fresh"), account("stale", "2026-10-20")]);
  assert.equal(mixedAges.total, 200, "last known stale amounts are retained with their original status");
  assert.equal(mixedAges.account_count, 2);
  assert.equal(mixedAges.status, "stale");
  assert.equal(mixedAges.stale, true);
  assert.equal(mixedAges.as_of, "2026-10-20T10:00:00Z");
  assert.equal(mixedAges.latest_as_of, "2026-10-27T10:00:00Z");
  assert.equal(mixedAges.observation_date, null);
  assert.equal(mixedAges.account_coverage.find(entry => entry.account_alias === "stale").fresh, false);
});

test("missing and future observations remain excluded from latest known totals and time ranges", () => {
  const accounts = [account("fresh"), account("future", "2026-10-28"),
    { platform: "synthetic", account_key: "missing", snapshot_unavailable_reason: "snapshot_invalid" }];
  const total = currencyTotals(accounts, accountFreshness(accounts, now), ["synthetic:missing"])[0];
  assert.equal(total.total, 100);
  assert.equal(total.account_count, 1);
  assert.equal(total.status, "partial");
  assert.equal(total.as_of, "2026-10-27T10:00:00Z");
  assert.equal(total.latest_as_of, "2026-10-27T10:00:00Z");
  assert.equal(total.observation_date, "2026-10-27");
  assert.equal(total.account_coverage.find(entry => entry.account_alias === "future").included, false);
  assert.equal(total.account_coverage.find(entry => entry.account_alias === "missing").included, false);
  assert.equal(total.account_coverage.find(entry => entry.account_alias === "missing").unavailable_reason, "snapshot_invalid");
});

test("currency coverage separates known other currencies while retaining unknown members", () => {
  const accounts = [account("usd"), account("wallet", undefined, { balances: [{ currency: "USDT", net_assets: "50" }] }),
    { platform: "synthetic", account_key: "unknown" }];
  const totals = currencyTotals(accounts, accountFreshness(accounts, now), ["synthetic:unknown"]);
  for (const total of totals) {
    assert.equal(total.status, "partial");
    assert.equal(total.expected_account_count, 2);
    assert.equal(total.account_coverage.length, 2);
    assert.equal(total.account_coverage.find(entry => entry.account_alias === "unknown").included, false);
    assert.equal(total.account_coverage.find(entry => entry.account_alias === "unknown").unavailable_reason, "no_snapshot");
  }
  assert.equal(totals[0].account_coverage.some(entry => entry.account_alias === "wallet"), false);
  assert.equal(totals[1].account_coverage.some(entry => entry.account_alias === "usd"), false);
});

test("balance coverage counts unknown snapshot members without counting known other currencies or history failures twice", () => {
  const accounts = Array.from({ length: 7 }, (_, i) => account(`synthetic-${i}`));
  const input = { accounts, histories: [], now, today: "2026-10-27", year: 2026, month: 10 };
  const missing = performanceBlocks({ ...input,
    accounts: [...accounts, { platform: "synthetic", account_key: "missing" }],
  }).assets.per_currency[0];
  assert.equal(missing.total, 700);
  assert.equal(missing.account_count, 7);
  assert.equal(missing.expected_account_count, 8);
  assert.equal(missing.excluded_account_count, 1);
  assert.equal(missing.status, "partial");
  const otherCurrency = performanceBlocks({ ...input,
    accounts: [...accounts, account("wallet", undefined, { balances: [{ currency: "USDT", net_assets: "50" }] })],
  }).assets.per_currency.find(total => total.currency === "USD");
  assert.equal(otherCurrency.account_count, 7);
  assert.equal(otherCurrency.expected_account_count, 7);
  assert.equal(otherCurrency.excluded_account_count, 0);
  const historyOnly = performanceBlocks({ ...input, failed: [accounts[0].account_key] }).assets.per_currency[0];
  assert.equal(historyOnly.total, 700);
  assert.equal(historyOnly.account_count, 7);
  assert.equal(historyOnly.expected_account_count, 7);
  assert.equal(historyOnly.excluded_account_count, 0);
  assert.equal(historyOnly.status, "ok", "history-only failures do not erase qualified balance coverage");
  const legacyFailure = performanceBlocks({ ...input, failed: ["unrepresented-source"] }).assets.per_currency[0];
  assert.equal(legacyFailure.total, 700);
  assert.equal(legacyFailure.expected_account_count, 7);
  assert.equal(legacyFailure.excluded_account_count, 1);
  assert.equal(legacyFailure.status, "partial", "an excluded source outside accounts still prevents a complete claim");
});

const json = (body, status = 200) => Response.json(body, { status });
const defaults = {
  json, readSession: async () => ({ allowed: true }),
  accountOptions: async () => ({ options: { synthetic: [{ key: "synthetic-a", broker_environment: "live" }] } }),
  facts: async () => json({ accounts: [account("synthetic-a")] }),
  history: async request => new URL(request.url).searchParams.get("projection") === "currencies"
    ? json({ok:true,platform:"synthetic",account_key:"synthetic-a",projection:"currencies",currencies:["USD"]})
    : json({ platform: "synthetic", account_key: "synthetic-a", series: { currency: "USD", points: [] } }),
  benchmarks: async () => json({ points: [] }),
};
const read = async (endpoint, deps = {}, query = "") => {
  const clock = Date.now;
  Date.now = () => now;
  try {
    const response = await performanceResponse(new Request(`https://synthetic.invalid/api/performance/${endpoint}${query}`), {}, { ...defaults, ...deps });
    return { status: response.status, body: await response.json() };
  } finally {
    Date.now = clock;
  }
};

test("all facts-dependent endpoints return retryable 503 for unreadable source, without reading unrelated data", async () => {
  for (const endpoint of ["calendar", "summary", "returns", "assets", "holdings"]) {
    let unrelated = 0;
    const result = await read(endpoint, {
      facts: async () => json({ error: "synthetic-private-source-detail" }, 503),
      history: async () => { unrelated++; throw Error("not expected"); },
      benchmarks: async () => { unrelated++; throw Error("not expected"); },
    });
    assert.equal(result.status, 503, endpoint);
    assert.equal(result.body.status, "unavailable", endpoint);
    assert.equal(result.body.unavailable_reason, "stored_records_unreadable");
    if (endpoint !== "holdings") assert.deepEqual(result.body.coverage.read_failures, ["account_facts_unreadable"]);
    assert.equal(JSON.stringify(result.body).includes("synthetic-private-source-detail"), false);
    assert.equal(unrelated, 0);
  }
});

test("explicitly disabled source stays distinct from read failure", async () => {
  for (const endpoint of ["summary", "assets", "holdings"]) {
    const result = await read(endpoint, { facts: async () => json({ error: "account_facts_disabled" }, 404) });
    assert.equal(result.status, 200);
    assert.notEqual(result.body.status, "unavailable");
    if (endpoint !== "holdings") assert.deepEqual(result.body.coverage.read_failures, []);
    assert.equal(result.body.account_freshness[0].unavailable_reason, "account_facts_disabled");
  }
});

test("history read failure preserves known balances but exposes partial source status", async () => {
  const result = await read("assets", { history: async () => json({}, 503) });
  assert.equal(result.status, 200);
  assert.equal(result.body.per_currency[0].total, 100);
  assert.equal(result.body.status, "ok", "current balances retain their separate snapshot health");
  assert.equal(result.body.curve_status, "unavailable", "failed history cannot be described as successful empty history");
  assert.equal(result.body.curve_unavailable_reason, "stored_records_unreadable");
  assert.equal(result.body.history_per_currency[0].status, "unavailable");
  assert.deepEqual(result.body.coverage.read_failures, ["synthetic-a"]);
});

test("an unreadable currency history stays distinct from another currency's successful empty history", async () => {
  const result = await read("assets", {
    facts: async () => json({ accounts: [account("synthetic-a", undefined, {
      balances: [{ currency: "USD", net_assets: "100" }, { currency: "HKD", net_assets: "50" }],
    })] }),
    history: async request => new URL(request.url).searchParams.get("projection") === "currencies"
      ? json({ok:true,platform:"synthetic",account_key:"synthetic-a",projection:"currencies",currencies:["USD","HKD"]})
      : new URL(request.url).searchParams.get("currency") === "USD"
        ? json({}, 503) : json({ platform: "synthetic", account_key: "synthetic-a", series: { currency: "HKD", points: [] } }),
  });
  const histories = new Map(result.body.history_per_currency.map(history => [history.currency, history]));
  assert.equal(histories.get("USD").status, "unavailable");
  assert.equal(histories.get("USD").unavailable_reason, "stored_records_unreadable");
  assert.equal(histories.get("HKD").status, "no_data");
  assert.equal(histories.get("HKD").unavailable_reason, "snapshot_history_missing");
});

test("identity failures retain per-account reasons instead of indistinguishable missing snapshots", async () => {
  for (const [changes, reason] of [[{ identity_mismatch: true }, "identity_mismatch"],
    [{ binding_status: "missing" }, "identity_not_bound"], [{ aggregation_status: "duplicate" }, "aggregation_duplicate"],
    [{ aggregation_status: "conflict" }, "aggregation_conflict"]]) {
    const result = await read("assets", {
      accountOptions: async () => ({ options: { synthetic: [{ key: "synthetic-a" }, { key: "synthetic-b" }] } }),
      facts: async () => json({ accounts: [account("synthetic-a"), account("synthetic-b", undefined, changes)] }),
    });
    assert.equal(result.body.per_currency[0].total, 100);
    assert.equal(result.body.per_currency[0].account_coverage.find(entry => entry.account_alias === "synthetic-b").unavailable_reason, reason);
  }
});

test("a missing member withholds currency drawdown rather than certifying its surviving subset", () => {
  const drawdown = currencyDrawdowns([{ id: "present", currency: "USD", points: [
    { date: "2026-10-26", value: 100, externalFlow: 0 }, { date: "2026-10-27", value: 80, externalFlow: 0 },
  ] }, { id: "missing", currency: "USD", points: [] }], "ALL", "2026-10-27", aggregateEquity, maxDrawdown)[0];
  assert.equal(drawdown.max_drawdown.percent, null);
  assert.equal(drawdown.max_drawdown.unavailable_reason, "snapshot_history_missing");
});
