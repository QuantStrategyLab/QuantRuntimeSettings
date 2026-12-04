import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { invalidatePrivateSession, postJson } from "../api/client";
import { loadPreferences, resolveTheme, savePreferences, type Language, type ThemePreference } from "../lib/prefs";
import { createDeskApi, fixtureExposure, type DeskResult } from "./api/endpoints.ts";
import { MOCK_STORAGE_KEY, resolveMockScenario } from "./api/mock.ts";
import type { DeskSession } from "./contract/types";
import type { N1Ribbon } from "./contract/n1";
import { clockOffsetMs, serverNowIso } from "./format.ts";
import { deskTranslator, resolveDeskLanguage, type DeskTranslate } from "./i18n/index.ts";
import { deskHash, hotkeyPage, parseDeskHash, urlOverrides, type DeskPage } from "./router.ts";
import { classifySessionFailure, deskAccess, type SessionFailure } from "./shell/access.ts";
import { AccessCard, DeskShell } from "./shell/DeskShell";
import type { GatewayChip, ShellLock } from "./shell/TopBar";
import type { FreshnessChipState } from "./components/stateModel.ts";
import { RecoverableErrorState } from "./components/StateBlocks.tsx";
import { PageStub } from "./pages/PageStub";
import { OverviewPage } from "./pages/OverviewPage";
import "./styles/desk.css";

const AlertsPage = lazy(() => import("./pages/AlertsPage").then(m => ({ default: m.AlertsPage })));
const LogsPage = lazy(() => import("./pages/LogsPage").then(m => ({ default: m.LogsPage })));
const PerformancePage = lazy(() => import("./pages/PerformancePage").then(m => ({ default: m.PerformancePage })));
const AccountsPage = lazy(() => import("./pages/AccountsPage").then(m => ({ default: m.AccountsPage })));
const StrategiesPage = lazy(() => import("./pages/StrategiesPage").then(m => ({ default: m.StrategiesPage })));

class DeskRouteBoundary extends Component<
  { t: DeskTranslate; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: Error): void {
    console.error("[DeskRouteBoundary]", error?.message ?? "route_render_failed");
  }
  private handleRetry = (): void => {
    // React.lazy caches rejected dynamic import promises, so reload immediately to re-fetch chunks.
    window.location.reload();
  };
  render(): ReactNode {
    if (this.state.failed) {
      return <RecoverableErrorState t={this.props.t} onRetry={this.handleRetry} />;
    }
    return this.props.children;
  }
}

type Loadable<T> = { state: "loading" } | { state: "ready"; result: T } | { state: "failed"; failure?: SessionFailure };

const LANGUAGE_KEY = "qsl-switch-lang";
const RIBBON_POLL_MS = 60_000;
const CLOCK_TICK_MS = 15_000;

