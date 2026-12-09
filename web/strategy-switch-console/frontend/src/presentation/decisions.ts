// Decision source and daily decision presentation helpers.
import { ownerDecisionBinding, promotionDecisionReady, promotionSuggestion, recoveryBinding } from "../operations.ts";
import type { CredentialMaintenance, Source } from "../api";
import type { HumanDecisionState } from "../operations.ts";
import { candidateDisplayName, frozenResearchIdentity, strategyIdentityView, strategySelectionName } from "./identity_strategy.ts";
import type { StrategyIdentityView } from "./identity_strategy.ts";

export type DailyDecision = {
  id: string;
  kind: "promotion" | "owner_observation" | "owner_retire" | "recovery" | "maintenance";
  maintenance?: CredentialMaintenance | null;
  title: string;
  kicker: string;
  question: string;
  accountLine: string;
  currentName: string;
  proposedName: string;
  explanationKind: "ai" | "system" | "none";
  explanation: { question: string; basis: string; limits: string; suggestion: string; provider: string; model: string } | null;
  reasons: string[];
  impact: string;
  technical: string;
  reference: string;
  materialNotes: string[];
  identity?: StrategyIdentityView;
  canAdopt: boolean;
  canReject: boolean;
  adoptDecision: string | null;
  rejectDecision: string | null;
  accountChoices: Array<{ id: string; label: string }>;
  comparisonReady?: boolean;
  shadowReady?: boolean;
  shadowReadout?: "影子跑下来更好" | "影子跑下来更差" | "影子跑下来和原来一样" | "还算不出赚了多少" | "没有记录";
};

type SourceState = { data_status?: unknown; value?: any; error?: unknown };

export type DecisionSourceId = "promotions" | "owners" | "recovery";

export type DecisionSourceReadStatus = "ready" | "unavailable" | "stale" | "failed" | "missing";

export type DecisionSourceStatuses = Record<DecisionSourceId, DecisionSourceReadStatus>;

export const DECISION_SOURCE_LABELS: Record<DecisionSourceId, "晋级方案" | "负责人决定" | "对账恢复"> = {
  promotions: "晋级方案",
  owners: "负责人决定",
  recovery: "对账恢复",
};

export function decisionSourceReadStatus(source: SourceState | null | undefined): DecisionSourceReadStatus {
  if (source?.error) return "failed";
  if (!source?.value) return "missing";
  const status = source.value.data_status;
  if (status === "ready") return "ready";
  if (status === "stale") return "stale";
  if (status === "unavailable") return "unavailable";
  return "unavailable";
}

export function unreadDecisionSourceLabels(sources: DecisionSourceStatuses): Array<"晋级方案" | "负责人决定" | "对账恢复"> {
  return (Object.keys(DECISION_SOURCE_LABELS) as DecisionSourceId[])
    .filter(id => sources[id] !== "ready")
    .map(id => DECISION_SOURCE_LABELS[id]);
}

export function decisionSourceFailureLabels(sources: DecisionSourceStatuses): Array<"晋级方案" | "负责人决定" | "对账恢复"> {
  return (Object.keys(DECISION_SOURCE_LABELS) as DecisionSourceId[])
    .filter(id => sources[id] === "failed")
    .map(id => DECISION_SOURCE_LABELS[id]);
}

export function decisionSourceDegradedLabels(sources: DecisionSourceStatuses): Array<"晋级方案" | "负责人决定" | "对账恢复"> {
  return (Object.keys(DECISION_SOURCE_LABELS) as DecisionSourceId[])
    .filter(id => sources[id] === "unavailable" || sources[id] === "stale" || sources[id] === "missing")
    .map(id => DECISION_SOURCE_LABELS[id]);
}

function ready(source: SourceState | null | undefined): boolean {
  return decisionSourceReadStatus(source) === "ready";
}

