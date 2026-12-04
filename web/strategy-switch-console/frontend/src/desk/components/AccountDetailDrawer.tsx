/**
 * Native modal slide-over detail sheet for an account card, following Modern Web Guidance:
 * - Uses `<dialog closedby="closerequest" aria-labelledby=...>` opened via `showModal()`.
 * - Dismisses on Escape natively and on explicit backdrop clicks outside the sheet bounds
 *   (consistent across Chromium, Firefox, and Safari without closing on clicks inside the sheet).
 * - Always renders a visible Close button and syncs React state on native `close` events.
 */
import { useEffect, useId, useRef } from "react";
import type { Language } from "../../lib/prefs";
import type { N1BookRow } from "../contract/n1";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { formatAge } from "../format.ts";
import { formatSignedPercent } from "../overview/model.ts";
import { convertOverviewAmount, formatDisplayMoney, type DisplayCurrency } from "../overview/fx.ts";
import { bookGroup } from "../overview/BookGrid.tsx";

export interface AccountDetailDrawerProps {
  row: N1BookRow | null;
  displayCurrency: DisplayCurrency;
  usdRates: Readonly<Record<string, string>>;
  hideAmounts: boolean;
  t: DeskTranslate;
  language: Language;
  onClose: () => void;
}

export function AccountDetailDrawer({
  row,
  displayCurrency,
  usdRates,
  hideAmounts,
  t,
  language,
  onClose,
}: AccountDetailDrawerProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (row) {
      if (!dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [row]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const handleClose = () => onClose();
    dialog.addEventListener("close", handleClose);

    // Explicit backdrop dismissal across all browsers (including Safari without `closedBy` support):
    // closes only when the click lands on the dialog backdrop outside the sheet box.
    const handleBackdropClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height
        && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
      if (!inside) dialog.close();
    };
    dialog.addEventListener("click", handleBackdropClick);

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("click", handleBackdropClick);
    };
  }, [onClose]);

  const dialogAttrs = { closedby: "closerequest" } as Record<string, string>;
  const navKnown = row && row.nav.status !== "unknown" ? row.nav : null;
  const converted = navKnown
    ? convertOverviewAmount(navKnown.amount, navKnown.currency, navKnown.usd, displayCurrency, usdRates)
    : null;
  const convertedAvailable = converted !== null && converted.value !== null;
  const fxUnavailable = navKnown !== null && converted?.status === "unavailable";
  // Privacy mode masks only known converted figures; unknown or FX-unavailable figures stay explicit.
  const displayNav = !convertedAvailable
    ? "—"
    : hideAmounts
      ? "••••••"
      : formatDisplayMoney(converted.value, displayCurrency, language);
  const nativeNav = navKnown && (navKnown.currency !== displayCurrency || fxUnavailable)
    ? (hideAmounts ? "••••••" : `${navKnown.currency} ${navKnown.amount}`)
    : null;
  const dayPct = row?.day_change ? formatSignedPercent(row.day_change.ratio) : null;
  const ddPct = row ? formatSignedPercent(row.drawdown.ratio) : null;
  const ddLimit = row ? formatSignedPercent(row.drawdown.limit_ratio, 0) : null;
  const strategy = row && row.strategy.status === "known" ? row.strategy.value.label : t("read.unknown");
  const navAge = row && row.nav.status === "stale" ? formatAge(row.nav.age_seconds, language) : null;
  const observedAt = navKnown?.observed_at ?? null;
  const snapshotTag = observedAt ? t("overview.drawer.snapshot", { time: observedAt.slice(11, 16) }) : t("overview.drawer.snapshot_unknown");
  const observeOnly = row ? bookGroup(row) === "observe" : false;
  const scheduler = String(row?.scheduler_state ?? "").toLowerCase();
  const receiptTag = scheduler === "paused" ? t("overview.drawer.receipt_paused")
    : scheduler && scheduler !== "enabled" ? t("overview.drawer.receipt_snapshot") : null;
  const pausedTag = scheduler === "paused" ? t("overview.book.tag.paused") : t("overview.book.tag.observe");
  const modeText = row?.mode.status === "known" ? t(`mode.${row.mode.value}` as DeskKey) : t("read.unknown");
  const fxRate = displayCurrency === "USD" ? "1.00" : usdRates[displayCurrency];

  return (
    <dialog ref={ref} className="mrd-drawer" aria-labelledby={titleId} {...dialogAttrs}>
      {row ? (
        <div className="mrd-drawer-inner">
          <header className="mrd-drawer-head">
            <div>
              <h2 id={titleId} className="mrd-drawer-title">{row.platform_label}</h2>
              <p className="mrd-drawer-sub">{row.account_ref} · {row.target_id}</p>
              <div className="mrd-drawer-tags">
                {observeOnly || receiptTag ? <span className="mrd-drawer-state" data-tone="observe" data-drawer-state={scheduler === "paused" ? "paused" : "snapshot_only"}>{pausedTag}</span> : null}
                <span className="mrd-drawer-state" data-tone="neutral" data-drawer-snapshot>{snapshotTag}</span>
                {receiptTag ? <span className="mrd-drawer-state" data-tone="neutral">{receiptTag}</span> : null}
              </div>
            </div>
            <button type="button" className="mrd-chip mrd-drawer-close" onClick={() => ref.current?.close()}>
              {t("overview.drawer.close")}
            </button>
          </header>

          <div className="mrd-drawer-summary">
            <span className="mrd-label">{t("overview.drawer.nav", { currency: displayCurrency })}</span>
            <strong className="mrd-drawer-nav">{displayNav ?? "—"}</strong>
            {fxUnavailable ? <span className="mrd-drawer-stale" role="status">{t("overview.currency.unavailable", { currency: displayCurrency })}</span> : null}
            {nativeNav ? <span className="mrd-drawer-native">{t("overview.drawer.native", { amount: nativeNav })}</span> : null}
            {navAge ? <span className="mrd-drawer-stale">{t("overview.book.nav_stale", { age: navAge })}</span> : null}
          </div>

          <dl className="mrd-drawer-list mrd-drawer-table" data-drawer-table="aligned">
            <div>
              <dt>{t("overview.drawer.strategy")}</dt>
              <dd>{strategy}</dd>
            </div>
            <div>
              <dt>{t("overview.drawer.day_change")}</dt>
              <dd>{dayPct === null ? "—" : hideAmounts ? "•••" : dayPct}</dd>
            </div>
            <div>
              <dt>{t("overview.risk.drawdown")}</dt>
              <dd>{ddPct === null ? "—" : hideAmounts ? "•••" : ddPct} / {ddLimit ?? "—"}</dd>
            </div>
            <div>
              <dt>{t("overview.drawer.config")}</dt>
              <dd>{t(`config.${row.config.state}` as DeskKey, { count: row.config.drift_count.status === "known" ? row.config.drift_count.value : t("read.unknown_mark") })}</dd>
            </div>
            <div>
              <dt>{t("overview.drawer.mode")}</dt>
              <dd>{modeText}</dd>
            </div>
            <div>
              <dt>{t("overview.drawer.fx")}</dt>
              <dd>{fxRate ? `${displayCurrency} ${fxRate}` : t("overview.currency.unavailable", { currency: displayCurrency })}</dd>
            </div>
            <div>
              <dt>{t("overview.drawer.snapshot_label")}</dt>
              <dd>{observedAt ? `${observedAt.slice(0, 10)} ${observedAt.slice(11, 16)} UTC` : t("read.unknown")}</dd>
            </div>
          </dl>

          <footer className="mrd-drawer-actions">
            <a className="mrd-chip" href={`#/desk/accounts?tab=brokers&target=${encodeURIComponent(row.target_id)}`}>
              {t("overview.drawer.open_accounts")}
            </a>
            <a className="mrd-chip" href="#/desk/accounts?tab=credentials">
              {t("overview.drawer.open_credentials")}
            </a>
            <a className="mrd-chip" href={`#/desk/switch?target=${encodeURIComponent(row.target_id)}`}>
              {t("overview.drawer.open_strategy")}
            </a>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
