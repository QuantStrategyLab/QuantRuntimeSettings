import type { Language } from "../../lib/prefs";
import type { N1BookRow } from "../contract/n1";
import { coverageText, n1ReasonKey, readValue } from "../api/n1.ts";
import { formatAge } from "../format.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { convertOverviewAmount, formatDisplayMoney, type DisplayCurrency } from "./fx.ts";
import { formatSignedPercent, meter, sparkPaths, type Tone } from "./model.ts";
import { tapeStateKey } from "../logs/model.ts";
import { getPlatformDescriptor, PLATFORM_DESCRIPTORS, platformShortCode } from "../../../../platform_adapters.js";

const UNKNOWN = "—";
const METER_CELLS = 10;

function signOfPercent(text: string | null): "up" | "down" | "flat" | "unknown" {
  if (text === null) return "unknown";
  if (text.startsWith("+")) return "up";
  if (text.startsWith("\u2212")) return "down";
  return "flat";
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

function configText(config: N1BookRow["config"], t: DeskTranslate): string {
  const count = config.drift_count.status === "known" ? config.drift_count.value : t("read.unknown_mark");
  return t(`config.${config.state}` as DeskKey, { count });
}

/** Broker and account labels are shown once when they are the same words (e.g. Binance · Binance). */
export function accountLabels(row: Pick<N1BookRow, "platform_label" | "account_ref">): { broker: string; account: string | null } {
  const broker = row.platform_label.trim();
  const account = row.account_ref.trim();
  if (!account || account.toLowerCase() === broker.toLowerCase()) return { broker, account: null };
  if (account.toLowerCase().startsWith(broker.toLowerCase())) return { broker, account };
  return { broker, account };
}

export function scopeAccountLabel(row: Pick<N1BookRow, "platform_label" | "account_ref">): string {
  const labels = accountLabels(row);
  return labels.account ? `${labels.broker} · ${labels.account}` : labels.broker;
}

export type BookGroup = "trading" | "observe";

/** Explicit N1 evidence of observe-only or paused. Unknown values are never guessed into this group. */
export function bookGroup(row: N1BookRow): BookGroup {
  if (row.observation_role === "paused" || row.observation_role === "snapshot_only" || row.observation_role === "archived") return "observe";
  if (row.runtime_enabled === false) return "observe";
  const scheduler = String(row.scheduler_state ?? "").toLowerCase();
  if (scheduler === "paused" || scheduler === "not_applicable" || scheduler === "missing") return "observe";
  const extra = row as N1BookRow & { management_state?: string | null; observation_state?: string | null };
  const state = String(extra.management_state ?? extra.observation_state ?? "").toLowerCase();
  if (state === "snapshot_only" || state === "observe_only" || state === "paused" || state === "display_only") return "observe";
  return "trading";
}

/**
 * A row whose availability evidence was actually read and is unreadable stays in Trading
 * and is tagged unknown. Optional N1 fields that are absent (undefined) mean the source
 * did not project availability at all: that is not an unknown state, so no tag is shown.
 */
export function stateUnknown(row: N1BookRow): boolean {
  const projected = row.runtime_enabled !== undefined || row.scheduler_state !== undefined;
  if (!projected) return false;
  if (row.runtime_enabled === null) return true;
  if (row.scheduler_state === null) return true;
  const scheduler = String(row.scheduler_state ?? "").toLowerCase();
  return scheduler === "unknown" || scheduler === "mixed" || row.runtime.status === "unknown";
}

export function BookCard({ row, displayCurrency, usdRates, hideAmounts, selected, t, language, onOpenDetail }: {
  row: N1BookRow;
  displayCurrency: DisplayCurrency;
  usdRates: Readonly<Record<string, string>>;
  hideAmounts: boolean;
  selected: boolean;
  t: DeskTranslate;
  language: Language;
  onOpenDetail: (row: N1BookRow) => void;
}) {
  const group = bookGroup(row);
  const navKnown = row.nav.status === "unknown" ? null : row.nav;
  const converted = navKnown
    ? convertOverviewAmount(navKnown.amount, navKnown.currency, navKnown.usd, displayCurrency, usdRates)
    : null;
  const convertedAvailable = converted !== null && converted.value !== null;
  const cardFxUnavailable = navKnown !== null && converted?.status === "unavailable";
  const nav = !convertedAvailable
    ? null
    : hideAmounts
      ? "••••••"
      : formatDisplayMoney(converted.value, displayCurrency, language, 0);
  const nativeFallback = cardFxUnavailable && navKnown
    ? t("overview.drawer.native", { amount: hideAmounts ? "••••••" : `${navKnown.currency} ${navKnown.amount}` })
    : null;
  const navStale = row.nav.status === "stale"
    ? t("overview.book.nav_stale", { age: formatAge(row.nav.age_seconds, language) ?? "\u2014" }) : null;
  const day = row.day_change ? formatSignedPercent(row.day_change.ratio) : null;
  const drawdown = formatSignedPercent(row.drawdown.ratio);
  const limit = formatSignedPercent(row.drawdown.limit_ratio, 0);
  const cells = meter(row.drawdown.ratio, row.drawdown.limit_ratio, METER_CELLS);
  const paths = sparkPaths(
    row.sparkline_30d.points, row.sparkline_30d.gap_dates, row.sparkline_30d.dates_from, row.sparkline_30d.dates_to, 120, 32,
  );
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
  const labels = accountLabels(row);
  const paused = String(row.scheduler_state ?? "").toLowerCase() === "paused";
  const tag = group === "observe"
    ? t(paused ? "overview.book.tag.paused" : "overview.book.tag.observe")
    : stateUnknown(row) ? t("overview.book.tag.unknown") : null;
  return (
    <article
      className="mrd-ov-book"
      data-config={row.config.state}
      data-drawdown={row.drawdown.state}
      data-selected={selected ? "true" : "false"}
      data-observe-only={group === "observe" ? "true" : "false"}
    >
      <header>
        <div className="mrd-ov-book-id">
          <span className="mrd-ov-monogram" data-broker={brokerBadge(row.platform_label).tone} aria-hidden="true">{brokerBadge(row.platform_label).code}</span>
          <div className="mrd-ov-book-title">
            <span className="mrd-ov-platform">{labels.broker}</span>
            {labels.account ? <span className="mrd-ov-account">{labels.account}</span> : null}
          </div>
        </div>
        <button
          type="button"
          className="mrd-ov-detail-btn"
          aria-label={`${labels.broker} ${labels.account ?? ""} ${t("overview.book.open_detail")}`.trim()}
          onClick={() => onOpenDetail(row)}
        >
          {t("overview.book.open_detail")}
        </button>
      </header>
      {tag ? <span className="mrd-ov-book-tag" data-tone={group === "observe" ? "observe" : "unknown"}>{tag}</span> : null}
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
      {group === "trading" ? <p className="mrd-ov-book-meta" data-read={row.last_run.status}>{run}</p> : null}
    </article>
  );
}

export function BookGrid({ book, displayCurrency, usdRates, hideAmounts, selectedTargetId, t, language, onOpenDetail }: {
  book: readonly N1BookRow[];
  displayCurrency: DisplayCurrency;
  usdRates: Readonly<Record<string, string>>;
  hideAmounts: boolean;
  selectedTargetId: string | null;
  t: DeskTranslate;
  language: Language;
  onOpenDetail: (row: N1BookRow) => void;
}) {
  const trading = book.filter(row => bookGroup(row) === "trading");
  const observe = book.filter(row => bookGroup(row) === "observe");
  const renderGroup = (rows: readonly N1BookRow[], group: BookGroup) => rows.length > 0 ? (
    <section className="mrd-ov-book-group" data-book-group={group} aria-label={t(group === "trading" ? "overview.book.group.trading" : "overview.book.group.observe")}>
      <h3 className="mrd-label mrd-ov-group-head">{t(group === "trading" ? "overview.book.group.trading" : "overview.book.group.observe")}</h3>
      <div className="mrd-ov-book-grid">
        {rows.map(row => (
          <BookCard key={row.target_id} row={row} displayCurrency={displayCurrency} usdRates={usdRates}
            hideAmounts={hideAmounts} selected={selectedTargetId === row.target_id} t={t} language={language} onOpenDetail={onOpenDetail} />
        ))}
      </div>
    </section>
  ) : null;
  return (
    <>
      {renderGroup(trading, "trading")}
      {renderGroup(observe, "observe")}
    </>
  );
}

export function brokerBadge(platform: string | null | undefined): { code: string; tone: string } {
  const trimmed = String(platform ?? "").trim();
  const direct = getPlatformDescriptor(trimmed);
  if (direct) return { code: direct.shortCode, tone: direct.id };
  const p = trimmed.toLowerCase();
  const matched = Object.values(PLATFORM_DESCRIPTORS).find(adapter =>
    p.includes(adapter.id)
    || p.includes(adapter.label.toLowerCase())
    || (adapter.id === "ibkr" && p.includes("interactive brokers")));
  if (matched) return { code: matched.shortCode, tone: matched.id };
  return { code: platformShortCode(trimmed), tone: "other" };
}
