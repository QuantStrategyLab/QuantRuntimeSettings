import type { ReactNode } from "react";
import type { Holdings } from "../contract/portfolio";
import type { CredentialItem } from "../contract/types";
import { readReasonKey, type DeskTranslate } from "../i18n/index.ts";
import { deskHash } from "../router.ts";
import { accountUse, accountWarnings } from "./accountState.ts";
import { whenText } from "./asOf.ts";
import { barGroups, Legend } from "./Money";
import { accountsTotal, isEarlierDay, moneyText, wholeDigits, type AccountLine } from "./portfolioModel.ts";

interface AccountsProps {
  t: DeskTranslate;
  lines: readonly AccountLine[];
  /** The account list could not be read. */
  unread: boolean;
  base: string;
  credentials: readonly CredentialItem[];
  /** The credentials read instant; day counts are measured from it. */
  credentialsReadAt: string;
  hidden: boolean;
  /** The server calls some of the values old. */
  stale: boolean;
  sample: ReactNode;
  nowIso?: string;
  timeZone?: string;
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const NONE: readonly Holdings["groups"][number][] = [];

function Bar({ line, scale }: { line: AccountLine; scale: number }) {
  if (line.converted === null || line.converted <= 0) return null;
  const bar = barGroups(line.row?.holdings);
  return (
    <span className="mrd-account-bar" aria-hidden="true" style={{ width: `${(line.converted / scale) * 100}%` }}>
      {(bar?.groups ?? [{ id: "all", tone: "unsplit" as const, value: 1 }]).map(group => <i key={group.id} data-tone={group.tone} style={{ flex: `${group.value} 1 0` }} />)}
    </span>
  );
}

type AccountProps = Omit<AccountsProps, "lines" | "stale" | "sample" | "unread"> & { line: AccountLine; scale: number };

/** The value in the common currency and, under it, in the account's own. */
function Value({ line: { amount, currency, converted }, base, hidden, t }: AccountProps) {
  if (!amount || !currency) return <>{t("acct.no_value")}</>;
  const own = moneyText(Number(amount), currency, { hidden, digits: wholeDigits(Number(amount)) });
  if (converted === null || currency === base) return <>{own}</>;
  return <>{moneyText(converted, base, { hidden, digits: wholeDigits(converted) })}<small>{own}</small></>;
}

/** What is wrong with the account or its value. */
function accountNotes({ line: { row, amount, currency, converted, reason }, credentials, credentialsReadAt, t }: AccountProps): string[] {
  const value = !amount || !currency ? t(reason ? readReasonKey(reason) : "acct.no_balance") : converted === null ? t("acct.no_rate") : null;
  return [
    ...(row ? accountWarnings(row, credentials, credentialsReadAt, t) : []), value,
    row?.shared_account ? t(`acct.shared_${row.shared_account}`) : null,
  ].filter(note => note !== null);
}

function Account(props: AccountProps) {
  const { line, scale, nowIso, timeZone, t } = props;
  const { row, observedAt } = line;
  const use = row ? accountUse(row) : { key: "acct.idle" as const, tone: "muted" as const };
  const old = observedAt && isEarlierDay(observedAt, nowIso, timeZone) ? t("acct.as_of", { date: whenText(observedAt, nowIso, timeZone) }) : null;
  const cells = <>
    <b>{line.count > 1 ? t("acct.numbered", { name: line.name, index: line.index, count: line.count }) : line.name}</b>
    <span className="mrd-account-value"><Value {...props} /></span>
    <Bar line={line} scale={scale} />
    <span className="mrd-account-use" data-tone={use.tone}>{line.paper ? `${t("acct.paper")}. ` : ""}{t(use.key)}{old ? `, ${old}` : ""}
      {accountNotes(props).map(note => <small key={note} className="mrd-warn">{note}</small>)}
    </span>
    {row ? <span className="mrd-account-change">{t("acct.change")}</span> : null}
  </>;
  return (
    <li data-paper={line.paper || undefined}>
      {row ? <a className="mrd-account" href={deskHash("accounts", { account: row.target_id })} data-target={row.target_id}>{cells}</a> : <div className="mrd-account">{cells}</div>}
    </li>
  );
}

/** Every account as one bar on one scale. Practice money comes last and is never in the sum. */
export function Accounts({ lines, unread, stale, sample, ...rest }: AccountsProps) {
  const { t, base, hidden } = rest;
  const { total, count, missing } = accountsTotal(lines);
  const scale = Math.max(1, ...lines.flatMap(line => line.converted === null ? [] : [line.converted]));
  const words = t(count === 1 ? "acct.count_one" : "acct.count", { count: WORDS[count] ?? count });
  const title = unread ? t("acct.unread") : !count ? t("acct.none") : total === null ? t("acct.no_total")
    : hidden ? `${words[0].toUpperCase()}${words.slice(1)}.` : t("acct.title", { amount: moneyText(total, base), accounts: words });
  const groups = [...new Map(lines.flatMap(line => line.row?.holdings?.groups ?? NONE).map(group => [group.id, group])).values()];
  const unsplit = lines.some(line => line.converted && !barGroups(line.row?.holdings)) ? [{ id: "unsplit", label: t("acct.unsplit"), tone: "unsplit" as const, value: 0 }] : [];
  const ordered = [...lines].sort((a, b) => Number(a.paper) - Number(b.paper));
  return <>
    <header className="mrd-head">
      <h1>{title}</h1>
      <div>
        {sample}
        <p>{t("acct.scale", { currency: base })}</p>
        {missing && total !== null ? <p className="mrd-warn" role="status">{missing === 1 ? t("total.missing_one") : t("total.missing", { count: missing })}</p> : null}
        {stale ? <p role="status">{t("acct.stale")}</p> : null}
      </div>
    </header>
    <ul className="mrd-accounts">{ordered.map(line => <Account key={line.key} line={line} scale={scale} {...rest} />)}</ul>
    <Legend groups={[...groups, ...unsplit]} />
  </>;
}
