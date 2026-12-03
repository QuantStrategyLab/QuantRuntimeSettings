import { useEffect, useState } from "react";
import type { Language } from "../../lib/prefs";
import type { DeskApi, DeskResult } from "../api/endpoints.ts";
import type { N1BookRow, N1Overview, N1Read, N1Ribbon } from "../contract/n1";
import { coverageText, n1ReasonKey, readValue } from "../api/n1.ts";
import { formatAge } from "../format.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { AccountDetailDrawer } from "../components/AccountDetailDrawer.tsx";
import { InfoTip } from "../components/InfoTip.tsx";
import { NeedsYouCard } from "../components/NeedsYouCard.tsx";
import { EmptyState, FreshnessChip, LoadingState, RecoverableErrorState, StalePartialBanner } from "../components/StateBlocks.tsx";
import { useDeskLoad } from "../components/useDeskLoad.ts";
import { useNarrow } from "../components/useNarrow.ts";
import { P } from "../components/deskStyles.ts";
import { tapeStateKey } from "../logs/model.ts";
import {
  convertOverviewAmount,
  DISPLAY_CURRENCIES,
  formatDisplayMoney,
  formatDisplaySignedMoney,
  observedLivePortfolioNav,
  type DisplayCurrency,
} from "../overview/fx.ts";
import {
  curveGeometry,
  formatMultiple,
  formatSignedPercent,
  headlineCounts,
  meter,
  sparkPaths,
} from "../overview/model.ts";
import type { Tone } from "../overview/model.ts";
import { bookReturnSummary, portfolioReturnSummary } from "../overview/returns.ts";

const UNKNOWN = "—";
const BENIGN_FALLBACK_REASONS = new Set(["coverage_incomplete", "fx_unavailable", "mixed_currency"]);
const METER_CELLS = 10;

function isUsdLike(currency: string | null | undefined): boolean {
  const code = String(currency || "").toUpperCase();
  return code === "USD" || code === "USDT";
}

function signOfPercent(text: string | null): "up" | "down" | "flat" | "unknown" {
  if (text === null) return "unknown";
  if (text.startsWith("+")) return "up";
  if (text.startsWith("\u2212")) return "down";
  return "flat";
}

/** The nav figure: integral part grouped, decimals in a smaller run.
    Privacy mode masks only known values; unknown/unavailable reads stay explicit. */
function NavFigure({ text, masked }: { text: string | null; masked: boolean }) {
  if (text === null) return <span className="mrd-ov-nav mrd-ov-unknown">{UNKNOWN}</span>;
  if (masked) return <span className="mrd-ov-nav">••••••</span>;
  const split = text.lastIndexOf(".");
  if (split < 0) return <span className="mrd-ov-nav">{text}</span>;
  return (
    <span className="mrd-ov-nav">
      {text.slice(0, split)}
      <span className="mrd-ov-nav-frac">{text.slice(split)}</span>
    </span>
  );
}

function Meter({ filled, tone, label }: { filled: number | null; tone: Tone; label: string }) {
  return (
    <span className="mrd-ov-meter" data-tone={tone} role="img" aria-label={label}>
      {Array.from({ length: METER_CELLS }, (_, index) => (
        <span key={index} className="mrd-ov-cell" data-on={filled !== null && index < filled ? "1" : "0"} />
      ))}
      {filled === null ? <span className="mrd-ov-meter-unknown">{UNKNOWN}</span> : null}
    </span>
  );
}

/** Config line: a drift count is shown only when its read is known; otherwise "?". */
function configText(config: N1BookRow["config"], t: DeskTranslate): string {
  const count = config.drift_count.status === "known" ? config.drift_count.value : t("read.unknown_mark");
  return t(`config.${config.state}` as DeskKey, { count });
}

/** "?" plus the reason for an unknown read, so an unread value is never shown as empty or zero. */
function unknownText(read: N1Read<unknown>, t: DeskTranslate): string {
  return read.status === "unknown" ? `${t("read.unknown_mark")} · ${t(n1ReasonKey(read.reason))}` : "";
}

function scopeAccountLabel(row: Pick<N1BookRow, "platform_label" | "account_ref">): string {
  const ref = row.account_ref.trim();
  const plat = row.platform_label.trim();
  if (!ref || ref.toLowerCase() === plat.toLowerCase()) return plat;
  if (ref.toLowerCase().startsWith(plat.toLowerCase())) return ref;
  return `${plat} · ${ref}`;
}

export function brokerBadge(platform: string | null | undefined): { code: string; tone: string } {
  const trimmed = String(platform ?? "").trim();
  const p = trimmed.toLowerCase();
  if (p.includes("schwab")) return { code: "SC", tone: "schwab" };
  if (p.includes("ibkr") || p.includes("interactive brokers")) return { code: "IB", tone: "ibkr" };
  if (p.includes("firstrade")) return { code: "FT", tone: "firstrade" };
  if (p.includes("longbridge")) return { code: "LB", tone: "longbridge" };
  if (p.includes("binance")) return { code: "BN", tone: "binance" };
  const chars = Array.from(trimmed).slice(0, 2).join("").toUpperCase();
  return { code: chars || "AC", tone: "other" };
}

