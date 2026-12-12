// Account-facts history projections: daily upsert selection, retention,
// currency/position series, the read model, IBKR period returns and the
// sizing-unit projection. Pure projections only; no storage or network access.
import { evaluateSizingUnitCohort, stripPrivateLocators } from "./application/sizing_unit/nav.js";
import {
  ACCOUNT_FACTS_FUTURE_SKEW_MS,
  ACCOUNT_FACTS_HISTORY_MAX_DAYS,
  ACCOUNT_FACTS_OPTION_SCOPES,
  ACCOUNT_FACTS_PLATFORM,
  ACCOUNT_FACTS_RETURN_UNAVAILABLE,
  ACCOUNT_FACTS_STALE_MS,
  ACCOUNT_FACTS_SUPPORTED_PLATFORMS,
  CURRENCY_RE,
  DECIMAL_RE,
  FIRSTRADE_ACCOUNT_FACTS_PLATFORM,
  IBKR_ACCOUNT_FACTS_PLATFORM,
  IBKR_ACCOUNT_ID_RE,
  OPTION_IDENTITY_FIELDS,
  SCHWAB_ACCOUNT_FACTS_HISTORY_SCHEMA,
  SCHWAB_ACCOUNT_FACTS_PLATFORM,
  accountFactsScopesMatchForPlatform,
  calendarDate,
  canonicalizeAccountFactsHistory,
  exactKeys,
  parseInstant,
  reject,
  validFirstradeAccountId,
  validSchwabAccountHash,
} from "./account_facts_schema.js";

// account_facts.js keeps normalizeAccountFactsHistoryPayload because the rest of
// that module still owns payload normalization. Inject it here so the module
// graph stays one-way: account_facts -> account_facts_history -> schema.
let normalizePayload = null;

export function bindAccountFactsHistoryNormalizer(normalize) {
  normalizePayload = normalize;
}

function normalizeHistoryPayload(raw, options) {
  if (!normalizePayload) throw new Error("account_facts_history_normalizer_unbound");
  return normalizePayload(raw, options);
}

export function accountFactsOptionMatchesBinding(option, binding) {
  if (!option || !binding) return false;
  if (!ACCOUNT_FACTS_SUPPORTED_PLATFORMS.includes(binding.platform)) return false;
  if (option.key !== binding.account_key) return false;
  if (typeof option.account_scope !== "string" || option.account_scope !== binding.account_scope) return false;
  if (binding.platform === ACCOUNT_FACTS_PLATFORM && !ACCOUNT_FACTS_OPTION_SCOPES.includes(binding.account_scope)) return false;
  if (binding.platform === IBKR_ACCOUNT_FACTS_PLATFORM && !IBKR_ACCOUNT_ID_RE.test(binding.account_selector)) return false;
  if (binding.platform === SCHWAB_ACCOUNT_FACTS_PLATFORM && !validSchwabAccountHash(binding.broker_account_hash)) return false;
  if (binding.platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM && !validFirstradeAccountId(binding.broker_account_id)) return false;
  for (const field of OPTION_IDENTITY_FIELDS) {
    if (typeof option[field] !== "string" || option[field] !== binding[field]) return false;
  }
  return true;
}

function dayUtcMs(dateText) {
  const day = calendarDate(dateText);
  if (!day) return null;
  return Date.parse(`${day}T00:00:00Z`);
}

function addUtcDays(dateText, delta) {
  const ms = dayUtcMs(dateText);
  if (ms === null) return null;
  return new Date(ms + delta * 86400000).toISOString().slice(0, 10);
}

export function accountFactsHistoryIdentityMatches(row, binding) {
  if (!row || !binding) return false;
  if (row.target_id !== binding.target_id) return false;
  // Storage metadata keeps the option scope (for LongBridge this is lowercase
  // `paper`), while the broker payload carries its paired scope (`PAPER`).
  if (row.account_scope !== binding.account_scope) return false;
  if (row.source_binding_id === binding.source_binding.id) return true;
  // Only sources explicitly recorded in protected configuration count as the
  // same verified account. Unknown or payload-declared sources never match.
  return Array.isArray(binding.history_source_binding_ids)
    && binding.history_source_binding_ids.includes(row.source_binding_id);
}

