// Account identity and strategy display helpers.
import { displayName } from "../../../display_names.js";
import { DEFAULT_STRATEGY_PROFILES } from "../../../strategy_profiles_asset.js";

const ROUTE_ALIASES = new Set(["paper", "sg", "hk", "live", "firstrade", "crypto_combo"]);

const LEGACY_IBKR_STRATEGY_ALIASES = new Set(["soxl", "tqqq", "global etf", "russell top 50"]);

export type AccountIdentity = {
  kind: "nickname" | "masked" | "alias" | "generic";
  text: string;
  tail: string;
  alias: string;
  platform: string;
  environment: string;
};

function identityText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function identityFold(value: string): string {
  return value.trim().toLowerCase();
}

function singleBrokerNumber(selector: unknown): string {
  const text = identityText(selector);
  if (!text) return "";
  const tokens = text.split(/[\s,;]+/).filter(Boolean);
  if (tokens.length !== 1 || !/^U\d{5,}$/i.test(tokens[0])) return "";
  return tokens[0];
}

function fullAccountNumber(value: string): boolean {
  return /^U\d{5,}$/i.test(value);
}

function routeAlias(label: string, key: string): string {
  if (label && ROUTE_ALIASES.has(identityFold(label))) return label;
  if (key && ROUTE_ALIASES.has(identityFold(key))) return key;
  return "";
}

export function strategyOccupiedNames(profiles: Array<Record<string, unknown> | null | undefined>, currentProfile?: unknown, currentName?: unknown): string[] {
  const names: string[] = [];
  if (typeof currentProfile === "string" && currentProfile.trim()) names.push(currentProfile.trim());
  if (typeof currentName === "string" && currentName.trim()) names.push(currentName.trim());
  for (const profile of profiles) {
    if (!profile) continue;
    if (NORMALIZED_DISPLAY_IDS.has(catalogText(profile, "profile"))) names.push(strategyDisplayName(profile, "zh"), strategyDisplayName(profile, "en"));
    for (const field of ["profile", "label", "label_zh", "label_en"]) {
      const value = profile[field];
      if (typeof value === "string" && value.trim()) names.push(value.trim());
    }
  }
  return names;
}

export function accountIdentity(account: { label?: unknown; key?: unknown; account_selector?: unknown }, platformLabel: string, environmentLabel: string, occupiedNames: string[] = []): AccountIdentity {
  const label = identityText(account.label);
  const key = identityText(account.key);
  const platform = identityText(platformLabel);
  const environment = identityText(environmentLabel);
  const occupied = new Set(occupiedNames.map(identityFold).filter(Boolean));
  const ibkr = identityFold(platform) === "ibkr";
  const accountNumber = ibkr ? singleBrokerNumber(account.account_selector) : "";
  const labelIsNumber = fullAccountNumber(label);
  const base = { text: "", tail: "", alias: "", platform, environment };
  const legacyStrategyLabel = Boolean(accountNumber) && LEGACY_IBKR_STRATEGY_ALIASES.has(identityFold(label));
  const occupiedLabel = Boolean(label) && (occupied.has(identityFold(label)) || identityFold(label) === identityFold(platform) || legacyStrategyLabel);
  if (label && !occupiedLabel && !labelIsNumber && !ROUTE_ALIASES.has(identityFold(label))) return { ...base, kind: "nickname", text: label };
  if (accountNumber && (occupiedLabel || labelIsNumber || !label)) return { ...base, kind: "masked", tail: accountNumber };
  const configuredAlias = displayName("accounts", key, "en", "", platform);
  if (configuredAlias && configuredAlias !== key) return { ...base, kind: "alias", alias: configuredAlias };
  const alias = routeAlias(labelIsNumber ? "" : label, key);
  if (alias) return { ...base, kind: "alias", alias: displayName("accounts", alias, "en", alias, platform) };
  return { ...base, kind: "generic" };
}

export function formatAccountIdentity(identity: AccountIdentity, translate: (key: string, values?: Record<string, string>) => string): string {
  if (identity.kind === "masked") return identity.tail;
  if (identity.kind === "alias") return translate("账户 · {alias}", { alias: identity.alias });
  if (identity.kind === "generic") return translate("账户");
  return identity.text;
}

export function accountDisplayTitle(account: { label?: unknown; key?: unknown; account_selector?: unknown }, platformLabel: string, environmentLabel: string, occupiedNames: string[] = []): string {
  return formatAccountIdentity(accountIdentity(account, platformLabel, environmentLabel, occupiedNames), (key, values = {}) => key.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_match, name: string) => values[name] || ""));
}

