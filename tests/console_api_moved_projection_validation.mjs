import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performanceBlocks } from "../web/strategy-switch-console/application/console_api/performance.js";
import { createNotificationLogReader } from "../web/strategy-switch-console/application/console_api/notification_receipts.js";
import { accountExecutionEvidence, strategyTargetExecution } from "../web/strategy-switch-console/application/console_api/strategy_execution.js";
import { initialEnrollmentDigest } from "../web/strategy-switch-console/application/console_api/initial_enrollment.js";
import { isAggregateAssetAccount } from "../web/strategy-switch-console/performance_math.js";
import { __test as settingsWorker } from "../web/strategy-switch-console/worker.js";

// Backend assertions moved out of retired legacy-console UI tests. Each section names its source file.
// Only assertions on backend output are kept; rendering, labels and browser helpers went with the legacy console.

// --- console_asset_history_ui_validation.mjs (performanceBlocks assets curve status and coverage)
{
  const point = (day, value) => ({ date: `2026-01-${String(day).padStart(2, "0")}`, value, externalFlow: null });
  const history = (alias, points) => ({ id: `synthetic:${alias}:USD`, currency: "USD", points });
  const input = {
    accounts: [1000, 2000].map((value, i) => ({ platform: "synthetic", account_key: `synthetic-${i ? "b" : "a"}`,
      observation_date: "2026-01-08", observed_finished_at: "2026-01-08T12:00:00Z",
      balances: [{ currency: "USD", net_assets: String(value) }] })),
    histories: [history("synthetic-a", [point(1, 100), point(2, 101), point(3, 102), point(6, 106), point(7, 107), point(8, 108)]),
      history("synthetic-b", [2, 3, 4, 5, 6, 7, 8].map(day => point(day, 200 + day)))],
    today: "2026-01-08", now: Date.parse("2026-01-08T13:00:00Z"), year: 2026, month: 1, historyMaxStalenessDays: 1,
  };
  const assets = performanceBlocks(input).assets;
  assert.equal(assets.status, "ok");
  assert.equal(assets.per_currency[0].status, "ok");
  assert.equal(assets.curve_status, "partial", "healthy current balances cannot mask incomplete history");
  assert.equal(assets.history_per_currency[0].status, "partial");
  const days = assets.history_per_currency[0].points;
  const affected = new Set(days.flatMap(p => [...p.missing_accounts, ...p.forward_filled_accounts]));
  assert.equal(affected.size, 2, "affected accounts are deduplicated");
  assert.equal(assets.curve_coverage.forward_filled_points, 1, "carried balances are counted apart from same-day observations");
  assert.deepEqual(assets.points.map(p => p.breakBefore), [false, true, false, false, true, true, false, false]);
  const complete = performanceBlocks({ ...input, histories: [history("synthetic-a", [point(7, 107), point(8, 108)])] }).assets;
  assert.equal(complete.curve_status, "ok");
  const missingOnly = performanceBlocks({ ...input, histories: [history("synthetic-a", [point(7, 107), point(8, 108)]), history("synthetic-b", [])] }).assets;
  assert.equal(missingOnly.curve_status, "partial");
  const mixed = performanceBlocks({ ...input, histories: [...input.histories, { id: "synthetic-wallet", currency: "USDT", points: [point(7, 500), point(8, 500)] }] }).assets;
  assert.equal(mixed.history_per_currency.find(row => row.currency === "USD").status, "partial", "the selected currency keeps its partial history");
  assert.equal(mixed.history_per_currency.find(row => row.currency === "USDT").status, "ok");
  const stale = performanceBlocks({ ...input, today: "2026-01-12" }).assets;
  assert.equal(stale.status, "ok");
  assert.equal(stale.curve_status, "stale");
}

// --- console_currency_totals_ui_validation.mjs (native currency totals are never combined; drawdown reason)
{
  const blocks = performanceBlocks({ accounts: [
    { platform: "synthetic", account_key: "alpha", observation_date: "2026-10-16", observed_finished_at: "2026-10-16T10:00:00Z", balances: [{ currency: "USD", net_assets: "123" }] },
    { platform: "synthetic", account_key: "wallet", observation_date: "2026-10-16", observed_finished_at: "2026-10-16T10:00:00Z", balances: [{ currency: "USDT", net_assets: "456" }] },
  ], histories: [{ id: "alpha", currency: "USD", points: [{ date: "2026-10-14", value: 100 }, { date: "2026-10-15", value: 80 }] }],
    today: "2026-10-16", year: 2026, month: 10, now: Date.parse("2026-10-16T12:00:00Z") });
  assert.deepEqual(blocks.assets.per_currency.map(row => [row.currency, row.total, row.status]), [["USD", 123, "ok"], ["USDT", 456, "ok"]], "native amounts are never combined");
  assert.ok(blocks.assets.per_currency.every(row => row.latest_as_of !== undefined && row.account_count === 1 && row.excluded_account_count === 0));
  assert.equal(JSON.stringify(blocks.assets).includes("579"), false);
  assert.equal(blocks.summary.per_currency[0].max_drawdown.unavailable_reason, "no_cashflow_data", "the missing cash-flow reason stays diagnostic");
  assert.equal(blocks.summary.per_currency[0].max_drawdown.percent, null);
}

