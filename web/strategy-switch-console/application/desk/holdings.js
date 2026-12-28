// What the money is in: fund values added up per group. The groups are configuration, not strategy logic.
const DEFAULT_GROUPS = [
  { id: "growth", label: "Stocks and gold", tone: "a", symbols: ["QLD", "QQQ", "SPY", "XLK", "GLD"] },
  { id: "dividend", label: "Dividend stocks", tone: "b", symbols: ["SCHD"] },
  { id: "trend", label: "Trend", tone: "c", symbols: ["DBMF"] },
  { id: "intraday", label: "Intraday", tone: "open", symbols: ["TQQQ", "SQQQ"] },
  { id: "bonds", label: "Bonds", tone: "hatched", symbols: ["SHY", "IEF"] },
];
const REST = [{ id: "other", label: "Other", tone: "open" }, { id: "cash", label: "Cash", tone: "open" }];
const TONES = ["a", "b", "c", "open", "hatched"];
// Prices of holdings and the balance are read moments apart.
const TIMING_SHARE = 0.01;

function validGroup(group) {
  return typeof group?.id === "string" && typeof group.label === "string" && TONES.includes(group.tone)
    && Array.isArray(group.symbols) && group.symbols.every(symbol => typeof symbol === "string");
}

/** `PORTFOLIO_HOLDING_GROUPS` replaces the default groups; an unreadable setting never breaks the page. */
export function holdingGroups(env) {
  if (!env.PORTFOLIO_HOLDING_GROUPS) return DEFAULT_GROUPS;
  try {
    const groups = JSON.parse(env.PORTFOLIO_HOLDING_GROUPS);
    return Array.isArray(groups) && groups.length && groups.every(validGroup) ? groups : DEFAULT_GROUPS;
  } catch { return DEFAULT_GROUPS; }
}

/**
 * Null when one position has no value in the account currency: a partial split would be a wrong one.
 * `cash` is the reported cash. Without it the positions cover the whole account and the rest is cash.
 */
export function holdingsOf({ positions, total, date, currency, cash }, groups) {
  if (!Array.isArray(positions) || !date || !(total > 0)) return null;
  const values = new Map();
  let invested = 0;
  for (const position of positions) {
    if (Number(position.quantity) === 0) continue;
    const value = position.market_value == null ? NaN : Number(position.market_value);
    if (!Number.isFinite(value) || value < 0 || position.currency !== currency) return null;
    const id = groups.find(group => group.symbols.includes(position.symbol))?.id ?? "other";
    values.set(id, (values.get(id) ?? 0) + value);
    invested += value;
  }
  const rest = Math.max(0, total - invested);
  if (invested - total > TIMING_SHARE * total) return null;
  // The inventory may leave out holdings that are no stocks. Only reported cash is called cash.
  const unlisted = cash === undefined ? 0 : Math.max(0, rest - Math.max(0, cash));
  const other = unlisted > TIMING_SHARE * total ? unlisted : 0;
  values.set("other", (values.get("other") ?? 0) + other);
  values.set("cash", rest - other);
  return { date, currency, groups: [...groups, ...REST].flatMap(({ id, label, tone }) =>
    values.get(id) > 0 ? [{ id, label, tone, value: Number(values.get(id).toFixed(2)) }] : []) };
}

/** One account from its stored snapshot. */
export function accountHoldings(row, groups) {
  const [balance, ...more] = row?.balances ?? [];
  if (!balance || more.length || row.positions_complete !== true) return null;
  const reported = row.cash?.find(item => item.currency === balance.currency)?.cash_balance ?? balance.total_cash ?? NaN;
  return holdingsOf({ positions: row.positions, total: Number(balance.net_assets), cash: Number(reported) || 0,
    date: row.observation_date, currency: balance.currency }, groups);
}

/** Several accounts together; one unknown account or another currency makes the whole split unknown. */
export function sumHoldings(list) {
  if (!list.length || list.some(item => !item || item.currency !== list[0].currency)) return null;
  const groups = new Map();
  for (const group of list.flatMap(item => item.groups)) {
    groups.set(group.id, { ...group, value: Number(((groups.get(group.id)?.value ?? 0) + group.value).toFixed(2)) });
  }
  return { date: list.map(item => item.date).sort()[0], currency: list[0].currency, groups: [...groups.values()] };
}
