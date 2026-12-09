// Research promotion ticket, application and V7 paper dispatch helpers extracted from runtime_support.js.
import { BROKER_ENVIRONMENTS } from "../../../account_options_schema.js";
import { PLATFORM_CONFIG } from "../../../config.js";
import { randomToken } from "../../auth/cookies.js";
import { readSession } from "../../auth/session.js";
import { HttpError } from "../../http_error.js";
import { RESEARCH_PROMOTION_REVIEW_INVALID } from "../../human_decisions/constants.js";
import { humanDecisionAuthorityView, humanDecisionRequestKey, humanDecisionTimestamp, promotionReviewBindingsMatch, researchPromotionMaterialKey, researchPromotionReviewBinding, researchPromotionReviewMaterial, ResearchPromotionReviewMaterialError } from "../../human_decisions/helpers.js";
import { researchPromotionApplicationInternalResponse as researchPromotionApplicationInternalResponseImpl, researchPromotionApplicationResponse as researchPromotionApplicationResponseImpl } from "../../research_promotion/applications.js";
import { collectResearchPromotionTickets as collectResearchPromotionTicketsImpl, fetchResearchPromotionTicketResponse as fetchResearchPromotionTicketResponseImpl, listResearchPromotionTickets as listResearchPromotionTicketsImpl, researchPromotionTicketsResponse as researchPromotionTicketsResponseImpl, syncResearchPromotionTicketResponse as syncResearchPromotionTicketResponseImpl } from "../../research_promotion/http.js";
import { normalizePromotionConfirmation, normalizeResearchPromotionTicket, platformSupportsBrokerPaperMode, researchPromotionTicketKey, supportedBrokerEnvironmentsForPlatform, validateResearchPromotionSelectedAccount as validateResearchPromotionSelectedAccountImpl } from "../../research_promotion/tickets.js";
import { assertExactFields, canonicalResearchTaskJson } from "../../research_task/helpers.js";
import { attachRiskEnvelopeView } from "../../risk_envelope.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { managementPreflight } from "../../runtime_instances/management_preflight.js";
import { cleanChoice, cleanSlug } from "../../schema_validators.js";
import { SUPPORTED_PLATFORMS } from "../../strategy_and_account_normalizers/constants.js";
import { assertDcaPlatform, cleanExecutionMode, normalizeBrokerEnvironment, supportedDomainsForAccount } from "../../strategy_and_account_normalizers/helpers.js";
import { appendAuditLog, hasConfigStore, loadAccountOptionsConfig, loadStrategyProfilesConfig, readConfigJson } from "./config_store.js";
import { V7_PAPER_APPLICATION_ACCOUNT_KEY, V7_PAPER_APPLICATION_ACCOUNT_SCOPE, V7_PAPER_APPLICATION_MAX_BODY_BYTES, V7_PAPER_APPLICATION_SERVICE, V7_PAPER_APPLICATION_SOURCE_COMMIT, V7_PAPER_APPLICATION_TICKET_RE, V7_PAPER_APPLICATION_UES_REVISION, V7_PAPER_APPLICATION_WORKFLOW, V7_PAPER_APPLICATION_WORKFLOW_REPOSITORY, V7_PAPER_PREVIEW_PROFILE } from "./constants.js";
import { githubHeaders } from "./github_variables.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";
import { exactHumanDecisionResponse, humanDecisionReceipt, overlayPromotionDecision, promotionTicketWithAuthority, publishHumanPromotionMaterial, readHumanDecisionAuthority } from "./human_decisions.js";
import { fetchWithTimeout } from "./net_utils.js";
import { mirrorConfigJson } from "./strategy_sync.js";
import { requireDedicatedExecutionEvidenceSyncToken } from "./sync_guards.js";

export function validateResearchPromotionSelectedAccount(args) {
  return validateResearchPromotionSelectedAccountImpl(args, {
    cleanChoice,
    cleanSlug,
    SUPPORTED_PLATFORMS,
    BROKER_ENVIRONMENTS,
    supportedBrokerEnvironmentsForPlatform,
    supportedDomainsForAccount,
    PLATFORM_CONFIG,
    assertDcaPlatform,
    cleanExecutionMode,
  });
}

