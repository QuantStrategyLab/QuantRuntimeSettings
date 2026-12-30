/** The only frontend list of risk identifiers. A new choice is always a loss limit, in percent of the account. */
const LOSS_LIMIT_PERCENTS = [15, 20, 25, 30, 35, 40] as const;
/** Offered in the past: still readable for an account that saved one, never offered again. */
const EARLIER_RISK_TIERS = ["CAPITAL_PRESERVATION", "BALANCED_COMPOUNDING", "GROWTH_COMPOUNDING"] as const;

export type LossLimitId = `LOSS_LIMIT_${(typeof LOSS_LIMIT_PERCENTS)[number]}`;
export type RiskTier = LossLimitId | (typeof EARLIER_RISK_TIERS)[number];

export const LOSS_LIMITS: readonly { id: LossLimitId; percent: number }[] =
  LOSS_LIMIT_PERCENTS.map(percent => ({ id: `LOSS_LIMIT_${percent}` as const, percent }));

export function lossLimitById(id: string | null | undefined) {
  return LOSS_LIMITS.find(limit => limit.id === id) ?? null;
}

export function isEarlierRiskTier(value: unknown): boolean {
  return (EARLIER_RISK_TIERS as readonly unknown[]).includes(value);
}

export function isRiskTier(value: unknown): value is RiskTier {
  return isEarlierRiskTier(value) || LOSS_LIMITS.some(limit => limit.id === value);
}