function BookCard({
  row,
  displayCurrency,
  usdRates,
  hideAmounts,
  selected,
  t,
  language,
  onOpenDetail,
}: {
  row: N1BookRow;
  displayCurrency: DisplayCurrency;
  usdRates: Readonly<Record<string, string>>;
  hideAmounts: boolean;
  selected: boolean;
  t: DeskTranslate;
  language: Language;
  onOpenDetail: (row: N1BookRow) => void;
}) {
  const navKnown = row.nav.status === "unknown" ? null : row.nav;
  const converted = navKnown
    ? convertOverviewAmount(navKnown.amount, navKnown.currency, navKnown.usd, displayCurrency, usdRates)
    : null;
  const convertedAvailable = converted !== null && converted.value !== null;
  const cardFxUnavailable = navKnown !== null && converted?.status === "unavailable";
  // Mask only known converted values; unknown or FX-unavailable figures stay explicit.
  const nav = !convertedAvailable
    ? null
    : hideAmounts
      ? "••••••"
      : formatDisplayMoney(converted.value, displayCurrency, language, 0);
  const nativeFallback = cardFxUnavailable && navKnown
    ? t("overview.drawer.native", { amount: hideAmounts ? "••••••" : `${navKnown.currency} ${navKnown.amount}` })
    : null;
  // A stale NAV keeps its qualification and age; it is never shown as a current figure.
  const navStale = row.nav.status === "stale"
    ? t("overview.book.nav_stale", { age: formatAge(row.nav.age_seconds, language) ?? "\u2014" }) : null;
  const day = row.day_change ? formatSignedPercent(row.day_change.ratio) : null;
  const drawdown = formatSignedPercent(row.drawdown.ratio);
  const limit = formatSignedPercent(row.drawdown.limit_ratio, 0);
  const cells = meter(row.drawdown.ratio, row.drawdown.limit_ratio, METER_CELLS);
  const paths = sparkPaths(
    row.sparkline_30d.points, row.sparkline_30d.gap_dates, row.sparkline_30d.dates_from, row.sparkline_30d.dates_to, 120, 32,
  );
  // Only a fully read record may say "no run"; an unknown read names its reason. A partial
  // read (incomplete stored record) says it is a verified subset; a stale read shows its age.
  const runRead = row.last_run;
  const lastRun = readValue(runRead);
  let run: string;
  if (runRead.status === "unknown") {
    run = t("overview.book.run_unknown", { reason: t(n1ReasonKey(runRead.reason)) });
  } else if (runRead.status === "partial") {
    const subset = t("n1.partial", { coverage: coverageText(runRead.coverage) });
    run = lastRun
      ? `${t("overview.book.last_run", { time: lastRun.at.slice(11, 16), state: t(tapeStateKey({ state: "done", outcome: lastRun.outcome }) as DeskKey) })} · ${subset}`
      : `${t("read.unknown_mark")} · ${subset}`;
  } else {
    run = lastRun
      ? t("overview.book.last_run", { time: lastRun.at.slice(11, 16), state: t(tapeStateKey({ state: "done", outcome: lastRun.outcome }) as DeskKey) })
      : t("overview.book.no_run");
    if (runRead.status === "stale") run = `${t("read.stale", { age: formatAge(runRead.age_seconds, language) ?? "\u2014" })} · ${run}`;
  }

  const badge = brokerBadge(row.platform_label);
  return (
    <article
      className="mrd-ov-book"
      data-config={row.config.state}
      data-drawdown={row.drawdown.state}
      data-selected={selected ? "true" : "false"}
    >
      <header>
        <div className="mrd-ov-book-id">
          <span className="mrd-ov-monogram" data-broker={badge.tone} aria-hidden="true">{badge.code}</span>
          <div className="mrd-ov-book-title">
            <span className="mrd-ov-platform">{row.platform_label}</span>
            <span className="mrd-ov-account">{row.account_ref}</span>
          </div>
        </div>
        <button
          type="button"
          className="mrd-ov-detail-btn"
          aria-label={`${row.platform_label} ${row.account_ref} ${t("overview.book.open_detail")}`}
          onClick={() => onOpenDetail(row)}
        >
          {t("overview.book.open_detail")}
        </button>
      </header>
      <div className="mrd-ov-book-figures">
        <span className="mrd-ov-book-nav" data-read={row.nav.status}>{nav ?? UNKNOWN}</span>
        <span className="mrd-ov-book-day" data-sign={day === null ? "unknown" : hideAmounts ? "flat" : signOfPercent(day)}>
          {day === null ? UNKNOWN : hideAmounts ? "•••" : day}
        </span>
      </div>
      {nativeFallback ? <p className="mrd-ov-book-meta" role="status">{nativeFallback}</p> : null}
      {navStale && navKnown ? <p className="mrd-ov-book-meta" data-read="stale" role="status">{navStale}</p> : null}
      {paths.length > 0 ? (
        <svg className="mrd-ov-spark" viewBox="0 0 120 32" preserveAspectRatio="none" role="img"
          aria-label={t("overview.book.spark", { target: row.target_id })}>
          {paths.map((path, index) => <path key={index} d={path} />)}
        </svg>
      ) : <p className="mrd-ov-spark-empty">{t("overview.book.spark_empty")}</p>}
      <div className="mrd-ov-book-risk">
        <span className="mrd-ov-book-label">{t("overview.risk.drawdown")}</span>
        <Meter filled={cells.filled} tone={cells.tone} label={t("overview.risk.meter", { value: drawdown ?? UNKNOWN, limit: limit ?? UNKNOWN })} />
        <span className="mrd-ov-book-value" data-tone={cells.tone}>{drawdown ?? UNKNOWN}</span>
      </div>
      <p className="mrd-ov-book-meta" data-state={row.config.state}>{configText(row.config, t)}</p>
      <p className="mrd-ov-book-meta" data-read={row.last_run.status}>{run}</p>
    </article>
  );
}

