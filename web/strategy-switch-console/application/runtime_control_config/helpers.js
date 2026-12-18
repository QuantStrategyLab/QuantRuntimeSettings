import { RUNTIME_TARGETS } from "../../config.js";

const CASH_FLOW_CURRENCY_PATTERN = /^[A-Z]{3,4}$/;

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function cashFlowFingerprint(item) {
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

export function managedAccount(platform, key, registry = RUNTIME_TARGETS) {
  const target = registry[`${platform}.${key?.trim().toLowerCase()}`];
  if (target) return target.desired_state === "managed";
  const entries = Object.keys(registry).filter(id => id.startsWith(platform + "."));
  return entries.length > 0 && entries.every(id => registry[id].desired_state === "managed");
}

export function normalizeCashFlowFxConversion(raw, flowCurrency) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const to = cleanString(raw.to).toUpperCase();
  const rate = Number(raw.rate);
  if (!CASH_FLOW_CURRENCY_PATTERN.test(to) || to === cleanString(flowCurrency).toUpperCase()) return null;
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1e6) return null;
  return { to, rate: Number(rate.toFixed(8)) };
}

export function mergeAutoAndManualCashFlows(autoList, manualList) {
  const manualByFp = new Map();
  for (const item of manualList) {
    const fp = cashFlowFingerprint(item);
    const fx = normalizeCashFlowFxConversion(item.fx_conversion, item.currency);
    if (fx || !manualByFp.has(fp)) manualByFp.set(fp, { item, fx });
  }
  const autoFingerprints = new Set();
  const mergedAuto = autoList.map((item) => {
    const fp = cashFlowFingerprint(item);
    autoFingerprints.add(fp);
    const match = manualByFp.get(fp);
    if (match?.fx && !normalizeCashFlowFxConversion(item.fx_conversion, item.currency)) {
      return {
        ...item,
        fx_conversion: match.fx,
        ...(cleanString(match.item.id) ? { fx_override_id: cleanString(match.item.id) } : {}),
      };
    }
    return item;
  });
  const mergedManual = manualList.filter((item) => !autoFingerprints.has(cashFlowFingerprint(item)));
  return { mergedAuto, mergedManual };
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
  const fx = normalizeCashFlowFxConversion(item.fx_conversion, item.currency) ?? undefined;
  return {
    id: cleanString(item.id) || `${origin}:${cashFlowFingerprint(item)}`,
    date: item.date,
    type: item.type,
    amount: Math.round(Number(item.amount) * 100) / 100,
    currency: item.currency.toUpperCase(),
    ...(cleanString(item.note) ? { note: cleanString(item.note).slice(0, 120) } : {}),
    ...(fx ? { fx_conversion: fx } : {}),
    ...(cleanString(item.fx_override_id) ? { fx_override_id: cleanString(item.fx_override_id) } : {}),
    origin,
    deletable: origin === "manual" && Boolean(cleanString(item.id)),
  };
}