export function researchPromotionCandidateIdentity(ticket) {
  return {
    strategy_profile: String(ticket?.strategy_profile || ""),
    domain: String(ticket?.domain || ""),
    proposed_params:
      ticket?.proposed_params && typeof ticket.proposed_params === "object" && !Array.isArray(ticket.proposed_params)
        ? ticket.proposed_params
        : {},
    search_iterations: Number(ticket?.search_iterations || 0),
    shadow_evidence_kind: String(ticket?.shadow_evidence_kind || ""),
  };
}

export function researchPromotionCandidatesMatch(left, right) {
  return (
    canonicalResearchTaskJson(researchPromotionCandidateIdentity(left))
    === canonicalResearchTaskJson(researchPromotionCandidateIdentity(right))
  );
}

export function assertResearchPromotionExpectedCandidate(ticket, raw, { requireExpectedParams = false } = {}) {
  if (requireExpectedParams && !Object.prototype.hasOwnProperty.call(raw || {}, "expected_proposed_params")) {
    throw new HttpError("accept requires expected_proposed_params", 400);
  }
  if (!Object.prototype.hasOwnProperty.call(raw || {}, "expected_proposed_params")) return;
  const expected = raw.expected_proposed_params;
  if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
    throw new HttpError("expected_proposed_params must be an object", 400);
  }
  const stored = ticket.proposed_params || {};
  if (canonicalResearchTaskJson(expected) !== canonicalResearchTaskJson(stored)) {
    throw new HttpError("expected_proposed_params does not match stored ticket candidate", 409);
  }
  if (raw.expected_strategy_profile != null) {
    if (String(raw.expected_strategy_profile).trim() !== ticket.strategy_profile) {
      throw new HttpError("expected_strategy_profile does not match stored ticket", 409);
    }
  }
  if (raw.expected_domain != null) {
    if (String(raw.expected_domain).trim() !== ticket.domain) {
      throw new HttpError("expected_domain does not match stored ticket", 409);
    }
  }
}

export function applyResearchPromotionDecision(
  ticket,
  {
    decision,
    confirmation = null,
    paperSupported = false,
    selectedAccount = null,
    accountOptions = null,
    strategyProfiles = null,
    decidedAt = null,
    expectedRaw = null,
  },
) {
  if (ticket.state !== "awaiting_human") {
    throw new HttpError(`ticket ${ticket.ticket_id} is not awaiting human (state=${ticket.state})`, 409);
  }
  const normalized = String(decision || "").trim().toLowerCase();
  if (normalized !== "accept" && normalized !== "reject") {
    throw new HttpError("decision must be accept or reject", 400);
  }
  assertResearchPromotionExpectedCandidate(ticket, expectedRaw || {}, {
    requireExpectedParams: normalized === "accept",
  });
  const stamp = decidedAt || new Date().toISOString();
  const next = {
    ...ticket,
    human_decision: normalized,
    human_decided_at: stamp,
    live_authority_granted: false,
    updated_at: stamp,
    notes: [...(ticket.notes || [])],
  };
  if (normalized === "accept") {
    if (!confirmation) {
      throw new HttpError(
        "accept requires confirmation (target_platform, execution_mode, risk_profile)",
        400,
      );
    }
    const confirmed = normalizePromotionConfirmation(confirmation, "confirmation", {
      paperSupported: Boolean(paperSupported),
    });
    if (!selectedAccount) {
      throw new HttpError("accept requires selected_account", 400);
    }
    validateResearchPromotionSelectedAccount({
      ticket,
      selectedAccount,
      confirmation: confirmed,
      accountOptions,
      strategyProfiles,
    });
    next.confirmation_target_platform = confirmed.target_platform;
    next.confirmation_execution_mode = confirmed.execution_mode;
    next.confirmation_risk_profile = confirmed.risk_profile;
    next.state = "human_accepted";
    next.notes.push(
      "human_accepted_intent_only_no_live_authority",
      `confirmation_platform=${confirmed.target_platform}`,
      `confirmation_mode=${confirmed.execution_mode}`,
      `confirmation_risk_profile=${confirmed.risk_profile}`,
    );
  } else {
    next.state = "human_rejected";
    next.notes.push("human_rejected");
  }
  return next;
}

export async function syncResearchPromotionTicketResponse(request, env) {
  return syncResearchPromotionTicketResponseImpl(request, env, {
    readBoundedJson,
    publishHumanPromotionMaterial,
    appendAuditLog,
  });
}

