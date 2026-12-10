// Pure account-facts schema: constants, wire regexes, AccountFactsError,
// primitive money/position/financing parsers, and scope/platform helpers.
// account_facts.js re-exports the public surface from this module unchanged.

import {
  platformSourceKinds,
} from "./platform_adapters.js";

export const ACCOUNT_FACTS_BINDINGS_SCHEMA = "qsl_account_facts_bindings.v1";
export const ACCOUNT_FACTS_HISTORY_SCHEMA = "longbridge_account_snapshot_history.v1";
export const ACCOUNT_FACTS_SNAPSHOT_SCHEMA = "longbridge_account_snapshot.v1";
export const ACCOUNT_FACTS_SOURCE_KIND = "deployment_scope_token_version";
export const ACCOUNT_FACTS_STABLE_SOURCE_KIND = "deployment_scope_stable";
export const IBKR_ACCOUNT_FACTS_HISTORY_SCHEMA = "ibkr_account_snapshot_history.v1";
export const IBKR_ACCOUNT_FACTS_SNAPSHOT_SCHEMA = "ibkr_account_snapshot.v1";
export const IBKR_ACCOUNT_FACTS_SOURCE_KIND = "deployment_runtime_account";
export const SCHWAB_ACCOUNT_FACTS_HISTORY_SCHEMA = "schwab_account_snapshot_history.v1";
export const SCHWAB_ACCOUNT_FACTS_SNAPSHOT_SCHEMA = "schwab_account_snapshot.v1";
export const SCHWAB_ACCOUNT_FACTS_SOURCE_KIND = "deployment_runtime_account";
export const FIRSTRADE_ACCOUNT_FACTS_HISTORY_SCHEMA = "firstrade_account_snapshot_history.v1";
export const FIRSTRADE_ACCOUNT_FACTS_SNAPSHOT_SCHEMA = "firstrade_account_snapshot.v1";
export const FIRSTRADE_ACCOUNT_FACTS_SOURCE_KIND = "deployment_runtime_account";
export const FIRSTRADE_ACCOUNT_FACTS_PLATFORM = "firstrade";
export const ACCOUNT_FACTS_BINDINGS_KEY = "account_facts_bindings";
export const ACCOUNT_FACTS_PLATFORM = "longbridge";
export const IBKR_ACCOUNT_FACTS_PLATFORM = "ibkr";
export const SCHWAB_ACCOUNT_FACTS_PLATFORM = "schwab";
/** @deprecated Use ACCOUNT_FACTS_SUPPORTED_PLATFORMS for current server validation. */
export const ACCOUNT_FACTS_PLATFORMS = Object.freeze([ACCOUNT_FACTS_PLATFORM, IBKR_ACCOUNT_FACTS_PLATFORM]);
export const ACCOUNT_FACTS_SUPPORTED_PLATFORMS = Object.freeze([
  ACCOUNT_FACTS_PLATFORM,
  IBKR_ACCOUNT_FACTS_PLATFORM,
  SCHWAB_ACCOUNT_FACTS_PLATFORM,
  FIRSTRADE_ACCOUNT_FACTS_PLATFORM,
]);
// Exact LongBridge option↔payload pairs only. Not interchangeable sets.
export const ACCOUNT_FACTS_SCOPE_PAIRS = Object.freeze([
  Object.freeze({ option_scope: "paper", payload_scope: "PAPER" }),
  Object.freeze({ option_scope: "HK", payload_scope: "HK" }),
  Object.freeze({ option_scope: "sg", payload_scope: "SG" }),
]);
export const ACCOUNT_FACTS_OPTION_SCOPES = Object.freeze(
  ACCOUNT_FACTS_SCOPE_PAIRS.map((pair) => pair.option_scope),
);
export const ACCOUNT_FACTS_PAYLOAD_SCOPES = Object.freeze(
  ACCOUNT_FACTS_SCOPE_PAIRS.map((pair) => pair.payload_scope),
);
/** @deprecated Prefer ACCOUNT_FACTS_OPTION_SCOPES; kept as the paper pair default. */
export const ACCOUNT_FACTS_OPTION_SCOPE = "paper";
/** @deprecated Prefer ACCOUNT_FACTS_PAYLOAD_SCOPES; kept as the paper pair default. */
export const ACCOUNT_FACTS_PAYLOAD_SCOPE = "PAPER";
export const ACCOUNT_FACTS_MAX_BODY_BYTES = 64 * 1024;
export const ACCOUNT_FACTS_STALE_MS = 36 * 60 * 60 * 1000;
export const ACCOUNT_FACTS_FUTURE_SKEW_MS = 5 * 60 * 1000;
export const ACCOUNT_FACTS_OBSERVATION_WINDOW_MS = ACCOUNT_FACTS_STALE_MS;
export const ACCOUNT_FACTS_MAX_MONEY_SCALE = 8;
export const ACCOUNT_FACTS_MAX_MONEY_DIGITS = 15;
/** Native LongBridge financing detail money bound; does not widen primary 15/8. */
export const ACCOUNT_FACTS_MAX_NATIVE_MONEY_DIGITS = 30;
export const ACCOUNT_FACTS_MAX_NATIVE_MONEY_SCALE = 28;
export const ACCOUNT_FACTS_HISTORY_MAX_DAYS = 366;
export const ACCOUNT_FACTS_RETURN_UNAVAILABLE = Object.freeze({
  status: "unavailable",
  reason: "external_cashflow_required",
});

