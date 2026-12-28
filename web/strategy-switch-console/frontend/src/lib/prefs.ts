export type ThemePreference = "light" | "dark" | "system";
export type UpDownPreference = "green-up" | "red-up";
/** Whose clock the console shows: the configured zone or the zone of this device. */
export type TimeSource = "console" | "device";
export type DefaultRange = "1M" | "3M" | "YTD" | "1Y" | "ALL";

export interface Preferences {
  theme: ThemePreference;
  upDown: UpDownPreference;
  hideAmounts: boolean;
  defaultRange: DefaultRange;
  timeSource: TimeSource;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  upDown: "green-up",
  hideAmounts: false,
  defaultRange: "YTD",
  timeSource: "console",
};

const KEYS = {
  // Existing storage keys are retained so returning users keep their choices.
  theme: "qsl-theme-preference",
  upDown: "qsl-updown-preference",
  hideAmounts: "qsl-hide-amounts",
  defaultRange: "qsl-default-range",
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

export function normalizeUpDown(value: string | null): UpDownPreference {
  return value === "red-up" || value === "green-up" ? value : DEFAULT_PREFERENCES.upDown;
}

export function normalizeRange(value: string | null): DefaultRange {
  return value === "1M" || value === "3M" || value === "YTD" || value === "1Y" || value === "ALL" ? value : DEFAULT_PREFERENCES.defaultRange;
}

export function loadPreferences(): Preferences {
  return {
    theme: normalizeTheme(safeGet(KEYS.theme)),
    upDown: normalizeUpDown(safeGet(KEYS.upDown)),
    hideAmounts: safeGet(KEYS.hideAmounts) === "1",
    defaultRange: normalizeRange(safeGet(KEYS.defaultRange)),
    timeSource: safeGet(KEYS.timeSource) === "device" ? "device" : "console",
  };
}

/** Writes every key (never short-circuits) and reports whether all of them persisted. */
export function savePreferences(prefs: Preferences): boolean {
  const results = [
    safeSet(KEYS.theme, prefs.theme),
    safeSet(KEYS.upDown, prefs.upDown),
    safeSet(KEYS.hideAmounts, prefs.hideAmounts ? "1" : "0"),
    safeSet(KEYS.defaultRange, prefs.defaultRange),
    safeSet(KEYS.timeSource, prefs.timeSource),
  ];
  const saved = results.every(Boolean);
  return saved;
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): "light" | "dark" {
  return preference === "system" ? (systemPrefersDark ? "dark" : "light") : preference;
}
