import { useEffect, useMemo, useState } from "react";
import { loadAccountSettings } from "../../api/endpoints";
import { HttpError, postJson } from "../../api/client";
import { ConfirmDialog } from "./Drawer";
import type { DeskApi, DeskResult } from "../api/endpoints.ts";
import type { N1Accounts, N1BookRow, N1Overview, N1Performance, N1Ribbon } from "../contract/n1";
import { readValue } from "../api/n1.ts";
import type { AlertDelivery, Credentials } from "../contract/types";
import { deskText, type DeskTranslate } from "../i18n/index.ts";
import { useDeskLoad } from "../components/useDeskLoad.ts";
import { effectiveCredentialItems } from "./calendar.ts";
import { CaseLoading } from "./Loading";
import { loadHomeBenchmarks, parseBenchmarks, PORTFOLIO_COLOR } from "./benchmarks.ts";
import { Hero, BENCHMARKS } from "./Hero";
import { AccountsList } from "./AccountsList";
import { RiskCard, TokensCard } from "./SideCards";
import { AccountDrawer, approvalDestination, type ApprovalDestination, ApprovalsDrawer, CredentialsDrawer, RiskChangeDrawer, RunDrawer, SettingsDrawer } from "./Drawers";
import { accountName, adjustTotalsForRetiredUnobserved, observedDrawdownPercent, pendingApprovals, RISK_TIERS, windowCurve, type RangeId, type RiskTierId } from "./model";
import { isPlatformRetired } from "../../../../platform_adapters.js";
import type { ChartSeries } from "./Chart";
import type { HomeDrawer } from "../router";
import { accountsFreshness, overviewFreshness, readFreshness } from "./freshnessModel.ts";
import { asOfFrom } from "./asOf.ts";
import type { DrawdownBasis } from "./drawdownBasis.ts";
import { useHomeSync } from "./useHomeSync.ts";
import type { FreshnessChipState } from "../components/stateModel.ts";
import { EMPTY_RISK, loadRiskState, riskBlockedReason, saveRiskTierSafely, type RiskState } from "./risk";

const DEFAULT_BENCHMARKS = ["spx", "ndx"];

