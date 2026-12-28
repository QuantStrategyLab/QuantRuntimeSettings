export interface Comparison {
  value: number;
  index: number;
}
export interface MixMark {
  dollars: number;
  pp: number;
  verdict: "ahead" | "behind";
}
export interface PortfolioPoint {
  date: string;
  value: number;
  linked_across_gap: boolean;
  flow: number | null;
  deposit: number | null;
  withdrawal: number | null;
  index: number | null;
  peak: number | null;
  drawdown: number | null;
  earned: number | null;
  qqq: Comparison | null;
  spy: Comparison | null;
  mix: Comparison | null;
  mark: MixMark | null;
}
export interface PortfolioSeries {
  source: "LIVE" | "PAPER";
  accounts: number | null;
  /** Signed loss limit as a fraction; also picks the comparison mix. */
  budget: number | null;
  /** Share of QQQ in the mix; the rest is short-term Treasury bonds. */
  weight: number | null;
  points: PortfolioPoint[];
  booked: Pick<PortfolioPoint, "flow" | "deposit" | "withdrawal"> | null;
  as_of: string | null;
  current: boolean;
  start: string | null;
  restarts: number;
  gaps: number;
  weekly: (MixMark & { date: string }) | null;
  pilot: {
    level: "normal" | "one third" | "two thirds" | "full" | "second stage (15% tier)" | "ended" | "unavailable";
    book: "full" | "simplified" | "unavailable";
    manual_trades: number | null;
  };
}
export interface PortfolioReport {
  ok: true;
  schema_version: "qsl.desk.portfolio.v2";
  generated_at: string;
  session: string | null;
  currency: string;
  retention_days: number;
  portfolios: PortfolioSeries[];
}