// --- console_notification_receipts_ui_validation.mjs (read-only receipt API classification)
{
  const options = { repository: "synthetic/receipts", token: "synthetic-token" };
  const read = async response => createNotificationLogReader(async () => response, () => 0)(options);
  const empty = await read(Response.json({ total_count: 0, workflow_runs: [] }));
  const partial = await read(Response.json({ total_count: 2, workflow_runs: [] }));
  const unknown = await read(Response.json({ workflow_runs: [] }));
  const failed = await read(new Response(null, { status: 403 }));
  const disconnected = await createNotificationLogReader()();
  assert.equal(empty.items.length, 0);
  assert.equal(empty.read_status, "no_data");
  assert.deepEqual(empty.read_reason_codes, ["no_completed_workflow_runs"]);
  assert.equal(partial.read_status, "partial");
  assert.ok(partial.read_reason_codes.includes("run_listing_incomplete"));
  assert.equal(unknown.read_status, "unknown");
  assert.ok(unknown.read_reason_codes.includes("run_listing_coverage_unknown"));
  assert.equal(failed.status, "read_failed");
  assert.equal(disconnected.status, "not_connected");
  for (const result of [empty, partial, unknown]) assert.ok(!("delivered" in result));
}

// --- fe8b_fix03_ui_validation.mjs (execution evidence from explicit configuration only)
{
  const account = { platform: "longbridge", account_alias: "paper", execution_mode: "live", dry_run_only: false };
  const explicit = (environment, target) => accountExecutionEvidence(
    { broker_environment: environment }, { source: "RUNTIME_TARGET_JSON", strategy_execution: strategyTargetExecution(target) });
  const cases = [
    [explicit("paper", account), "paper"], [explicit("live", account), "live"],
    [explicit("live", { execution_mode: "dry_run" }), "dry_run"],
    [explicit("live", { execution_mode: "live", dry_run_only: true }), "dry_run"],
    [explicit("live", { execution_mode: "paper" }), "unknown"],
    [explicit(undefined, account), "unknown"],
    [explicit("live", { execution_mode: "live" }), "unknown"],
  ];
  for (const [evidence, expected] of cases) {
    assert.equal(evidence.value, expected);
    assert.equal(evidence.status, expected === "unknown" ? "config_missing" : "confirmed");
  }
  const before = structuredClone(account);
  explicit("paper", account);
  assert.deepEqual(account, before, "inputs are not mutated");
}

// --- initial_enrollment_ui_validation.mjs (backend material digest)
{
  const material = { mode: "initial_enrollment", recovery_id: "synthetic", candidate_sha256: "a".repeat(64), facts_sha256: "b".repeat(64) };
  const digest = await initialEnrollmentDigest(material);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(await initialEnrollmentDigest(structuredClone(material)), digest, "the digest is deterministic");
  assert.notEqual(await initialEnrollmentDigest({ ...material, facts_sha256: "c".repeat(64) }), digest, "the digest binds the facts hash");
}

// --- account_declaration_projection_validation.mjs (aggregate eligibility from declarations)
{
  const declared = (environment) => ({environment,account_type:null,source:'user_declared'});
  assert.equal(isAggregateAssetAccount({facts:{user_declaration:declared('paper')}}),false);
  assert.equal(isAggregateAssetAccount({facts:{binding_environment:'paper',user_declaration:declared('live')}}),false);
  assert.equal(isAggregateAssetAccount({brokerEnvironment:'live',facts:{user_declaration:declared('paper')}}),true);
  assert.equal(isAggregateAssetAccount({facts:{user_declaration:declared('live')}}),true);
  assert.equal(isAggregateAssetAccount({facts:{user_declaration:declared(null)}}),true); // unknown keeps existing returns eligibility
}

