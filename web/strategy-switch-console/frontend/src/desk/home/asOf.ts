import { formatZonedDay, formatZonedHm, resolveTimeZone, zoneLabel } from "../format.ts";
import { dayText } from "./portfolioModel.ts";

/** The calendar day of an instant in the shown zone: "2026-11-02". */
export const zonedDate = (iso: string, timeZone?: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: resolveTimeZone(timeZone) });

/** "10:42 ET" today, "10:42 ET on 2 November" on another day; an unknown time is said, never guessed. */
export function whenText(iso: string | null, nowIso: string | undefined, timeZone?: string): string {
  const time = iso && formatZonedHm(iso, timeZone);
  if (!iso || !time) return "an unknown time";
  const clock = `${time} ${zoneLabel(timeZone)}`;
  if (nowIso && formatZonedDay(iso, timeZone) === formatZonedDay(nowIso, timeZone)) return clock;
  return `${clock} on ${new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: resolveTimeZone(timeZone) })}`;
}

/** When something comes next: "Today, 15:55 ET" or "Thursday 5 November, 09:30 ET". */
export function nextText(iso: string, nowIso: string | undefined, timeZone?: string): string {
  const day = zonedDate(iso, timeZone);
  return `${nowIso && day === zonedDate(nowIso, timeZone) ? "Today" : dayText(day, "weekday")}, ${formatZonedHm(iso, timeZone)} ${zoneLabel(timeZone)}`;
}
