import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { invalidatePrivateSession, postJson } from "../api/client";
import { loadPreferences, resolveTheme, savePreferences, type ThemePreference } from "../lib/prefs";
import { createDeskApi, fixtureExposure, type DeskResult } from "./api/endpoints.ts";
import { resolveMockScenario } from "./api/mock.ts";
import type { DeskSession } from "./contract/types";
import type { N1Ribbon } from "./contract/n1";
import { clockOffsetMs, resolveTimeZone, serverNowIso } from "./format.ts";
import { deskTranslate, type DeskTranslate } from "./i18n/index.ts";
import { closedDrawerLocation, parseDeskHash, searchDrawer, urlOverrides, type HomeDrawer } from "./router.ts";
import { classifySessionFailure, deskAccess, type SessionFailure } from "./shell/access.ts";
import { AccessCard, DeskShell } from "./shell/DeskShell";
import { CommandPalette, type CommandItem } from "./shell/CommandPalette";
import type { GatewayChip, ShellLock } from "./shell/TopBar";
import { worstFreshness, type FreshnessChipState } from "./components/stateModel.ts";
import { effectiveRibbonFreshness, needsRefreshPrompt, shouldRefreshOnVisible } from "./home/freshnessModel.ts";
import { liveHref } from "./shell/liveHref.ts";
import { HomePage } from "./home/HomePage";
import { PilotCards } from "./home/pilot-cards";
import { resolvedFleetMode } from "./home/model";
import "./styles/desk.css";
import "./home/home.css";

type Loadable<T> = { state: "loading" } | { state: "ready"; result: T } | { state: "failed"; failure?: SessionFailure };

const RIBBON_POLL_MS = 60_000;
const CLOCK_TICK_MS = 15_000;