type RibbonState = { state: "loading" } | { state: "failed" } | { state: "ready"; data: N1Ribbon };

export function OverviewPage({ api, t, language, sharedRibbon }: {
  api: DeskApi;
  t: DeskTranslate;
  language: Language;
  sharedRibbon?: RibbonState;
}) {
  const overview = useDeskLoad<DeskResult<N1Overview>>(() => api.overview(), [api]);
  const narrow = useNarrow();
  const [localRibbon, setLocalRibbon] = useState<RibbonState>({ state: "loading" });
  const [usdRates, setUsdRates] = useState<Readonly<Record<string, string>>>(() => Object.freeze({}));
  const [fxRetryTick, setFxRetryTick] = useState(0);

  useEffect(() => {
    if (sharedRibbon) return;
    let alive = true;
    api.ribbon().then(
      result => alive && setLocalRibbon({ state: "ready", data: result.data }),
      () => alive && setLocalRibbon({ state: "failed" }),
    );
    return () => { alive = false; };
  }, [api, sharedRibbon]);

  useEffect(() => {
    if (!api.overviewFx) return;
    let alive = true;
    api.overviewFx().then(
      rates => { if (alive) setUsdRates(Object.freeze({ ...rates })); },
      () => {
        console.warn("[OverviewPage] overviewFx unavailable; failing closed");
        if (alive) setUsdRates(Object.freeze({}));
      },
    );
    return () => { alive = false; };
  }, [api, fxRetryTick]);

  const ribbon = sharedRibbon ?? localRibbon;

  if (overview.load.state === "loading") {
    return <LoadingState t={t} label={t("overview.title")} startedAt={overview.load.startedAt} onRetry={overview.reload} />;
  }
  if (overview.load.state === "failed") return <RecoverableErrorState t={t} onRetry={overview.reload} />;

  return (
    <OverviewView
      data={overview.load.result.data}
      source={overview.load.result.source}
      ribbon={ribbon}
      t={t}
      language={language}
      narrow={narrow}
      usdRates={usdRates}
      onRequestFxRefresh={() => setFxRetryTick(n => n + 1)}
    />
  );
}

/** Ready-state overview driven by the N1 payload, ribbon read, and injected FX map,
    with local view-only UI controls (currency, privacy mask, scope, account detail drawer). */
