import { useRef, useState } from "react";
import { useNarrow } from "../components/useNarrow.ts";

export interface ChartPoint { date: string; value: number }
export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  dash?: string;
  points: ChartPoint[];
}

interface ChartProps {
  series: readonly ChartSeries[];
  ariaLabel: string;
  emptyText: string;
  formatDate: (iso: string) => string;
  formatPct: (value: number) => string;
}

// Phones draw on a narrow canvas instead of shrinking the desktop one, so axis
// text keeps its size; end labels then show only the change.
const WIDE = { W: 1000, H: 300, PAD: { top: 18, right: 112, bottom: 26, left: 46 } };
const NARROW = { W: 360, H: 240, PAD: { top: 14, right: 58, bottom: 24, left: 42 } };

/** Dependency-free indexed performance chart with one hover readout. */
export function Chart({ series, ariaLabel, emptyText, formatDate, formatPct }: ChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const narrow = useNarrow();
  const { W, H, PAD } = narrow ? NARROW : WIDE;
  const visible = series.filter(line => line.points.length > 1);
  if (!visible.length) return <p className="mrd-v5note" role="status">{emptyText}</p>;

  const allValues = visible.flatMap(line => line.points.map(point => point.value));
  const min = Math.min(...allValues, 100);
  const max = Math.max(...allValues, 100);
  const span = max - min || 1;
  const dates = [...new Set(visible.flatMap(line => line.points.map(point => point.date)))].sort();
  const start = dates[0];
  const end = dates[dates.length - 1];
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const x = (date: string) => PAD.left + ((Date.parse(`${date}T00:00:00Z`) - startMs) / (endMs - startMs || 1)) * (W - PAD.left - PAD.right);
  // Four evenly spaced labels with a rounded step: at most 4-5, never crowded.
  const ticks = (() => {
    const rawStep = span / 3;
    const magnitude = 10 ** Math.floor(Math.log10(rawStep || 1));
    const step = [1, 2, 2.5, 5, 10].map(multiplier => multiplier * magnitude).find(candidate => candidate >= rawStep) ?? rawStep;
    const low = Math.floor(min / step) * step;
    const high = Math.ceil(max / step) * step;
    const count = Math.max(2, Math.min(5, Math.round((high - low) / step) + 1));
    return Array.from({ length: count }, (_, index) => low + ((high - low) * index) / (count - 1));
  })();
  const scaleMin = ticks[0];
  const scaleMax = ticks[ticks.length - 1];
  const scaleSpan = scaleMax - scaleMin || 1;
  const y = (value: number) => PAD.top + (1 - (value - scaleMin) / scaleSpan) * (H - PAD.top - PAD.bottom);
  const monthTicks = (() => {
    const ticks: string[] = [];
    const startDate = new Date(startMs);
    const months = (new Date(endMs).getUTCFullYear() - startDate.getUTCFullYear()) * 12
      + (new Date(endMs).getUTCMonth() - startDate.getUTCMonth());
    const step = Math.max(1, Math.ceil(months / 6));
    const cursor = new Date(startMs);
    cursor.setUTCDate(1);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    while (cursor.getTime() <= endMs) {
      ticks.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCMonth(cursor.getUTCMonth() + step);
    }
    return ticks.slice(0, 8);
  })();
  const activeDate = active === null ? null : dates[Math.max(0, Math.min(dates.length - 1, active))];
  const readout = activeDate ? visible.map(line => ({ line, point: line.points.find(point => point.date === activeDate) })) : [];
  const move = (clientX: number) => {
    const rect = host.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setActive(Math.round(ratio * (dates.length - 1)));
  };
  const labels = (() => {
    const top = PAD.top + 8;
    const bottom = H - PAD.bottom - 4;
    const placed: { line: ChartSeries; last: ChartPoint; ly: number }[] = [];
    for (const line of visible) {
      const last = line.points[line.points.length - 1];
      placed.push({ line, last, ly: Math.max(top, Math.min(bottom, y(last.value))) });
    }
    placed.sort((a, b) => a.ly - b.ly);
    for (let index = 1; index < placed.length; index += 1) {
      if (placed[index].ly - placed[index - 1].ly < 16) placed[index].ly = placed[index - 1].ly + 16;
    }
    for (let index = placed.length - 1; index >= 0; index -= 1) {
      const ceiling = index === placed.length - 1 ? bottom : placed[index + 1].ly - 16;
      if (placed[index].ly > ceiling) placed[index].ly = ceiling;
    }
    return placed;
  })();

  return (
    <div className="mrd-v5chart" ref={host}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}
        onPointerMove={event => move(event.clientX)} onPointerLeave={() => setActive(null)}>
        {ticks.map(tick => (
          <g key={tick}>
            <line x1={PAD.left} x2={W - PAD.right + 8} y1={y(tick)} y2={y(tick)} className={Math.abs(tick - 100) < 0.01 ? "mrd-v5zero" : "mrd-v5grid"} />
            <text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end" className="mrd-v5axis">{formatPct(tick - 100)}</text>
          </g>
        ))}
        {monthTicks.map(date => (
          <text key={date} x={x(date)} y={H - 4} textAnchor="middle" className="mrd-v5axis">{formatDate(date)}</text>
        ))}
        {visible.map(line => (
          <g key={line.id} data-series={line.id}>
            {line.dash ? null : <path d={`${line.points.map((point, index) => `${index ? "L" : "M"}${x(point.date).toFixed(1)} ${y(point.value).toFixed(1)}`).join("")} L${x(line.points[line.points.length - 1].date).toFixed(1)} ${H - PAD.bottom} L${x(line.points[0].date).toFixed(1)} ${H - PAD.bottom}Z`} className="mrd-v5area" />}
            <path d={line.points.map((point, index) => `${index ? "L" : "M"}${x(point.date).toFixed(1)} ${y(point.value).toFixed(1)}`).join("")}
              fill="none" stroke={`var(${line.color})`} strokeWidth={line.dash ? 1.6 : 2.6} strokeDasharray={line.dash || undefined} strokeLinejoin="round" />
            <circle cx={x(line.points[line.points.length - 1].date)} cy={y(line.points[line.points.length - 1].value)} r={line.dash ? 3 : 4.5} fill={`var(${line.color})`} className="mrd-v5dot" />
          </g>
        ))}
        {labels.map(({ line, last, ly }) => (
          <text key={`label-${line.id}`} x={x(last.date) + 10} y={ly + 4} className={line.dash ? "mrd-v5end" : "mrd-v5end mrd-v5end-me"}>
            {narrow ? "" : `${line.label} `}{formatPct(last.value - 100)}
          </text>
        ))}
        {activeDate ? <line x1={x(activeDate)} x2={x(activeDate)} y1={PAD.top} y2={H - PAD.bottom} className="mrd-v5cross" /> : null}
      </svg>
      {activeDate ? (
        <div className="mrd-v5hover" role="status">
          <b>{formatDate(activeDate)}</b>
          {readout.map(({ line, point }) => point ? (
            <span key={line.id}><i style={{ background: `var(${line.color})` }} />{line.label}<em>{formatPct(point.value - 100)}</em></span>
          ) : null)}
        </div>
      ) : null}
    </div>
  );
}