function stored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function browserLanguages(): readonly string[] {
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

export default function DeskApp() {
  const overrides = useMemo(() => urlOverrides(window.location.search), []);
  const scenario = useMemo(() => resolveMockScenario(window.location.search, stored(MOCK_STORAGE_KEY)), []);
  const api = useMemo(() => createDeskApi({ forcedScenario: scenario }), [scenario]);

  const [masked, setMasked] = useState(false);
  const [language, setLanguageState] = useState<Language>(() => overrides.language ?? resolveDeskLanguage(stored(LANGUAGE_KEY), browserLanguages()));
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => overrides.theme ?? loadPreferences().theme);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const theme = resolveTheme(themePreference, systemDark);
  const [route, setRoute] = useState(() => parseDeskHash(window.location.hash));
  const page = route.page;
  const params = route.params;
  const [session, setSession] = useState<Loadable<DeskResult<DeskSession>>>({ state: "loading" });
  const [ribbon, setRibbon] = useState<Loadable<DeskResult<N1Ribbon>>>({ state: "loading" });
  const [offsetMs, setOffsetMs] = useState<number | null>(null);
  const [clientNow, setClientNow] = useState(() => Date.now());
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const t = useMemo(() => deskTranslator(language), [language]);
  const access = deskAccess(session);
  // 401 / 403 / unreadable session: the frame keeps its shape but carries no data.
  const lock: ShellLock | null = access === "login" ? { crumb: "access.title", chip: "access.chip.login" }
    : access === "denied" ? { crumb: "access.denied_title", chip: "access.chip.denied" }
    : access === "error" ? { crumb: "access.error_title", chip: "access.chip.error" }
    : null;

  useEffect(() => {
    const html = document.documentElement;
    html.dataset.theme = theme;
    html.lang = language === "zh" ? "zh-CN" : "en";
    document.title = `${t(`nav.${page}`)} · ${t("shell.brand")}`;
  }, [theme, language, page, t]);

  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;
    const update = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    // main.tsx owns switching to the legacy console; any other hash stays in the Desk.
    const onHash = () => setRoute(parseDeskHash(window.location.hash));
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
    // Number hotkeys switch pages, so they are inert exactly when the dock is.
    if (lock) return;
    const onKey = (event: KeyboardEvent) => {
      const next = hotkeyPage(event);
      if (next) window.location.hash = deskHash(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lock]);

  useEffect(() => {
    // Fail closed: without a confirmed session the runtime ribbon is not even read.
    if (access !== "open") return;
    let alive = true;
    const load = () => api.ribbon().then(
      result => alive && setRibbon({ state: "ready", result }),
      // Fail closed: a failed refresh drops the last good ribbon, so an old "reachable" never stays on screen.
      () => alive && setRibbon({ state: "failed" }),
    );
    load();
    const poll = window.setInterval(load, RIBBON_POLL_MS);
    const tick = window.setInterval(() => setClientNow(Date.now()), CLOCK_TICK_MS);
    return () => {
      alive = false;
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [api, access]);

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
    if (!overrides.language) savePreferences({ ...loadPreferences(), language: next });
  }, [overrides.language]);

  const toggleTheme = useCallback(() => {
    const next = theme === "dark" ? "light" : "dark";
    setThemePreference(next);
    if (!overrides.theme) savePreferences({ ...loadPreferences(), theme: next });
  }, [theme, overrides.theme]);

  const navigate = useCallback((next: DeskPage) => {
    window.location.hash = deskHash(next);
  }, []);
  const toggleMask = useCallback(() => setMasked(prev => !prev), []);

  const gateway: GatewayChip = ribbon.state === "ready" ? { kind: "read", read: ribbon.result.data.console_state.gateways } : { kind: ribbon.state };
  // N1: no alerts store yet, so the badge read is unknown and the dock shows "?", never 0.
  const badge = ribbon.state === "ready" ? ribbon.result.data.alert_badge : null;
  const alertCount = badge && badge.status === "known" ? badge.value.open_count : null;
  const alertUnknown = badge !== null && badge.status !== "known";
  const modeRead = ribbon.state === "ready" ? ribbon.result.data.console_state.mode : null;
  const modeUnknown = modeRead !== null && modeRead.status !== "known";
  const nextRun = ribbon.state === "ready" ? ribbon.result.data.next_run : null;
  // A page may mix live reads and fixtures. Derive the chip from every endpoint
  // that page renders, so a newly live endpoint cannot make fixtures look real.
  const exposure = fixtureExposure(page, scenario);
  const mock = exposure === "none" ? null : (scenario ?? "ok");
  const mockPartial = exposure === "partial";
  const serverClock = session.state === "ready" && offsetMs !== null;
  const nowIso = serverNowIso(serverClock ? offsetMs : null, clientNow);

  const retry = () => setSessionEpoch(value => value + 1);
  // Clears local session state and calls /api/logout to expire the server session cookie.
  const signOut = useCallback(async () => {
    invalidatePrivateSession();
    try {
      await postJson("/api/logout", {});
    } catch {
      // Local state is already cleared; the redirect is what the owner can see.
    }
    window.location.assign("/login");
  }, []);
  const admin = session.state === "ready" && session.result.data.admin === true;
  // Source freshness from the ribbon's stored observations; the response time is not data age.
  const freshness: FreshnessChipState = ribbon.state === "loading" ? { kind: "loading" }
    : ribbon.state === "failed" ? { kind: "failed" }
    : { kind: "read", ...ribbon.result.data.freshness };

  const overviewRibbon = useMemo(
    () => (ribbon.state === "ready" ? { state: "ready" as const, data: ribbon.result.data } : ribbon),
    [ribbon],
  );

  const pageContent = page === "performance" ? <PerformancePage api={api} t={t} language={language} />
    : page === "overview" ? <OverviewPage api={api} t={t} language={language} sharedRibbon={overviewRibbon} masked={masked} onToggleMask={toggleMask} />
    : page === "accounts" ? <AccountsPage api={api} t={t} language={language} initialTab={params.get("tab") === "credentials" ? "credentials" : "brokers"} />
    : page === "alerts" ? <AlertsPage api={api} t={t} language={language} />
    : page === "logs" ? <LogsPage api={api} t={t} language={language} />
    : page === "switch" ? (
      <StrategiesPage
        api={api}
        t={t}
        language={language}
        admin={admin}
        initialTarget={params.get("target")}
        initialProfile={params.get("strategy") ?? params.get("profile")}
      />
    )
    : <PageStub page={page} t={t} />;

  const content = access === "open" ? pageContent
    : access === "loading" ? <section className="mrd-card mrd-access" aria-busy="true"><p>{t("access.loading")}</p></section>
    : <AccessCard t={t} kind={access} onRetry={retry} onSignOut={signOut} />;

  return (
    <DeskShell
      page={page}
      t={t}
      language={language}
      theme={theme}
      gateway={gateway}
      alertCount={alertCount}
      alertUnknown={alertUnknown}
      mode={modeRead}
      modeUnknown={modeUnknown}
      nextRun={lock ? null : nextRun}
      nowIso={nowIso}
      serverClock={serverClock}
      mock={mock}
      mockPartial={mockPartial}
      freshness={lock ? null : freshness}
      lock={lock}
      userLogin={access === "open" && session.state === "ready" ? (session.result.data.login ?? null) : null}
      masked={masked}
      onToggleMask={toggleMask}
      onSignOut={access === "open" ? signOut : undefined}
      onNavigate={navigate}
      onLanguage={setLanguage}
      onTheme={toggleTheme}
    >
      <DeskRouteBoundary key={page} t={t}>
        <Suspense fallback={<section className="mrd-card mrd-access" aria-busy="true"><p>{t("states.loading")}</p></section>}>
          {content}
        </Suspense>
      </DeskRouteBoundary>
    </DeskShell>
  );
}

export function mountDesk(root: HTMLElement): void {
  createRoot(root).render(<DeskApp />);
}