export function decideAccountFactsDailyUpsert(existingDayPayload, incomingHistory) {
  const incomingFinished = parseInstant(incomingHistory.observed_finished_at);
  if (incomingFinished === null) reject("invalid_account_facts_time");
  if (!existingDayPayload) return { action: "insert", unchanged: false };
  const existingFinished = parseInstant(existingDayPayload.observed_finished_at);
  if (existingFinished === null) reject("invalid_account_facts_stored");
  if (incomingFinished < existingFinished) {
    return { action: "skip", reason: "account_facts_daily_stale", unchanged: true };
  }
  const samePayload = canonicalizeAccountFactsHistory(existingDayPayload)
    === canonicalizeAccountFactsHistory(incomingHistory);
  if (incomingFinished === existingFinished) {
    if (samePayload) return { action: "keep", unchanged: true };
    return { action: "reject", reason: "account_facts_daily_conflict", status: 409 };
  }
  return { action: "replace", unchanged: false };
}

export function historyRetentionCutoff(latestDate, maxDays = ACCOUNT_FACTS_HISTORY_MAX_DAYS) {
  const latest = calendarDate(latestDate);
  if (!latest) return null;
  const bounded = Number.isInteger(maxDays) && maxDays > 0 ? Math.min(maxDays, ACCOUNT_FACTS_HISTORY_MAX_DAYS) : ACCOUNT_FACTS_HISTORY_MAX_DAYS;
  return addUtcDays(latest, -(bounded - 1));
}

function balanceForCurrency(history, currency) {
  if (!history || typeof currency !== "string" || !CURRENCY_RE.test(currency)) return null;
  const row = (history.broker_reported_balances || []).find((item) => item.currency === currency);
  if (!row || typeof row.net_assets !== "string") return null;
  return {
    currency,
    net_assets: row.net_assets,
    total_cash: typeof row.total_cash === "string" ? row.total_cash : null,
  };
}

function qualifiedHistoryDays(days, binding) {
  const matching = [];
  for (const day of days) {
    if (!day || !accountFactsHistoryIdentityMatches(day, binding)) continue;
    const observationDate = calendarDate(day.observation_date);
    if (!observationDate) continue;
    // Eligibility came from protected lineage metadata; the stored day's own
    // source id is the only id this payload may prove.
    const expectedBindingId = day.source_binding_id;
    let payload = day.payload;
    if (!payload) continue;
    if (!normalizePayload) throw new Error("account_facts_history_normalizer_unbound");
    try {
      payload = normalizeHistoryPayload(payload, {
        now: parseInstant(payload.observed_finished_at) || Date.now(),
        expectedPlatform: binding.platform,
        expectedTargetId: binding.target_id,
        expectedBindingId,
        expectedOptionScope: binding.account_scope,
        expectedAccountSelector: binding.platform === IBKR_ACCOUNT_FACTS_PLATFORM
          ? binding.account_selector
          : null,
        expectedBrokerAccountHash: binding.platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
          ? binding.broker_account_hash
          : null,
        expectedBrokerAccountId: binding.platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM
          ? binding.broker_account_id
          : null,
        enforceObservationWindow: false,
      });
    } catch {
      continue;
    }
    if (
      payload.target_id !== binding.target_id
      || payload.source_binding.id !== expectedBindingId
      || !accountFactsScopesMatchForPlatform(binding.platform, binding.account_scope, payload.account_scope)
    ) continue;
    matching.push({ observation_date: observationDate, payload });
  }
  matching.sort((left, right) => left.observation_date.localeCompare(right.observation_date));
  return matching;
}

function historyCurrenciesFromQualified(qualified, maxDays) {
  const retentionDays = Number.isInteger(maxDays) && maxDays > 0
    ? Math.min(maxDays, ACCOUNT_FACTS_HISTORY_MAX_DAYS) : ACCOUNT_FACTS_HISTORY_MAX_DAYS;
  return [...new Set(qualified.slice(-retentionDays).flatMap(day => day.payload.broker_reported_balances
    .filter(balance => typeof balance.net_assets === "string")
    .map(balance => balance.currency)))].sort();
}

