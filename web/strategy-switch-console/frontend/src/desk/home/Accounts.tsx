import type { ReactNode } from "react";
import type { CredentialItem } from "../contract/types";
import { readReasonKey, type DeskTranslate } from "../i18n/index.ts";
import { deskHash } from "../router.ts";
import { formatZonedTime } from "../format.ts";
import { AsOfLine } from "./AsOf.tsx";
import type { AsOf } from "./asOf.ts";
import { accountUse, accountWarnings } from "./accountState.ts";
import { accountsTotal, isEarlierDay, moneyText, wholeDigits, type AccountLine } from "./portfolioModel.ts";

interface AccountsProps {
  t: DeskTranslate;
  lines: readonly AccountLine[];
  base: string;
  credentials: readonly CredentialItem[];
  /** The credentials read instant; day counts are measured from it. */
  credentialsReadAt: string;
  hidden: boolean;
  asOf: AsOf | null;
  nowIso?: string;
  timeZone?: string;
}

function Row({ line, base, credentials, credentialsReadAt, hidden, nowIso, timeZone, t }: Omit<AccountsProps, "lines" | "asOf"> & { line: AccountLine }) {
  const { row, amount, currency, observedAt, converted, reason } = line;
  const name = line.count > 1 ? t("acct.numbered", { name: line.name, index: line.index, count: line.count }) : line.name;
  const use = row ? accountUse(row) : { key: "acct.idle" as const, tone: "muted" as const };
  const notes = row ? accountWarnings(row, credentials, credentialsReadAt, t) : [];
  const asOf = observedAt && isEarlierDay(observedAt, nowIso, timeZone) ? t("acct.as_of", { date: formatZonedTime(observedAt, timeZone) ?? "—" }) : null;
  const own = amount && currency ? moneyText(Number(amount), currency, { hidden, digits: wholeDigits(Number(amount)) }) : null;
  const foreign = own !== null && currency !== base;
  const missing = own === null ? (reason ? t(readReasonKey(reason)) : t("acct.no_balance")) : converted === null ? t("acct.no_rate") : null;
  const shared = row?.shared_account ? t(`acct.shared_${row.shared_account}`) : null;
  const cells: ReactNode = <>
    <span className="mrd-row-main">
      <b>{name}</b>
      <small><i className="mrd-dot" data-tone={use.tone} aria-hidden="true" />{t(use.key)}{asOf ? `, ${asOf}` : ""}</small>
      {[...notes, ...[missing, shared].filter(note => note !== null)].map(note => <small key={note} className="mrd-v5warn">{note}</small>)}
    </span>
    <span className="mrd-row-value" title={foreign && converted !== null && !hidden ? t("acct.fx_title", { base, native: own }) : undefined}>
      {own === null ? <span className="mrd-v5unk">{t("acct.no_value")}</span>
        : converted === null ? own
        : <>{moneyText(converted, base, { hidden, digits: wholeDigits(converted) })}{foreign ? <small>{own}</small> : null}</>}
    </span>
  </>;
  return (
    <li>
      {row ? <a className="mrd-row" href={deskHash("accounts", { account: row.target_id })} data-target={row.target_id}>{cells}<span className="mrd-chev" aria-hidden="true">›</span></a>
        : <div className="mrd-row">{cells}<span /></div>}
    </li>
  );
}

/** Every account with its own currency and converted value; PAPER sits in its own block and never in the sum. */
export function Accounts({ asOf, lines, ...rest }: AccountsProps) {
  const { t, base, hidden, timeZone } = rest;
  const real = lines.filter(line => !line.paper), paper = lines.filter(line => line.paper);
  const { total, missing } = accountsTotal(lines);
  const partial = missing > 0 && total !== null;
  const list = (items: readonly AccountLine[]) => <ul className="mrd-rows">{items.map(line => <Row key={line.key} line={line} {...rest} />)}</ul>;
  return (
    <>
      <section className="mrd-panel" aria-labelledby="desk-real" data-stale={asOf && asOf.status !== "ready" ? "true" : undefined}>
        <div className="mrd-panel-head">
          <h2 id="desk-real">{t("acct.real")}</h2>
          {total !== null ? <p><span>{t("acct.together")}</span> <b>{moneyText(total, base, { hidden, digits: wholeDigits(total) })}</b></p> : null}
        </div>
        {partial ? <p className="mrd-v5warn" role="status">{missing === 1 ? t("total.missing_one") : t("total.missing", { count: missing })}</p> : null}
        {asOf && !(partial && asOf.status === "unavailable") ? <AsOfLine asOf={asOf} timeZone={timeZone} /> : null}
        {real.length ? list(real) : <p className="mrd-v5note">{t("acct.none")}</p>}
      </section>
      {paper.length ? (
        <section className="mrd-panel mrd-paper" aria-labelledby="desk-paper">
          <div className="mrd-panel-head"><h2 id="desk-paper">{t("acct.paper")}</h2></div>
          <p className="mrd-v5note">{t("acct.paper_note")}</p>
          {list(paper)}
        </section>
      ) : null}
    </>
  );
}
