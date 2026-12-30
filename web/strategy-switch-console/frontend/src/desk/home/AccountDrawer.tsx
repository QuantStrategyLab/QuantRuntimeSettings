import type { N1BookRow } from "../contract/n1";
import type { DeskTranslate } from "../i18n/index.ts";
import { readValue } from "../api/n1.ts";
import { formatRatio, formatZonedTime, resolveTimeZone, zoneLabel } from "../format.ts";
import { RuntimeObservation } from "../RuntimeObservation";
import { AccountMode, type AccountModeId } from "./AccountMode";
import { accountUse } from "./accountState.ts";
import { CashFlowsSection, type CashFlowEntryInput, type CashFlowsReadResult } from "./CashFlowsSection";
import { Drawer } from "./Drawer";
import { accountIdentifier, accountName, accountRoleBadge, accountRunStateLabel, hasRetiredRuntime, strategyDisplayName } from "./model.ts";
import { Legend } from "./Money";
import { moneyText, wholeDigits } from "./portfolioModel.ts";
import { convertToBase } from "../fx.ts";

/** Percent text for a ratio, never the raw decimal: (-0.141) -> "−14.1%". */
const percent = (value: string | null | undefined, digits = 1) => formatRatio(value, digits, false)?.text ?? "—";

/** One account: its value, what the system may do with it, money moved in or out, and the technical facts folded. */
export function AccountDrawer({ t, open, row, base, usdRates, hidden, timeZone, mode, onLoadCashFlows, onRecordCashFlow, onDeleteCashFlow, onClose }: {
  t: DeskTranslate;
  open: boolean;
  /** Null when a link names an account that is not in the list. */
  row: N1BookRow | null;
  base: string;
  usdRates: Readonly<Record<string, string>>;
  hidden: boolean;
  timeZone?: string;
  mode: { busy: boolean; error: string | null; onChange?: (targetId: string, mode: AccountModeId) => Promise<void> };
  onLoadCashFlows?: (targetId: string) => Promise<CashFlowsReadResult>;
  onRecordCashFlow?: (entry: CashFlowEntryInput) => Promise<void>;
  onDeleteCashFlow?: (targetId: string, id: string) => Promise<void>;
  onClose: () => void;
}) {
  if (!row) return <Drawer open={open} title={t("area.accounts")} onClose={onClose}><p role="status">{t("acct.not_found")}</p></Drawer>;
  const zone = resolveTimeZone(timeZone);
  const when = (iso: string | null | undefined) => formatZonedTime(iso, zone) ?? "—";
  const nav = row.nav.status === "unknown" ? null : row.nav;
  const own = nav?.amount && nav.currency ? moneyText(Number(nav.amount), nav.currency, { hidden, digits: wholeDigits(Number(nav.amount)) }) : null;
  const converted = nav?.amount && nav.currency && nav.currency !== base ? convertToBase(nav.amount, nav.currency, base, usdRates) : null;
  const paper = accountRoleBadge(row).kind === "paper";
  const retired = hasRetiredRuntime(row);
  const modeName = row.mode.status === "known" ? t(`mode.${row.mode.value}`) : t("act.unknown");
  const differences = row.config.drift_count.status === "known" ? row.config.drift_count.value : "?";
  const facts: [string, string][] = [
    [t("acct.fact.id"), accountIdentifier(row) || t("acct.fact.missing")],
    ...(row.broker_account_type === "cash" || row.broker_account_type === "margin" ? [[t("acct.fact.type"), t(`acct.type.${row.broker_account_type}`)] as [string, string]] : []),
    ...(retired ? [] : [
      [t("acct.fact.strategy"), row.strategy.status === "known" ? strategyDisplayName(row.strategy.value.profile, row.strategy.value.label) : t("act.unknown")],
      [t("acct.fact.mode"), modeName],
    ] as [string, string][]),
    ...(row.pilot_stop !== undefined ? [[t("acct.fact.state"), accountRunStateLabel(row)] as [string, string]] : []),
    [t("acct.fact.today"), row.day_change ? percent(row.day_change.ratio, 2) : "—"],
    [t("acct.fact.drawdown"), `${percent(row.drawdown?.ratio)} / ${percent(row.drawdown?.limit_ratio)}`],
    ...(row.config.state === "drift" ? [[t("acct.fact.settings"), t("acct.fact.differences", { count: differences })] as [string, string]] : []),
    ...(retired ? [] : [[t("acct.fact.last_run"), when(readValue(row.last_run)?.at)] as [string, string]]),
    [t("acct.fact.balance"), when(nav?.observed_at)],
  ];
  return (
    <Drawer open={open} title={accountName(row)} subtitle={paper ? t("acct.paper") : t(accountUse(row).key)} onClose={onClose}>
      <p className="mrd-v5drawer-value">
        {own === null ? <span className="mrd-v5unk">{t("acct.no_value")}</span> : converted === null ? own : moneyText(converted, base, { hidden, digits: wholeDigits(converted) })}
        {converted !== null ? <small>{own}</small> : null}
      </p>
      <Legend groups={row.holdings?.groups ?? []} amount={group => moneyText(group.value, row.holdings?.currency ?? base, { hidden, digits: 0 })} />
      {paper ? <p className="mrd-v5note">{t("acct.paper_note")}</p> : <AccountMode key={row.target_id} row={row} t={t} {...mode} />}
      {onRecordCashFlow && nav && !paper ? (
        <CashFlowsSection open={open} targetId={row.target_id} accountCurrency={nav.currency} hideAmounts={hidden} usdRates={usdRates}
          onLoadCashFlows={onLoadCashFlows} onRecordCashFlow={onRecordCashFlow} onDeleteCashFlow={onDeleteCashFlow} />
      ) : null}
      <details className="mrd-fold">
        <summary>{t("acct.details")}</summary>
        <dl className="mrd-facts">{facts.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        <RuntimeObservation row={row} />
        <p className="mrd-v5note">{t("acct.times", { zone: zoneLabel(zone) })}</p>
      </details>
    </Drawer>
  );
}
