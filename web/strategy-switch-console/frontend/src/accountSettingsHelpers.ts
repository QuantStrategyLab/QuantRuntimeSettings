import type { AccountManagementReceipt, AccountManagementSettingsSection } from "./api/contracts.ts";
import type { AccountSettingOverridePatch } from "./operations.ts";
import { decimalUnitRatio, percentTextToRatio } from "./presentation.ts";

export type AccountSettingsReadbackResult = { status: "ready" } | { status: "superseded" } | { status: "failed"; message: string };

type AccountSettingsReadbackController = {
  isCurrent(op: AccountSettingsOp | null | undefined): boolean;
  applyRefresh(op: AccountSettingsOp, payload: Record<string, any>): boolean;
  abandon(op: AccountSettingsOp): void;
};

export async function refreshAccountSettingsReadback(
  controller: AccountSettingsReadbackController,
  op: AccountSettingsOp,
  read: () => Promise<Record<string, any>>,
): Promise<AccountSettingsReadbackResult> {
  try {
    const payload = await read();
    if (!controller.isCurrent(op)) return { status: "superseded" };
    if (!controller.applyRefresh(op, payload)) {
      controller.abandon(op);
      return { status: "failed", message: "设置读回与所选账户不一致，请重新读取。" };
    }
    return { status: "ready" };
  } catch (error) {
    if (!controller.isCurrent(op)) return { status: "superseded" };
    controller.abandon(op);
    const status = Number((error as { status?: number })?.status || 0);
    return { status: "failed", message: status === 401 || status === 403 ? "没有权限读取这项设置。" : "账户设置暂时读不到。" };
  }
}

export type AccountSettingsAccount = { platform: string; key: string };
export type CashEditMode = "" | "inherit" | "floor" | "ratio" | "both";
export type AccountDeclarationFields = { environment: "" | "live" | "paper"; accountType: "" | "cash" | "margin" };
export type AccountSettingsDraftFields = {
  strategy: string;
  floor: string;
  ratio: string;
  percent: string;
  income: string;
  option: string;
  dcaMode: "" | "fixed" | "smart";
  dcaAmount: string;
  dcaProfile: string;
  strategyTouched: boolean;
  incomeTouched: boolean;
  optionTouched: boolean;
  floorTouched: boolean;
  ratioTouched: boolean;
  dcaTouched: boolean;
  clearStrategy: boolean;
  clearFloor: boolean;
  clearRatio: boolean;
  clearDca: boolean;
  cashMode: CashEditMode;
  acknowledge: boolean;
};
export type AccountSettingsReview = { draft: boolean; risk: boolean; declaration: boolean; management: boolean };
export type AccountManagementEditorState = {
  section: AccountManagementSettingsSection | null;
  draftValue: "" | "true" | "false";
  dirty: boolean;
  saving: "" | "management_draft" | "management_apply";
  uncertain: boolean;
  uncertainRequestKey: string | null;
  uncertainOperation: "" | "management_draft" | "management_apply";
  staleReplayIgnored: boolean;
  /** A durable receipt proved the commit, but no valid fresh read presents the current state. */
  committedStateUnknown: boolean;
};
export type AccountSettingsView = {
  account: AccountSettingsAccount | null;
  settings: Record<string, any> | null;
  preference: string;
  declaration: AccountDeclarationFields;
  notice: string;
  noticeGroup: "" | "cash" | "income" | "option" | "strategy" | "risk" | "declaration" | "management";
  unavailable: string;
  saving: string;
  review: AccountSettingsReview;
  draft: AccountSettingsDraftFields;
  management: AccountManagementEditorState;
};
export type AccountSettingsOp = {
  token: number;
  account: AccountSettingsAccount;
  kind: "read" | "save" | "refresh" | "management_draft" | "management_apply";
  body?: Record<string, unknown>;
};
export type ManagementPendingSave = {
  token: number;
  requestKey: string;
  operation: "management_draft" | "management_apply";
  account: AccountSettingsAccount;
  siblings: string[];
  identity: unknown;
  instanceRevision: number;
  policyRevision: number;
  draftRevision: number;
  appliedRevision: number;
  targetEnabled: boolean | null;
  body: Record<string, unknown>;
};
export type AccountSettingsSaveSnapshot = {
  token: number;
  body: Record<string, any>;
  draft: { status: string; revision: number; identity: unknown; current_identity: unknown; overrides: Record<string, unknown> };
  risk: { revision: number; scope_id: string; preference: string | null };
  declaration: { present: boolean; status: string; revision: number; environment: string | null; account_type: string | null; source: string | null };
};

