import { InboxReadFailed } from "../../components/InboxReadFailed";
import { useDisplayNames } from "../../lib/useDisplayNames";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Category, DecisionHistoryItem, InboxItem } from "../../api/contracts";
import { AccessError, HttpError, getJson, postJson } from "../../api/client";
import { loadDecisionHistory, loadInbox, loadSession } from "../../api/endpoints";
import {
  createHumanDecisionController,
  createRequestLock,
  humanDecisionExpectation,
  ownerDecisionBinding,
  recoveryBinding,
  reviewedDecisionMatches,
  type HumanDecisionKind,
} from "../../operations";
import { paperApplicationReady } from "../../presentation";
import { createRequestGate, useApi } from "../../lib/hooks";
import { formatDateTime, relativeFreshness } from "../../lib/format";
import { useLanguage, useT } from "../../i18n";
import { useNavigate } from "../../app/context";
import {
  AsOfStamp,
  Badge,
  EmptyState,
  Skeleton,
  StatusBadge,
} from "../../components/primitives";
import { Tabs } from "../../components/Tabs";
import { DiffTable } from "../../components/DiffTable";
import { Timeline } from "../../components/Timeline";
import { ConfirmationDialog, useConfirmation } from "../../components/Dialog";
import { useToast } from "../../components/Toast";
import { expiryState, isRiskTier, loadOperation, normalizeEvidenceSummary } from "../../api/cockpit";
import type { EvidenceSummary as EvidenceSummaryData } from "../../api/cockpit";
import { ApplicationStatus, EvidenceSummary, ExpiryIndicator, tierLabel } from "../../components/cockpit";
import {
  decisionActionAllowed,
  decisionStatusKey,
  deepLinkTarget,
  inboxBlockers,
  promotionDecisionBody,
  resolveAccountChoice,
  type DecisionStatusKey,
} from "./helpers";
import { fieldLabel } from "../accounts/helpers";
import { sourceConsequenceKey, sourceLabelKey } from "./sources";
import { InitialEnrollmentFacts } from "./InitialEnrollmentFacts";
import { ReconciliationMaterials } from "./ReconciliationMaterials";
import "./decisions.css";

type View = "pending" | "decided";
type CategoryFilter = "all" | Category;
type Action = "adopt" | "decline";

interface AccountChoice {
  id: string;
  platform: string;
  key: string;
  label: string;
  mode: string;
}

/** Fields the expanded inbox may add; absent fields keep the legacy behaviour. */
type ExpandedInboxItem = InboxItem & {
  revision?: string | null;
  allowed_actions?: unknown[];
  operation_reference?: { id?: string | null } | null;
  evidence_summary?: Record<string, unknown> | null;
  /** Server actionability; read through `inboxBlockers`, never trusted raw. */
  actionable?: unknown;
  blocking_reason_codes?: unknown;
  /** Recorded decision; `action` splits approved from rejected. */
  decision_state?: { status?: unknown; action?: unknown; decided_at?: unknown } | null;
};

function statusTone(key: DecisionStatusKey): "ok" | "unknown" | "warn" {
  return key === "decided" || key === "approved" || key === "rejected" ? "ok" : key === "expired" ? "unknown" : "warn";
}

const CATEGORY_TABS: Category[] = [
  "reconciliation_recovery",
  "strategy_promotion",
  "owner_decision",
  "paper_account_application",
  "credential_maintenance",
];

const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, normal: 2 };

const STALE_HINT_AGE_MS = 30 * 86_400_000;
/** Display-only staleness hint; items are never closed, deleted or reprioritized here. */
function showsStaleHint(item: InboxItem): boolean {
  if (item.evidence_freshness?.status === "stale") return true;
  const created = item.created_at ? Date.parse(item.created_at) : NaN;
  return Number.isFinite(created) && Date.now() - created > STALE_HINT_AGE_MS;
}

/**
 * The hint is visible text, not a hover title: an aged item says so in the list
 * so a touch user can tell why it may no longer be relevant.
 */
function staleHintKey(item: InboxItem): "decisions.stale_hint" | "decisions.stale_visible_hint" | null {
  if (item.evidence_freshness?.status === "stale") return "decisions.stale_hint";
  const created = item.created_at ? Date.parse(item.created_at) : NaN;
  return Number.isFinite(created) && Date.now() - created > STALE_HINT_AGE_MS ? "decisions.stale_visible_hint" : null;
}

function subjectIdOf(item: InboxItem): string {
  const binding = item.decision_binding;
  if (binding && typeof binding.subject_id === "string" && binding.subject_id) return binding.subject_id;
  const index = item.id.indexOf(":");
  return index >= 0 ? item.id.slice(index + 1) : item.id;
}

function isExpired(item: InboxItem): boolean {
  if (item.status === "expired") return true;
  const expires = item.expires_at ? Date.parse(item.expires_at) : NaN;
  return Number.isFinite(expires) && expires < Date.now();
}

/** First enrollment shares the recovery transport but has different review copy. */
function isInitialEnrollmentItem(item: InboxItem): boolean {
  return item.category === "reconciliation_recovery"
    && (Boolean(item.initial_enrollment) || item.presentation?.material_kind === "initial_enrollment");
}

