import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { accountsProjection, readFactsModel } from "../web/strategy-switch-console/application/desk/accounts.js";
import { loadStoredBinanceAccountFacts } from "../web/strategy-switch-console/application/desk/binance_facts.js";
import { bookNav, overviewTotals } from "../web/strategy-switch-console/application/desk/overview.js";
import { BINANCE_FACTS_KEY, BINANCE_FACTS_SCHEMA, BINANCE_FACTS_KIND } from "../web/strategy-switch-console/binance_account_facts.js";
import worker, { __test } from "../web/strategy-switch-console/worker.js";

const NOW = Date.parse("2026-12-03T15:15:00Z");

const SAMPLE_CONFIG = {
  ok: true,
  value: {
    options: {
      ibkr: [
        { key: "ibkr-1", label: "IBKR 1", broker_environment: "live", account_scope: "live", account_selector: "U1000001" },
      ],
      binance: [
        { key: "main", label: "Binance", broker_environment: "live", account_scope: "spot+flexible_earn" },
      ],
    },
  },
};

const SAMPLE_TARGETS = [
  { id: "ibkr:ibkr-1", platform: "ibkr", key: "ibkr-1", config: SAMPLE_CONFIG.value.options.ibkr[0] },
  { id: "binance:main", platform: "binance", key: "main", config: SAMPLE_CONFIG.value.options.binance[0] },
];

const ENV = { ACCOUNT_FACTS_READ_MODEL_ENABLED: "true" };

function sampleBinanceBinding() {
  return {
    platform: "binance",
    account_key: "main",
    target_id: "binance:main",
    account_scope: "spot+flexible_earn",
    account_scope_sha256: "a".repeat(64),
    reader_revision: "1".repeat(40),
    approved_application_revision: "2".repeat(40),
    source_binding: { kind: BINANCE_FACTS_KIND, id: "b".repeat(64) },
  };
}

function sampleRawBinanceReport({
  finishedAt = "2026-12-03T15:08:00Z",
  startedAt = "2026-12-03T15:07:00Z",
  spotAt = "2026-12-03T15:07:20Z",
  earnAt = "2026-12-03T15:07:40Z",
  valuation = {
    status: "available",
    amount: "250.5",
    currency: "USDT",
    source: "GET /sapi/v1/asset/wallet/balance",
    scope: "provider_returned_wallet_rows",
    observed_at: "2026-12-03T15:07:50Z",
    wallet_count: 2,
  },
} = {}) {
  return {
    schema_version: BINANCE_FACTS_SCHEMA,
    platform: "binance",
    target_id: "binance:main",
    account_scope_sha256: "a".repeat(64),
    source_binding: { kind: BINANCE_FACTS_KIND, id: "b".repeat(64) },
    source_revision: "1".repeat(40),
    approved_application_revision: "2".repeat(40),
    observed_started_at: startedAt,
    observed_finished_at: finishedAt,
    spot_observed_at: spotAt,
    earn_observed_at: earnAt,
    snapshot_atomic: false,
    scope: "spot+flexible_earn",
    completeness: "complete_for_scope",
    assets: [
      { asset: "USDT", quantity: "250.5", spot_free: "250.5", spot_locked: "0", flexible_earn: "0" },
    ],
    uncovered_scopes: ["funding", "margin", "futures", "locked_earn"],
    no_order: true,
    execution_authority_granted: false,
    wallet_valuation: valuation,
  };
}

