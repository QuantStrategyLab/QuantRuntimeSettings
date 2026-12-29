import type { MockScenario } from "../api/mock.ts";
import type { DeskTranslate } from "../i18n/index.ts";

/** Says under the bar that figures on the page are samples, not the owner's accounts. */
export function MockBanner({ t, scenario, partial, exitHref }: { t: DeskTranslate; scenario: MockScenario; partial: boolean; exitHref: string | null }) {
  return (
    <p className="mrd-v5mockbanner" role="status" data-mock-banner={partial ? "partial" : "all"}>
      <b>{t(partial ? "mock.badge_partial" : "mock.badge")}.</b> {t(partial ? "mock.banner_partial" : "mock.banner", { scenario })}
      {exitHref ? <> <a href={exitHref}>{t("mock.banner_exit")}</a></> : null}
    </p>
  );
}

/** Offered while a read says its data is not current: one press reloads every read on the page. */
export function RefreshPrompt({ t, onRefresh }: { t: DeskTranslate; onRefresh: () => void }) {
  return (
    <p className="mrd-v5refresh" role="status" data-refresh-prompt="true">
      {t("refresh.stale")} <button type="button" className="mrd-link" onClick={onRefresh}>{t("refresh.action")}</button>
    </p>
  );
}
