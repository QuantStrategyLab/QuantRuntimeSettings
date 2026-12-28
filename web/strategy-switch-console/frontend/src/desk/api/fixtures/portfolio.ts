import type { PortfolioReport } from "../../contract/portfolio";

const base = { value: 100, index: 1 };
const mark = { dollars: 6.5, pp: 6.5, verdict: "ahead" as const };
export const portfolio: PortfolioReport = {
  ok: true, schema_version: "qsl.desk.portfolio.v2", generated_at: "2026-03-27T22:00:00Z",
  session: "2026-03-27", currency: "USD", retention_days: 366,
  portfolios: [
    { source: "LIVE", accounts: 2, budget: 0.30, weight: 0.35, current: true, gaps: 0, restarts: 0, start: "2026-03-26",
      booked: { flow: 20, deposit: 20, withdrawal: 0 }, as_of: "2026-03-27", weekly: { date: "2026-03-27", ...mark },
      pilot: { level: "normal", book: "full", manual_trades: 1 },
      points: [
        { linked_across_gap: false, date: "2026-03-26", ...base, flow: null, deposit: null, withdrawal: null, peak: 1, drawdown: 0, earned: 0,
          qqq: base, spy: base, mix: base, mark: null },
        { linked_across_gap: false, date: "2026-03-27", value: 130, flow: 20, deposit: 20, withdrawal: 0, index: 1.1, peak: 1.1,
          drawdown: 0, earned: 10, qqq: { value: 130, index: 1.1 }, spy: { value: 120, index: 1 },
          mix: { value: 123.5, index: 1.035 }, mark },
      ] },
    { source: "PAPER", accounts: 1, budget: null, weight: null, current: false, gaps: 0, restarts: 0, start: null,
      as_of: null, weekly: null, booked: { flow: null, deposit: null, withdrawal: null }, points: [], pilot: { level: "unavailable", book: "unavailable", manual_trades: null } },
  ],
};