// --- option_retirement_ui_validation.mjs (server accepts the strategy-only patch that clears the retired option draft)
{
  const profiles = settingsWorker.normalizeStrategyProfilesPayload([{ profile: "new", label: "Synthetic", domain: "us_equity", allowed_execution_modes: ["paper"], option_overlay_enabled: false }]);
  const observed = { platform: "longbridge", config: { supported_domains: ["us_equity"] }, draft: { overrides: { option_overlay_enabled: true, income_layer_enabled: true } } };
  const patch = { strategy_profile: "new", option_overlay_enabled: null };
  assert.doesNotThrow(() => settingsWorker.assertAccountDraftPatch(profiles, observed, patch, ""));
  const after = { ...observed.draft.overrides, ...patch };
  for (const [key, value] of Object.entries(after)) if (value === null) delete after[key];
  assert.equal(Object.hasOwn(after, "option_overlay_enabled"), false);
  assert.equal(after.income_layer_enabled, true);
  assert.doesNotThrow(() => settingsWorker.assertAccountDraftPatch(profiles, { ...observed, draft: { overrides: after } }, { strategy_profile: "new" }, ""));
}

// Backend value shape of effective account settings (the legacy UI consumer dcaSettingsReadout was removed).
const originalSettingsFetch = globalThis.fetch;
try {
  for (const profile of ["russell_top50_leader_rotation", "global_etf_rotation"]) {
    globalThis.fetch = async (url, options) => {
      assert.match(String(url), /^https:\/\/api\.github\.com\/repos\//);
      assert.equal(options.method || "GET", "GET");
      return Response.json({ variables: [{ name: "STRATEGY_PROFILE", value: profile }] });
    };
    const { effective, effectiveRead } = await settingsWorker.effectiveAccountSettings(
      { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-only" },
      { platform: "longbridge", config: { key: "synthetic-account", target_name: "synthetic-account" } },
    );
    assert.equal(effective.strategy_profile.value, profile);
    assert.equal(effectiveRead.dca_mode.reason, "dca_not_applicable");
    assert.equal(effectiveRead.dca_base_investment_usd.reason, "dca_not_applicable");
  }
} finally { globalThis.fetch = originalSettingsFetch; }

// --- strategy_display_identity_validation.mjs (strategy profile catalog and server ticket material key)
{
  const profiles = JSON.parse(readFileSync(new URL("../web/strategy-switch-console/strategy-profiles.example.json", import.meta.url), "utf8"));
  assert.equal(profiles.length, 23);
  assert.equal(new Set(profiles.map(profile => profile.label_zh)).size, profiles.length, "every profile has a distinct zh label");
  assert.equal(new Set(profiles.map(profile => profile.label_en)).size, profiles.length, "every profile has a distinct en label");
  const v7 = profiles.find(row => row.profile === "soxl_soxx_core_only_p2_v7_longterm_compounding_cash_reserve");
  assert.equal(v7.label_zh, "SOXL/SOXX 核心复利（现金保留）");
  assert.equal(v7.label_en, "SOXL/SOXX Core Compounding (Cash Reserve)");
  const configHash = "843ab4e93e81985c2b3becc61a2f0b971508ccf25afa59acf402e75f574514d1";
  const unbound = { ticket_id: "historical-ticket-id", strategy_profile: v7.profile, state: "awaiting_human", proposed_params: { candidate_id: v7.profile, config_sha256: configHash }, created_at: "2026-09-26T12:00:00Z", research_summary: { comparison: null, limitations: [] } };
  const normalized = settingsWorker.normalizeResearchPromotionTicket({ ...unbound, domain: v7.domain });
  assert.equal(normalized.ticket_id, unbound.ticket_id);
  assert.deepEqual(normalized.proposed_params, unbound.proposed_params, "normalisation keeps the proposed parameters");
  assert.match(await settingsWorker.researchPromotionMaterialKey(normalized), /^[0-9a-f]{64}$/);
}

// --- console_v2_operations_validation.mjs (server normalisation of switch inputs keeps the current option setting)
{
  const inputs = { platform: "longbridge", target_name: "synthetic-target", strategy_profile: "synthetic-profile", execution_mode: "live", option_overlay_mode: "current", margin_policy: "current" };
  assert.equal(settingsWorker.normalizeSwitchInputs(inputs).option_overlay_mode, "current", "the worker preserves the option setting");
  const omitted = { ...inputs }; delete omitted.option_overlay_mode;
  assert.ok(["enabled", "current"].includes(settingsWorker.normalizeSwitchInputs(omitted).option_overlay_mode), "an omitted option setting uses a known default");
}

console.log("console_api_moved_projection_validation: PASS");