export function record(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function sameSavedValue(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value)
    ? value.map(canonical)
    : record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export function validDeclaration(value: unknown): value is Record<string, any> {
  return record(value) && ["empty", "current", "identity_conflict"].includes(value.status)
    && value.source === "user_declared" && Number.isSafeInteger(value.revision) && value.revision >= 0
    && [null, "live", "paper"].includes(value.environment) && [null, "cash", "margin"].includes(value.account_type);
}

export function matchesSaveAcknowledgement(snapshot: AccountSettingsSaveSnapshot, payload: Record<string, any>): boolean {
  const body = snapshot.body;
  if (!record(payload) || payload.ok !== true || payload.platform !== body.platform || payload.key !== body.key
    || !record(payload.identity) || !sameSavedValue(payload.identity, body.identity)
    || payload.adopted !== false || payload.no_order !== true || payload.execution_authority_granted !== false) return false;
  // applyRead refreshes both groups. A partial envelope must not erase the
  // unsubmitted group's saved baseline even when the submitted values match.
  if (!record(payload.draft) || !["empty", "current", "identity_conflict"].includes(payload.draft.status)
    || !Number.isSafeInteger(payload.draft.revision) || payload.draft.revision < 0 || !record(payload.draft.overrides)
    || !record(payload.draft.current_identity) || !sameSavedValue(payload.draft.current_identity, body.identity)
    || !record(payload.risk) || !Number.isSafeInteger(payload.risk.revision) || payload.risk.revision < 0
    || typeof snapshot.risk.scope_id !== "string" || !snapshot.risk.scope_id || payload.risk.scope_id !== snapshot.risk.scope_id
    || ![null, "CAPITAL_PRESERVATION", "BALANCED_COMPOUNDING", "GROWTH_COMPOUNDING"].includes(payload.risk.preference)) return false;
  const declaration = payload.declaration;
  const submittedDeclaration = Object.prototype.hasOwnProperty.call(body, "declaration");
  if (snapshot.declaration.present || submittedDeclaration) {
    if (!validDeclaration(declaration)) return false;
    if (submittedDeclaration) {
      if (!record(body.declaration) || declaration.status !== "current"
        || declaration.revision !== snapshot.declaration.revision + 1
        || declaration.environment !== body.declaration.environment
        || declaration.account_type !== body.declaration.account_type) return false;
    } else if (declaration.revision < snapshot.declaration.revision
      || (declaration.revision === snapshot.declaration.revision && !sameSavedValue(
        {status:declaration.status,revision:declaration.revision,environment:declaration.environment,account_type:declaration.account_type,source:declaration.source},
        {status:snapshot.declaration.status,revision:snapshot.declaration.revision,environment:snapshot.declaration.environment,account_type:snapshot.declaration.account_type,source:snapshot.declaration.source}))) return false;
  }
  if (!Object.prototype.hasOwnProperty.call(body, "overrides")) {
    const draft = payload.draft;
    if (draft.revision < snapshot.draft.revision || (draft.revision === snapshot.draft.revision
      && !sameSavedValue({ status: draft.status, revision: draft.revision, identity: draft.identity, current_identity: draft.current_identity, overrides: draft.overrides }, snapshot.draft))) return false;
  }
  if (!Object.prototype.hasOwnProperty.call(body, "risk_preference")) {
    const risk = payload.risk;
    if (risk.revision < snapshot.risk.revision || (risk.revision === snapshot.risk.revision
      && risk.preference !== snapshot.risk.preference)) return false;
  }
  if (Object.prototype.hasOwnProperty.call(body, "overrides")) {
    const draft = payload.draft;
    if (!record(draft) || draft.status !== "current" || !record(draft.overrides)
      || !record(draft.identity) || !sameSavedValue(draft.identity, body.identity)
      || !record(draft.current_identity) || !sameSavedValue(draft.current_identity, body.identity)) return false;
    const rebuilding = snapshot.draft.status === "identity_conflict" && body.acknowledge_identity_conflict === true;
    const expected = rebuilding ? {} : { ...snapshot.draft.overrides };
    for (const [key, value] of Object.entries(body.overrides)) {
      if (value === null) delete expected[key]; else expected[key] = value;
    }
    const changed = snapshot.draft.status === "empty" || rebuilding || !sameSavedValue(expected, snapshot.draft.overrides);
    const revision = snapshot.draft.revision + (changed ? 1 : 0);
    if (!Number.isSafeInteger(revision) || revision < 0 || draft.revision !== revision
      || !sameSavedValue(draft.overrides, expected)) return false;
  }
  if (Object.prototype.hasOwnProperty.call(body, "risk_preference")) {
    const risk = payload.risk;
    if (!record(risk) || typeof snapshot.risk.scope_id !== "string" || !snapshot.risk.scope_id
      || risk.scope_id !== snapshot.risk.scope_id || risk.preference !== body.risk_preference
      || !Number.isSafeInteger(risk.revision) || risk.revision < 0) return false;
    const changed = body.risk_preference !== snapshot.risk.preference;
    const revision = snapshot.risk.revision + (changed ? 1 : 0);
    // Setting the same preference can still refresh server-owned actor/time
    // metadata. A cleared, already-absent binding does not have that variation.
    const metadataOnlyChange = !changed && body.risk_preference !== null && risk.revision === revision + 1;
    if (!Number.isSafeInteger(revision) || (risk.revision !== revision && !metadataOnlyChange)) return false;
  }
  return true;
}

export function blankDraft(): AccountSettingsDraftFields {
  return {
    strategy: "", floor: "", ratio: "", percent: "", income: "", option: "",
    dcaMode: "", dcaAmount: "", dcaProfile: "",
    strategyTouched: false, incomeTouched: false, optionTouched: false, floorTouched: false, ratioTouched: false, dcaTouched: false,
    clearStrategy: false, clearFloor: false, clearRatio: false, clearDca: false, cashMode: "", acknowledge: false,
  };
}

export function emptyReview(): AccountSettingsReview {
  return { draft: false, risk: false, declaration: false, management: false };
}

export function emptyManagementState(): AccountManagementEditorState {
  return {
    section: null,
    draftValue: "",
    dirty: false,
    saving: "",
    uncertain: false,
    uncertainRequestKey: null,
    uncertainOperation: "",
    staleReplayIgnored: false,
    committedStateUnknown: false,
  };
}

const BLOCKING_MANAGEMENT_REASONS = new Set([
  "management_policy_unavailable",
  "management_policy_invalid",
  "runtime_instances_not_initialized",
  "deployment_unclassified",
  "deployment_claimed_by_multiple_accounts",
  "sibling_not_current",
  "sibling_duplicated",
  "sibling_retiring",
  "top_config_key_mismatch",
  "physical_identity_changed",
  "claimant_shadowing",
  "legacy_key_cross_platform_collision",
  "local_history_unreadable",
  "stored_identity_differs_from_current",
  "stored_identity_unreadable",
  "management_identity_differs_from_current",
  "management_record_unreadable",
  "management_journal_unreadable",
  "local_store_unreadable",
  "declared_environment_differs_from_current",
  "management_binding_changed",
  "history_identity_differs_from_current",
]);

export function validManagementSection(value: unknown): value is AccountManagementSettingsSection {
  return record(value)
    && typeof value.evidence_scope === "string"
    && typeof value.management_status === "string"
    && typeof value.evidence_state === "string"
    && Array.isArray(value.reasons)
    && typeof value.processing_eligible === "boolean"
    && Array.isArray(value.siblings);
}

export function managementDraftBaseline(section: AccountManagementSettingsSection | null): "" | "true" | "false" {
  if (!section) return "";
  if (section.draft?.status === "pending") return section.draft.management_enabled ? "true" : "false";
  if (section.applied) return section.applied.management_enabled ? "true" : "false";
  return "";
}

export function canWriteManagement(
  settings: Record<string, any> | null,
  section: AccountManagementSettingsSection | null,
): section is AccountManagementSettingsSection {
  if (!settings || !section) return false;
  if (settings.operations?.save_draft !== true) return false;
  if (section.management_class !== "eligible") return false;
  if (!Number.isSafeInteger(section.policy_revision) || (section.policy_revision ?? 0) < 1) return false;
  if (!Number.isSafeInteger(section.instance_revision) || (section.instance_revision ?? -1) < 0) return false;
  if (section.evidence_state === "conflict") return false;
  return !section.reasons.some(reason => BLOCKING_MANAGEMENT_REASONS.has(reason));
}

export function managementSiblingKeys(
  account: AccountSettingsAccount,
  siblings?: ReadonlyArray<{ platform?: string; key?: string; legacy_key?: string }> | null,
): string[] {
  const keys = new Set([`${account.platform}:${account.key}`]);
  for (const item of siblings || []) {
    const k = typeof item.key === "string" && item.key ? item.key : item.legacy_key;
    if (typeof item.platform === "string" && item.platform && typeof k === "string" && k) {
      keys.add(`${item.platform}:${k}`);
    }
  }
  return [...keys];
}

// A management write is acknowledged only by its durable receipt: the exact
// operation and request key, addressed to the same deployment. A read, however
// advanced, may come from another writer and never acknowledges it.
export function receiptMatchesPending(pending: ManagementPendingSave, receipt: AccountManagementReceipt): boolean {
  return record(receipt) && receipt.ok === true && receipt.request_key === pending.requestKey
    && receipt.operation === (pending.operation === "management_draft" ? "account_management_draft_save" : "account_management_apply")
    && receipt.platform === pending.account.platform && receipt.key === pending.account.key;
}

const MANAGEMENT_STORES = new WeakMap<
  Map<string, AccountSettingsSaveSnapshot>,
  {
    pending: Map<string, ManagementPendingSave>;
    cache: Map<string, AccountManagementSettingsSection>;
  }
>();

export function managementStoreFor(unresolvedSaves: Map<string, AccountSettingsSaveSnapshot>) {
  let store = MANAGEMENT_STORES.get(unresolvedSaves);
  if (!store) {
    store = { pending: new Map(), cache: new Map() };
    MANAGEMENT_STORES.set(unresolvedSaves, store);
  }
  return store;
}

export function newRequestKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return "00000000-0000-4000-8000-000000000001";
}

