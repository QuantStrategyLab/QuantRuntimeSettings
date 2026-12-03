import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readFactsModel } from "../web/strategy-switch-console/application/desk/accounts.js";
import { bookNav, overviewTotals } from "../web/strategy-switch-console/application/desk/overview.js";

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

test("readFactsModel fails closed when Binance wallet_valuation is unavailable", async () => {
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
      balances: [],
    }),
  };

  const facts = await readFactsModel(ENV, deps, SAMPLE_CONFIG, NOW);
  assert.equal(facts.ok, true);
  const binanceRow = facts.model.accounts.find(row => row.platform === "binance");
  assert.equal(binanceRow.binding_status, "bound");
  assert.equal(bookNav(binanceRow, facts, NOW).status, "unknown");
  const { totals } = overviewTotals({ targets: SAMPLE_TARGETS, facts, now: NOW });
  assert.equal(totals.observed_live, undefined);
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
