import { useEffect, useRef, useState, type ReactNode } from "react";
import { loadAccountSettings } from "../../api/endpoints";
import { HttpError, postJson } from "../../api/client";
import type { DeskApi, DeskResult } from "../api/endpoints.ts";
import type { N1Accounts, N1BookRow, N1Overview, N1Ribbon } from "../contract/n1";
import type { AlertDelivery, Credentials } from "../contract/types";
import type { PortfolioReport, PortfolioSeries } from "../contract/portfolio";
import { readValue } from "../api/n1.ts";
import type { DeskTranslate } from "../i18n/index.ts";
import type { ThemePreference, TimeSource } from "../../lib/prefs";
import type { FreshnessChipState } from "../components/stateModel.ts";
import { useDeskLoad, type Loadable } from "../components/useDeskLoad.ts";
import { DESK_AREAS, type DeskArea, type DeskFocus, type DeskRoute } from "../router.ts";
import { isPlatformRetired } from "../../../../platform_adapters.js";
import { AccountDrawer } from "./AccountDrawer";
import type { AccountModeId } from "./AccountMode";
import { Accounts } from "./Accounts";
import { Activity } from "./Activity";
import { effectiveCredentialItems } from "./calendar.ts";
import type { CashFlowEntryInput, CashFlowsReadResult, StoredCashFlow } from "./CashFlowsSection";
import { accountsFreshness, effectiveRibbonFreshness, needsRefreshPrompt, overviewFreshness } from "./freshnessModel.ts";
import { todoPlace } from "./links.ts";
import { Connections } from "./Connections";
import { Display } from "./Display";
import { Drawer } from "./Drawer";
import { Headline } from "./Headline";
import { headlineId, type HeadlineFacts, type TradingBrief } from "./headlineModel.ts";
import { CaseLoading, Sample } from "./Loading";
import { LossSetting } from "./LossSetting";
import { accountName, accountRoleBadge, attentionCredentials, RISK_TIERS, type RiskTierId } from "./model.ts";
import { Parts } from "./Parts";
import { Overview } from "./Overview";
import { accountLines, shownSeries } from "./portfolioModel.ts";
import { EMPTY_RISK, loadRiskState, riskBlockedReason, saveRiskTierSafely, type RiskState } from "./risk";
import { RiskChangeDrawer } from "./RiskChangeDrawer";
import { Todo, todoCount, todoUnchecked } from "./Todo";
import { useHomeSync } from "./useHomeSync.ts";

