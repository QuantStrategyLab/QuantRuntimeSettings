import type { Language } from "../../lib/prefs";
import type { DeskResult } from "../api/endpoints.ts";
import type { Credentials } from "../contract/types";
import { formatUtcHms } from "../format.ts";
import { effectiveCredentialItems } from "../credentials/calendar.ts";
import { credentialSummary } from "../credentials/table.ts";
import { CredentialCards } from "../credentials/CredentialCard.tsx";
import type { DeskTranslate } from "../i18n/index.ts";
import { CredentialsReminder } from "../components/CredentialsReminderStrip.tsx";
import { EmptyState, LoadingState, RecoverableErrorState } from "../components/StateBlocks.tsx";
import type { Loadable } from "../components/useDeskLoad.ts";
import { useNarrow } from "../components/useNarrow.ts";
import { P } from "../components/deskStyles.ts";

export function CredentialsTab({ load, t, language, reload }: {
  load: Loadable<DeskResult<Credentials>>;
  t: DeskTranslate;
  language: Language;
  reload: () => void;
}) {
  if (load.state === "loading") return <LoadingState t={t} label={t("credentials.title")} startedAt={load.startedAt} onRetry={reload} />;
  if (load.state === "failed") return <RecoverableErrorState t={t} onRetry={reload} />;

  const result = load.result;
  const data = result.data;
  if (effectiveCredentialItems(data).length === 0) return <EmptyState t={t} title={t("credentials.list.empty")} body={t("credentials.body")} />;

  return <CredentialsBody data={data} mock={result.source === "mock"} t={t} language={language} reload={reload} />;
}

/** Frames C1–C6, rendered from a single credentials read. */
export function CredentialsBody({ data, mock, t, language, reload }: {
  data: Credentials;
  mock: boolean;
  t: DeskTranslate;
  language: Language;
  reload: () => void;
}) {
  const narrow = useNarrow();
  const items = effectiveCredentialItems(data);
  const summary = credentialSummary(items);
  return (
    <div style={P.page} data-credentials-count={items.length}>
      <div className="mrd-card" style={P.hero}>
        <div style={P.rowBetween}>
          <h1 className="mrd-cred-title" style={P.title(narrow, language === "zh")}>{t("credentials.page.title")}</h1>
          <button type="button" className="mrd-chip" onClick={reload}>{t("credentials.reread")}</button>
        </div>
        <p className="mrd-cred-lead" style={P.lead}>
          {summary.due > 0 ? t("credentials.page.due", { due: summary.due }) : t("credentials.page.clear")}
        </p>
        <CredentialsReminder items={items} t={t} />
      </div>

      <section className="mrd-card" style={P.column} aria-labelledby="mrd-credential-table">
        <span className="mrd-label" id="mrd-credential-table">{t("credentials.table.title")}</span>
        <CredentialCards items={items} readAt={data.generated_at} t={t} language={language} />
        <p style={P.muted}>{t("credentials.foot", { time: formatUtcHms(data.generated_at) ?? "—" })}</p>
      </section>

      {mock ? <p style={P.muted}>{t("credentials.mock_note")}</p> : null}
    </div>
  );
}
