import type { GatewayState, Mode, Read } from "../contract/types";
import type { N1Read, N1Ribbon } from "../contract/n1";
import type { MockScenario } from "../api/mock.ts";
import { freshnessView, upcomingRun, type FreshnessChipState } from "../components/stateModel.ts";
import { coverageText } from "../api/n1.ts";
import { formatAge, formatUtcDayLabel, formatUtcHm, formatZonedDay, formatZonedHm, formatZonedTime, zoneLabel } from "../format.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { Icon } from "./icons";

/** Gateway chip state: a read, still loading, or a failed ribbon request. Unknown is never "down". */
export type GatewayChip = { kind: "read"; read: Read<GatewayState> } | { kind: "loading" } | { kind: "failed" };

/** The shared ribbon's `next_run` read; null while the ribbon is not ready. */
export type NextRunRead = N1Ribbon["next_run"];

/** Locked shell: the single chip that replaces every data read. */
export interface ShellLock {
  crumb: DeskKey;
  chip: DeskKey;
}

interface TopBarProps {
  t: DeskTranslate;
  gateway?: GatewayChip;
  nowIso?: string;
  /** Resolved console zone for absolute times; absent means UTC. */
  timeZone?: string;
  mock?: MockScenario | null;
  mockPartial?: boolean;
  freshness?: FreshnessChipState | null;
  lock?: ShellLock | null;
  mode?: N1Read<Mode> | null;
  nextRun?: NextRunRead | null;
  userLogin?: string | null;
  masked?: boolean;
  approvals?: number | null;
  onToggleMask?: () => void;
  onSignOut?: () => void;
  onTheme?: () => void;
  onOpenApprovals?: () => void;
  onOpenRun?: () => void;
  onOpenSettings?: () => void;
}

function gatewayView(chip: GatewayChip | undefined): { key: DeskKey | null; tone: string; ageSeconds?: number } {
  if (!chip || chip.kind === "loading") return { key: "gateway.loading", tone: "unknown" };
  if (chip.kind === "failed") return { key: "gateway.failed", tone: "unknown" };
  const read = chip.read;
  if (read.status === "unknown") {
    // The backend has no gateway source; a permanent "unknown" label would only be noise.
    if (read.reason === "not_supported") return { key: null, tone: "unsupported" };
    return { key: "gateway.unknown", tone: "unknown" };
  }
  if (read.status === "stale") return { key: "gateway.stale", tone: "attn", ageSeconds: read.age_seconds };
  const tone = read.value === "all_reachable" ? "ok" : read.value === "degraded" ? "attn" : "block";
  return { key: `gateway.${read.value}` as DeskKey, tone };
}

function freshnessTone(freshness: FreshnessChipState | null | undefined): string {
  // A missing freshness read is unknown, never "all good".
  if (!freshness) return "unknown";
  if (freshness.kind !== "read") return "unknown";
  if (freshness.data_status === "unavailable") return "block";
  if (freshness.data_status === "stale") return "attn";
  return "ok";
}

const TONE_RANK: Record<string, number> = { ok: 0, unknown: 1, attn: 2, block: 3 };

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
  unknown: "status.partly_unknown",
};

/** A stored UTC instant as "HH:MM", with its UTC date label in front on another day. */
export function utcWhen(iso: string, nowIso: string, timeZone?: string): string | null {
  if (timeZone !== undefined) {
    const zoned = formatZonedHm(iso, timeZone);
    if (zoned === null) return null;
    const sameDay = formatZonedDay(iso, timeZone) === formatZonedDay(nowIso, timeZone);
    const label = sameDay ? null : formatZonedDay(iso, timeZone);
    return label ? `${label} ${zoned}` : zoned;
  }
  const time = formatUtcHm(iso);
  if (time === null) return null;
  const day = iso.slice(0, 10) === nowIso.slice(0, 10) ? null : formatUtcDayLabel(iso);
  return day ? `${day} ${time}` : time;
}

/** The screen-reader clock: console zone when set, otherwise UTC HH:mm. */
function clockText(nowIso: string, timeZone: string | undefined): string {
  return (timeZone === undefined ? formatUtcHm(nowIso) : formatZonedTime(nowIso, timeZone)) ?? "";
}

/** Next scheduled run chip; a past or null value is unknown, never "no run". */
export function nextRunView(read: NextRunRead, nowIso: string, t: DeskTranslate, timeZone?: string): { text: string; tone: string; state: string } {
  const value = upcomingRun(read, nowIso);
  if (!value) return { text: t("next_run.unknown"), tone: "unknown", state: "unknown" };
  const params = { time: utcWhen(value.due_at, nowIso, timeZone) ?? "--:--", zone: timeZone === undefined ? "UTC" : zoneLabel(timeZone), target: value.target_id };
  if (read.status === "partial") return { text: t("next_run.partial", { ...params, coverage: coverageText(read.coverage) }), tone: "unknown", state: "partial" };
  if (read.status === "stale") return { text: t("next_run.stale", { ...params, age: formatAge(read.age_seconds) ?? "—" }), tone: "unknown", state: "stale" };
  return { text: t("next_run.known", params), tone: "muted", state: "known" };
}

/**
 * Console v5 top bar: brand, approvals, mode, status dot, privacy eye and settings gear.
 * There is no page navigation; every control opens a drawer or toggles amounts only.
 */