/** Recovery first, then priority, then newest. */
function sortInbox(items: InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => {
    const recovery = Number(b.category === "reconciliation_recovery") - Number(a.category === "reconciliation_recovery");
    if (recovery !== 0) return recovery;
    const rank = (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3);
    if (rank !== 0) return rank;
    return (b.created_at || "").localeCompare(a.created_at || "");
  });
}

function accountOptionsOf(application: Record<string, any> | null | undefined, paperOnly: boolean): AccountChoice[] {
  const options = application?.application_preparation?.account_options;
  if (!Array.isArray(options)) return [];
  return options
    .filter(account => {
      if (!account || typeof account.platform !== "string" || typeof account.key !== "string" || !account.key.trim()) return false;
      const mode = account.broker_environment;
      if (paperOnly) return account.platform === "longbridge" && mode === "paper";
      return mode === "live" || (mode === "paper" && account.platform === "longbridge");
    })
    .map(account => ({
      id: `${account.platform}:${account.key}`,
      platform: String(account.platform),
      key: String(account.key),
      label: typeof account.label === "string" && account.label.trim() ? account.label : String(account.key),
      mode: String(account.broker_environment || ""),
    }));
}

/**
 * The promotion request must carry the tier and policy revision the server
 * bound to this ticket. A missing binding blocks the request; the client never
 * substitutes a default tier.
 */
function promotionRiskBinding(
  application: Record<string, any> | null,
  ticket: Record<string, any>,
): { risk_profile: string; policy_revision: string | null } | null {
  const sources = [
    application?.risk_policy_binding,
    application?.confirmation,
    ticket.risk_policy_binding,
    ticket,
  ];
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    const tier = typeof source.selected_tier === "string" ? source.selected_tier
      : typeof source.risk_profile === "string" ? source.risk_profile : null;
    if (!tier || !isRiskTier(tier)) continue;
    const revision = typeof source.policy_revision === "string" && source.policy_revision
      ? source.policy_revision
      : typeof source.approved_policy_revision === "string" && source.approved_policy_revision
        ? source.approved_policy_revision : null;
    return { risk_profile: tier, policy_revision: revision };
  }
  return null;
}

function freshnessKey(status: string | null | undefined): string {
  if (status === "fresh") return "state.fresh";
  if (status === "stale") return "state.stale";
  if (status === "ready") return "decisions.freshness.ready";
  if (status === "unavailable") return "state.unavailable";
  return "state.unknown";
}

/* ---------- read-failed block (never an empty inbox) ---------- */

/* ---------- decided history (read-only timeline, paginated) ---------- */

function HistoryPanel({ epoch, category }: { epoch: number; category: CategoryFilter }) {
  const t = useT();
  const language = useLanguage();
  const [items, setItems] = useState<DecisionHistoryItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const gate = useRef(createRequestGate());

  const loadFirst = useCallback(() => {
    const token = gate.current.begin();
    setItems(null);
    setFailed(false);
    setCursor(null);
    loadDecisionHistory(25)
      .then(page => {
        if (!gate.current.isCurrent(token)) return;
        setItems(page.items);
        setCursor(page.next_cursor);
      })
      .catch(() => {
        if (!gate.current.isCurrent(token)) return;
        setFailed(true);
      });
  }, []);

  useEffect(() => loadFirst(), [loadFirst, epoch]);

  const loadMore = () => {
    if (!cursor || loadingMore) return;
    const token = gate.current.begin();
    setLoadingMore(true);
    loadDecisionHistory(25, cursor)
      .then(page => {
        if (!gate.current.isCurrent(token)) return;
        setItems(current => [...(current || []), ...page.items]);
        setCursor(page.next_cursor);
      })
      .catch(() => {
        if (gate.current.isCurrent(token)) setFailed(true);
      })
      .finally(() => {
        if (gate.current.isCurrent(token)) setLoadingMore(false);
      });
  };

  if (failed && !items?.length) return <InboxReadFailed onRetry={loadFirst} />;
  if (!items) {
    return (
      <div className="card">
        <Skeleton height={56} />
        <div style={{ height: 8 }} />
        <Skeleton height={56} />
      </div>
    );
  }
  const visible = category === "all" ? items : items.filter(item => item.category === category);
  if (visible.length === 0) return <EmptyState title={t("decisions.history.empty")} />;
  return (
    <div className="card">
      <h2 className="card-title">{t("decisions.history_title")}</h2>
      <Timeline
        items={visible.map(item => ({
          id: item.id,
          time: item.time,
          title: (
            <>
              {item.actor_alias || t("common.unknown")} · {t(`decisions.action.${item.action}`)}
            </>
          ),
          detail: (
            <>
              {t(`category.${item.category}`)} · {t("decisions.ref", { id: item.item_short_id })} · {formatDateTime(item.time, language).text}
            </>
          ),
        }))}
      />
      {cursor && (
        <div className="decision-history-more">
          <button type="button" className="button button-secondary" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? t("common.loading") : t("common.load_more")}
          </button>
        </div>
      )}
      {failed && <p className="decision-note">{t("error.generic")}</p>}
    </div>
  );
}

/* ---------- operation trace (only when the queue supplies an operation id) ---------- */