export function layerDraftValue(overrides: Record<string, any> | undefined, key: string): string {
  if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, key)) return "";
  if (overrides[key] === true) return "true";
  if (overrides[key] === false) return "false";
  return "";
}

export function incomeDraftValue(overrides: Record<string, any> | undefined): string {
  return layerDraftValue(overrides, "income_layer_enabled");
}

export function effectiveText(settings: Record<string, any> | null, key: string): string {
  const field = settings?.effective?.[key];
  return field?.status === "known" && typeof field.value === "string" ? field.value : "";
}

export function sameIdentity(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export function declarationFields(value: unknown): AccountDeclarationFields {
  const declaration = record(value) ? value : {};
  return {
    environment: declaration.environment === "live" || declaration.environment === "paper" ? declaration.environment : "",
    accountType: declaration.account_type === "cash" || declaration.account_type === "margin" ? declaration.account_type : "",
  };
}

export function pendingKind(body: Record<string, unknown>): "risk" | "declaration" | "draft" {
  if (Object.prototype.hasOwnProperty.call(body, "risk_preference")) return "risk";
  if (Object.prototype.hasOwnProperty.call(body, "declaration")) return "declaration";
  return "draft";
}

export function savedNoticeGroup(op: AccountSettingsOp): AccountSettingsView["noticeGroup"] {
  if (op.body && Object.prototype.hasOwnProperty.call(op.body, "declaration")) return "declaration";
  if (op.body && Object.prototype.hasOwnProperty.call(op.body, "risk_preference")) return "risk";
  const overrides = op.body?.overrides;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return "";
  const record = overrides as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, "strategy_profile") || Object.prototype.hasOwnProperty.call(record, "dca_mode") || Object.prototype.hasOwnProperty.call(record, "dca_base_investment_usd")) return "strategy";
  if (Object.prototype.hasOwnProperty.call(record, "option_overlay_enabled")) return "option";
  if (Object.prototype.hasOwnProperty.call(record, "income_layer_enabled")) return "income";
  if (Object.prototype.hasOwnProperty.call(record, "reserved_cash_floor") || Object.prototype.hasOwnProperty.call(record, "reserved_cash_ratio")) return "cash";
  return "";
}

