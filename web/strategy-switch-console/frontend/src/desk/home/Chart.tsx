import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useNarrow } from "../components/useNarrow.ts";

export interface ChartPoint {
  date: string;
  value: number;
  /** Running high of the line; the space below it is shaded. */
  peak?: number;
  /** Values are missing just before this point: the link to it is dotted. */
  gap?: boolean;
}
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
  hint: string;
  emptyText: string;
  formatDate: (iso: string) => string;
  formatHoverDate?: (iso: string) => string;
  formatPct: (value: number) => string;
  /** Text for a point below its running high, as a fraction. */
  formatBelow: (fraction: number) => string;
}

// Measure the host width so the SVG fills 100% of the card cleanly at every viewport
// without horizontal letterboxing; compact end labels trigger only below 540px.
const WIDE_H = 300;
const NARROW_H = 248;

function shortDayLabel(iso: string): string {
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

type Scale = { x: (date: string) => number; y: (value: number) => number };
const at = ({ x, y }: Scale, date: string, value: number) => `${x(date).toFixed(1)} ${y(value).toFixed(1)}`;

/** The drawn line and the dotted links across missing days. */
function linePaths(points: readonly ChartPoint[], scale: Scale) {
  let line = "", gaps = "";
  points.forEach((point, index) => {
    const here = at(scale, point.date, point.value);
    const previous = points[index - 1];
    line += `${previous && !point.gap ? "L" : "M"}${here}`;
    if (previous && point.gap) gaps += `M${at(scale, previous.date, previous.value)}L${here}`;
  });
  return { line, gaps };
}

/** The area between a line and its running high. */
function belowPath(points: readonly ChartPoint[], scale: Scale) {
  const highs = points.map((point, index) => {
    const high = at(scale, point.date, point.peak ?? point.value);
    return index ? `H${scale.x(point.date).toFixed(1)}L${high}` : `M${high}`;
  });
  const back = [...points].reverse().map(point => `L${at(scale, point.date, point.value)}`);
  return `${highs.join("")}${back.join("")}Z`;
}

/** Dependency-free indexed performance chart with one readout for pointer, touch and arrow keys. */
export function Chart({ series, ariaLabel, hint, emptyText, formatDate, formatHoverDate, formatPct, formatBelow }: ChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const narrow = useNarrow();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  // Without a curve there is no element to measure, so measuring starts once one is drawn.
  const drawable = series.some(line => line.points.length > 1);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const sync = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      if (next >= 240) setMeasuredWidth(prev => (prev === next ? prev : next));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, [drawable]);
  const W = measuredWidth ?? (narrow ? 360 : 960);
  const compact = W < 540;
  const H = narrow ? NARROW_H : WIDE_H;
  const PAD = compact
    ? { top: 14, right: 64, bottom: 24, left: 50 }
    : { top: 14, right: 138, bottom: 26, left: 54 };
  const visible = series.filter(line => line.points.length > 1);
  if (!visible.length) return <p className="mrd-v5note" role="status">{emptyText}</p>;

  const allValues = visible.flatMap(line => line.points.flatMap(point => point.peak === undefined ? [point.value] : [point.value, point.peak]));
  const min = Math.min(...allValues, 100);
  const max = Math.max(...allValues, 100);
  const span = max - min || 1;
  const dates = [...new Set(visible.flatMap(line => line.points.map(point => point.date)))].sort();
  const start = dates[0];
  const end = dates[dates.length - 1];
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const spanDays = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
  const plotRight = W - PAD.right;
  const x = (date: string) => PAD.left + ((Date.parse(`${date}T00:00:00Z`) - startMs) / (endMs - startMs || 1)) * (plotRight - PAD.left);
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
  const xTicks: { date: string; text: string }[] = (() => {
    if (spanDays <= 60) {
      const targetCount = narrow ? 4 : 5;
      if (dates.length <= targetCount) {
        return dates.map(date => ({ date, text: shortDayLabel(date) }));
      }
      const picked: string[] = [];
      for (let i = 0; i < targetCount; i += 1) {
        const idx = Math.round((i * (dates.length - 1)) / (targetCount - 1));
        const d = dates[idx];
        if (!picked.includes(d)) picked.push(d);
      }
      return picked.map(date => ({ date, text: shortDayLabel(date) }));
    }
    const result: string[] = [];
    const startDate = new Date(startMs);
    const months = (new Date(endMs).getUTCFullYear() - startDate.getUTCFullYear()) * 12
      + (new Date(endMs).getUTCMonth() - startDate.getUTCMonth());
    const step = Math.max(1, Math.ceil(months / 6));
    const cursor = new Date(startMs);
    cursor.setUTCDate(1);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    while (cursor.getTime() <= endMs) {
      result.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCMonth(cursor.getUTCMonth() + step);
    }
    return result.slice(0, 8).map(date => ({ date, text: formatDate(date) }));
  })();
  const activeDate = active === null ? null : dates[Math.max(0, Math.min(dates.length - 1, active))];
  const readout = activeDate ? visible.map(line => ({ line, point: line.points.find(point => point.date === activeDate) })) : [];
  const hoverSide = active !== null && dates.length > 1 && active / (dates.length - 1) < 0.45 ? "right" : "left";
  const move = (clientX: number) => {
    const rect = host.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setActive(Math.round(ratio * (dates.length - 1)));
  };
  const step = (event: KeyboardEvent) => {
    const last = dates.length - 1;
    const from = active ?? last;
    const next = { ArrowLeft: from - 1, ArrowDown: from - 1, ArrowRight: from + 1, ArrowUp: from + 1, Home: 0, End: last }[event.key];
    if (event.key === "Escape") setActive(null);
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(last, next)));
  };
  const readingText = (point: ChartPoint) => {
    const below = point.peak ? 1 - point.value / point.peak : 0;
    return `${formatPct(point.value - 100)}${below >= 0.0005 ? `, ${formatBelow(below)}` : ""}`;
  };
  const labelDate = formatHoverDate ?? formatDate;
  const spoken = `${labelDate(activeDate ?? end)}: ${visible.flatMap(line => {
    const point = line.points.find(item => item.date === (activeDate ?? end));
    return point ? [`${line.label} ${readingText(point)}`] : [];
  }).join("; ")}`;
  const labels = (() => {
    const minGap = 18;
    const top = PAD.top + 8;
    const bottom = H - PAD.bottom - 4;
    const placed: { line: ChartSeries; last: ChartPoint; ly: number }[] = [];
    for (const line of visible) {
      const last = line.points[line.points.length - 1];
      placed.push({ line, last, ly: Math.max(top, Math.min(bottom, y(last.value))) });
    }
    placed.sort((a, b) => a.ly - b.ly);
    for (let index = 1; index < placed.length; index += 1) {
      if (placed[index].ly - placed[index - 1].ly < minGap) placed[index].ly = placed[index - 1].ly + minGap;
    }
    for (let index = placed.length - 1; index >= 0; index -= 1) {
      const ceiling = index === placed.length - 1 ? bottom : placed[index + 1].ly - minGap;
      if (placed[index].ly > ceiling) placed[index].ly = ceiling;
    }
    return placed;
  })();
  const labelX = plotRight + 12;

  return (
    <div className="mrd-v5chart" ref={host} tabIndex={0} role="slider" aria-label={`${ariaLabel}. ${hint}`}
      aria-valuemin={0} aria-valuemax={dates.length - 1} aria-valuenow={active ?? dates.length - 1} aria-valuetext={spoken}
      onKeyDown={step} onBlur={() => setActive(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true"
        onPointerDown={event => move(event.clientX)} onPointerMove={event => move(event.clientX)} onPointerLeave={() => setActive(null)}>
        {ticks.map(tick => (
          <g key={tick}>
            <line x1={PAD.left} x2={plotRight + 6} y1={y(tick)} y2={y(tick)} className={Math.abs(tick - 100) < 0.01 ? "mrd-v5zero" : "mrd-v5grid"} />
            <text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end" className="mrd-v5axis">{formatPct(tick - 100)}</text>
          </g>
        ))}
        {xTicks.map(tick => (
          <text key={tick.date} x={x(tick.date)} y={H - 4} textAnchor="middle" className="mrd-v5axis">{tick.text}</text>
        ))}
        {visible.map(line => {
          const isPrimary = line.id === "me";
          const { line: path, gaps } = linePaths(line.points, { x, y });
          return (
            <g key={line.id} data-series={line.id}>
              {line.points.some(point => point.peak !== undefined) ? (
                <path d={belowPath(line.points, { x, y })} fill={`var(${line.color})`} className="mrd-v5below" />
              ) : null}
              {gaps ? <path d={gaps} fill="none" stroke={`var(${line.color})`} strokeWidth={1.4} strokeDasharray="1 5" strokeLinecap="round" /> : null}
              <path d={path}
                fill="none" stroke={`var(${line.color})`} strokeWidth={isPrimary ? 2.6 : 1.6} strokeDasharray={line.dash || undefined} strokeLinejoin="round" strokeLinecap="round" />
              <circle cx={x(line.points[line.points.length - 1].date)} cy={y(line.points[line.points.length - 1].value)} r={isPrimary ? 4.5 : 3} fill={`var(${line.color})`} className="mrd-v5dot" />
            </g>
          );
        })}
        {labels.map(({ line, last, ly }) => {
          const isPrimary = line.id === "me";
          const dotX = x(last.date);
          const dotY = y(last.value);
          const separated = labelX - dotX > 14 || Math.abs(ly - dotY) > 6;
          return (
            <g key={`label-${line.id}`}>
              {labelX - dotX > 14 ? <line x1={dotX + 5} y1={dotY} x2={compact ? labelX - 8 : labelX - 4} y2={ly} className="mrd-v5leader" /> : null}
              {compact && separated ? <circle cx={labelX - 3} cy={ly} r={2.8} fill={`var(${line.color})`} /> : null}
              <text x={compact ? labelX + 3 : labelX} y={ly + 4} className={isPrimary ? "mrd-v5end mrd-v5end-me" : "mrd-v5end"}>
                {compact ? "" : `${line.label} `}{formatPct(last.value - 100)}
              </text>
            </g>
          );
        })}
        {activeDate ? (
          <g>
            <line x1={x(activeDate)} x2={x(activeDate)} y1={PAD.top} y2={H - PAD.bottom} className="mrd-v5cross" />
            {readout.map(({ line, point }) => point ? (
              <circle key={`hover-${line.id}`} cx={x(point.date)} cy={y(point.value)} r={line.id === "me" ? 5 : 3.5} fill={`var(${line.color})`} className="mrd-v5dot" />
            ) : null)}
          </g>
        ) : null}
      </svg>
      {activeDate ? (
        <div className="mrd-v5hover" data-side={hoverSide} aria-hidden="true"
          style={hoverSide === "right"
            ? { right: `${(((PAD.right + 4) / W) * 100).toFixed(2)}%`, left: "auto" }
            : { left: `${(((PAD.left + 6) / W) * 100).toFixed(2)}%` }}>
          <b>{labelDate(activeDate)}</b>
          {readout.map(({ line, point }) => point ? (
            <span key={line.id}><i style={{ background: `var(${line.color})` }} />{line.label}<em>{readingText(point)}</em></span>
          ) : null)}
        </div>
      ) : null}
    </div>
  );
}
