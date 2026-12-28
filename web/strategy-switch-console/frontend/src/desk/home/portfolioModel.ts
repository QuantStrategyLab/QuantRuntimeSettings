/** Pure rules behind the overview: account rows, the total, results, loss state and bookings. */
import type { DormantGroup, N1BookRow } from "../contract/n1";
import type { MixMark, PortfolioPoint, PortfolioSeries } from "../contract/portfolio";
import { convertToBase } from "../fx.ts";
import { formatMoney } from "../format.ts";
import type { DeskKey } from "../i18n/index.ts";

export interface AccountLine {
  key: string;
  /** The book row behind the line; null for an account the system does not follow. */
  row: N1BookRow | null;
  name: string;
  /** Position inside a platform that lists several accounts without their own names. */
  index: number;
  count: number;
  paper: boolean;
  amount: string | null;
  currency: string | null;
  observedAt: string | null;
  /** Value in the base currency; null when the value or the rate is missing. */
  converted: number | null;
  /** Why there is no value, as the server gave it; null when there is one or no reason was given. */
  reason: string | null;
}

export interface AccountNaming {
  name: (row: N1BookRow) => string;
  isPaper: (row: N1BookRow) => boolean;
}

export function accountLines(book: readonly N1BookRow[], dormant: readonly DormantGroup[], base: string,
  usdRates: Readonly<Record<string, string>>, { name, isPaper }: AccountNaming): AccountLine[] {
  const followed = book.map((row): AccountLine => {
    const nav = row.nav.status === "unknown" ? null : row.nav;
    return {
      key: row.target_id, row, name: name(row), index: 1, count: 1, paper: isPaper(row),
      amount: nav?.amount ?? null, currency: nav?.currency ?? null, observedAt: nav?.observed_at ?? null,
      converted: nav?.amount && nav.currency ? convertToBase(nav.amount, nav.currency, base, usdRates) : null,
      reason: row.nav.status === "unknown" ? row.nav.reason : null,
    };
  });
  const idle = dormant.flatMap(group => Array.from({ length: Math.max(group.count, group.last_nav.length) }, (_, i): AccountLine => {
    const nav = group.last_nav[i];
    return {
      key: `${group.platform}#${i}`, row: null, name: group.platform_label, index: i + 1,
      count: Math.max(group.count, group.last_nav.length), paper: false,
      amount: nav?.amount ?? null, currency: nav?.currency ?? null, observedAt: nav?.observed_at ?? null,
      converted: nav ? convertToBase(nav.amount, nav.currency, base, usdRates) : null, reason: null,
    };
  }));
  return [...followed, ...idle];
}

export interface AccountsTotal { total: number | null; count: number; missing: number }

/** PAPER never counts and one broker account counts once. A missing or disputed value is missing, never zero. */
export function accountsTotal(lines: readonly AccountLine[]): AccountsTotal {
  const real = lines.filter(line => !line.paper && line.row?.shared_account !== "duplicate");
  const valued = real.flatMap(line => line.converted === null || line.row?.shared_account ? [] : [line.converted]);
  return {
    total: valued.length ? valued.reduce((sum, value) => sum + value, 0) : null,
    count: real.length, missing: real.length - valued.length,
  };
}

export type ReportPhase = "unread" | "none" | "waiting" | "first" | "broken" | "running";

export function reportPhase(series: PortfolioSeries): ReportPhase {
  const last = series.points.at(-1);
  if (!last) return series.accounts === null ? "unread" : series.accounts === 0 ? "none" : "waiting";
  if (last.index === null || last.earned === null) return "broken";
  return series.points.length === 1 ? "first" : "running";
}

export type LineId = "me" | "mix" | "qqq" | "spy";
export interface ResultRow { id: LineId; earned: number | null; ratio: number | null; below: number | null }

const indexOf = (point: PortfolioPoint, id: LineId) => id === "me" ? point.index : point[id]?.index ?? null;

function belowPeak(points: readonly PortfolioPoint[], id: LineId): number | null {
  const values = points.map(point => indexOf(point, id));
  const last = values.at(-1) ?? null;
  return last === null ? null : 1 - last / Math.max(...values.filter(value => value !== null));
}

/** Money and return of the portfolio and of each comparison, after the same deposits. */
export function resultRows({ points }: PortfolioSeries): ResultRow[] {
  const last = points.at(-1);
  if (!last) return [];
  const paid = last.earned === null ? null : last.value - last.earned;
  const compared = (["mix", "qqq", "spy"] as const).map((id): ResultRow => {
    const side = last[id];
    return { id, earned: side && paid !== null ? side.value - paid : null, ratio: side ? side.index - 1 : null, below: belowPeak(points, id) };
  });
  return [{ id: "me", earned: last.earned, ratio: last.index === null ? null : last.index - 1, below: last.drawdown }, ...compared];
}

