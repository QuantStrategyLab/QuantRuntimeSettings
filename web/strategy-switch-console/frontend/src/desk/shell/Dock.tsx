import type { DeskTranslate } from "../i18n/index.ts";
import { DESK_PAGES, deskHash, type DeskPage } from "../router.ts";
import { Icon } from "./icons";

interface DockProps {
  page: DeskPage;
  t: DeskTranslate;
  alertCount?: number | null;
  alertUnknown?: boolean;
  locked?: boolean;
  onNavigate?: (page: DeskPage) => void;
}

/** Kept for tests that imported the old frame; the single-page desk renders no dock. */
export function Dock({ page, t, alertCount = null, alertUnknown = false, locked = false, onNavigate }: DockProps) {
  return (
    <nav className={locked ? "mrd-dock mrd-dock-locked" : "mrd-dock"} aria-label={t("shell.nav_label")}>
      {DESK_PAGES.map(id => locked ? (
        <span key={id} className="mrd-dock-item" aria-disabled="true" title={t("access.nav_locked")}>
          <Icon name={id} /><span>{t("nav.home")}</span>
        </span>
      ) : (
        <a key={id} href={deskHash(id)} className="mrd-dock-item" aria-current={id === page ? "page" : undefined}
          onClick={event => { event.preventDefault(); onNavigate?.(id); }}>
          <Icon name={id} /><span>{t("nav.home")}</span>
          {alertUnknown ? <em className="mrd-badge" data-unknown="true" aria-label={t("nav.alert_badge_unknown")}>?</em>
            : alertCount !== null && alertCount > 0 ? <em className="mrd-badge" aria-label={t("nav.alert_badge", { count: alertCount })}>{alertCount > 99 ? "99+" : alertCount}</em> : null}
        </a>
      ))}
    </nav>
  );
}