function readablePromotionQueue(source: SourceState | null | undefined): boolean {
  if (ready(source)) return true;
  const value = source?.value;
  const code = "research_promotion_review_material_invalid";
  const onlyCode = (codes: unknown) => Array.isArray(codes) && codes.length === 1 && codes[0] === code;
  if (source?.error || value?.schema_version !== "qsl.research_promotion_ticket_queue.v1"
    || value.data_status !== "partial" || !onlyCode(value.errors)) return false;
  const count = value.summary?.invalid_review_count;
  const invalid = value.invalid_tickets;
  const tickets = value.tickets;
  if (!Number.isSafeInteger(count) || count < 1 || count > 100
    || !Array.isArray(invalid) || invalid.length !== count
    || !Array.isArray(tickets) || tickets.length + count > 100
    || value.summary.ticket_count !== tickets.length) return false;
  const ids = new Set<string>();
  for (const ticket of invalid) {
    if (typeof ticket?.ticket_id !== "string" || !ticket.ticket_id || ids.has(ticket.ticket_id)
      || ticket.decision_binding !== null || ticket.decision_material?.eligible !== false
      || ticket.decision_material?.blocked !== true || !onlyCode(ticket.decision_material?.blocker_codes)
      || ticket.live_authority_granted !== false || ticket.no_order !== true) return false;
    ids.add(ticket.ticket_id);
  }
  for (const ticket of tickets) {
    const binding = ticket?.decision_binding;
    const review = binding?.review_binding;
    if (typeof ticket?.ticket_id !== "string" || !ticket.ticket_id || ids.has(ticket.ticket_id)
      || ticket.state !== "awaiting_human" || ticket.live_authority_granted !== false
      || binding?.kind !== "promotion" || binding.subject_id !== ticket.ticket_id
      || typeof binding.material_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(binding.material_sha256)
      || (review !== null && (review?.schema_version !== "qsl_promotion_review_binding.v2"
        || typeof review.review_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(review.review_sha256)))) return false;
    ids.add(ticket.ticket_id);
  }
  return true;
}

function profileName(profiles: any[], id: unknown, language: "zh" | "en"): string {
  const found = profiles.find(item => item?.profile === id);
  return found ? strategySelectionName(found, profiles, language) : candidateDisplayName(id, language);
}

export function promotionMaterialNotes(summary: Record<string, any> | null | undefined): string[] {
  const comparison = summary?.comparison;
  const comparisonNote = comparison == null
    ? "未提供比较材料，无法查看方案差异。"
    : comparison?.status === "comparable"
      ? "比较材料已提供，详情见方案。"
      : comparison?.status === "unavailable"
        ? "比较结果暂不可用，无法查看方案差异。"
        : "比较材料状态未确认。";
  const limitations = summary?.limitations;
  const limitationsNote = !Array.isArray(limitations) || limitations.some(item => typeof item !== "string")
    ? "未提供限制材料，请先查看原始方案。"
    : limitations.some(item => item.trim())
      ? "限制材料已提供，详情见方案。"
      : "材料未列出限制条件，请先查看原始方案。";
  return [comparisonNote, limitationsNote];
}

function promotionComparisonReady(ticket: any): boolean {
  const comparison = ticket?.research_summary?.comparison;
  if (!comparison || typeof comparison !== "object") return false;
  if (comparison.status === "comparable") return true;
  return Boolean(comparison.baseline) || Boolean(comparison.candidate);
}

function promotionShadowReady(ticket: any): boolean {
  if (ticket?.shadow_passed === true || ticket?.shadow_passed === false) return true;
  const kind = ticket?.shadow_evidence_kind;
  return typeof kind === "string" && kind.length > 0 && kind !== "none" && kind !== "missing";
}

function finiteComparisonNumber(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["return", "twr", "value", "source_value"]) {
    const raw = record[key];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) return Number(raw);
  }
  return null;
}

function promotionShadowReadout(ticket: any): "影子跑下来更好" | "影子跑下来更差" | "影子跑下来和原来一样" | "还算不出赚了多少" | "没有记录" {
  const comparison = ticket?.research_summary?.comparison;
  const current = finiteComparisonNumber(comparison?.baseline);
  const proposed = finiteComparisonNumber(comparison?.candidate);
  if (current !== null && proposed !== null) {
    if (proposed > current) return "影子跑下来更好";
    if (proposed < current) return "影子跑下来更差";
    return "影子跑下来和原来一样";
  }
  return promotionComparisonReady(ticket) || promotionShadowReady(ticket) ? "还算不出赚了多少" : "没有记录";
}

