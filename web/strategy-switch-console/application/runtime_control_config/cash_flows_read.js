import { json } from "../http_response.js";

const ALLOWED_PLATFORMS = new Set(["ibkr", "schwab", "firstrade", "longbridge", "qmt"]);
const ACCOUNT_PARAM_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;
const CASH_FLOW_KEY_PREFIX = "account_cash_flows:";
const AUTO_CASH_FLOW_KEY_PREFIX = "account_external_flows_auto:";
const CASH_FLOW_TYPES = new Set(["deposit", "withdrawal"]);
const CASH_FLOW_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CASH_FLOW_CURRENCY_PATTERN = /^[A-Z]{3,4}$/;
const PRIVATE_NO_STORE = Object.freeze({ "Cache-Control": "private, no-store" });

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validStoredCashFlow(item) {
  return Boolean(
    item && typeof item === "object"
    && typeof item.date === "string" && CASH_FLOW_DATE_PATTERN.test(item.date)
    && CASH_FLOW_TYPES.has(item.type)
    && typeof item.amount === "number" && Number.isFinite(item.amount) && item.amount > 0
    && typeof item.currency === "string" && CASH_FLOW_CURRENCY_PATTERN.test(item.currency),
  );
}

function cashFlowFingerprint(item) {
  return `${item.date}|${item.type}|${item.currency}|${Math.round(Number(item.amount) * 100)}`;
}

function sanitizeFlow(item, origin) {
  const fx = item.fx_conversion && typeof item.fx_conversion === "object"
    && typeof item.fx_conversion.to === "string"
    && CASH_FLOW_CURRENCY_PATTERN.test(item.fx_conversion.to.trim().toUpperCase())
    && Number.isFinite(Number(item.fx_conversion.rate)) && Number(item.fx_conversion.rate) > 0
    ? { to: item.fx_conversion.to.trim().toUpperCase(), rate: Number(item.fx_conversion.rate) }
    : undefined;
  return {
    id: cleanString(item.id) || `${origin}:${cashFlowFingerprint(item)}`,
    date: item.date,
    type: item.type,
    amount: Math.round(Number(item.amount) * 100) / 100,
    currency: item.currency.toUpperCase(),
    ...(cleanString(item.note) ? { note: cleanString(item.note).slice(0, 120) } : {}),
    ...(fx ? { fx_conversion: fx } : {}),
    origin,
    deletable: origin === "manual" && Boolean(cleanString(item.id)),
  };
}

export async function listAccountCashFlowsResponse(request, env, deps = {}) {
  if (request.method !== "GET") {
    return json({ ok: false, error: "method_not_allowed" }, 405, PRIVATE_NO_STORE);
  }
  const session = typeof deps.readSession === "function" ? await deps.readSession(request, env) : null;
  if (!session) return json({ ok: false, error: "login_required" }, 401, PRIVATE_NO_STORE);
  if (!session.admin) return json({ ok: false, error: "admin_required" }, 403, PRIVATE_NO_STORE);

  const url = new URL(request.url);
  const targetId = cleanString(url.searchParams.get("target_id"));
  const slashIndex = targetId.indexOf("/");
  if (slashIndex <= 0 || slashIndex === targetId.length - 1) {
    return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
  }
  const platform = targetId.slice(0, slashIndex).toLowerCase();
  const accountKey = targetId.slice(slashIndex + 1);
  if (!ALLOWED_PLATFORMS.has(platform) || !ACCOUNT_PARAM_PATTERN.test(accountKey)) {
    return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
  }
  if (typeof deps.loadAccountOptions !== "function") {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  let optionsState = null;
  try {
    optionsState = await deps.loadAccountOptions(env);
  } catch {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  const entries = optionsState?.options && typeof optionsState.options === "object" ? optionsState.options[platform] : null;
  const entry = Array.isArray(entries)
    ? entries.find((item) => cleanString(item?.key) === accountKey || cleanString(item?.target_name) === accountKey)
    : null;
  if (!entry) {
    return json({ ok: false, error: "unknown_target_id" }, 404, PRIVATE_NO_STORE);
  }
  if (typeof deps.readConfigJson !== "function") {
    return json({ ok: false, error: "cash_flow_store_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  const canonicalTargetId = `${platform}/${entry.key}`;
  let autoRaw;
  let manualRaw;
  try {
    [autoRaw, manualRaw] = await Promise.all([
      deps.readConfigJson(env, `${AUTO_CASH_FLOW_KEY_PREFIX}${canonicalTargetId}`),
      deps.readConfigJson(env, `${CASH_FLOW_KEY_PREFIX}${canonicalTargetId}`),
    ]);
  } catch {
    return json({ ok: false, error: "cash_flow_read_failed" }, 503, PRIVATE_NO_STORE);
  }
  const autoList = Array.isArray(autoRaw) ? autoRaw.filter(validStoredCashFlow) : [];
  const manualList = Array.isArray(manualRaw) ? manualRaw.filter(validStoredCashFlow) : [];
  const autoFingerprints = new Set(autoList.map(cashFlowFingerprint));
  const flows = [
    ...autoList.map((item) => sanitizeFlow(item, "auto")),
    ...manualList
      .filter((item) => !autoFingerprints.has(cashFlowFingerprint(item)))
      .map((item) => sanitizeFlow(item, "manual")),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

  return json({ ok: true, target_id: canonicalTargetId, flows }, 200, PRIVATE_NO_STORE);
}
