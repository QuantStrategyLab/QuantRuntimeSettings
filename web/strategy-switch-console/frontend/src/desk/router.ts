/**
 * The console is one page with four areas. The hash names the area, so the browser's back button works and
 * every area can be linked. Older links (?page=, ?drawer=, retired hash pages) still open the right place.
 */
export const DESK_AREAS = ["overview", "accounts", "settings", "activity"] as const;
export type DeskArea = (typeof DESK_AREAS)[number];

/** A place inside an area that a link can lead to. */
export type DeskFocus = "todo" | "controls" | "tokens" | "loss";

export interface DeskRoute {
  area: DeskArea;
  focus: DeskFocus | null;
  /** The account whose details are open, or whose loss setting is shown. */
  account: string | null;
  /** The decision a notification link points to. */
  decision: string | null;
}

type Place = readonly [DeskArea, DeskFocus?];

/** Names used by links, notifications and bookmarks -> the place that answers them today. */
const PLACES: Record<string, Place> = {
  overview: ["overview"], home: ["overview"], performance: ["overview"], perf: ["overview"],
  decisions: ["overview", "todo"], alerts: ["overview", "todo"], alert: ["overview", "todo"], appr: ["overview", "todo"], todo: ["overview", "todo"],
  controls: ["overview", "controls"],
  accounts: ["accounts"], account: ["accounts"], acct: ["accounts"],
  health: ["settings", "tokens"], cred: ["settings", "tokens"], tokens: ["settings", "tokens"],
  settings: ["settings"], switch: ["settings"], strategies: ["settings"], strategy: ["settings"], pref: ["settings"],
  risk: ["settings", "loss"], loss: ["settings", "loss"],
  activity: ["activity"], logs: ["activity"], log: ["activity"], run: ["activity"],
};

export const DESK_HASH = /^#\/desk(?:[/?]|$)/;

export function isDeskHash(hash: string): boolean {
  return DESK_HASH.test(hash);
}

/** The place the parameters name, or null when they name none. An explicit ?drawer= wins over ?page=. */
function placeOf(params: URLSearchParams, segment = ""): Place | null {
  const named = (key: string) => PLACES[(params.get(key) ?? "").trim().toLowerCase()];
  if (named("drawer")) return named("drawer");
  if (params.has("tier") || params.has("final")) return PLACES.risk;
  if (params.get("adv") === "1") return PLACES.pref;
  if (params.get("tab") === "credentials") return PLACES.tokens;
  return PLACES[segment] ?? named("page") ?? null;
}

const text = (params: URLSearchParams, ...keys: string[]) => keys.map(key => params.get(key)?.trim()).find(Boolean) ?? null;

/**
 * "#/desk/accounts?target=ibkr/demo" -> the accounts area with that account open. A hash that names a place
 * wins; otherwise the query string decides, and an unknown address opens the overview.
 */
export function parseRoute(hash: string, search = ""): DeskRoute {
  const [path, query = ""] = hash.replace(/^#\/?(?:desk\/?)?/, "").split("?", 2);
  const inHash = new URLSearchParams(query);
  const inSearch = new URLSearchParams(search);
  const fromHash = placeOf(inHash, path.split("/")[0].toLowerCase());
  const params = fromHash ? inHash : inSearch;
  // A named place inside an area also names the area, so an old link still leads to a place that has moved.
  const inside = PLACES[text(params, "focus") ?? ""];
  const [area, focus = null] = (inside?.[1] ? inside : null) ?? fromHash ?? placeOf(inSearch) ?? PLACES.overview;
  return {
    area,
    focus,
    account: text(params, "target", "acctd", "acct"),
    decision: text(params, "decision"),
  };
}

export function deskHash(area: DeskArea = "overview", { focus = null, account = null }: Partial<Pick<DeskRoute, "focus" | "account">> = {}): string {
  const params = new URLSearchParams();
  if (focus) params.set("focus", focus);
  if (account) params.set("target", account);
  const query = params.toString();
  return `#/desk/${area}${query ? `?${query}` : ""}`;
}

/** Review overrides that are not persisted: ?theme=light|dark. */
export function urlOverrides(search: string): { theme: "light" | "dark" | null } {
  const theme = new URLSearchParams(search).get("theme");
  return { theme: theme === "light" || theme === "dark" ? theme : null };
}
