import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { REMINDER_PHASES, reminderCounts } from "../credentials/model.ts";
import type { ReminderPhase } from "../credentials/model.ts";

/**
 * The six-segment reminder strip, as one compact row of label/count pairs rather
 * than six bordered cards. There is deliberately no 14 segment: a legacy 14-day
 * value is counted in the 30 segment by reminderCounts().
 */
export function CredentialsReminderStrip({ counts, t }: {
  counts: Record<ReminderPhase, number>;
  t: DeskTranslate;
}) {
  return (
    <div className="mrd-reminder" role="group" aria-label={t("credentials.reminder.title")} data-reminder-phases={REMINDER_PHASES.join(",")}>
      {REMINDER_PHASES.map(phase => (
        <span key={phase} className="mrd-reminder-cell" data-phase={phase}>
          <span className="mrd-reminder-label">{t(`credentials.reminder.${phase}` as DeskKey)}</span>
          <b className="mrd-reminder-count">{counts[phase]}</b>
        </span>
      ))}
    </div>
  );
}

export function CredentialsReminder({ items, t }: { items: readonly { phase: string }[]; t: DeskTranslate }) {
  return <CredentialsReminderStrip counts={reminderCounts(items)} t={t} />;
}
