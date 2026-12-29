import type { GatewayState, Mode, Read } from "../contract/types";
import type { N1Read, N1Ribbon } from "../contract/n1";
import { freshnessView, upcomingRun, type FreshnessChipState } from "../components/stateModel.ts";
import { coverageText } from "../api/n1.ts";
import { formatAge, formatUtcDayLabel, formatUtcHm, formatZonedDay, formatZonedHm, formatZonedTime, zoneLabel } from "../format.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { DESK_AREAS, deskHash, type DeskArea } from "../router.ts";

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
  freshness?: FreshnessChipState | null;
  lock?: ShellLock | null;
  mode?: N1Read<Mode> | null;
  nextRun?: NextRunRead | null;
  /** The area on screen, marked in the navigation. */
  area?: DeskArea;
  /** Things waiting for the owner; null while that is unknown. */
  todo?: number | null;
  /** Shown when this sign-in sees the trading controls: leads there from every area. */
  showStop?: boolean;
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

/** The bar: brand, the way to the stop controls and the four areas. The data status is spoken; the pages show it in words. */
export function TopBar({
  t, gateway, nowIso = "", timeZone, mode = null, nextRun = null, area = "overview", todo = null, showStop = false, lock, freshness = null,
}: TopBarProps) {
  const chip = gatewayView(gateway);
  const next = nextRun ? nextRunView(nextRun, nowIso, t, timeZone) : null;
  // Derive the unknown flag from the single mode read; a second prop can drift.
  const modeKnown = mode !== null && mode.status === "known" ? mode.value : null;
  const nextUnsupported = nextRun?.status === "unknown"
    && (nextRun.reason === "not_supported" || nextRun.reason === "source_unavailable");
  const runtimeTone = worstTone([
    chip.tone === "unsupported" ? null : chip.tone,
    modeKnown === null ? "unknown" : null,
    next?.tone === "unknown" && !nextUnsupported ? "unknown" : null,
  ]);
  const tone = worstTone([runtimeTone, freshnessTone(freshness)]);
  // Name the pilot when it is the only unknown, so another unknown read still looks different.
  const pilotOnly = tone === "unknown" && runtimeTone === "ok" && freshness?.kind === "failed" && freshness.source === "pilot";
  const detail = chip.key ? t(chip.key, { age: formatAge(chip.ageSeconds) ?? "—" }) : "";
  const age = freshness ? freshnessView(freshness) : null;

  return (
    <header className="mrd-bar">
      <a className="mrd-brand" href={deskHash()}>
        <svg viewBox="0 0 26 26" aria-hidden="true"><rect x=".75" y=".75" width="24.5" height="24.5" /><path d="M6 19h14M6 15h9M6 11h12M6 7h6" /><rect x="17" y="5" width="3" height="3" /></svg>
        <span><span className="mrd-brand-org">{t("shell.org")} </span>{t("shell.brand")}</span>
      </a>
      {lock ? (
        <span className="mrd-lock" data-locked={lock.chip} role="status">{t(lock.chip)}</span>
      ) : <>
        {showStop ? <a className="mrd-stoplink" href={deskHash("overview", { focus: "controls" })}>{t("bar.stop")}</a> : null}
        <nav className="mrd-areas" aria-label={t("shell.nav_label")}>
          {DESK_AREAS.map(id => (
            <a key={id} href={deskHash(id)} aria-current={id === area ? "page" : undefined} data-area={id}>
              {t(`area.${id}`)}
              {id !== "overview" || todo === 0 ? null : todo === null ? <span className="mrd-sr-only" data-unknown="true">, {t("area.todo_unknown")}</span>
                : <b className="mrd-count" aria-label={t("area.todo_count", { count: todo })}>{todo}</b>}
            </a>
          ))}
        </nav>
        <div className="mrd-sr-only">
          <p role="status" data-tone={tone}>{t(pilotOnly ? "status.pilot_unknown" : STATUS_LABEL[tone])}{detail ? `. ${detail}` : ""}</p>
          <p data-mode={modeKnown ?? "unknown"}>{t(modeKnown ? `mode.${modeKnown}` as DeskKey : "mode.unknown_chip")}</p>
          {freshness && age ? <p data-freshness={freshness.kind === "read" ? freshness.data_status : freshness.kind}>{t(age.key, { age: age.age ?? "—" })}</p> : null}
          <p>{clockText(nowIso, timeZone)}</p>
          {next ? <p data-next-run={next.state}>{next.text}</p> : null}
        </div>
      </>}
    </header>
  );
}
