export type ThemePreference = "light" | "dark" | "system";
/** Whose clock the console shows: the configured zone or the zone of this device. */
export type TimeSource = "console" | "device";

export interface Preferences {
  theme: ThemePreference;
  timeSource: TimeSource;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  timeSource: "console",
};

const KEYS = {
  // Existing storage keys are retained so returning users keep their choices.
  theme: "qsl-theme-preference",
  timeSource: "qsl-time-source",
} as const;

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Returns true only when the value reads back, so a silent failure is never reported as saved. */
function safeSet(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return window.localStorage.getItem(key) === value;
  } catch {
    // Optional preference; storage may be unavailable.
    return false;
  }
}

export function normalizeTheme(value: string | null): ThemePreference {
  return value === "light" || value === "dark" || value === "system" ? value : DEFAULT_PREFERENCES.theme;
}

export function loadPreferences(): Preferences {
  return {
    theme: normalizeTheme(safeGet(KEYS.theme)),
    timeSource: safeGet(KEYS.timeSource) === "device" ? "device" : "console",
  };
}

/** Writes every key (never short-circuits) and reports whether all of them persisted. */
export function savePreferences(prefs: Preferences): boolean {
  const results = [
    safeSet(KEYS.theme, prefs.theme),
    safeSet(KEYS.timeSource, prefs.timeSource),
  ];
  const saved = results.every(Boolean);
  return saved;
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): "light" | "dark" {
  return preference === "system" ? (systemPrefersDark ? "dark" : "light") : preference;
}