test("loadStoredBinanceAccountFacts reads binding-scoped KV key and enforces freshness and fail-closed states", async () => {
  const binding = sampleBinanceBinding();
  const seenKeys = [];
  const fresh = await loadStoredBinanceAccountFacts({}, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async (_env, key) => {
      seenKeys.push(key);
      return sampleRawBinanceReport();
    },
  }, { now: NOW });
  assert.deepEqual(seenKeys, [`${BINANCE_FACTS_KEY}:${binding.source_binding.id}`]);
  assert.equal(fresh.data_status, "fresh");
  assert.equal(fresh.observed_finished_at, "2026-12-03T15:07:50Z");
  assert.deepEqual(fresh.balances, [{ currency: "USDT", net_assets: "250.5" }]);

  // Stale (> 36h)
  const stale = await loadStoredBinanceAccountFacts({}, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async () => sampleRawBinanceReport({
      startedAt: "2026-12-01T00:00:00Z",
      spotAt: "2026-12-01T00:00:10Z",
      earnAt: "2026-12-01T00:00:20Z",
      finishedAt: "2026-12-01T00:00:40Z",
      valuation: {
        status: "available", amount: "250.5", currency: "USDT",
        source: "GET /sapi/v1/asset/wallet/balance", scope: "provider_returned_wallet_rows",
        observed_at: "2026-12-01T00:00:30Z", wallet_count: 2,
      },
    }),
  }, { now: NOW });
  assert.equal(stale.data_status, "stale");

  // Unavailable valuation -> explicit unavailable (never fresh)
  const noValuation = await loadStoredBinanceAccountFacts({}, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async () => sampleRawBinanceReport({
      valuation: {
        status: "unavailable", amount: null, currency: null, observed_at: null, wallet_count: null,
        source: "GET /sapi/v1/asset/wallet/balance", scope: "provider_returned_wallet_rows",
        reason_code: "wallet_balance_http_error",
      },
    }),
  }, { now: NOW });
  assert.equal(noValuation.data_status, "unavailable");
  assert.deepEqual(noValuation.balances, []);

  // KV read error -> explicit bound-but-unavailable (distinguishable from missing binding)
  const readError = await loadStoredBinanceAccountFacts({}, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async () => { throw new Error("kv_read_failed"); },
  }, { now: NOW });
  assert.equal(readError.data_status, "unavailable");
  assert.equal(readError.source_binding_id, binding.source_binding.id);
  assert.deepEqual(readError.balances, []);
});

test("readFactsModel bridges verified Binance snapshot into unified Desk overview totals", async () => {
  const deps = {
    factsBindings: async () => ({ schema_version: "qsl_account_facts_bindings.v1", bindings: [] }),
    factsStored: async () => new Map(),
    binanceFacts: async () => ({
      platform: "binance",
      account_key: "main",
      target_id: "binance:main",
      source_binding_id: "b".repeat(64),
      account_scope: "spot+flexible_earn",
      data_status: "fresh",
      observed_started_at: "2026-12-03T15:07:00Z",
      observed_finished_at: "2026-12-03T15:08:00Z",
      balances: [{ currency: "USDT", net_assets: "250.50" }],
    }),
  };

  const facts = await readFactsModel(ENV, deps, SAMPLE_CONFIG, NOW);
  assert.equal(facts.ok, true);
  const binanceRow = facts.model.accounts.find(row => row.platform === "binance");
  assert.ok(binanceRow);
  assert.equal(binanceRow.binding_status, "bound");
  assert.equal(binanceRow.data_status, "fresh");
  assert.deepEqual(binanceRow.balances, [{ currency: "USDT", net_assets: "250.50" }]);

  const nav = bookNav(binanceRow, facts, NOW);
  assert.equal(nav.status, "known");
  assert.equal(nav.currency, "USDT");
  assert.equal(nav.amount, "250.50");

  const { totals } = overviewTotals({ targets: SAMPLE_TARGETS, facts, now: NOW });
  assert.ok(totals.observed_live);
  assert.equal(totals.observed_live.included, 1);
  assert.equal(totals.observed_live.eligible, 2);
  assert.deepEqual(totals.observed_live.by_currency, [{ currency: "USDT", amount: "250.50" }]);
});