export async function fetchResearchPromotionTicketResponse(request, env) {
  return fetchResearchPromotionTicketResponseImpl(request, env, {
    promotionTicketWithAuthority,
  });
}

async function collectResearchPromotionTickets(env) {
  return collectResearchPromotionTicketsImpl(env, {
    readHumanDecisionAuthority,
    overlayPromotionDecision,
    humanDecisionAuthorityView,
  });
}

export async function listResearchPromotionTickets(env) {
  return listResearchPromotionTicketsImpl(env, {
    readHumanDecisionAuthority,
    overlayPromotionDecision,
    humanDecisionAuthorityView,
  });
}

export async function researchPromotionTicketsResponse(request, env) {
  return researchPromotionTicketsResponseImpl(request, env, {
    exactHumanDecisionResponse,
    listResearchPromotionTickets,
    collectResearchPromotionTickets,
    researchPromotionReviewBinding,
    ResearchPromotionReviewMaterialError,
    RESEARCH_PROMOTION_REVIEW_INVALID,
    researchPromotionMaterialKey,
    promotionReviewBindingsMatch,
    attachResearchPromotionApplicationPreparation,
    loadAccountOptionsConfig,
    loadStrategyProfilesConfig,
    publicResearchPromotionApplication,
  });
}

export function attachResearchPromotionApplicationPreparation(ticket, accountOptions, strategyProfiles) {
  const blockers = new Set(["activation_not_connected"]);
  if (ticket?.shadow_passed !== true || !String(ticket?.shadow_evidence_kind || "").trim()) {
    blockers.add("research_evidence_unverified");
  }
  const params = ticket?.proposed_params;
  const strategy = (Array.isArray(strategyProfiles) ? strategyProfiles : [])
    .find((item) => item.profile === ticket.strategy_profile);
  const candidateIdentity = researchCandidateIdentityForStrategy(strategy);
  const applicationAdapter = researchCandidateApplicationAdapter(strategy);
  const candidateParamsBound = candidateIdentity
    ? Boolean(
      params
      && !Array.isArray(params)
      && typeof params === "object"
      && canonicalResearchTaskJson(params) === canonicalResearchTaskJson(candidateIdentity),
    )
    : Boolean(params && !Array.isArray(params) && typeof params === "object" && !Object.keys(params).length);
  if (!candidateParamsBound) {
    blockers.add("candidate_params_unbound");
  }
  if (!strategy) blockers.add("strategy_not_configured");
  if (candidateIdentity && !applicationAdapter) blockers.add("paper_application_adapter_unavailable");

  const confirmedPlatform = String(ticket.confirmation_target_platform || "").trim();
  const platforms = confirmedPlatform ? [confirmedPlatform] : SUPPORTED_PLATFORMS;
  const accounts = [];
  for (const platform of strategy ? platforms : []) {
    const options = Array.isArray(accountOptions?.[platform]) ? accountOptions[platform] : [];
    for (const option of options) {
      if (!supportedDomainsForAccount(platform, option).includes(ticket.domain)) continue;
      const accountBlockers = [];
      const configuredExecutionMode = cleanExecutionMode(
        option.default_execution_mode || PLATFORM_CONFIG[platform]?.default_execution_mode || "live",
      );
      if (strategy) {
        try {
          const brokerEnvironment = normalizeBrokerEnvironment(
            option.broker_environment,
            `account_options.${platform}.${option.key}.broker_environment`,
          );
          if (!supportedBrokerEnvironmentsForPlatform(platform).includes(brokerEnvironment)) {
            throw new HttpError(`${platform} does not support broker environment ${brokerEnvironment}`, 400);
          }
          const executionMode = String(
            ticket.confirmation_execution_mode || brokerEnvironment,
          ).trim().toLowerCase();
          validateResearchPromotionSelectedAccount({
            ticket,
            selectedAccount: { platform, key: option.key },
            confirmation: {
              target_platform: platform,
              execution_mode: executionMode,
              risk_profile: ticket.confirmation_risk_profile || ticket.suggested_risk_profile,
            },
            accountOptions,
            strategyProfiles,
          });
        } catch (error) {
          accountBlockers.push(researchPromotionApplicationBlocker(error));
        }
      }
      if (accountBlockers.length) continue;
      accounts.push({
        platform,
        key: option.key,
        label: option.label,
        configured_execution_mode: configuredExecutionMode,
        broker_environment: option.broker_environment,
        preflight_status: accountBlockers.length ? "blocked" : (strategy ? "ready" : "blocked"),
        blocker_codes: [...new Set(accountBlockers)],
      });
    }
  }
  if (!accounts.length) blockers.add("configured_account_missing");
  if (strategy && accounts.length && accounts.every((account) => account.preflight_status !== "ready")) {
    blockers.add("account_preflight_failed");
  }
  const candidateBlockers = [...blockers].filter((code) => code !== "activation_not_connected");
  const previewAccounts = (
    ticket?.state === "human_accepted"
    && ticket?.shadow_passed === true
    && String(ticket?.shadow_evidence_kind || "").trim()
    && candidateIdentity
    && applicationAdapter
    && strategy?.domain === "us_equity"
    && candidateParamsBound
    && candidateBlockers.length === 0
  )
    ? accounts.filter((account) => {
      const option = (accountOptions?.[account.platform] || [])
        .find((item) => item.key === account.key);
      return (
        account.platform === "longbridge"
        && account.broker_environment === "paper"
        && account.configured_execution_mode === "live"
        && String(option?.account_selector || "").trim()
      );
    })
    : [];
  const previewRequest = previewAccounts.length === 1
    ? {
      platform_id: previewAccounts[0].platform,
      account_scope: String(
        (accountOptions?.[previewAccounts[0].platform] || [])
          .find((item) => item.key === previewAccounts[0].key)?.account_selector || "",
      ).trim(),
      strategy_profile: ticket.strategy_profile,
      candidate_id: params.candidate_id,
      config_sha256: params.config_sha256,
    }
    : null;
  return {
    ...attachRiskEnvelopeView(ticket),
    application_preparation: {
      status: "blocked",
      preflight_status: candidateBlockers.length ? "blocked" : "ready",
      activation_status: "not_connected",
      dispatch_allowed: false,
      blocker_codes: [...blockers].sort(),
      account_options: accounts,
      preview_request: previewRequest,
    },
  };
}

