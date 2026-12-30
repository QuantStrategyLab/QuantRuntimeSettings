import assert from "node:assert/strict";
import { deskOverviewResponse } from "../web/strategy-switch-console/application/desk/overview.js";
import { dormantRoster, dormantSummary, pausedDigestGroups } from "../web/strategy-switch-console/application/desk/dormant.js";
import { readColdSafePortfolioSnapshot } from "../web/strategy-switch-console/application/digest_portfolio_context/live_snapshot.js";
import { digestPortfolioContextResponse } from "../web/strategy-switch-console/application/digest_portfolio_context/http.js";

function lifecycle(now, age = 0) {
  const observed_at = new Date(now - age).toISOString();
  const deployment = {
    observed_at, runtime_enabled: true, effective_runtime_enabled: true, scheduler_state: "enabled",
    coverage: { serving_revision_confirmed: true, identity_verified: true },
  };
  return { errors: [], targets: [{
    observed_at, evidence_valid_for_seconds: 3600,
    freshness: { data_status: "ready" }, deployment_freshness: { data_status: "ready" },
    target: { target_id: "firstrade.primary", target: { platform: "firstrade" }, deployment },
  }] };
}

async function context(env, deps) {
  const token = "synthetic_read_only_digest_fixture_000";
  const url = new URL("https://example.invalid/api/internal/digest-portfolio-context?business_day=2030-01-07");
  const request = new Request(url, { headers: { Authorization: "Bearer " + token } });
  const response = await digestPortfolioContextResponse(request, { ...env, DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: token }, url, {
    now: deps.now,
    readLiveSnapshot: e => readColdSafePortfolioSnapshot(e, deps),
  });
  assert.equal(response.status, 200);
  return (await response.json()).portfolio_context;
}

/** One broker account behind an active, a paused and a parked target is reported once. */
async function validateSharedAccounts({ account, world, conforms }) {
  const read = async (accounts, runtimeTargets) => {
    const { deps, env } = world({ accounts, credential: "not_due" });
    Object.assign(env, { STRATEGY_SWITCH_CONFIG: {}, STRATEGY_SWITCH_RUNTIME_INSTANCES: {} });
    deps.runtimeTargets = runtimeTargets;
    const response = await deskOverviewResponse(new Request("https://example.invalid/api/desk/overview"), env, deps);
    const data = await response.json();
    conforms("overview", data);
    const listed = (await context(env, deps)).accounts.map(row => row.base_amount ?? null);
    return { shared: data.book.value.map(row => row.shared_account), dormant: data.dormant ?? [], listed };
  };
  const identity = "fake-native-shared";
  const older = account(1, { identity, amount: "900", staleHours: 240 });
  older.option.observation_role = "paused";
  const parked = account(2, { identity, amount: "800", staleHours: 480 });
  const seen = await read([account(0, { identity }), older, parked, account(3)],
    { "firstrade.fake-0": {}, "firstrade.fake-1": {}, "firstrade.fake-2": { desired_state: "dormant" }, "firstrade.fake-3": {} });
  assert.deepEqual(seen.shared, [undefined, "duplicate", undefined], "the newest row of a shared account counts");
  assert.deepEqual(seen.dormant.flatMap(group => group.last_nav), [], "a parked target adds no second balance");
  assert.deepEqual(seen.listed, [1000, 1000], "the daily report lists a shared account once");
  const disputed = await read([account(0, { identity }), account(1, { identity, amount: "900" })],
    { "firstrade.fake-0": {}, "firstrade.fake-1": {} });
  assert.deepEqual(disputed.shared, ["conflict", "conflict"], "different values at one time are not summed");
  assert.deepEqual(disputed.listed, [null, null]);
}