export interface LinePoint { date: string; value: number; peak?: number; gap?: boolean }

/** Points of one line, indexed to 100. A break in the closes is marked, never bridged as daily values. */
export function linePoints(points: readonly PortfolioPoint[], id: LineId): LinePoint[] {
  const out: LinePoint[] = [];
  let missed = false;
  for (const point of points) {
    const index = indexOf(point, id);
    if (index === null) { missed = true; continue; }
    out.push({
      date: point.date, value: index * 100,
      ...(id === "me" && point.peak !== null ? { peak: point.peak * 100 } : {}),
      ...(out.length && (missed || point.linked_across_gap) ? { gap: true } : {}),
    });
    missed = false;
  }
  return out;
}

type Level = PortfolioSeries["pilot"]["level"];
const LEVELS: Record<Level, { id: string; tone: "ok" | "attn" | "block" | "unknown" }> = {
  "normal": { id: "normal", tone: "ok" },
  "one third": { id: "one_third", tone: "attn" },
  "two thirds": { id: "two_thirds", tone: "attn" },
  "full": { id: "full", tone: "block" },
  "second stage (15% tier)": { id: "second", tone: "attn" },
  "ended": { id: "ended", tone: "block" },
  "unavailable": { id: "unavailable", tone: "unknown" },
};

export interface LossState {
  drawdown: number | null;
  limit: number | null;
  /** 0 to 1, the part of the limit already used. */
  used: number | null;
  tone: "ok" | "attn" | "block" | "unknown";
  title: DeskKey;
  does: DeskKey;
  book: DeskKey;
}

export function lossState({ points, budget, pilot }: PortfolioSeries): LossState {
  const drawdown = points.at(-1)?.drawdown ?? null;
  // The second stage names its own, smaller limit; the configured one no longer applies.
  const own = /([\d.]+)% tier/.exec(pilot.level);
  const limit = own ? Number(own[1]) / 100 : budget;
  const { id, tone } = LEVELS[pilot.level];
  return {
    drawdown, limit, tone,
    used: drawdown === null || !limit ? null : Math.min(1, drawdown / limit),
    title: `loss.level.${id}` as DeskKey, does: `loss.does.${id}` as DeskKey, book: `loss.book.${pilot.book}`,
  };
}

export interface Booking { date: string; deposit: number; withdrawal: number }

/** The latest days with a deposit or withdrawal, newest first. */
export function recentBookings(series: PortfolioSeries, session: string | null, limit = 3): Booking[] {
  const days = new Map<string, Booking>();
  const add = (date: string, row: Pick<PortfolioPoint, "deposit" | "withdrawal"> | null) => {
    if (row && ((row.deposit ?? 0) > 0 || (row.withdrawal ?? 0) > 0)) days.set(date, { date, deposit: row.deposit ?? 0, withdrawal: row.withdrawal ?? 0 });
  };
  for (const point of series.points) add(point.date, point);
  // The last session is booked even when its balance is not complete yet.
  if (session) add(session, series.booked);
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

const text = (value: number, digits: number) => value.toFixed(digits);

export function moneyText(value: number | null, currency: string, { hidden = false, signed = false, digits = 2 } = {}): string {
  if (value === null) return "—";
  return hidden ? "••••" : formatMoney(text(value, digits), currency, { digits, signed }) ?? "—";
}

/** Cents only matter in small amounts; in large ones they hide the number. */
export const wholeDigits = (value: number | null) => value !== null && Math.abs(value) >= 1000 ? 0 : 2;

export function percentText(ratio: number | null, signed = false, digits = 1): string {
  if (ratio === null) return "—";
  const shown = text(Math.abs(ratio * 100), digits);
  const zero = Number(shown) === 0;
  return `${zero ? "" : ratio < 0 ? "−" : signed ? "+" : ""}${shown}%`;
}

/** A limit or weight: "30%", "12.5%". */
export const shareText = (ratio: number) => `${Number(text(ratio * 100, 1))}%`;

export const pointsText = (mark: MixMark) => text(Math.abs(mark.pp), 1);

export function dayText(date: string, withYear = false): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short", day: "numeric", timeZone: "UTC", ...(withYear ? { year: "numeric" } : {}),
  });
}

/** An account value from an earlier calendar day than now; the page then names the day. */
export function isEarlierDay(iso: string, nowIso: string | undefined, timeZone: string | undefined): boolean {
  const day = (value: string) => new Date(value).toLocaleDateString("en-CA", { timeZone: timeZone ?? "UTC" });
  const now = nowIso ?? new Date().toISOString();
  return Number.isFinite(Date.parse(iso)) && day(iso) < day(now);
}