export function researchCandidateIdentityForStrategy(strategy) {
  const identity = strategy?.research_candidate_identity;
  return identity && typeof identity === "object" && !Array.isArray(identity) ? identity : null;
}

export function researchCandidateApplicationAdapter(strategy) {
  if (strategy?.profile !== V7_PAPER_PREVIEW_PROFILE) return null;
  return {
    platform: "longbridge",
    account_key: V7_PAPER_APPLICATION_ACCOUNT_KEY,
    workflow_repository: V7_PAPER_APPLICATION_WORKFLOW_REPOSITORY,
    workflow: V7_PAPER_APPLICATION_WORKFLOW,
  };
}

export function researchPromotionApplicationBlocker(error) {
  const message = String(error?.message || error || "").toLowerCase();
  if (message.includes("broker environment is unknown")) return "broker_environment_unknown";
  if (message.includes("does not support broker environment")) return "broker_environment_unsupported";
  if (message.includes("not configured")) return "strategy_not_configured";
  if (message.includes("domain") && message.includes("not supported")) return "strategy_domain_not_supported";
  if (message.includes("live-enabled") || message.includes("blocked for live") || message.includes("does not allow")) {
    return "strategy_execution_not_allowed";
  }
  if (message.includes("configured account")) return "configured_account_mismatch";
  return "account_preflight_failed";
}