export function projectAccountFactsHistoryPositions({ days = [], binding, from = null, to = null } = {}) {
  const qualified = qualifiedHistoryDays(days, binding).slice(-ACCOUNT_FACTS_HISTORY_MAX_DAYS);
  return qualified.filter(({ observation_date: date }) => (!from || date >= from) && (!to || date <= to))
    .map(({ observation_date, payload }) => ({
      observation_date,
      observed_finished_at: payload.observed_finished_at,
      positions: payload.broker_reported_positions?.map(({ symbol, quantity, market_value, currency, currency_source }) => ({
        symbol, quantity, market_value, currency, ...(currency_source ? { currency_source } : {}),
      })) ?? null,
      positions_scope: payload.broker_reported_positions_scope ?? null,
      positions_complete: payload.broker_reported_positions_complete === true ? true : null,
    }));
}

export function projectAccountFactsHistoryCurrencies({ days = [], binding = null, maxDays = ACCOUNT_FACTS_HISTORY_MAX_DAYS } = {}) {
  if (!binding) return [];
  return historyCurrenciesFromQualified(qualifiedHistoryDays(days, binding), maxDays);
}

export function projectAccountFactsHistorySeries({
  days = [],
  binding = null,
  currency = null,
  maxDays = ACCOUNT_FACTS_HISTORY_MAX_DAYS,
} = {}) {
  if (!binding || typeof currency !== "string" || !CURRENCY_RE.test(currency)) {
    return {
      ok: true,
      currency: typeof currency === "string" ? currency : null,
      points: [],
      gap_dates: [],
      first_sample_date: null,
      truncated: false,
      retention_days: ACCOUNT_FACTS_HISTORY_MAX_DAYS,
      note: "identity_or_currency_unavailable",
    };
  }
  return historySeriesFromQualified(qualifiedHistoryDays(days, binding), currency, maxDays);
}

function historySeriesFromQualified(qualified, currency, maxDays) {
  const matching = [];
  for (const { observation_date: observationDate, payload } of qualified) {
    const balance = balanceForCurrency(payload, currency);
    if (!balance) {
      matching.push({ observation_date: observationDate, gap: true, reason: "currency_missing" });
      continue;
    }
    matching.push({
      observation_date: observationDate,
      gap: false,
      // Schwab reads the balance first. A later positions read finishes the snapshot.
      observed_finished_at: payload.schema_version === SCHWAB_ACCOUNT_FACTS_HISTORY_SCHEMA
        ? payload.observed_started_at : payload.observed_finished_at,
      net_assets: balance.net_assets,
      total_cash: balance.total_cash,
    });
  }
  matching.sort((left, right) => left.observation_date.localeCompare(right.observation_date));
  const retentionDays = Number.isInteger(maxDays) && maxDays > 0
    ? Math.min(maxDays, ACCOUNT_FACTS_HISTORY_MAX_DAYS)
    : ACCOUNT_FACTS_HISTORY_MAX_DAYS;
  let truncated = matching.length > retentionDays;
  const kept = truncated ? matching.slice(matching.length - retentionDays) : matching;
  const points = [];
  const gapDates = [];
  for (const item of kept) {
    if (item.gap) {
      gapDates.push(item.observation_date);
      continue;
    }
    points.push({
      observation_date: item.observation_date,
      observed_finished_at: item.observed_finished_at,
      currency,
      net_assets: item.net_assets,
      total_cash: item.total_cash,
    });
  }
  // Leave calendar gaps between accepted points; callers must not interpolate.
  if (points.length >= 2) {
    for (let index = 1; index < points.length; index += 1) {
      const prev = points[index - 1].observation_date;
      const next = points[index].observation_date;
      const expected = addUtcDays(prev, 1);
      if (expected && expected !== next) {
        let cursor = expected;
        while (cursor && cursor < next) {
          gapDates.push(cursor);
          cursor = addUtcDays(cursor, 1);
        }
      }
    }
  }
  gapDates.sort();
  return {
    ok: true,
    currency,
    points,
    gap_dates: [...new Set(gapDates)],
    first_sample_date: points[0]?.observation_date || null,
    truncated,
    retention_days: retentionDays,
    note: truncated ? "history_truncated_to_retention" : null,
  };
}

