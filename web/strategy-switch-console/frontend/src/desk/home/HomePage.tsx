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
import { accountName, historyStartText, RISK_TIERS, windowCurve, type RangeId, type RiskTierId } from "./model";
import type { ChartSeries } from "./Chart";
import type { HomeDrawer } from "../router";

const DEFAULT_BENCHMARKS = ["spx", "ndx"];

type RiskState = {
  loading: boolean;
  gate: boolean;
  saved: Record<string, string>;
  /** Per-account identity and revision: a save must send the target's own pair. */
  identity: Record<string, Record<string, unknown>>;
  revision: Record<string, number>;
  error: string | null;
};

export function HomePage({ api, t, language, masked, drawer, drawerAccount, timeZone, nowIso, onDrawer, onCloseDrawer, onTheme, onLanguage, onApprovals }: {
  api: DeskApi;
  t: DeskTranslate;
  language: Language;
  masked: boolean;
  drawer: HomeDrawer;
  drawerAccount: string | null;
  timeZone?: string;
  nowIso?: string;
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

  const [selected, setSelected] = useState<string | null>(null);
  const [range, setRange] = useState<RangeId>("1Y");
  const [benchmarks, setBenchmarks] = useState<string[]>([...DEFAULT_BENCHMARKS]);
  const [benchmarkModel, setBenchmarkModel] = useState<ReturnType<typeof parseBenchmarks>>(null);
  const [risk, setRisk] = useState<RiskState>({ loading: false, gate: false, saved: {}, identity: {}, revision: {}, error: null });
  const [pending, setPending] = useState<{ tier: RiskTierId; target: string | null } | null>(() => {
    if (typeof window === "undefined") return null;
    const query = new URLSearchParams(window.location.search);
    // Only an explicit ?tier=N opens the risk drawer; an absent parameter is not tier 0.
    const raw = query.get("tier");
    const index = raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (Number.isInteger(index) && RISK_TIERS[index]) return { tier: RISK_TIERS[index].id, target: null };
    if (query.get("final") === "risk") return { tier: RISK_TIERS[0].id, target: null };
    return null;
  });
  const [saving, setSaving] = useState(false);
  const [dismissedNeeds, setDismissedNeeds] = useState<ReadonlySet<string>>(new Set());
  // Language changes are owned by DeskApp; the settings drawer only calls back.

  const overviewData = overview.load.state === "ready" ? overview.load.result.data : null;
  const credentialsData = credentials.load.state === "ready" ? credentials.load.result.data : null;
  const performanceData = performance.load.state === "ready" ? performance.load.result.data : null;
  const ribbonData = ribbon.load.state === "ready" ? ribbon.load.result.data : null;
  const book: N1BookRow[] = overviewData ? (readValue(overviewData.book) ?? []) : [];
  const mock = overview.load.state === "ready" && overview.load.result.source === "mock";
  const items = credentialsData ? effectiveCredentialItems(credentialsData) : [];
  const needsRead = overviewData ? readValue(overviewData.needs_you) : null;
  const approvalCount: number | null = needsRead === null || needsRead === undefined ? null : needsRead.length;
  useEffect(() => { onApprovals(approvalCount); }, [approvalCount, onApprovals]);

  // Benchmarks are read only where the N1 policy allows it (the synthetic fixture path).
  useEffect(() => {
    const equity = performanceData ? readValue(performanceData.equity) : null;
    const source = performance.load.state === "ready" ? performance.load.result.source : null;
    const scenario = performance.load.state === "ready" ? performance.load.result.scenario : null;
    let alive = true;
    loadHomeBenchmarks(api, equity, source, scenario).then(result => {
      if (alive) setBenchmarkModel(result.phase === "ready" ? result.model : null);
    });
    return () => { alive = false; };
  }, [api, performance.load.state, performanceData]);

  // Risk preference: read each account's saved value, never inferred from the page.
  useEffect(() => {
    if (!book.length) return;
    if (mock) {
      setRisk({ loading: false, gate: true, saved: Object.fromEntries(book.map(row => [row.target_id, "BALANCED_COMPOUNDING"])), identity: {}, revision: {}, error: null });
      return;
    }
    let alive = true;
    setRisk(prev => ({ ...prev, loading: true, error: null }));
    Promise.all(book.map(async row => {
      const [platform, key] = row.target_id.split("/");
      try {
        const settings = await loadAccountSettings(platform, key) as Record<string, any>;
        return [row.target_id, settings] as const;
      } catch {
        return [row.target_id, null] as const;
      }
    })).then(results => {
      if (!alive) return;
      const saved: Record<string, string> = {};
      const revision: Record<string, number> = {};
      let gate = false;
      const identity: Record<string, Record<string, unknown>> = {};
      for (const [target, settings] of results) {
        if (!settings) continue;
        if (settings.operations?.save_risk_preference === true) gate = true;
        if (typeof settings.risk?.preference === "string") saved[target] = settings.risk.preference;
        if (Number.isSafeInteger(settings.risk?.revision)) revision[target] = settings.risk.revision;
        if (settings.identity && typeof settings.identity === "object") identity[target] = settings.identity;
      }
      setRisk({ loading: false, gate, saved, identity, revision, error: null });
    });
    return () => { alive = false; };
  }, [book.length, mock, book.map(row => row.target_id).join(",")]);

  const equity = performanceData ? readValue(performanceData.equity) : null;
  const curve = equity ? windowCurve(equity, range) : null;
  const yearPct = useMemo(() => {
    if (!equity || equity.dates.length < 2) return null;
    const lastDate = equity.dates[equity.dates.length - 1];
    const yearStart = `${lastDate.slice(0, 4)}-01-01`;
    const firstIndex = Math.max(0, equity.dates.findIndex(date => date >= yearStart));
    const first = Number(equity.portfolio_indexed[firstIndex]);
    const last = Number(equity.portfolio_indexed[equity.portfolio_indexed.length - 1]);
    return Number.isFinite(first) && first !== 0 ? (last / first - 1) * 100 : null;
  }, [equity]);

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

  const historyNote = curve?.clippedByHistory
    ? (zh ? `数据从 ${historyStartText(curve.historyStart, true)}，图上显示现有的全部数据。` : `Records start in ${historyStartText(curve.historyStart, false)}; the chart shows all of them.`)
    : null;

  if (overview.load.state === "loading") return <CaseLoading t={t} label={zh ? "总览" : "Overview"} onRetry={overview.reload} />;
  if (overview.load.state === "failed" || !overviewData) return <CaseLoading t={t} label={zh ? "总览" : "Overview"} failed onRetry={overview.reload} />;

  const selectedRow = selected ? book.find(row => row.target_id === selected) ?? null : null;
  const drawerName = drawerAccount ? book.find(row => row.target_id === drawerAccount) ?? selectedRow
    : selectedRow ?? (drawer === "acct" ? book[0] ?? null : null);
  const approvalNeeds = readValue(overviewData.needs_you) ?? [];
  const visibleNeeds = approvalNeeds.filter(item => !dismissedNeeds.has(item.id));
  const drawerTarget = pending?.target ?? drawerAccount ?? selected;
  const commonTier = (() => {
    const values = book.map(row => risk.saved[row.target_id]).filter(Boolean);
    return values.length > 0 && new Set(values).size === 1 ? values[0] : null;
  })();

  const pickTier = (tier: RiskTierId, target: string | null) => {
    if (!risk.gate) return;
    setPending({ tier, target });
    onDrawer("risk", target);
  };

  const saveTier = async () => {
    if (!pending) return;
    if (!pending.target) {
      setRisk(prev => ({ ...prev, error: zh ? "请先在上方选择一个账户。" : "Choose an account above first." }));
      return;
    }
    const target = pending.target;
    const [platform, key] = target.split("/");
    if (!risk.identity[target] || risk.revision[target] === undefined) {
      setRisk(prev => ({ ...prev, error: zh ? "这个账户的设置还没读到，暂时不能修改。" : "This account's settings have not loaded yet." }));
      return;
    }
    setSaving(true);
    setRisk(prev => ({ ...prev, error: null }));
    try {
      await postJson("/api/account-settings", {
        platform, key, identity: risk.identity[target], expected_risk_revision: risk.revision[target], risk_preference: pending.tier,
      });
      // Re-read the account so the next save carries the new revision.
      const fresh = await loadAccountSettings(platform, key).catch(() => null) as Record<string, any> | null;
      setRisk(prev => ({
        ...prev,
        saved: { ...prev.saved, [target]: typeof fresh?.risk?.preference === "string" ? fresh.risk.preference : pending.tier },
        revision: Number.isSafeInteger(fresh?.risk?.revision) ? { ...prev.revision, [target]: fresh!.risk.revision } : prev.revision,
        identity: fresh?.identity && typeof fresh.identity === "object" ? { ...prev.identity, [target]: fresh.identity } : prev.identity,
      }));
      setPending(null);
      onCloseDrawer();
    } catch {
      setRisk(prev => ({ ...prev, error: zh ? "没有保存成功，请再试一次。" : "The change was not saved; try again." }));
    } finally {
      setSaving(false);
    }
  };

  const readAt = credentialsData?.generated_at ?? "";

  return (
    <div className="mrd-v5page">
      {mock ? <p className="mrd-v5sample">{zh ? "示例数据 / Sample data" : "Sample data"}</p> : null}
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
        totals={overviewData.totals} reportingCurrency={overviewData.reporting_currency}
        freshness={overviewData.freshness} range={range} onRange={setRange}
        selectedBenchmarks={benchmarks}
        onToggleBenchmark={id => setBenchmarks(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id])}
        lines={lines} yearPct={yearPct} historyNote={historyNote}
        hideAmounts={masked} language={language} menuOpen={typeof window !== "undefined" && new URLSearchParams(window.location.search).get("menu") === "1"}
      />
      <div className="mrd-v5cols">
        <AccountsList book={book} credentials={items} credentialsReadAt={readAt} hideAmounts={masked} language={language} onOpen={target => onDrawer("acct", target)} />
        <div className="mrd-v5side">
          <h2 className="mrd-v5sec mrd-v5side-sec">{zh ? "风险与设置" : "Risk and settings"}</h2>
          <RiskCard book={book} selected={selected} tiers={risk.saved} gateOpen={risk.gate && !risk.loading}
            totals={overviewData.totals} language={language} onPick={pickTier} />
          <TokensCard items={items} readAt={readAt} language={language} timeZone={timeZone} onOpen={() => onDrawer("cred")} />
        </div>
      </div>

      <AccountDrawer open={drawer === "acct"} row={drawerName} credentials={items} readAt={readAt} language={language} timeZone={timeZone} hideAmounts={masked}
        onClose={onCloseDrawer} onOpenCred={() => onDrawer("cred")} />
      <CredentialsDrawer open={drawer === "cred"} items={items} readAt={readAt} language={language} timeZone={timeZone} onClose={onCloseDrawer} />
      <ApprovalsDrawer open={drawer === "appr"} needs={approvalNeeds} sample={mock} language={language}
        onClose={onCloseDrawer} onOpenCred={() => onDrawer("cred")} />
      <RunDrawer open={drawer === "run"} ribbon={ribbonData} totals={overviewData.totals} accounts={book}
        alerts={alerts.load.state === "ready" ? alerts.load.result.data : null}
        logs={logs.load.state === "ready" ? logs.load.result.data : null}
        alertsMock={alerts.load.state === "ready" && alerts.load.result.source === "mock"}
        logsMock={logs.load.state === "ready" && logs.load.result.source === "mock"}
        nowIso={nowIso}
        language={language} timeZone={timeZone} onClose={onCloseDrawer} />
      <SettingsDrawer open={drawer === "pref"} language={language} theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}
        onLanguage={onLanguage} onTheme={onTheme} onClose={onCloseDrawer} />
      <RiskChangeDrawer open={drawer === "risk"} targetName={drawerTarget ? (() => { const target = book.find(row => row.target_id === drawerTarget); return target ? accountName(target, language) : drawerTarget; })() : (zh ? "全部账户" : "All accounts")}
        from={drawerTarget ? risk.saved[drawerTarget] ?? null : commonTier} to={pending?.tier ?? null} language={language}
        busy={saving} error={risk.error} onClose={() => { setPending(null); onCloseDrawer(); }} onConfirm={saveTier} />
      {risk.loading ? <p className="mrd-v5sr" role="status">{zh ? "正在读取风险等级" : "Reading risk levels"}</p> : null}
    </div>
  );
}