export async function recordResearchPromotionDecisionResponse(request, env) {
  requireSameOrigin(request, { requireOrigin: true });
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (!session.admin) return json({ ok: false, error: "admin required" }, 403);
  if (!hasConfigStore(env)) {
    return json({ ok: false, error: "STRATEGY_SWITCH_CONFIG KV binding is required" }, 503);
  }
  let raw;
  try {
    raw = await readBoundedJson(request, 8 * 1024);
  } catch (error) {
    return json({ ok: false, error: error.message || "invalid research promotion decision" }, error.status || 400);
  }
  const ticketId = String(raw?.ticket_id || "").trim();
  const decision = String(raw?.decision || "").trim().toLowerCase();
  if (!ticketId) return json({ ok: false, error: "ticket_id is required" }, 400);
  const stored = await readConfigJson(env, researchPromotionTicketKey(ticketId));
  if (!stored) return json({ ok: false, error: "research promotion ticket not found" }, 404);
  let ticket;
  try {
    ticket = normalizeResearchPromotionTicket(stored);
    assertResearchPromotionExpectedCandidate(ticket, raw, { requireExpectedParams: decision === "accept" });
  } catch (error) {
    return json({ ok: false, error: error.message || "invalid research promotion decision" }, error.status || 400);
  }
  const materialKey = await researchPromotionMaterialKey(ticket);
  // Keep the legacy material index stable; the separate review digest binds the complete producer review.
  if (Object.prototype.hasOwnProperty.call(raw, "expected_material_sha256") && raw.expected_material_sha256 !== materialKey) {
    return json({ ok: false, error: "human_decision_material_conflict" }, 409);
  }
  const reviewMaterial = researchPromotionReviewMaterial(ticket);
  const reviewBinding = await researchPromotionReviewBinding(ticket);
  const selectedAccount = raw?.selected_account || null;
  const confirmation = raw?.confirmation || null;
  // Advisory admission preflight of the selected account (replays included); the object re-resolves at commit.
  if (decision === "accept" && selectedAccount) {
    const denial = await managementPreflight(env, [{ platform: selectedAccount.platform, key: selectedAccount.key }]);
    if (denial) return json({ ok: false, error: denial.error, no_order: true, execution_authority_granted: false }, denial.status);
  }
  const target = { selected_account: selectedAccount, confirmation };
  const targetJson = canonicalResearchTaskJson(target);
  let authority;
  try {
    authority = await readHumanDecisionAuthority(env, "promotion", ticket.ticket_id);
  } catch (error) {
    return json({ ok: false, error: error.message || "research promotion decision unavailable" }, error.status || 503);
  }
  if (authority.migrated !== false) {
    if (authority.blocked) return json({ ok: false, error: "human_decision_legacy_blocked" }, 409);
    if (authority.eligible !== true || authority.material_key !== materialKey) {
      return json({ ok: false, error: "human_decision_material_conflict" }, 409);
    }
    const existing = authority.decision;
    if (existing && existing.action === decision && existing.target_json === targetJson && existing.payload?.ticket) {
      if (Object.prototype.hasOwnProperty.call(raw, "expected_review_sha256")
        && (existing.payload.review_binding?.schema_version !== "qsl_promotion_review_binding.v2"
          || raw.expected_review_sha256 !== existing.payload.review_binding.review_sha256)) {
        return json({ ok: false, error: "human_decision_review_binding_unqualified" }, 409);
      }
      return json({
        ok: true,
        ticket: attachRiskEnvelopeView(existing.payload.ticket),
        live_authority_granted: false,
        replayed: true,
        actor: existing.actor,
        decision_receipt: await humanDecisionReceipt(existing, { kind: "promotion", subject_id: ticket.ticket_id, material_sha256: materialKey }),
      });
    }
    if (existing) return json({ ok: false, error: "human_decision_conflict" }, 409);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "expected_review_sha256") && raw.expected_review_sha256 !== reviewBinding.review_sha256) {
    return json({ ok: false, error: "human_decision_review_material_conflict" }, 409);
  }
  const targetPlatform = String(
    raw?.confirmation?.target_platform || ticket.confirmation_target_platform || "",
  ).trim();
  const paperSupported = platformSupportsBrokerPaperMode(targetPlatform);
  const accountConfig = decision === "accept" ? await loadAccountOptionsConfig(env) : null;
  const serverAccountRevision = accountConfig?.source === "durable_object" && Number.isSafeInteger(accountConfig.revision)
    ? accountConfig.revision
    : null;
  const strategyProfiles = decision === "accept" ? await loadStrategyProfilesConfig(env) : null;
  let decided;
  try {
    decided = applyResearchPromotionDecision(ticket, {
      decision,
      confirmation,
      paperSupported,
      selectedAccount,
      accountOptions: accountConfig?.options,
      strategyProfiles,
      decidedAt: new Date().toISOString(),
      expectedRaw: raw,
    });
  } catch (error) {
    return json({ ok: false, error: error.message || "invalid research promotion decision" }, error.status || 400);
  }
  if (decided.live_authority_granted) {
    return json({ ok: false, error: "refusing to persist live_authority_granted=true" }, 500);
  }
  const preflightRevision = decision === "accept" ? serverAccountRevision : null;
  if (decision === "accept" && Object.prototype.hasOwnProperty.call(raw, "expected_account_revision")
    && Number(raw.expected_account_revision) !== serverAccountRevision) {
    return json({ ok: false, error: "runtime_instance_revision_conflict" }, 409);
  }
  const decidedAt = decided.human_decided_at || humanDecisionTimestamp();
  let requestKey;
  try {
    requestKey = await humanDecisionRequestKey({
      requestId: raw?.request_id,
      kind: "promotion",
      actor: session.login,
      subjectId: ticket.ticket_id,
      materialKey,
      action: decision,
      target,
    });
  } catch (error) {
    return json({ ok: false, error: error.message || "invalid research promotion decision" }, error.status || 400);
  }
  let recorded;
  try {
    recorded = await runtimeInstanceCommand(env, {
      action: "promotion_decide",
      ...(Object.prototype.hasOwnProperty.call(raw, "expected_review_sha256") ? { review_binding: reviewBinding } : {}),
      actor: session.login,
      subject_id: ticket.ticket_id,
      material_key: materialKey,
      action_name: decision,
      request_key: requestKey,
      target_json: canonicalResearchTaskJson(target),
      decided_at: decidedAt,
      now_ms: Date.now(),
      preflight_revision: preflightRevision,
      payload: {
        ticket: decided,
        ...(Object.prototype.hasOwnProperty.call(raw, "expected_review_sha256") ? { review_binding: reviewBinding, review_material: reviewMaterial } : {}),
        selected_account: selectedAccount,
        confirmation,
        proposed_params: ticket.proposed_params,
      },
    });
  } catch (error) {
    return json({ ok: false, error: error.message || "research promotion decision unavailable" }, error.status || 503);
  }
  const decisionReceipt = await humanDecisionReceipt(recorded.record, { kind: "promotion", subject_id: ticket.ticket_id, material_sha256: materialKey });
  const recordedTicket = recorded.record.payload.ticket;
  await mirrorConfigJson(env, researchPromotionTicketKey(recordedTicket.ticket_id), recordedTicket);
  try {
    await appendAuditLog(env, {
      ts: recordedTicket.updated_at,
      login: session.login,
      action: "research_promotion_decision",
      ticket_id: recordedTicket.ticket_id,
      decision: recordedTicket.human_decision,
      confirmation_target_platform: recordedTicket.confirmation_target_platform,
      confirmation_execution_mode: recordedTicket.confirmation_execution_mode,
      confirmation_risk_profile: recordedTicket.confirmation_risk_profile,
      suggested_risk_profile: recordedTicket.suggested_risk_profile,
      live_authority_granted: false,
    });
  } catch {
    // Decision persistence must not depend on optional audit retention.
  }
  return json({
    ok: true,
    ticket: attachRiskEnvelopeView(recordedTicket),
    decision_receipt: decisionReceipt,
    live_authority_granted: false,
    replayed: recorded.replayed === true,
  });
}

