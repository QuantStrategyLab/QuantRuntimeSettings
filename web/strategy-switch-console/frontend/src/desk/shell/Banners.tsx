import type { MockScenario } from "../api/mock.ts";
import type { DeskTranslate } from "../i18n/index.ts";

/**
 * Full-width notice under the top bar while any data on the page is sample data. The small badge in the bar
 * is easy to miss; this says plainly that the numbers are not the owner's accounts.
 */
export function MockBanner({ t, scenario, partial, exitHref }: { t: DeskTranslate; scenario: MockScenario; partial: boolean; exitHref: string | null }) {
  return (
    <div className="mrd-v5mockbanner" role="status" data-mock-banner={partial ? "partial" : "all"}>
      <b>{t(partial ? "mock.badge_partial" : "mock.badge")}</b>
      <span>{t(partial ? "mock.banner_partial" : "mock.banner", { scenario })}</span>
      {exitHref ? <a href={exitHref}>{t("mock.banner_exit")}</a> : null}
    </div>
  );
}

/** Offered while a read says its data is not current: one press reloads every read on the page. */
export function RefreshPrompt({ t, onRefresh }: { t: DeskTranslate; onRefresh: () => void }) {
  return (
    <div className="mrd-v5refresh" role="status" data-refresh-prompt="true">
      <span>{t("refresh.stale")}</span>
      <button type="button" className="mrd-v5pill mrd-v5solid" onClick={onRefresh}>{t("refresh.action")}</button>
    </div>
  );
}
