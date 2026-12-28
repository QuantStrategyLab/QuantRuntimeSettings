// Every account the Owner has, one row each. No keys, labels or identifiers leave the console.
import { isPlatformRetired } from "../../platform_adapters.js";
import { factsObservedAt, factsRowFor } from "../desk/accounts.js";
import { isPaperTarget } from "../desk/dormant.js";

function amountOf(row) {
  if (!row || row.binding_status !== "bound" || row.identity_mismatch || row.balances?.length !== 1) return null;
  const { currency, net_assets: raw } = row.balances[0];
  const code = String(currency ?? "").trim().toUpperCase();
  const amount = typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  const at = factsObservedAt(row);
  return Number.isFinite(amount) && /^[A-Z]{3,4}$/.test(code) && at
    ? { currency: code, amount: Number(amount.toFixed(2)), date: at.slice(0, 10) } : null;
}

function rowFor(target, model, parked, rate) {
  const facts = model ? factsRowFor(model, target) : null;
  if (facts?.aggregation_status === "duplicate") return null;
  const found = amountOf(facts);
  const usd = found && rate(found.currency);
  const kind = isPaperTarget(target, facts) ? "paper" : parked ? "idle" : "live";
  return { platform: target.platform, kind, ...found, ...(usd ? { usd: Number((found.amount * usd).toFixed(2)) } : {}) };
}

// `groups`: [targets, facts model, not traded by the system].
export function accountRows(groups, rate) {
  return groups.flatMap(([targets, model, parked]) => (targets ?? [])
    .filter(target => !isPlatformRetired(target.platform))
    .map(target => rowFor(target, model, parked, rate)).filter(Boolean));
}

export function accountRowsContext(rows) {
  const valid = (Array.isArray(rows) ? rows : []).filter(row => /^[a-z]{2,20}$/.test(row?.platform)
    && ["live", "idle", "paper"].includes(row.kind)).slice(0, 20);
  return valid.length ? { accounts: valid } : {};
}