export function v7PaperApplicationCandidate(strategy, ticket) {
  if (!researchCandidateApplicationAdapter(strategy)) {
    throw new HttpError("paper application adapter is not configured for candidate", 409);
  }
  if (ticket?.shadow_evidence_kind !== "v7_nonlive_shadow_and_simulated_paper") {
    throw new HttpError("v7_shadow_evidence_kind_not_qualified", 409);
  }
  const notes = Array.isArray(ticket?.notes) ? ticket.notes : [];
  const requiredEvidence = [
    "frozen_v7_forward_financial_gates_passed_research_only",
    "forward_record_sha256",
    "financial_evidence_sha256",
    "p1_manifest_sha256",
    "p4_policy_sha256",
    "baseline_p3_evidence_sha256",
  ];
  if (notes[0] !== requiredEvidence[0] || requiredEvidence.slice(1).some((prefix) =>
    !notes.some((note) => new RegExp(`^${prefix}=[0-9a-f]{64}$`).test(String(note))))) {
    throw new HttpError("v7_shadow_evidence_provenance_incomplete", 409);
  }
  const identity = researchCandidateIdentityForStrategy(strategy);
  if (!identity || ticket?.domain !== "us_equity") {
    throw new HttpError("research_candidate_not_eligible_for_paper_application", 409);
  }
  const params = ticket?.proposed_params;
  if (!params || Array.isArray(params) || typeof params !== "object"
    || canonicalResearchTaskJson(params) !== canonicalResearchTaskJson(identity)) {
    throw new HttpError("candidate_params_unbound", 409);
  }
  return {
    candidate_id: String(identity.candidate_id || ""),
    config_sha256: String(identity.config_sha256 || ""),
  };
}