export const BINDING_ID_RE = /^[0-9a-f]{64}$/;
export const TARGET_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const ACCOUNT_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
export const ACCOUNT_SCOPE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
const OPTION_IDENTITY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
export const OPTION_IDENTITY_FIELDS = ["target_name", "service_name", "deployment_selector", "account_selector"];
export const IBKR_ACCOUNT_ID_RE = /^(?:U|DU)[0-9]+$/;
const SCHWAB_ACCOUNT_HASH_MAX_LENGTH = 256;
export const SCHWAB_ACCOUNT_TYPE_SOURCE_TAG = "securitiesAccount.type";
export const IBKR_CASH_SOURCE_TAGS = new Set([
  "$LEDGER-CashBalance", "$LEDGER-TotalCashBalance", "CashBalance", "TotalCashBalance", "SettledCash",
]);
export const CURRENCY_RE = /^[A-Z]{3}$/;
export const DECIMAL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const NATIVE_FINANCING_MONEY_RE = /^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,28})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const LONG_BRIDGE_BALANCE_FIELDS = ["currency", "net_assets", "total_cash"];
export const LONG_BRIDGE_CASH_FIELDS = ["currency", "available_cash", "frozen_cash", "settling_cash"];
const LONG_BRIDGE_FINANCING_MONEY_FIELDS = Object.freeze([
  "max_finance_amount",
  "remaining_finance_amount",
  "init_margin",
  "maintenance_margin",
  "margin_call",
  "buy_power",
]);
const LONG_BRIDGE_FINANCING_ALLOWED_FIELDS = Object.freeze([
  "currency",
  ...LONG_BRIDGE_FINANCING_MONEY_FIELDS,
  "risk_level",
]);
const LONG_BRIDGE_RISK_LEVEL_WIRE = Object.freeze(["0", "1", "2", "3"]);
export const IBKR_BALANCE_FIELDS = ["currency", "net_assets"];
export const IBKR_CASH_FIELDS = ["currency", "cash_balance", "source_tag"];
// Firstrade balance rows optionally carry the balance-API long_stock_value
// next to net_assets; the publisher sends it only when
// include_valuation_basis is enabled, so it is allowed when present and
// never required.
export const FIRSTRADE_BALANCE_FIELDS = ["currency", "net_assets"];
export const FIRSTRADE_OPTIONAL_BALANCE_FIELDS = ["long_stock_value"];
export const SCHWAB_BALANCE_FIELDS = ["currency", "net_assets", "source_tag", "currency_source"];

export class AccountFactsError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function reject(code, status = 400) {
  throw new AccountFactsError(code, status);
}

// Optional, read-only broker-reported positions carried from run reports.
// Coverage stays explicit; Schwab's legacy strategy slice is distinct from
// a complete native stock inventory. Unknown or malformed
// inventories are rejected rather than stored as an empty list.
export const ACCOUNT_FACTS_POSITIONS_SCOPES = Object.freeze({
  longbridge: "stocks_only",
  ibkr: "stocks_only",
  schwab: "strategy_symbols_only",
  firstrade: "broker_reported",
});
const POSITION_SYMBOL_RE = /^[A-Z0-9][A-Z0-9./ -]{0,31}$/;
const POSITION_KEYS = Object.freeze(["symbol", "quantity", "market_value", "currency"]);
const MAX_POSITIONS = 64;

