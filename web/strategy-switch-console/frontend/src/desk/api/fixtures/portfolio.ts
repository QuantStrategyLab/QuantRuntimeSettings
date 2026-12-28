import type { PortfolioPoint, PortfolioReport, PortfolioSeries } from "../../contract/portfolio";

/** Weekdays from `from` to `to`, both included. */
function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += 86_400_000) {
    const date = new Date(at);
    if (date.getUTCDay() % 6 !== 0) out.push(date.toISOString().slice(0, 10));
  }
  return out;
}

const wave = (i: number, scale: number, phase: number) => scale * (Math.sin(i * 1.7 + phase) + 0.6 * Math.sin(i * 0.23 + phase));

/** A made-up run: the money moves by the day's return, deposits arrive at the close and buy every line equally. */
function run({ dates, value, weight, lead, flows = {}, skipped = [] }: {
  dates: readonly string[]; value: number; weight: number; lead: number; flows?: Record<string, number>; skipped?: readonly string[];
}): PortfolioPoint[] {
  const start = { value, index: 1 };
  const side = { me: { ...start }, qqq: { ...start }, spy: { ...start }, dia: { ...start }, iwm: { ...start }, mix: { ...start } };
  let peak = 1, paid = value;
  return dates.flatMap((date, i): PortfolioPoint[] => {
    const flow = i ? flows[date] ?? 0 : 0;
    if (i) {
      const qqq = 0.0011 + wave(i, 0.006, 0), spy = 0.0006 + wave(i, 0.004, 0.4);
      const moves = { qqq, spy, dia: 0.0004 + wave(i, 0.0035, 1.1), iwm: -0.0003 + wave(i, 0.006, 2.2), mix: weight * qqq + (1 - weight) * 0.00015, me: lead + 0.75 * qqq + wave(i, 0.002, 2) };
      for (const id of ["me", "qqq", "spy", "dia", "iwm", "mix"] as const) {
        side[id].index *= 1 + moves[id];
        side[id].value = side[id].value * (1 + moves[id]) + flow;
      }
      paid += flow;
      peak = Math.max(peak, side.me.index);
    }
    if (skipped.includes(date)) return [];
    const dollars = side.me.value - side.mix.value;
    return [{
      date, value: side.me.value, linked_across_gap: skipped.includes(dates[i - 1]),
      flow: i ? flow : null, deposit: i ? Math.max(0, flow) : null, withdrawal: i ? Math.max(0, -flow) : null,
      index: side.me.index, peak, drawdown: 1 - side.me.index / peak, earned: side.me.value - paid,
      qqq: { ...side.qqq }, spy: { ...side.spy }, dia: { ...side.dia }, iwm: { ...side.iwm }, mix: { ...side.mix },
      mark: i ? { dollars, pp: 100 * (side.me.index - side.mix.index), verdict: dollars >= 0 ? "ahead" : "behind" } : null,
    }];
  });
}

const GROUPS = [["stocks", "Stocks and gold", "a", 0.455], ["dividend", "Dividend stocks", "b", 0.195], ["trend", "Trend", "c", 0.1],
  ["intraday", "Intraday", "open", 0.05], ["bonds", "Short-term bonds", "hatched", 0.2]] as const;

function series(source: PortfolioSeries["source"], points: PortfolioPoint[], more: Partial<PortfolioSeries> = {}): PortfolioSeries {
  const last = points[points.length - 1];
  return {
    source, accounts: 1, budget: 0.3, weight: 0.6, points,
    booked: { flow: last.flow, deposit: last.deposit, withdrawal: last.withdrawal },
    as_of: last.date, current: true, start: points[0].date, restarts: 0, gaps: 0,
    weekly: last.mark ? { date: last.date, ...last.mark } : null,
    pilot: { level: "normal", book: "full", manual_trades: 0 },
    holdings: { date: last.date, currency: "USD", groups: GROUPS.map(([id, label, tone, share]) => ({ id, label, tone, value: last.value * share })) }, ...more,
  };
}

const report = (portfolios: PortfolioSeries[]): PortfolioReport => ({
  ok: true, schema_version: "qsl.desk.portfolio.v2", generated_at: "2026-11-02T14:31:12Z",
  session: "2026-10-30", currency: "USD", retention_days: 366, portfolios,
});

const paper = { value: 2000, weight: 0.6, lead: 0.0001 };
export const ok = report([
  series("LIVE", run({ dates: weekdays("2026-06-15", "2026-10-30"), value: 420_000, weight: 0.6, lead: 0.0002, flows: { "2026-08-03": 15_000, "2026-10-01": -4_000, "2026-10-30": 5_000 } }),
    { accounts: 3, pilot: { level: "normal", book: "full", manual_trades: 1 } }),
  series("PAPER", run({ ...paper, dates: weekdays("2026-09-01", "2026-10-30") })),
]);

/** Real money has not started, and the practice run is late and has a hole in its closes. */
export const degraded = report([
  { source: "LIVE", accounts: 0, budget: 0.3, weight: 0.6, points: [], booked: null, as_of: null, current: false, start: null,
    restarts: 0, gaps: 0, weekly: null, pilot: { level: "unavailable", book: "unavailable", manual_trades: null } },
  series("PAPER", run({ ...paper, dates: weekdays("2026-09-01", "2026-10-27"), skipped: ["2026-10-08", "2026-10-09"] }),
    { current: false, gaps: 1, booked: { flow: null, deposit: null, withdrawal: null }, holdings: null, pilot: { level: "one third", book: "simplified", manual_trades: null } }),
]);