export async function loadStoredResearchPromotionTicket(env, ticketId) {
  if (!hasConfigStore(env)) throw new HttpError("research promotion KV is not configured", 503);
  const stored = await readConfigJson(env, researchPromotionTicketKey(ticketId));
  if (!stored) throw new HttpError("research promotion ticket not found", 404);
  let ticket;
  try {
    ticket = normalizeResearchPromotionTicket(stored, "stored research promotion ticket");
  } catch (error) {
    throw new HttpError(error.message || "invalid stored research promotion ticket", 409);
  }
  return promotionTicketWithAuthority(env, ticket);
}

export async function qualifyV7PaperApplication(env, { ticketId, selectedAccount, expectedRevision }) {
  assertExactFields(selectedAccount, ["platform", "key"], "selected_account");
  const platform = cleanChoice(selectedAccount.platform, SUPPORTED_PLATFORMS, "selected_account.platform");
  const key = cleanSlug(selectedAccount.key, "selected_account.key");
  if (platform !== "longbridge" || key !== V7_PAPER_APPLICATION_ACCOUNT_KEY) {
    throw new HttpError("only the configured LongBridge paper account is supported", 409);
  }
  if (!V7_PAPER_APPLICATION_TICKET_RE.test(String(ticketId || ""))) {
    throw new HttpError("research promotion ticket is not from the V7 producer", 409);
  }
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new HttpError("runtime instance revision is required", 400);
  }
  const ticket = await loadStoredResearchPromotionTicket(env, ticketId);
  const promotionMaterialKey = await researchPromotionMaterialKey(ticket);
  const promotionAuthority = await readHumanDecisionAuthority(env, "promotion", ticket.ticket_id);
  if (promotionAuthority.blocked || promotionAuthority.eligible !== true || promotionAuthority.decision?.action !== "accept" || promotionAuthority.material_key !== promotionMaterialKey) {
    throw new HttpError("research candidate is not human_accepted", 409);
  }
  const boundAccount = promotionAuthority.decision.payload?.selected_account || {};
  if (boundAccount.platform !== platform || boundAccount.key !== key) {
    throw new HttpError("promotion_account_binding_conflict", 409);
  }
  if (ticket.state !== "human_accepted") throw new HttpError("research candidate is not human_accepted", 409);
  if (ticket.live_authority_granted !== false || ticket.shadow_passed !== true || !String(ticket.shadow_evidence_kind || "").trim()) {
    throw new HttpError("research candidate evidence is not qualified", 409);
  }
  const strategyProfiles = await loadStrategyProfilesConfig(env);
  const strategy = (Array.isArray(strategyProfiles) ? strategyProfiles : [])
    .find((item) => item.profile === ticket.strategy_profile);
  if (!strategy) throw new HttpError("selected candidate strategy profile is not configured", 409);
  const candidate = v7PaperApplicationCandidate(strategy, ticket);
  const state = await runtimeInstanceCommand(env);
  if (!state.initialized) throw new HttpError("runtime instances are not initialized", 409);
  if (state.revision !== expectedRevision) throw new HttpError("runtime instance revision conflict", 409);
  const instance = (state.instances || []).find((item) => item.kind === "existing" && item.platform === platform && item.key === key && item.retirement_status === "none");
  const config = instance?.config;
  if (!config) throw new HttpError("selected LongBridge paper account is unavailable", 409);
  if (String(config.broker_environment || "") !== "paper"
    || String(config.account_selector || "") !== V7_PAPER_APPLICATION_ACCOUNT_SCOPE
    || String(config.service_name || "") !== V7_PAPER_APPLICATION_SERVICE
    || String(config.runtime_status_target_id || "") !== "longbridge.paper"
    || String(config.default_execution_mode || "") !== "live") {
    throw new HttpError("selected LongBridge paper account binding is incomplete", 409);
  }
  const expectedStrategyProfile = String(config.default_strategy_profile || "").trim();
  if (!expectedStrategyProfile) throw new HttpError("selected account strategy profile is unknown", 409);
  validateResearchPromotionSelectedAccount({
    ticket,
    selectedAccount: { platform, key },
    confirmation: {
      target_platform: ticket.confirmation_target_platform,
      execution_mode: ticket.confirmation_execution_mode,
      risk_profile: ticket.confirmation_risk_profile,
    },
    accountOptions: { longbridge: [config] },
    strategyProfiles,
  });
  return {
    ticket,
    strategy,
    candidate,
    promotionMaterialKey,
    revision: state.revision,
    account: {
      platform_id: platform,
      account_key: key,
      account_scope: V7_PAPER_APPLICATION_ACCOUNT_SCOPE,
      account_selector: V7_PAPER_APPLICATION_ACCOUNT_SCOPE,
      service_name: V7_PAPER_APPLICATION_SERVICE,
      broker_environment: "paper",
      expected_strategy_profile: expectedStrategyProfile,
    },
  };
}

