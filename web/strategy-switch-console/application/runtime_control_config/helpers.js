import { RUNTIME_TARGETS } from "../../config.js";

const CASH_FLOW_CURRENCY_PATTERN = /^[A-Z]{3,4}$/;

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function cashFlowFingerprint(item) {
  const rounded = Math.round(Number(item.amount) * 100);
  return `${item.date}|${item.type}|${String(item.currency || "").toUpperCase()}|${rounded}`;
}

export function dormantAccount(platform, key, registry = RUNTIME_TARGETS) {
  const target = registry[`${platform}.${key?.trim().toLowerCase()}`];
  if (target) return target.desired_state === "dormant";
  // Private keys and legacy aliases (e.g. live for primary) share the platform floor.
  const entries = Object.keys(registry).filter(id => id.startsWith(platform + "."));
  return entries.length > 0 && entries.every(id => registry[id].desired_state === "dormant");
}

export function resolveCashFlowEntry(entries, accountKey) {
  if (!Array.isArray(entries)) return { entry: null, conflict: false };
  const byKey = entries.filter((item) => cleanString(item?.key) === accountKey);
  if (byKey.length > 1) return { entry: null, conflict: true };
  if (byKey.length === 1) return { entry: byKey[0], conflict: false };
  const byTarget = entries.filter((item) => cleanString(item?.target_name) === accountKey);
  if (byTarget.length > 1) return { entry: null, conflict: true };
  return { entry: byTarget[0] ?? null, conflict: false };
}

export function sanitizeCashFlowForRead(item, origin) {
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