export function normalizeBrokerReportedPositions(platform, raw) {
  const hasRows = Object.prototype.hasOwnProperty.call(raw, "broker_reported_positions");
  const hasScope = Object.prototype.hasOwnProperty.call(raw, "broker_reported_positions_scope");
  const hasComplete = Object.prototype.hasOwnProperty.call(raw, "broker_reported_positions_complete");
  if (!hasRows && !hasScope && !hasComplete) return null;
  const scope = raw.broker_reported_positions_scope;
  const nativeSchwabStocks = platform === "schwab" && scope === "stocks_only" && hasComplete;
  if (!ACCOUNT_FACTS_POSITIONS_SCOPES[platform] || !hasRows || !hasScope
      || (scope !== ACCOUNT_FACTS_POSITIONS_SCOPES[platform] && !nativeSchwabStocks)
      || (platform === "longbridge" && !hasComplete)
      || (hasComplete && raw.broker_reported_positions_complete !== true)) {
    reject("invalid_account_facts_positions");
  }
  const rows = raw.broker_reported_positions;
  if (!Array.isArray(rows) || (!rows.length && !hasComplete) || rows.length > MAX_POSITIONS) reject("invalid_account_facts_positions");
  const seen = new Set();
  const positions = rows.map((item) => {
    const hasAvgCost = Object.prototype.hasOwnProperty.call(item || {}, "avg_cost");
    const hasCurrencySource = Object.prototype.hasOwnProperty.call(item || {}, "currency_source");
    const hasBrokerCost = Object.prototype.hasOwnProperty.call(item || {}, "broker_cost_price")
      || Object.prototype.hasOwnProperty.call(item || {}, "broker_cost_method");
    const keys = [...POSITION_KEYS, ...(hasAvgCost ? ["avg_cost"] : []),
      ...(hasCurrencySource ? ["currency_source"] : []),
      ...(hasBrokerCost ? ["broker_cost_price", "broker_cost_method"] : [])];
    if (!exactKeys(item, keys)
        || typeof item.symbol !== "string" || !POSITION_SYMBOL_RE.test(item.symbol) || seen.has(item.symbol)
        || typeof item.currency !== "string" || !CURRENCY_RE.test(item.currency)
        || (hasBrokerCost && (platform !== "longbridge" || !hasComplete
          || item.broker_cost_method !== "broker_configured"
          || typeof item.broker_cost_price !== "string"
          || !/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,28})?(?![\s\S])/.test(item.broker_cost_price)))
        || (hasCurrencySource && !((platform === "schwab" && item.currency_source === "owner_confirmed" && item.currency === "USD")
          || (platform === "firstrade" && item.currency_source === "configured")))
        || ["quantity", "market_value", ...(hasAvgCost ? ["avg_cost"] : [])].some((key) => {
          // A complete scoped inventory can report quantity without a price.
          // The explicit null is never a zero valuation or a computed price.
          if (key === "market_value" && hasComplete && item[key] === null) return false;
          if (typeof item[key] !== "string" || !DECIMAL_RE.test(item[key])) return true;
          if (!hasComplete) return false;
          const [whole, fraction = ""] = item[key].replace(/^-/, "").split(".");
          return whole.length > ACCOUNT_FACTS_MAX_MONEY_DIGITS || fraction.length > ACCOUNT_FACTS_MAX_MONEY_SCALE;
        })) {
      reject("invalid_account_facts_positions");
    }
    seen.add(item.symbol);
    const row = { symbol: item.symbol, quantity: item.quantity, market_value: item.market_value, currency: item.currency };
    if (hasAvgCost) row.avg_cost = item.avg_cost;
    if (hasBrokerCost) {
      row.broker_cost_price = item.broker_cost_price;
      row.broker_cost_method = item.broker_cost_method;
    }
    // Preserve explicit currency provenance; never infer it at the receiver.
    if (hasCurrencySource) row.currency_source = item.currency_source;
    return row;
  });
  return { positions, scope, ...(hasComplete ? { complete: true } : {}) };
}

