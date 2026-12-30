// One row for every account in the configuration, whatever its platform. The report goes to the owner's private chat,
// so a row carries the same short account name as the console. Configuration keys and free labels stay here.
import { isPlatformRetired } from "../../platform_adapters.js";
import { factsObservedAt, factsRowFor, overviewAccountRef } from "../desk/accounts.js";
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

// "Live" and "paper" say nothing here: the report already groups by them.
function nameOf({ platform, config, key }) {
  const { account_ref: ref, account_suffix: suffix } = overviewAccountRef(platform, config, key, "");
  if (/^(?:DU|U)\d+$/i.test(ref) || /^(?:sg|hk|us|eu|uk|jp)$/i.test(ref)) return { name: ref.toUpperCase() };
  if (/^(?:spot|margin|crypto|futures|primary|secondary)$/i.test(ref)) return { name: ref.toLowerCase() };
  return /^\d{4}$/.test(suffix) ? { name: `••${suffix}` } : null;
}

function rowFor(target, model, parked, status) {
  const facts = model ? factsRowFor(model, target) : null;
  if (status === "duplicate") return null;
  const kind = isPaperTarget(target, facts) ? "paper" : parked ? "idle" : "live";
  return { platform: target.platform, kind, ...nameOf(target), ...(status === "conflict" ? null : amountOf(facts)) };
}

// `groups`: [targets, facts model, not traded by the system]. `shared` names targets on one broker account.
export function accountRows(groups, shared = new Map()) {
  return groups.flatMap(([targets, model, parked]) => (targets ?? [])
    .filter(target => !isPlatformRetired(target.platform))
    .map(target => rowFor(target, model, parked, shared.get(target.id))).filter(Boolean));
}

// Amounts are also given in the configured base currency when a rate is known.
export function accountRowsContext(rows, { base_currency: base = "USD", fx_to_base: rates = {} }) {
  const valid = (Array.isArray(rows) ? rows : []).filter(row => /^[a-z][a-z0-9_-]{0,39}$/.test(row?.platform)
    && ["live", "idle", "paper"].includes(row.kind)).map(row => {
      const rate = row.currency === base ? 1 : rates[row.currency];
      return row.amount !== undefined && rate > 0 ? { ...row, base_amount: Number((row.amount * rate).toFixed(2)) } : row;
    });
  return valid.length ? { accounts: valid } : {};
}
