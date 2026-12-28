/** Geometry and series of the return chart, free of React so any values can be checked. */
import type { PortfolioPoint } from "../contract/portfolio";

export const LINE_IDS = ["me", "qqq", "spy", "dia", "iwm"] as const;
export type LineId = (typeof LINE_IDS)[number];
/** Return since the start as a fraction for each day; null where the day has none. */
export interface Line { id: LineId; values: (number | null)[]; end: number | null }
export interface Growth {
  dates: string[];
  lines: Line[];
  /** Benchmarks without a value on the last day: they are named, not drawn. */
  missing: LineId[];
  /** Pairs of neighbouring days with missing closes between them. */
  breaks: [number, number][];
}

export function growth(points: readonly PortfolioPoint[]): Growth {
  const valueOf = (point: PortfolioPoint, id: LineId) => {
    const index = id === "me" ? point.index : point[id]?.index ?? null;
    return index === null ? null : index - 1;
  };
  const all = LINE_IDS.map((id): Line => {
    const values = points.map(point => valueOf(point, id));
    return { id, values, end: values.at(-1) ?? null };
  });
  return {
    dates: points.map(point => point.date),
    lines: all.filter(line => line.id === "me" || line.end !== null),
    missing: all.filter(line => line.id !== "me" && line.end === null).map(line => line.id),
    breaks: points.flatMap((point, i): [number, number][] => i && point.linked_across_gap ? [[i - 1, i]] : []),
  };
}

/** Weekdays since the first day: a break keeps its width, weekends take none. */
export function daySteps(dates: readonly string[]): number[] {
  const weekday = (date: string) => {
    const day = Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000) + 3; // 0 is a Monday
    return Math.floor(day / 7) * 5 + Math.min(day % 7, 4);
  };
  const first = dates.length ? weekday(dates[0]) : 0;
  return dates.map(date => weekday(date) - first);
}

/** Runs of neighbouring values. A missing value or a break ends a run; nothing is drawn across it. */
export function runs(values: readonly (number | null)[], breaks: readonly (readonly [number, number])[]): number[][] {
  const starts = new Set(breaks.map(([, to]) => to));
  const out: number[][] = [];
  let open = false;
  values.forEach((value, i) => {
    if (value === null) { open = false; return; }
    if (!open || starts.has(i)) out.push([]);
    out[out.length - 1].push(i);
    open = true;
  });
  return out;
}

const STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.03, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5, 10];

/** The range with a little air, zero always in it, and at most four round steps. */
export function percentScale(lines: readonly Line[]): { low: number; high: number; ticks: number[]; step: number } {
  const values = lines.flatMap(line => line.values.filter(value => value !== null));
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  const air = Math.max(0.004, (max - min) * 0.045);
  const low = min - air, high = max + air;
  const step = STEPS.find(item => (high - low) / item <= 4.2) ?? (high - low) / 4;
  const ticks = [];
  for (let i = Math.ceil(low / step); i * step <= high; i += 1) ticks.push(i * step);
  return { low, high, ticks, step };
}

export interface LabelSize { up: number; down: number }

/** Moves labels apart: first down from the top, then up from the bottom. Order and distances always hold. */
export function placeLabels(wanted: readonly { y: number; size: LabelSize }[], height: number): number[] {
  const order = wanted.map((_, i) => i).sort((a, b) => wanted[a].y - wanted[b].y);
  const at = wanted.map(item => item.y);
  const gap = (above: number, below: number) => wanted[above].size.down + wanted[below].size.up;
  order.forEach((i, rank) => {
    at[i] = Math.max(at[i], rank ? at[order[rank - 1]] + gap(order[rank - 1], i) : wanted[i].size.up);
  });
  [...order].reverse().forEach((i, rank, back) => {
    at[i] = Math.min(at[i], rank ? at[back[rank - 1]] - gap(i, back[rank - 1]) : height - wanted[i].size.down);
  });
  return at;
}

/** The first day of each month, as positions in `dates`. */
export function monthStarts(dates: readonly string[]): number[] {
  return dates.flatMap((date, i) => !i || date.slice(0, 7) !== dates[i - 1].slice(0, 7) ? [i] : []);
}
