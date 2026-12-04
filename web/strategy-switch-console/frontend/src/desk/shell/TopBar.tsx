import type { Language } from "../../lib/prefs";
import type { GatewayState, Mode, Read } from "../contract/types";
import type { N1Read } from "../contract/n1";
import type { N1Ribbon } from "../contract/n1";
import { coverageText } from "../api/n1.ts";
import type { MockScenario } from "../api/mock.ts";
import { FreshnessChip } from "../components/StateBlocks.tsx";
import type { FreshnessChipState } from "../components/stateModel.ts";
import { formatAge, formatUtcDayLabel, formatUtcHm } from "../format.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import type { DeskPage } from "../router.ts";
import { Icon } from "./icons";
import { P } from "../components/deskStyles.ts";

/** Gateway chip state: a read, still loading, or a failed ribbon request. Unknown is never "down". */
export type GatewayChip = { kind: "read"; read: Read<GatewayState> } | { kind: "loading" } | { kind: "failed" };

/** The shared ribbon's `next_run` read; null while the ribbon is not ready. */
export type NextRunRead = N1Ribbon["next_run"];

/** Locked shell: the crumb and the single chip that replaces every data read. */
export interface ShellLock {
  crumb: DeskKey;
  chip: DeskKey;
}

interface TopBarProps {
  page: DeskPage;
  t: DeskTranslate;
  language: Language;
  theme: "light" | "dark";
  gateway: GatewayChip;
  /** Server-adjusted now (ISO), or the browser clock when `serverClock` is false. */
  nowIso: string;
  serverClock: boolean;
  /** Non-null when any data on screen came from fixtures. */
  mock: MockScenario | null;
  /** True when only some of the page's endpoints are fixtures. */
  mockPartial?: boolean;
  /** Optional global freshness chip; omitted in contexts that do not have a read. */
  freshness?: FreshnessChipState | null;
  /** Set for 401/403/failed access: no gateway, alert, freshness or clock data is shown. */
  lock?: ShellLock | null;
  /** N1: the global runtime mode read; a non-known read renders "unknown", never a guess. */
  mode?: N1Read<Mode> | null;
  /** N1: the global runtime mode read is unknown. */
  modeUnknown?: boolean;
  /** N1 ribbon `next_run`; omitted or null shows no chip. */
  nextRun?: NextRunRead | null;
  /** Authenticated login shown only when unlocked. */
  userLogin?: string | null;
  /** Global privacy mask; the top bar button is view-only and never changes a read. */
  masked?: boolean;
  onToggleMask?: () => void;
  onSignOut?: () => void;
  onLanguage: (language: Language) => void;
  onTheme: () => void;
}

function gatewayView(chip: GatewayChip): { key: DeskKey; tone: string; ageSeconds?: number } {
  if (chip.kind === "loading") return { key: "gateway.loading", tone: "unknown" };
  if (chip.kind === "failed") return { key: "gateway.failed", tone: "unknown" };
  const read = chip.read;
  if (read.status === "unknown") return { key: "gateway.unknown", tone: "unknown" };
  if (read.status === "stale") return { key: "gateway.stale", tone: "attn", ageSeconds: read.age_seconds };
  const tone = read.value === "all_reachable" ? "ok" : read.value === "degraded" ? "attn" : "block";
  return { key: `gateway.${read.value}` as DeskKey, tone };
}

function freshnessTone(freshness: FreshnessChipState | null | undefined): string | null {
  if (!freshness) return null;
  if (freshness.kind !== "read") return "unknown";
  if (freshness.data_status === "unavailable") return "block";
  if (freshness.data_status === "stale") return "attn";
  return "ok";
}

const TONE_RANK: Record<string, number> = { ok: 0, unknown: 1, attn: 2, block: 3 };

/** The worst of the shell's own reads; the short label never invents a value. */
function worstTone(tones: (string | null)[]): "ok" | "unknown" | "attn" | "block" {
  let worst = "ok";
  for (const tone of tones) {
    if (tone && (TONE_RANK[tone] ?? 0) > (TONE_RANK[worst] ?? 0)) worst = tone;
  }
  return worst as "ok" | "unknown" | "attn" | "block";
}

const STATUS_LABEL: Record<string, DeskKey> = {
  ok: "status.all_good",
  attn: "status.attention",
  block: "status.blocked",
  unknown: "status.unknown",
};