export function buildAccountFactsHistoryReadModel({
  platform,
  accountKey,
  currency,
  option = null,
  binding = null,
  days = [],
  maxDays = ACCOUNT_FACTS_HISTORY_MAX_DAYS,
  includeCurrencies = false,
} = {}) {
  if (!ACCOUNT_FACTS_SUPPORTED_PLATFORMS.includes(platform) || typeof accountKey !== "string" || !accountKey) {
    return {
      ok: true,
      platform: platform || null,
      account_key: accountKey || null,
      binding_status: "missing",
      binding_reason: "unbound",
      identity_status: "missing_identity",
      identity_mismatch: false,
      series: projectAccountFactsHistorySeries({ days: [], binding: null, currency }),
      return: { ...ACCOUNT_FACTS_RETURN_UNAVAILABLE },
    };
  }
  let bindingStatus = "missing";
  let bindingReason = "unbound";
  if (binding && accountFactsOptionMatchesBinding(option, binding) && binding.account_key === accountKey) {
    bindingStatus = "bound";
    bindingReason = "bound";
  } else if (binding) {
    bindingStatus = "identity_mismatch";
    bindingReason = "identity_mismatch";
  }
  const qualified = includeCurrencies && bindingStatus === "bound" && typeof currency === "string" && CURRENCY_RE.test(currency)
    ? qualifiedHistoryDays(days, binding) : null;
  const series = qualified
    ? historySeriesFromQualified(qualified, currency, maxDays)
    : bindingStatus === "bound"
      ? projectAccountFactsHistorySeries({ days, binding, currency, maxDays })
      : projectAccountFactsHistorySeries({ days: [], binding: null, currency });
  return {
    ok: true,
    platform,
    account_key: accountKey,
    binding_status: bindingStatus === "identity_mismatch" ? "missing" : bindingStatus,
    binding_reason: bindingReason,
    identity_status: bindingStatus === "bound" ? "partial_identity" : "missing_identity",
    identity_mismatch: bindingStatus === "identity_mismatch",
    target_id: bindingStatus === "bound" ? binding.target_id : null,
    source_binding_id: bindingStatus === "bound" ? binding.source_binding.id : null,
    account_scope: bindingStatus === "bound" ? binding.account_scope : null,
    series,
    ...(qualified ? { currencies: historyCurrenciesFromQualified(qualified, maxDays) } : {}),
    return: { ...ACCOUNT_FACTS_RETURN_UNAVAILABLE },
  };
}