export async function validateDormantCoverage({ account, world, conforms, golden }) {
  const accounts = [account(0), account(1, { amount: "7000", staleHours: 240 }), account(2), account(3)];
  accounts[1].option.runtime_status_target_id = "firstrade.primary";
  delete accounts[2].current;
  const { deps, env, calls } = world({ accounts, credential: "not_due" });
  env.STRATEGY_SWITCH_CONFIG = {};
  env.STRATEGY_SWITCH_RUNTIME_INSTANCES = {};
  deps.runtimeTargets = {
    "firstrade.fake-0": {}, "firstrade.primary": { desired_state: "dormant" },
    "firstrade.fake-2": { desired_state: "dormant" }, "firstrade.fake-3": { desired_state: "dormant" },
  };
  const overview = async () => {
    const response = await deskOverviewResponse(new Request("https://example.invalid/api/desk/overview"), env, deps);
    const data = await response.json();
    conforms("overview", data);
    return data;
  };
  const full = await overview();
  assert.deepEqual(full.totals.coverage, { state: "complete", included: 1, total: 1, reasons: [] });
  assert.equal(full.totals.nav, "1000");
  assert.equal(full.totals.runs_today.value.done, 1);
  assert.equal(full.equity_curve.coverage.total, 1);
  assert.equal(full.book.value.length, 1);
  assert.equal(full.snapshot_at, "2030-01-08T14:58:00Z");
  assert.deepEqual(full.freshness, { data_status: "ready", age_seconds: 120 });
  assert.deepEqual(full.needs_you.value, []);
  assert.equal(full.dormant.length, 1);
  assert.equal(full.dormant[0].count, 3);
  assert.deepEqual(full.dormant[0].last_nav.map(nav => nav.amount), ["7000", "1000"]);
  assert.equal(calls.filter(call => call === "account_facts_list").length, 1);
  assert.equal(calls.filter(call => call === "account_facts_history_read").length, 1);
  golden("overview", "dormant", full);
  await validateSharedAccounts({ account, world, conforms });

  deps.runtimeLifecycle = async () => lifecycle(deps.now());
  const drift = await overview();
  assert.deepEqual(drift.needs_you.value.map(item => item.kind), ["config_drift"]);
  assert.equal(drift.needs_you.value[0].target_id, "firstrade/target1");
  assert.equal(drift.fleet_mode_summary.cohort_count, 1);
  assert.deepEqual(drift.totals.coverage, full.totals.coverage);
  const digest = await context(env, deps);
  assert.equal(digest.total_equity, 1000);
  assert.equal(digest.covered_accounts, 1);
  assert.equal(digest.total_accounts, 1);
  assert.equal(digest.stale_accounts, undefined);
  // Every account is listed, parked ones included, without keys or free labels.
  assert.deepEqual(digest.accounts.map(row => [row.kind, row.amount ?? null, row.base_amount ?? null]),
    [["live", 1000, 1000], ["idle", 7000, 7000], ["idle", null, null], ["idle", 1000, 1000]]);
  assert.ok(digest.accounts.every(row => Object.keys(row).every(key => ["platform", "kind", "name", "currency", "amount", "date", "base_amount"].includes(key))));
  assert.equal(digest.dormant[0].drift_count, 1);
  assert.deepEqual(digest.dormant[0].last_nav, full.dormant[0].last_nav);
  assert.doesNotMatch(JSON.stringify(digest), /fake-|target1|primary/);

  const raw = lifecycle(deps.now());
  const deployment = raw.targets[0].target.deployment;
  delete deployment.effective_runtime_enabled;
  deployment.scheduler_state = "paused";
  deps.runtimeLifecycle = async () => raw;
  assert.equal((await overview()).needs_you.value.length, 1);
  assert.equal((await context(env, deps)).dormant[0].drift_count, 1);
  deployment.coverage.identity_verified = false;
  assert.deepEqual((await overview()).needs_you.value, []);
  assert.equal((await context(env, deps)).dormant[0].drift_count, 0);

  deps.runtimeLifecycle = async () => lifecycle(deps.now(), 7200001);
  assert.deepEqual((await overview()).needs_you.value, []);
  assert.equal((await context(env, deps)).dormant[0].drift_count, 0);
  deps.runtimeTargets["firstrade.primary"] = {};
  deps.runtimeTargets["firstrade.fake-2"] = {};
  const incomplete = await overview();
  assert.equal(incomplete.freshness.data_status, "stale");
  assert.equal(incomplete.totals.coverage.total, 3);
  assert.equal(incomplete.totals.coverage.included, 1);
  assert.equal(incomplete.totals.observed_live.eligible, 3);
  assert.equal(incomplete.totals.observed_live.has_stale, true);
  assert.deepEqual(incomplete.book.value.map(row => row.nav.status), ["known", "stale", "unknown"]);
  const partial = await context(env, deps);
  assert.deepEqual([partial.total_accounts, partial.covered_accounts, partial.stale_accounts], [3, 2, 1]);

  // Console-paused managed targets remain visible in overview.book for interactive switching:
  // stale/missing paused rows stay quiet, while a fresh paused row still contributes its observed balance.
  accounts[1].option.observation_role = "paused";
  accounts[2].option.observation_role = "paused";
  deps.runtimeTargets["firstrade.fake-3"] = { desired_state: "managed" };
  accounts[3].option.observation_role = "paused";
  const pausedView = await overview();
  assert.equal(pausedView.book.value.length, 4, "all managed accounts appear in book for console switching");
  assert.equal(pausedView.book.value[1].observation_role, "paused");
  assert.equal(pausedView.book.value[1].nav.amount, "7000", "paused rows still display last known NAV");
  assert.equal(pausedView.freshness.data_status, "ready", "paused stale/missing rows never degrade freshness");
  assert.deepEqual(pausedView.totals.coverage, { state: "complete", included: 2, total: 2, reasons: [] });
  assert.equal(pausedView.totals.nav, "2000");
  const pausedDigest = await context(env, deps);
  assert.deepEqual([pausedDigest.total_accounts, pausedDigest.covered_accounts, pausedDigest.stale_accounts], [2, 2, undefined]);
  assert.equal(pausedDigest.dormant[0].platform, "firstrade");
  assert.equal(pausedDigest.dormant[0].count, 3, "a paused account owes no run, however fresh its balance is");
  assert.equal(pausedDigest.dormant[0].all_paused, undefined, "the platform still has an active account");
  assert.deepEqual(pausedDigest.accounts.map(row => row.kind), ["live", "idle", "idle", "idle"]);
  accounts[0].option.observation_role = "paused";
  assert.equal((await context(env, deps)).dormant[0].all_paused, true, "fresh balances do not hide that all are paused");
  // The live program trades its account, although the old strategy of that account is paused.
  const { options, ...rest } = await deps.options();
  const plain = deps.options;
  deps.options = async () => ({ ...rest, options: { ...options, ibkr: [{ ...accounts[0].option, key: "program", target_name: "program" }] } });
  env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY = "program";
  const programKind = async () => (await context(env, deps)).accounts.find(row => row.platform === "ibkr").kind;
  env.STRATEGY_SWITCH_CONFIG = { get: async () => null };
  assert.equal(await programKind(), "idle", "a program that never reported trades nothing");
  env.STRATEGY_SWITCH_CONFIG = { get: async key => key.endsWith(":live") ? "{}" : null };
  assert.equal(await programKind(), "live");
  env.STRATEGY_SWITCH_CONFIG = {};
  delete env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY;
  deps.options = plain;
  delete accounts[0].option.observation_role;

  // A managed target that omits observation_role fails closed to paused and stays quiet when stale/missing.
  delete accounts[1].option.observation_role;
  deps.runtimeTargets["firstrade.primary"] = { desired_state: "managed" };
  const unsetManagedView = await overview();
  assert.equal(unsetManagedView.book.value[1].observation_role, "paused");
  assert.equal(unsetManagedView.freshness.data_status, "ready");
  assert.deepEqual(unsetManagedView.totals.coverage, { state: "complete", included: 2, total: 2, reasons: [] });

  // Paper targets (dormant or quiet-paused) must never leak virtual paper balances into Dormant NAV
  // in either Console overview or daily digest context, while still participating in runtime drift checks.
  const paperLive = account(0);
  paperLive.option.observation_role = "active";
  const paperAcc = {
    ...account(1, { amount: "602842.94", staleHours: 240 }),
    option: {
      ...account(1).option,
      key: "paper",
      broker_environment: "paper",
      account_scope: "paper",
      observation_role: "paused",
      runtime_status_target_id: "firstrade.paper",
    },
  };
  paperAcc.current = { ...paperAcc.current, account_scope: "paper", broker_environment: "paper" };
  const paperWorld = world({ accounts: [paperLive, paperAcc], credential: "not_due" });
  paperWorld.env.STRATEGY_SWITCH_CONFIG = {};
  paperWorld.env.STRATEGY_SWITCH_RUNTIME_INSTANCES = {};
  paperWorld.deps.runtimeTargets = {
    "firstrade.fake-0": { desired_state: "managed" },
    "firstrade.paper": { desired_state: "managed" },
  };
  const paperPausedDigest = await context(paperWorld.env, paperWorld.deps);
  assert.equal(paperPausedDigest.dormant, undefined, "quiet-paused paper account must not emit Dormant last NAV");

  paperWorld.deps.runtimeTargets["firstrade.paper"] = { desired_state: "dormant" };
  const paperOverviewResp = await deskOverviewResponse(
    new Request("https://example.invalid/api/desk/overview"),
    paperWorld.env,
    paperWorld.deps,
  );
  const paperOverview = await paperOverviewResp.json();
  conforms("overview", paperOverview);
  assert.deepEqual(paperOverview.dormant, [], "dormant paper target must not appear in Console Dormant line");
  const paperDormantDigest = await context(paperWorld.env, paperWorld.deps);
  assert.equal(paperDormantDigest.dormant, undefined, "dormant paper target must not emit Dormant last NAV in digest");

  // Mixed live + paper dormant drift on the same platform: Console keeps both drift items,
  // while digest drift_count only counts the eligible live target (drift_count <= count).
  const mixedLiveDormant = {
    ...account(2, { amount: "50", staleHours: 240 }),
    option: { ...account(2).option, runtime_status_target_id: "firstrade.primary" },
  };
  const mixedWorld = world({ accounts: [paperLive, mixedLiveDormant, paperAcc], credential: "not_due" });
  mixedWorld.env.STRATEGY_SWITCH_CONFIG = {};
  mixedWorld.env.STRATEGY_SWITCH_RUNTIME_INSTANCES = {};
  mixedWorld.deps.runtimeTargets = {
    "firstrade.fake-0": { desired_state: "managed" },
    "firstrade.primary": { desired_state: "dormant" },
    "firstrade.paper": { desired_state: "dormant" },
  };
  const baseLifecycle = lifecycle(mixedWorld.deps.now());
  const paperDriftEntry = {
    ...baseLifecycle.targets[0],
    target: { ...baseLifecycle.targets[0].target, target_id: "firstrade.paper" },
  };
  mixedWorld.deps.runtimeLifecycle = async () => ({
    errors: [],
    targets: [baseLifecycle.targets[0], paperDriftEntry],
  });
  const mixedOverviewResp = await deskOverviewResponse(
    new Request("https://example.invalid/api/desk/overview"),
    mixedWorld.env,
    mixedWorld.deps,
  );
  const mixedOverview = await mixedOverviewResp.json();
  conforms("overview", mixedOverview);
  assert.equal(mixedOverview.dormant.length, 1);
  assert.equal(mixedOverview.dormant[0].count, 1);
  assert.deepEqual(mixedOverview.dormant[0].last_nav.map(nav => nav.amount), ["50"]);
  assert.equal(mixedOverview.needs_you.value.length, 2, "Console still surfaces drift for both live and paper dormant targets");
  const mixedDigest = await context(mixedWorld.env, mixedWorld.deps);
  assert.equal(mixedDigest.dormant.length, 1);
  assert.equal(mixedDigest.dormant[0].count, 1);
  assert.equal(mixedDigest.dormant[0].drift_count, 1, "digest drift_count aligns with eligible live dormant cohort");
  assert.deepEqual(mixedDigest.dormant[0].last_nav.map(nav => nav.amount), ["50"]);

  // Retired platforms (e.g. binance) must also be omitted from Dormant display lines.
  const retiredTarget = {
    id: "binance/live",
    platform: "binance",
    key: "live",
    config: { key: "live", observation_role: "paused", runtime_status_target_id: "binance.live" },
  };
  assert.deepEqual(pausedDigestGroups([retiredTarget], [retiredTarget], null), []);
  assert.deepEqual(
    dormantRoster([], { "binance.live": { desired_state: "dormant", no_runtime: true } }),
    [],
  );
  const retiredSummary = dormantSummary(
    [retiredTarget],
    null,
    [],
    null,
    mixedWorld.deps.now(),
    { "binance.live": { desired_state: "dormant", no_runtime: true } },
  );
  assert.deepEqual(retiredSummary.groups, []);
}
