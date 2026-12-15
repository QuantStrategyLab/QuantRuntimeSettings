// Moved from the retired overview_account_metadata_validation.mjs and console_chart_visibility_validation.mjs:
// the receiver validator / read-model / history-series assertions only. Browser display helpers were removed with the legacy console.
import assert from "node:assert/strict";
import { buildAccountFactsReadModel, normalizeAccountFactsHistoryPayload, projectAccountFactsHistorySeries } from "../web/strategy-switch-console/account_facts.js";

const now = Date.parse("2026-10-07T08:00:00Z");
const bindingId = "a".repeat(64);
const option = { key: "synthetic-paper", target_name: "paper", service_name: "synthetic-service", deployment_selector: "PAPER", account_selector: "PAPER", account_scope: "paper", broker_environment: "paper" };
const binding = { platform: "longbridge", account_key: option.key, target_name: option.target_name, service_name: option.service_name, deployment_selector: option.deployment_selector, account_selector: option.account_selector, account_scope: "paper", target_id: "paper", source_binding: { kind: "deployment_scope_token_version", id: bindingId } };
const payload = {
  schema_version: "longbridge_account_snapshot_history.v1", snapshot_schema_version: "longbridge_account_snapshot.v1", account_scope: "PAPER", target_id: "paper",
  source_binding: { kind: "deployment_scope_token_version", status: "bound", id: bindingId },
  observed_started_at: "2026-10-07T07:58:00Z", observed_finished_at: "2026-10-07T07:59:00Z", observation_date: "2026-10-07", snapshot_atomic: false,
  broker_reported_balances: [{ currency: "USD", net_assets: "101.25", total_cash: "0" }],
  cash: [{ currency: "USD", available_cash: "0", frozen_cash: "0", settling_cash: "0" }],
};
const normalized = normalizeAccountFactsHistoryPayload(payload, { now });
const model = buildAccountFactsReadModel({ accountOptions: { longbridge: [option] }, bindings: { schema_version: "qsl_account_facts_bindings.v1", bindings: [binding] }, storedByAccount: new Map([[`longbridge:${option.key}`, normalized]]), now });
const fresh = model.accounts[0];
assert.equal(fresh.data_status, "fresh", "synthetic native-shaped input crosses the actual receiver validator/read-model");
// Feed the actual receiver/read-model through a config-first refresh race.
const unmarkedPaperOption = { ...option, broker_environment: null };
const unmarkedPaperModel = buildAccountFactsReadModel({
  accountOptions: { longbridge: [unmarkedPaperOption] },
  bindings: { schema_version: "qsl_account_facts_bindings.v1", bindings: [binding] },
  storedByAccount: new Map([[`longbridge:${option.key}`, normalized]]), now,
});
assert.equal(unmarkedPaperModel.accounts[0].account_scope, "paper");
assert.equal(unmarkedPaperModel.accounts[0].account_scope, "paper");
const schwabOption = { ...option, key: "synthetic-schwab", account_scope: "live", account_selector: "live", broker_environment: "live" };
const schwabBinding = { ...binding, platform: "schwab", account_key: schwabOption.key, account_scope: "live", account_selector: "live", broker_account_hash: "SYNTHETIC_PRIVATE_HASH", source_binding: { kind: "deployment_runtime_account", id: "b".repeat(64) } };
const schwabPayload = { ...payload, schema_version: "schwab_account_snapshot_history.v1", snapshot_schema_version: "schwab_account_snapshot.v1", account_scope: "live", source_binding: { ...schwabBinding.source_binding, status: "bound" }, account_hash: schwabBinding.broker_account_hash,
  broker_reported_balances: [{ currency: "USD", net_assets: "208.5", source_tag: "liquidationValue", currency_source: "owner_confirmed" }],
  cash: [{ currency: "USD", cash_balance: "-2", source_tag: "cashBalance", currency_source: "owner_confirmed" }], broker_account_type: { value: "CASH", source_tag: "securitiesAccount.type" } };
const schwabModel = buildAccountFactsReadModel({ accountOptions: { schwab: [schwabOption] }, bindings: { schema_version: "qsl_account_facts_bindings.v1", bindings: [schwabBinding] }, storedByAccount: new Map([[`schwab:${schwabOption.key}`, schwabPayload]]), now });
assert.equal(schwabModel.accounts[0].data_status, "fresh");
const historySeries = projectAccountFactsHistorySeries({ binding, currency: "USD", days: [{ target_id: binding.target_id, source_binding_id: binding.source_binding.id, account_scope: binding.account_scope, observation_date: payload.observation_date, payload }] });
assert.equal(historySeries.points.length, 1);
{
  const now = Date.parse("2026-10-15T08:00:00Z");
  const option = { key: "synthetic-live", target_name: "synthetic-target", service_name: "synthetic-service", deployment_selector: "HK", account_selector: "HK", account_scope: "HK", broker_environment: "live" };
  const binding = { platform: "longbridge", account_key: option.key, target_name: option.target_name, service_name: option.service_name, deployment_selector: option.deployment_selector, account_selector: option.account_selector, account_scope: "HK", target_id: "synthetic-target", source_binding: { kind: "deployment_scope_token_version", id: "a".repeat(64) } };
  const payload = normalizeAccountFactsHistoryPayload({
    schema_version: "longbridge_account_snapshot_history.v1", snapshot_schema_version: "longbridge_account_snapshot.v1", account_scope: "HK", target_id: binding.target_id,
    source_binding: { ...binding.source_binding, status: "bound" }, observed_started_at: "2026-10-15T07:58:00Z", observed_finished_at: "2026-10-15T07:59:00Z", observation_date: "2026-10-15", snapshot_atomic: false,
    broker_reported_balances: [{ currency: "USD", net_assets: "101.25", total_cash: "5" }], cash: [{ currency: "USD", available_cash: "5", frozen_cash: "0", settling_cash: "0" }],
  }, { now });
  const model = buildAccountFactsReadModel({ accountOptions: { longbridge: [option] }, bindings: { schema_version: "qsl_account_facts_bindings.v1", bindings: [binding] }, storedByAccount: new Map([[`longbridge:${option.key}`, payload]]), now });
  const previous = { ...payload, observation_date: "2026-10-14", observed_started_at: "2026-10-14T07:58:00Z", observed_finished_at: "2026-10-14T07:59:00Z" };
  const series = projectAccountFactsHistorySeries({ binding, currency: "USD", days: [previous, payload].map(payload => ({ target_id: binding.target_id, source_binding_id: binding.source_binding.id, account_scope: binding.account_scope, observation_date: payload.observation_date, payload })) });
  assert.equal(series.points.length, 2);
}
console.log("account_facts_native_shapes_server_validation ok");
