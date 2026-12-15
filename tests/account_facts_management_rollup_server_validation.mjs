import assert from "node:assert/strict";
import { aggregateAccountFactsTotals, accountFactsAssetCoverage } from "../web/strategy-switch-console/account_facts.js";
import { managementCohort } from "../web/strategy-switch-console/application/account_mapping/management_cohort.js";

// Moved from the retired management_rollup_veto_validation.mjs: the server-side judgement of the same mixed
// management rows (totals, coverage, cohort disposition). The legacy browser rollup and its rendering are gone.
{
  const fact = extra => ({
    platform: "ibkr", account_key: "synthetic-main", binding_status: "bound", identity_status: "partial_identity", identity_mismatch: false,
    data_status: "fresh", broker_environment: "live", account_scope: "LIVE", observation_date: "2026-10-20",
    observed_started_at: "2026-10-20T02:00:00Z", observed_finished_at: "2026-10-20T02:00:05Z", aggregation_status: "included",
    balances: [{ currency: "USD", net_assets: "100" }], cash: [{ currency: "USD", cash_balance: "10" }],
    management_status: "managed", evidence_state: "known", management_revision: 1, ...extra,
  });
  const managed = fact();
  const declaredPaper = fact({ account_key: "synthetic-declared", broker_environment: null, account_scope: null, aggregation_status: "included",
    user_declaration: { source: "user_declared", environment: "paper", account_type: null },
    management_status: "unknown", evidence_state: "unknown", management_revision: null });
  // The server judges the same mixed rows the same way.
  const dep = key => ({ platform: "ibkr", key });
  const cohort = managementCohort({ format: "qsl_account_management_readback.v1", status: "available", physical_grouping_complete: true,
    evidence_scope: "synthetic", observed_at: "2026-11-18T00:00:00.000Z", instance_revision: 1, policy_revision: 1,
    groups: [{ deployments: [dep("synthetic-main")], management_status: "managed", evidence_state: "known", scope: "live" }] });
  const serverRow = (row, key) => ({ ...row, platform: "ibkr", account_key: key, binding_status: "bound", data_status: "fresh", balances: [{ currency: "USD", net_assets: "100" }], cash: [{ currency: "USD", available_cash: "10", cash_balance: "10" }] });
  const serverRows = [serverRow(managed, "synthetic-main"), serverRow(declaredPaper, "synthetic-declared")];
  const identities = new Map(serverRows.map(row => [row, JSON.stringify(row.account_key)]));
  assert.equal(aggregateAccountFactsTotals(serverRows, identities, cohort).status, "unavailable", "the server withholds the same total");
  const serverControl = [serverRow(managed, "synthetic-main")];
  assert.equal(aggregateAccountFactsTotals(serverControl, new Map(serverControl.map(row => [row, "x"])), cohort).status, "by_currency", "known-live control still sums");

  // B04 cross-consumer disposition consistency: server totals, server coverage,
  // platform rollup, and rendered PlatformFactsSummary share the cohort disposition.
  const fullCohort = managementCohort({ format: "qsl_account_management_readback.v1", status: "available", physical_grouping_complete: true,
    evidence_scope: "synthetic", observed_at: "2026-11-18T00:00:00.000Z", instance_revision: 1, policy_revision: 1,
    groups: [
      { deployments: [dep("syn-live")], management_status: "managed", evidence_state: "known", scope: "live", reasons: [] },
      { deployments: [dep("syn-paper-cert")], management_status: "managed", evidence_state: "known", scope: "paper", reasons: [] },
      { deployments: [dep("syn-unknown")], management_status: "unknown", evidence_state: "unknown", scope: "live", reasons: ["effective_state_missing"] },
      { deployments: [dep("syn-sib-l"), dep("syn-sib-p")], management_status: "managed", evidence_state: "known", scope: "live", reasons: [] },
    ] });
  const liveSrv = serverRow(managed, "syn-live");
  const certPaperNoOwn = serverRow({ ...managed, broker_environment: null, account_scope: null,
    user_declaration: { source: "user_declared", environment: "live", account_type: null } }, "syn-paper-cert");
  const certRows = [structuredClone(liveSrv), certPaperNoOwn];
  const certTot = aggregateAccountFactsTotals(certRows, new Map(certRows.map((r, i) => [r, `id-${i}`])), fullCohort);
  const certCov = accountFactsAssetCoverage(certRows, certTot, fullCohort);
  assert.equal(certTot.by_currency[0].net_assets, "100", "certified paper with live declaration excluded from server sum");
  assert.equal(certCov.accounts[1].reason, "paper_account");

  const paperOnlyCohort = managementCohort({ format: "qsl_account_management_readback.v1", status: "available", physical_grouping_complete: true,
    evidence_scope: "synthetic", observed_at: "2026-11-18T00:00:00.000Z", instance_revision: 1, policy_revision: 1,
    groups: [{ deployments: [dep("syn-paper-cert")], management_status: "managed", evidence_state: "known", scope: "paper", reasons: [] }] });
  const paperOnlyRows = [structuredClone(certPaperNoOwn)];
  const paperOnlyTot = aggregateAccountFactsTotals(paperOnlyRows, new Map([[paperOnlyRows[0], "id-p"]]), paperOnlyCohort);
  const paperOnlyCov = accountFactsAssetCoverage(paperOnlyRows, paperOnlyTot, paperOnlyCohort);
  assert.equal(paperOnlyTot.reason, "no_managed_non_paper_accounts");
  assert.equal(paperOnlyCov.accounts[0].reason, "paper_account");

  const unkDeclaredPaper = serverRow({ ...managed, broker_environment: null, account_scope: null,
    user_declaration: { source: "user_declared", environment: "paper", account_type: null } }, "syn-unknown");
  const unkRows = [structuredClone(liveSrv), unkDeclaredPaper];
  const unkTot = aggregateAccountFactsTotals(unkRows, new Map(unkRows.map((r, i) => [r, `id-${i}`])), fullCohort);
  const unkCov = accountFactsAssetCoverage(unkRows, unkTot, fullCohort);
  assert.equal(unkTot.reason, "management_status_unknown");
  assert.equal(unkCov.accounts[1].reason, "management_status_unknown");

  const rawPaperConflict = [serverRow({ ...managed, broker_environment: "paper", account_scope: "paper" }, "syn-live")];
  const conflictTot = aggregateAccountFactsTotals(rawPaperConflict, new Map([[rawPaperConflict[0], "id-0"]]), fullCohort);
  const conflictCov = accountFactsAssetCoverage(rawPaperConflict, conflictTot, fullCohort);
  assert.equal(conflictTot.reason, "management_status_unknown");
  assert.equal(conflictCov.accounts[0].reason, "management_status_unknown", "scope conflict precedes raw paper in server coverage");

  const sibConflict = [serverRow(managed, "syn-sib-l"), serverRow({ ...managed, broker_environment: "paper", account_scope: "paper" }, "syn-sib-p")];
  const sibTot = aggregateAccountFactsTotals(sibConflict, new Map(sibConflict.map((r, i) => [r, `id-${i}`])), fullCohort);
  assert.equal(sibTot.reason, "management_status_unknown");

}
console.log("account_facts_management_rollup_server_validation ok");
