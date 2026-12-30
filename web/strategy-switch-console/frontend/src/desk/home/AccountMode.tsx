import { useState } from "react";
import type { N1BookRow } from "../contract/n1";
import type { DeskTranslate } from "../i18n/index.ts";
import { ConfirmDialog } from "./Drawer";
import { accountName, accountRunStateLabel, hasRetiredRuntime, switchRole } from "./model.ts";

export type AccountModeId = "snapshot_only" | "paused" | "active";
const MODES: readonly AccountModeId[] = ["snapshot_only", "paused", "active"];

/**
 * The live-enable confirmation must not promise orders the account cannot place.
 * LongBridge HK/SG carry read-only OAuth2 today, so enabling managed status alone
 * is not enough until trading authorisation and the /run scheduler are configured.
 */
export function enableConfirmDescription(platform: string | null | undefined): string {
  if (platform === "longbridge") {
    return "Enabling managed status alone will not submit live orders; trading authorisation and a /run scheduler must be configured first. You can pause it again here anytime.";
  }
  return "This live account will resume automated trading on its next scheduled run. You can pause it again here anytime.";
}

/** What the system may do with one real account. Stopping saves at once; starting asks first. */
export function AccountMode({ row, t, busy, error, onChange }: {
  row: N1BookRow;
  t: DeskTranslate;
  /** A change is being saved or read back. */
  busy: boolean;
  error: string | null;
  /** Absent for sample data and read-only sign-ins: the mode is then only shown. */
  onChange?: (targetId: string, mode: AccountModeId) => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const pilot = row.pilot_stop !== undefined;
  if (!pilot && hasRetiredRuntime(row)) {
    return <section className="mrd-mode"><h3>{t("acct.mode_title")}</h3><p>{t("acct.mode.retired")}</p></section>;
  }
  // An ordinary account without a stored role runs as paused; a pilot stop that cannot be confirmed stays unknown.
  const role = switchRole(row) ?? (pilot ? null : "paused");
  const archived = role === "archived";
  const name = accountName(row);
  const hint = row.platform === "longbridge" ? t("acct.mode.longbridge") : row.observed_state === "no_runtime" ? t("acct.mode.no_runtime") : null;
  return (
    <section className="mrd-mode" data-switch-target={row.target_id} data-switch-state={role ?? "unknown"}>
      <h3>{t("acct.mode_title")}</h3>
      {archived || !onChange ? null : (
        <div className="mrd-v5seg" role="group" aria-label={t("acct.mode_title")} aria-busy={busy}>
          {MODES.filter(mode => !pilot || mode !== "active").map(mode => (
            <button key={mode} type="button" data-mode={mode} aria-pressed={role === mode} disabled={busy} onClick={() => {
              // A pilot stop may be repeated; for other accounts the current mode needs no request.
              if (role === mode && !pilot) return;
              if (mode === "active") setConfirm(true);
              else void onChange(row.target_id, mode);
            }}>{t(`acct.mode.${mode}`)}</button>
          ))}
        </div>
      )}
      <p className={role ? undefined : "mrd-v5dn"}>
        {!onChange && role && !archived ? <b>{t(`acct.mode.${role}`)}. </b> : null}{t(`acct.mode.${role ?? "unknown"}_note`)}
      </p>
      {busy ? <p className="mrd-v5note" role="status">{t("acct.mode.busy")}</p> : null}
      {error ? <p className="mrd-v5dn" role="alert">{error}</p> : null}
      {pilot ? <p className="mrd-v5note">{accountRunStateLabel(row)}. {t("acct.mode.pilot")}</p> : null}
      {hint ? <p className="mrd-v5note">{hint}</p> : null}
      {!onChange && !archived ? <p className="mrd-v5note">{t("acct.mode.readonly")}</p> : null}
      <ConfirmDialog
        open={confirm}
        title={row.platform === "longbridge" ? `Enable managed status for ${name}?` : `Enable live trading for ${name}?`}
        body={enableConfirmDescription(row.platform)}
        confirmLabel="Confirm enable" confirmClass="mrd-v5act-resume" cancelLabel="Cancel" confirmDisabled={busy}
        onConfirm={() => { setConfirm(false); void onChange?.(row.target_id, "active"); }}
        onCancel={() => setConfirm(false)}
      />
    </section>
  );
}
