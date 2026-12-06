import { useEffect, useMemo, useState } from "react";
import type { Language } from "../../lib/prefs";
import { loadAccountSettings } from "../../api/endpoints";
import { postJson } from "../../api/client";
import type { DeskApi, DeskResult } from "../api/endpoints.ts";
import type { N1BookRow, N1Overview, N1Performance, N1Ribbon } from "../contract/n1";
import { readValue } from "../api/n1.ts";
import type { Alerts, Credentials, Logs } from "../contract/types";
import { deskText, type DeskTranslate } from "../i18n/index.ts";
import { useDeskLoad } from "../components/useDeskLoad.ts";
import { effectiveCredentialItems } from "./calendar.ts";
import { CaseLoading } from "./Loading";
import { loadHomeBenchmarks, parseBenchmarks, PORTFOLIO_COLOR } from "./benchmarks.ts";
import { Hero, BENCHMARKS } from "./Hero";
import { AccountsList } from "./AccountsList";
import { RiskCard, TokensCard } from "./SideCards";
import { AccountDrawer, ApprovalsDrawer, CredentialsDrawer, RiskChangeDrawer, RunDrawer, SettingsDrawer } from "./Drawers";
import { accountName, historyStartText, observedDrawdownPercent, pendingApprovals, RISK_TIERS, windowCurve, type RangeId, type RiskTierId } from "./model";
import { isPlatformRetired } from "../../../../platform_adapters.js";
import type { ChartSeries } from "./Chart";
import type { HomeDrawer } from "../router";
import { EMPTY_RISK, loadRiskState, riskBlockedReason, saveRiskTierSafely, type RiskState } from "./risk";

const DEFAULT_BENCHMARKS = ["spx", "ndx"];

