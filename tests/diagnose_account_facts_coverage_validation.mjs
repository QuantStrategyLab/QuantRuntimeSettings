import test from "node:test";
import assert from "node:assert/strict";

import {
  buildReadonlyVerifyCookie,
  projectCoverageReport,
  renderMarkdownSummary,
  runDiagnostic,
} from "../scripts/diagnose_account_facts_coverage.mjs";
import { readReadonlyVerifySession } from "../web/strategy-switch-console/application/auth/session.js";

test("buildReadonlyVerifyCookie passes worker readReadonlyVerifySession verification", async () => {
  const secret = ["fixture", "verify", "value", "123456"].join("-");
  const origin = "https://console.example.workers.dev";
  const nowSec = Math.floor(Date.now() / 1000);
  const cookie = buildReadonlyVerifyCookie(origin, secret, { nowSec, ttlSeconds: 120 });
  const req = new Request(`${origin}/api/account-facts`, { headers: { Cookie: cookie } });
  const session = await readReadonlyVerifySession(req, { VERIFY_SESSION_SECRET: secret });
  assert.equal(session?.allowed, true);
  assert.equal(session?.readonlyVerify, true);
  assert.equal(session?.admin, false);
});

test("projectCoverageReport extracts binding_status, data_status, reason and strips balances/ids", () => {
  const nowMs = Date.parse("2026-12-14T10:00:00Z");
  const payload = {
    enabled: true,
    configured: true,
    account_options_revision: "rev-1",
    totals: { status: "unavailable", reason: "coverage_incomplete", by_currency: [{ currency: "USD", net_assets: 999999 }] },
    asset_coverage: {
      totals_status: "unavailable",
      totals_reason: "coverage_incomplete",
      management_coverage_status: "complete",
      management_counts: { active: 8, disabled: 0, paper: 0 },
      accounts: [
        { platform: "ibkr", account_key: "primary", status: "included", reason: null },
        { platform: "ibkr", account_key: "additional-2", status: "unavailable", reason: "snapshot_stale" },
        { platform: "schwab", account_key: ["ibkr", "U" + "000001"].join("_"), status: "unavailable", reason: "binding_missing" },
      ],
    },
    accounts: [
      {
        platform: "ibkr",
        account_key: "primary",
        broker_environment: "live",
        binding_status: "bound",
        binding_reason: null,
        identity_mismatch: false,
        data_status: "fresh",
        aggregation_status: "included",
        target_id: "secret-target-id",
        source_binding_id: "secret-binding-id",
        observation_date: "2026-12-14",
        observed_finished_at: "2026-12-14T08:00:00Z",
        balances: [{ currency: "USD", net_assets: 123456.78 }],
        positions: [{ symbol: "TQQQ", qty: 500 }],
      },
      {
        platform: "ibkr",
        account_key: "additional-2",
        broker_environment: "live",
        binding_status: "bound",
        binding_reason: null,
        identity_mismatch: false,
        data_status: "stale",
        aggregation_status: "included",
        observation_date: "2026-12-10",
        observed_finished_at: "2026-12-10T10:00:00Z",
        balances: [{ currency: "USD", net_assets: 55555 }],
      },
      {
        platform: "schwab",
        account_key: ["ibkr", "U" + "000001"].join("_"),
        broker_environment: "live",
        binding_status: "missing",
        binding_reason: "account_facts_binding_unmatched",
        identity_mismatch: false,
        data_status: "unavailable",
        aggregation_status: null,
        balances: [],
      },
    ],
  };

  const report = projectCoverageReport(payload, nowMs);
  assert.deepEqual(report.summary, { total_accounts: 3, included: 1, excluded: 0, unavailable: 2 });
  assert.equal(report.missing_or_excluded.length, 2);
  assert.equal(report.missing_or_excluded[0].account_key, "additional-2");
  assert.equal(report.missing_or_excluded[0].reason, "snapshot_stale");
  assert.equal(report.missing_or_excluded[1].account_key, "ibkr_[redacted]");
  assert.equal(report.missing_or_excluded[1].reason, "binding_missing");

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes("123456"));
  assert.ok(!serialized.includes("999999"));
  assert.ok(!serialized.includes("secret-target-id"));
  assert.ok(!serialized.includes("secret-binding-id"));
  assert.ok(!serialized.includes("TQQQ"));
  assert.ok(!serialized.includes("U" + "000001"));

  const md = renderMarkdownSummary(report);
  assert.ok(md.includes("**1/3** included"));
  assert.ok(md.includes("`snapshot_stale`"));
});

test("runDiagnostic calls GET /api/account-facts with signed cookie", async () => {
  let seenMethod = "";
  let seenCookie = "";
  const report = await runDiagnostic({
    env: {
      STRATEGY_SWITCH_CONSOLE_URL: "https://console.example.workers.dev/v2/",
      VERIFY_SESSION_SECRET: ["fixture", "verify", "value", "123456"].join("-"),
    },
    fetchImpl: async (url, opts) => {
      assert.equal(url, "https://console.example.workers.dev/api/account-facts");
      seenMethod = opts.method;
      seenCookie = opts.headers.Cookie;
      return new Response(JSON.stringify({ enabled: true, configured: true, accounts: [] }), { status: 200 });
    },
  });
  assert.equal(seenMethod, "GET");
  assert.ok(seenCookie.startsWith("__readonly_verify="));
  assert.equal(report.summary.total_accounts, 0);
});
