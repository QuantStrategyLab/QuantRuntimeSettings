import { useEffect, useRef, useState } from "react";
import type { N1BookRow, N1Overview } from "../contract/n1";
import { formatMoney, moneyParts } from "../format.ts";
import { convertObservedLiveTotals, convertOverviewAmount, DISPLAY_CURRENCIES, type DisplayCurrency } from "../overview/fx.ts";
import { Chart, type ChartSeries } from "./Chart";
import { accountDisplayBadge, accountName, fxConversionTitle, RANGES, sampleLabel, type RangeId } from "./model";
import { asOfText, type AsOf } from "./asOf.ts";
import { useScrollMore } from "./useScrollMore.ts";

export interface BenchmarkOption { id: string; en: string; color: string }

export const BENCHMARKS: readonly BenchmarkOption[] = [
  { id: "spx", en: "S&P 500", color: "--mrd-b1" },
  { id: "ndx", en: "Nasdaq 100", color: "--mrd-b2" },
  { id: "dji", en: "Dow Jones", color: "--mrd-b4" },
  { id: "rut", en: "Russell 2000", color: "--mrd-b3" },
];

interface HeroProps {
  book: readonly N1BookRow[];
  selected: string | null;
  onSelect: (target: string | null) => void;
  totals: N1Overview["totals"];
  reportingCurrency: string;
  freshness: N1Overview["freshness"];
  /** The one "data as of" of this block. */
  asOf: AsOf;
  timeZone?: string;
  range: RangeId;
  onRange: (range: RangeId) => void;
  selectedBenchmarks: readonly string[];
  onToggleBenchmark: (id: string) => void;
  lines: readonly ChartSeries[];
  yearPct: number | null;
  /** True when the active curve & YTD stat reflect unadjusted NAV change rather than TWR. */
  unadjustedCurve?: boolean;
  /** True when the displayed day_change stat reflects unadjusted NAV change rather than TWR. */
  unadjustedDay?: boolean;
  historyNote?: string | null;
  hideAmounts: boolean;
  menuOpen: boolean;
  /** The performance curve came from the sample fixtures. */
  sample?: boolean;
  /** The book read is unknown: an observed fallback proves nothing then. */
  bookUnknown?: boolean;
  /** Foreign -> USD multipliers from the overview FX read; empty means only USD-like buckets convert. */
  usdRates?: Readonly<Record<string, string>>;
}

function signedPercent(value: string | number | null, signed = true): string {
  if (value === null) return "—";
  const number = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(number)) return "—";
  const clean = Math.abs(number) < 0.005 ? 0 : number;
  const sign = clean < 0 ? "−" : signed && clean > 0 ? "+" : "";
  return `${sign}${Math.abs(clean).toFixed(2)}%`;
}

function signedRatio(value: string | number | null): string {
  if (value === null) return "—";
  const number = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(number) ? signedPercent(number * 100) : "—";
}

