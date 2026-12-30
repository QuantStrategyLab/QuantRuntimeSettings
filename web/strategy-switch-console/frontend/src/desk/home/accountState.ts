/** What one account row says about itself: how the system uses it and what needs a look. */
import type { N1BookRow } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { signedDaysLeft } from "../credentials/table.ts";
import { accountName, attentionCredentials, hasRetiredRuntime, isAccountPaused, isTrading, switchRole, unreadCredentials } from "./model.ts";

/** A stop that cannot be confirmed is never shown as a plain pause. */
export function accountUse(row: N1BookRow): { key: DeskKey; tone: "ok" | "muted" | "block" } {
  const stop = row.pilot_stop;
  if (stop === null || (stop && !switchRole(row))) return { key: "acct.stop_unconfirmed", tone: "block" };
  if (stop?.halted) return { key: "acct.stopped", tone: "muted" };
  if (hasRetiredRuntime(row)) return { key: "acct.retired", tone: "muted" };
  if (isTrading(row)) return { key: "acct.traded", tone: "ok" };
  return { key: isAccountPaused(row) ? "acct.paused" : "acct.watched", tone: "muted" };
}

/** The credential that concerns this account: its own when the platform names one, else the platform's. */
function credentialForRow(row: N1BookRow, due: readonly CredentialItem[], all: readonly CredentialItem[]): CredentialItem | undefined {
  const label = accountName(row).trim().toLowerCase();
  const own = (item: CredentialItem) => item.platform === row.platform && item.label.trim().toLowerCase() === label;
  // An account with its own healthy credential never inherits a sibling's warning.
  return due.find(own) ?? (all.some(own) ? undefined : due.find(item => item.platform === row.platform));
}

/** Short warnings for the row, in plain words; empty when nothing needs a look. */
export function accountWarnings(row: N1BookRow, credentials: readonly CredentialItem[], readAt: string, t: DeskTranslate): string[] {
  const out: string[] = [];
  const due = credentialForRow(row, attentionCredentials(credentials, readAt), credentials);
  if (due) {
    const days = due.expiry.status === "known" ? signedDaysLeft(due.expiry.at, readAt) : null;
    out.push(due.phase === "expired" || (days !== null && days < 0) ? t("acct.token_expired")
      : days === null ? t("acct.token_unknown") : t("acct.token_days", { days }));
  } else if (credentialForRow(row, unreadCredentials(credentials), credentials)) out.push(t("acct.token_unknown"));
  const idle = row.observation_role === "paused" || row.observation_role === "archived";
  if (row.nav.status === "stale" && !idle) out.push(t("acct.no_new_data"));
  if (row.config.state === "drift" && row.config.drift_count.status === "known" && row.config.drift_count.value > 0) out.push(t("acct.differs"));
  return out;
}
