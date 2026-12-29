import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useWidth } from "../components/useWidth.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { daySteps, monthStarts, percentScale, placeLabels, runs, type Growth, type LineId } from "./chartModel.ts";
import { dayText, percentText } from "./portfolioModel.ts";

const COLOR: Record<LineId, string> = { me: "var(--mrd-a)", qqq: "var(--mrd-bm-1)", spy: "var(--mrd-bm-2)", dia: "var(--mrd-bm-3)", iwm: "var(--mrd-bm-4)" };
const name = (id: LineId, t: DeskTranslate) => t(`chart.${id}` as DeskKey);
const month = (date: string, long: boolean) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { month: long ? "long" : "short", timeZone: "UTC" });

/** Sizes of the drawing: a phone and a wide screen differ in more than scale. */
function layout(W: number, texts: readonly string[], ticks: readonly string[]) {
  const wide = W >= 700;
  const own = wide ? 52 : texts[0].length > 7 ? 24 : 31;
  // Room for the longest number and the longest name at the end of the lines.
  const label = Math.max(wide ? 170 : 90, texts[0].length * own * 0.6, ...texts.slice(1).map(text => text.length * (wide ? 12.5 : 10.2)));
  const lead = wide ? 56 : 32;
  return { wide, own, height: wide ? 360 : 330, left: Math.max(wide ? 46 : 33, 7 * Math.max(...ticks.map(text => text.length)) + 11), right: Math.round(W - lead - label), lead };
}

function Labels({ growth, values, box, y, t }: { growth: Growth; values: (number | null)[]; box: ReturnType<typeof layout>; y: (value: number) => number; t: DeskTranslate }) {
  const { wide, own, right, lead, height } = box;
  const size = (id: LineId) => id === "me" ? { up: wide ? 28 : 23, down: wide ? 50 : 34 } : { up: wide ? 16 : 14, down: wide ? 30 : 27 };
  // A benchmark without a last value is named below the chart and has no line, so every line here has an end.
  const ends = growth.lines.map(line => line.end!);
  const at = placeLabels(growth.lines.map((line, i) => ({ y: y(ends[i]), size: size(line.id) })), height + 14);
  return growth.lines.map((line, i) => {
    const me = line.id === "me";
    const x = right + lead;
    return (
      <g key={line.id} className={me ? "mrd-end mrd-end-me" : "mrd-end"} data-series={line.id}>
        <path d={`M${right + 3} ${y(ends[i])}L${right + (wide ? 26 : 15)} ${at[i]}H${x - (wide ? 12 : 8)}`} stroke={COLOR[line.id]} />
        <text x={x} y={at[i] + (me ? own * 0.34 : 6)} style={{ fontSize: me ? values[i] === null ? 20 : own : wide ? 21 : 17 }}>{values[i] === null ? t("chart.no_value") : percentText(values[i], true)}</text>
        <text x={x} y={at[i] + (me ? own * 0.34 : 6) + (wide ? 21 : 18)} className="mrd-end-name">{name(line.id, t)}</text>
      </g>
    );
  });
}

function Months({ dates, x, box }: { dates: readonly string[]; x: (i: number) => number; box: ReturnType<typeof layout> }) {
  const room = box.wide ? 92 : 40;
  const starts = monthStarts(dates);
  // The first month gives way when the second starts right behind it.
  const kept = starts.length > 1 && x(starts[1]) - x(0) < room ? starts.slice(1) : starts;
  const every = Math.max(1, Math.ceil(kept.length / Math.max(1, Math.floor((box.right - box.left) / room))));
  return kept.filter((_, i) => i % every === 0).map(i => (
    <g key={dates[i]}>
      <path d={`M${x(i)} ${box.height + 8}v8`} className="mrd-tick" />
      <text x={x(i) + 6} y={box.height + 24}>{month(dates[i], box.wide)}</text>
    </g>
  ));
}