export function Hero(props: HeroProps) {
  const { book, selected, onSelect, totals, reportingCurrency, freshness, asOf, timeZone, range, onRange, selectedBenchmarks, onToggleBenchmark, lines, yearPct, unadjustedCurve = false, unadjustedDay = unadjustedCurve, historyNote, hideAmounts, menuOpen, sample = false, bookUnknown = false, usdRates = {} } = props;
  const [open, setOpen] = useState(menuOpen);
  const picker = useRef<HTMLDivElement>(null);
  const chips = useScrollMore<HTMLDivElement>(selectedBenchmarks.join(","));
  const row = selected ? book.find(item => item.target_id === selected) ?? null : null;
  const nav = row ? row.nav : null;
  const navKnown = nav && nav.status !== "unknown" ? nav : null;
  // With no strict total, the server-projected observed live total stands in, with its own coverage; it fails
  // closed (unknown book, omitted, or a currency that cannot be converted) to the unknown headline.
  const observed = !row && !bookUnknown && totals.nav === null && totals.observed_live && (DISPLAY_CURRENCIES as readonly string[]).includes(reportingCurrency)
    ? convertObservedLiveTotals(totals.observed_live, reportingCurrency as DisplayCurrency, usdRates)
    : null;
  const usingObserved = observed !== null && observed.total !== null;
  const amount = row ? (!navKnown ? null : navKnown.amount) : usingObserved ? observed.total : totals.nav;
  const currency = row ? (navKnown?.currency ?? reportingCurrency) : reportingCurrency;
  const parts = amount === null ? null : moneyParts(amount, currency, 2);
  const day = row ? row.day_change : totals.day_change;
  // The day change is in the same currency as the headline (the selected account's own, or the reporting one).
  const dayAmount = day ? formatMoney(day.amount, currency, { digits: 0, signed: true }) : null;
  const included = usingObserved ? observed.included : totals.coverage.included;
  const total = usingObserved ? observed.eligible : totals.coverage.total;
  const liveBookCount = book.filter(item => accountDisplayBadge(item)?.kind !== "paper").length;
  const pausedExcludedLive = !row && total !== null && liveBookCount > total
    ? Math.min(
      liveBookCount - total,
      book.filter(item =>
        accountDisplayBadge(item)?.kind !== "paper"
        && (item.observation_role === "paused" || item.observation_role === "archived")
        && item.nav.status !== "known").length,
    )
    : 0;
  const stale = row ? row.nav.status === "stale" : freshness.data_status === "stale" || (usingObserved && observed.hasStale);

  useEffect(() => { setOpen(menuOpen); }, [menuOpen]);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [open]);

  const valueText = hideAmounts ? "••••" : parts ? `${parts.sign}${parts.symbol}${parts.whole}${parts.cents}` : "—";
  const totalValue = hideAmounts ? "••••" : (() => {
    // The same figure as the headline, including the observed fallback.
    const value = formatMoney(usingObserved ? observed.total : totals.nav, reportingCurrency, { digits: 2 });
    return value ?? "—";
  })();

  return (
    <div className="mrd-v5hero-group mrd-v5card" aria-label="Total assets and performance" data-stale={stale ? "true" : undefined}>
    <section className="mrd-v5hero mrd-v5hero-summary" aria-label="Total assets">
      <div className="mrd-v5hero-top">
        <div>
          <div className="mrd-v5meta">
            <div className="mrd-v5picker" ref={picker}>
              <button type="button" className="mrd-v5pick" aria-expanded={open} onClick={() => setOpen(value => !value)}>
                {row ? accountName(row) : "All accounts"}
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
              </button>
              {open ? (
                <div className="mrd-v5menu" role="menu">
                  <button type="button" role="menuitemradio" aria-checked={selected === null} onClick={() => { onSelect(null); setOpen(false); }}>
                    All accounts<span>{hideAmounts ? "••••" : totalValue}</span>
                  </button>
                  {book.map(item => {
                    const navAmt = item.nav.status === "unknown" ? null : item.nav.amount;
                    const navCur = item.nav.status === "unknown" ? null : item.nav.currency;
                    const usdConv = navAmt !== null && navCur && navCur !== "USD"
                      ? convertOverviewAmount(navAmt, navCur, null, "USD", usdRates)
                      : null;
                    const nativeText = formatMoney(navAmt, navCur, { digits: 0 });
                    const labelValue = usdConv?.value
                      ? (formatMoney(usdConv.value, "USD", { digits: 0 }) ?? "—")
                      : nativeText ?? "—";
                    return (
                      <button key={item.target_id} type="button" role="menuitemradio" aria-checked={selected === item.target_id}
                        title={!hideAmounts && usdConv?.value && nativeText ? fxConversionTitle(nativeText) : undefined}
                        onClick={() => { onSelect(item.target_id); setOpen(false); }}>
                        {accountName(item)}
                        <span>{hideAmounts ? "••••" : labelValue}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
            <span className="mrd-v5tag">{row ? "1 account" : `${included} / ${total ?? "?"} live accounts included`}</span>
            {pausedExcludedLive > 0 ? <span className="mrd-v5tag">{`${pausedExcludedLive} paused · last NAV only`}</span> : null}
            <span className={asOf.status === "ready" ? "mrd-v5tag mrd-v5ok" : "mrd-v5tag mrd-v5stale-tag"} data-asof={asOf.status}><i />{asOfText(asOf, timeZone)}</span>
          </div>
          <p className="mrd-v5big">
            <span>{valueText === "—" ? "—" : valueText.replace(/\.\d+$/, "")}</span>
            {!hideAmounts && parts?.cents ? <small>{parts.cents}</small> : null}
            {stale ? <span className="mrd-v5warn" data-read="stale">Data is not current</span> : null}
          </p>
          <p className="mrd-v5chg">
            <span title={!day ? "Markets closed or incomplete 2-day snapshots across accounts; updates after next close" : undefined}>
              {unadjustedDay ? "Today NAV change" : "Today"}{" "}
              <b className={!day ? "mrd-v5unk" : Number(day.ratio) >= 0 ? "mrd-v5up" : "mrd-v5dn"}>{day ? `${hideAmounts ? "••••" : dayAmount ?? "—"} (${signedRatio(day.ratio)})` : "—"}</b>
            </span>
            <span className="mrd-v5chg-sep" aria-hidden="true" />
            <span>
              {unadjustedCurve ? "YTD NAV change" : "This year"}{" "}
              <b className={yearPct === null ? "mrd-v5unk" : yearPct >= 0 ? "mrd-v5up" : "mrd-v5dn"}>{signedPercent(yearPct)}</b>
            </span>
          </p>
          {historyNote ? (
            <p className="mrd-v5caps">
              <span aria-hidden="true">i</span>
              {historyNote}
            </p>
          ) : null}
        </div>
      </div>
    </section>
    <section className="mrd-v5hero mrd-v5hero-chart" aria-label="Performance">
      <div className="mrd-v5chart-top">
        <div className="mrd-v5seg mrd-v5seg-range" role="group" aria-label="Range">
          {RANGES.map(item => (
            <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => onRange(item.id)}>{item.en}</button>
          ))}
        </div>
        <select className="mrd-v5range-select" aria-label="Range" value={range} onChange={event => onRange(event.target.value as RangeId)}>
          {RANGES.map(item => <option key={item.id} value={item.id}>{item.en}</option>)}
        </select>
      </div>
      <div className="mrd-v5chart-bar" data-more={chips.more ? "true" : undefined}>
        <div className="mrd-v5legend-row" ref={chips.ref}>
          <span className="mrd-v5chip mrd-v5chip-me" data-series="me">
            <i style={{ background: "var(--mrd-p)" }} />{row ? accountName(row) : "Portfolio"}
          </span>
          <div className="mrd-v5cmp" role="group" aria-label="Benchmarks">
            {BENCHMARKS.map(item => (
              <button key={item.id} type="button" className="mrd-v5chip" data-series={item.id} aria-pressed={selectedBenchmarks.includes(item.id)} onClick={() => onToggleBenchmark(item.id)}>
                <i style={{ background: `var(${item.color})` }} />{item.en}
              </button>
            ))}
          </div>
        </div>
      </div>
      {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
      <Chart series={lines} ariaLabel="Portfolio and benchmark performance"
        emptyText="No curve to draw in this range."
        formatDate={iso => {
          const date = new Date(`${iso}T00:00:00Z`);
          return date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
        }}
        formatHoverDate={iso => {
          const date = new Date(`${iso}T00:00:00Z`);
          if (!Number.isFinite(date.getTime())) return iso;
          return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
        }}
        formatPct={value => signedPercent(value)} />
      {unadjustedCurve && lines.some(line => line.id === "me") ? (
        <p className="mrd-v5note" data-basis="unadjusted">{row ? accountName(row) : "Portfolio"} is not adjusted for deposits or withdrawals, so it is not comparable with the benchmarks.</p>
      ) : null}
    </section>
    </div>
  );
}