test("single-account Binance cohort produces complete single-currency NAV after pre-aggregation bridge", async () => {
  const onlyBinanceConfig = {
    ok: true,
    value: { options: { binance: SAMPLE_CONFIG.value.options.binance } },
  };
  const onlyBinanceTargets = [SAMPLE_TARGETS[1]];
  const deps = {
    factsBindings: async () => ({ schema_version: "qsl_account_facts_bindings.v1", bindings: [] }),
    factsStored: async () => new Map(),
    binanceFacts: async () => ({
      platform: "binance",
      account_key: "main",
      target_id: "binance:main",
      source_binding_id: "b".repeat(64),
      account_scope: "spot+flexible_earn",
      data_status: "fresh",
      observed_started_at: "2026-12-03T15:07:00Z",
      observed_finished_at: "2026-12-03T15:08:00Z",
      balances: [{ currency: "USDT", net_assets: "250.50" }],
    }),
  };

  const facts = await readFactsModel(ENV, deps, onlyBinanceConfig, NOW);
  assert.equal(facts.ok, true);
  assert.equal(facts.model.totals.status, "by_currency");
  const { reporting, totals } = overviewTotals({ targets: onlyBinanceTargets, facts, now: NOW });
  assert.equal(reporting, "USDT");
  assert.equal(totals.status, "complete");
  assert.equal(totals.nav, "250.5");
});

test("readFactsModel fails closed when Binance wallet_valuation is unavailable or scope mismatches", async () => {
  const deps = {
    factsBindings: async () => ({ schema_version: "qsl_account_facts_bindings.v1", bindings: [] }),
    factsStored: async () => new Map(),
    binanceFacts: async () => ({
      platform: "binance",
      account_key: "main",
      target_id: "binance:main",
      source_binding_id: "b".repeat(64),
      account_scope: "spot+flexible_earn",
      data_status: "unavailable",
      observed_started_at: "2026-12-03T15:07:00Z",
      observed_finished_at: "2026-12-03T15:08:00Z",
      balances: [],
    }),
  };

  const facts = await readFactsModel(ENV, deps, SAMPLE_CONFIG, NOW);
  assert.equal(facts.ok, true);
  const binanceRow = facts.model.accounts.find(row => row.platform === "binance");
  assert.equal(binanceRow.binding_status, "bound");
  assert.equal(binanceRow.data_status, "unavailable");
  assert.equal(bookNav(binanceRow, facts, NOW).status, "unknown");
  const { totals } = overviewTotals({ targets: SAMPLE_TARGETS, facts, now: NOW });
  assert.equal(totals.observed_live, undefined);

  // Scope mismatch must not attach snapshot to option.
  const mismatchFacts = await readFactsModel(ENV, {
    ...deps,
    binanceFacts: async () => ({
      platform: "binance",
      account_key: "main",
      target_id: "binance:main",
      source_binding_id: "b".repeat(64),
      account_scope: "wrong_scope",
      data_status: "fresh",
      observed_started_at: "2026-12-03T15:07:00Z",
      observed_finished_at: "2026-12-03T15:08:00Z",
      balances: [{ currency: "USDT", net_assets: "250.50" }],
    }),
  }, SAMPLE_CONFIG, NOW);
  const mismatchRow = mismatchFacts.model.accounts.find(row => row.platform === "binance");
  assert.equal(mismatchRow.binding_status, "missing");
});

test("readFactsModel isolates Binance read errors without breaking other accounts", async () => {
  const deps = {
    factsBindings: async () => ({ schema_version: "qsl_account_facts_bindings.v1", bindings: [] }),
    factsStored: async () => new Map(),
    binanceFacts: async () => { throw new Error("kv_timeout"); },
  };

  const facts = await readFactsModel(ENV, deps, SAMPLE_CONFIG, NOW);
  assert.equal(facts.ok, true);
  const binanceRow = facts.model.accounts.find(row => row.platform === "binance");
  assert.equal(binanceRow.binding_status, "missing");
  assert.equal(binanceRow.data_status, "unavailable");
  assert.equal(binanceRow.unavailable_reason, "binance_facts_read_failed");
});

