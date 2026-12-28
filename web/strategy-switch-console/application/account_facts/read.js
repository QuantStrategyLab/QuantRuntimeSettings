/**
 * Account-facts READ-ONLY HTTP use cases (GET facts / history).
 *
 * B10-a: thin application layer over account_facts.js projections.
 * No Durable Object ownership, no txn open, no sync/write routes.
 * Worker injects session/config/DO repository helpers so this module
 * does not import worker.js (avoids cycles) and wire stays identical.
 */

import {
  ACCOUNT_FACTS_HISTORY_MAX_DAYS,
  ACCOUNT_FACTS_SUPPORTED_PLATFORMS,
  FIRSTRADE_ACCOUNT_FACTS_PLATFORM,
  SCHWAB_ACCOUNT_FACTS_PLATFORM,
  accountFactsOptionMatchesBinding,
  accountFactsReadModelEnabled,
  buildAccountFactsHistoryReadModel,
  buildAccountFactsReadModel,
  projectAccountFactsHistoryCurrencies,
  projectAccountFactsHistoryPositions,
} from "../../account_facts.js";
import { kvReadReason } from "../kv-read-error.js";
import { managementCohort } from "../account_mapping/management_cohort.js";
import { evaluateHistoryContinuity } from "../sizing_unit/history_continuity.js";
import { externalFlowContinuityIntervals, externalFlowEnabled, instant } from "./external_flow.js";

// Rebuild the small fixed projection at the HTTP boundary; never spread DO data.
function externalFlowCoverageResponse(raw, enabled) {
  const unknown = status => ({ ok: status !== "read_error", projection: "external-flow-coverage", computation_enabled: enabled,
    read_status: status, precision: null, window_count: null, record_count: null, observed_from: null, observed_to: null, groups: null });
  if (!raw || raw.ok !== true || !["stored", "absent", "identity_mismatch", "read_error"].includes(raw.read_status)) return unknown("read_error");
  if (["identity_mismatch", "read_error"].includes(raw.read_status)) return unknown(raw.read_status);
  if (raw.read_status === "absent") return { ...unknown("absent"), window_count: 0, record_count: 0, groups: [] };
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 4096;
  const validBound = (v, p) => p === "date" ? Boolean(accountFactsIdentityDates(v, v)) : Number.isFinite(instant(v));
  if (!["date", "instant", "mixed"].includes(raw.precision) || !count(raw.window_count) || raw.window_count < 1
      || !count(raw.record_count) || !Array.isArray(raw.groups) || raw.groups.length < 1 || raw.groups.length > 4) return unknown("read_error");
  const groups = [], seen = new Set();
  for (const g of raw.groups) {
    if (!g || !["date", "instant"].includes(g.precision)
        || !(g.precision === "date" ? ["reported", "final"].includes(g.coverage) : ["complete", "incomplete"].includes(g.coverage))
        || !count(g.window_count) || g.window_count < 1 || !count(g.record_count)
        || !validBound(g.observed_from, g.precision) || !validBound(g.observed_to, g.precision)
        || Date.parse(g.observed_from) > Date.parse(g.observed_to) || seen.has(`${g.precision}:${g.coverage}`)) return unknown("read_error");
    seen.add(`${g.precision}:${g.coverage}`);
    groups.push({ precision: g.precision, coverage: g.coverage, window_count: g.window_count, record_count: g.record_count,
      observed_from: g.observed_from, observed_to: g.observed_to });
  }
  const precisions = new Set(groups.map(g => g.precision));
  if ((precisions.size === 2 ? "mixed" : groups[0].precision) !== raw.precision
      || groups.reduce((n, g) => n + g.window_count, 0) !== raw.window_count
      || (raw.precision === "mixed" ? raw.observed_from !== null || raw.observed_to !== null
        : !validBound(raw.observed_from, raw.precision) || !validBound(raw.observed_to, raw.precision)
          || Date.parse(raw.observed_from) > Date.parse(raw.observed_to))) return unknown("read_error");
  return { ok: true, projection: "external-flow-coverage", computation_enabled: enabled, read_status: "stored",
    precision: raw.precision, window_count: raw.window_count, record_count: raw.record_count,
    observed_from: raw.observed_from, observed_to: raw.observed_to, groups };
}

