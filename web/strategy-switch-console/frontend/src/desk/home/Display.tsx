import type { ReactNode } from "react";
import type { ThemePreference, TimeSource } from "../../lib/prefs";
import type { DeskTranslate } from "../i18n/index.ts";
import { zoneName } from "../format.ts";

/** One choice out of two or three words. */
export function Switch<Id extends string>({ label, options, value, onChange }: { label: string; options: readonly (readonly [Id, string])[]; value: Id; onChange?: (id: Id) => void }) {
  return (
    <div className="mrd-switch" role="group" aria-label={label}>
      {options.map(([id, text]) => <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange?.(id)}>{text}</button>)}
    </div>
  );
}

const Row = ({ name, note, children }: { name: string; note: string; children: ReactNode }) => (
  <li className="mrd-set-row"><b>{name}</b>{children}<small>{note}</small></li>
);

/** How the page looks on this device, and signing out. */
export function Display({ t, theme, onTheme, masked, onToggleMask, consoleZone, timeSource, onTimeSource, onSignOut, userLogin }: {
  t: DeskTranslate;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  masked: boolean;
  onToggleMask: () => void;
  /** The configured zone; the other choice is the zone of this device. */
  consoleZone?: string;
  timeSource: TimeSource;
  onTimeSource?: (source: TimeSource) => void;
  onSignOut?: () => void;
  /** Who is signed in, when the session names a login. */
  userLogin: string | null;
}) {
  return (
    <section className="mrd-set" aria-labelledby="desk-display-title">
      <h2 id="desk-display-title">{t("set.display_title")}</h2>
      <ul className="mrd-rows">
        <Row name={t("set.times")} note={t("set.times_note")}>
          <Switch label={t("set.times")} value={timeSource} onChange={onTimeSource} options={[["console", zoneName(consoleZone)], ["device", t("set.device")]]} />
        </Row>
        <Row name={t("set.amounts")} note={t("set.amounts_note")}>
          <Switch label={t("set.amounts")} value={masked ? "hidden" : "shown"} onChange={next => { if ((next === "hidden") !== masked) onToggleMask(); }} options={[["shown", t("set.shown")], ["hidden", t("set.hidden")]]} />
        </Row>
        <Row name={t("set.theme")} note={t("set.theme_note")}>
          <Switch label={t("set.theme")} value={theme} onChange={onTheme} options={[["light", t("set.light")], ["dark", t("set.dark")], ["system", t("set.device")]]} />
        </Row>
        {onSignOut ? <Row name={t("set.signed_in")} note={userLogin ?? t("set.signed_in_note")}><button type="button" className="mrd-link" onClick={onSignOut}>{t("set.signout")}</button></Row> : null}
      </ul>
    </section>
  );
}