test("loadStoredBinanceAccountFacts enforces exact shared 36h freshness threshold boundary", async () => {
  const binding = sampleBinanceBinding();
  const baseMs = Date.parse("2026-12-03T15:07:50Z");
  const atBoundary = await loadStoredBinanceAccountFacts({}, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async () => sampleRawBinanceReport(),
  }, { now: baseMs + 36 * 60 * 60 * 1000 });
  assert.equal(atBoundary.data_status, "fresh");

  const pastBoundary = await loadStoredBinanceAccountFacts({}, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async () => sampleRawBinanceReport(),
  }, { now: baseMs + 36 * 60 * 60 * 1000 + 1000 });
  assert.equal(pastBoundary.data_status, "stale");

  // Malformed binding without source_binding degrades fail-closed without throwing.
  const malformedRes = await loadStoredBinanceAccountFacts({}, {
    trustedBinanceFactsBinding: async () => ({ platform: "binance" }),
    readConfigJson: async () => { throw new Error("should not be reached"); },
  }, { now: NOW });
  assert.equal(malformedRes.binding_read_failed, true);
  assert.equal(malformedRes.data_status, "unavailable");
});

test("loadStoredBinanceAccountFacts rejects future/invalid timestamps and surfaces binding read failures", async () => {
  const binding = sampleBinanceBinding();
  const futurePayload = sampleRawBinanceReport({
    valuation: {
      status: "available",
      amount: "250.5",
      currency: "USDT",
      source: "GET /sapi/v1/asset/wallet/balance",
      scope: "provider_returned_wallet_rows",
      observed_at: "2026-12-03T16:30:00Z",
      wallet_count: 2,
    },
  });
  // normalizeBinanceAccountFacts itself rejects future observed_at (>5m skew) -> unavailable;
  // also verify loadStoredBinanceAccountFacts fails closed when now precedes observed_at.
  const futureRes = await loadStoredBinanceAccountFacts(ENV, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async () => futurePayload,
  }, { now: NOW });
  assert.equal(futureRes.data_status, "unavailable");
  assert.ok(typeof futureRes.unavailable_reason === "string" && futureRes.unavailable_reason.length > 0);
  assert.deepEqual(futureRes.balances, []);

  // Even if normalize succeeds at a later `now`, an invalid/future clock comparison marks unavailable (not stale).
  const nanNowRes = await loadStoredBinanceAccountFacts(ENV, {
    trustedBinanceFactsBinding: async () => binding,
    readConfigJson: async () => sampleRawBinanceReport(),
  }, { now: Number.NaN });
  assert.equal(nanNowRes.data_status, "unavailable");
  assert.equal(nanNowRes.unavailable_reason, "binance_snapshot_timestamp_invalid");
  assert.deepEqual(nanNowRes.balances, []);

  const errRes = await loadStoredBinanceAccountFacts(ENV, {
    trustedBinanceFactsBinding: async () => {
      const err = new Error("kv_down");
      err.code = "kv_unavailable";
      throw err;
    },
    readConfigJson: async () => { throw new Error("should not be called"); },
  }, { now: NOW });
  assert.equal(errRes.binding_read_failed, true);
  assert.equal(errRes.data_status, "unavailable");
  assert.equal(errRes.unavailable_reason, "kv_unavailable");

  const facts = await readFactsModel(ENV, {
    factsBindings: async () => ({ schema_version: "qsl_account_facts_bindings.v1", bindings: [] }),
    factsStored: async () => new Map(),
    binanceFacts: async () => errRes,
  }, SAMPLE_CONFIG, NOW);
  const binanceRow = facts.model.accounts.find(row => row.platform === "binance");
  assert.equal(binanceRow.binding_status, "missing");
  assert.equal(binanceRow.data_status, "unavailable");
  assert.equal(binanceRow.unavailable_reason, "kv_unavailable");
});

