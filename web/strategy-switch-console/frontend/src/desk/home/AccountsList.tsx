import type { Language } from "../../lib/prefs";
import type { N1BookRow } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import { formatMoney } from "../format.ts";
import { convertOverviewAmount } from "../overview/fx.ts";
import { signedDaysLeft } from "../credentials/table.ts";
import { accountName, accountRoleBadge, accountShort, attentionCredentials, credentialsUnknownLabel, fxConversionTitle, isTrading } from "./model";

interface AccountsListProps {
  book: readonly N1BookRow[];
  credentials: readonly CredentialItem[];
  credentialsReadAt: string;
  /** The credentials read failed or is not back: token expiry cannot be shown, and that is said. */
  credentialsUnknown?: boolean;
  hideAmounts: boolean;
  usdRates?: Readonly<Record<string, string>>;
  language: Language;
  onOpen: (target: string) => void;
}

function relative(iso: string | null | undefined, zh: boolean): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return zh ? `${hours} 小时前` : `${hours} h ago`;
  return zh ? `${Math.round(hours / 24)} 天前` : `${Math.round(hours / 24)} d ago`;
}

export function AccountsList({ book, credentials, credentialsReadAt, credentialsUnknown = false, hideAmounts, usdRates = {}, language, onOpen }: AccountsListProps) {
  const zh = language === "zh";
  const urgent = credentialsUnknown ? [] : attentionCredentials(credentials, credentialsReadAt);
  const credentialByPlatform = new Map(urgent.map(item => [item.platform, item]));
  return (
    <section className="mrd-v5accounts" aria-labelledby="mrd-home-accounts">
      <h2 id="mrd-home-accounts" className="mrd-v5sec">{zh ? "账户" : "Accounts"}</h2>
      <div className="mrd-v5card mrd-v5list">
        {credentialsUnknown ? <p className="mrd-v5note mrd-v5unk" role="status" data-unknown="true">{credentialsUnknownLabel(zh)}</p> : null}
        {book.length === 0 ? <p className="mrd-v5note">{zh ? "还没有可显示的账户。" : "No accounts to show yet."}</p> : null}
        {book.map(row => {
          const trading = isTrading(row);
          const role = accountRoleBadge(row, zh);
          const snapshot = row.nav.status === "known" || row.nav.status === "stale" ? row.nav.observed_at : null;
          const when = relative(snapshot, zh);
          const paused = String(row.scheduler_state ?? "").toLowerCase() === "paused" ? (zh ? "已暂停" : "Paused") : null;
          const base = trading
            ? (zh ? "可下单" : "Trading")
            : role.kind === "paper"
              ? (zh ? `只看不下单 · ${paused ?? "只读快照"}` : `View only · ${paused ?? "Snapshot only"}`)
              : (paused ?? (zh ? "只读快照" : "Snapshot only"));
          const credential = credentialByPlatform.get(row.platform);
          const credDays = credential && credential.expiry.status === "known" ? signedDaysLeft(credential.expiry.at, credentialsReadAt) : null;
          const stale = row.nav.status === "stale";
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
                  <b>{accountName(row, language)}</b>
                  <span className="mrd-v5role" data-role={role.kind}>{role.label}</span>
                </span>
                <small>
                  {base}{when ? ` · ${when}${zh ? "对账" : " reconciled"}` : ""}
                  {stale ? <> · <em className="mrd-v5warn">{zh ? "没有新数据" : "No new data"}</em></> : null}
                  {credential && credDays !== null ? <> · <em className="mrd-v5warn">{credDays < 0 || credential.phase === "expired" ? (zh ? "令牌已过期" : "Token expired") : (zh ? `令牌 ${credDays} 天后到期` : `Token in ${credDays} d`)}</em></> : null}
                  {drift ? <> · <em className="mrd-v5warn">{zh ? "设置与券商不一致" : "Settings differ from broker"}</em></> : null}
                </small>
              </span>
              <span className="mrd-v5value" title={!hideAmounts && usdText && nativeText ? fxConversionTitle(nativeText, zh) : undefined}>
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