/**
 * A stored UTC instant as "HH:MM", with its UTC date label in front when that date is not
 * the viewer's current UTC day (`nowIso`), so a time across UTC midnight is never read as
 * today's. Null for a malformed instant.
 */
export function utcWhen(iso: string, nowIso: string, language: Language): string | null {
  const time = formatUtcHm(iso);
  if (time === null) return null;
  const day = iso.slice(0, 10) === nowIso.slice(0, 10) ? null : formatUtcDayLabel(iso, language);
  return day ? `${day} ${time}` : time;
}

/**
 * Next scheduled run chip. A partial read is only the earliest observed candidate and says
 * so; a stale read keeps its age; a time already past (the ribbon polls) or a null value
 * is unknown, never "no run". A run on another UTC day than the viewer's carries its date.
 */
export function nextRunView(read: NextRunRead, nowIso: string, t: DeskTranslate, language: Language): { text: string; tone: string; state: string } {
  const value = read.status === "unknown" ? null : read.value;
  if (!value || !(Date.parse(value.due_at) > Date.parse(nowIso))) return { text: t("next_run.unknown"), tone: "unknown", state: "unknown" };
  const params = { time: utcWhen(value.due_at, nowIso, language) ?? "--:--", target: value.target_id };
  if (read.status === "partial") return { text: t("next_run.partial", { ...params, coverage: coverageText(read.coverage) }), tone: "unknown", state: "partial" };
  if (read.status === "stale") return { text: t("next_run.stale", { ...params, age: formatAge(read.age_seconds, language) ?? "—" }), tone: "unknown", state: "stale" };
  return { text: t("next_run.known", params), tone: "muted", state: "known" };
}

