/**
 * Native modal slide-over detail sheet for an account card, following Modern Web Guidance:
 * - Uses `<dialog closedby="any" aria-labelledby=...>` opened via `showModal()`.
 * - Includes the mandatory Safari fallback when `closedBy` is not supported on HTMLDialogElement.
 * - Always renders a visible Close button and syncs React state on native `close` events.
 */
import { useEffect, useId, useRef } from "react";
import type { Language } from "../../lib/prefs";
import type { N1BookRow } from "../contract/n1";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { formatAge } from "../format.ts";
import { formatSignedPercent } from "../overview/model.ts";
import { convertOverviewAmount, formatDisplayMoney, type DisplayCurrency } from "../overview/fx.ts";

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

    // Mandatory fallback for browsers without native `<dialog closedby="any">` support (e.g. Safari).
    let handleBackdropClick: ((event: MouseEvent) => void) | null = null;
    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      handleBackdropClick = (event: MouseEvent) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height
          && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
        if (!inside) dialog.close();
      };
      dialog.addEventListener("click", handleBackdropClick);
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      if (handleBackdropClick) dialog.removeEventListener("click", handleBackdropClick);
    };
  }, [onClose]);

  const dialogAttrs = { closedby: "any" } as Record<string, string>;
  const navKnown = row && row.nav.status !== "unknown" ? row.nav : null;
  const converted = navKnown
    ? convertOverviewAmount(navKnown.amount, navKnown.currency, navKnown.usd, displayCurrency, usdRates)
    : null;
  const displayNav = hideAmounts
    ? "••••••"
    : converted?.value
      ? formatDisplayMoney(converted.value, displayCurrency, language)
      : navKnown
        ? `${navKnown.currency} ${navKnown.amount}`
        : "—";
  const nativeNav = !hideAmounts && navKnown && navKnown.currency !== displayCurrency
    ? `${navKnown.currency} ${navKnown.amount}`
    : null;
  const dayPct = row?.day_change ? formatSignedPercent(row.day_change.ratio) : null;
  const ddPct = row ? formatSignedPercent(row.drawdown.ratio) : null;
  const ddLimit = row ? formatSignedPercent(row.drawdown.limit_ratio, 0) : null;
  const strategy = row && row.strategy.status === "known" ? row.strategy.value.label : t("read.unknown");
  const navAge = row && row.nav.status === "stale" ? formatAge(row.nav.age_seconds, language) : null;

  return (
    <dialog ref={ref} className="mrd-drawer" aria-labelledby={titleId} {...dialogAttrs}>
      {row ? (
        <div className="mrd-drawer-inner">
          <header className="mrd-drawer-head">
            <div>
              <h2 id={titleId} className="mrd-drawer-title">{row.platform_label}</h2>
              <p className="mrd-drawer-sub">{row.account_ref} · {row.target_id}</p>
            </div>
            <button type="button" className="mrd-chip" onClick={() => ref.current?.close()}>
              {t("overview.drawer.close")}
            </button>
          </header>

          <div className="mrd-drawer-summary">
            <span className="mrd-label">{t("overview.drawer.nav", { currency: displayCurrency })}</span>
            <strong className="mrd-drawer-nav">{displayNav ?? "—"}</strong>
            {nativeNav ? <span className="mrd-drawer-native">{t("overview.drawer.native", { amount: nativeNav })}</span> : null}
            {navAge ? <span className="mrd-drawer-stale">{t("overview.book.nav_stale", { age: navAge })}</span> : null}
          </div>

          <dl className="mrd-drawer-list">
            <div>
              <dt>{t("overview.drawer.strategy")}</dt>
              <dd>{strategy}</dd>
            </div>
            <div>
              <dt>{t("overview.drawer.day_change")}</dt>
              <dd>{hideAmounts ? "•••" : (dayPct ?? "—")}</dd>
            </div>
            <div>
              <dt>{t("overview.risk.drawdown")}</dt>
              <dd>{ddPct ?? "—"} / {ddLimit ?? "—"}</dd>
            </div>
            <div>
              <dt>{t("overview.drawer.config")}</dt>
              <dd>{t(`config.${row.config.state}` as DeskKey, { count: row.config.drift_count.status === "known" ? row.config.drift_count.value : t("read.unknown_mark") })}</dd>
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
