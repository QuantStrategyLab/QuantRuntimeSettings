import assert from "node:assert/strict";
import { deskRibbonResponse, nextScheduledRun, projectFleetExecutionMode, ribbonTape } from "../web/strategy-switch-console/application/desk/ribbon.js";
import { isScheduledControlTarget, readbackTargets, targetObservationRole } from "../web/strategy-switch-console/application/desk/readback.js";
import { cleanAccountOption, normalizeAccountOptionsPayload, validateAccountOptionsSchemaOrThrow } from "../web/strategy-switch-console/application/strategy_and_account_normalizers/helpers.js";
import { NOW, account, summaryFor, world, get, body, conforms } from "./desk-n1-fixtures.mjs";

// ---------------------------------------------------------------- B2. control plane vs observation plane
{
  // Explicit roles win; only the recognized vocabulary is accepted. Binance and
  // snapshot_only targets default out of the scheduled control plane.
  for (const role of ["active", "paused", "snapshot_only", "archived"]) {
    assert.equal(targetObservationRole({ platform: "ibkr", config: { observation_role: role } }), role);
    assert.equal(targetObservationRole({ platform: "ibkr", config: { observation_role: ` ${role.toUpperCase()} ` } }), role);
  }
  assert.equal(targetObservationRole({ platform: "binance", config: {} }), "snapshot_only", "V2 Option A Binance is observation-only");
  assert.equal(targetObservationRole({ platform: "firstrade", config: { snapshot_only: true } }), "snapshot_only");
  assert.equal(targetObservationRole({ platform: "firstrade", config: { snapshot_only: false } }), "active");
  assert.equal(targetObservationRole({ platform: "firstrade", config: {} }), "active");
  assert.equal(targetObservationRole({ platform: "firstrade", config: { observation_role: "unknown" } }), "active",
    "an unrecognized role never silently leaves the control plane");
  assert.equal(targetObservationRole({ platform: "binance", config: { observation_role: "unknown" } }), "active",
    "an unrecognized role fails safe into the control plane for Binance too");
  assert.equal(isScheduledControlTarget({ platform: "binance", config: { observation_role: "active" } }), true,
    "an explicit active role wins over the platform default");
  assert.equal(isScheduledControlTarget({ platform: "firstrade", config: { observation_role: "paused" } }), false);

  // Explicit roles survive the env/KV normalizer round-trip.
  const loadedPaused = cleanAccountOption({ key: "paused-ft", target_name: "paused-ft",
    observation_role: " Paused ", snapshot_only: false }, "firstrade", 0);
  assert.deepEqual([loadedPaused.observation_role, loadedPaused.snapshot_only], ["paused", false],
    "an explicit paused role and strict boolean survive cleanAccountOption");
  const loadedSnapshot = cleanAccountOption({ key: "snap-ft", target_name: "snap-ft", snapshot_only: true }, "firstrade", 0);
  const loadedActiveBinance = cleanAccountOption({ key: "spot", target_name: "spot", observation_role: "active" }, "binance", 0);
  const loadedTargets = readbackTargets({ options: normalizeAccountOptionsPayload({
    firstrade: [loadedPaused, loadedSnapshot], binance: [loadedActiveBinance],
  }), revision: 3 });
  const loadedByTarget = new Map(loadedTargets.map(target => [target.id, target]));
  assert.equal(targetObservationRole(loadedByTarget.get("firstrade/paused-ft")), "paused",
    "a paused Firstrade stays paused after the env/KV round-trip");
  assert.equal(targetObservationRole(loadedByTarget.get("firstrade/snap-ft")), "snapshot_only");
  assert.equal(isScheduledControlTarget(loadedByTarget.get("binance/spot")), true,
    "an explicit active Binance stays in the control cohort");
  assert.throws(() => cleanAccountOption({ key: "bad", observation_role: "unknown" }, "firstrade", 0),
    /observation_role is invalid/, "an unknown role fails closed");
  assert.throws(() => cleanAccountOption({ key: "bad", snapshot_only: "true" }, "firstrade", 0),
    /snapshot_only must be boolean/, "a non-boolean snapshot_only is rejected");

  // Tape and next-run denominators: observation-only targets are outside the control
  // cohort, absent observation rows do not degrade control coverage, and stored runs render.
  const controlRows = summaryFor([account(0)], "2030-01-08").accounts;
  const controlAccount = { platform: "firstrade", key: "fake-0", target_id: "firstrade/target0" };
  const observationAccount = { platform: "binance", key: "spot", target_id: "binance/spot" };
  const observationRun = { id: "bn-run", started_at: "2030-01-08T14:31:00Z", finished_at: "2030-01-08T14:32:00Z",
    activity: "no_signal", errors_present: false };
  const absentObsTape = ribbonTape({
    days: [{ date: "2030-01-08", summary: { accounts: controlRows } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW,
  });
  assert.deepEqual([absentObsTape.tape.status, absentObsTape.tape.coverage.state, absentObsTape.tape.coverage.total],
    ["known", "complete", 1], "an absent observation-only row does not degrade scheduled control coverage");
  const mixedTape = ribbonTape({
    days: [{ date: "2030-01-08", summary: { accounts: [...controlRows,
      { platform: "binance", account_alias: "spot", status: "ok", completeness: "complete", as_of: "2030-01-08T14:30:00Z", runs: [observationRun] }] } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW,
  });
  assert.deepEqual([mixedTape.tape.status, mixedTape.tape.coverage.state, mixedTape.tape.coverage.total], ["known", "complete", 1]);
  assert.ok(mixedTape.tape.value.some(entry => entry.target_id === "binance/spot" && entry.id === "binance/spot#bn-run"),
    "an observation-only target's stored run is still rendered");
  const observationOnlyTape = ribbonTape({
    days: [{ date: "2030-01-08", summary: { accounts: [{ platform: "binance", account_alias: "spot", status: "ok",
      completeness: "complete", as_of: "2030-01-08T14:30:00Z", runs: [observationRun] }] } }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW,
  });
  assert.deepEqual([observationOnlyTape.tape.status, observationOnlyTape.tape.coverage.state, observationOnlyTape.tape.coverage.total],
    ["known", "complete", 0], "an observation-only-only console keeps a zero control denominator");
  assert.deepEqual(observationOnlyTape.tape.value.map(entry => entry.id), ["binance/spot#bn-run"],
    "its stored run survives the zero-denominator tape");
  const scheduledRow = { platform: "firstrade", account_alias: "fake-0", status: "ok", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", read_error_codes: [], runs: [],
    schedule: { state: "not_due", business_date: "2030-01-08", timezone: "America/New_York", next_due_at: "2030-01-08T20:55:00Z" } };
  const nextRun = nextScheduledRun({ summary: { accounts: [scheduledRow] }, accounts: [controlAccount, observationAccount],
    businessDate: "2030-01-08", now: NOW });
  assert.deepEqual([nextRun.status, nextRun.value.target_id, nextRun.coverage.included, nextRun.coverage.total],
    ["known", "firstrade/target0", 1, 1], "the observation-only target is not a missing schedule");

  // Zero control accounts plus a failed full-day read is unknown, not verified empty.
  const readFailedTape = ribbonTape({ days: [{ date: "2030-01-08", summary: null }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([readFailedTape.tape.status, readFailedTape.tape.reason, readFailedTape.tape.observed_at],
    ["unknown", "read_failed", null], "a failed read never fabricates an observation instant");

  // The zero-control branch honours run truncation.
  const truncatedAccounts = Array.from({ length: 6 }, (_, index) => ({ platform: "binance", key: `spot-${index}`,
    target_id: `binance/spot-${index}` }));
  const truncatedRows = truncatedAccounts.map((acct, accountIndex) => ({ platform: "binance", account_alias: acct.key,
    status: "ok", completeness: "complete", as_of: "2030-01-08T14:30:00Z",
    runs: Array.from({ length: 20 }, (_, runIndex) => ({ id: `run-${accountIndex}-${runIndex}`,
      started_at: `2030-01-08T14:${String(runIndex).padStart(2, "0")}:00Z`,
      finished_at: `2030-01-08T14:${String(runIndex).padStart(2, "0")}:30Z`, activity: "no_signal", errors_present: false })) }));
  const truncatedTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: truncatedRows } }],
    accounts: truncatedAccounts, date: "2030-01-08", readAt: NOW });
  assert.deepEqual([truncatedTape.tape.status, truncatedTape.tape.coverage.state, truncatedTape.tape.value.length,
    truncatedTape.tape.coverage.total], ["partial", "partial", 100, 0], "120 runs capped at 100 stay partial");
  assert.ok(truncatedTape.tape.coverage.reasons.includes("coverage_incomplete"));

  // A stale observation source still marks the displayed tape stale.
  const staleObservationRow = { platform: "binance", account_alias: "spot", status: "stale", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", runs: [observationRun] };
  const mixedStaleTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [...controlRows, staleObservationRow] } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([mixedStaleTape.tape.status, mixedStaleTape.stale], ["stale", true]);
  assert.ok(mixedStaleTape.tape.value.some(entry => entry.id === "binance/spot#bn-run"));
  const staleObservationOnlyTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [staleObservationRow] } }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([staleObservationOnlyTape.tape.status, staleObservationOnlyTape.stale], ["stale", true]);

  // An observation run without started_at keeps time_basis_unavailable and retains stored as_of.
  const undatedObservationRow = { platform: "binance", account_alias: "spot", status: "ok", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", runs: [{ ...observationRun, id: "undated-run", started_at: null }] };
  const undatedObservationTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [undatedObservationRow] } }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([undatedObservationTape.tape.status, undatedObservationTape.tape.reason],
    ["unknown", "time_basis_unavailable"], "an undated observation run is never a verified empty tape");
  assert.deepEqual(undatedObservationTape.observed, ["2030-01-08T14:30:00Z"]);
  const emptyControlRow = { platform: "firstrade", account_alias: "fake-0", status: "ok", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", runs: [] };
  const undatedMixedTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [emptyControlRow, undatedObservationRow] } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([undatedMixedTape.tape.status, undatedMixedTape.tape.coverage.state, undatedMixedTape.tape.coverage.reasons],
    ["partial", "partial", ["time_basis_unavailable"]],
    "an empty active day plus an undated observation run is partial, never verified empty");

  // Fleet mode votes over the control cohort only.
  const fleetAccounts = [
    { platform: "firstrade", key: "fake-0", target_id: "firstrade/target0", runtime_status_target_id: "rt.fake-0" },
    { platform: "binance", key: "spot", target_id: "binance/spot", runtime_status_target_id: "rt.spot" },
  ];
  const lifecycleEntry = (targetId, platform, mode, observedAt) => ({
    observed_at: "2030-01-08T14:59:00Z", evidence_valid_for_seconds: 3600,
    freshness: { data_status: "ready" }, deployment_freshness: { data_status: "ready" },
    target: { target_id: targetId, target: { platform, configured_state: "enabled", execution_mode: mode },
      deployment: { observed_at: observedAt, runtime_enabled: true, scheduler_state: "enabled",
        strategy_profile: "fake_growth", execution_mode: mode } },
  });
  const singleFleet = projectFleetExecutionMode({ accounts: fleetAccounts, now: NOW,
    snapshot: { errors: [], targets: [lifecycleEntry("rt.fake-0", "firstrade", "paper", "2030-01-08T14:50:00Z")] } });
  assert.deepEqual([singleFleet.status, singleFleet.mode, singleFleet.cohort_count, singleFleet.observed_count, singleFleet.observed_at],
    ["single_mode", "paper", 1, 1, "2030-01-08T14:50:00Z"]);
  assert.equal(singleFleet.cohort_basis, "scheduled_control_targets", "cohort_basis excludes the observation target");

  // Binding uniqueness spans active and observation targets; only the vote is control-only.
  const collisionActive = { platform: "firstrade", key: "fake-0", target_id: "firstrade/target0", runtime_status_target_id: "rt.shared" };
  const collisionObservation = { platform: "binance", key: "spot", target_id: "binance/spot", runtime_status_target_id: "rt.shared" };
  const collisionFleet = projectFleetExecutionMode({ accounts: [collisionActive, collisionObservation], now: NOW,
    snapshot: { errors: [], targets: [lifecycleEntry("rt.shared", "firstrade", "live", "2030-01-08T14:50:00Z")] } });
  assert.ok(collisionFleet.conflict_count > 0, "an active+observation target-id collision is a conflict");
  assert.equal(collisionFleet.status, "incomplete");
  assert.equal(collisionFleet.cohort_count, 1, "the observation target does not vote");
  assert.equal(collisionFleet.cohort_basis, "scheduled_control_targets");

  const collisionFirst = account(0);
  collisionFirst.option.runtime_status_target_id = "rt.shared";
  const collisionWorld = world({ accounts: [collisionFirst] });
  collisionWorld.deps.options = async () => ({ options: {
    firstrade: [collisionFirst.option],
    binance: [{ key: "spot", target_name: "spot", account_scope: "spot", account_selector: "spot",
      runtime_status_target_id: "rt.shared" }],
  }, revision: 3 });
  collisionWorld.deps.runtimeLifecycle = async () => ({ errors: [], targets: [
    lifecycleEntry("rt.shared", "firstrade", "live", "2030-01-08T14:50:00Z"),
  ] });
  const collisionRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), collisionWorld.env, collisionWorld.deps));
  conforms("ribbon", collisionRibbon);
  assert.ok(collisionRibbon.fleet_mode_summary.conflict_count > 0);
  assert.equal(collisionRibbon.console_state.mode.status, "unknown", "a binding conflict never publishes known(live)");
  assert.equal(collisionRibbon.console_state.mode.reason, "not_supported");

  // A complete fresh single-mode fleet reports single_mode in fleet_mode_summary while
  // console_state.mode stays not_supported until UI + contract docs adopt promotion together.
  const fleetFirst = account(0);
  fleetFirst.option.runtime_status_target_id = "rt.fake-0";
  const fleetSecond = account(1);
  fleetSecond.option.runtime_status_target_id = "rt.fake-1";
  const fleetWorld = world({ accounts: [fleetFirst, fleetSecond] });
  fleetWorld.deps.runtimeLifecycle = async () => ({ errors: [], targets: [
    lifecycleEntry("rt.fake-0", "firstrade", "live", "2030-01-08T14:50:00Z"),
    lifecycleEntry("rt.fake-1", "firstrade", "live", "2030-01-08T14:52:00Z"),
  ] });
  const fleetRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), fleetWorld.env, fleetWorld.deps));
  conforms("ribbon", fleetRibbon);
  assert.equal(fleetRibbon.fleet_mode_summary.status, "single_mode");
  assert.equal(fleetRibbon.fleet_mode_summary.mode, "live");
  assert.equal(fleetRibbon.fleet_mode_summary.observed_at, "2030-01-08T14:50:00Z");
  assert.equal(fleetRibbon.console_state.mode.status, "unknown");
  assert.equal(fleetRibbon.console_state.mode.reason, "not_supported");
  assert.equal(fleetRibbon.fleet_mode_summary.cohort_basis, "all_configured_targets",
    "an all-active fleet keeps the all-configured basis");
  const mixedWorldForMode = world({ accounts: [fleetFirst, fleetSecond] });
  mixedWorldForMode.deps.runtimeLifecycle = async () => ({ errors: [], targets: [
    lifecycleEntry("rt.fake-0", "firstrade", "paper", "2030-01-08T14:50:00Z"),
    lifecycleEntry("rt.fake-1", "firstrade", "live", "2030-01-08T14:52:00Z"),
  ] });
  const mixedRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), mixedWorldForMode.env, mixedWorldForMode.deps));
  conforms("ribbon", mixedRibbon);
  assert.equal(mixedRibbon.fleet_mode_summary.status, "mixed", "mixed fleet evidence reports mixed status");
  assert.equal(mixedRibbon.fleet_mode_summary.mode, null);
  assert.equal(mixedRibbon.fleet_mode_summary.observed_count, 2);
  assert.equal(mixedRibbon.fleet_mode_summary.cohort_count, 2);
  assert.equal(mixedRibbon.console_state.mode.reason, "not_supported", "mixed fleet evidence is not a global mode");

  const staleLifecycleWorld = world({ accounts: [fleetFirst] });
  staleLifecycleWorld.deps.runtimeLifecycle = async () => ({
    errors: [],
    targets: [{
      ...lifecycleEntry("rt.fake-0", "firstrade", "live", "2030-01-08T10:00:00Z"),
      freshness: { data_status: "stale" },
      deployment_freshness: { data_status: "stale" },
    }],
  });
  const staleLifecycleRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), staleLifecycleWorld.env, staleLifecycleWorld.deps));
  conforms("ribbon", staleLifecycleRibbon);
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.status, "incomplete", "stale lifecycle evidence degrades fleet_mode_summary");
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.mode, null);
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.stale_count, 1);
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.observed_count, 0);
  assert.equal(staleLifecycleRibbon.console_state.mode.status, "unknown", "stale lifecycle evidence never promotes console_state.mode");
  assert.equal(staleLifecycleRibbon.console_state.mode.reason, "not_supported");

  // Non-string observation_role and contradictory active + snapshot_only:true are rejected fail-closed.
  assert.throws(
    () => cleanAccountOption({ key: "bin", label: "Binance", target_name: "bin", observation_role: ["active"] }, "binance", 0),
    /must be a string/,
    "array observation_role must be rejected instead of coerced via String()",
  );
  assert.throws(
    () => cleanAccountOption({ key: "bin", label: "Binance", target_name: "bin", observation_role: "active", snapshot_only: true }, "binance", 0),
    /cannot combine observation_role active with snapshot_only true/,
  );
  assert.throws(
    () => validateAccountOptionsSchemaOrThrow({ binance: [{ key: "bin", label: "Binance", target_name: "bin", observation_role: "active", snapshot_only: true }] }),
    /cannot combine observation_role active with snapshot_only true/,
  );

  // Binding conflicts across observation-only targets and missing snapshots fail closed.
  const obsA = { platform: "longbridge", key: "hk", target_id: "longbridge/hk", runtime_status_target_id: "shared-obs", observation_role: "paused" };
  const obsB = { platform: "longbridge", key: "sg", target_id: "longbridge/sg", runtime_status_target_id: "shared-obs", observation_role: "paused" };
  const actA = { platform: "ibkr", key: "main", target_id: "ibkr/main", runtime_status_target_id: "ibkr-main" };
  const obsCollideFleet = projectFleetExecutionMode({
    accounts: [actA, obsA, obsB],
    snapshot: { errors: [], targets: [lifecycleEntry("ibkr-main", "ibkr", "live", "2030-01-08T14:55:00Z")] },
    now: NOW,
  });
  assert.equal(obsCollideFleet.status, "incomplete");
  assert.equal(obsCollideFleet.mode, null);
  assert.equal(obsCollideFleet.observed_count, 1, "the active control target is fresh/observed; only the observation collision blocks single_mode");
  assert.ok(obsCollideFleet.conflict_count >= 2);
  assert.ok(obsCollideFleet.reasons.includes("runtime_binding_conflict"));

  // End-to-end deskRibbonResponse: a clean fresh single-mode control target with two colliding
  // observation-only targets never promotes console_state.mode to known(live).
  const obsCollideWorld = world({ accounts: [fleetFirst] });
  obsCollideWorld.deps.options = async () => ({
    options: {
      firstrade: [fleetFirst.option],
      longbridge: [
        { key: "hk", target_name: "hk", account_scope: "hk", account_selector: "hk", observation_role: "paused", runtime_status_target_id: "shared-obs" },
        { key: "sg", target_name: "sg", account_scope: "sg", account_selector: "sg", observation_role: "paused", runtime_status_target_id: "shared-obs" },
      ],
    },
    revision: 3,
  });
  obsCollideWorld.deps.runtimeLifecycle = async () => ({
    errors: [],
    targets: [lifecycleEntry("rt.fake-0", "firstrade", "live", "2030-01-08T14:50:00Z")],
  });
  const obsCollideRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), obsCollideWorld.env, obsCollideWorld.deps));
  conforms("ribbon", obsCollideRibbon);
  assert.equal(obsCollideRibbon.fleet_mode_summary.observed_count, 1);
  assert.ok(obsCollideRibbon.fleet_mode_summary.conflict_count >= 2);
  assert.equal(obsCollideRibbon.console_state.mode.status, "unknown");
  assert.equal(obsCollideRibbon.console_state.mode.reason, "not_supported");

  // All-observation fleet (zero control targets) with colliding runtime bindings stays incomplete.
  const obsOnlyCollideFleet = projectFleetExecutionMode({
    accounts: [obsA, obsB],
    snapshot: { errors: [], targets: [] },
    now: Date.parse("2026-08-18T15:00:00.000Z"),
  });
  assert.equal(obsOnlyCollideFleet.status, "incomplete");
  assert.equal(obsOnlyCollideFleet.cohort_count, 0);
  assert.equal(obsOnlyCollideFleet.conflict_count, 2);
  assert.ok(obsOnlyCollideFleet.reasons.includes("runtime_binding_conflict"));

  const noSnapCollide = projectFleetExecutionMode({
    accounts: [actA, { ...obsA, runtime_status_target_id: "ibkr-main" }],
    snapshot: null,
    now: Date.parse("2026-08-18T15:00:00.000Z"),
  });
  assert.ok(noSnapCollide.conflict_count >= 2);
  assert.ok(noSnapCollide.reasons.includes("runtime_binding_conflict"));

  // Partial, read_failed, stale, and null-as_of observation rows degrade honestly.
  const partialObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2026-08-18", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "partial", completeness: "incomplete", as_of: "2026-08-18T14:30:00.000Z", runs: [] }] } }],
    date: "2026-08-18",
    readAt: "2026-08-18T15:00:00.000Z",
  });
  assert.equal(partialObsTape.tape.status, "unknown");
  assert.equal(partialObsTape.tape.reason, "coverage_incomplete");

  const mixedFailedObsTape = ribbonTape({
    accounts: [actA, obsA],
    days: [{
      date: "2026-08-18",
      summary: {
        accounts: [
          { platform: "ibkr", account_alias: "main", status: "ok", completeness: "complete", as_of: "2026-08-18T14:55:00.000Z", runs: [] },
          { platform: "longbridge", account_alias: "hk", status: "read_failed", as_of: null, runs: [] },
        ],
      },
    }],
    date: "2026-08-18",
    readAt: "2026-08-18T15:00:00.000Z",
  });
  assert.equal(mixedFailedObsTape.tape.status, "partial");
  assert.ok(mixedFailedObsTape.tape.coverage.reasons.includes("read_failed"));

  const staleEmptyObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2026-08-18", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "stale", completeness: "complete", as_of: "2026-08-18T14:30:00.000Z", runs: [] }] } }],
    date: "2026-08-18",
    readAt: "2026-08-18T15:00:00.000Z",
  });
  assert.equal(staleEmptyObsTape.stale, true);
  assert.equal(staleEmptyObsTape.tape.status, "stale");
  assert.equal(staleEmptyObsTape.tape.observed_at, "2026-08-18T14:30:00Z");

  // Present empty observation row missing as_of never fabricates observed_at from readAt.
  const nullAsOfEmptyObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2030-01-08", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "ok", completeness: "complete", as_of: null, runs: [] }] } }],
    date: "2030-01-08",
    readAt: NOW,
  });
  assert.equal(nullAsOfEmptyObsTape.tape.status, "unknown");
  assert.equal(nullAsOfEmptyObsTape.tape.reason, "time_basis_unavailable");
  assert.equal(nullAsOfEmptyObsTape.tape.observed_at, null);

  // Round-trip validation directly through validateAccountOptionsSchemaOrThrow (including id-only entries).
  const schemaRoundTrip = validateAccountOptionsSchemaOrThrow({
    firstrade: [
      { key: "paused-ft", label: "Paused FT", target_name: "paused-ft", observation_role: " Paused ", snapshot_only: false },
      { key: "paused-ft", label: "Active FT", target_name: "paused-ft", observation_role: "active", snapshot_only: false },
      { id: "id-only-ft", label: "ID Only FT", observation_role: "archived", snapshot_only: true },
    ],
    binance: [{ key: "spot", label: "Binance", target_name: "spot", snapshot_only: true }],
  });
  assert.equal(schemaRoundTrip.firstrade[0].observation_role, "paused");
  assert.equal(schemaRoundTrip.firstrade[0].snapshot_only, false);
  assert.equal(schemaRoundTrip.firstrade[1].observation_role, "active");
  assert.equal(schemaRoundTrip.firstrade[2].key, "id-only-ft");
  assert.equal(schemaRoundTrip.firstrade[2].observation_role, "archived");
  assert.equal(schemaRoundTrip.firstrade[2].snapshot_only, true);
  assert.equal(schemaRoundTrip.binance[0].snapshot_only, true);
  assert.throws(
    () => validateAccountOptionsSchemaOrThrow({ firstrade: [{ key: "bad", target_name: "bad", observation_role: "invalid" }] }),
    /observation_role is invalid/,
  );

  // Zero-control console with absent rows never fabricates observed_at from readAt.
  const absentObsOnlyTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2030-01-08", summary: { accounts: [] } }],
    date: "2030-01-08",
    readAt: NOW,
  });
  assert.deepEqual([absentObsOnlyTape.tape.status, absentObsOnlyTape.tape.reason, absentObsOnlyTape.tape.observed_at],
    ["unknown", "time_basis_unavailable", null]);
  const obsOnlyNextRun = nextScheduledRun({
    summary: { accounts: [] }, accounts: [obsA], businessDate: "2030-01-08", now: NOW,
  });
  assert.deepEqual([obsOnlyNextRun.status, obsOnlyNextRun.reason], ["unknown", "source_unavailable"]);

  // Zero-control runs-present row missing as_of degrades explicitly to unknown(time_basis_unavailable).
  const nullObservedObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2030-01-08", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "ok", completeness: "complete", as_of: null, runs: [observationRun] }] } }],
    date: "2030-01-08",
    readAt: NOW,
  });
  assert.equal(nullObservedObsTape.tape.status, "unknown");
  assert.equal(nullObservedObsTape.tape.reason, "time_basis_unavailable");
  assert.equal(nullObservedObsTape.tape.observed_at, null);

  // End-to-end deskRibbonResponse with a non-Binance paused Firstrade target alongside an active target.
  const activeFt = account(0);
  activeFt.option.runtime_status_target_id = "rt.active-ft";
  const pausedFt = account(1);
  pausedFt.option.observation_role = "paused";
  pausedFt.option.runtime_status_target_id = "rt.paused-ft";
  const mixedRoleWorld = world({
    accounts: [activeFt, pausedFt],
    summaries: {
      "2030-01-07": summaryFor([activeFt], "2030-01-07"),
      "2030-01-08": {
        date: "2030-01-08",
        accounts: [{
          platform: "firstrade", account_alias: activeFt.key, status: "ok", completeness: "complete",
          as_of: "2030-01-08T14:30:00Z", read_error_codes: [], runs: summaryFor([activeFt], "2030-01-08").accounts[0].runs,
          schedule: { state: "not_due", business_date: "2030-01-08", timezone: "America/New_York", next_due_at: "2030-01-08T20:55:00Z" },
        }],
      },
    },
  });
  mixedRoleWorld.deps.runtimeLifecycle = async () => ({
    errors: [],
    targets: [lifecycleEntry("rt.active-ft", "firstrade", "live", "2030-01-08T14:50:00Z")],
  });
  const mixedRoleRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), mixedRoleWorld.env, mixedRoleWorld.deps));
  conforms("ribbon", mixedRoleRibbon);
  assert.deepEqual([mixedRoleRibbon.tape.status, mixedRoleRibbon.tape.coverage.included, mixedRoleRibbon.tape.coverage.total], ["known", 1, 1]);
  assert.deepEqual([mixedRoleRibbon.next_run.status, mixedRoleRibbon.next_run.coverage.included, mixedRoleRibbon.next_run.coverage.total], ["known", 1, 1]);
  assert.equal(mixedRoleRibbon.fleet_mode_summary.cohort_count, 1);
  assert.equal(mixedRoleRibbon.fleet_mode_summary.cohort_basis, "scheduled_control_targets");
  assert.equal(mixedRoleRibbon.fleet_mode_summary.status, "single_mode");
  assert.equal(mixedRoleRibbon.fleet_mode_summary.mode, "live");
  assert.equal(mixedRoleRibbon.console_state.mode.status, "unknown");
  assert.equal(mixedRoleRibbon.console_state.mode.reason, "not_supported");
}
