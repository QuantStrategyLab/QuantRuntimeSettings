import type { Language } from "../../lib/prefs";
import type { CredentialItem } from "../contract/types";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { formatCredentialAt, phaseLabel } from "./model.ts";
import { signedDaysLeft, sortCredentials } from "./table.ts";
import { calendarState, renewalHidesControls, renewalLine } from "./calendar.ts";
import { InfoTip } from "../components/InfoTip.tsx";

export type CredentialHealthTone = "ok" | "warn" | "risk" | "unknown" | "none";

export interface CredentialHealth {
  tone: CredentialHealthTone;
  /** Signed whole days from the read instant; null when there is no usable instant. */
  days: number | null;
  label: string;
  /** Bar width as a percentage of the credential's own limit, or null when no bar applies. */
  barPercent: number | null;
}

/**
 * Expiry health from the server read instant, never the browser clock:
 * >30d green, <=30d amber, <=0 red expired, no-expiry a fact, unreadable unknown
 * with its reason and no bar. A bar is only drawn for a known instant.
 */
const BROKER_NAMES: Record<string, string> = { ibkr: "IBKR", schwab: "Schwab", longbridge: "LongBridge", firstrade: "Firstrade", binance: "Binance" };

export function credentialHealth(item: CredentialItem, readAt: string, t: DeskTranslate): CredentialHealth {
  if (item.expiry.status === "none") {
    return { tone: "none", days: null, label: t("credentials.card.does_not_expire"), barPercent: null };
  }
  if (item.expiry.status === "unknown") {
    return {
      tone: "unknown",
      days: null,
      label: `${t("credentials.card.unknown")} · ${t(`read.reason.${item.expiry.reason}` as DeskKey)}`,
      barPercent: null,
    };
  }
  const days = item.calendar?.days_remaining ?? signedDaysLeft(item.expiry.at, readAt);
  if (days === null) {
    return {
      tone: "unknown",
      days: null,
      label: `${t("credentials.card.unknown")} · ${t("read.reason.other")}`,
      barPercent: null,
    };
  }
  const limit = item.limit_days && item.limit_days > 0 ? item.limit_days : 90;
  const barPercent = Math.max(0, Math.min(100, Math.round((days / limit) * 100)));
  if (days <= 0) return { tone: "risk", days, label: t("credentials.card.expired"), barPercent: 0 };
  if (days <= 30) return { tone: "warn", days, label: t("credentials.card.days_left", { days }), barPercent };
  return { tone: "ok", days, label: t("credentials.card.days_left", { days }), barPercent };
}

function CardAction({ item, t }: { item: CredentialItem; t: DeskTranslate }) {
  // Tokens are renewed at the broker and pasted in the cloud console (CredentialLinks);
  // the desk no longer links to the in-browser rotation form.
  if (item.runbook) {
    return (
      <div className="mrd-cred-actions">
        <a className="mrd-chip" href={item.runbook} target="_blank" rel="noopener noreferrer" data-credential-action="runbook">{t("credentials.action.runbook")}</a>
      </div>
    );
  }
  // No safe action: show nothing. A disabled "No rotation route" / "Nothing to rotate"
  // chip is noise and reads like a failed control.
  return null;
}

function CredentialLinks({ item, t }: { item: CredentialItem; t: DeskTranslate }) {
  const brokerPortal = item.links?.broker_portal;
  const secretVersion = item.links?.secret_version;
  if (!brokerPortal && !secretVersion) return null;
  return (
    <div className="mrd-cred-links">
      {brokerPortal ? (
        <a className="mrd-chip" href={brokerPortal} target="_blank" rel="noopener noreferrer" data-credential-link="broker_portal">
          {t("credentials.links.broker_portal")}
        </a>
      ) : null}
      {secretVersion ? (
        <a className="mrd-chip" href={secretVersion} target="_blank" rel="noopener noreferrer" data-credential-link="secret_version">
          {t("credentials.links.secret_version")}
        </a>
      ) : null}
      <InfoTip label={t("credentials.links.steps_label")} text={t("credentials.links.steps")} />
    </div>
  );
}