export function unnamedDecisionOrdinal(items: Array<{ id: string; title: string }>, item: { id: string; title: string }): number {
  if (item.title !== "未命名策略") return 0;
  const same = items.filter(entry => entry.title === "未命名策略");
  if (same.length < 2) return 0;
  const index = same.findIndex(entry => entry.id === item.id);
  return index < 0 ? 0 : index + 1;
}

function catalogText(profile: object | null | undefined, key: string): string {
  const value = profile && key in profile ? (profile as Record<string, unknown>)[key] : "";
  return typeof value === "string" ? value.trim() : "";
}

const NORMALIZED_DISPLAY_IDS = new Set(DEFAULT_STRATEGY_PROFILES.map(profile => profile.profile));

const NORMALIZED_DISPLAY_LABELS = new Map(DEFAULT_STRATEGY_PROFILES
  .filter(profile => NORMALIZED_DISPLAY_IDS.has(profile.profile))
  .map(profile => [profile.profile, { label_zh: profile.label_zh, label_en: profile.label_en }]));

export function strategyDisplayName(profile: object | null | undefined, language: "zh" | "en"): string {
  const labels = NORMALIZED_DISPLAY_LABELS.get(catalogText(profile, "profile")) || profile;
  return displayName("strategies", catalogText(profile, "profile"), language, catalogText(labels, language === "zh" ? "label_zh" : "label_en") || "未命名策略");
}

export function strategyNote(profile: object | null | undefined, language: "zh" | "en"): string {
  return catalogText(profile, language === "zh" ? "description_zh" : "description_en");
}

const FROZEN_RESEARCH_NAMES: Record<string, { zh: string; en: string; version: string; configHash: string; sourceRevision: string; runtimeRevision: string | null; noteZh: string; noteEn: string }> = {
  soxl_soxx_core_only_p2_v7_longterm_compounding_cash_reserve: {
    zh: "SOXL/SOXX 核心复利（现金保留）", en: "SOXL/SOXX Core Compounding (Cash Reserve)", version: "V7",
    configHash: "843ab4e93e81985c2b3becc61a2f0b971508ccf25afa59acf402e75f574514d1",
    sourceRevision: "07b164d95f2ab4d4c54fd993f6f2040bd207d664", runtimeRevision: "f30e7b1910df8da22fdcedc347ab847df5adcd76",
    noteZh: "冻结候选实际保留 3% 现金，修正现金保留的源码行为，沿用 V6 预注册参数；V7 不表示 AI 优化次数。",
    noteEn: "Frozen source-correctness candidate with an actual 3% cash reserve and unchanged V6 pre-registered parameters. V7 is not an AI optimization count.",
  },
  tqqq_core_only_p2_v5: {
    zh: "TQQQ 核心趋势", en: "TQQQ Core Trend", version: "V5",
    configHash: "e6422cf7c3819734ec300a7bfa3d936d5273993c0ce865dfe0218d7b7f8426e2",
    sourceRevision: "5f0c30cdcaf3ee0f3f1c050acbe172580ea40c81", runtimeRevision: "730ad9f3983bd90cd75adecb67fcf483ffb96736",
    noteZh: "冻结核心研究候选；版本标识不表示采用、运行通道或 AI 来源。",
    noteEn: "Frozen core research candidate. Its version does not establish adoption, execution lane or AI provenance.",
  },
  tqqq_core_only_p2_v9_benchmark_drawdown_guard: {
    zh: "TQQQ 基准回撤防护", en: "TQQQ Benchmark Drawdown Guard", version: "V9",
    configHash: "c2c3d7ce1333f8f1675f40cd4c45ffa89d83f0dcf99b2a475840d0f87ab64dce",
    sourceRevision: "fe5c0377faa11b0010243e3ef32f8b7256d63992", runtimeRevision: null,
    noteZh: "独立冻结的 QQQ 基准回撤防护研究候选；不能继承 V5 资料或交易权限。",
    noteEn: "Separate frozen QQQ benchmark drawdown-guard research candidate. It has separate research results and no trading permission.",
  },
};

function frozenResearchIdentity(candidateId: unknown) {
  return typeof candidateId === "string" && Object.prototype.hasOwnProperty.call(FROZEN_RESEARCH_NAMES, candidateId) ? FROZEN_RESEARCH_NAMES[candidateId] : null;
}

const SOXL_R6_STUDY = "soxl_v7_twelve_basic_split_close_development_v1";

export function candidateDisplayName(candidateId: unknown, language: "zh" | "en"): string {
  const known = frozenResearchIdentity(candidateId);
  const fallback = known?.[language] || (language === "zh" ? "未命名策略" : "Unnamed strategy");
  return known ? displayName("strategies", String(candidateId), language, fallback) : fallback;
}