export function exactKeys(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const present = Object.keys(value);
  return present.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

export function parseInstant(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match) return null;
  if (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) return null;
  if (match[7] !== "Z" && (Number(match[8]) > 23 || Number(match[9]) > 59)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function calendarDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return null;
  return value;
}

function assertMoneyText(cell, fieldName) {
  if (typeof cell !== "string" || !DECIMAL_RE.test(cell)) reject(`invalid_account_facts_${fieldName}`);
  const unsigned = cell.startsWith("-") ? cell.slice(1) : cell;
  const [whole, fraction = ""] = unsigned.split(".");
  if (fraction.length > ACCOUNT_FACTS_MAX_MONEY_SCALE) reject("invalid_account_facts_money_scale");
  if (whole.length > ACCOUNT_FACTS_MAX_MONEY_DIGITS) reject("invalid_account_facts_money_magnitude");
}

function assertNativeFinancingMoneyText(cell) {
  if (typeof cell !== "string" || !NATIVE_FINANCING_MONEY_RE.test(cell)) {
    reject("invalid_account_facts_financing");
  }
}

function normalizeRiskLevelWire(cell) {
  // Wire enum only. SDK int→string conversion belongs to the Python projector.
  if (typeof cell === "string" && LONG_BRIDGE_RISK_LEVEL_WIRE.includes(cell)) return cell;
  reject("invalid_account_facts_financing");
}

export function normalizeLongBridgeFinancing(value, balances) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) {
    reject("invalid_account_facts_financing");
  }
  const allowedCurrencies = new Set(
    (Array.isArray(balances) ? balances : [])
      .map((row) => row?.currency)
      .filter((currency) => typeof currency === "string"),
  );
  const seen = new Set();
  let previousCurrency = null;
  const rows = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      reject("invalid_account_facts_financing");
    }
    const keys = Object.keys(item);
    if (!keys.length || keys.some((key) => !LONG_BRIDGE_FINANCING_ALLOWED_FIELDS.includes(key))) {
      reject("invalid_account_facts_financing");
    }
    if (!Object.prototype.hasOwnProperty.call(item, "currency")) {
      reject("invalid_account_facts_financing");
    }
    const currency = item.currency;
    if (typeof currency !== "string" || !CURRENCY_RE.test(currency)
        || seen.has(currency) || !allowedCurrencies.has(currency)) {
      reject("invalid_account_facts_financing");
    }
    if (previousCurrency !== null && currency < previousCurrency) {
      reject("invalid_account_facts_financing");
    }
    seen.add(currency);
    previousCurrency = currency;
    const row = { currency };
    let hasNativeField = false;
    for (const field of LONG_BRIDGE_FINANCING_MONEY_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(item, field)) continue;
      assertNativeFinancingMoneyText(item[field]);
      row[field] = item[field];
      hasNativeField = true;
    }
    if (Object.prototype.hasOwnProperty.call(item, "risk_level")) {
      row.risk_level = normalizeRiskLevelWire(item.risk_level);
      hasNativeField = true;
    }
    if (!hasNativeField) reject("invalid_account_facts_financing");
    rows.push(row);
  }
  return rows;
}

export function moneyRows(value, fields, fieldName, {
  nullableFields = [],
  optionalFields = [],
  rejectBase = false,
  sourceTags = null,
  fixedFields = null,
  allowedCurrencies = null,
  allowEmpty = false,
  maxRows = 32,
} = {}) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.length > maxRows) {
    reject(`invalid_account_facts_${fieldName}`);
  }
  const seen = new Set();
  return value.map((item) => {
    const rowFields = [...fields, ...optionalFields.filter(
      (field) => Object.prototype.hasOwnProperty.call(item, field))];
    if (!exactKeys(item, rowFields)) reject(`invalid_account_facts_${fieldName}`);
    const row = {};
    for (const field of rowFields) {
      const cell = item[field];
      if (field === "currency") {
        if (typeof cell !== "string" || !CURRENCY_RE.test(cell) || seen.has(cell)
            || (rejectBase && cell === "BASE")
            || (allowedCurrencies && !allowedCurrencies.includes(cell))) {
          reject(`invalid_account_facts_${fieldName}`);
        }
        seen.add(cell);
        row.currency = cell;
        continue;
      }
      if (field === "source_tag") {
        if (typeof cell !== "string" || !sourceTags?.has(cell)) reject(`invalid_account_facts_${fieldName}`);
        row[field] = cell;
        continue;
      }
      if (fixedFields && Object.prototype.hasOwnProperty.call(fixedFields, field)) {
        if (cell !== fixedFields[field]) reject(`invalid_account_facts_${fieldName}`);
        row[field] = cell;
        continue;
      }
      if (nullableFields.includes(field) && cell === null) {
        row[field] = null;
        continue;
      }
      assertMoneyText(cell, fieldName);
      row[field] = cell;
    }
    return row;
  });
}

