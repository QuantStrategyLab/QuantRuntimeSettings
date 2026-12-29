import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { invalidatePrivateSession, postJson } from "../api/client";
import { loadPreferences, resolveTheme, savePreferences, type ThemePreference, type TimeSource } from "../lib/prefs";
import { createDeskApi, fixtureExposure, type DeskResult } from "./api/endpoints.ts";
import { resolveMockScenario } from "./api/mock.ts";
import type { DeskSession } from "./contract/types";
import type { N1Ribbon } from "./contract/n1";
import { clockOffsetMs, deviceTimeZone, resolveTimeZone, serverNowIso } from "./format.ts";
import { deskTranslate, type DeskTranslate } from "./i18n/index.ts";
import { deskHash, parseRoute, urlOverrides, type DeskArea, type DeskFocus } from "./router.ts";
import { classifySessionFailure, deskAccess, type SessionFailure } from "./shell/access.ts";
import { AccessCard, DeskShell } from "./shell/DeskShell";
import type { GatewayChip, ShellLock } from "./shell/TopBar";
import { worstFreshness, type FreshnessChipState } from "./components/stateModel.ts";
import { effectiveRibbonFreshness, needsRefreshPrompt, shouldRefreshOnVisible } from "./home/freshnessModel.ts";
import { liveHref } from "./shell/liveHref.ts";
import { HomePage } from "./home/HomePage";
import { stopIsOpen, type TradingBrief } from "./home/headlineModel.ts";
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
  const [timeSource, setTimeSource] = useState<TimeSource>(() => loadPreferences().timeSource);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => overrides.theme ?? loadPreferences().theme);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const theme = resolveTheme(themePreference, systemDark);
  const [route, setRoute] = useState(() => parseRoute(window.location.hash, window.location.search));
  const [session, setSession] = useState<Loadable<DeskResult<DeskSession>>>({ state: "loading" });
  const [ribbon, setRibbon] = useState<Loadable<DeskResult<N1Ribbon>>>({ state: "loading" });
  const [offsetMs, setOffsetMs] = useState<number | null>(null);
  const [clientNow, setClientNow] = useState(() => Date.now());
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [todo, setTodo] = useState<number | null>(null);
  const [trading, setTrading] = useState<TradingBrief>({});
  // The page's own freshness reads (overview, accounts) until it reports them: unknown, never fresh.
  const [pilotFreshness, setPilotFreshness] = useState<readonly FreshnessChipState[]>([]);
  const [pageFreshness, setPageFreshness] = useState<readonly FreshnessChipState[]>([{ kind: "loading" }]);
  const [refreshToken, setRefreshToken] = useState(0);
  const lastLoadedAt = useRef(Date.now());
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
    document.title = `${t(`area.${route.area}`)} | ${t("shell.org")} ${t("shell.brand")}`;
  }, [theme, t, route.area]);

  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;
    const update = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    // Other fragments, such as the skip link, move within the page and keep the area.
    const onHash = () => { if (/^#?(?:\/|$)/.test(window.location.hash)) setRoute(parseRoute(window.location.hash, window.location.search)); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = useCallback((area: DeskArea, options: { focus?: DeskFocus | null; account?: string | null } = {}) => {
    window.location.hash = deskHash(area, options);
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

  const setBrief = useCallback(<Part extends keyof TradingBrief>(part: Part, brief: TradingBrief[Part]) => setTrading(prev => ({ ...prev, [part]: brief })), []);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemePreference(next);
    if (!overrides.theme) savePreferences({ ...loadPreferences(), theme: next });
  }, [overrides.theme]);

  const chooseTimeSource = useCallback((next: TimeSource) => {
    setTimeSource(next);
    savePreferences({ ...loadPreferences(), timeSource: next });
  }, []);

  const toggleMask = useCallback(() => setMasked(prev => !prev), []);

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
  const consoleZone = resolveTimeZone(session.state === "ready" ? session.result.data.time_zone : null);
  const timeZone = timeSource === "device" ? deviceTimeZone() ?? consoleZone : consoleZone;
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
      onRefresh={access === "open" && needsRefreshPrompt(freshness) && route.area !== "overview" ? refreshAll : null}
      lock={lock}
      area={route.area}
      todo={access === "open" ? todo : null}
      showStop={showPilot}
    >
      {quotaReached && <p role="alert">{t("read.reason.kv_daily_limit")}</p>}
      {access === "open" ? (
          <HomePage api={api} t={t} route={route} onRoute={go} quotaShown={quotaReached} masked={masked} timeZone={timeZone} nowIso={nowIso} theme={themePreference} consoleZone={consoleZone} timeSource={timeSource} onTimeSource={chooseTimeSource}
            refreshToken={refreshToken} onFreshness={setPageFreshness} onTodo={setTodo} onToggleMask={toggleMask} onTheme={setTheme} onSignOut={signOut} userLogin={viewer?.login ?? null} onRefresh={refreshAll} stopOpen={showPilot && stopIsOpen(trading)} trading={showPilot ? trading : null}
            controls={showPilot ? <PilotCards readOnly={!viewer.admin} masked={masked} onBrief={setBrief} onFreshness={setPilotFreshness} nowIso={nowIso} refreshToken={refreshToken}
              session={ribbonReady?.sessions.find(item => item.market === "US")?.state ?? "unknown"} /> : null} />
      ) : access === "loading" ? (
        <section className="mrd-state" aria-busy="true"><p>{t("access.loading")}</p></section>
      ) : (
        <AccessCard t={t} kind={access} onRetry={retry} onSignOut={signOut} />
      )}
    </DeskShell>
  );
}

export function mountDesk(root: HTMLElement): void {
  createRoot(root).render(<DeskApp />);
}