export function TopBar({ page, t, language, theme, gateway, nowIso, serverClock, mock, mockPartial = false, freshness, lock, mode = null, modeUnknown = false, nextRun = null, userLogin = null, masked = false, onToggleMask, onSignOut, onLanguage, onTheme }: TopBarProps) {
  const chip = gatewayView(gateway);
  const next = nextRun ? nextRunView(nextRun, nowIso, t, language) : null;
  const modeKnown = mode !== null && mode.status === "known" ? mode.value : null;
  const time = formatUtcHm(nowIso) ?? "--:--";
  const day = formatUtcDayLabel(nowIso, language);
  const clockText = `${day ? `${day} · ` : ""}${serverClock ? t("clock.utc", { time }) : t("clock.local", { time })}`;
  const gatewayText = t(chip.key, { age: formatAge(chip.ageSeconds, language) ?? "—" });
  const freshnessRead = freshnessTone(freshness);
  const tone = worstTone([
    chip.tone === "muted" ? "ok" : chip.tone,
    freshnessRead,
    modeUnknown ? "unknown" : null,
    next?.tone === "unknown" ? "unknown" : null,
  ]);
  const shortLabel = t(STATUS_LABEL[tone]);
  const detail = [gatewayText, next?.text].filter(Boolean).join(" · ");
  const langThemeTools = (
    <>
      <span className="mrd-seg" role="group" aria-label={t("lang.label")}>
        <button type="button" lang="zh-CN" aria-pressed={language === "zh"} onClick={() => onLanguage("zh")}>中</button>
        <button type="button" lang="en" aria-pressed={language === "en"} onClick={() => onLanguage("en")}>EN</button>
      </span>
      <button type="button" className="mrd-settings-item" onClick={onTheme} aria-label={t(theme === "dark" ? "theme.to_light" : "theme.to_dark")} title={t(theme === "dark" ? "theme.to_light" : "theme.to_dark")}>
        <Icon name={theme === "dark" ? "moon" : "sun"} />
        <span>{t(theme === "dark" ? "theme.to_light" : "theme.to_dark")}</span>
      </button>
    </>
  );
  return (
    <header className="mrd-top" data-page={page}>
      <div className="mrd-top-brand">
        <span className="mrd-mark" aria-hidden="true"><i /></span>
        <span className="mrd-top-brand-name">{t("shell.brand_short")}</span>
      </div>
      <div className="mrd-tools">
        {lock ? (
          <div className="mrd-tools-primary">
            <span className="mrd-chip mrd-lock-chip" style={P.lockChip} data-locked={lock.chip} role="status">{t(lock.chip)}<span className="mrd-sr-only"> · {t(lock.crumb)}</span></span>
            <details className="mrd-settings">
              <summary className="mrd-icon-button" aria-label={t("settings.label")} title={t("settings.label")}><Icon name="settings" /></summary>
              <div className="mrd-settings-pop">
                {langThemeTools}
              </div>
            </details>
          </div>
        ) : (
          <>
            <div className="mrd-tools-primary">
              {modeKnown ? (
                <span className="mrd-chip mrd-mode-pill" data-tone={modeKnown === "live" ? "ok" : modeKnown === "paper" ? "warn" : "muted"} data-mode={modeKnown} title={t("mode.pill_title")}>
                  {t(`mode.${modeKnown}` as DeskKey)}
                </span>
              ) : modeUnknown || mode !== null ? (
                <span className="mrd-chip mrd-mode-pill" data-tone="unknown" data-mode="unknown" title={t("mode.unknown_title")}>
                  {t("mode.unknown_chip")}
                </span>
              ) : null}
              <details className="mrd-status">
                <summary className="mrd-chip mrd-status-summary" aria-label={`${shortLabel}: ${detail}`}>
                  <i className="mrd-status-dot" data-tone={tone} aria-hidden="true" />
                  <span className="mrd-status-label" data-tone={tone} role="status">{shortLabel}<span className="mrd-sr-only"> · {detail}</span></span>
                </summary>
                <div className="mrd-status-pop" role="group" aria-label={t("status.popover")}>
                  {mock ? (
                    <div className="mrd-pop-row" data-pop="mock">
                      <span className="mrd-pop-key">{t("status.source")}</span>
                      <span className="mrd-chip mrd-chip-mock" title={t(mockPartial ? "mock.title_partial" : "mock.title")}>
                        {mock !== "ok" ? t("mock.scenario", { scenario: mock }) : t(mockPartial ? "mock.badge_partial" : "mock.badge")}
                      </span>
                    </div>
                  ) : null}
                  <div className="mrd-pop-row" data-pop="freshness">
                    <span className="mrd-pop-key">{t("status.freshness")}</span>
                    {freshness ? <FreshnessChip state={freshness} t={t} language={language} /> : <span className="mrd-pop-value">{t("read.unknown_mark")}</span>}
                  </div>
                  <div className="mrd-pop-row" data-pop="next_run">
                    <span className="mrd-pop-key">{t("status.next_run")}</span>
                    <span className="mrd-pop-value" data-tone={next?.tone ?? "unknown"} data-next-run={next ? next.state : undefined}>{next?.text ?? t("next_run.unknown")}</span>
                  </div>
                  <div className="mrd-pop-row" data-pop="gateways">
                    <span className="mrd-pop-key">{t("status.gateways")}</span>
                    <span className="mrd-pop-value" data-tone={chip.tone}>{gatewayText}</span>
                  </div>
                  <div className="mrd-pop-row" data-pop="clock">
                    <span className="mrd-pop-key">{t("status.clock")}</span>
                    <span className="mrd-pop-value mrd-clock">{clockText}</span>
                  </div>
                </div>
              </details>
            </div>
            <div className="mrd-tools-meta">
              <button type="button" className="mrd-icon-button mrd-top-mask" aria-pressed={masked} onClick={onToggleMask} aria-label={t(masked ? "overview.privacy.show" : "overview.privacy.hide")} title={t(masked ? "overview.privacy.show" : "overview.privacy.hide")}>
                <Icon name={masked ? "eyeOff" : "eye"} />
              </button>
              <details className="mrd-settings">
                <summary className="mrd-icon-button" aria-label={t("settings.label")} title={t("settings.label")}><Icon name="settings" /></summary>
                <div className="mrd-settings-pop">
                  {langThemeTools}
                  {onSignOut ? (
                    <button type="button" className="mrd-settings-item" onClick={onSignOut} title={t("access.signout")}>
                      <span>{userLogin ? `${userLogin} · ${t("access.signout")}` : t("access.signout")}</span>
                    </button>
                  ) : null}
                  <a className="mrd-settings-item" href="/?page=decisions">{t("nav.governance")}</a>
                </div>
              </details>
            </div>
          </>
        )}
      </div>
    </header>
  );
}