export function HomePage({ api, t, language, masked, theme, drawer, drawerAccount, timeZone, nowIso, onToggleMask, onDrawer, onCloseDrawer, onTheme, onLanguage, onApprovals }: {
  api: DeskApi;
  t: DeskTranslate;
  language: Language;
  masked: boolean;
  theme: "light" | "dark";
  drawer: HomeDrawer;
  drawerAccount: string | null;
  timeZone?: string;
  nowIso?: string;
  onToggleMask?: () => void;
  onDrawer: (drawer: HomeDrawer, account?: string | null) => void;
  onCloseDrawer: () => void;
  onTheme: (theme: "light" | "dark") => void;
  onLanguage: (language: Language) => void;
  onApprovals: (count: number | null) => void;
}) {
  const zh = language === "zh";
  const overview = useDeskLoad<DeskResult<N1Overview>>(() => api.overview(), [api]);
  const credentials = useDeskLoad<DeskResult<Credentials>>(() => api.credentials(), [api]);
  const performance = useDeskLoad<DeskResult<N1Performance>>(() => api.performance(), [api]);
  const ribbon = useDeskLoad<DeskResult<N1Ribbon>>(() => api.ribbon(), [api]);
  const alerts = useDeskLoad<DeskResult<Alerts>>(() => api.alerts(), [api]);
  const logs = useDeskLoad<DeskResult<Logs>>(() => api.logs(), [api]);
  // Foreign -> USD rates for the observed live total; a failed or missing read is empty (fails closed).
  const fx = useDeskLoad<Readonly<Record<string, string>>>(() => api.overviewFx ? api.overviewFx() : Promise.resolve({}), [api]);
  const usdRates = fx.load.state === "ready" && fx.load.result ? fx.load.result : {};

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
  const [dismissedNeeds, setDismissedNeeds] = useState<ReadonlySet<string>>(new Set());
  // Language changes are owned by DeskApp; the settings drawer only calls back.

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
  const items = (credentialsData ? effectiveCredentialItems(credentialsData) : []).filter(item => !isPlatformRetired(item.platform));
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
        ? { dates: observedSelected.dates, portfolio_indexed: observedSelected.indexed, unadjusted: true }
        : null;
    }
    if (equity && equity.dates.length >= 2) {
      return { dates: equity.dates, portfolio_indexed: equity.portfolio_indexed, unadjusted: false };
    }
    if (observedPortfolio && observedPortfolio.dates.length >= 2) {
      return { dates: observedPortfolio.dates, portfolio_indexed: observedPortfolio.indexed, unadjusted: true };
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
  const retiredUnobservedLive = useMemo(() => rawBook.filter(row => {
    if (!isPlatformRetired(row.platform)) return false;
    const isPaper = row.execution_mode === "paper"
      || (row.mode.status === "known" && row.mode.value === "paper")
      || row.account_ref.trim().toLowerCase() === "paper";
    return !isPaper && row.nav.status === "unknown";
  }).length, [rawBook]);
  const displayTotals = useMemo<N1Overview["totals"] | null>(() => {
    if (!overviewData) return null;
    if (retiredUnobservedLive <= 0) return overviewData.totals;
    const t = overviewData.totals;
    const obs = t.observed_live;
    return {
      ...t,
      coverage: {
        ...t.coverage,
        total: t.coverage.total !== null ? Math.max(t.coverage.included, t.coverage.total - retiredUnobservedLive) : null,
      },
      ...(obs ? {
        observed_live: {
          ...obs,
          eligible: Math.max(obs.included, obs.eligible - retiredUnobservedLive),
        },
      } : {}),
    };
  }, [overviewData, retiredUnobservedLive]);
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
    const out: ChartSeries[] = [{ id: "me", label: zh ? "组合" : "Portfolio", color: PORTFOLIO_COLOR, points: curve.dates.map((date, index) => ({ date, value: curve.values[index] })) }];
    if (benchmarkModel) {
      for (const option of BENCHMARKS) {
        if (!benchmarks.includes(option.id) || !(option.id in benchmarkModel.series)) continue;
        const series = benchmarkModel.series[option.id as keyof typeof benchmarkModel.series];
        const visible = series.points.filter(point => point.date >= curve.dates[0] && point.date <= curve.dates[curve.dates.length - 1]);
        if (visible.length < 2) continue;
        const base = 1 + visible[0].value;
        out.push({
          id: option.id, label: zh ? option.zh : option.en, color: option.color, dash: option.id === "ndx" ? "7 4" : option.id === "rut" ? "2 4" : undefined,
          points: visible.map(point => ({ date: point.date, value: ((1 + point.value) / base) * 100 })),
        });
      }
    }
    return out;
  }, [curve, benchmarkModel, benchmarks, zh]);

  const historyNote = (() => {
    if (displaySeries?.unadjusted && curve) {
      const totalDays = displaySeries.dates.length;
      const startPart = curve.clippedByHistory
        ? (zh ? `当前共 ${totalDays} 个观测日（始于 ${historyStartText(curve.historyStart, true)}），所选区间已展示全部数据；` : `${totalDays} observed days since ${historyStartText(curve.historyStart, false)}; showing all available records; `)
        : "";
      return zh
        ? `${startPart}净值变化走势（基期 100，未剔除出入金）；年化收益、夏普比率待满 1 年后显示。`
        : `${startPart}NAV change index (base 100, unadjusted for cash flows); annualised return and Sharpe require 1 year of records.`;
    }
    if (curve?.clippedByHistory) {
      return zh
        ? `数据从 ${historyStartText(curve.historyStart, true)}，图上显示现有的全部数据。`
        : `Records start in ${historyStartText(curve.historyStart, false)}; the chart shows all of them.`;
    }
    return null;
  })();

  if (overview.load.state === "loading") return <CaseLoading t={t} label={zh ? "总览" : "Overview"} onRetry={overview.reload} />;
  if (overview.load.state === "failed" || !overviewData) return <CaseLoading t={t} label={zh ? "总览" : "Overview"} failed onRetry={overview.reload} />;

  const selectedRow = selected ? book.find(row => row.target_id === selected) ?? null : null;
  const drawerName = drawerAccount ? book.find(row => row.target_id === drawerAccount) ?? selectedRow
    : selectedRow ?? (drawer === "acct" ? book[0] ?? null : null);
  const approvalNeeds = readValue(overviewData.needs_you) ?? [];
  const visibleNeeds = approvalNeeds.filter(item => !dismissedNeeds.has(item.id));
  const blockedReason = riskBlockedReason({ mock, target: selected, allowed: risk.allowed, loading: risk.loading, zh });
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
      const result = await saveRiskTierSafely({ target: drawerTarget, tier: pending.tier, risk, mock, zh, post: postJson, loadSettings: loadAccountSettings });
      setRisk(result.risk);
      if (result.ok) {
        setPending(null);
        onCloseDrawer();
      }
    } finally {
      setSaving(false);
    }
  };

  const readAt = credentialsData?.generated_at ?? "";

  return (
    <div className="mrd-v5page">
      {visibleNeeds.length > 0 ? (
        <section className="mrd-v5approvals" aria-labelledby="mrd-home-approvals">
          <h3 id="mrd-home-approvals">{zh ? `${visibleNeeds.length} 件事等你决定` : `${visibleNeeds.length} things need your decision`}</h3>
          {visibleNeeds.map(item => (
            <div key={item.id} className="mrd-v5ap">
              <div className="mrd-v5ap-copy">
                <b>{deskText(language, item.title)}</b>
                <p>{deskText(language, item.detail)}</p>
              </div>
              <div className="mrd-v5ap-acts">
                <button type="button" className="mrd-v5pill" onClick={() => setDismissedNeeds(prev => new Set(prev).add(item.id))}>{zh ? "暂缓" : "Defer"}</button>
                <button type="button" className="mrd-v5pill mrd-v5solid" onClick={() => { if (item.action.route.includes("credential")) onDrawer("cred"); else onDrawer("appr"); }}>{zh ? "确认" : "Confirm"}</button>
              </div>
            </div>
          ))}
        </section>
      ) : null}
      <Hero
        book={book} selected={selected} onSelect={setSelected}
        totals={displayTotals ?? overviewData.totals} reportingCurrency={overviewData.reporting_currency}
        freshness={overviewData.freshness} range={range} onRange={setRange}
        selectedBenchmarks={benchmarks}
        onToggleBenchmark={id => setBenchmarks(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id])}
        lines={lines} yearPct={yearPct}
        unadjustedCurve={Boolean(displaySeries?.unadjusted)}
        unadjustedDay={selectedRow ? Boolean(observedSelected?.day_change || selectedRow.return_basis === "nav_change_unadjusted") : Boolean(displaySeries?.unadjusted)}
        historyNote={historyNote}
        hideAmounts={masked} sample={performanceMock} bookUnknown={overviewData.book.status === "unknown"} usdRates={usdRates} language={language} menuOpen={typeof window !== "undefined" && new URLSearchParams(window.location.search).get("menu") === "1"}
      />
      <div className="mrd-v5cols">
        <AccountsList book={book} credentials={items} credentialsReadAt={readAt} credentialsUnknown={credentialsUnknown} hideAmounts={masked} usdRates={usdRates} language={language} onOpen={target => onDrawer("acct", target)} />
        <div className="mrd-v5side">
          <h2 className="mrd-v5sec mrd-v5side-sec">{zh ? "风险与设置" : "Risk and settings"}</h2>
          <RiskCard book={book} selected={selected} tiers={risk.saved} gateOpen={Object.values(risk.allowed).some(Boolean) && !risk.loading && !mock} blockedReason={blockedReason} notice={selected ? risk.notices[selected] ?? null : null}
            totals={overviewData.totals} observedDrawdownPct={observedDrawdownPct} language={language} onPick={pickTier} />
          <TokensCard items={items} readAt={readAt} language={language} timeZone={timeZone} unknown={credentialsUnknown} sample={credentialsMock} onOpen={() => onDrawer("cred")} />
        </div>
      </div>

      <AccountDrawer open={drawer === "acct"} row={drawerName} credentials={items} readAt={readAt} language={language} timeZone={timeZone} hideAmounts={masked} usdRates={usdRates}
        onClose={onCloseDrawer} onOpenCred={() => onDrawer("cred")} />
      <CredentialsDrawer open={drawer === "cred"} items={items} readAt={readAt} language={language} timeZone={timeZone} unknown={credentialsUnknown} sample={credentialsMock} onClose={onCloseDrawer} />
      <ApprovalsDrawer open={drawer === "appr"} needs={visibleNeeds} sample={mock} onHide={id => setDismissedNeeds(prev => new Set(prev).add(id))} language={language}
        onClose={onCloseDrawer} onOpenCred={() => onDrawer("cred")} />
      <RunDrawer open={drawer === "run"} ribbon={ribbonData} totals={overviewData.totals} accounts={book}
        alerts={alerts.load.state === "ready" ? alerts.load.result.data : null}
        logs={logs.load.state === "ready" ? logs.load.result.data : null}
        alertsMock={alerts.load.state === "ready" && alerts.load.result.source === "mock"}
        ribbonMock={ribbonMock}
        logsMock={logs.load.state === "ready" && logs.load.result.source === "mock"}
        nowIso={nowIso}
        language={language} timeZone={timeZone} onClose={onCloseDrawer} />
      <SettingsDrawer open={drawer === "pref"} language={language} theme={theme}
        masked={masked} onToggleMask={onToggleMask} onOpenRun={() => onDrawer("run")} onOpenApprovals={() => onDrawer("appr")} approvals={approvalCount}
        liveSettings={mock ? null : { selectedTarget: selected, book, settingsByTarget: risk.settings }}
        onLanguage={onLanguage} onTheme={onTheme} onClose={onCloseDrawer} />
      <RiskChangeDrawer open={drawer === "risk"} targetName={drawerTarget ? (() => { const target = book.find(row => row.target_id === drawerTarget); return target ? accountName(target, language) : drawerTarget; })() : (zh ? "全部账户" : "All accounts")}
        from={drawerTarget ? risk.saved[drawerTarget] ?? null : commonTier} to={pending?.tier ?? null} language={language}
        busy={saving} error={risk.error}
        blockedReason={riskBlockedReason({ mock, target: drawerTarget, allowed: risk.allowed, loading: risk.loading, zh })} onClose={() => { setPending(null); onCloseDrawer(); }} onConfirm={saveTier} />
      {risk.loading ? <p className="mrd-v5sr" role="status">{zh ? "正在读取风险等级" : "Reading risk levels"}</p> : null}
    </div>
  );
}