export function accountFactsIdentityDates(from, to) {
  const valid = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!valid(from) || !valid(to)) return null;
  const distance = (Date.parse(to) - Date.parse(from)) / 86400000;
  return distance === 0 ? [from] : distance === 1 ? [from, to] : null;
}

// Rebuild the response rather than trusting a storage/error object's shape.
export function accountFactsIdentityRecords(records, dates) {
  return dates.map((date) => {
    const matches = Array.isArray(records) ? records.filter((row) => row?.observation_date === date) : [];
    const row = matches.length === 1 ? matches[0] : null;
    const time = row?.observed_finished_at;
    const bool = (value) => typeof value === "boolean" ? value : null;
    return {
      observation_date: date,
      observed_finished_at: typeof time === "string"
        && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(time)
        && accountFactsIdentityDates(time.slice(0, 10), time.slice(0, 10))
        && Number.isFinite(Date.parse(time)) ? time : null,
      target_id_matches: bool(row?.target_id_matches),
      source_binding_id_matches: bool(row?.source_binding_id_matches),
      account_scope_matches: bool(row?.account_scope_matches),
      record_revision: null,
      row_present: bool(row?.row_present),
      source_binding_id_trusted: row?.row_present === true ? bool(row?.source_binding_id_trusted) : null,
      stored_source_binding_sha256: null,
    };
  });
}

/**
 * @param {Request} request
 * @param {any} env
 * @param {{
 *   json: Function,
 *   readSession: Function,
 *   hasConfigStore: Function,
 *   hasRuntimeInstanceStore: Function,
 *   loadAccountOptionsConfig: Function,
 *   loadAccountFactsBindings: Function,
 *   loadStoredAccountFactsMap: Function,
 *   runtimeInstanceCommand: Function,
 *   periodReturnCommand: Function,
 *   accountFactsErrorResponse: Function,
 * }} deps
 */
export async function accountFactsResponse(request, env, deps) {
  const {
    json,
    readSession,
    hasConfigStore,
    hasRuntimeInstanceStore,
    loadAccountOptionsConfig,
    loadAccountFactsBindings,
    loadStoredAccountFactsMap,
    runtimeInstanceCommand,
    periodReturnCommand,
    accountFactsErrorResponse,
  } = deps;
  if (!accountFactsReadModelEnabled(env)) {
    return json({ ok: false, error: "account_facts_disabled" }, 404);
  }
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (!hasConfigStore(env)) return json({ ok: false, error: "account facts KV is not configured" }, 503);
  if (!hasRuntimeInstanceStore(env)) return json({ ok: false, error: "account_facts_store_unavailable" }, 503);
  let accountConfig;
  try {
    accountConfig = await loadAccountOptionsConfig(env);
  } catch (error) {
    return json({ ok: false, error: kvReadReason(error, "account_options_unreadable") }, 503);
  }
  let bindings = null;
  try {
    bindings = await loadAccountFactsBindings(env);
  } catch (error) {
    return json({ ok: false, error: kvReadReason(error, "account_facts_bindings_unreadable") }, 503);
  }
  let storedByAccount;
  try {
    storedByAccount = await loadStoredAccountFactsMap(env, accountConfig.options || {}, bindings);
  } catch (error) {
    return accountFactsErrorResponse(error);
  }
  // Totals and coverage follow the live management cohort (the production
  // wiring supplies `deps.managementReadback`); an unreadable readback is an
  // all-unknown cohort, never an assumed one. Raw rows stay.
  const model = buildAccountFactsReadModel({
    accountOptions: accountConfig.options || {},
    bindings,
    storedByAccount,
    now: Date.now(),
    management: deps.managementReadback ? managementCohort(await deps.managementReadback(env)) : null,
  });
  let declarations = null;
  try {
    const result = await runtimeInstanceCommand(env, { action: "account_declarations_read", actor: session.login });
    if (Array.isArray(result.declarations)) declarations = result.declarations;
  } catch { /* Account facts remain available if declarations cannot be read. */ }
  for (const account of model.accounts) {
    const matching = declarations?.filter(item => item.platform === account.platform && item.key === account.account_key) || [];
    if (matching.length === 1) {
      const { binding_environment, environment, account_type, source, status } = matching[0];
      if (binding_environment === "live" || binding_environment === "paper") account.binding_environment = binding_environment;
      if (status === "current") account.user_declaration = { environment, account_type, source };
    }
  }
  for (const account of model.accounts) {
    if (account.platform !== "ibkr") continue;
    const binding = bindings?.bindings?.find(
      (item) => item.platform === "ibkr" && item.account_key === account.account_key,
    );
    const option = (accountConfig.options?.ibkr || []).find((item) => item.key === account.account_key);
    if (!binding || !accountFactsOptionMatchesBinding(option, binding)) continue;
    try {
      const result = await runtimeInstanceCommand(env, periodReturnCommand(binding, "account_period_return_read"));
      account.return = result.return;
    } catch { /* A failed period read must not hide current balances. */ }
  }
  return json({
    ...model,
    account_options_revision: accountConfig.revision ?? null,
    enabled: true,
    configured: Boolean(bindings?.bindings?.length),
  });
}