export function publicResearchPromotionApplication(application) {
  if (!application) return null;
  const { claim_token: _claimToken, ...publicApplication } = application;
  return publicApplication;
}

export async function dispatchV7PaperApplication(env, applicationId) {
  const token = String(env.RUNTIME_SETTINGS_DISPATCH_TOKEN || "");
  if (!token) throw new HttpError("paper application dispatch unavailable", 503);
  const url = `https://api.github.com/repos/${V7_PAPER_APPLICATION_WORKFLOW_REPOSITORY}/actions/workflows/${V7_PAPER_APPLICATION_WORKFLOW}/dispatches`;
  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: githubHeaders(token),
    body: JSON.stringify({ ref: "main", inputs: { application_id: applicationId } }),
  });
  if (!response.ok) throw new HttpError("paper application dispatch unverified", 502);
}

export function applicationIdFromPath(pathname) {
  const value = String(pathname || "").slice("/api/internal/research-promotion-application/".length);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError("invalid application_id", 400);
  }
  return value;
}

export async function researchPromotionApplicationResponse(request, env, url) {
  return researchPromotionApplicationResponseImpl(request, env, url, {
    json,
    readSession,
    requireSameOrigin,
    readBoundedJson,
    runtimeInstanceCommand,
    assertExactFields,
    randomToken,
    qualifyV7PaperApplication,
    dispatchV7PaperApplication,
    publicResearchPromotionApplication,
    isUnsupportedApplicationActionError: (error) => (
      error instanceof HttpError
      && error.message === "unsupported_research_promotion_application_action"
    ),
    managementPreflight,
    V7_PAPER_APPLICATION_MAX_BODY_BYTES,
    V7_PAPER_APPLICATION_SOURCE_COMMIT,
    V7_PAPER_APPLICATION_UES_REVISION,
  });
}

export function validateV7PaperApplicationReadback(application, readback) {
  if (!readback || typeof readback !== "object" || Array.isArray(readback)) return false;
  return readback.application_id === application.application_id
    && readback.platform_id === application.platform_id
    && readback.account_scope === application.account_scope
    && readback.service_name === application.service_name
    && readback.strategy_profile === application.strategy_profile
    && readback.candidate_id === application.candidate_id
    && readback.config_sha256 === application.config_sha256
    && readback.source_commit === application.source_commit
    && readback.ues_revision === application.approved_ues_revision
    && readback.runtime_target_enabled === false
    && typeof readback.revision_name === "string" && readback.revision_name.trim() !== "";
}

export async function researchPromotionApplicationInternalResponse(request, env, url) {
  return researchPromotionApplicationInternalResponseImpl(request, env, url, {
    json,
    requireDedicatedExecutionEvidenceSyncToken,
    hasRuntimeInstanceStore,
    applicationIdFromPath,
    readBoundedJson,
    runtimeInstanceCommand,
    assertExactFields,
    qualifyV7PaperApplication,
    validateV7PaperApplicationReadback,
    V7_PAPER_APPLICATION_MAX_BODY_BYTES,
    V7_PAPER_APPLICATION_WORKFLOW_REPOSITORY,
    V7_PAPER_APPLICATION_WORKFLOW,
  });
}