function DecisionOperation({ operationId }: { operationId: string }) {
  const t = useT();
  const [epoch, setEpoch] = useState(0);
  const read = useApi(() => loadOperation(operationId, false), [operationId, epoch]);
  const status = read.phase === "loading" ? "loading" as const
    : read.phase === "error" ? "error" as const
      : read.data.status === "not_ready" ? "not_ready" as const : "ready" as const;
  const operation = read.phase === "ready" && read.data.status === "ready" ? read.data.data : null;
  const synthetic = read.phase === "ready" && read.data.status === "ready" && read.data.synthetic;
  return (
    <div className="cockpit-operation">
      {synthetic && <Badge tone="accent">{t("cockpit.synthetic")}</Badge>}
      <ApplicationStatus operation={operation} status={status} onRefresh={() => setEpoch(value => value + 1)} />
    </div>
  );
}

/* ---------- page ---------- */

export default function DecisionsPage({ decision }: { decision: string | null }) {
  const t = useT();
  const names = useDisplayNames();
  const language = useLanguage();
  const navigate = useNavigate();
  const toast = useToast();
  const { confirmRequest, confirm, resolveConfirm } = useConfirmation();

  const [category, setCategory] = useState<CategoryFilter>("all");
  const [view, setView] = useState<View>("pending");
  const [epoch, setEpoch] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [accountChoice, setAccountChoice] = useState<Record<string, string>>({});

  const inbox = useApi(() => loadInbox(epoch > 0), [epoch]);
  const session = useApi(() => loadSession(), []);
  const admin = session.phase === "ready" && session.data.admin === true;
  // Expiry interpolation starts when this decision bundle arrives, never at an
  // arbitrary later render, so the browser cannot extend server validity.
  const inboxData = inbox.phase === "ready" ? inbox.data : null;
  const receivedAt = useMemo(() => new Date().toISOString(), [inboxData]);
  // server_time is envelope-level on qsl.decision_inbox.v1, never per item.
  const inboxServerTime = inboxData?.server_time ?? null;

  const humanDecisions = useRef(createHumanDecisionController());
  const applyLocks = useRef(createRequestLock());

  const refresh = useCallback(() => setEpoch(value => value + 1), []);

  const items = useMemo(() => (inbox.phase === "ready" && inbox.data.status !== "read_failed" ? inbox.data.items : []), [inbox]);
  const pendingItems = useMemo(() => sortInbox(items.filter(item => item.status === "pending" || item.status === "expired")), [items]);
  const pendingCount = useMemo(() => items.filter(item => item.status === "pending").length, [items]);
  const visibleItems = useMemo(
    () => (category === "all" ? pendingItems : pendingItems.filter(item => item.category === category)),
    [pendingItems, category],
  );
  const degradedSources = useMemo(
    () => (inbox.phase === "ready" && inbox.data.status !== "read_failed"
      ? inbox.data.sources.filter(source => source.status !== "ok")
      : []),
    [inbox],
  );

  const selected = visibleItems.find(item => item.id === selectedId) || null;

  /** A missing account link is an unbound item, never a global "all accounts" scope. */
  const accountLabel = (item: InboxItem) => item.account_alias
    ? names.account(item.account_alias, item.platform)
    : t("decisions.account_unbound");

  // A deep link is applied once: re-using the param after the user navigates
  // inside the queue must not reset the filters again.
  const consumedDeepLink = useRef<string | null>(null);

  const selectItem = useCallback((id: string | null) => {
    setSelectedId(id);
    consumedDeepLink.current = id;
    // Selecting is a URL change only when the URL does not already say so.
    if (id !== decision) navigate({ decision: id });
  }, [navigate, decision]);

  useEffect(() => {
    if (inbox.phase === "ready" && selectedId && !visibleItems.some(item => item.id === selectedId)) selectItem(null);
  }, [inbox.phase, selectedId, visibleItems, selectItem]);

  // A deep link arrives before the inbox does and may point at a decision the
  // current filters hide, so the target tab is restored when it resolves.
  useEffect(() => {
    const target = deepLinkTarget(decision, consumedDeepLink.current, inbox.phase === "ready", items);
    if (!target) return;
    consumedDeepLink.current = target;
    setView("pending");
    setCategory("all");
    setSelectedId(target);
  }, [decision, inbox.phase, items]);

  // Account options for promotion categories come from the legacy ticket payload.
  const needsPromotions = Boolean(
    selected && selected.status === "pending" && !isExpired(selected)
      && (selected.category === "strategy_promotion" || selected.category === "paper_account_application"),
  );
  const promotions = useApi(
    () => (needsPromotions ? getJson<Record<string, any>>("/api/research-promotion-tickets") : Promise.resolve(null)),
    [needsPromotions, selected?.id, epoch],
  );
  const selectedApplication = useMemo(() => {
    if (!selected || promotions.phase !== "ready" || !promotions.data) return null;
    const applications = (promotions.data as Record<string, any>).applications;
    if (!Array.isArray(applications)) return null;
    return applications.find(entry => entry?.ticket_id === subjectIdOf(selected)) || null;
  }, [selected, promotions]);
  const selectedTicket = useMemo(() => {
    if (!selected || promotions.phase !== "ready" || !promotions.data) return null;
    const tickets = (promotions.data as Record<string, any>).tickets;
    if (!Array.isArray(tickets)) return null;
    return tickets.find(entry => entry?.ticket_id === subjectIdOf(selected)) || null;
  }, [selected, promotions]);
  const selectedRiskBinding = useMemo(
    () => (selectedTicket ? promotionRiskBinding(selectedApplication, selectedTicket) : null),
    [selectedApplication, selectedTicket],
  );

  const notice = (kind: "info" | "success" | "error", key: string) => toast({ kind, text: t(key) });

  const intentError = (error: unknown) => {
    if (error instanceof AccessError) return;
    if ((error as { message?: string })?.message === "session_invalidated") return;
    if (error instanceof HttpError) {
      notice("error", error.status === 409 ? "error.conflict" : "error.generic");
    } else {
      // A transport failure cannot prove the write did not commit. Keep the
      // original request identity by refusing to resubmit until a reread.
      notice("error", "decisions.outcome_unknown");
    }
    // A failed response cannot prove the write did not commit; re-read the inbox.
    refresh();
  };

  /** Read fresh material, verify the displayed binding, then confirm and submit that exact version. */
  const recordIntent = async (item: InboxItem, action: Action, choiceId: string | null) => {
    const subject = subjectIdOf(item);
    const kind: HumanDecisionKind =
      item.category === "owner_decision" ? "owner" : item.category === "reconciliation_recovery" ? "recovery" : "promotion";
    let source: Record<string, any>;
    let body: Record<string, unknown>;
    let path: string;
    let targetAccount: AccountChoice | null = null;
    let riskBinding: { risk_profile: string; policy_revision: string | null } | null = null;
    try {
      if (kind === "owner") {
        const payload = await getJson<Record<string, any>>("/api/owner-decisions");
        const entry = (payload.candidates || []).find((candidate: any) => candidate?.candidate?.candidate_id === subject);
        if (!entry) {
          notice("info", "decisions.intent_not_pending");
          refresh();
          return;
        }
        const binding = ownerDecisionBinding(
          { ...entry.candidate, candidate_evidence_sha256: entry.candidate_evidence_sha256 },
          action === "adopt" ? "approve_limited_live_canary" : "keep_parked",
        );
        if (!binding) {
          notice(entry.intent ? "info" : "error", entry.intent ? "decisions.intent_not_pending" : "decisions.intent_unavailable");
          refresh();
          return;
        }
        source = entry;
        body = binding;
        path = "/api/owner-decisions";
      } else if (kind === "recovery") {
        const payload = await getJson<Record<string, any>>("/api/reconciliation-recovery");
        const entry = (payload.recoveries || []).find((candidate: any) => candidate?.recovery?.recovery_id === subject);
        if (!entry) {
          notice("info", "decisions.intent_not_pending");
          refresh();
          return;
        }
        const binding = recoveryBinding(entry, action === "adopt" ? "approve" : "reject");
        if (!binding) {
          const decided = Boolean(entry.confirmation || entry.rejection);
          notice(decided ? "info" : "error", decided ? "decisions.intent_not_pending" : "decisions.intent_unavailable");
          refresh();
          return;
        }
        source = entry;
        body = binding;
        path = "/api/reconciliation-recovery-confirmations";
      } else {
        const payload = await getJson<Record<string, any>>("/api/research-promotion-tickets");
        const ticket = (payload.tickets || []).find((entry: any) => entry?.ticket_id === subject);
        if (!ticket) {
          notice("info", "decisions.intent_not_pending");
          refresh();
          return;
        }
        let account: AccountChoice | null = null;
        if (action === "adopt") {
          const application = (payload.applications || []).find((entry: any) => entry?.ticket_id === subject);
          const options = accountOptionsOf(application, false);
          const resolved = options.find(option => option.id === choiceId);
          if (!resolved) {
            notice("error", "decisions.intent_unavailable");
            return;
          }
          account = resolved;
          targetAccount = resolved;
          if (item.category === "strategy_promotion") {
            riskBinding = promotionRiskBinding(application, ticket);
            if (!riskBinding) {
              // Without the server-bound tier and policy revision there is
              // nothing safe to submit; the client never invents a default.
              notice("error", "decisions.policy_unbound");
              return;
            }
          }
        }
        source = ticket;
        body = promotionDecisionBody({
          ticketId: ticket.ticket_id,
          accept: action === "adopt",
          account,
          riskProfile: riskBinding?.risk_profile ?? null,
          proposedParams: ticket.proposed_params,
          strategyProfile: ticket.strategy_profile,
          domain: ticket.domain,
        });
        path = "/api/research-promotion-decisions";
      }
    } catch (error) {
      intentError(error);
      return;
    }

    const sessionEpoch = humanDecisions.current.epoch();
    const expected = await humanDecisionExpectation(kind, source, body);
    if (sessionEpoch !== humanDecisions.current.epoch()) return;
    if (!expected) {
      notice("error", "decisions.intent_unavailable");
      return;
    }
    if (body.mode === "initial_enrollment") {
      const displayed = item.initial_enrollment;
      if (!displayed
        || displayed.candidate_sha256 !== body.candidate_sha256
        || displayed.facts_sha256 !== body.facts_sha256) {
        notice("info", "decisions.material_changed");
        refresh();
        return;
      }
    }
    if (!reviewedDecisionMatches(item.decision_binding, expected)) {
      notice("info", "decisions.material_changed");
      refresh();
      return;
    }
    if (!await confirmDecision(item, action, false, targetAccount, riskBinding)) return;
    if (sessionEpoch !== humanDecisions.current.epoch()) return;
    if (inboxServerTime && item.expires_at
      && expiryState(item.expires_at, inboxServerTime, receivedAt, Date.now()).state === "expired") {
      notice("info", "decisions.intent_not_pending");
      refresh();
      return;
    }
    if (isExpired(item)) return;
    const op = humanDecisions.current.start(expected);
    if (!op) return; // same decision already in flight
    const busyKey = `intent:${item.id}`;
    setBusy(current => ({ ...current, [busyKey]: true }));
    try {
      // Initial enrollment accepts only its exact server fields; the displayed
      // candidate/facts binding above is the local stale-review gate.
      const result = await postJson<Record<string, any>>(path, body.mode === "initial_enrollment" ? body : {
        ...body,
        expected_material_sha256: expected.material_sha256,
        ...(expected.review_sha256 ? { expected_review_sha256: expected.review_sha256 } : {}),
      });
      if (!humanDecisions.current.current(op)) return;
      const recorded = await humanDecisions.current.receive(op, result?.decision_receipt);
      notice(recorded ? "success" : "error", recorded ? "decisions.intent_recorded" : "error.generic");
      refresh();
    } catch (error) {
      intentError(error);
    } finally {
      if (humanDecisions.current.current(op)) setBusy(current => ({ ...current, [busyKey]: false }));
    }
  };

  /** Paper application adopt: POST /api/research-promotion-applications with a fresh revision read. */
  const applyPaper = async (item: InboxItem, choiceId: string) => {
    const subject = subjectIdOf(item);
    const lockKey = `apply:${subject}`;
    if (!applyLocks.current.acquire(lockKey)) return;
    if (inboxServerTime && item.expires_at
      && expiryState(item.expires_at, inboxServerTime, receivedAt, Date.now()).state === "expired") {
      applyLocks.current.release(lockKey);
      notice("info", "decisions.intent_not_pending");
      refresh();
      return;
    }
    setBusy(current => ({ ...current, [lockKey]: true }));
    let submitted = false;
    try {
      const payload = await getJson<Record<string, any>>("/api/research-promotion-tickets");
      const application = (payload.applications || []).find((entry: any) => entry?.ticket_id === subject);
      const selectedOption = accountOptionsOf(application, true).find(option => option.id === choiceId);
      if (!application || !selectedOption || !paperApplicationReady(application, choiceId)) {
        notice("error", "decisions.intent_unavailable");
        return;
      }
      const instances = await getJson<Record<string, any>>("/api/admin/runtime-instances");
      submitted = true;
      await postJson("/api/research-promotion-applications", {
        ticket_id: subject,
        selected_account: { platform: selectedOption.platform, key: selectedOption.key },
        expected_revision: Number(instances.revision),
      });
      notice("success", "decisions.application_submitted");
      refresh();
    } catch (error) {
      intentError(error);
    } finally {
      setBusy(current => ({ ...current, [lockKey]: false }));
      // Keep the lock once the request may have reached the server; a refresh decides what happens next.
      if (!submitted) applyLocks.current.release(lockKey);
    }
  };

  const confirmDecision = (
    item: InboxItem,
    action: Action,
    paperAdopt: boolean,
    account: AccountChoice | null,
    risk: { risk_profile: string; policy_revision: string | null } | null,
  ) => {
    const riskText = risk
      ? ` · ${tierLabel(risk.risk_profile, t)}${risk.policy_revision ? ` · ${t("cockpit.policy.revision", { value: risk.policy_revision })}` : ""}`
      : "";
    const target = account
      ? `${itemTitle(item, t)} · ${account.label} (${names.platform(account.platform)} / ${account.key} / ${t(`strategies.execution.${account.mode}`, {}, "strategies.execution.unknown")})${riskText}`
      : `${itemTitle(item, t)}${riskText}`;
    return confirm({
      title: t(action === "adopt" ? "decisions.confirm_adopt_title" : "decisions.confirm_decline_title"),
      target,
      summary: t(paperAdopt ? "decisions.apply_note" : "decisions.confirm_body"),
      body: <DiffTable rows={item.diff.map(row => ({ ...row, label: fieldLabel(t, row), affectsLive: row.affects_live }))} />,
      consequence: t("decisions.intent_note"),
      tone: action === "adopt" ? "normal" : "danger",
      confirmLabel: t(action === "adopt" ? "decisions.confirm_adopt_label" : "decisions.confirm_decline_label"),
      expiresAt: inboxServerTime ? item.expires_at : null,
      serverTime: inboxServerTime,
      receivedAt,
      onExpiry: refresh,
    });
  };

  const onDecide = async (item: InboxItem, action: Action) => {
    if (!admin || item.status !== "pending" || isExpired(item)) return;
    if (!decisionActionAllowed(item, action)) return;
    const lockKey = `confirm:${item.id}`;
    if (!applyLocks.current.acquire(lockKey)) return;
    const busyKey = `intent:${item.id}`;
    setBusy(current => ({ ...current, [busyKey]: true }));
    try {
      const paperAdopt = item.category === "paper_account_application" && action === "adopt";
      const options = accountOptionsOf(selectedApplication, item.category === "paper_account_application");
      const choice = resolveAccountChoice(options, accountChoice[item.id]);
      if (action === "adopt" && (paperAdopt || item.category === "strategy_promotion") && !choice) {
        notice("error", "decisions.intent_unavailable");
        return;
      }
      if (paperAdopt && choice) {
        if (await confirmDecision(item, action, true, choice, null)) await applyPaper(item, choice.id);
      } else {
        await recordIntent(item, action, choice?.id ?? null);
      }
    } finally {
      applyLocks.current.release(lockKey);
      setBusy(current => ({ ...current, [busyKey]: false }));
    }
  };

  function itemTitle(item: InboxItem, translate: ReturnType<typeof useT>): string {
    if (isInitialEnrollmentItem(item)) return translate("decisions.initial_enrollment_title");
    return translate(item.title_key, {}, "decisions.unknown_title");
  }

  /* ---------- render ---------- */

  const categoryTabs = [
    { id: "all" as const, label: t("decisions.filter.all") },
    ...CATEGORY_TABS.map(id => ({ id, label: t(`category.${id}`) })),
  ];

  const renderDetail = () => {
    if (!selected) return null;
    const item = selected;
    const expired = isExpired(item);
    const statusKey = decisionStatusKey(item as ExpandedInboxItem, expired);
    // A recorded decision_state closes the item even if the coarse status lags.
    const pending = item.status === "pending" && statusKey === "pending";
    const diffRows = item.diff.map(row => {
      return { field: row.field, label: fieldLabel(t, row), before: row.before, after: row.after, affectsLive: row.affects_live };
    });
    const busyIntent = Boolean(busy[`intent:${item.id}`]);
    const busyApply = Boolean(busy[`apply:${subjectIdOf(item)}`]);
    const anyBusy = busyIntent || busyApply;
    const enrollment = item.initial_enrollment ?? null;
    const initialEnrollmentMode = isInitialEnrollmentItem(item);
    const enrollmentBlocked = initialEnrollmentMode && (!enrollment
      || enrollment.readiness !== "awaiting_human_confirmation"
      || !Array.isArray(enrollment.blocker_codes) || enrollment.blocker_codes.length > 0
      || !(["positions", "cash", "open_orders", "recent_executions", "local_execution_ledger"] as const)
        .every(name => enrollment.facts?.surfaces?.[name]?.status === "complete"
          && Array.isArray(enrollment.facts?.surfaces?.[name]?.items)));
    const strategyRow = item.diff.find(row => row.field === "strategy");
    const reviewedStrategy = item.presentation?.strategy_profile
      || (strategyRow && typeof strategyRow.after === "string" ? strategyRow.after : null);
    const expanded = item as ExpandedInboxItem;
    // Server blocker codes; the enrollment and credential views carry their own explanation.
    const serverBlockers = pending && !initialEnrollmentMode && item.category !== "credential_maintenance"
      ? inboxBlockers(expanded) : null;
    const approveAllowed = decisionActionAllowed(item, "adopt");
    const rejectAllowed = decisionActionAllowed(item, "decline");
    // The review envelope's evidence_summary wins over the coarse inbox freshness.
    const support: EvidenceSummaryData | null = normalizeEvidenceSummary(expanded.evidence_summary) ?? (item.evidence_freshness ? {
      evidence_id: null,
      label_key: null,
      observed_at: item.evidence_freshness.as_of,
      valid_until: null,
      state: item.evidence_freshness.status === "stale" ? "stale"
        : item.evidence_freshness.status === "fresh" || item.evidence_freshness.status === "ready" ? "current"
          : "unavailable",
      qualification: "unknown",
      limitations: [],
    } : null);

    let actions: ReactNode = null;
    if (pending && admin && !(initialEnrollmentMode && enrollmentBlocked)) {
      if (item.category === "credential_maintenance") {
        actions = (
          <button type="button" className="button button-secondary" onClick={() => navigate({ page: "health" })}>
            {t("decisions.open_health")}
          </button>
        );
      } else if (item.category === "paper_account_application") {
        const options = accountOptionsOf(selectedApplication, true);
        const chosen = resolveAccountChoice(options, accountChoice[item.id])?.id ?? "";
        const uncertain = item.application_status === "uncertain";
        const ready = Boolean(chosen && selectedApplication && paperApplicationReady(selectedApplication, chosen));
        actions = (
          <>
            {options.length > 1 && (
              <label className="decision-account-picker">
                <span>{t("decisions.select_account")}</span>
                <select
                  value={chosen}
                  onChange={event => setAccountChoice(current => ({ ...current, [item.id]: event.target.value }))}
                >
                  <option value="">{t("decisions.select_account")}…</option>
                  {options.map(option => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="inbox-actions">
              {uncertain ? (
                <p className="decision-note">{t("decisions.application_uncertain")}</p>
              ) : (
                <>
                  <button
                    type="button"
                    className="decision-decline"
                    data-decision-action="decline"
                    disabled={anyBusy || !rejectAllowed}
                    title={!rejectAllowed ? t("decisions.action.not_connected") : undefined}
                    onClick={() => void onDecide(item, "decline")}
                  >
                    {busyIntent ? t("decisions.submitting") : t("decisions.action.decline")}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    data-decision-action="defer"
                    disabled
                    title={t("decisions.action.not_connected")}
                  >
                    {t("decisions.action.defer")}
                  </button>
                  {options.length === 0 ? (
                    <p className="decision-note">{t("decisions.no_account_options")}</p>
                  ) : (
                    <button
                      type="button"
                      className="button button-primary"
                      disabled={anyBusy || !ready || !approveAllowed || applyLocks.current.isLocked(`apply:${subjectIdOf(item)}`)}
                      onClick={() => void onDecide(item, "adopt")}
                    >
                      {busyApply ? t("decisions.submitting") : t("decisions.action.confirm")}
                    </button>
                  )}
                </>
              )}
              <p className="decision-note">{t(options.length === 0 || uncertain ? "decisions.intent_note" : "decisions.apply_note")}</p>
            </div>
          </>
        );
      } else {
        const options = item.category === "strategy_promotion" ? accountOptionsOf(selectedApplication, false) : [];
        const chosen = resolveAccountChoice(options, accountChoice[item.id])?.id ?? "";
        const promotionUnbound = item.category === "strategy_promotion" && !selectedRiskBinding;
        actions = (
          <>
            {options.length > 1 && (
              <label className="decision-account-picker">
                <span>{t("decisions.select_account")}</span>
                <select
                  value={chosen}
                  onChange={event => setAccountChoice(current => ({ ...current, [item.id]: event.target.value }))}
                >
                  <option value="">{t("decisions.select_account")}…</option>
                  {options.map(option => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="inbox-actions">
              <button
                type="button"
                className="decision-decline"
                data-decision-action="decline"
                disabled={anyBusy || !rejectAllowed}
                title={!rejectAllowed ? t("decisions.action.not_connected") : undefined}
                onClick={() => void onDecide(item, "decline")}
              >
                {busyIntent ? t("decisions.submitting") : t("decisions.action.decline")}
              </button>
              <button
                type="button"
                className="button button-secondary"
                data-decision-action="defer"
                disabled
                title={t("decisions.action.not_connected")}
              >
                {t("decisions.action.defer")}
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={anyBusy || !approveAllowed || (item.category === "strategy_promotion" && (!chosen || promotionUnbound))}
                onClick={() => void onDecide(item, "adopt")}
              >
                {busyIntent ? t("decisions.submitting") : t("decisions.action.confirm")}
              </button>
              {!approveAllowed && !serverBlockers?.blocked && <p className="decision-note">{t("cockpit.blocker.not_allowed")}</p>}
              {promotionUnbound && <p className="decision-note">{t("decisions.policy_unbound")}</p>}
              <p className="decision-note">{t("decisions.intent_note")}</p>
            </div>
          </>
        );
      }
    }

    return (
      <div className="card inbox-detail">
        <div className="decision-detail-head">
          <button type="button" className="button button-secondary inbox-back" onClick={() => selectItem(null)}>
            {t("common.back")}
          </button>
          <div className="decision-badges">
            <Badge tone={item.category === "reconciliation_recovery" ? "warn" : "accent"}>
              {t(`category.${item.category}`)}
            </Badge>
            <Badge tone={statusTone(statusKey)}>{t(`decisions.status.${statusKey}`)}</Badge>
            {item.affects_live && <Badge tone="warn">{t("decisions.col.affects_live")}</Badge>}
          </div>
          <h2 className="card-title" style={{ margin: 0 }}>{itemTitle(item, t)}</h2>
          <p className="decision-prompt">
            {t(initialEnrollmentMode ? "decisions.prompt.initial_enrollment" : `decisions.prompt.${item.category}`)}
          </p>
          <div className="decision-meta">
            <span>{accountLabel(item)}</span>
            {item.platform && <span>{names.platform(item.platform)}</span>}
            <span className="decision-ref">{t("decisions.ref", { id: item.short_id })}</span>
            {item.created_at && (
              <span>{t("decisions.created_at", { value: formatDateTime(item.created_at, language).text })}</span>
            )}
            {item.expires_at && (
              <span>{t("decisions.expires_at", { value: formatDateTime(item.expires_at, language).text })}</span>
            )}
            {item.evidence_freshness && (
              <Badge tone={item.evidence_freshness.status === "stale" ? "warn"
                : item.evidence_freshness.status === "ready" || item.evidence_freshness.status === "fresh" ? "ok" : "unknown"}>
                {t(freshnessKey(item.evidence_freshness.status))}
              </Badge>
            )}
            {showsStaleHint(item) && <span className="decision-stale-hint">{t("decisions.stale_hint")}</span>}
          </div>
        </div>
        {diffRows.length > 0 && (
          <>
            <h3 className="decision-section-title">{t("decisions.diff_title")}</h3>
            <DiffTable rows={diffRows} />
          </>
        )}
        {inboxServerTime && item.expires_at && (
          <ExpiryIndicator
            expiresAt={item.expires_at}
            serverTime={inboxServerTime}
            receivedAt={receivedAt}
            onBoundary={() => { selectItem(null); refresh(); }}
          />
        )}
        {support && <EvidenceSummary evidence={support} />}
        {expanded.operation_reference?.id && <DecisionOperation operationId={expanded.operation_reference.id} />}
        {initialEnrollmentMode && (
          <InitialEnrollmentFacts
            account={item.account_alias ? names.account(item.account_alias, item.platform) : null}
            strategy={reviewedStrategy ? names.strategy(reviewedStrategy) : null}
            platform={item.platform ? names.platform(item.platform) : null}
            facts={enrollment?.facts ?? null}
            readiness={enrollment?.readiness ?? null}
            blockerCodes={enrollment?.blocker_codes ?? null}
          />
        )}
        {item.category === "reconciliation_recovery" && !initialEnrollmentMode && (
          <details className="decision-materials reconciliation-detail">
            <summary>{t("reconciliation.materials")}</summary>
            <ReconciliationMaterials
              data={inbox.phase === "ready" ? inbox.data : null}
              language={language}
              t={t}
              itemId={item.id}
            />
          </details>
        )}
        {/* The detail header already carries the one traceable ref; this block
            keeps only the evidence timestamp, so it is not shown when there is
            nothing left to disclose. */}
        {item.evidence_freshness?.as_of && (
          <details className="decision-materials">
            <summary>{t("decisions.more_info")}</summary>
            <AsOfStamp value={item.evidence_freshness.as_of} />
          </details>
        )}
        {serverBlockers?.blocked && (
          <ul className="cockpit-blockers" aria-label={t("cockpit.decision.blocked")}>
            {serverBlockers.blockers.map(key => <li key={key}>{t(key)}</li>)}
          </ul>
        )}
        {actions}
      </div>
    );
  };

  const renderPending = () => {
    if (inbox.phase === "loading") {
      return (
        <div className="inbox list-only">
          <div className="inbox-list">
            <Skeleton height={64} />
            <Skeleton height={64} />
            <Skeleton height={64} />
          </div>
        </div>
      );
    }
    if (inbox.phase === "error" || inbox.data.status === "read_failed") {
      return <InboxReadFailed data={inbox.data} error={inbox.error} onRetry={inbox.phase === "error" ? inbox.reload : refresh} />;
    }
    return (
      <>
        {visibleItems.length === 0 ? (
          <EmptyState title={t("decisions.empty_pending")} />
        ) : (
          <div className={`inbox${selected ? " detail-open" : " list-only"}`}>
            <div className="inbox-list">
              {visibleItems.map(item => {
                const expired = isExpired(item);
                const statusKey = decisionStatusKey(item as ExpandedInboxItem, expired);
                const fresh = relativeFreshness(item.created_at, language);
                const hintKey = staleHintKey(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={selected?.id === item.id ? "true" : undefined}
                    className={`inbox-item${selected?.id === item.id ? " active" : ""}${expired ? " is-expired" : ""}`}
                    onClick={() => selectItem(item.id)}
                  >
                    <span className={`priority-dot priority-${item.priority}`} aria-hidden="true" />
                    <span className="item-main">
                      <span className="item-title">{itemTitle(item, t)}</span>
                      <span className="item-meta">
                        {/* A normal recovery title already names the category, so a
                            badge here only repeats it. A first-enrollment item has
                            its own title, so its category still adds information. */}
                        {isInitialEnrollmentItem(item) && (
                          <Badge tone="warn">{t("category.reconciliation_recovery")}</Badge>
                        )}
                        {item.platform && <span>{names.platform(item.platform)}</span>}
                        <span>{accountLabel(item)}</span>
                      </span>
                      {(fresh || hintKey) && (
                        <span className="item-meta item-meta-secondary">
                          {fresh && <span>{fresh}</span>}
                          {hintKey && <span className="decision-stale-hint">{t(hintKey)}</span>}
                        </span>
                      )}
                    </span>
                    <Badge tone={statusTone(statusKey)}>
                      {t(`decisions.status.${statusKey}`)}
                    </Badge>
                  </button>
                );
              })}
            </div>
            {/* No selected todo => list only; never an empty detail pane. */}
            {selected && renderDetail()}
          </div>
        )}
      </>
    );
  };

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">{t("decisions.title")}</h1>
        <div className="page-header-actions">
          <button type="button" className="button button-secondary" onClick={refresh}>
            {t("common.refresh")}
          </button>
        </div>
      </div>
      <div className="decisions-filters">
        {/* Tier one: the main view. Partial-source state is not a view. */}
        <div className="decisions-view-row">
          <div className="segmented" role="group" aria-label={t("decisions.title")}>
            <button
              type="button"
              aria-pressed={view === "pending"}
              className={`segment${view === "pending" ? " active" : ""}`}
              onClick={() => setView("pending")}
            >
              {t("decisions.tab.pending")}
              {pendingCount > 0 && <span className="segment-sub">{pendingCount}</span>}
            </button>
            <button
              type="button"
              aria-pressed={view === "decided"}
              className={`segment${view === "decided" ? " active" : ""}`}
              onClick={() => setView("decided")}
            >
              {t("decisions.tab.decided")}
            </button>
          </div>
        </div>
        {/* Tier two: category. One row, scrolled sideways when it does not fit. */}
        <div className="decisions-category-row">
          <Tabs id="decisions" items={categoryTabs} active={category} onChange={id => setCategory(id as CategoryFilter)} ariaLabel={t("decisions.title")} />
        </div>
      </div>
      {view === "pending" && degradedSources.length > 0 && (
        <div
          className="decision-degraded-note"
          role="status"
          data-state="partial"
          data-degraded-count={degradedSources.length}
        >
          <StatusBadge status="partial" />
          <div className="decision-degraded-body">
            <span>{t("decisions.partial_notice")}</span>
            <ul className="decision-degraded-sources" aria-label={t("decisions.partial_affected")}>
              {degradedSources.map(source => (
                <li key={source.source} data-source={source.source}>
                  <strong>{t(sourceLabelKey(source.source))}</strong>
                  <span> · {t(`state.${source.status}`)} — {t(sourceConsequenceKey(source.status))}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div id="decisions-panel" role="tabpanel" aria-labelledby={`decisions-tab-${category}`} tabIndex={0}>
        {view === "pending" ? renderPending() : <HistoryPanel epoch={epoch} category={category} />}
      </div>
      {confirmRequest && <ConfirmationDialog request={confirmRequest} onResolve={resolveConfirm} />}
    </div>
  );
}
