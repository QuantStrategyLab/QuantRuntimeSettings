import { RuntimeObservation } from "../RuntimeObservation";
import type { DormantGroup, N1BookRow } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import { formatMoney } from "../format.ts";
import { convertOverviewAmount } from "../overview/fx.ts";
import { AsOfLine } from "./AsOf.tsx";
import type { AsOf } from "./asOf.ts";
import { signedDaysLeft } from "../credentials/table.ts";
import { accountDisplayBadge, accountName, accountShort, attentionCredentials, credentialsUnknownLabel, fxConversionTitle, accountRunStateLabel } from "./model";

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

export function AccountsList({ asOf = null, timeZone, book, dormant, credentials, credentialsReadAt, credentialsUnknown = false, hideAmounts, usdRates = {}, onOpen }: AccountsListProps) {
  const urgent = credentialsUnknown ? [] : attentionCredentials(credentials, credentialsReadAt);
  return (
    <section className="mrd-v5accounts" aria-labelledby="mrd-home-accounts" data-stale={asOf && asOf.status !== "ready" ? "true" : undefined}>
      <h2 id="mrd-home-accounts" className="mrd-v5sec">Accounts</h2>
      <DormantLine groups={dormant} masked={hideAmounts} />
      {asOf ? <AsOfLine asOf={asOf} timeZone={timeZone} /> : null}
      <div className="mrd-v5card mrd-v5list">
        {credentialsUnknown ? <p className="mrd-v5note mrd-v5unk" role="status" data-unknown="true">{credentialsUnknownLabel()}</p> : null}
        {book.length === 0 ? <p className="mrd-v5note">No accounts to show yet.</p> : null}
        {[...book].sort((a, b) => {
          const ap = a.observation_role === "paused" || a.observation_role === "archived" ? 1 : 0;
          const bp = b.observation_role === "paused" || b.observation_role === "archived" ? 1 : 0;
          return ap - bp;
        }).map(row => {
          const badge = accountDisplayBadge(row);
          const snapshot = row.nav.status === "known" || row.nav.status === "stale" ? row.nav.observed_at : null;
          const when = relative(snapshot);
          const base = accountRunStateLabel(row);
          const credential = credentialForRow(row, urgent, credentials);
          const credDays = credential && credential.expiry.status === "known" ? signedDaysLeft(credential.expiry.at, credentialsReadAt) : null;
          const isPaused = row.observation_role === "paused" || row.observation_role === "archived";
          const stale = row.nav.status === "stale" && !isPaused;
          const pausedLastNav = isPaused && row.nav.status === "stale";
          const drift = row.config.state === "drift" && row.config.drift_count.status === "known" && row.config.drift_count.value > 0;
          const navAmount = row.nav.status === "unknown" ? null : row.nav.amount;
          const navCurrency = row.nav.status === "unknown" ? null : row.nav.currency;
          const nativeText = formatMoney(navAmount, navCurrency, { digits: 0 });
          const convertedUsd = navAmount !== null && navCurrency && navCurrency !== "USD"
            ? convertOverviewAmount(navAmount, navCurrency, null, "USD", usdRates)
            : null;
          const usdText = convertedUsd?.value ? formatMoney(convertedUsd.value, "USD", { digits: 0 }) : null;
          return (
            <button key={row.target_id} type="button" className="mrd-v5row" onClick={() => onOpen(row.target_id)} data-target={row.target_id}>
              <span className="mrd-v5avatar">{accountShort(row)}</span>
              <span className="mrd-v5row-main">
                <span className="mrd-v5row-title">
                  <b>{accountName(row)}</b>
                  {badge ? <span className="mrd-v5role" data-role={badge.kind}>{badge.label}</span> : null}
                </span>
                <small>
                  {base}{when ? (pausedLastNav ? ` · Last NAV ${when}` : ` · ${when} reconciled`) : ""}
                  {stale ? <> · <em className="mrd-v5warn">No new data</em></> : null}
                  {credential && credDays !== null ? <> · <em className="mrd-v5warn">{credDays < 0 || credential.phase === "expired" ? "Token expired" : `Token in ${credDays} d`}</em></> : null}
                  {drift ? <> · <em className="mrd-v5warn">Settings differ from broker</em></> : null}
                </small>
                <RuntimeObservation row={row} />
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
        })}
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