/**
 * @param {Request} request
 * @param {any} env
 * @param {URL} url
 * @param {{
 *   json: Function,
 *   readSession: Function,
 *   hasConfigStore: Function,
 *   hasRuntimeInstanceStore: Function,
 *   loadAccountOptionsConfig: Function,
 *   loadAccountFactsBindings: Function,
 *   runtimeInstanceCommand: Function,
 *   accountFactsErrorResponse: Function,
 * }} deps
 */
export async function accountFactsHistoryResponse(request, env, url, deps) {
  const {
    json,
    readSession,
    hasConfigStore,
    hasRuntimeInstanceStore,
    loadAccountOptionsConfig,
    loadAccountFactsBindings,
    runtimeInstanceCommand,
    accountFactsErrorResponse,
  } = deps;
  if (!accountFactsReadModelEnabled(env)) {
    return json({ ok: false, error: "account_facts_disabled" }, 404);
  }
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (!hasConfigStore(env)) return json({ ok: false, error: "account facts KV is not configured" }, 503);
  if (!hasRuntimeInstanceStore(env)) return json({ ok: false, error: "account_facts_store_unavailable" }, 503);
  const platform = String(url.searchParams.get("platform") || "");
  const accountKey = String(url.searchParams.get("account_key") || "");
  const currency = String(url.searchParams.get("currency") || "");
  const projection = url.searchParams.get("projection");
  const currenciesProjection = projection === "currencies";
  const flowCoverage = projection === "external-flow-coverage";
  const positionsProjection = projection === "positions";
  const from = url.searchParams.get("from"), to = url.searchParams.get("to");
  if (positionsProjection && ([...url.searchParams.keys()].some(key => !["platform", "account_key", "projection", "from", "to"].includes(key))
      || ["platform", "account_key", "projection"].some(key => url.searchParams.getAll(key).length !== 1)
      || ["from", "to"].some(key => url.searchParams.getAll(key).length > 1)
      || (from !== null && !accountFactsIdentityDates(from, from))
      || (to !== null && !accountFactsIdentityDates(to, to)) || (from && to && from > to))) {
    return json({ ok: false, error: "invalid_account_facts_history_query" }, 400);
  }
  if (flowCoverage && ([...url.searchParams.keys()].some(key => !["platform", "account_key", "projection"].includes(key))
      || ["platform", "account_key", "projection"].some(key => url.searchParams.getAll(key).length !== 1))) {
    return json({ ok: false, error: "invalid_account_facts_history_query" }, 400);
  }
  const includeCurrencies = url.searchParams.get("include_currencies") === "true";
  if (url.searchParams.has("include_currencies") && (!includeCurrencies || projection !== null
      || ["platform", "account_key", "currency", "include_currencies"].some(key => url.searchParams.getAll(key).length !== 1))) {
    return json({ ok: false, error: "invalid_account_facts_history_query" }, 400);
  }
  const requireVerifiedBinding = currenciesProjection || includeCurrencies || flowCoverage || positionsProjection;
  const dates = projection === "identity"
    ? accountFactsIdentityDates(url.searchParams.get("from"), url.searchParams.get("to")) : null;
  if (currenciesProjection && (["platform", "account_key", "projection"].some((key) => url.searchParams.getAll(key).length !== 1)
      || ["currency", "from", "to"].some((key) => url.searchParams.has(key)))) {
    return json({ ok: false, error: "invalid_account_facts_history_query" }, 400);
  }
  if (projection !== null && !currenciesProjection && !flowCoverage && !positionsProjection && (projection !== "identity" || !ACCOUNT_FACTS_SUPPORTED_PLATFORMS.includes(platform) || !dates
      || ["platform", "account_key", "currency", "projection", "from", "to"].some((key) => url.searchParams.getAll(key).length !== 1))) {
    return json({ ok: false, error: "invalid_account_facts_identity_query" }, 400);
  }
  if (!ACCOUNT_FACTS_SUPPORTED_PLATFORMS.includes(platform) || !accountKey || (!currenciesProjection && !flowCoverage && !positionsProjection && !/^[A-Z]{3}$/.test(currency))) {
    return json({ ok: false, error: "invalid_account_facts_history_query" }, 400);
  }
  let accountConfig;
  try {
    accountConfig = await loadAccountOptionsConfig(env);
  } catch (error) {
    return json({ ok: false, error: kvReadReason(error, "account_facts_history_unavailable") }, 503);
  }
  const options = Array.isArray(accountConfig?.options?.[platform]) ? accountConfig.options[platform] : [];
  const matches = options.filter((item) => item?.key === accountKey);
  const option = matches.length === 1 ? matches[0] : null;
  let bindings = null;
  try {
    bindings = await loadAccountFactsBindings(env);
  } catch (error) {
    return json({ ok: false, error: kvReadReason(error, "account_facts_history_unavailable") }, 503);
  }
  const binding = bindings?.bindings?.find(
    (item) => item.platform === platform && item.account_key === accountKey,
  ) || null;
  if (requireVerifiedBinding && (!option || !binding || !accountFactsOptionMatchesBinding(option, binding)
      || bindings.bindings.filter((item) => item.platform === platform && item.account_key === accountKey).length !== 1)) {
    return json({ ok: false, error: "account_facts_identity_unavailable" }, 409);
  }
  if (flowCoverage) {
    const enabled = externalFlowEnabled(env);
    let raw;
    try {
      raw = await runtimeInstanceCommand(env, { action: "account_facts_history_read", projection: "external-flow-coverage",
        platform, account_key: accountKey, account_scope: binding.account_scope, account_selector: binding.account_selector,
        target_id: binding.target_id, source_binding_id: binding.source_binding.id,
        ...(platform === SCHWAB_ACCOUNT_FACTS_PLATFORM ? { broker_account_hash: binding.broker_account_hash } : {}),
        ...(platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? { broker_account_id: binding.broker_account_id } : {}) });
    } catch { raw = null; }
    const result = externalFlowCoverageResponse(raw, enabled);
    return json(result, result.read_status === "read_error" ? 503 : 200);
  }
  if (projection === "identity") {
    if (!option || !binding || !accountFactsOptionMatchesBinding(option, binding)
        || bindings.bindings.filter((item) => item.platform === platform && item.account_key === accountKey).length !== 1) {
      return json({ ok: false, error: "account_facts_identity_unavailable" }, 409);
    }
    try {
      const result = await runtimeInstanceCommand(env, {
        action: "account_facts_history_read", projection: "identity",
        platform, account_key: accountKey, account_scope: binding.account_scope,
        account_selector: binding.account_selector,
        ...(platform === SCHWAB_ACCOUNT_FACTS_PLATFORM ? { broker_account_hash: binding.broker_account_hash } : {}),
        ...(platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? { broker_account_id: binding.broker_account_id } : {}),
        ...(binding.history_source_binding_ids ? { history_source_binding_ids: binding.history_source_binding_ids } : {}),
        target_id: binding.target_id, source_binding_id: binding.source_binding.id,
        from: dates[0], to: dates.at(-1),
      });
      const records = accountFactsIdentityRecords(result?.records, dates);
      for (const record of records) {
        const matches = Array.isArray(result?.records)
          ? result.records.filter(row => row?.observation_date === record.observation_date) : [];
        const source = matches.length === 1 ? matches[0].stored_source_binding_id : null;
        // The raw stored id is private metadata. Never spread storage records
        // into HTTP or accept a precomputed hash supplied by storage/errors.
        if (record.row_present === true && typeof source === "string" && /^[a-f0-9]{64}$/.test(source)) {
          record.stored_source_binding_sha256 = await deps.sha256Hex(source);
        }
      }
      return json({ ok: true, projection: "identity", target_id: binding.target_id,
        source_binding_id: binding.source_binding.id,
        records });
    } catch {
      return json({ ok: false, error: "account_facts_identity_unavailable" }, 503);
    }
  }
  let days = [];
  let externalFlow = null;
  if (option && binding && accountFactsOptionMatchesBinding(option, binding)) {
    try {
      const listed = await runtimeInstanceCommand(env, {
        action: "account_facts_history_read",
        platform,
        account_key: accountKey,
        account_scope: binding.account_scope,
        account_selector: binding.account_selector,
        ...(platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
          ? { broker_account_hash: binding.broker_account_hash }
          : {}),
        ...(platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM
          ? { broker_account_id: binding.broker_account_id }
          : {}),
        target_id: binding.target_id,
        source_binding_id: binding.source_binding.id,
        ...(binding.history_source_binding_ids
          ? { history_source_binding_ids: binding.history_source_binding_ids } : {}),
      });
      if (!listed || listed.ok !== true || !Array.isArray(listed.days)) {
        return json({ ok: false, error: "account_facts_history_unavailable" }, 503);
      }
      days = Array.isArray(listed?.days) ? listed.days : [];
      externalFlow = listed?.externalFlow || null;
    } catch (error) {
      return accountFactsErrorResponse(error);
    }
  }
  if (positionsProjection) {
    return json({ ok: true, platform, account_key: accountKey, projection: "positions",
      observations: projectAccountFactsHistoryPositions({ days, binding, from, to }),
      retention_days: ACCOUNT_FACTS_HISTORY_MAX_DAYS });
  }
  if (currenciesProjection) {
    return json({ ok: true, platform, account_key: accountKey, projection: "currencies",
      currencies: projectAccountFactsHistoryCurrencies({ days, binding }) });
  }
  const model = buildAccountFactsHistoryReadModel({
    platform,
    accountKey,
    currency,
    option,
    binding,
    days,
    maxDays: ACCOUNT_FACTS_HISTORY_MAX_DAYS,
    includeCurrencies,
  });
  return json({
    ...model,
    enabled: true,
    retention_days: ACCOUNT_FACTS_HISTORY_MAX_DAYS,
    ...(externalFlow ? { externalFlow } : {}),
  });
}

export function buildAccountFactsContinuityReadModel(input = {}, _deps = {}) {
  const flowIntervals = Array.isArray(input.flow_intervals)
    ? input.flow_intervals
    : externalFlowContinuityIntervals(input.externalFlow, {
      account_id: input.account_id,
      broker_environment: input.broker_environment,
      binding_id: input.current_flow_binding_id,
      source_class: input.source_class,
    });
  return evaluateHistoryContinuity({
    ...input,
    flow_intervals: flowIntervals,
  });
}