export function CredentialCard({ item, readAt, t, language }: {
  item: CredentialItem;
  readAt: string;
  t: DeskTranslate;
  language: Language;
}) {
  const health = credentialHealth(item, readAt, t);
  const state = calendarState(item, t, language);
  const renewal = renewalLine(item, t, language);
  const quiet = state !== null;
  const autoOnly = renewalHidesControls(item);
  const showFacts = !quiet && !autoOnly;
  const expiry = item.expiry.status === "known" ? formatCredentialAt(item.expiry.at, language) : null;
  const rotated = item.last_rotated_at ? formatCredentialAt(item.last_rotated_at, language) : null;
  const tone = state?.tone ?? (autoOnly ? "ok" : health.tone);
  const label = state?.label ?? (autoOnly ? t("credentials.renewal.ok") : health.label);
  const urgency = tone === "risk" ? "expired" : tone === "warn" ? "due" : tone === "unknown" ? "unknown" : "calm";
  return (
    <article className="mrd-cred-card" data-credential-id={item.id} data-credential-phase={item.phase}
      data-calendar-phase={item.calendar?.phase} data-renewal-mode={item.renewal?.mode}
      data-urgency={urgency} data-broker={item.platform} data-expiry-status={item.expiry.status}>
      <header className="mrd-cred-card-head">
        <div className="mrd-cred-card-title">
          <b>{item.label}</b>
          <span className="mrd-cred-kind">{t(`credential.kind.${item.kind}` as DeskKey)}</span>
        </div>
        <span className="mrd-cred-badge" data-tone={tone}>{label}</span>
      </header>
      {renewal ? (
        <p className="mrd-cred-renewal" data-tone={renewal.tone} role={renewal.tone === "error" ? "alert" : undefined}
          style={renewal.tone === "error" ? { color: "var(--mrd-coral)" } : undefined}>
          {renewal.text}
        </p>
      ) : null}
      {quiet ? (
        <p className="mrd-cred-note" role="status">{state.label}{state.note ? ` · ${state.note}` : ""}</p>
      ) : null}
      {showFacts ? (
        <dl className="mrd-cred-facts">
          <div>
            <dt>{t("credentials.card.expiry")}</dt>
            <dd>{expiry ?? (item.expiry.status === "none" ? t("credentials.card.does_not_expire") : t("read.unknown_mark"))}</dd>
          </div>
          <div>
            <dt>{t("credentials.card.rotated")}</dt>
            <dd>{rotated ?? t("credentials.list.never_rotated")}</dd>
          </div>
          <div>
            <dt>{t("credentials.card.phase")}</dt>
            <dd>{phaseLabel(health.days !== null && health.days <= 0 ? "expired" : item.phase, t)}</dd>
          </div>
        </dl>
      ) : null}
      {showFacts && health.barPercent !== null ? (
        <div className="mrd-cred-bar" role="progressbar" aria-label={health.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={health.barPercent}>
          <span data-tone={health.tone} style={{ width: `${health.barPercent}%` }} />
        </div>
      ) : null}
      {!quiet && !autoOnly ? <CardAction item={item} t={t} /> : null}
      {!quiet && (!autoOnly || renewal?.manual) ? <CredentialLinks item={item} t={t} /> : null}
    </article>
  );
}

/** Broker-grouped compact cards, most urgent broker first, urgency order inside each group. */
export function CredentialCards({ items, readAt, t, language }: {
  items: readonly CredentialItem[];
  readAt: string;
  t: DeskTranslate;
  language: Language;
}) {
  const sorted = sortCredentials(items);
  const groups: { broker: string; items: CredentialItem[] }[] = [];
  for (const item of sorted) {
    const group = groups.find(entry => entry.broker === item.platform);
    if (group) group.items.push(item);
    else groups.push({ broker: item.platform, items: [item] });
  }
  return (
    <div className="mrd-cred-groups" data-credential-list="broker">
      {groups.map(group => (
        <section key={group.broker} className="mrd-cred-group" data-broker-group={group.broker}>
          <h3 className="mrd-label mrd-cred-group-head">{BROKER_NAMES[group.broker] ?? group.broker}</h3>
          <div className="mrd-cred-grid">
            {group.items.map(item => (
              <CredentialCard key={item.id} item={item} readAt={readAt} t={t} language={language} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