// One broker-native interval, independent of daily snapshot freshness. It is
// never a daily series, a NAV change calculation, or a portfolio return.
export const IBKR_PERIOD_RETURN_SCHEMA = "ibkr_account_period_return.v1";
export function normalizeIbkrPeriodReturn(raw, { binding, now = Date.now(), enforceFresh = true } = {}) {
  const hasNav = Object.prototype.hasOwnProperty.call(raw || {}, "nav_change");
  if (!exactKeys(raw, ["schema_version", "target_id", "source_binding_id", "account_scope",
    "account_ids", "observed_at", "currency", "period", "method", "source", "source_unit", "source_value", "unit", "value",
    ...(hasNav ? ["nav_change"] : [])]) || raw.schema_version !== IBKR_PERIOD_RETURN_SCHEMA) reject("invalid_account_period_return");
  if (!binding || binding.platform !== "ibkr" || raw.target_id !== binding.target_id
    || raw.source_binding_id !== binding.source_binding.id || raw.account_scope !== binding.account_scope
    || !Array.isArray(raw.account_ids) || raw.account_ids.length !== 1
    || raw.account_ids[0] !== binding.account_selector) reject("account_facts_identity_mismatch", 409);
  if (!CURRENCY_RE.test(raw.currency) || typeof raw.currency !== "string"
    || !exactKeys(raw.period, ["from", "to"]) || !calendarDate(raw.period.from) || !calendarDate(raw.period.to)
    || raw.period.from > raw.period.to) reject("invalid_account_period_return");
  const observed = parseInstant(raw.observed_at);
  if (observed === null || observed > now + ACCOUNT_FACTS_FUTURE_SKEW_MS
    || raw.period.to > new Date(observed).toISOString().slice(0, 10)
    || (enforceFresh && now - observed > ACCOUNT_FACTS_STALE_MS)) reject("invalid_account_period_return_time");
  if (raw.method !== "native_ibkr_twr" || raw.source !== "ChangeInNAV.twr"
    || raw.source_unit !== "percent" || raw.unit !== "ratio") reject("invalid_account_period_return_method");
  for (const key of ["source_value", "value"]) {
    if (typeof raw[key] !== "string" || raw[key].length > 64 || !DECIMAL_RE.test(raw[key])) reject("invalid_account_period_return_value");
  }
  const decimal = (text) => {
    const [whole, fraction = ""] = text.split(".");
    return { value: BigInt(whole + fraction), scale: fraction.length };
  };
  const percent = decimal(raw.source_value), ratio = decimal(raw.value);
  if (percent.value * 10n ** BigInt(ratio.scale) !== ratio.value * 100n * 10n ** BigInt(percent.scale)
    || ratio.value < -(10n ** BigInt(ratio.scale))) reject("invalid_account_period_return_value");
  if (hasNav) {
    const nav = raw.nav_change;
    const fields = ["startingValue", "endingValue", "depositsWithdrawals", "internalCashTransfers", "assetTransfers", "linkingAdjustments"];
    if (!exactKeys(nav, ["method", "source", "components", "amount"])
      || nav.method !== "ibkr_nav_reconciliation" || nav.source !== "ChangeInNAV"
      || !exactKeys(nav.components, fields)) reject("invalid_account_period_return_nav");
    const values = [...fields.map(key => nav.components[key]), nav.amount];
    if (values.some(value => typeof value !== "string" || value.length > 64 || !DECIMAL_RE.test(value))) reject("invalid_account_period_return_nav");
    const parts = values.map(decimal), scale = Math.max(...parts.map(part => part.scale));
    const [start, end, deposits, internal, assets, linking, amount] = parts.map(part => part.value * 10n ** BigInt(scale - part.scale));
    // Internal/asset/linking transfers need a separately qualified accounting
    // rule. This first projection only accepts their explicitly reported zero.
    if (internal !== 0n || assets !== 0n || linking !== 0n || end - start - deposits !== amount) reject("invalid_account_period_return_nav");
  }
  return { ...structuredClone(raw), observed_at: new Date(observed).toISOString() };
}
export function publicIbkrPeriodReturn(raw) {
  return { status: "available", method: raw.method, currency: raw.currency, period: { ...raw.period },
    unit: raw.unit, value: raw.value, source: raw.source, source_unit: raw.source_unit,
    source_value: raw.source_value, observed_at: raw.observed_at,
    ...(raw.nav_change ? { nav_change: structuredClone(raw.nav_change) } : {}) };
}

export function projectSizingUnitAccountFacts(accountsOrReadModel, options = {}) {
  const rawList = Array.isArray(accountsOrReadModel)
    ? accountsOrReadModel
    : Array.isArray(accountsOrReadModel?.accounts)
      ? accountsOrReadModel.accounts
      : [];
  const normalized = rawList.map((entry) => stripPrivateLocators({
    ...entry,
    account_id: entry?.account_id ?? entry?.account_key ?? null,
    account_key: entry?.account_key ?? entry?.account_id ?? null,
    broker_environment: Object.prototype.hasOwnProperty.call(entry ?? {}, "broker_environment")
      ? entry.broker_environment
      : (entry?.paper === true ? "paper" : null),
    observed_at: entry?.observed_at ?? entry?.observed_finished_at ?? null,
    fetched_at: entry?.fetched_at ?? null,
  }));
  return evaluateSizingUnitCohort(normalized, {
    require_live_cohort: options.require_live_cohort ?? true,
    ...options,
  });
}