test("readFactsModel propagates unavailable_reason and feeds accountsProjection data_freshness", async () => {
  const deps = {
    factsBindings: async () => ({ schema_version: "qsl_account_facts_bindings.v1", bindings: [] }),
    factsStored: async () => new Map(),
    binanceFacts: async () => ({
      platform: "binance",
      account_key: "main",
      target_id: "binance:main",
      source_binding_id: "b".repeat(64),
      account_scope: "spot+flexible_earn",
      data_status: "unavailable",
      unavailable_reason: "binance_snapshot_missing",
      observed_started_at: null,
      observed_finished_at: null,
      balances: [],
    }),
  };
  const unavailableFacts = await readFactsModel(ENV, deps, SAMPLE_CONFIG, NOW);
  const unavailableRow = unavailableFacts.model.accounts.find(row => row.platform === "binance");
  assert.equal(unavailableRow.data_status, "unavailable");
  assert.equal(unavailableRow.unavailable_reason, "binance_snapshot_missing");

  const freshFacts = await readFactsModel(ENV, {
    ...deps,
    binanceFacts: async () => ({
      platform: "binance",
      account_key: "main",
      target_id: "binance:main",
      source_binding_id: "b".repeat(64),
      account_scope: "spot+flexible_earn",
      data_status: "fresh",
      observed_started_at: "2026-12-03T15:07:00Z",
      observed_finished_at: "2026-12-03T15:08:00Z",
      balances: [{ currency: "USDT", net_assets: "250.50" }],
    }),
  }, SAMPLE_CONFIG, NOW);
  const accountsView = accountsProjection({
    config: SAMPLE_CONFIG,
    facts: freshFacts,
    credential: { ok: false },
    now: NOW,
  });
  const binanceCard = accountsView.brokers.value.find(b => b.platform === "binance");
  assert.equal(binanceCard.data_freshness.data_status, "ready");
  assert.equal(binanceCard.data_freshness.age_seconds, 420);

  // Stale (>36h) Binance snapshot in an isolated single-account Binance cohort:
  // bookNav & accountsProjection mark it stale, while overviewTotals pins exact stale handling.
  const onlyBinanceConfig = {
    ok: true,
    value: { options: { binance: SAMPLE_CONFIG.value.options.binance } },
  };
  const onlyBinanceTargets = [SAMPLE_TARGETS[1]];
  const staleFacts = await readFactsModel(ENV, {
    ...deps,
    binanceFacts: async () => ({
      platform: "binance",
      account_key: "main",
      target_id: "binance:main",
      source_binding_id: "b".repeat(64),
      account_scope: "spot+flexible_earn",
      data_status: "stale",
      observed_started_at: "2026-12-01T00:00:00Z",
      observed_finished_at: "2026-12-01T00:01:00Z",
      balances: [{ currency: "USDT", net_assets: "250.50" }],
    }),
  }, onlyBinanceConfig, NOW);
  const staleRow = staleFacts.model.accounts.find(row => row.platform === "binance");
  assert.equal(staleRow.binding_status, "bound");
  assert.equal(staleRow.data_status, "stale");
  assert.equal(bookNav(staleRow, staleFacts, NOW).status, "stale");
  const staleAccountsView = accountsProjection({
    config: onlyBinanceConfig,
    facts: staleFacts,
    credential: { ok: false },
    now: NOW,
  });
  const staleCard = staleAccountsView.brokers.value.find(b => b.platform === "binance");
  assert.equal(staleCard.data_freshness.data_status, "stale");
  const staleOverview = overviewTotals({ targets: onlyBinanceTargets, facts: staleFacts, now: NOW });
  assert.equal(staleOverview.totals.status, "unavailable");
  assert.equal(staleOverview.totals.nav, null);
  assert.equal(staleOverview.totals.observed_live?.has_stale, true);
  assert.deepEqual(staleOverview.totals.observed_live?.by_currency, [{ currency: "USDT", amount: "250.50" }]);
});