export function accountFactsReadModelEnabled(env) {
  return String(env?.ACCOUNT_FACTS_READ_MODEL_ENABLED || "") === "true";
}

export function accountFactsPayloadScopeForOption(optionScope) {
  const pair = ACCOUNT_FACTS_SCOPE_PAIRS.find((item) => item.option_scope === optionScope);
  return pair ? pair.payload_scope : null;
}

export function accountFactsOptionScopeForPayload(payloadScope) {
  const pair = ACCOUNT_FACTS_SCOPE_PAIRS.find((item) => item.payload_scope === payloadScope);
  return pair ? pair.option_scope : null;
}

export function accountFactsScopesMatch(optionScope, payloadScope) {
  return accountFactsPayloadScopeForOption(optionScope) === payloadScope;
}

export function accountFactsScopesMatchForPlatform(platform, optionScope, payloadScope) {
  if (platform === ACCOUNT_FACTS_PLATFORM) return accountFactsScopesMatch(optionScope, payloadScope);
  return (platform === IBKR_ACCOUNT_FACTS_PLATFORM || platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
    || platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM)
    && typeof optionScope === "string"
    && optionScope === payloadScope;
}

export function accountFactsPlatformForHistory(raw) {
  if (raw?.schema_version === ACCOUNT_FACTS_HISTORY_SCHEMA
      && raw?.snapshot_schema_version === ACCOUNT_FACTS_SNAPSHOT_SCHEMA) return ACCOUNT_FACTS_PLATFORM;
  if (raw?.schema_version === IBKR_ACCOUNT_FACTS_HISTORY_SCHEMA
      && raw?.snapshot_schema_version === IBKR_ACCOUNT_FACTS_SNAPSHOT_SCHEMA) return IBKR_ACCOUNT_FACTS_PLATFORM;
  if (raw?.schema_version === SCHWAB_ACCOUNT_FACTS_HISTORY_SCHEMA
      && raw?.snapshot_schema_version === SCHWAB_ACCOUNT_FACTS_SNAPSHOT_SCHEMA) return SCHWAB_ACCOUNT_FACTS_PLATFORM;
  if (raw?.schema_version === FIRSTRADE_ACCOUNT_FACTS_HISTORY_SCHEMA
      && raw?.snapshot_schema_version === FIRSTRADE_ACCOUNT_FACTS_SNAPSHOT_SCHEMA) return FIRSTRADE_ACCOUNT_FACTS_PLATFORM;
  reject("invalid_account_facts_history");
}

export function validSourceKindForPlatform(platform, kind) {
  const allowed = platformSourceKinds(platform);
  return typeof kind === "string" && allowed.includes(kind);
}

export function validFirstradeAccountId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && !/[^A-Za-z0-9._:-]/.test(value);
}

export function validSchwabAccountHash(value) {
  return typeof value === "string" && value.length > 0 && value.length <= SCHWAB_ACCOUNT_HASH_MAX_LENGTH;
}

export function validSchwabAccountTypeToken(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 32) return false;
  for (const character of value) {
    if (!((character >= "A" && character <= "Z")
        || (character >= "a" && character <= "z")
        || character === "_")) return false;
  }
  return true;
}

export function canonicalizeAccountFactsHistory(history) {
  return JSON.stringify(history);
}

export function requireOptionIdentityField(value) {
  if (typeof value !== "string" || !OPTION_IDENTITY_RE.test(value) || value.length > 120) {
    reject("invalid_account_facts_bindings");
  }
  return value;
}
