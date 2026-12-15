/** Which curve the observed drawdown was measured on. */
export interface DrawdownBasis {
  source: "equity" | "observed";
  scope: "account" | "portfolio";
  /** Deposits and withdrawals are not removed from the NAV path. */
  unadjusted: boolean;
}

/** The sentence that says what the risk meter measures, e.g. "Basis: USD accounts only; not adjusted for deposits or withdrawals". */
export function drawdownBasisText(used: boolean, basis: DrawdownBasis | null): string | null {
  if (used) return "Basis: 1-year time-weighted return, all accounts";
  if (!basis) return null;
  if (basis.source === "equity") return "Basis: time-weighted return, all accounts";
  const scope = basis.scope === "account" ? "this account only" : "USD accounts only";
  return `Basis: ${scope}; ${basis.unadjusted ? "not adjusted for deposits or withdrawals" : "adjusted for recorded cash flows"}`;
}