test("Real worker wiring: /api/desk/accounts exercises production deskN1Deps Binance bridge", async () => {
  const material = {
    account_scope_sha256: "a".repeat(64),
    approved_application_revision: "2".repeat(40),
    reader_public_revision: "1".repeat(40),
    scope: "spot+flexible_earn",
  };
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(material)));
  const bindingId = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  const binding = {
    platform: "binance",
    account_key: "main",
    account_scope: "live",
    account_scope_sha256: material.account_scope_sha256,
    target_name: "main",
    service_name: "",
    deployment_selector: "dep-binance",
    account_selector: "spot",
    target_id: "binance-main",
    reader_revision: material.reader_public_revision,
    approved_application_revision: material.approved_application_revision,
    source_binding: { kind: BINANCE_FACTS_KIND, id: bindingId },
  };
  const nowIso = offsetMs => new Date(Date.now() + offsetMs).toISOString();
  const snapshot = sampleRawBinanceReport({
    startedAt: nowIso(-120_000),
    spotAt: nowIso(-100_000),
    earnAt: nowIso(-80_000),
    finishedAt: nowIso(-60_000),
    valuation: {
      status: "available",
      amount: "250.5",
      currency: "USDT",
      source: "GET /sapi/v1/asset/wallet/balance",
      scope: "provider_returned_wallet_rows",
      observed_at: nowIso(-65_000),
      wallet_count: 2,
    },
  });
  snapshot.target_id = binding.target_id;
  snapshot.source_binding = binding.source_binding;
  const accountOptions = {
    binance: [{
      key: "main",
      label: "Binance",
      broker_environment: "live",
      target_name: "main",
      service_name: "",
      deployment_selector: "dep-binance",
      account_scope: "live",
      account_selector: "spot",
    }],
  };
  const kvMap = new Map([
    ["account_options", JSON.stringify(accountOptions)],
    ["account_facts_bindings", JSON.stringify({ schema_version: "qsl_account_facts_bindings.v1", bindings: [] })],
    [`${BINANCE_FACTS_KEY}:${binding.source_binding.id}`, JSON.stringify(snapshot)],
  ]);
  const kv = {
    async get(key, type) {
      const val = kvMap.get(key) ?? null;
      if (val === null) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put() { throw new Error("read route must not write KV"); },
  };
  const doNamespace = {
    idFromName: () => "id",
    get: () => ({
      async fetch() {
        return new Response(JSON.stringify({
          ok: true,
          initialized: true,
          revision: 1,
          account_options: accountOptions,
          items: [],
          accounts: [],
          records: {},
        }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    }),
  };
  const env = {
    SESSION_SECRET: "synthetic-session-secret",
    ALLOWED_GITHUB_LOGINS: "synthetic-reader",
    ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    BINANCE_ACCOUNT_FACTS_BINDING_JSON: JSON.stringify(binding),
    STRATEGY_SWITCH_CONFIG: kv,
    STRATEGY_SWITCH_RUNTIME_INSTANCES: doNamespace,
  };
  const cookie = await __test.makeSession("synthetic-reader", [], env);
  const res = await worker.fetch(new Request("https://synthetic.example/api/desk/accounts", {
    headers: { Cookie: `qsl_switch_session=${cookie}` },
  }), env);
  assert.equal(res.status, 200);
  const payload = await res.json();
  const binanceBroker = payload.brokers.value.find(b => b.platform === "binance");
  assert.ok(binanceBroker, "expected binance broker card from real worker wiring");
  assert.equal(binanceBroker.data_freshness.data_status, "ready");

  // Also exercise /api/desk/overview end-to-end with the exact same production binding shape.
  const overviewRes = await worker.fetch(new Request("https://synthetic.example/api/desk/overview", {
    headers: { Cookie: `qsl_switch_session=${cookie}` },
  }), env);
  assert.equal(overviewRes.status, 200);
  const overviewPayload = await overviewRes.json();
  const binanceBookRow = overviewPayload.book.value.find(row => row.platform === "binance");
  assert.ok(binanceBookRow, "expected binance row in /api/desk/overview book");
  assert.equal(binanceBookRow.nav.status, "known");
  assert.equal(binanceBookRow.nav.currency, "USDT");
  assert.equal(binanceBookRow.nav.amount, "250.5");
});

test("Frontend/Backend separation guardrail: Desk frontend modules never call raw platform-specific endpoints", () => {
  const deskDir = fileURLToPath(new URL("../web/strategy-switch-console/frontend/src/desk", import.meta.url));
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
    }
  };
  walk(deskDir);
  assert.ok(files.length > 0, "expected Desk frontend modules");
  const forbidden = [
    "/api/binance-account-facts",
    "/api/binance-wallet-history",
    "/api/account-facts",
    "private_binance_account_facts",
  ];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(deskDir, file);
    for (const pattern of forbidden) {
      assert.equal(
        text.includes(pattern),
        false,
        `${rel} must consume unified /api/desk/* BFF endpoints, not raw ${pattern}`,
      );
    }
  }
});