export function humanDecisionQueue<T extends { kind: string; title: string; reference: string; proposedName: string; comparisonReady?: boolean; shadowReady?: boolean }>(items: T[]): T[] {
  return items.filter(item => {
    const title = item.title.trim();
    if (!title || title === "未命名策略" || title === "Unnamed strategy") return false;
    if (/smoke/i.test(`${item.title} ${item.reference} ${item.proposedName}`)) return false;
    if (item.kind === "promotion" && item.comparisonReady !== true && item.shadowReady !== true) return false;
    return true;
  });
}

export function listDailyDecisions(input: {
  language: "zh" | "en";
  profiles: any[];
  promotions: SourceState | null | undefined;
  owners: SourceState | null | undefined;
  recovery: SourceState | null | undefined;
  accountsFor: (ticket: any) => Array<{ platform: string; key: string; label: string }>;
  decisionStates?: HumanDecisionState[];
  maintenance?: Source<CredentialMaintenance>;
}): { blocked: boolean; sources: DecisionSourceStatuses; items: DailyDecision[] } {
  const sources: DecisionSourceStatuses = {
    promotions: decisionSourceReadStatus(input.promotions),
    owners: decisionSourceReadStatus(input.owners),
    recovery: decisionSourceReadStatus(input.recovery),
  };
  const blocked = sources.promotions !== "ready" || sources.owners !== "ready" || sources.recovery !== "ready";
  const items: DailyDecision[] = [];
  if (readablePromotionQueue(input.promotions)) {
    for (const ticket of input.promotions?.value?.tickets || []) {
      if (!ticket?.ticket_id || ticket.state !== "awaiting_human" || ticket.source_check_required) continue;
      const summary = ticket.research_summary || {};
      const suggestion = promotionSuggestion(ticket, input.language);
      const accounts = input.accountsFor(ticket).filter(account => account.label.trim());
      const name = profileName(input.profiles, ticket.strategy_profile || summary.strategy_profile, input.language);
      items.push({
        id: `promotion:${ticket.ticket_id}`,
        kind: "promotion",
        title: name,
        kicker: "新策略方案",
        question: "是否采用这项方案？",
        accountLine: accounts.length === 1 ? accounts[0].label : accounts.length ? "多个账户可选" : "",
        currentName: "当前策略",
        proposedName: name,
        explanationKind: suggestion ? "ai" : "system",
        explanation: suggestion,
        reasons: [],
        impact: "采用只记录你的意向，账户策略和交易权限保持不变。",
        technical: JSON.stringify({ ticket_id: ticket.ticket_id, proposed_params: ticket.proposed_params ?? null, comparison: summary.comparison ?? null, limitations: summary.limitations ?? null }, null, 2),
        reference: ticket.ticket_id,
        materialNotes: promotionMaterialNotes(ticket.research_summary),
        identity: strategyIdentityView({ profileId: ticket.strategy_profile, basis: "研究票据", record: {
          candidateId: ticket.proposed_params?.candidate_id, configHash: ticket.proposed_params?.config_sha256,
        } }),
        canAdopt: accounts.length > 0 && promotionDecisionReady(ticket),
        canReject: promotionDecisionReady(ticket),
        adoptDecision: "accept",
        rejectDecision: "reject",
        accountChoices: accounts.map(account => ({ id: `${account.platform}:${account.key}`, label: account.label })),
        comparisonReady: promotionComparisonReady(ticket),
        shadowReady: promotionShadowReady(ticket),
        shadowReadout: promotionShadowReadout(ticket),
      });
    }
  }
  if (ready(input.owners)) {
    for (const entry of input.owners?.value?.candidates || []) {
      if (entry?.intent || !entry?.candidate?.candidate_id) continue;
      const candidate = { ...entry.candidate, candidate_evidence_sha256: entry.candidate_evidence_sha256 };
      const adopt = ownerDecisionBinding(candidate, "approve_limited_live_canary");
      const reject = ownerDecisionBinding(candidate, "keep_parked");
      if (!adopt || !reject || ownerDecisionBinding(candidate, "retire_candidate")) continue;
      items.push({
        id: `owner:${entry.candidate.candidate_id}`,
        kind: "owner_observation",
        title: frozenResearchIdentity(entry.candidate.candidate_id) ? candidateDisplayName(entry.candidate.candidate_id, input.language) : "有限执行观察",
        kicker: "有限执行观察",
        question: "是否进行有限执行观察？",
        accountLine: "",
        currentName: "保持暂停",
        proposedName: "有限观察",
        explanationKind: "system",
        explanation: null,
        reasons: [],
        impact: "有限观察只记录意向，不授予交易权限。不采用会保持暂停，不会退役候选。",
        technical: JSON.stringify({ candidate_id: entry.candidate.candidate_id, recommendation: entry.candidate.recommendation?.code ?? null }, null, 2),
        reference: entry.candidate.candidate_id,
        identity: strategyIdentityView({ basis: "候选材料", record: {
          candidateId: entry.candidate.candidate_id, configHash: entry.candidate.evidence?.p2_config_digest,
          sourceRevision: entry.candidate.evidence?.source_revision,
        } }),
        materialNotes: [],
        canAdopt: true,
        canReject: true,
        adoptDecision: "approve_limited_live_canary",
        rejectDecision: "keep_parked",
        accountChoices: [],
      });
    }
  }
  if (ready(input.recovery)) {
    for (const entry of input.recovery?.value?.recoveries || []) {
      const adopt = recoveryBinding(entry, "approve");
      const reject = recoveryBinding(entry, "reject");
      if (!adopt || !reject || adopt.decision !== "approve" || reject.decision !== "reject") continue;
      const recovery = entry.recovery || {};
      items.push({
        id: `recovery:${recovery.recovery_id}`,
        kind: "recovery",
        title: "恢复确认",
        kicker: "恢复确认",
        question: "是否确认这份恢复方案？",
        accountLine: "",
        currentName: "待确认材料",
        proposedName: "确认材料",
        explanationKind: "system",
        explanation: null,
        reasons: [],
        impact: "确认后只保存确认结果，账户不会因此重新启用。",
        technical: JSON.stringify({ recovery_id: recovery.recovery_id, platform: recovery.platform ?? null, candidate_sha256: recovery.candidate_sha256 ?? null, dual_review_binding_sha256: recovery.dual_review?.evidence_binding_sha256 ?? null }, null, 2),
        reference: recovery.recovery_id,
        materialNotes: [],
        canAdopt: true,
        canReject: true,
        adoptDecision: "approve",
        rejectDecision: "reject",
        accountChoices: [],
      });
    }
  }
  if (input.maintenance && (input.maintenance.error || !input.maintenance.value || input.maintenance.value.requires_action)) {
    const maintenance = input.maintenance.error ? null : input.maintenance.value;
    const question = !maintenance ? "到期时间读取失败" : maintenance.phase === "unknown" ? "登记到期时间" : maintenance.phase === "expired" ? "已到登记到期时间" : "即将到登记到期时间";
    items.unshift({ id: "maintenance:ibkr_flex", kind: "maintenance", maintenance,
      title: "IBKR Flex", kicker: "凭据维护", question, accountLine: "", currentName: "", proposedName: "",
      explanationKind: "none", explanation: null, reasons: [], impact: "", technical: "", reference: "ibkr_flex",
      materialNotes: [], canAdopt: false, canReject: false, adoptDecision: null, rejectDecision: null, accountChoices: [] });
  }
  return { blocked, sources, items: items.filter(item => {
    if (item.kind === "maintenance") return true;
    const kind = item.kind === "owner_observation" ? "owner" : item.kind;
    const source = kind === "promotion" ? input.promotions?.value?.tickets?.find((t: any) => t.ticket_id === item.reference)
      : kind === "owner" ? input.owners?.value?.candidates?.find((e: any) => e.candidate?.candidate_id === item.reference)
      : input.recovery?.value?.recoveries?.find((e: any) => e.recovery?.recovery_id === item.reference);
    const state = input.decisionStates?.find(s => s.expected.kind === kind && s.expected.subject_id === item.reference
      && s.expected.material_sha256 === source?.decision_binding?.material_sha256);
    if (!state) return true;
    if (state.status === "recorded") return false;
    item.canAdopt = false; item.canReject = false;
    return true;
  }) };
}
