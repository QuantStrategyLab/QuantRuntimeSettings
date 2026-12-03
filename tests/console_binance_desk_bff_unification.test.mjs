import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readFactsModel } from "../web/strategy-switch-console/application/desk/accounts.js";
import { loadStoredBinanceAccountFacts } from "../web/strategy-switch-console/application/desk/binance_facts.js";
import { bookNav, overviewTotals } from "../web/strategy-switch-console/application/desk/overview.js";
import { BINANCE_FACTS_KEY, BINANCE_FACTS_SCHEMA, BINANCE_FACTS_KIND } from "../web/strategy-switch-console/binance_account_facts.js";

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
});

test("Frontend/Backend separation guardrail: Desk pages never call raw platform-specific endpoints", () => {
  const pagesDir = path.resolve("web/strategy-switch-console/frontend/src/desk/pages");
  const files = fs.readdirSync(pagesDir).filter(name => /\.(ts|tsx)$/.test(name));
  assert.ok(files.length > 0, "expected Desk page components");
  const forbidden = [
    "/api/binance-account-facts",
    "/api/binance-wallet-history",
    "/api/account-facts",
    "private_binance_account_facts",
  ];
  for (const file of files) {
    const text = fs.readFileSync(path.join(pagesDir, file), "utf8");
    for (const pattern of forbidden) {
      assert.equal(
        text.includes(pattern),
        false,
        `${file} must consume unified /api/desk/* BFF endpoints, not raw ${pattern}`,
      );
    }
  }
});