async function fetchAccountCashFlows(targetId: string) {
  if (typeof fetch !== "function") return { targetId, flows: [] };
  const res = await fetch(`/api/desk/cash-flows?target_id=${encodeURIComponent(targetId)}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const body = await res.json() as { ok?: boolean; target_id?: string; flows?: import("./CashFlowsSection").StoredCashFlow[] };
  return {
    targetId: typeof body?.target_id === "string" && body.target_id ? body.target_id : targetId,
    flows: Array.isArray(body?.flows) ? body.flows : [],
  };
}

export function HomePage({ api, t, quotaShown, masked, theme, drawer, drawerAccount, drawerDecision = null, timeZone, nowIso, refreshToken = 0, onToggleMask, onDrawer, onCloseDrawer, onTheme, onApprovals, onFreshness, onSignOut }: {
  api: DeskApi;
  quotaShown?: boolean;
  t: DeskTranslate;
  masked: boolean;
  theme: "light" | "dark";
  drawer: HomeDrawer;
  drawerAccount: string | null;
  drawerDecision?: string | null;
  timeZone?: string;
  nowIso?: string;
  /** Changes when the shell asks for a reload of every read on the page. */
  refreshToken?: number;
  onToggleMask?: () => void;
  onDrawer: (drawer: HomeDrawer, account?: string | null) => void;
  onCloseDrawer: () => void;
  onTheme: (theme: "light" | "dark") => void;
  onApprovals: (count: number | null) => void;
  /** The freshness of this page's own reads, for the shell's status dot. */
  onFreshness?: (reads: readonly FreshnessChipState[]) => void;
  onSignOut?: () => void;
}) {
  const overview = useDeskLoad<DeskResult<N1Overview>>(() => api.overview(), [api]);
  const credentials = useDeskLoad<DeskResult<Credentials>>(() => api.credentials(), [api]);
  const performance = useDeskLoad<DeskResult<N1Performance>>(() => api.performance(), [api]);
  const ribbon = useDeskLoad<DeskResult<N1Ribbon>>(() => api.ribbon(), [api]);
  const accounts = useDeskLoad<DeskResult<N1Accounts>>(() => api.accounts(), [api]);
  const alertDelivery = useDeskLoad<DeskResult<AlertDelivery>>(() => api.alertDelivery(), [api]);
  // Foreign -> USD rates for the observed live total; a failed or missing read is empty (fails closed).
  const fx = useDeskLoad<Readonly<Record<string, string>>>(() => api.overviewFx ? api.overviewFx() : Promise.resolve({}), [api]);
  const usdRates = fx.load.state === "ready" && fx.load.result ? fx.load.result : {};
  const overviewRead = overviewFreshness(overview.load);
  const accountsRead = accountsFreshness(accounts.load, overview.load);
  useHomeSync({
    reloads: [overview.reload, accounts.reload, credentials.reload, performance.reload, ribbon.reload, alertDelivery.reload, fx.reload],
    refreshToken, reads: [overviewRead, accountsRead], onFreshness,
  });

  const [selected, setSelected] = useState<string | null>(null);
  const [range, setRange] = useState<RangeId>("1Y");
  const [benchmarks, setBenchmarks] = useState<string[]>([...DEFAULT_BENCHMARKS]);
  const [benchmarkModel, setBenchmarkModel] = useState<ReturnType<typeof parseBenchmarks>>(null);
  const [risk, setRisk] = useState<RiskState>(EMPTY_RISK);
  const [pending, setPending] = useState<{ tier: RiskTierId; target: string | null } | null>(() => {
    if (typeof window === "undefined") return null;
    const query = new URLSearchParams(window.location.search);
    // Only an explicit ?tier=N opens the risk drawer; an absent parameter is not tier 0.
    const raw = query.get("tier");
    const index = raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
    // A route-opened drawer targets the account in the route; no account there means none was chosen.
    const routeTarget = query.get("acctd") || query.get("acct") || null;
    if (Number.isInteger(index) && RISK_TIERS[index]) return { tier: RISK_TIERS[index].id, target: routeTarget };
    if (query.get("final") === "risk") return { tier: RISK_TIERS[0].id, target: routeTarget };
    return null;
  });
  const [saving, setSaving] = useState(false);
  const [switchBusyTarget, setSwitchBusyTarget] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [resume, setResume] = useState<{ targetId: string; revision: number } | null>(null);
  const [dismissedNeeds, setDismissedNeeds] = useState<ReadonlySet<string>>(new Set());

  const overviewData = overview.load.state === "ready" ? overview.load.result.data : null;
  const credentialsData = credentials.load.state === "ready" ? credentials.load.result.data : null;
  const performanceData = performance.load.state === "ready" ? performance.load.result.data : null;
  const ribbonData = ribbon.load.state === "ready" ? ribbon.load.result.data : null;
  const rawBook: N1BookRow[] = overviewData ? (readValue(overviewData.book) ?? []) : [];
  const book: N1BookRow[] = rawBook.filter(row => !isPlatformRetired(row.platform));
  const mock = overview.load.state === "ready" && overview.load.result.source === "mock";
  // Each endpoint carries its own source: a live overview does not make the others live.
  const sourceIsMock = (load: { load: { state: string; result?: { source: string } } }) => load.load.state === "ready" && load.load.result?.source === "mock";
  const credentialsMock = sourceIsMock(credentials);
  const performanceMock = sourceIsMock(performance);
  const ribbonMock = sourceIsMock(ribbon);
  // A credentials read that failed or has not returned is unknown, never an empty list.
  const credentialsUnknown = credentials.load.state !== "ready";
  const items = (credentialsData ? effectiveCredentialItems(credentialsData, nowIso) : []).filter(item => !isPlatformRetired(item.platform));
  const needsRead = overviewData ? readValue(overviewData.needs_you) : null;
  // The badge counts what the drawer still lists: items hidden for now are not pending on this page.
  const approvalCount = pendingApprovals(needsRead, dismissedNeeds);
  useEffect(() => { onApprovals(approvalCount); }, [approvalCount, onApprovals]);

  const equity = performanceData ? readValue(performanceData.equity) : null;
  const observedPortfolio = performanceData?.observed_curves?.portfolio ?? null;
  const observedSelected = selected ? (performanceData?.observed_curves?.by_target?.[selected] ?? null) : null;
  const displaySeries = useMemo(() => {
    if (selected) {
      return observedSelected && observedSelected.dates.length >= 2
        ? { dates: observedSelected.dates, portfolio_indexed: observedSelected.indexed, unadjusted: observedSelected.basis !== "cash_flow_adjusted", source: "observed" as const }
        : null;
    }
    if (equity && equity.dates.length >= 2) {
      return { dates: equity.dates, portfolio_indexed: equity.portfolio_indexed, unadjusted: false, source: "equity" as const };
    }
    if (observedPortfolio && observedPortfolio.dates.length >= 2) {
      return { dates: observedPortfolio.dates, portfolio_indexed: observedPortfolio.indexed, unadjusted: observedPortfolio.basis !== "cash_flow_adjusted", source: "observed" as const };
    }
    return null;
  }, [selected, observedSelected, equity, observedPortfolio]);

  // Load benchmark ETF curves for the active display curve window (live or mock).
  const perfSource = performance.load.state === "ready" ? performance.load.result.source : null;
  const perfScenario = performance.load.state === "ready" ? performance.load.result.scenario : null;
  useEffect(() => {
    let alive = true;
    loadHomeBenchmarks(api, displaySeries, perfSource, perfScenario).then(result => {
      if (alive) setBenchmarkModel(result.phase === "ready" ? result.model : null);
    });
    return () => { alive = false; };
  }, [api, perfSource, perfScenario, displaySeries]);

  // Risk preference: read each account's saved value, never inferred from the page.
  useEffect(() => {
    if (!book.length) return;
    let alive = true;
    if (!mock) setRisk(prev => ({ ...prev, loading: true, error: null }));
    loadRiskState(book.map(row => row.target_id), mock, loadAccountSettings).then(next => { if (alive) setRisk(next); });
    return () => { alive = false; };
  }, [book.length, mock, book.map(row => row.target_id).join(",")]);

  const curve = displaySeries ? windowCurve(displaySeries, range) : null;
  const observedDrawdownPct = useMemo(() => observedDrawdownPercent(displaySeries?.portfolio_indexed), [displaySeries]);
  const drawdownBasis: DrawdownBasis | null = displaySeries ? { source: displaySeries.source, scope: selected ? "account" : "portfolio", unadjusted: displaySeries.unadjusted } : null;
  const displayTotals = useMemo(
    () => (overviewData ? adjustTotalsForRetiredUnobserved(overviewData.totals, rawBook, isPlatformRetired) : null),
    [overviewData, rawBook],
  );
  const yearPct = useMemo(() => {
    if (!displaySeries || displaySeries.dates.length < 2) return null;
    const lastDate = displaySeries.dates[displaySeries.dates.length - 1];
    const yearStart = `${lastDate.slice(0, 4)}-01-01`;
    const firstIndex = Math.max(0, displaySeries.dates.findIndex(date => date >= yearStart));
    const first = Number(displaySeries.portfolio_indexed[firstIndex]);
    const last = Number(displaySeries.portfolio_indexed[displaySeries.portfolio_indexed.length - 1]);
    return Number.isFinite(first) && first !== 0 ? (last / first - 1) * 100 : null;
  }, [displaySeries]);

  const lines = useMemo<ChartSeries[]>(() => {
    if (!curve) return [];
    const activeRow = selected ? book.find(item => item.target_id === selected) ?? null : null;
    const primaryLabel = activeRow ? accountName(activeRow) : "Portfolio";
    const out: ChartSeries[] = [{ id: "me", label: primaryLabel, color: PORTFOLIO_COLOR, points: curve.dates.map((date, index) => ({ date, value: curve.values[index] })) }];
    if (benchmarkModel) {
      for (const option of BENCHMARKS) {
        if (!benchmarks.includes(option.id) || !(option.id in benchmarkModel.series)) continue;
        const series = benchmarkModel.series[option.id as keyof typeof benchmarkModel.series];
        const visible = series.points.filter(point => point.date >= curve.dates[0] && point.date <= curve.dates[curve.dates.length - 1]);
        if (visible.length < 2) continue;
        const base = 1 + visible[0].value;
        out.push({
          id: option.id, label: option.en, color: option.color, dash: option.id === "ndx" ? "7 4" : option.id === "rut" ? "2 4" : undefined,
          points: visible.map(point => ({ date: point.date, value: ((1 + point.value) / base) * 100 })),
        });
      }
    }
    return out;
  }, [curve, benchmarkModel, benchmarks, selected, book]);

  if (overview.load.state === "loading") return <CaseLoading t={t} label="Overview" onRetry={overview.reload} />;
  const quotaReached = !quotaShown && (
    [overview, accounts, credentials, performance, ribbon, alertDelivery].some(({ load }) => load.state === "failed" && load.kind === "kv_daily_limit")
    || [overviewData?.totals, overviewData?.totals.runs_today, overviewData?.book, performanceData?.equity, ribbonData?.tape]
      .some(read => read?.coverage.reasons.includes("kv_daily_limit"))
    || overviewData?.owner_queue_12a?.errors.includes("kv_daily_limit")
    || overviewData?.fleet_mode_summary?.reasons.includes("kv_daily_limit")
    || rawBook.some(row => row.nav.status === "unknown" && row.nav.reason === "kv_daily_limit")
  );
  const notice = quotaReached && <p role="alert">{t("read.reason.kv_daily_limit")}</p>;
  if (overview.load.state === "failed" || !overviewData) return <>{notice}
    <CaseLoading t={t} label="Overview" failed contract={overview.load.state === "failed" && overview.load.kind === "contract"} onRetry={overview.reload} />
  </>;

  const selectedRow = selected ? book.find(row => row.target_id === selected) ?? null : null;
  const drawerName = drawerAccount ? book.find(row => row.target_id === drawerAccount) ?? selectedRow
    : selectedRow ?? (drawer === "acct" ? book[0] ?? null : null);
  const approvalNeeds = readValue(overviewData.needs_you) ?? [];
  const visibleNeeds = approvalNeeds.filter(item => !dismissedNeeds.has(item.id));
  const blockedReason = riskBlockedReason({ mock, target: selected, allowed: risk.allowed, loading: risk.loading });
  // A pending change keeps its own target, including an explicit null (all accounts), which the save refuses.
  const drawerTarget = pending ? pending.target : (drawerAccount ?? selected);
  const commonTier = (() => {
    const values = book.map(row => risk.saved[row.target_id]).filter(Boolean);
    return values.length > 0 && new Set(values).size === 1 ? values[0] : null;
  })();

  const pickTier = (tier: RiskTierId, target: string | null) => {
    if (target ? !risk.allowed[target] : !Object.values(risk.allowed).some(Boolean)) return;
    setPending({ tier, target });
    onDrawer("risk", target);
  };

  const saveTier = async () => {
    if (!pending) return;
    setSaving(true);
    try {
      // Save exactly the account the drawer names; with none selected the save refuses instead of widening.
      const result = await saveRiskTierSafely({ target: drawerTarget, tier: pending.tier, risk, mock, post: postJson, loadSettings: loadAccountSettings });
      setRisk(result.risk);
      if (result.ok) {
        setPending(null);
        onCloseDrawer();
      }
    } finally {
      setSaving(false);
    }
  };

  const toggleSwitch = async (targetId: string, nextRole: "snapshot_only" | "paused" | "active", revision?: number) => {
    if (mock) return;
    setSwitchBusyTarget(targetId);
    setSwitchError(null);
    try {
      await postJson("/api/desk/observation-roles", {
        target_id: targetId, target_kind: "desk", observation_role: nextRole, request_id: crypto.randomUUID(),
        ...(revision === undefined ? {} : {
          action: "resume", expected_stop_revision: revision, reconciled: true, incident_closed: true,
        }),
      });
      overview.reload();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const receipt = error instanceof HttpError ? error.payload as { stop_revision?: number; halted?: boolean } : null;
      const version = receipt?.stop_revision;
      const validVersion = version !== undefined && Number.isSafeInteger(version) && version > 0;
      const pilot = msg.startsWith("pilot_") || book.some(row => row.target_id === targetId && row.pilot_stop !== undefined);
      if (pilot && msg !== "pilot_resume_required") overview.reload();
      if (msg === "pilot_resume_required" && validVersion) {
        setResume({ targetId, revision: version });
      } else if (msg === "pilot_role_write_unconfirmed" && !validVersion) {
        setSwitchError(nextRole === "active"
          ? "Role write unconfirmed. Invalid stop revision. Verify before continuing."
          : "Role write unconfirmed. Invalid stop revision. Follow the emergency stop procedure. Verify the account state.");
      } else if (msg === "pilot_role_write_unconfirmed") {
        setSwitchError(receipt?.halted
          ? `Stop saved (revision ${version}). Role write unconfirmed. Verify the account state.`
          : `Resume recorded (revision ${version}). Role write unconfirmed. Verify before continuing.`);
      } else if (nextRole === "paused" || (pilot && nextRole === "snapshot_only")) {
        setSwitchError(`Stop unconfirmed. Follow the emergency stop procedure (${msg}).`);
      } else {
        setSwitchError(`Failed to update switch (${msg})`);
      }
    } finally {
      setSwitchBusyTarget(null);
    }
  };

  const recordCashFlow = async (entry: { target_id: string; date: string; type: "deposit" | "withdrawal"; amount: number; currency: string; note?: string; fx_conversion?: { to: string; rate: number } }) => {
    if (mock) return;
    await postJson("/api/desk/cash-flows", { action: "add", ...entry });
    overview.reload();
    performance.reload();
  };

  const deleteCashFlow = async (targetId: string, id: string) => {
    if (mock) return;
    await postJson("/api/desk/cash-flows", { action: "delete", target_id: targetId, id });
    overview.reload();
    performance.reload();
  };

  const pauseDormantTarget = async (targetId: string) => {
    if (mock) return;
    await postJson("/api/desk/observation-roles", {
      target_id: targetId,
      target_kind: "desk",
      observation_role: "paused",
    });
    overview.reload();
  };

  const review = (to: NonNullable<ApprovalDestination>) => to.kind === "credentials" ? onDrawer("cred") : onDrawer("acct", to.target);
  const readAt = credentialsData?.generated_at ?? "";
  const overviewAsOf = asOfFrom(overviewData.freshness, nowIso);
  const accountsFresh = readFreshness(accountsRead);
  const accountsAsOf = accountsFresh ? asOfFrom(accountsFresh, nowIso) : null;

  return (
    <div className="mrd-v5page">
      {notice}
      <h1 className="mrd-sr-only">{t("home.title")}</h1>
      <div className="mrd-v5cols">
      <div className="mrd-v5lead">
      <Hero
        book={book} selected={selected} onSelect={setSelected}
        totals={displayTotals ?? overviewData.totals} reportingCurrency={overviewData.reporting_currency}
        asOf={overviewAsOf} timeZone={timeZone} freshness={overviewData.freshness} range={range} onRange={setRange}
        selectedBenchmarks={benchmarks}
        onToggleBenchmark={id => setBenchmarks(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id])}
        lines={lines} yearPct={yearPct}
        unadjustedCurve={Boolean(displaySeries?.unadjusted)}
        unadjustedDay={selectedRow ? Boolean((observedSelected?.day_change && observedSelected.basis !== "cash_flow_adjusted") || (!observedSelected && selectedRow.return_basis === "nav_change_unadjusted")) : Boolean(displaySeries?.unadjusted)}
        hideAmounts={masked} sample={performanceMock} bookUnknown={overviewData.book.status === "unknown"} usdRates={usdRates} menuOpen={typeof window !== "undefined" && new URLSearchParams(window.location.search).get("menu") === "1"}
      />
        <AccountsList dormant={overviewData.dormant} asOf={accountsAsOf} timeZone={timeZone} book={book} credentials={items} credentialsReadAt={readAt} credentialsUnknown={credentialsUnknown} hideAmounts={masked} usdRates={usdRates} onOpen={target => onDrawer("acct", target)} />
      </div>
        <div className="mrd-v5side">
      {visibleNeeds.length > 0 ? (
        <section className="mrd-v5approvals" aria-labelledby="mrd-home-approvals">
          <h3 id="mrd-home-approvals">{`${visibleNeeds.length} things need your decision`}</h3>
          {visibleNeeds.map(item => (
            <div key={item.id} className="mrd-v5ap">
              <div className="mrd-v5ap-copy">
                <b>{deskText(item.title)}</b>
                <p>{deskText(item.detail)}</p>
              </div>
              <div className="mrd-v5ap-acts">
                <button type="button" className="mrd-v5pill" onClick={() => setDismissedNeeds(prev => new Set(prev).add(item.id))}>Defer</button>
                <button type="button" className="mrd-v5pill mrd-v5solid" onClick={() => { const to = approvalDestination(item, book); if (to) review(to); else onDrawer("appr"); }}>Review</button>
              </div>
            </div>
          ))}
        </section>
      ) : null}
          <h2 className="mrd-v5sec mrd-v5side-sec">Risk and settings</h2>
          <RiskCard book={book} selected={selected} tiers={risk.saved} gateOpen={Object.values(risk.allowed).some(Boolean) && !risk.loading && !mock} blockedReason={blockedReason} notice={selected ? risk.notices[selected] ?? null : null}
            totals={overviewData.totals} observedDrawdownPct={observedDrawdownPct} drawdownBasis={drawdownBasis} asOf={overviewAsOf} timeZone={timeZone} onPick={pickTier} />
          <TokensCard items={items} readAt={readAt} timeZone={timeZone} unknown={credentialsUnknown} sample={credentialsMock} onOpen={() => onDrawer("cred")} />
        </div>
      </div>

      <AccountDrawer open={drawer === "acct"} row={drawerName} credentials={items} readAt={readAt} timeZone={timeZone} hideAmounts={masked} usdRates={usdRates}
        onLoadCashFlows={mock ? undefined : fetchAccountCashFlows}
        onRecordCashFlow={mock ? undefined : recordCashFlow}
        onDeleteCashFlow={mock ? undefined : deleteCashFlow}
        onClose={onCloseDrawer} onOpenCred={() => onDrawer("cred")} />
      <CredentialsDrawer open={drawer === "cred"} items={items} readAt={readAt} timeZone={timeZone} unknown={credentialsUnknown} sample={credentialsMock} onRotated={credentials.reload} onClose={onCloseDrawer} />
      <ApprovalsDrawer open={drawer === "appr"} needs={visibleNeeds} highlightedDecisionId={drawerDecision} sample={mock} onHide={id => setDismissedNeeds(prev => new Set(prev).add(id))} onPauseDormant={mock ? undefined : pauseDormantTarget} book={book} onReview={review} onClose={onCloseDrawer} />
      <RunDrawer open={drawer === "run"} ribbon={ribbonData} totals={overviewData.totals} accounts={book}
        alerts={null}
        logs={null}
        alertDelivery={alertDelivery.load.state === "ready" ? alertDelivery.load.result.data : null}
        alertDeliveryMock={alertDelivery.load.state === "ready" && alertDelivery.load.result.source === "mock"}
        ribbonMock={ribbonMock}
        nowIso={nowIso}
        timeZone={timeZone} onClose={onCloseDrawer} />
      <SettingsDrawer open={drawer === "pref"} theme={theme}
        masked={masked} onToggleMask={onToggleMask} onOpenRun={() => onDrawer("run")} onOpenApprovals={() => onDrawer("appr")} onOpenCred={() => onDrawer("cred")} approvals={approvalCount}
        liveSettings={mock ? null : { selectedTarget: selected, book, settingsByTarget: risk.settings }}
        onToggleSwitch={mock ? undefined : toggleSwitch} switchBusyTarget={switchBusyTarget} switchError={switchError}
        onTheme={onTheme} onSignOut={onSignOut} onClose={onCloseDrawer} />
      <ConfirmDialog open={resume !== null}
        title="Resume the pilot account?"
        body={`Stop revision ${resume?.revision}. Confirm reconciliation is complete, the incident is closed and recovery is approved.`}
        confirmLabel="Confirm resume" confirmClass="mrd-v5act-resume" cancelLabel="Cancel"
        onCancel={() => setResume(null)} onConfirm={() => {
          if (resume) void toggleSwitch(resume.targetId, "active", resume.revision);
          setResume(null);
        }} />
      <RiskChangeDrawer open={drawer === "risk"} targetName={drawerTarget ? (() => { const target = book.find(row => row.target_id === drawerTarget); return target ? accountName(target) : drawerTarget; })() : "All accounts"}
        from={drawerTarget ? risk.saved[drawerTarget] ?? null : commonTier} to={pending?.tier ?? null} busy={saving} error={risk.error}
        blockedReason={riskBlockedReason({ mock, target: drawerTarget, allowed: risk.allowed, loading: risk.loading })} onClose={() => { setPending(null); onCloseDrawer(); }} onConfirm={saveTier} />
      {risk.loading ? <p className="mrd-v5sr" role="status">Reading risk levels</p> : null}
    </div>
  );
}