export function OverviewView({
  data,
  source,
  ribbon,
  t,
  language,
  narrow,
  usdRates = {},
  initialScopeTargetId = null,
  initialDisplayCurrency = "USD",
  onRequestFxRefresh,
}: {
  data: N1Overview;
  source: DeskResult<N1Overview>["source"];
  ribbon: RibbonState;
  t: DeskTranslate;
  language: Language;
  narrow: boolean;
  usdRates?: Readonly<Record<string, string>>;
  initialScopeTargetId?: string | null;
  initialDisplayCurrency?: DisplayCurrency;
  onRequestFxRefresh?: () => void;
}) {
  const [displayCurrency, setDisplayCurrency] = useState<DisplayCurrency>(initialDisplayCurrency);
  const [hideAmounts, setHideAmounts] = useState(false);
  const [scopeTargetId, setScopeTargetId] = useState<string | null>(initialScopeTargetId);
  const [drawerTargetId, setDrawerTargetId] = useState<string | null>(null);

  const stale = data.freshness.data_status !== "ready";
  const totals = data.totals;
  // Every list below is an N1 read: unknown is never an empty list, partial is never complete.
  const book = readValue(data.book) ?? [];
  const needs = readValue(data.needs_you) ?? [];
  const equity = readValue(data.equity_curve);
  const counts = headlineCounts(book);
  const curve = equity ? curveGeometry(equity, 720, 200) : null;

  const selectedBook = scopeTargetId === null ? null : (book.find(item => item.target_id === scopeTargetId) ?? null);
  const drawerRow = drawerTargetId === null ? null : (book.find(item => item.target_id === drawerTargetId) ?? null);
  const returns = selectedBook ? bookReturnSummary(selectedBook) : portfolioReturnSummary(data);

  // Convert active NAV (combined portfolio or single selected account) into the chosen currency.
  const excludedReasons = totals.excluded_reasons ?? [];
  const fallbackAllowed = excludedReasons.length > 0 && excludedReasons.every(r => BENIGN_FALLBACK_REASONS.has(r));
  const observedLive = !selectedBook && totals.nav === null && fallbackAllowed
    ? observedLivePortfolioNav(book, displayCurrency, usdRates)
    : null;
  const usingObservedFallback = observedLive !== null && observedLive.total !== null;

  const heroConverted = selectedBook
    ? (selectedBook.nav.status === "unknown"
        ? { value: null, currency: displayCurrency, status: "unavailable" as const }
        : convertOverviewAmount(selectedBook.nav.amount, selectedBook.nav.currency, selectedBook.nav.usd, displayCurrency, usdRates))
    : totals.nav !== null
      ? convertOverviewAmount(totals.nav, data.reporting_currency, isUsdLike(data.reporting_currency) ? totals.nav : null, displayCurrency, usdRates)
      : usingObservedFallback
        ? { value: observedLive.total, currency: displayCurrency, status: "converted" as const }
        : { value: null, currency: displayCurrency, status: "unavailable" as const };

  const heroNavText = heroConverted.value !== null
    ? formatDisplayMoney(heroConverted.value, displayCurrency, language, 2)
    : null;
  const fxMissing = (heroConverted.status === "unavailable"
      && (selectedBook ? selectedBook.nav.status !== "unknown" : totals.nav !== null))
    || (!selectedBook && totals.nav === null && (observedLive?.fxUnavailableCount ?? 0) > 0);
  const heroNativeFallback = fxMissing
    ? selectedBook && selectedBook.nav.status !== "unknown"
      ? t("overview.drawer.native", { amount: hideAmounts ? "••••••" : `${selectedBook.nav.currency} ${selectedBook.nav.amount}` })
      : totals.nav !== null
        ? t("overview.drawer.native", { amount: hideAmounts ? "••••••" : `${data.reporting_currency} ${totals.nav}` })
        : null
    : null;

  const activeDayChange = selectedBook ? selectedBook.day_change : totals.day_change;
  const dayRatio = activeDayChange ? formatSignedPercent(activeDayChange.ratio) : null;
  const dayCurrency = selectedBook
    ? (selectedBook.day_change?.currency ?? data.reporting_currency)
    : data.reporting_currency;
  const dayAmountConverted = activeDayChange && activeDayChange.amount !== null
    ? convertOverviewAmount(
        activeDayChange.amount,
        dayCurrency,
        isUsdLike(dayCurrency) ? activeDayChange.amount : null,
        displayCurrency,
        usdRates,
      )
    : null;
  const dayAmount = dayAmountConverted !== null && dayAmountConverted.value !== null
    ? formatDisplaySignedMoney(dayAmountConverted.value, displayCurrency, language, 0)
    : null;
  const dayFxUnavailable = dayAmountConverted?.status === "unavailable" && activeDayChange !== null && activeDayChange.amount !== null;
  const dayNativeFallback = dayFxUnavailable && activeDayChange !== null && activeDayChange.amount !== null
    ? `${dayCurrency} ${activeDayChange.amount}`
    : null;
  const selectedBookNavStale = selectedBook && selectedBook.nav.status === "stale"
    ? t("overview.book.nav_stale", { age: formatAge(selectedBook.nav.age_seconds, language) ?? UNKNOWN })
    : null;

  const selectedBookPaths = selectedBook
    ? sparkPaths(
        selectedBook.sparkline_30d.points,
        selectedBook.sparkline_30d.gap_dates,
        selectedBook.sparkline_30d.dates_from,
        selectedBook.sparkline_30d.dates_to,
        720,
        190,
        8,
      )
    : [];

  const activeDrawdown = selectedBook ? selectedBook.drawdown : totals.drawdown;
  const drawdown = formatSignedPercent(activeDrawdown?.ratio ?? null);
  const drawdownLimit = formatSignedPercent(activeDrawdown?.limit_ratio ?? null, 0);
  const drawdownCells = meter(activeDrawdown?.ratio ?? null, activeDrawdown?.limit_ratio ?? null, METER_CELLS);
  const exposure = formatMultiple(totals.gross_exposure_ratio);
  const leveraged = formatMultiple(totals.leveraged_etf_exposure_ratio);
  const runs = totals.runs_today;
  const runsValue = readValue(runs);
  const runsText = runs.status === "known" ? t("overview.runs.progress", { done: runs.value.done ?? 0, expected: runs.value.expected ?? 0 })
    : runsValue && runsValue.done !== null ? t("overview.runs.partial", { done: runsValue.done, coverage: coverageText(runs.coverage) })
    : unknownText(runs, t);
  const drift = totals.config_drift;
  const tape = ribbon.state === "ready" ? ribbon.data.tape : null;
  // The tape is oldest first: Recent Signals shows the newest five, newest first.
  const signals = tape ? (readValue(tape) ?? []).slice(-5).reverse() : [];
  const coverageIncluded = usingObservedFallback ? observedLive.included : totals.coverage.included;
  const coverageTotal = usingObservedFallback
    ? observedLive.eligible
    : (totals.coverage.total ?? t("read.unknown_mark"));

  // An unread book proves nothing about what is running.
  const headline = data.book.status === "unknown" ? t("overview.headline.unread")
    : counts.running === 0
    ? counts.runtimeUnknown > 0
      ? t("overview.headline.unconfirmed", { unknown: counts.runtimeUnknown })
      : t("overview.headline.none")
    : counts.drifting === 0 && counts.configUnknown === 0
      ? t("overview.headline.steady", { running: counts.running })
      : counts.drifting === 0
        ? t("overview.headline.partial", { running: counts.running, steady: counts.steady, unknown: counts.configUnknown })
        : t("overview.headline", { running: counts.running, steady: counts.steady, drifting: counts.drifting });

  const returnItems: readonly { id: string; label: string; value: string | null }[] = [
    { id: "day", label: t("overview.returns.day"), value: formatSignedPercent(returns.day) },
    { id: "month30d", label: t("overview.returns.month30d"), value: formatSignedPercent(returns.month30d) },
    { id: "ytd", label: t("overview.returns.ytd"), value: formatSignedPercent(returns.ytd) },
    { id: "annualized", label: t("overview.returns.annualized"), value: formatSignedPercent(returns.annualized) },
  ];

  return (
    <section className="mrd-ov-page" aria-labelledby="mrd-page-title" data-page="overview">
      {/* Unified Hero: Total Assets + 日/月/年收益率 + Interactive Combined/Per-Account Curve right at the top */}
      <div className="mrd-card mrd-ov-hero-unified">
        <div className="mrd-ov-hero-top">
          <div className="mrd-ov-hero-title">
            <span className="mrd-label">{t("overview.eyebrow")}</span>
            <h1 id="mrd-page-title" className="mrd-serif mrd-ov-headline">{headline}</h1>
          </div>
          <div className="mrd-ov-hero-controls">
            <div className="mrd-ov-currency-group">
              <span className="mrd-seg" role="group" aria-label={t("overview.currency.label")}>
                {DISPLAY_CURRENCIES.map(code => (
                  <button
                    key={code}
                    type="button"
                    aria-pressed={displayCurrency === code}
                    onClick={() => {
                      setDisplayCurrency(code);
                      if (code !== "USD" && code !== "USDT" && !usdRates[code] && onRequestFxRefresh) {
                        onRequestFxRefresh();
                      }
                    }}
                  >
                    {code}
                  </button>
                ))}
              </span>
              <InfoTip label={t("overview.currency.fx_tip_label")} text={t("overview.currency.fx_tip")} />
            </div>
            <button
              type="button"
              className="mrd-chip mrd-ov-privacy-btn"
              aria-pressed={hideAmounts}
              onClick={() => setHideAmounts(prev => !prev)}
            >
              {hideAmounts ? t("overview.privacy.show") : t("overview.privacy.hide")}
            </button>
            <FreshnessChip state={{ kind: "read", data_status: data.freshness.data_status, age_seconds: data.freshness.age_seconds }} t={t} language={language} />
          </div>
        </div>

        {/* Scope switcher: combined portfolio by default, optional per-account drilldown */}
        {book.length > 0 ? (
          <div className="mrd-ov-scope-bar" role="group" aria-label={t("overview.scope.label")}>
            <button
              type="button"
              className="mrd-ov-scope-pill"
              aria-pressed={selectedBook === null}
              onClick={() => setScopeTargetId(null)}
            >
              {t("overview.scope.all")}
            </button>
            {book.map(row => (
              <button
                key={row.target_id}
                type="button"
                className="mrd-ov-scope-pill"
                aria-pressed={selectedBook?.target_id === row.target_id}
                onClick={() => setScopeTargetId(row.target_id)}
              >
                {scopeAccountLabel(row)}
              </button>
            ))}
          </div>
        ) : null}

        {/* Main Asset Figure + 日 / 月 / 今年 / 年化 Return Strip */}
        <div className="mrd-ov-hero-metrics">
          <div className="mrd-ov-hero-navcol">
            <span className="mrd-label mrd-ov-nav-label">
              {selectedBook
                ? scopeAccountLabel(selectedBook)
                : t("overview.nav.label", { accounts: coverageIncluded, total: coverageTotal })}
            </span>
            <div className="mrd-ov-navrow">
              <NavFigure text={heroNavText} masked={hideAmounts} />
              <span className="mrd-ov-range">{selectedBook ? "30D" : (equity?.range ?? t("read.unknown_mark"))}</span>
            </div>
            <p className="mrd-ov-day" data-sign={dayRatio === null ? "unknown" : hideAmounts ? "flat" : signOfPercent(dayRatio)}>
              {dayRatio === null
                ? t("overview.day.unknown")
                : hideAmounts
                  ? "•••"
                  : dayAmount !== null
                    ? t("overview.day_change", { ratio: dayRatio, amount: dayAmount })
                    : dayNativeFallback !== null
                      ? t("overview.day_change", { ratio: dayRatio, amount: dayNativeFallback })
                      : dayRatio}
            </p>
            {selectedBookNavStale ? (
              <p className="mrd-ov-coverage" data-read="stale" role="status">
                {selectedBookNavStale}
              </p>
            ) : null}
            {fxMissing || (!fxMissing && dayFxUnavailable) ? (
              <p className="mrd-ov-coverage" role="status">
                {t("overview.currency.unavailable", { currency: displayCurrency })}
                {heroNativeFallback ? ` · ${heroNativeFallback}` : ""}
              </p>
            ) : null}
            {!selectedBook && (totals.status !== "complete" || usingObservedFallback) ? (
              <p className="mrd-ov-coverage" data-read={usingObservedFallback && observedLive.hasStale ? "stale" : undefined} role="status">
                {t("states.partial_detail", { included: coverageIncluded, total: coverageTotal })}
                {usingObservedFallback && observedLive.hasStale ? ` · ${t("read.stale", { age: UNKNOWN })}` : ""}
              </p>
            ) : null}
          </div>

          <div className="mrd-ov-returns-wrap">
            <div className="mrd-ov-returns-head">
              <span className="mrd-label">{t("overview.returns.tip_label")}</span>
              <InfoTip label={t("overview.returns.tip_label")} text={t("overview.returns.tip")} />
            </div>
            <div className="mrd-ov-returns-grid">
              {returnItems.map(item => (
                <div key={item.id} className="mrd-ov-return-cell">
                  <span className="mrd-ov-return-label">{item.label}</span>
                  <strong className="mrd-ov-return-val" data-sign={item.value === null ? "unknown" : hideAmounts ? "flat" : signOfPercent(item.value)}>
                    {item.value === null ? UNKNOWN : hideAmounts ? "•••" : item.value}
                  </strong>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Integrated Curve directly inside the top Hero */}
        <div className="mrd-ov-hero-chart">
          <div className="mrd-ov-curve-head">
            <span className="mrd-label">
              {selectedBook
                ? t("overview.curve.account_title", { account: `${selectedBook.platform_label} · ${selectedBook.account_ref}` })
                : t("overview.curve.title", { range: equity?.range ?? t("read.unknown_mark") })}
            </span>
            <div className="mrd-ov-curve-right">
              <span className="mrd-ov-legend">
                <span className="mrd-ov-key" data-key="portfolio">{t("overview.curve.portfolio")}</span>
                {!selectedBook ? <span className="mrd-ov-key" data-key="none">{t("overview.curve.no_benchmark")}</span> : null}
              </span>
              <a className="mrd-ov-bench-link" href="#/desk/performance">
                {t("overview.curve.compare_benchmarks")}
              </a>
            </div>
          </div>

          {selectedBook ? (
            selectedBookPaths.length > 0 ? (
              <svg
                className="mrd-ov-curve"
                viewBox="0 0 720 190"
                preserveAspectRatio="none"
                role="img"
                aria-label={t("overview.book.spark", { target: selectedBook.target_id })}
              >
                {selectedBookPaths.map((path, index) => (
                  <path key={index} className="mrd-ov-curve-line" d={path} />
                ))}
              </svg>
            ) : (
              <p className="mrd-ov-note">{t("overview.curve.account_empty")}</p>
            )
          ) : data.equity_curve.status === "unknown" ? (
            <p className="mrd-ov-note" role="status" data-read="unknown">
              {t("overview.curve.unknown", { reason: t(n1ReasonKey(data.equity_curve.reason)) })}
            </p>
          ) : curve === null ? (
            <p className="mrd-ov-note">{t("overview.curve.empty")}</p>
          ) : (
            <svg
              className="mrd-ov-curve"
              viewBox="0 0 720 200"
              preserveAspectRatio="none"
              role="img"
              aria-label={t("overview.curve.aria", {
                start: equity?.history_starts ?? UNKNOWN,
                low: hideAmounts ? "•••" : curve.min.toFixed(1),
                high: hideAmounts ? "•••" : curve.max.toFixed(1),
              })}
            >
              {curve.drawdownPath ? <path className="mrd-ov-curve-dd" d={curve.drawdownPath} /> : null}
              <path className="mrd-ov-curve-area" d={curve.areaPath ?? ""} />
              {curve.benchmarkPath ? <path className="mrd-ov-curve-bench" d={curve.benchmarkPath} /> : null}
              <path className="mrd-ov-curve-line" d={curve.portfolioPath} />
            </svg>
          )}

          <div className="mrd-ov-hero-foot">
            {!selectedBook && equity ? (
              <p className="mrd-ov-note">
                {t("overview.curve.basis", {
                  start: equity.history_starts ?? UNKNOWN,
                  basis: t(`overview.basis.${equity.return_basis}` as DeskKey),
                })}
              </p>
            ) : selectedBook ? (
              <button type="button" className="mrd-ov-detail-btn" onClick={() => setDrawerTargetId(selectedBook.target_id)}>
                {t("overview.book.open_detail")}
              </button>
            ) : <span />}
            <span className="mrd-ov-snapshot">
              {data.snapshot_at ? `${data.snapshot_at.slice(11, 16)} UTC · ` : ""}
              {t("overview.account_ref_note")}
            </span>
          </div>
        </div>
      </div>

      {stale ? <StalePartialBanner t={t} language={language} ageSeconds={data.freshness.age_seconds} /> : null}
      {data.needs_you.status === "unknown" ? (
        <section className="mrd-card" style={P.column} role="status" data-read="unknown">
          <span className="mrd-label">{t("overview.needs.title")}</span>
          <p style={P.muted}>{t("overview.needs.unavailable", { reason: t(n1ReasonKey(data.needs_you.reason)) })}</p>
        </section>
      ) : needs.length === 0 && (stale || data.needs_you.status !== "known") ? (
        <section className="mrd-card" style={P.column} role="status" data-read={data.needs_you.status}>
          <span className="mrd-label">{t("overview.needs.title")}</span>
          <p style={P.muted}>{t(data.needs_you.status === "partial" ? "overview.needs.partial" : "overview.needs.unknown")}</p>
        </section>
      ) : needs.length === 0 ? (
        <EmptyState t={t} title={t("overview.needs.empty")} />
      ) : (
        <>
          <NeedsYouCard items={needs} t={t} />
          {data.needs_you.status === "partial" ? <p className="mrd-ov-note" role="status">{t("overview.needs.partial")}</p> : null}
        </>
      )}

      {/* Clean Account Cards: click any card for the native slide-over detail sheet */}
      <section className="mrd-ov-books" aria-labelledby="mrd-ov-books-title">
        <div className="mrd-ov-section-head">
          <h2 id="mrd-ov-books-title" className="mrd-label">{t("overview.book.title")}</h2>
          <InfoTip label={t("overview.book.tip_label")} text={t("overview.book.tip")} />
        </div>
        {data.book.status === "unknown" ? (
          <p className="mrd-ov-note" role="status" data-read="unknown">{t("overview.book.unknown", { reason: t(n1ReasonKey(data.book.reason)) })}</p>
        ) : book.length === 0 ? <p className="mrd-ov-note">{t("overview.book.empty")}</p> : (
          <div className="mrd-ov-book-grid">
            {book.map(row => (
              <BookCard
                key={row.target_id}
                row={row}
                displayCurrency={displayCurrency}
                usdRates={usdRates}
                hideAmounts={hideAmounts}
                selected={selectedBook?.target_id === row.target_id}
                t={t}
                language={language}
                onOpenDetail={item => setDrawerTargetId(item.target_id)}
              />
            ))}
          </div>
        )}
        {data.book.status === "partial" ? <p className="mrd-ov-note" role="status">{t("n1.partial", { coverage: coverageText(data.book.coverage) })}</p> : null}
      </section>

      {/* Live Risk Envelope driven strictly by observed backend N1 drawdown and exposure readbacks */}
      <div className="mrd-card mrd-ov-risk">
        <div className="mrd-ov-section-head">
          <span className="mrd-label">{t("overview.risk.title")}</span>
          <InfoTip label={t("overview.risk.title")} text={t("overview.tier.tip")} />
        </div>
        <div className="mrd-ov-risk-row">
          <div className="mrd-ov-risk-item">
            <span className="mrd-ov-risk-name">{t("overview.risk.drawdown")}</span>
            <Meter filled={drawdownCells.filled} tone={drawdownCells.tone}
              label={t("overview.risk.meter", { value: hideAmounts && drawdown !== null ? "•••" : (drawdown ?? UNKNOWN), limit: drawdownLimit ?? UNKNOWN })} />
            <span className="mrd-ov-risk-value" data-tone={drawdownCells.tone}>
              {drawdown === null ? UNKNOWN : hideAmounts ? "•••" : drawdown}
              <span className="mrd-ov-risk-limit">{drawdownLimit ? t("overview.risk.limit", { limit: drawdownLimit }) : t("read.unknown")}</span>
            </span>
          </div>
          <div className="mrd-ov-risk-item">
            <span className="mrd-ov-risk-name">{t("overview.risk.exposure")}</span>
            <span className="mrd-ov-risk-value" data-tone={exposure === null ? "unknown" : "ok"}>{exposure ?? UNKNOWN}</span>
          </div>
          <div className="mrd-ov-risk-item">
            <span className="mrd-ov-risk-name">{t("overview.risk.leveraged")}</span>
            <span className="mrd-ov-risk-value" data-tone={leveraged === null ? "unknown" : "ok"}>{leveraged ?? UNKNOWN}</span>
          </div>
          <div className="mrd-ov-risk-item">
            <span className="mrd-ov-risk-name">{t("overview.runs.title")}</span>
            <span className="mrd-ov-risk-value" data-read={runs.status}>{runsText}</span>
            {runsValue ? <span className="mrd-ov-risk-limit">{t("overview.runs.source_day", { date: runsValue.source_business_date, timezone: runsValue.source_timezone })}</span> : null}
          </div>
          {drift.status === "known" && (drift.value.count ?? 0) > 0 ? (
            <div className="mrd-ov-risk-item">
              <span className="mrd-ov-risk-name">{t("overview.risk.drift")}</span>
              <span className="mrd-ov-risk-value" data-tone="warn">{t("config.drift", { count: drift.value.count ?? 0 })}</span>
            </div>
          ) : drift.status !== "known" ? (
            <div className="mrd-ov-risk-item" data-read={drift.status}>
              <span className="mrd-ov-risk-name">{t("overview.risk.drift")}</span>
              <span className="mrd-ov-risk-value" data-tone="unknown">{drift.status === "unknown" ? unknownText(drift, t) : t("read.unknown_mark")}</span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="mrd-card mrd-ov-side">
        <div className="mrd-ov-runs">
          <span className="mrd-label">{t("overview.runs.title")}</span>
          {runsValue?.pending == null ? <p className="mrd-ov-note" data-read={runs.status}>{t("overview.runs.pending_unknown")}</p>
            : runsValue.pending.length === 0 ? <p className="mrd-ov-note">{t("overview.runs.none_pending")}</p> : (
            <ul className="mrd-ov-pending">
              {runsValue.pending.map(item => (
                <li key={`${item.target_id}-${item.due_at}`}>
                  {t("overview.runs.pending", { target: item.target_id, time: `${item.due_at.slice(11, 16)} UTC` })}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="mrd-ov-signals">
          <span className="mrd-label">{t("overview.signals.title")}</span>
          {ribbon.state === "loading" ? <p className="mrd-ov-note" aria-busy="true" data-read="loading">{t("overview.signals.loading")}</p>
            : ribbon.state === "failed" ? <p className="mrd-ov-note">{t("states.error")}</p>
            : tape?.status === "unknown" ? <p className="mrd-ov-note" data-read="unknown">{unknownText(tape, t)}</p>
            : signals.length === 0 && tape?.status === "partial" ? <p className="mrd-ov-note" role="status">{t("n1.partial", { coverage: coverageText(tape.coverage) })}</p>
            : signals.length === 0 ? <p className="mrd-ov-note">{t("overview.signals.empty")}</p>
            : (
              <>
                <ul className="mrd-ov-signal-rows">
                  {signals.map(entry => (
                    <li key={entry.id} className="mrd-ov-signal-row" data-state={entry.state} data-outcome={entry.outcome ?? ""}>
                      <span className="mrd-ov-signal-time">{entry.at.slice(11, 16)}</span>
                      <span className="mrd-ov-signal-label">{entry.label}</span>
                      <span className="mrd-ov-signal-state">{t(tapeStateKey(entry) as DeskKey)}</span>
                    </li>
                  ))}
                </ul>
                {/* A populated list keeps its qualification: a subset or old read is not the whole day. */}
                {tape?.status === "partial" ? <p className="mrd-ov-note" role="status" data-read="partial">{t("n1.partial", { coverage: coverageText(tape.coverage) })}</p>
                  : tape?.status === "stale" ? <p className="mrd-ov-note" role="status" data-read="stale">{t("read.stale", { age: formatAge(tape.age_seconds, language) ?? "\u2014" })}</p>
                  : null}
              </>
            )}
        </div>
      </div>

      {source === "mock" ? <p style={narrow ? P.muted : P.mono}>{t("mock.title")}</p> : null}

      <AccountDetailDrawer
        row={drawerRow}
        displayCurrency={displayCurrency}
        usdRates={usdRates}
        hideAmounts={hideAmounts}
        t={t}
        language={language}
        onClose={() => setDrawerTargetId(null)}
      />
    </section>
  );
}
