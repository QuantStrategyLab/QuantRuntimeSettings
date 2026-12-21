import { isPausedWithoutRuntime, RuntimeObservation } from "../RuntimeObservation";
import type { DormantGroup, N1BookRow } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import { formatMoney } from "../format.ts";
import { convertOverviewAmount } from "../overview/fx.ts";
import { AsOfLine } from "./AsOf.tsx";
import type { AsOf } from "./asOf.ts";
import { signedDaysLeft } from "../credentials/table.ts";
import { accountDisplayBadge, accountName, attentionCredentials, credentialsUnknownLabel, fxConversionTitle, accountRunStateLabel, isAccountPaused, unreadCredentials } from "./model";

interface AccountsListProps {
  /** Freshness of the broker reads behind this block; null while they have not answered. */
  asOf?: AsOf | null;
  timeZone?: string;
  book: readonly N1BookRow[];
  dormant?: DormantGroup[];
  credentials: readonly CredentialItem[];
  credentialsReadAt: string;
  /** The credentials read failed or is not back: token expiry cannot be shown, and that is said. */
  credentialsUnknown?: boolean;
  hideAmounts: boolean;
  usdRates?: Readonly<Record<string, string>>;
  onOpen: (target: string) => void;
}

function relative(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function credentialForRow(
  row: N1BookRow,
  urgent: readonly CredentialItem[],
  allCredentials: readonly CredentialItem[],
): CredentialItem | undefined {
  const rowLabel = accountName(row).trim().toLowerCase();
  const exactUrgent = urgent.find(item => item.platform === row.platform && item.label.trim().toLowerCase() === rowLabel);
  if (exactUrgent) return exactUrgent;
  // If this specific account has its own non-urgent credential entry (e.g. LongBridge Paper
  // valid for months while SG/HK expire soon), do not inherit a sibling account's expiry warning.
  const hasDedicatedCredential = allCredentials.some(
    item => item.platform === row.platform && item.label.trim().toLowerCase() === rowLabel,
  );
  if (hasDedicatedCredential) return undefined;
  return urgent.find(item => item.platform === row.platform);
}

interface AccountStatus {
  /** Text about the token, or null when it needs no attention. */
  token: string | null;
  /** The token is due or was never read, so the account is not quiet. */
  tokenOpen: boolean;
  stale: boolean;
  drift: boolean;
}

function accountStatus(row: N1BookRow, urgent: readonly CredentialItem[], credentials: readonly CredentialItem[], readAt: string): AccountStatus {
  const credential = credentialForRow(row, urgent, credentials);
  const unread = !credential && credentialForRow(row, unreadCredentials(credentials), credentials) !== undefined;
  const credDays = credential && credential.expiry.status === "known" ? signedDaysLeft(credential.expiry.at, readAt) : null;
  const paused = row.observation_role === "paused" || row.observation_role === "archived";
  return {
    token: credential && credDays !== null
      ? credDays < 0 || credential.phase === "expired" ? "Token expired" : `Token in ${credDays} d`
      : credential || unread ? "Token status unknown" : null,
    tokenOpen: credential !== undefined || unread,
    stale: row.nav.status === "stale" && !paused,
    drift: row.config.state === "drift" && row.config.drift_count.status === "known" && row.config.drift_count.value > 0,
  };
}

/** Folded only when the pause itself is confirmed and nothing about the account needs a look. */
function isQuiet(row: N1BookRow, status: AccountStatus): boolean {
  const runtimeQuiet = !row.observed_state || row.observed_state === "no_runtime" || isPausedWithoutRuntime(row);
  return accountRunStateLabel(row) === "Paused" && runtimeQuiet && row.nav.status !== "unknown"
    && !status.tokenOpen && !status.stale && !status.drift;
}

function AccountRow({ row, status, hideAmounts, usdRates, onOpen }: { row: N1BookRow; status: AccountStatus }
  & Pick<AccountsListProps, "hideAmounts" | "onOpen"> & Required<Pick<AccountsListProps, "usdRates">>) {
  const badge = accountDisplayBadge(row);
  const known = row.nav.status === "unknown" ? null : row.nav;
  const when = relative(known?.observed_at);
  const lastNavOnly = row.nav.status === "stale" && !status.stale;
  const nativeText = formatMoney(known?.amount ?? null, known?.currency ?? null, { digits: 0 });
  const convertedUsd = known && known.currency && known.currency !== "USD"
    ? convertOverviewAmount(known.amount, known.currency, null, "USD", usdRates)
    : null;
  const usdText = convertedUsd?.value ? formatMoney(convertedUsd.value, "USD", { digits: 0 }) : null;
  return (
    <button type="button" className="mrd-v5row" onClick={() => onOpen(row.target_id)} data-target={row.target_id}>
      <span className="mrd-v5row-main">
        <span className="mrd-v5row-title">
          <b>{accountName(row)}</b>
          {badge ? <span className="mrd-v5role" data-role={badge.kind}>{badge.label}</span> : null}
        </span>
        <small>
          {accountRunStateLabel(row)}{when ? (lastNavOnly ? ` · Last NAV ${when}` : ` · ${when} reconciled`) : ""}
          {status.stale ? <> · <em className="mrd-v5warn">No new data</em></> : null}
          {status.token ? <> · <em className="mrd-v5warn">{status.token}</em></> : null}
          {status.drift ? <> · <em className="mrd-v5warn">Settings differ from broker</em></> : null}
        </small>
        {isPausedWithoutRuntime(row) ? null : <RuntimeObservation row={row} />}
      </span>
      <span className="mrd-v5value" title={!hideAmounts && usdText && nativeText ? fxConversionTitle(nativeText) : undefined}>
        {hideAmounts ? "••••" : usdText ? (
          <>
            <span>{usdText}</span>
            {nativeText ? <small className="mrd-v5value-sub">{nativeText}</small> : null}
          </>
        ) : (nativeText ?? "—")}
      </span>
      <span className="mrd-v5chev" aria-hidden="true">›</span>
    </button>
  );
}

export function AccountsList({ asOf = null, timeZone, book, dormant, credentials, credentialsReadAt, credentialsUnknown = false, hideAmounts, usdRates = {}, onOpen }: AccountsListProps) {
  const urgent = credentialsUnknown ? [] : attentionCredentials(credentials, credentialsReadAt);
  const rows = book.map(row => ({ row, status: accountStatus(row, urgent, credentials, credentialsReadAt) }));
  // An unread token could need attention, so nothing is called quiet until it is read.
  const quiet = credentialsUnknown ? [] : rows.filter(({ row, status }) => isQuiet(row, status));
  // Running accounts first; the sort is stable, so each group keeps the server's order.
  const shown = rows.filter(item => !quiet.includes(item))
    .sort((a, b) => Number(isAccountPaused(a.row)) - Number(isAccountPaused(b.row)));
  const render = (items: typeof rows) => items.map(({ row, status }) => (
    <AccountRow key={row.target_id} row={row} status={status} hideAmounts={hideAmounts} usdRates={usdRates} onOpen={onOpen} />
  ));
  return (
    <section className="mrd-v5accounts" aria-labelledby="mrd-home-accounts" data-stale={asOf && asOf.status !== "ready" ? "true" : undefined}>
      <h2 id="mrd-home-accounts" className="mrd-v5sec">Accounts</h2>
      <DormantLine groups={dormant} masked={hideAmounts} />
      {asOf ? <AsOfLine asOf={asOf} timeZone={timeZone} /> : null}
      <div className="mrd-v5card mrd-v5list">
        {credentialsUnknown ? <p className="mrd-v5note mrd-v5unk" role="status" data-unknown="true">{credentialsUnknownLabel()}</p> : null}
        {book.length === 0 ? <p className="mrd-v5note">No accounts to show yet.</p> : null}
        {render(shown)}
        {/* With nothing else to show, a fold would hide the whole list. */}
        {quiet.length > 0 && shown.length > 0 ? (
          <details className="mrd-v5fold">
            <summary>{`${quiet.length} paused, nothing to check`}</summary>
            {render(quiet)}
          </details>
        ) : render(quiet)}
      </div>
    </section>
  );
}

function DormantLine({ groups, masked }: { groups?: DormantGroup[]; masked: boolean }) {
  if (!groups?.length) return null;
  const labels = groups.map(group => {
    const name = group.platform_label + (group.count > 1 ? ` (${group.count})` : "");
    if (masked || !group.last_nav.length) return name;
    const nav = group.last_nav.map(item => formatMoney(item.amount, item.currency)).join(" / ");
    return `${name} · last NAV ${nav}`;
  });
  return <p className="mrd-v5note">Dormant: {labels.join(", ")}</p>;
}