export function emptyView(): AccountSettingsView {
  return {
    account: null,
    settings: null,
    preference: "",
    declaration: { environment: "", accountType: "" },
    notice: "",
    noticeGroup: "",
    unavailable: "",
    saving: "",
    review: emptyReview(),
    draft: blankDraft(),
    management: emptyManagementState(),
  };
}

function floorText(value: string): boolean {
  return /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value));
}

function positiveDcaAmount(value: string): boolean {
  return value.length <= 32 && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) && Number(value) > 0;
}

export function strategyGroupDirty(draft: AccountSettingsDraftFields): boolean {
  return draft.strategyTouched === true || draft.dcaTouched === true || draft.clearDca === true;
}

function editedRatio(draft: AccountSettingsDraftFields): string | null {
  if (draft.cashMode === "ratio" || draft.cashMode === "both" || draft.percent !== "") return percentTextToRatio(draft.percent);
  return decimalUnitRatio(draft.ratio);
}

export function pendingDraftOverrides(draft: AccountSettingsDraftFields, scope: "all" | "cash" | "income" | "option" | "strategy" = "all"): AccountSettingOverridePatch | null {
  const overrides: AccountSettingOverridePatch = {};
  const includeStrategy = scope === "all" || scope === "strategy";
  const includeIncome = scope === "all" || scope === "income";
  const includeCash = scope === "all" || scope === "cash";
  if (includeStrategy) {
    if (draft.clearDca) {
      overrides.dca_mode = null;
      overrides.dca_base_investment_usd = null;
    } else if (draft.dcaTouched) {
      if (draft.dcaMode !== "fixed" && draft.dcaMode !== "smart") return null;
      if (!positiveDcaAmount(draft.dcaAmount)) return null;
      overrides.dca_mode = draft.dcaMode;
      overrides.dca_base_investment_usd = draft.dcaAmount;
    }
    if (draft.clearStrategy) overrides.strategy_profile = null;
    else if (draft.strategyTouched && draft.strategy) overrides.strategy_profile = draft.strategy;
    else if ((draft.dcaTouched || draft.clearDca) && draft.dcaProfile) overrides.strategy_profile = draft.dcaProfile;
  }
  if (includeIncome) {
    if (draft.incomeTouched && draft.income === "true") overrides.income_layer_enabled = true;
    else if (draft.incomeTouched && draft.income === "false") overrides.income_layer_enabled = false;
    else if (draft.incomeTouched && draft.income === "clear") overrides.income_layer_enabled = null;
  }
  if (includeCash) {
    if (draft.cashMode === "inherit") {
      overrides.reserved_cash_floor = null;
      overrides.reserved_cash_ratio = null;
    } else if (draft.cashMode === "floor") {
      if (!floorText(draft.floor)) return null;
      overrides.reserved_cash_floor = draft.floor;
      overrides.reserved_cash_ratio = "0";
    } else if (draft.cashMode === "ratio" || draft.cashMode === "both") {
      const ratio = editedRatio(draft);
      if (!ratio) return null;
      if (draft.cashMode === "both" && !floorText(draft.floor)) return null;
      overrides.reserved_cash_floor = draft.cashMode === "ratio" ? "0" : draft.floor;
      overrides.reserved_cash_ratio = ratio;
    } else {
      if (draft.clearFloor) overrides.reserved_cash_floor = null;
      else if (draft.floorTouched) {
        if (!floorText(draft.floor)) return null;
        overrides.reserved_cash_floor = draft.floor;
      }
      if (draft.clearRatio) overrides.reserved_cash_ratio = null;
      else if (draft.ratioTouched) {
        const ratio = editedRatio(draft);
        if (!ratio) return null;
        overrides.reserved_cash_ratio = ratio;
      }
    }
  }
  return overrides;
}