/** The return in percent since the start. One readout for pointer, touch and arrow keys. */
export function Chart({ growth, t }: { growth: Growth; t: DeskTranslate }) {
  const host = useRef<HTMLDivElement>(null);
  const hatch = useId();
  const [active, setActive] = useState<number | null>(null);
  const W = useWidth(host, 354);
  const { dates, lines, breaks } = growth;
  const last = dates.length - 1;
  const steps = daySteps(dates);
  const scale = percentScale(lines);
  const tickText = (tick: number) => percentText(tick, true, scale.step < 0.01 ? 1 : 0);
  const box = layout(W, lines.map(line => percentText(line.end, true)), scale.ticks.map(tickText));
  const x = (i: number) => box.left + (steps[i] / Math.max(1, steps[last])) * (box.right - box.left);
  const y = (value: number) => 12 + ((scale.high - value) / (scale.high - scale.low)) * (box.height - 24);
  const at = (i: number, value: number) => `${x(i).toFixed(1)} ${y(value).toFixed(1)}`;
  const shown = active ?? last;
  const values = lines.map(line => line.values[shown]);
  const move = (event: PointerEvent) => {
    const left = event.currentTarget.getBoundingClientRect().left;
    const want = event.clientX - left;
    setActive(steps.reduce((best, _, i) => Math.abs(x(i) - want) < Math.abs(x(best) - want) ? i : best, 0));
  };
  const press = (event: KeyboardEvent) => {
    const next = { ArrowLeft: shown - 1, ArrowDown: shown - 1, ArrowRight: shown + 1, ArrowUp: shown + 1, Home: 0, End: last }[event.key];
    if (event.key === "Escape") setActive(null);
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(last, next)));
  };
  const spoken = `${dayText(dates[shown], "year")}: ${lines.map((line, i) => `${name(line.id, t)} ${values[i] === null ? t("chart.no_value") : percentText(values[i], true)}`).join(", ")}`;
  return <>
    <div className="mrd-chart" ref={host} tabIndex={0} role="slider" aria-label={t("chart.label")} aria-valuemin={0} aria-valuemax={last} aria-valuenow={shown} aria-valuetext={spoken}
      onKeyDown={press} onBlur={() => setActive(null)}>
      <svg width={W} height={box.height + 32} aria-hidden="true"
        onPointerDown={move} onPointerMove={move} onPointerLeave={event => { if (event.pointerType === "mouse") setActive(null); }}>
        <defs><pattern id={hatch} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M.5 0v9" className="mrd-hatch" /></pattern></defs>
        {breaks.map(([from, to]) => <rect key={from} x={x(from)} y={0} width={x(to) - x(from)} height={box.height} fill={`url(#${hatch})`} data-gap="true" />)}
        {scale.ticks.map(tick => (
          <g key={tick}>
            <path d={`M${box.left} ${y(tick)}H${box.right}`} className={Math.abs(tick) < 1e-9 ? "mrd-zero" : "mrd-grid"} />
            <text x="0" y={y(tick) + 4}>{tickText(tick)}</text>
          </g>
        ))}
        {[...lines].reverse().map(line => (
          <path key={line.id} data-line={line.id} className={line.id === "me" ? "mrd-line mrd-line-me" : "mrd-line"} stroke={COLOR[line.id]}
            d={runs(line.values, breaks).map(run => run.length === 1 ? `M${at(run[0], line.values[run[0]]!)}h.01` : run.map((i, k) => `${k ? "L" : "M"}${at(i, line.values[i]!)}`).join("")).join("")} />
        ))}
        <Labels growth={growth} values={values} box={box} y={y} t={t} />
        {active === null ? <Months dates={dates} x={x} box={box} /> : (
          <g>
            <path d={`M${x(active)} 0V${box.height + 6}`} className="mrd-zero" />
            {lines.map((line, i) => values[i] === null ? null : <circle key={line.id} cx={x(active)} cy={y(values[i]!)} r={line.id === "me" ? 6 : 4} fill={COLOR[line.id]} />)}
            <text x={Math.max(box.left + 60, Math.min(box.right, x(active)))} y={box.height + 25} textAnchor="middle" className="mrd-day">{dayText(dates[active], "year")}</text>
          </g>
        )}
      </svg>
    </div>
    <ReturnTable growth={growth} t={t} />
  </>;
}

/** The same picture as text: the last close of each month. */
function ReturnTable({ growth: { dates, lines }, t }: { growth: Growth; t: DeskTranslate }) {
  const rows = [...monthStarts(dates).slice(1).map(i => i - 1), dates.length - 1];
  return (
    <div className="mrd-sr-only"><table>
      <caption>{t("chart.label")}</caption>
      <thead><tr><th scope="col">{t("chart.day")}</th>{lines.map(line => <th key={line.id} scope="col">{name(line.id, t)}</th>)}</tr></thead>
      <tbody>{rows.map(i => <tr key={dates[i]}><th scope="row">{dayText(dates[i], "year")}</th>
        {lines.map(line => <td key={line.id}>{line.values[i] === null ? t("chart.no_value") : percentText(line.values[i], true)}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

/** Before the second close there is no return to draw: the zero line, and the first close when it is in. */
export function ChartStart({ first, text }: { first: string | null; text: string }) {
  return (
    <div className="mrd-chart-start">
      <p>{text}</p>
      <div aria-hidden="true"><span>0%</span>{first ? <i /> : null}</div>
      {first ? <small>{dayText(first)}</small> : null}
    </div>
  );
}