async function fetchAccountCashFlows(targetId: string): Promise<CashFlowsReadResult> {
  const res = await fetch(`/api/desk/cash-flows?target_id=${encodeURIComponent(targetId)}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const body = await res.json() as { target_id?: string; flows?: StoredCashFlow[] };
  return { targetId: body?.target_id || targetId, flows: Array.isArray(body?.flows) ? body.flows : [] };
}

/** Why a role change failed. A stop that may not have reached the account is never reported as a mere failure. */
export function modeErrorText(error: unknown, next: AccountModeId, pilotRow: boolean): string {
  const code = error instanceof Error ? error.message : String(error);
  const receipt = error instanceof HttpError ? error.payload as { stop_revision?: number; halted?: boolean } : null;
  const version = receipt?.stop_revision;
  const validVersion = version !== undefined && Number.isSafeInteger(version) && version > 0;
  const pilot = pilotRow || code.startsWith("pilot_");
  if (next === "active" && pilot) return "Trading here starts again only through an approved request. Use “Stop trading” at the top of the page.";
  if (code === "pilot_role_write_unconfirmed" && !validVersion) {
    return next === "active"
      ? "It is not known whether the change was saved. Refresh the page and verify the account before you go on."
      : "It is not known whether the stop was saved. Use the emergency stop under “Stop trading”. Verify the account in the broker app.";
  }
  if (code === "pilot_role_write_unconfirmed") {
    return receipt?.halted
      ? `Stop saved (revision ${version}), but the new setting is not confirmed. Refresh the page and verify the account.`
      : `Resume recorded (revision ${version}), but the new setting is not confirmed. Refresh the page and verify the account before you go on.`;
  }
  if (next === "paused" || (pilot && next === "snapshot_only")) return `Stop unconfirmed (${code}). Use the emergency stop under “Stop trading” and check the broker app.`;
  return `The change is not confirmed (${code}). Refresh the page, then try again.`;
}

/** The level a link asks for: only an explicit ?tier=N or ?final=risk preselects one. */
function linkedTier(): RiskTierId | null {
  if (typeof window === "undefined") return null;
  const query = new URLSearchParams(window.location.search);
  const raw = query.get("tier");
  const index = raw !== null && /^\d+$/.test(raw) ? Number(raw) : query.get("final") === "risk" ? 0 : NaN;
  return RISK_TIERS[index]?.id ?? null;
}

const isMock = (load: Loadable<DeskResult<unknown>>) => load.state === "ready" && load.result.source === "mock";
const dataOf = <T,>(load: Loadable<DeskResult<T>>) => load.state === "ready" ? load.result.data : null;

export interface HomePageProps {
  api: DeskApi;
  t: DeskTranslate;
  route: DeskRoute;
  onRoute: (area: DeskArea, options?: { focus?: DeskFocus | null; account?: string | null }) => void;
  masked: boolean;
  /** The chosen theme, not the one the device resolves it to. */
  theme: ThemePreference;
  /** The configured zone, and whose clock the user chose. */
  consoleZone?: string;
  timeSource?: TimeSource;
  onTimeSource?: (source: TimeSource) => void;
  timeZone?: string;
  nowIso?: string;
  /** Changes when the shell asks for a reload of every read on the page. */
  refreshToken?: number;
  /** The shell already shows the daily-limit notice. */
  quotaShown?: boolean;
  /** The pause and stop controls. They stay mounted in one place, whatever else loads or fails. */
  controls?: ReactNode;
  stopOpen?: boolean;
  /** What the stop controls know about the programs; null when this sign-in does not see them. */
  trading?: TradingBrief | null;
  onToggleMask: () => void;
  onTheme: (theme: ThemePreference) => void;
  /** Reads every source of the console again, the trading status included. */
  onRefresh?: () => void;
  onTodo: (count: number | null) => void;
  /** The freshness of this page's own reads, for the shell's status dot. */
  onFreshness?: (reads: readonly FreshnessChipState[]) => void;
  onSignOut?: () => void;
  /** Who is signed in, when the session names a login. */
  userLogin?: string | null;
}

/** Owns the reads and writes of the console and lays them out in four areas; only the chosen one is visible. */
export function HomePage({ api, t, route, onRoute, masked, theme, timeZone, consoleZone = timeZone, timeSource = "console", onTimeSource, nowIso, refreshToken = 0, quotaShown = false, controls = null, stopOpen = false, trading = null, onRefresh, onToggleMask, onTheme, onTodo, onFreshness, onSignOut, userLogin = null }: HomePageProps) {
  const overview = useDeskLoad<DeskResult<N1Overview>>(() => api.overview(), [api]);
  const portfolio = useDeskLoad<DeskResult<PortfolioReport>>(() => api.portfolio(), [api]);
  const credentials = useDeskLoad<DeskResult<Credentials>>(() => api.credentials(), [api]);
  const ribbon = useDeskLoad<DeskResult<N1Ribbon>>(() => api.ribbon(), [api]);
  const accounts = useDeskLoad<DeskResult<N1Accounts>>(() => api.accounts(), [api]);
  const alertDelivery = useDeskLoad<DeskResult<AlertDelivery>>(() => api.alertDelivery(), [api]);
  // Foreign -> USD rates; a failed or missing read is empty, so nothing converts on a guess.
  const fx = useDeskLoad<Readonly<Record<string, string>>>(() => api.overviewFx ? api.overviewFx() : Promise.resolve({}), [api]);
  const usdRates = fx.load.state === "ready" ? fx.load.result : {};
  const accountsRead = accountsFreshness(accounts.load, overview.load);
  useHomeSync({
    reloads: [overview, portfolio, accounts, credentials, ribbon, alertDelivery, fx].map(read => read.reload),
    refreshToken, reads: [overviewFreshness(overview.load), accountsRead], onFreshness,
  });

  const [wanted, setWanted] = useState<PortfolioSeries["source"] | null>(null);
  const [hiddenNeeds, setHiddenNeeds] = useState<ReadonlySet<string>>(new Set());
  const [risk, setRisk] = useState<RiskState>(EMPTY_RISK);
  const [lossAccount, setLossAccount] = useState<string | null>(route.focus === "loss" ? route.account : null);
  // A link may preselect a level, but only together with the account it is for.
  const [pending, setPending] = useState<{ tier: RiskTierId; target: string } | null>(() => {
    const tier = linkedTier();
    return tier && route.account ? { tier, target: route.account } : null;
  });
  const [saving, setSaving] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [modeError, setModeError] = useState<{ target: string; text: string } | null>(null);
  const lastRow = useRef<N1BookRow | null>(null);

  const data = dataOf(overview.load);
  const report = dataOf(portfolio.load);
  const credentialsData = dataOf(credentials.load);
  const ribbonData = dataOf(ribbon.load);
  const mock = isMock(overview.load);
  const book = (data ? readValue(data.book) ?? [] : []).filter(row => !isPlatformRetired(row.platform));
  // A credentials read that failed or has not returned is unknown, never an empty list.
  const tokens = (credentialsData ? effectiveCredentialItems(credentialsData, nowIso) : []).filter(item => !isPlatformRetired(item.platform));
  const tokensReadAt = credentialsData?.generated_at ?? "";
  const listed = data ? readValue(data.needs_you) ?? [] : [];
  const dueTokens = listed.some(item => todoPlace(item, book)?.kind === "credentials") ? 0 : attentionCredentials(tokens, tokensReadAt).length;
  const todo = data ? todoCount({ needs: data.needs_you, hidden: hiddenNeeds, dueTokens }) : null;
  const count = stopOpen ? (todo ?? 0) + 1 : todo;
  useEffect(() => { onTodo(count); }, [count, onTodo]);

  // Each account's saved level comes from its own settings, never inferred from the page.
  const targets = book.map(row => row.target_id).join(",");
  useEffect(() => {
    if (!targets) return;
    let alive = true;
    if (!mock) setRisk(prev => ({ ...prev, loading: true, error: null }));
    void loadRiskState(targets.split(","), mock, loadAccountSettings).then(next => { if (alive) setRisk(next); });
    return () => { alive = false; };
  }, [targets, mock, refreshToken]);

  // A link to a place inside an area waits for the data, then moves there; a new area starts at its top.
  const ready = overview.load.state !== "loading";
  const shownArea = useRef(route.area);
  useEffect(() => {
    const place = route.focus && route.focus !== "controls" ? document.getElementById(`desk-${route.focus}`) : null;
    if (place) {
      place.scrollIntoView({ block: "start" });
      place.focus({ preventScroll: true });
    } else if (shownArea.current !== route.area) window.scrollTo(0, 0);
    shownArea.current = route.area;
  }, [route.area, route.focus, ready]);

  const openRow = route.area === "accounts" && route.account ? book.find(row => row.target_id === route.account) ?? null : null;
  const drawerOpen = route.area === "accounts" && route.account !== null && data !== null;
  if (openRow) lastRow.current = openRow;

  // The reviewed account stays the chosen one, also when its changes are paused after the save.
  const review = (tier: RiskTierId, target: string) => {
    setRisk(prev => ({ ...prev, error: null }));
    setLossAccount(target);
    setPending({ tier, target });
  };
  const saveTier = async () => {
    if (!pending) return;
    setSaving(true);
    try {
      // Save exactly the account the drawer names; without one the save refuses instead of widening.
      const result = await saveRiskTierSafely({ target: pending.target, tier: pending.tier, risk, mock, post: postJson, loadSettings: loadAccountSettings });
      setRisk(result.risk);
      if (result.ok) setPending(null);
    } finally {
      setSaving(false);
    }
  };

  const changeMode = async (targetId: string, mode: AccountModeId) => {
    if (mock) return;
    setModeBusy(true);
    setModeError(null);
    try {
      await postJson("/api/desk/observation-roles", { target_id: targetId, target_kind: "desk", observation_role: mode, request_id: crypto.randomUUID() });
      overview.reload();
    } catch (error) {
      const pilot = book.some(row => row.target_id === targetId && row.pilot_stop !== undefined) || (error instanceof Error && error.message.startsWith("pilot_"));
      if (pilot) overview.reload();
      setModeError({ target: targetId, text: modeErrorText(error, mode, pilot) });
    } finally {
      setModeBusy(false);
    }
  };

  const recordCashFlow = async (entry: CashFlowEntryInput) => {
    await postJson("/api/desk/cash-flows", { action: "add", ...entry });
    overview.reload();
    portfolio.reload();
  };
  const deleteCashFlow = async (targetId: string, id: string) => {
    await postJson("/api/desk/cash-flows", { action: "delete", target_id: targetId, id });
    overview.reload();
    portfolio.reload();
  };
  const savePaused = async (targetId: string) => {
    await postJson("/api/desk/observation-roles", { target_id: targetId, target_kind: "desk", observation_role: "paused" });
    overview.reload();
  };

  const quota = !quotaShown && (
    [overview, portfolio, accounts, credentials, ribbon, alertDelivery].some(({ load }) => load.state === "failed" && load.kind === "kv_daily_limit")
    || [data?.totals, data?.totals.runs_today, data?.book, ribbonData?.tape].some(read => read?.coverage.reasons.includes("kv_daily_limit"))
    || data?.owner_queue_12a?.errors.includes("kv_daily_limit")
    || data?.fleet_mode_summary?.reasons.includes("kv_daily_limit")
    || book.some(row => row.nav.status === "unknown" && row.nav.reason === "kv_daily_limit")
  );

  const base = data?.reporting_currency ?? report?.currency ?? "USD";
  const lines = data ? accountLines(book, data.dormant ?? [], base, usdRates, { name: accountName, isPaper: row => accountRoleBadge(row).kind === "paper" }) : [];
  const tokensFailed = credentials.load.state === "failed";
  const facts: HeadlineFacts = {
    overview: overview.load.state === "failed" && overview.load.kind === "contract" ? "contract" : overview.load.state,
    report: portfolio.load.state, series: report ? shownSeries(report, wanted).series : null, trading, stopOpen, todo,
    unchecked: tokensFailed || [accounts, ribbon, alertDelivery].some(({ load }) => load.state === "failed") || (data !== null && todoUnchecked(data.needs_you, tokensFailed)),
    late: [overviewFreshness(overview.load), accountsRead, effectiveRibbonFreshness(ribbon.load)].some(needsRefreshPrompt),
  };
  const refresh = onRefresh ?? (() => { for (const read of [overview, portfolio, accounts, credentials, ribbon, alertDelivery, fx]) read.reload(); });
  // Until the overview is read, the areas that need it say so with one retry each; the rest works on.
  const waiting = data ? null : <CaseLoading t={t} label={t("area.overview")} failed={overview.load.state === "failed"}
    contract={overview.load.state === "failed" && overview.load.kind === "contract"} message={t("area.unread")}
    startedAt={overview.load.state === "loading" ? overview.load.startedAt : undefined} onRetry={overview.reload} />;
  const tierRow = pending ? book.find(row => row.target_id === pending.target) ?? null : null;
  const reloading = overview.load.state === "ready" && overview.load.reloading === true;

  const areas: Record<DeskArea, ReactNode> = {
    overview: <>
      <Headline t={t} facts={facts} currency={base} hidden={masked} sample={mock ? <Sample /> : null} nowIso={nowIso} timeZone={timeZone} onRefresh={refresh} />
      {data ? <Todo t={t} needs={data.needs_you} hidden={hiddenNeeds} onHide={id => setHiddenNeeds(prev => new Set(prev).add(id))} book={book}
        dueTokens={dueTokens} tokensUnread={tokensFailed} said={headlineId(facts) === "unchecked"} decision={route.decision} onSavePaused={mock ? undefined : savePaused} /> : null}
      <Overview load={portfolio.load} onRetry={portfolio.reload} wanted={wanted} onWanted={setWanted} hidden={masked} ribbon={ribbonData} book={book} nowIso={nowIso} timeZone={timeZone} t={t} />
    </>,
    accounts: waiting ? <><h1>{t("area.accounts")}</h1>{waiting}</> : (
      <Accounts t={t} lines={lines} unread={data?.book.status === "unknown"} base={base} credentials={tokens} credentialsReadAt={tokensReadAt} hidden={masked}
        stale={needsRefreshPrompt(accountsRead)} sample={mock ? <Sample /> : null} nowIso={nowIso} timeZone={timeZone} />
    ),
    settings: <>
      <section id="desk-loss" tabIndex={-1} aria-labelledby="desk-loss-title">
        <header className="mrd-head"><h1 id="desk-loss-title">{t("set.loss_title")}</h1><div><p>{t("set.loss_body")}</p></div></header>
        {waiting ?? <LossSetting t={t} book={book} account={lossAccount} onAccount={setLossAccount} risk={risk} mock={mock} report={report} hidden={masked} onReview={review} />}
      </section>
      <section className="mrd-set" aria-labelledby="desk-parts-title">
        <h2 id="desk-parts-title">{t("set.parts_title")}</h2>
        <Parts t={t} report={report} intraday={trading?.intraday ?? null} />
      </section>
      <Connections t={t} items={tokens} readAt={tokensReadAt} timeZone={timeZone} unknown={credentials.load.state !== "ready"} sample={isMock(credentials.load)}
        expanded={route.focus === "tokens"} delivery={dataOf(alertDelivery.load)} onRotated={credentials.reload} />
      <Display t={t} theme={theme} onTheme={onTheme} masked={masked} onToggleMask={onToggleMask} consoleZone={consoleZone} timeSource={timeSource} onTimeSource={onTimeSource}
        onSignOut={onSignOut} userLogin={userLogin} />
    </>,
    activity: <Activity t={t} ribbon={ribbonData} totals={data?.totals ?? null} book={book} delivery={dataOf(alertDelivery.load)} report={report} hidden={masked}
      sample={isMock(ribbon.load) || isMock(alertDelivery.load)} nowIso={nowIso} timeZone={timeZone} />,
  };

  return (
    <>
      {quota ? <p role="alert">{t("read.reason.kv_daily_limit")}</p> : null}
      {reloading ? <p className="mrd-updating" role="status">{t("states.updating")}</p> : null}
      {DESK_AREAS.map(id => (
        <div key={id} className="mrd-area" data-area={id} hidden={route.area !== id}>{areas[id]}</div>
      ))}
      {controls ? (
        <Drawer id="desk-controls" open={route.area === "overview" && route.focus === "controls"} title={t("controls.title")} subtitle={t("controls.note")} onClose={() => onRoute("overview")}>
          {controls}
        </Drawer>
      ) : null}
      <AccountDrawer t={t} open={drawerOpen} row={openRow ?? (drawerOpen ? null : lastRow.current)} base={base} usdRates={usdRates} hidden={masked} timeZone={timeZone}
        mode={{ busy: modeBusy || reloading, error: modeError?.target === route.account ? modeError?.text ?? null : null, onChange: mock ? undefined : changeMode }}
        onLoadCashFlows={mock ? undefined : fetchAccountCashFlows} onRecordCashFlow={mock ? undefined : recordCashFlow} onDeleteCashFlow={mock ? undefined : deleteCashFlow}
        onClose={() => onRoute("accounts")} />
      <RiskChangeDrawer open={pending !== null && data !== null} targetName={tierRow ? accountName(tierRow) : pending?.target ?? "—"}
        from={pending ? risk.saved[pending.target] ?? null : null} to={pending?.tier ?? null} busy={saving} error={risk.error}
        blockedReason={riskBlockedReason({ mock, target: pending?.target ?? null, allowed: risk.allowed, loading: risk.loading })} onClose={() => setPending(null)} onConfirm={saveTier} />
    </>
  );
}
