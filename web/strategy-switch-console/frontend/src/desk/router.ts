/**
 * The desk is one page. Every hash renders the home page; old deep links open it with
 * the matching right-side drawer, so no bookmark turns into a 404 or a second page.
 */
export const DESK_PAGES = ["home"] as const;
export type DeskPage = (typeof DESK_PAGES)[number];

export const HOME_DRAWERS = ["acct", "cred", "appr", "run", "pref", "risk"] as const;
export type HomeDrawer = (typeof HOME_DRAWERS)[number] | null;

export const DESK_HASH = /^#\/desk(?:[/?]|$)/;

export function isDeskHash(hash: string): boolean {
  return DESK_HASH.test(hash);
}

/**
 * Legacy multi-page console is retired: every URL mounts the single-page Meridian Desk.
 * Kept exported as a constant-false helper for callers/tests checking legacy boot status.
 */
export function bootsLegacyConsole(_search: string, _hash: string): boolean {
  return false;
}

/** Old page segment / ?page= query -> the Meridian Desk drawer that replaces it. */
const LEGACY_DRAWER: Record<string, HomeDrawer> = {
  accounts: "acct",
  performance: null,
  switch: "pref",
  strategies: "pref",
  health: "cred",
  decisions: "appr",
  alerts: "appr",
  logs: "run",
  overview: null,
  home: null,
  strategy: "pref",
  account: "acct",
  alert: "appr",
  log: "run",
  perf: null,
};

function drawerOf(value: string | null): HomeDrawer {
  return value && (HOME_DRAWERS as readonly string[]).includes(value) ? (value as HomeDrawer) : null;
}

export interface DeskRoute {
  page: DeskPage;
  drawer: HomeDrawer;
  /** Optional account target for the account drawer. */
  account: string | null;
  params: URLSearchParams;
}

/**
 * "#/desk/accounts?target=ibkr/tqqq" -> { page: "home", drawer: "acct", account: "ibkr/tqqq" }.
 * An explicit ?drawer= wins over the legacy segment; ?acctd= names the account.
 */
export function parseDeskHash(hash: string): DeskRoute {
  const body = hash.replace(/^#\/desk\/?/, "");
  const [path, query = ""] = body.split("?", 2);
  const segment = (path.split("/")[0] || "").toLowerCase();
  const params = new URLSearchParams(query);
  const explicit = drawerOf(params.get("drawer"));
  const wantsRisk = params.get("tier") !== null || params.get("final") !== null;
  const wantsPref = params.get("adv") === "1";
  const drawer = explicit ?? (wantsRisk ? "risk" : wantsPref ? "pref" : LEGACY_DRAWER[segment] ?? null);
  return {
    page: "home",
    drawer,
    account: params.get("acctd") ?? params.get("target"),
    params,
  };
}

/** Review/deep-link overrides on the query string, including retired ?page= deep links. */
export function searchDrawer(search: string): { drawer: HomeDrawer; account: string | null; decision: string | null } {
  const params = new URLSearchParams(search);
  const explicit = drawerOf(params.get("drawer"));
  const wantsRisk = params.get("tier") !== null || params.get("final") !== null;
  const wantsPref = params.get("adv") === "1";
  const legacyPage = (params.get("page") ?? "").trim().toLowerCase();
  const fromLegacyPage = legacyPage ? (LEGACY_DRAWER[legacyPage] ?? null) : null;
  const rawDecision = params.get("decision")?.trim() ?? "";
  return {
    drawer: explicit ?? (wantsRisk ? "risk" : wantsPref ? "pref" : fromLegacyPage),
    account: params.get("acctd") ?? params.get("acct"),
    decision: rawDecision || null,
  };
}

/** Query params that open a drawer on load; closing a drawer removes them. */
const DRAWER_PARAMS = ["drawer", "acctd", "acct", "tier", "final", "adv", "page", "decision"] as const;

/** Any other hash form (e.g. "#/overview?drawer=run") keeps its path and loses only the drawer params. */
function closedHash(hash: string): string {
  const at = hash.indexOf("?");
  if (at < 0) return hash;
  const params = new URLSearchParams(hash.slice(at + 1));
  for (const key of DRAWER_PARAMS) params.delete(key);
  const rest = params.toString();
  return rest ? `${hash.slice(0, at)}?${rest}` : hash.slice(0, at);
}

/** The search string and hash to keep once a drawer is closed, so a reload does not reopen it. */
export function closedDrawerLocation(search: string, hash: string): { search: string; hash: string } {
  const params = new URLSearchParams(search);
  for (const key of DRAWER_PARAMS) params.delete(key);
  const rest = params.toString();
  return { search: rest ? `?${rest}` : "", hash: isDeskHash(hash) ? "#/desk" : closedHash(hash) };
}

export function deskHash(_page?: DeskPage): string {
  return "#/desk";
}

/** There is no page nav any more, so the number hotkeys never switch anything. */
export function hotkeyPage(_event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; target: unknown }): DeskPage | null {
  return null;
}

/** Review overrides that are not persisted: ?theme=light|dark and ?lang=zh|en. */
export function urlOverrides(search: string): { theme: "light" | "dark" | null; language: "zh" | "en" | null } {
  const params = new URLSearchParams(search);
  const theme = params.get("theme");
  const lang = params.get("lang");
  return {
    theme: theme === "light" || theme === "dark" ? theme : null,
    language: lang === "zh" || lang === "zh-CN" ? "zh" : lang === "en" ? "en" : null,
  };
}