export function TopBar({
  t, gateway, nowIso = "", timeZone, mode = null, nextRun = null, mockPartial = false,
  masked = false, approvals = null, lock, mock, freshness = null, userLogin = null, onSignOut, onToggleMask, onOpenApprovals, onOpenRun, onOpenSettings,
}: TopBarProps) {
  const chip = gatewayView(gateway);
  const next = nextRun ? nextRunView(nextRun, nowIso, t, timeZone) : null;
  const modeKnown = mode !== null && mode.status === "known" ? mode.value : null;
  // Derive the unknown flag from the single mode read; a second prop can drift.
  const modeUnknown = modeKnown === null;
  const nextUnsupported = nextRun?.status === "unknown"
    && (nextRun.reason === "not_supported" || nextRun.reason === "source_unavailable");
  const runtimeTone = worstTone([
    chip.tone === "unsupported" ? null : chip.tone,
    modeUnknown ? "unknown" : null,
    next?.tone === "unknown" && !nextUnsupported ? "unknown" : null,
  ]);
  const tone = worstTone([runtimeTone, freshnessTone(freshness)]);
  // Name the pilot when it is the only unknown, so another unknown read still looks different.
  const pilotOnly = tone === "unknown" && runtimeTone === "ok" && freshness?.kind === "failed" && freshness.source === "pilot";
  const shortLabel = t(pilotOnly ? "status.pilot_unknown" : STATUS_LABEL[tone]);
  const detail = chip.key ? t(chip.key, { age: formatAge(chip.ageSeconds) ?? "—" }) : "";

  return (
    <header className="mrd-top mrd-v5bar">
      <a className="mrd-v5brand" href="#/desk" aria-label={t("shell.brand")}>
        <svg className="mrd-v5logo" viewBox="0 0 64 64" aria-hidden="true">
          <rect width="64" height="64" rx="14" fill="var(--mrd-violet)" />
          <path d="M14 42 H24 V33 H35 V24 H50" fill="none" stroke="var(--mrd-on-accent)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="5" />
          <circle cx="50" cy="24" r="4" fill="var(--mrd-panel-2)" />
          <path d="M14 50 H50" stroke="var(--mrd-bg)" strokeWidth="4" strokeLinecap="round" />
        </svg>
        <span>QSL</span>
      </a>
      {lock ? (
        <div className="mrd-tools-primary mrd-v5primary">
          <span className="mrd-chip mrd-lock-chip" style={{ color: "var(--mrd-unknown)" }} data-locked={lock.chip} role="status">{t(lock.chip)}<span className="mrd-sr-only"> · {t(lock.crumb)}</span></span>
        </div>
      ) : (
        <>
          <div className="mrd-tools-primary mrd-v5primary">
          <button type="button" className="mrd-v5pill" onClick={onOpenApprovals} data-top="approvals" data-empty={approvals === 0 ? "true" : undefined} aria-label={t("home.approvals")}>
            <span className="mrd-v5label">{t("home.approvals")}</span>
            {approvals === null ? <b className="mrd-v5count" data-unknown="true">—</b> : approvals > 0 ? <b className="mrd-v5count">{approvals}</b> : null}
          </button>
          {mock ? <span className="mrd-v5pill mrd-v5mockbadge" data-mock={mockPartial ? "partial" : "all"} title={t(mockPartial ? "mock.title_partial" : "mock.title")}>{t(mockPartial ? "mock.badge_partial" : "mock.badge")}</span> : null}
          <button type="button" className="mrd-v5pill mrd-v5status" onClick={onOpenRun} data-top="status">
            <i className="mrd-status-dot" data-tone={tone} aria-hidden="true" />
            <span role="status">{shortLabel}{detail ? <span className="mrd-sr-only"> · {detail}</span> : null}</span>
          </button>
          </div>
          <div className="mrd-tools-meta mrd-v5meta-tools">
          <button type="button" className="mrd-v5icon mrd-v5eye" aria-pressed={masked} onClick={onToggleMask}
            aria-label={t(masked ? "overview.privacy.show" : "overview.privacy.hide")}
            title={t(masked ? "overview.privacy.show" : "overview.privacy.hide")}>
            <Icon name={masked ? "eyeOff" : "eye"} />
          </button>
          <button type="button" className="mrd-v5icon mrd-v5gear" onClick={onOpenSettings} aria-label={t("home.settings")} title={t("home.settings")}>
            <Icon name="settings" />
            {typeof approvals === "number" && approvals > 0 ? <i className="mrd-v5geardot" data-tone="attn" aria-hidden="true" /> : null}
          </button>
          <span className="mrd-v5sr" data-mode={modeKnown ?? "unknown"}>
            {modeKnown ? t(`mode.${modeKnown}` as DeskKey) : t("mode.unknown_chip")}
          </span>
          {freshness ? (() => { const view = freshnessView(freshness); return <span className="mrd-v5sr" data-freshness={freshness.kind === "read" ? freshness.data_status : freshness.kind}>{t(view.key, { age: view.age ?? "—" })}</span>; })() : null}
          <span className="mrd-v5sr mrd-clock">{clockText(nowIso, timeZone)}</span>
          {next ? <span className="mrd-v5sr" data-next-run={next.state}>{next.text}</span> : null}
          {userLogin ? <span className="mrd-v5sr">{userLogin}</span> : null}
          <a className="mrd-v5pill mrd-v5navlink" href="/?page=decisions">{t("nav.governance")}</a>
          {onSignOut ? <button type="button" className="mrd-v5pill mrd-v5navlink" onClick={onSignOut}>{t("access.signout")}</button> : null}
          </div>
        </>
      )}
    </header>
  );
}