export default function DeskApp() {
  const overrides = useMemo(() => urlOverrides(window.location.search), []);
  const scenario = useMemo(() => resolveMockScenario(window.location.search), []);
  const api = useMemo(() => createDeskApi({ forcedScenario: scenario }), [scenario]);

  const [masked, setMasked] = useState(false);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => overrides.theme ?? loadPreferences().theme);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const theme = resolveTheme(themePreference, systemDark);
  const initial = useMemo(() => {
    const route = parseDeskHash(window.location.hash);
    const query = searchDrawer(window.location.search);
    if (route.drawer) return { ...route, decision: query.decision };
    return { ...route, drawer: query.drawer, account: query.account ?? route.account, decision: query.decision };
  }, []);
  const [drawer, setDrawer] = useState<HomeDrawer>(initial.drawer);
  const [drawerAccount, setDrawerAccount] = useState<string | null>(initial.account);
  const [drawerDecision, setDrawerDecision] = useState<string | null>(initial.decision);
  const [session, setSession] = useState<Loadable<DeskResult<DeskSession>>>({ state: "loading" });
  const [ribbon, setRibbon] = useState<Loadable<DeskResult<N1Ribbon>>>({ state: "loading" });
  const [offsetMs, setOffsetMs] = useState<number | null>(null);
  const [clientNow, setClientNow] = useState(() => Date.now());
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [approvals, setApprovals] = useState<number | null>(null);
  // The page's own freshness reads (overview, accounts) until it reports them: unknown, never fresh.
  const [pilotFreshness, setPilotFreshness] = useState<readonly FreshnessChipState[]>([]);
  const [pageFreshness, setPageFreshness] = useState<readonly FreshnessChipState[]>([{ kind: "loading" }]);
  const [refreshToken, setRefreshToken] = useState(0);
  const lastLoadedAt = useRef(Date.now());
  const [commandOpen, setCommandOpen] = useState(false);
  const t: DeskTranslate = deskTranslate;
  const access = deskAccess(session);
  const lock: ShellLock | null = access === "login" ? { crumb: "access.title", chip: "access.chip.login" }
    : access === "denied" ? { crumb: "access.denied_title", chip: "access.chip.denied" }
    : access === "contract" ? { crumb: "access.contract_title", chip: "access.chip.contract" }
    : access === "error" ? { crumb: "access.error_title", chip: "access.chip.error" }
    : null;

  useEffect(() => {
    const html = document.documentElement;
    html.dataset.theme = theme;
    html.lang = "en";
    document.title = `${t("home.title")} · ${t("shell.brand")}`;
  }, [theme, t]);

  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;
    const update = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = parseDeskHash(window.location.hash);
      setDrawer(next.drawer);
      setDrawerAccount(next.account);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const onSessionInvalid = (event: Event) => {
      const status = (event as CustomEvent<{ status?: number }>).detail?.status;
      setSession({ state: "failed", failure: status === 403 ? "forbidden" : "unauthorized" });
      setRibbon({ state: "failed" });
    };
    window.addEventListener("qsl-private-session-invalid", onSessionInvalid);
    return () => window.removeEventListener("qsl-private-session-invalid", onSessionInvalid);
  }, []);

  useEffect(() => {
    let alive = true;
    setSession({ state: "loading" });
    api.session().then(
      result => {
        if (!alive) return;
        setSession({ state: "ready", result });
        setOffsetMs(clockOffsetMs(result.data.server_time, Date.now()));
      },
      error => alive && setSession({ state: "failed", failure: classifySessionFailure(error) }),
    );
    return () => { alive = false; };
  }, [api, sessionEpoch]);

  useEffect(() => {
    if (access !== "open") return;
    let alive = true;
    const load = () => api.ribbon().then(
      result => alive && setRibbon({ state: "ready", result }),
      error => alive && setRibbon({ state: "failed", failure: classifySessionFailure(error) }),
    );
    load();
    const poll = window.setInterval(load, RIBBON_POLL_MS);
    const tick = window.setInterval(() => setClientNow(Date.now()), CLOCK_TICK_MS);
    return () => {
      alive = false;
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [api, access, refreshToken]);

  const refreshAll = useCallback(() => {
    lastLoadedAt.current = Date.now();
    setRefreshToken(value => value + 1);
  }, []);

  // Coming back to the tab reloads every read, so a console left open overnight does not show yesterday as now.
  useEffect(() => {
    if (access !== "open") return;
    const onVisible = () => {
      if (document.visibilityState === "visible" && shouldRefreshOnVisible(lastLoadedAt.current, Date.now())) refreshAll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [access, refreshAll]);

  const setTheme = useCallback((next: "light" | "dark") => {
    setThemePreference(next);
    if (!overrides.theme) savePreferences({ ...loadPreferences(), theme: next });
  }, [overrides.theme]);

  const toggleMask = useCallback(() => setMasked(prev => !prev), []);
  const openDrawer = useCallback((next: HomeDrawer, account: string | null = null) => {
    setDrawer(next);
    setDrawerAccount(account);
  }, []);
  const closeDrawer = useCallback(() => {
    setDrawer(null);
    setDrawerAccount(null);
    const { search, hash } = closedDrawerLocation(window.location.search, window.location.hash);
    if (search !== window.location.search || hash !== window.location.hash) {
      try { window.history.replaceState(null, "", `${window.location.pathname}${search}${hash}`); } catch { /* same-document only */ }
    }
  }, []);
  const onApprovals = useCallback((count: number | null) => setApprovals(count), []);

  useEffect(() => {
    if (access !== "open") {
      setCommandOpen(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen(open => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [access]);

  const commandItems = useMemo<readonly CommandItem[]>(() => [
    { id: "appr", label: t("cmd.open_approvals"), keywords: "approvals appr", run: () => openDrawer("appr") },
    { id: "run", label: t("cmd.open_runs"), keywords: "runs status run", run: () => openDrawer("run") },
    { id: "risk", label: t("cmd.open_risk"), keywords: "risk tier", run: () => openDrawer("risk") },
    { id: "cred", label: t("cmd.open_credentials"), keywords: "credentials token cred", run: () => openDrawer("cred") },
    { id: "pref", label: t("cmd.open_settings"), keywords: "settings preferences pref", run: () => openDrawer("pref") },
    { id: "mask", label: t("cmd.toggle_mask"), keywords: "privacy mask hide", run: toggleMask },
    { id: "theme", label: t("cmd.switch_theme"), keywords: "theme light dark", run: () => setTheme(theme === "dark" ? "light" : "dark") },
  ], [t, openDrawer, toggleMask, setTheme, theme]);

  const retry = () => setSessionEpoch(value => value + 1);
  const signOut = useCallback(async () => {
    invalidatePrivateSession();
    try {
      await postJson("/api/logout", {});
    } catch {
      // Local state is already cleared; the redirect is what the owner can see.
    }
    window.location.assign("/login");
  }, []);

  const ribbonReady = ribbon.state === "ready" ? ribbon.result.data : null;
  const quotaReached = (session.state === "failed" && session.failure === "kv_daily_limit")
    || (ribbon.state === "failed" && ribbon.failure === "kv_daily_limit")
    || ribbonReady?.tape.coverage.reasons.includes("kv_daily_limit")
    || ribbonReady?.fleet_mode_summary?.reasons.includes("kv_daily_limit");
  const gateway: GatewayChip = ribbonReady ? { kind: "read", read: ribbonReady.console_state.gateways }
    : { kind: ribbon.state === "failed" ? "failed" : "loading" };
  const modeRead = resolvedFleetMode(ribbonReady);
  const nextRun = ribbonReady ? ribbonReady.next_run : null;
  const exposure = fixtureExposure("home", scenario);
  const mock = exposure === "none" ? null : (scenario ?? "ok");
  const mockPartial = exposure === "partial";
  const serverClock = session.state === "ready" && offsetMs !== null;
  const nowIso = serverNowIso(serverClock ? offsetMs : null, clientNow);
  const timeZone = session.state === "ready" ? resolveTimeZone(session.result.data.time_zone) : resolveTimeZone(null);
  const ribbonFreshness: FreshnessChipState = effectiveRibbonFreshness(ribbon);
  const viewer = access === "open" && session.state === "ready" && session.result.source === "live" ? session.result.data : null;
  const showPilot = !!viewer && (viewer.admin || viewer.readonly_verify === true);
  const freshness = worstFreshness([ribbonFreshness, ...pageFreshness, ...(showPilot ? pilotFreshness : [])]);

  return (
    <DeskShell
      t={t}
      gateway={gateway}
      mode={modeRead}
      nextRun={lock ? null : nextRun}
      nowIso={nowIso}
      timeZone={timeZone}
      mock={mock}
      mockPartial={mockPartial}
      freshness={lock ? null : freshness}
      mockExitHref={scenario ? liveHref(window.location.search, window.location.pathname, window.location.hash) : null}
      onRefresh={access === "open" && needsRefreshPrompt(freshness) ? refreshAll : null}
      lock={lock}
      masked={masked}
      approvals={access === "open" ? approvals : null}
      onToggleMask={toggleMask}
      onOpenApprovals={() => openDrawer("appr")}
      onOpenRun={() => openDrawer("run")}
      onOpenSettings={() => openDrawer("pref")}
      onSignOut={access === "open" ? signOut : undefined}
    >
      {quotaReached && <p role="alert">{t("read.reason.kv_daily_limit")}</p>}
      {access === "open" ? (
        <>
          {showPilot && (
            <PilotCards readOnly={!viewer.admin} onFreshness={setPilotFreshness} nowIso={nowIso} refreshToken={refreshToken} session={ribbonReady?.sessions.find(item => item.market === "US")?.state ?? "unknown"} />
          )}
          <HomePage api={api} t={t} quotaShown={quotaReached} masked={masked} drawer={drawer} drawerAccount={drawerAccount} drawerDecision={drawerDecision} timeZone={timeZone} nowIso={nowIso} theme={theme} refreshToken={refreshToken} onFreshness={setPageFreshness} onSignOut={signOut}
            onToggleMask={toggleMask} onDrawer={openDrawer} onCloseDrawer={() => { setDrawerDecision(null); closeDrawer(); }} onTheme={setTheme} onApprovals={onApprovals} />
          <CommandPalette open={commandOpen} t={t} items={commandItems} onClose={() => setCommandOpen(false)} />
        </>
      ) : access === "loading" ? (
        <section className="mrd-card mrd-access" aria-busy="true"><p>{t("access.loading")}</p></section>
      ) : (
        <AccessCard t={t} kind={access} onRetry={retry} onSignOut={signOut} />
      )}
    </DeskShell>
  );
}

export function mountDesk(root: HTMLElement): void {
  createRoot(root).render(<DeskApp />);
}