export function strategySelectionName(profile: object | null | undefined, profiles: object[], language: "zh" | "en"): string {
  const name = strategyDisplayName(profile, language);
  const label = name === "未命名策略" && language === "en" ? "Unnamed strategy" : name;
  const id = catalogText(profile, "profile");
  const sameIds = new Set(profiles.filter(item => strategyDisplayName(item, language) === name).map(item => catalogText(item, "profile")).filter(Boolean));
  return id && sameIds.size > 1 ? `${label} · ${id}` : label;
}

export type StrategyIdentityRecord = {
  candidateId?: unknown; configHash?: unknown; sourceRevision?: unknown; studyId?: unknown;
  role?: unknown; lane?: unknown; evidenceAt?: unknown;
};

export type StrategyIdentityView = {
  basis: "策略目录" | "研究票据" | "候选材料" | "应用记录";
  profileId: string | null; candidateId: string | null; candidateVersion: string | null;
  configHash: string | null; sourceRevision: string | null; studyId: string | null; studyLabel: string | null;
  role: string | null; lane: string | null; evidenceAt: string | null;
  frozenResearch: { sourceRevision: string; runtimeRevision: string | null; configHash: string; noteZh: string; noteEn: string } | null;
};

function strategyIdentityText(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.length <= 256 ? value : null;
}

export function strategyIdentityView(input: { profile?: object | null; profileId?: unknown; basis: StrategyIdentityView["basis"]; record?: StrategyIdentityRecord }): StrategyIdentityView {
  const profile = input.profile as Record<string, any> | null | undefined;
  const profileId = strategyIdentityText(input.profileId) || strategyIdentityText(profile?.profile);
  const boundProfile = profile?.profile === profileId ? profile : null;
  // An explicit record must stand on its own: never repair historical gaps from today's catalog.
  const record: StrategyIdentityRecord = input.record ?? { candidateId: boundProfile?.research_candidate_identity?.candidate_id, configHash: boundProfile?.research_candidate_identity?.config_sha256 };
  const candidateId = strategyIdentityText(record.candidateId);
  const hashText = strategyIdentityText(record.configHash);
  const configHash = hashText && /^(?:sha256:)?[a-fA-F0-9]{64}$/.test(hashText) ? hashText : null;
  const frozen = frozenResearchIdentity(candidateId);
  const boundFrozen = frozen && configHash?.replace(/^sha256:/, "").toLowerCase() === frozen.configHash ? frozen : null;
  const studyId = strategyIdentityText(record.studyId);
  const evidenceAt = strategyIdentityText(record.evidenceAt);
  return {
    basis: input.basis,
    profileId,
    candidateId,
    candidateVersion: frozen?.version || null,
    configHash,
    sourceRevision: strategyIdentityText(record.sourceRevision),
    studyId,
    studyLabel: studyId === SOXL_R6_STUDY ? "R6" : null,
    role: typeof record.role === "string" && ["candidate", "challenger", "champion"].includes(record.role) ? record.role : null,
    lane: typeof record.lane === "string" && ["research", "shadow", "paper", "live", "dry_run"].includes(record.lane) ? record.lane : null,
    evidenceAt: evidenceAt && /^\d{4}-\d{2}-\d{2}T/.test(evidenceAt) && Number.isFinite(Date.parse(evidenceAt)) ? evidenceAt : null,
    frozenResearch: boundFrozen ? { sourceRevision: boundFrozen.sourceRevision, runtimeRevision: boundFrozen.runtimeRevision, configHash: boundFrozen.configHash, noteZh: boundFrozen.noteZh, noteEn: boundFrozen.noteEn } : null,
  };
}

export function verifiedSchwabAccountTypeToken(
  platform: string,
  dataStatus: string | null | undefined,
  accountType: unknown,
): string | null {
  if (platform !== "schwab" || dataStatus !== "fresh" || !accountType || typeof accountType !== "object") {
    return null;
  }
  const type = accountType as { value?: unknown; source_tag?: unknown };
  if (Object.keys(type).length !== 2
      || !Object.prototype.hasOwnProperty.call(type, "value")
      || !Object.prototype.hasOwnProperty.call(type, "source_tag")) return null;
  const value = type.value;
  const sourceTag = type.source_tag;
  if (sourceTag !== "securitiesAccount.type" || typeof value !== "string"
      || value.length < 1 || value.length > 32) return null;
  for (const character of value) {
    if (!((character >= "A" && character <= "Z")
        || (character >= "a" && character <= "z")
        || character === "_")) return null;
  }
  return value;
}

export { frozenResearchIdentity };
