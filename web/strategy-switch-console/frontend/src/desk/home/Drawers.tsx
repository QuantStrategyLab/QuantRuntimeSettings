import { useEffect, useRef, useState } from "react";
import { parseRoute } from "../../app/router";
import type { N1BookRow, N1Overview, N1Ribbon } from "../contract/n1";
import { readValue } from "../api/n1.ts";
import type { AlertDelivery, Alerts, CredentialItem, Logs, NeedsYouItem } from "../contract/types";
import { deskText, deskTranslate } from "../i18n/index.ts";
import { formatMoney, formatRatio, formatZonedHm, formatZonedTime, resolveTimeZone, zoneLabel } from "../format.ts";
import { convertOverviewAmount } from "../overview/fx.ts";
import { platformLabel } from "../../../../platform_adapters.js";
import { accountDisplayBadge, accountIdentifier, accountName, accountRoleBadge, credentialsUnknownLabel, accountRunStateLabel, switchRole, resolvedFleetMode, sampleLabel, strategyDisplayName, RISK_TIERS, tierById, type AccountAdvancedSettings, type RiskTierId } from "./model";
import { Drawer, ConfirmDialog } from "./Drawer";
import { calendarState, renewalLine } from "./calendar";
import { signedDaysLeft } from "../credentials/table.ts";
import { upcomingRun } from "../components/stateModel.ts";
import { NativeCredentialRotation } from "./NativeCredentialRotation";

/** Only an https: URL becomes an external button; anything else (javascript:, data:, http:) renders none. */
export function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** Only a relative same-origin path (leading `/`, never `//` or backslashes) becomes an internal route link. */
export function safeInternalRoute(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\/(?![/\\])[^\s"'<>\\]*$/.test(trimmed)) return null;
  try {
    return new URL(trimmed, "https://same-origin.invalid").origin === "https://same-origin.invalid" ? trimmed : null;
  } catch {
    return null;
  }
}

function platformName(platform: string): string {
  return platformLabel(platform);
}

/** Percent text for a ratio, never the raw decimal: (-0.141) -> "−14.1%". */
function percentText(value: string | null | undefined, digits = 1): string {
  const formatted = formatRatio(value, digits, false);
  return formatted ? formatted.text : "—";
}

/** Sort key for an activity time: the instant itself, so 12.500Z follows 12Z; unparseable times sort last. */
function instantMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

function zoneSubtitle(timeZone: string | undefined): string {
  const zone = resolveTimeZone(timeZone);
  return `Times in ${zoneLabel(zone)}`;
}

export function AccountDrawer({ open, row, credentials, readAt, timeZone, hideAmounts = false, usdRates = {}, onRecordCashFlow, onClose, onOpenCred }: {
  open: boolean;
  row: N1BookRow | null;
  credentials: readonly CredentialItem[];
  /** The credentials read instant; day counts are measured from it, not from the device clock. */
  readAt: string;
  timeZone?: string;
  /** The amount mask: NAV renders as •••• while it is on. */
  hideAmounts?: boolean;
  usdRates?: Readonly<Record<string, string>>;
  onRecordCashFlow?: (entry: { target_id: string; date: string; type: "deposit" | "withdrawal"; amount: number; currency: string; note?: string }) => Promise<void>;
  onClose: () => void;
  onOpenCred: () => void;
}) {
  const [cfOpen, setCfOpen] = useState(false);
  const cfForm = useRef<HTMLDivElement>(null);
  // Opening the form scrolls it fully above the drawer footer.
  useEffect(() => { if (cfOpen) cfForm.current?.scrollIntoView({ block: "nearest" }); }, [cfOpen]);
  const [cfDate, setCfDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cfType, setCfType] = useState<"deposit" | "withdrawal">("withdrawal");
  const [cfAmount, setCfAmount] = useState("");
  const [cfNote, setCfNote] = useState("");
  const [cfBusy, setCfBusy] = useState(false);
  const [cfMsg, setCfMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!open) {
      setCfOpen(false);
      setCfMsg(null);
      setCfAmount("");
      setCfNote("");
    }
  }, [open]);
  if (!row) return null;
  const zone = resolveTimeZone(timeZone);
  const credential = credentials.find(item => item.platform === row.platform) ?? null;
  const when = (iso: string | null | undefined) => formatZonedTime(iso, zone) ?? "—";
  const ratio = percentText(row.drawdown?.ratio ?? null);
  const limit = percentText(row.drawdown?.limit_ratio ?? null);
  const credentialLeft = credential?.expiry.status === "known" ? signedDaysLeft(credential.expiry.at, readAt) : null;
  const observedMode = row.mode.status === "known" ? row.mode.value : null;
  const identifier = accountIdentifier(row);
  const modeLabel = observedMode
    ? { dry_run: "Dry run", paper: "Paper", live: "Live" }[observedMode]
    : "Unknown";
  const facts: [string, string][] = [
    ["Account ID", identifier || "Not provided"],
    ["Strategy", row.strategy.status === "known" ? strategyDisplayName(row.strategy.value.profile, row.strategy.value.label) : "Unknown"],
    ["Mode", modeLabel],
    ["Today", row.day_change ? percentText(row.day_change.ratio, 2) : "—"],
    ["Drawdown / limit", `${ratio} / ${limit}`],
    ...(row.config.state === "drift" ? [["Settings", `${row.config.drift_count.status === "known" ? row.config.drift_count.value : "?"} differences from broker`] as [string, string]] : []),
    ["Last run", when(readValue(row.last_run)?.at)],
    ["As of", when(row.nav.status === "unknown" ? null : row.nav.observed_at)],
  ];
  const credBadge = (() => {
    if (!credential) return null;
    const app = credential.calendar?.applicability;
    if (app === "not_applicable") return { cls: "mrd-v5tag", text: "No action needed" };
    if (app === "unsupported") return { cls: "mrd-v5tag", text: "Expiry unavailable" };
    if (credential.phase === "expired" || (credentialLeft !== null && credentialLeft <= 0)) {
      return { cls: "mrd-v5tag mrd-v5blk", text: "Expired" };
    }
    if (credentialLeft !== null) {
      return { cls: credentialLeft <= 30 ? "mrd-v5tag mrd-v5attn" : "mrd-v5tag", text: `${credentialLeft} d` };
    }
    if (credential.phase === "unknown") return { cls: "mrd-v5tag", text: "Not read yet" };
    return { cls: "mrd-v5tag mrd-v5attn", text: "Needs attention" };
  })();
  const badge = accountDisplayBadge(row);
  const runStateLabel = accountRunStateLabel(row);
  return (
    <Drawer open={open} title={accountName(row)}
      subtitle={`${badge ? `${badge.label} · ` : ""}${runStateLabel} · ${zoneSubtitle(zone)}`}
      onClose={onClose}
      footer={<><button type="button" className="mrd-v5pill" onClick={onOpenCred}>Login tokens</button><button type="button" className="mrd-v5pill mrd-v5solid" onClick={onClose}>Close</button></>}>
      <p className="mrd-v5drawer-value">
        {hideAmounts ? "••••" : row.nav.status === "unknown" ? "—" : (() => {
          const nativeText = formatMoney(row.nav.amount, row.nav.currency, { digits: 2 }) ?? "—";
          if (row.nav.currency === "USD") return nativeText;
          const usd = convertOverviewAmount(row.nav.amount, row.nav.currency, null, "USD", usdRates);
          const usdText = usd.value ? formatMoney(usd.value, "USD", { digits: 2 }) : null;
          return usdText ? `≈ ${usdText} (${nativeText})` : nativeText;
        })()}
      </p>
      <div className="mrd-v5tags">
        <span className="mrd-v5tag">{runStateLabel}</span>
        {badge ? <span className="mrd-v5tag">{badge.label}</span> : null}
        <span className="mrd-v5tag">Snapshot · {when(row.nav.status === "unknown" ? null : row.nav.observed_at)}</span>
        {credBadge ? <span className={credBadge.cls}>Login token · {credBadge.text}</span> : null}
      </div>
      <h3 className="mrd-v5drawer-sec">Account facts</h3>
      <dl className="mrd-v5kv">
        {facts.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
      </dl>
      {onRecordCashFlow && row.nav.status !== "unknown" && accountRoleBadge(row).kind !== "paper" ? (
        <section>
          <div className="mrd-v5setting">
            <span>Cash flow (adjusts curve)</span>
            <button type="button" className="mrd-v5pill" onClick={() => setCfOpen(v => !v)}>
              {cfOpen ? "Close" : "Record flow"}
            </button>
          </div>
          {cfOpen ? (
            <div className="mrd-v5rot" data-testid="cash-flow-form" ref={cfForm}>
              <div className="mrd-v5rot-row">
                <label className="mrd-v5rot-field">
                  <span>Type</span>
                  <select value={cfType} onChange={e => setCfType(e.target.value as "deposit" | "withdrawal")} disabled={cfBusy}>
                    <option value="withdrawal">Withdrawal</option>
                    <option value="deposit">Deposit</option>
                  </select>
                </label>
                <label className="mrd-v5rot-field">
                  <span>Date</span>
                  <input type="date" value={cfDate} onChange={e => setCfDate(e.target.value)} disabled={cfBusy} />
                </label>
              </div>
              <div className="mrd-v5rot-row">
                <label className="mrd-v5rot-field">
                  <span>{`Amount (${row.nav.currency})`}</span>
                  <input type="number" min="0.01" step="0.01" value={cfAmount} onChange={e => setCfAmount(e.target.value)} disabled={cfBusy} placeholder="0.00" />
                </label>
                <label className="mrd-v5rot-field">
                  <span>Note (optional)</span>
                  <input type="text" maxLength={120} value={cfNote} onChange={e => setCfNote(e.target.value)} disabled={cfBusy} />
                </label>
              </div>
              {cfMsg ? <p className={cfMsg.ok ? "mrd-v5note mrd-v5ok" : "mrd-v5note mrd-v5dn"} role="status">{cfMsg.text}</p> : null}
              <div className="mrd-v5rot-acts">
                <button
                  type="button"
                  className="mrd-v5pill mrd-v5solid"
                  disabled={cfBusy || !cfDate || !(Number(cfAmount) > 0)}
                  onClick={async () => {
                    const num = Number(cfAmount);
                    if (!Number.isFinite(num) || num <= 0 || row.nav.status === "unknown") return;
                    setCfBusy(true);
                    setCfMsg(null);
                    try {
                      await onRecordCashFlow({
                        target_id: row.target_id,
                        date: cfDate,
                        type: cfType,
                        amount: num,
                        currency: row.nav.currency,
                        note: cfNote.trim() || undefined,
                      });
                      setCfAmount("");
                      setCfNote("");
                      setCfMsg({ ok: true, text: "Saved. Curve recalculated excluding this cash flow." });
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : String(err);
                      setCfMsg({ ok: false, text: `Save failed (${msg})` });
                    } finally {
                      setCfBusy(false);
                    }
                  }}
                >
                  {cfBusy ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </Drawer>
  );
}

export function CredentialsDrawer({ open, items, readAt, timeZone, unknown = false, sample = false, onRotated, onClose }: {
  open: boolean;
  /** The credentials read failed or is not back: say so instead of showing an empty list. */
  unknown?: boolean;
  /** The credentials came from the sample fixtures. */
  sample?: boolean;
  items: readonly CredentialItem[];
  readAt: string;
  timeZone?: string;
  onRotated?: () => void;
  onClose: () => void;
}) {
  const t = deskTranslate;
  const zone = resolveTimeZone(timeZone);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  useEffect(() => {
    if (!open) setRotatingId(null);
  }, [open]);
  const fmt = (iso: string) => formatZonedTime(iso, zone) ?? "—";
  const groups = unknown ? [] : [...new Set(items.map(item => item.platform))];
  const kindLabel = (kind: string) => ({ flex_token: "Annual token", oauth_refresh: "Trading authorisation", access_token: "Access token", api_key: "Read-only key", password: "Password", session: "Session", other: "Token" } as Record<string, string>)[kind] ?? "Login token";
  return (
    <Drawer open={open} title="Login tokens" subtitle={`Tokens themselves are never shown here · ${zoneSubtitle(zone)}`} onClose={onClose}>
      {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
      {unknown ? <p className="mrd-v5note mrd-v5unk" role="status" data-unknown="true">{credentialsUnknownLabel()}</p>
        : items.length === 0 ? <p className="mrd-v5note">No login tokens to show.</p> : null}
      {groups.map(platform => (
        <section key={platform}>
          <h3 className="mrd-v5drawer-sec">{platformName(platform)}</h3>
          <div className="mrd-v5creds">
            {items.filter(item => item.platform === platform).map(item => {
              const left = item.expiry.status === "known" ? signedDaysLeft(item.expiry.at, readAt) : null;
              const brokerUrl = safeHttpsUrl(item.links?.broker_portal);
              const secretUrl = safeHttpsUrl(item.links?.secret_version);
              const rotateRoute = item.rotation.supported ? safeInternalRoute(item.rotation.route) : null;
              const expired = left !== null && left <= 0;
              const tone = expired || item.phase === "expired" ? "blk" : left !== null && left <= 30 ? "attn" : "";
              const state = calendarState(item, t);
              const renewal = renewalLine(item, t, fmt);
              // An expired credential is never shown as OK, even if it is set to renew automatically.
              const autoOk = renewal?.tone === "ok" && !expired && item.phase !== "expired";
              const badge = state ? state.label : autoOk ? "OK" : item.expiry.status === "none" ? "Does not expire" : item.expiry.status === "unknown" ? "Unknown" : expired || item.phase === "expired" ? "Expired" : left !== null ? `${left} days` : "Unknown";
              return (
                <article key={item.id} className="mrd-v5cred" data-credential-id={item.id}>
                  <div className="mrd-v5cred-top">
                    <span><b>{item.label}</b><small>{kindLabel(item.kind)}{item.expiry.status === "known" ? ` · Expires ${fmt(item.expiry.at)}` : ""}</small></span>
                    <span className={state?.tone === "unknown" ? "mrd-v5unk" : autoOk ? "mrd-v5ok" : tone ? `mrd-v5${tone}` : "mrd-v5ok"}>{badge}</span>
                  </div>
                  {state?.note ? <p className="mrd-v5note">{state.note}</p> : null}
                  {renewal ? <p className={renewal.tone === "error" ? "mrd-v5note mrd-v5dn" : "mrd-v5note"}>{renewal.text}</p> : null}
                  {rotateRoute && (!renewal || renewal.manual || renewal.tone !== "ok") ? (
                    <button type="button" className="mrd-v5pill" onClick={() => setRotatingId(rotatingId === item.id ? null : item.id)}>
                      {rotatingId === item.id ? "Close" : "Update token"}
                    </button>
                  ) : null}
                  {brokerUrl && (!renewal || renewal.manual || renewal.tone !== "ok") ? <a className="mrd-v5pill" href={brokerUrl} target="_blank" rel="noopener noreferrer">Reset at broker</a> : null}
                  {secretUrl && (!renewal || renewal.manual || renewal.tone !== "ok") ? <a className="mrd-v5pill" href={secretUrl} target="_blank" rel="noopener noreferrer">Add new version in cloud</a> : null}
                  {rotatingId === item.id && rotateRoute ? (
                    <NativeCredentialRotation onRotated={onRotated} />
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </Drawer>
  );
}

/**
 * The decision id the decisions page would resolve for a needs-you item: the `decision` the item's own link
 * carries, read with the app router's parser (the id the page then matches against its inbox). The item id is
 * an alert id and never stands in for it. Only a pending decision with such a link can be declined.
 */
export function decisionIdOf(item: Pick<NeedsYouItem, "kind" | "action">): string | null {
  if (item.kind !== "decision_pending") return null;
  const route = item.action.route;
  const query = route.includes("?") ? route.slice(route.indexOf("?")) : "";
  const parsed = parseRoute(query);
  return parsed.page === "decisions" && parsed.decision ? parsed.decision : null;
}

/** Where Review or Decline sends the operator: the credentials drawer, or the decisions page for one decision id. */
export type ApprovalDestination = { kind: "credentials" } | { kind: "url"; url: string };

export function approvalDestination(item: { id: string; action: { route: string } }, decisionId?: string): ApprovalDestination {
  if (!decisionId && item.action.route.includes("credential")) return { kind: "credentials" };
  return { kind: "url", url: `/?page=decisions&decision=${encodeURIComponent(decisionId ?? item.id)}` };
}

/** Hide for now: the drawer hides the row, and the page is told so its pending count follows. */
export function hideNeed(id: string, hideLocally: (id: string) => void, onHide?: (id: string) => void): void {
  hideLocally(id);
  onHide?.(id);
}

export function ApprovalsDrawer({ open, needs, highlightedDecisionId = null, sample = false, onHide, onNavigate = url => window.location.assign(url), onClose, onOpenCred }: {
  open: boolean;
  /** Optional decision id carried from a ?page=decisions&decision=<id> deep link. */
  highlightedDecisionId?: string | null;
  /** True when `needs` came from the sample fixtures; the marker then sits inside the drawer. */
  sample?: boolean;
  /** Called when an item is hidden for now, so the page can keep its pending count in step. */
  onHide?: (id: string) => void;
  /** Where the decisions page link goes; defaults to a full navigation. */
  onNavigate?: (url: string) => void;
  needs: readonly NeedsYouItem[];
  onClose: () => void;
  onOpenCred: () => void;
}) {
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const rawItems = (needs ?? []).filter(item => !done.has(item.id));
  const matchesTarget = (item: NeedsYouItem) => Boolean(
    highlightedDecisionId && (decisionIdOf(item) === highlightedDecisionId || item.id === highlightedDecisionId),
  );
  const items = highlightedDecisionId
    ? [...rawItems.filter(matchesTarget), ...rawItems.filter(item => !matchesTarget(item))]
    : rawItems;
  const targetFound = Boolean(highlightedDecisionId && rawItems.some(matchesTarget));
  // Review and Decline both go to the existing decision flow, which asks for its own confirmation.
  const decide = (item: { id: string; action: { route: string } }, decisionId?: string) => {
    const destination = approvalDestination(item, decisionId);
    if (destination.kind === "credentials") onOpenCred();
    else onNavigate(destination.url);
  };
  return (
    <Drawer open={open} title="Approvals" subtitle="Everything that needs your decision" onClose={onClose}>
      {sample ? <p className="mrd-v5sample" data-sample="true">Sample data</p> : null}
      {highlightedDecisionId && !targetFound ? (
        <p className="mrd-v5note" role="status" data-decision-missing="true">
          {`Decision ${highlightedDecisionId} is no longer in the pending queue.`}
        </p>
      ) : null}
      {items.length === 0 ? <p className="mrd-v5note">Nothing is waiting for your decision.</p> : null}
      {items.map(item => {
        const decisionId = decisionIdOf(item);
        const selected = matchesTarget(item);
        return (
          <article key={item.id} className="mrd-v5decision" data-kind={item.kind} data-selected-decision={selected ? "true" : undefined}>
            <div className="mrd-v5decision-head"><b>{deskText(item.title)}</b><span className="mrd-v5tag">{item.severity === "critical" ? "Critical" : "Open"}</span></div>
            <p>{deskText(item.detail)}</p>
            <p className="mrd-v5note-consequence">Review opens the next step. Nothing is approved or declined until you confirm there.</p>
            <div className="mrd-v5decision-actions">
              {decisionId ? <button type="button" className="mrd-v5pill mrd-v5decline" onClick={() => decide(item, decisionId)}>Decline</button> : null}
              <button type="button" className="mrd-v5pill" title="Hidden on this page only; it reappears after a reload."
                onClick={() => hideNeed(item.id, id => setDone(prev => new Set(prev).add(id)), onHide)}>Hide for now</button>
              {/* A pending decision is confirmed by its own decision id; without one there is nothing to confirm. */}
              {item.kind !== "decision_pending" || decisionId ? <button type="button" className="mrd-v5pill mrd-v5solid" onClick={() => decide(item, decisionId ?? undefined)}>Review</button> : null}
            </div>
          </article>
        );
      })}
    </Drawer>
  );
}

export function RunDrawer({ open, ribbon, totals, accounts, alerts, logs, alertDelivery = null, alertsMock = false, logsMock = false, alertDeliveryMock = false, ribbonMock = false, nowIso = "", timeZone, onClose }: {
  open: boolean;
  ribbon: N1Ribbon | null;
  totals: N1Overview["totals"] | null;
  accounts: N1BookRow[];
  alerts: Alerts | null;
  logs: Logs | null;
  /** Live sender-log delivery & digest state (`GET /api/desk/alerts/delivery`). */
  alertDelivery?: AlertDelivery | null;
  /** True when that list came from the sample fixtures; its rows then carry the sample marker. */
  alertsMock?: boolean;
  logsMock?: boolean;
  alertDeliveryMock?: boolean;
  /** True when the run state (mode, next run) came from the sample fixtures. */
  ribbonMock?: boolean;
  /** The console clock; a next run at or before it is unknown, as in the top bar. */
  nowIso?: string;
  timeZone?: string;
  onClose: () => void;
}) {
  const zone = resolveTimeZone(timeZone);
  const modeRead = resolvedFleetMode(ribbon);
  const mode = modeRead?.status === "known" ? modeRead.value : null;
  const next = ribbon && (ribbon.next_run.status === "known" || ribbon.next_run.status === "stale") ? upcomingRun(ribbon.next_run, nowIso) : null;
  const usSession = ribbon?.sessions?.find(item => item.market === "US") ?? null;
  const marketClosed = usSession?.state === "closed";
  const nextOpenIso = (() => {
    if (!marketClosed || !usSession?.next_change_at) return null;
    const openMs = Date.parse(usSession.next_change_at);
    if (!Number.isFinite(openMs)) return null;
    const nowMs = nowIso ? Date.parse(nowIso) : NaN;
    if (Number.isFinite(nowMs) && openMs <= nowMs) return null;
    return usSession.next_change_at;
  })();
  const drift = totals?.config_drift;
  const tapeRows = (() => {
    const entries = ribbon?.tape ? (readValue(ribbon.tape) ?? []) : [];
    return entries.map(entry => {
      const acct = accounts.find(item => item.target_id === entry.target_id);
      const who = acct ? accountName(acct) : entry.label;
      const outcomeLabel = entry.outcome === "filled"
        ? "Filled"
        : entry.outcome === "no_op"
          ? "No action needed"
          : entry.outcome === "error"
            ? "Run error"
            : entry.state === "done"
              ? "Run completed"
              : "Run status unknown";
      return {
        at: entry.at,
        text: `${who}: ${outcomeLabel}`,
        tone: entry.outcome === "error" ? "attn" : "ok",
        sample: ribbonMock,
      };
    });
  })();
  const deliveryRows = (() => {
    if (!alertDelivery) return [];
    const fallback: Array<{ at: string; text: string; tone: string; sample: boolean }> = [];
    if (alertDelivery.last_delivery?.at) {
      const ok = alertDelivery.last_delivery.outcome === "ok";
      const channel = alertDelivery.channel?.name || "Alert channel";
      fallback.push({
        at: alertDelivery.last_delivery.at,
        text: ok
          ? `${channel} · Notification sent`
          : `${channel} · Notification failed`,
        tone: ok ? "ok" : "attn",
        sample: alertDeliveryMock,
      });
    } else if (alertDelivery.digest?.last_composed_at) {
      fallback.push({
        at: alertDelivery.digest.last_composed_at,
        text: `Daily digest composed (${alertDelivery.digest.targets} targets, ${alertDelivery.digest.runs} runs)`,
        tone: "ok",
        sample: alertDeliveryMock,
      });
    }
    return fallback;
  })();
  const legacyActivity = [
    ...(alerts?.items ?? []).map(item => ({ at: item.last_seen_at, text: deskText(item.title), tone: item.severity === "critical" ? "attn" : "ok", sample: alertsMock })),
    ...(logs?.items ?? []).map(item => ({ at: item.at, text: item.message, tone: item.level === "error" ? "attn" : "ok", sample: logsMock })),
  ];
  const deliveryUntracked = alertDelivery?.source?.read_status === "not_connected";
  const activity = (legacyActivity.length > 0 ? legacyActivity : [...tapeRows, ...deliveryRows])
    .sort((a, b) => instantMs(b.at) - instantMs(a.at))
    .slice(0, 6);
  const nextWho = next ? accounts.find(item => item.target_id === next.target_id) : null;
  const nextRunSummary = (() => {
    if (next) return `${formatZonedTime(next.due_at, zone) ?? "—"}${nextWho ? ` · ${accountName(nextWho)}` : ""}`;
    if (nextOpenIso) {
      const openText = formatZonedTime(nextOpenIso, zone);
      if (openText) return `Closed · Next open ${openText}`;
    }
    if (marketClosed) return "Market closed";
    return "Unknown";
  })();
  const driftSummary = (() => {
    if (drift?.status === "known" && drift.value.count !== null) {
      return drift.value.count > 0 ? `${drift.value.count}` : "None";
    }
    if (drift?.status === "partial" && drift.value.count !== null && drift.value.count > 0) {
      return `${drift.value.count} (partial)`;
    }
    if (drift?.status === "unknown" && drift.reason === "source_unavailable") {
      return "Not checked";
    }
    return "Unknown";
  })();
  const roleCounts = accounts.reduce(
    (acc, item) => {
      const kind = accountRoleBadge(item).kind;
      const role = switchRole(item);
      if (kind === "paper") {
        acc.paper += 1;
      } else if (item.pilot_stop !== undefined && !role) {
        acc.unknown += 1;
      } else if (role === "paused") {
        acc.paused += 1;
      } else if (role === "snapshot_only" || role === "archived") {
        acc.observe += 1;
      } else {
        acc[kind] += 1;
      }
      return acc;
    },
    { managed: 0, paused: 0, observe: 0, paper: 0, unknown: 0 },
  );
  const liveCount = roleCounts.managed + roleCounts.paused + roleCounts.observe + roleCounts.unknown;
  const accountsSummary = roleCounts.paper > 0 && liveCount > 0
    ? `${accounts.length} (${liveCount} live · ${roleCounts.paper} paper)`
    : String(accounts.length);
  const modeSummary = (() => {
    if (accounts.length > 0 && (roleCounts.managed > 0 || roleCounts.paused > 0 || roleCounts.observe > 0 || roleCounts.paper > 0 || roleCounts.unknown > 0)) {
      const parts: string[] = [];
      if (roleCounts.managed) parts.push(`${roleCounts.managed} managed`);
      if (roleCounts.paused) parts.push(`${roleCounts.paused} paused`);
      if (roleCounts.observe) parts.push(`${roleCounts.observe} observe-only`);
      if (roleCounts.unknown) parts.push(`${roleCounts.unknown} stop unconfirmed`);
      if (roleCounts.paper) parts.push(`${roleCounts.paper} paper`);
      return parts.join(" · ");
    }
    return mode ? mode : "Unknown";
  })();
  const runsRead = totals?.runs_today;
  const runsState = runsRead?.status === "known" || runsRead?.status === "partial" ? runsRead.status : null;
  const runsValue = runsRead && (runsRead.status === "known" || runsRead.status === "partial") ? runsRead.value : null;
  const runsSummary = (() => {
    if (!runsValue) return marketClosed ? "Market closed" : "—";
    if (runsState === "known") {
      return runsValue.expected !== null
        ? `${runsValue.done ?? "?"} / ${runsValue.expected}`
        : runsValue.done !== null
          ? `${runsValue.done}`
          : "—";
    }
    return runsValue.done !== null
      ? `${runsValue.done} observed (partial)`
      : "—";
  })();
  return (
    <Drawer open={open} title="How it is running" subtitle={zoneSubtitle(zone)} onClose={onClose}>
      {ribbonMock ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
      <dl className="mrd-v5kv">
        <div><dt>Fleet mode</dt><dd>{modeSummary}</dd></div>
        <div><dt>Next run</dt><dd>{nextRunSummary}</dd></div>
        <div><dt>Runs today</dt><dd data-read={runsState === "partial" ? "partial" : undefined}>{runsSummary}</dd></div>
        <div><dt>Settings differ from broker</dt><dd>{driftSummary}</dd></div>
        <div><dt>Accounts</dt><dd>{accountsSummary}</dd></div>
      </dl>
      <h3 className="mrd-v5drawer-sec">Recent</h3>
      {deliveryUntracked && (
        <p className="mrd-v5note">Alert delivery not tracked</p>
      )}
      {activity.length === 0 ? (
        <p className="mrd-v5note">{deliveryUntracked
          ? "No recent runs"
          : "No recent runs or alerts yet."}</p>
      ) : (
        <ol className="mrd-v5feed">
          {activity.map((item, index) => (
            <li key={index}><time>{formatZonedHm(item.at, zone) ?? "—"}</time><span><i className={item.tone === "attn" ? "mrd-v5attn-dot" : "mrd-v5ok-dot"} />{item.text}{item.sample ? <small className="mrd-v5sample" data-sample="true"> · Sample data</small> : null}</span></li>
          ))}
        </ol>
      )}
    </Drawer>
  );
}

export interface AdvancedRow { id: string; en: string; valueEn: string; tipEn: string }

export const ADVANCED_ROWS: readonly AdvancedRow[] = [
  { id: "cash", en: "Cash reserve", valueEn: "5%", tipEn: "This share always stays in cash." },
  { id: "switch", en: "Trading switches", valueEn: "All off", tipEn: "Live, paper, Kelly sizing and stop-loss. While off, nothing is traded." },
];

export const ADVANCED_CAUTION_EN = "These settings directly affect trade execution. In most cases, adjusting the risk level is sufficient. Changes take effect at the next run and can be withdrawn under Approvals before then.";
export const NOT_CONNECTED_EN = "Not connected";
export const READ_ONLY_TIP_EN = "Available once connected";

export interface SettingsLiveContext {
  selectedTarget: string | null;
  book: readonly N1BookRow[];
  settingsByTarget: Readonly<Record<string, AccountAdvancedSettings>>;
}

function summarizeLiveAdvancedRow(
  id: string,
  live: SettingsLiveContext,
  masked = false,
): { value: string; note: string; unknown: boolean } {
  const scopeRows = live.selectedTarget
    ? live.book.filter(row => row.target_id === live.selectedTarget)
    : live.book;
  if (id === "cash") {
    const knownEntries = scopeRows
      .map(row => live.settingsByTarget[row.target_id] ?? null)
      .filter((cfg): cfg is AccountAdvancedSettings => cfg !== null
        && (cfg.reservedCashRatio.status === "known" || cfg.reservedCashFloor.status === "known"));
    if (!knownEntries.length) {
      const allLoaded = scopeRows.length > 0 && scopeRows.every(row => row.target_id in live.settingsByTarget);
      if (allLoaded) {
        return {
          value: "Strategy default",
          note: "No custom cash reserve configured",
          unknown: false,
        };
      }
      return { value: "Not read", note: "Cash reserve setting not read yet", unknown: true };
    }
    const labels = [...new Set(knownEntries.map(cfg => {
      const parts: string[] = [];
      if (cfg.reservedCashRatio.status === "known") {
        const pct = Number(cfg.reservedCashRatio.value);
        parts.push(Number.isFinite(pct) ? `${Number((pct * 100).toFixed(2))}%` : cfg.reservedCashRatio.value);
      }
      if (cfg.reservedCashFloor.status === "known") {
        const floorVal = Number(cfg.reservedCashFloor.value);
        if (Number.isFinite(floorVal) && floorVal > 0) {
          parts.push(masked ? "••••" : (formatMoney(cfg.reservedCashFloor.value, "USD", { digits: 0 }) ?? `$${cfg.reservedCashFloor.value}`));
        } else if (parts.length === 0) {
          parts.push(masked ? "••••" : "$0");
        }
      }
      return parts.join(" · ");
    }))];
    if (labels.length === 1) {
      return { value: labels[0], note: "From account settings (read-only)", unknown: false };
    }
    return {
      value: "Varies by account",
      note: "Select one account above to inspect",
      unknown: false,
    };
  }
  if (id === "switch") {
    if (!scopeRows.length) {
      return { value: "No accounts", note: "No configured accounts", unknown: true };
    }
    let liveOn = 0;
    let paperCount = 0;
    let pausedOrReadOnly = 0;
    let unknownCount = 0;
    for (const row of scopeRows) {
      const mode = row.mode.status === "known" ? row.mode.value : null;
      const role = accountRoleBadge(row).kind;
      const obsRole = switchRole(row);
      const schedulerPaused = String(row.scheduler_state ?? "").toLowerCase() === "paused";
      if (role === "paper") {
        paperCount += 1;
      } else if (row.pilot_stop !== undefined && !obsRole) {
        unknownCount += 1;
      } else if (obsRole === "paused" || obsRole === "snapshot_only" || obsRole === "archived" || row.runtime_enabled === false || schedulerPaused || mode === "dry_run") {
        pausedOrReadOnly += 1;
      } else if (obsRole === "active" || mode === "live") {
        liveOn += 1;
      } else if (mode === "paper") {
        paperCount += 1;
      } else {
        unknownCount += 1;
      }
    }
    if (scopeRows.length === 1) {
      if (unknownCount === 1) {
        return { value: "Not read", note: "Runtime state not read yet", unknown: true };
      }
      const text = liveOn ? "Managed live"
        : paperCount ? "Paper account"
          : "Read-only / paused";
      return { value: text, note: "Controlled via safety gates & approvals", unknown: false };
    }
    if (liveOn === 0 && paperCount === 0 && pausedOrReadOnly === 0) {
      return { value: "Not read", note: "Runtime state not read yet", unknown: true };
    }
    const summaryParts: string[] = [];
    if (liveOn) summaryParts.push(`${liveOn} managed`);
    if (pausedOrReadOnly) summaryParts.push(`${pausedOrReadOnly} view-only/paused`);
    if (paperCount) summaryParts.push(`${paperCount} paper`);
    if (unknownCount) summaryParts.push(`${unknownCount} unread`);
    return {
      value: summaryParts.join(" · "),
      note: "Live per-account summary (read-only)",
      unknown: false,
    };
  }
  return {
    value: NOT_CONNECTED_EN,
    note: READ_ONLY_TIP_EN,
    unknown: true,
  };
}

const OBSERVATION_MODES = [
  { role: "snapshot_only", en: "Read-only" },
  { role: "paused", en: "Paused" },
  { role: "active", en: "Trade" },
] as const;

/**
 * The live-enable confirmation must not promise orders the account cannot place.
 * LongBridge HK/SG carry read-only OAuth2 today, so enabling managed status alone
 * is not enough until trading authorisation and the /run scheduler are configured.
 */
export function enableConfirmDescription(platform: string | null | undefined): string {
  if (platform === "longbridge") {
    return "Enabling managed status alone will not submit live orders; trading authorisation and a /run scheduler must be configured first. You can pause it again here anytime.";
  }
  return "This live account will resume automated trading on its next scheduled run. You can pause it again here anytime.";
}

export function SettingsDrawer({ open, theme, masked, onToggleMask, onOpenRun, onOpenApprovals, onOpenCred, approvals, liveSettings, onToggleSwitch, switchBusyTarget = null, switchError = null, onTheme, onSignOut, onClose }: {
  open: boolean;
  theme: "light" | "dark";
  /** Sign out, offered here for narrow screens where the top bar has no room for it. */
  onSignOut?: () => void;
  masked?: boolean;
  onToggleMask?: () => void;
  onOpenRun?: () => void;
  onOpenApprovals?: () => void;
  onOpenCred?: () => void;
  approvals?: number | null;
  liveSettings?: SettingsLiveContext | null;
  onToggleSwitch?: (targetId: string, nextRole: "snapshot_only" | "paused" | "active") => Promise<void>;
  switchBusyTarget?: string | null;
  switchError?: string | null;
  onTheme: (theme: "light" | "dark") => void;
  onClose: () => void;
}) {
  const [confirmEnable, setConfirmEnable] = useState<{ targetId: string; label: string; platform: string } | null>(null);
  useEffect(() => {
    if (!open) {
      setConfirmEnable(null);
    }
  }, [open]);
  const switchRows = (liveSettings?.book ?? []).filter(row => accountRoleBadge(row).kind !== "paper");
  return (
    <>
    <Drawer open={open} title="Settings" onClose={onClose}>
      {onToggleMask || onOpenRun || onOpenApprovals ? (
        <div className="mrd-v5mobile-only">
          <h3 className="mrd-v5drawer-sec">Quick actions</h3>
          {onOpenRun ? (
            <div className="mrd-v5setting">
              <span>How it is running</span>
              <button type="button" className="mrd-v5pill" onClick={onOpenRun}>Open</button>
            </div>
          ) : null}
          {onOpenApprovals ? (
            <div className="mrd-v5setting">
              <span className="mrd-v5setting-label">
                Approvals
                {typeof approvals === "number" && approvals > 0
                  ? <b className="mrd-v5count">{approvals}</b>
                  : <span className="mrd-v5count-muted" data-unknown={approvals === null ? "true" : undefined}>{approvals === 0 ? "0" : "—"}</span>}
              </span>
              <button type="button" className="mrd-v5pill" onClick={onOpenApprovals}>Open</button>
            </div>
          ) : null}
          {onToggleMask ? (
            <div className="mrd-v5setting">
              <span>Amounts</span>
              <button type="button" className="mrd-v5pill" onClick={onToggleMask}>{masked ? "Show amounts" : "Hide amounts"}</button>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="mrd-v5mobile-only">
        <h3 className="mrd-v5drawer-sec">Session</h3>
        <div className="mrd-v5setting">
          <span>Governance</span>
          <a className="mrd-v5pill" href="/?page=decisions">Open</a>
        </div>
        {onSignOut ? (
          <div className="mrd-v5setting">
            <span>Sign out</span>
            <button type="button" className="mrd-v5pill" onClick={onSignOut}>Sign out</button>
          </div>
        ) : null}
      </div>
      <h3 className="mrd-v5drawer-sec">Appearance</h3>
      <div className="mrd-v5setting">
        <span>Theme</span>
        <span className="mrd-v5seg">
          <button type="button" aria-pressed={theme === "light"} onClick={() => onTheme("light")}>Light</button>
          <button type="button" aria-pressed={theme === "dark"} onClick={() => onTheme("dark")}>Dark</button>
        </span>
      </div>
      {onOpenCred ? (
        <div className="mrd-v5setting">
          <span>Login tokens</span>
          <button type="button" className="mrd-v5pill" onClick={onOpenCred}>Open</button>
        </div>
      ) : null}
      <h3 className="mrd-v5drawer-sec">Advanced settings</h3>
      <p className="mrd-v5note mrd-v5caution">{ADVANCED_CAUTION_EN}</p>
      {ADVANCED_ROWS.map(row => {
        const resolved = liveSettings ? summarizeLiveAdvancedRow(row.id, liveSettings, Boolean(masked)) : null;
        const canManageSwitch = row.id === "switch" && Boolean(onToggleSwitch) && switchRows.length > 0;
        return (
          <div key={row.id}>
            <div className="mrd-v5adv" data-readonly={canManageSwitch ? undefined : "true"}
              title={`${row.tipEn} · ${resolved ? resolved.note : READ_ONLY_TIP_EN}`}>
              <span className="mrd-v5adv-name">{row.en}</span>
              <span className={resolved && !resolved.unknown ? "mrd-v5adv-value" : "mrd-v5adv-value mrd-v5unk"}>
                {resolved ? resolved.value : NOT_CONNECTED_EN}
              </span>
              {!canManageSwitch ? (
                <span className="mrd-v5adv-flag">{resolved ? resolved.note : READ_ONLY_TIP_EN}</span>
              ) : null}
            </div>
            {canManageSwitch ? (
              <div className="mrd-v5switch-list" data-testid="trading-switch-list">
                {switchError ? <p className="mrd-v5note mrd-v5dn" role="alert">{switchError}</p> : null}
                {switchRows.map(acct => {
                  // Unconfigured live accounts fail closed to paused, matching the
                  // runtime read model; defaulting to active would swallow the
                  // operator's click to open the enable confirmation.
                  const stop = acct.pilot_stop;
                  const isPilot = stop !== undefined;
                  const obsRole = switchRole(acct) ?? (isPilot ? null : "paused");
                  const stopLabel = isPilot ? accountRunStateLabel(acct) : null;
                  const isArchived = obsRole === "archived";
                  const isActive = obsRole === "active";
                  const isBusy = switchBusyTarget === acct.target_id;
                  const label = accountName(acct);
                  const stateKind = !obsRole ? "unknown" : isArchived ? "readonly" : obsRole === "snapshot_only" ? "snapshot" : isActive ? "active" : "paused";
                  // LongBridge HK/SG currently run on read-only OAuth2: the switch alone
                  // cannot place live orders until trading auth and the /run scheduler are wired.
                  const readOnlyOAuthHint = acct.platform === "longbridge"
                    ? "Read-only authorisation today; live orders also need trading auth and a /run scheduler"
                    : null;
                  return (
                    <div key={acct.target_id} className="mrd-v5switch-row" data-switch-target={acct.target_id} data-switch-state={stateKind}>
                      <span className="mrd-v5switch-info">
                        <b>{label}</b>
                        <small className="mrd-v5switch-state" data-state={stateKind}>
                          <i aria-hidden="true" />
                          {isArchived
                            ? "Archived (read-only)"
                            : !obsRole ? stopLabel : obsRole === "snapshot_only"
                              ? "Snapshot only"
                              : isActive
                                ? "Managed live"
                                : "Paused"}
                          {isBusy ? <span className="mrd-v5switch-busy" role="status"> · Saving…</span> : null}
                        </small>
                        {stopLabel && obsRole ? <small className="mrd-v5switch-hint">{stopLabel}</small> : null}
                        {!obsRole ? (
                          <small className="mrd-v5switch-hint">Follow the emergency stop procedure</small>
                        ) : null}
                        {readOnlyOAuthHint ? (
                          <small className="mrd-v5switch-hint" data-testid="longbridge-readonly-hint">{readOnlyOAuthHint}</small>
                        ) : null}
                      </span>
                      {isArchived ? (
                        <span className="mrd-v5switch-ro">Read-only</span>
                      ) : (
                        <span className="mrd-v5switch-modes" role="group" aria-label="Account mode" aria-busy={isBusy}>
                          {OBSERVATION_MODES.map(mode => {
                            const selected = obsRole === mode.role;
                            return (
                              <button
                                key={mode.role}
                                type="button"
                                className="mrd-v5switch-mode"
                                data-mode={mode.role}
                                aria-pressed={selected}
                                disabled={Boolean(switchBusyTarget)}
                                onClick={() => {
                                  if (selected && (!isPilot || mode.role === "active")) return;
                                  if (mode.role === "active") {
                                    setConfirmEnable({ targetId: acct.target_id, label, platform: acct.platform });
                                  } else {
                                    void onToggleSwitch?.(acct.target_id, mode.role);
                                  }
                                }}
                              >
                                {mode.en}
                              </button>
                            );
                          })}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </Drawer>
    <ConfirmDialog
      open={confirmEnable !== null}
      title={confirmEnable
        ? confirmEnable.platform === "longbridge"
          ? `Enable managed status for ${confirmEnable.label}?`
          : `Enable live trading for ${confirmEnable.label}?`
        : ""}
      body={confirmEnable ? enableConfirmDescription(confirmEnable.platform) : ""}
      confirmLabel="Confirm enable"
      confirmClass="mrd-v5act-resume"
      cancelLabel="Cancel"
      confirmDisabled={Boolean(switchBusyTarget)}
      onConfirm={() => {
        const target = confirmEnable;
        setConfirmEnable(null);
        if (target) void onToggleSwitch?.(target.targetId, "active");
      }}
      onCancel={() => setConfirmEnable(null)}
    />
    </>
  );
}

export function RiskChangeDrawer({ open, targetName, from, to, busy, error, blockedReason = null, onClose, onConfirm }: {
  open: boolean;
  targetName: string;
  from: string | null;
  to: RiskTierId | null;
  busy: boolean;
  error: string | null;
  /** Sample data or an account that may not change its level: the change cannot be confirmed. */
  blockedReason?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [checked, setChecked] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    // The acknowledgement always starts unchecked, including on the deep link.
    if (!open) {
      setChecked(false);
      setConfirm(false);
    }
  }, [open]);
  const fromTier = tierById(from);
  const toTier = tierById(to);
  return (
    <>
      <Drawer open={open} title={toTier ? `Switch to ${toTier.en}` : "Risk level"}
        subtitle={`${targetName} · Takes effect at the next run`} onClose={onClose}
        footer={<><button type="button" className="mrd-v5pill" onClick={onClose}>Cancel</button><button type="button" className="mrd-v5pill mrd-v5solid" disabled={!checked || busy || blockedReason !== null} onClick={() => setConfirm(true)}>Next</button></>}>
        <p className="mrd-v5steps"><span className="mrd-v5step-on"><i>1</i>Review</span><span><i>2</i>Confirm</span></p>
        <table className="mrd-v5diff"><thead><tr><th /><th>Now</th><th>After</th></tr></thead>
          <tbody>
            <tr><td>Risk level</td><td className="mrd-v5was">{fromTier ? fromTier.en : "—"}</td><td className="mrd-v5now">{toTier ? toTier.en : "—"}</td></tr>
            <tr><td>Drawdown budget</td><td className="mrd-v5was">{fromTier?.budget ?? "—"}</td><td className="mrd-v5now">{toTier?.budget ?? "—"}</td></tr>
          </tbody></table>
        <label className="mrd-v5check"><input type="checkbox" checked={checked} disabled={blockedReason !== null} onChange={event => setChecked(event.target.checked)} /><span>I understand this applies at the next run and weights are recalculated for the new level.</span></label>
        {blockedReason ? <p className="mrd-v5note" role="status" data-blocked="true">{blockedReason}</p> : null}
        {error ? <p className="mrd-v5blk" role="alert">{error}</p> : null}
        {busy ? <p className="mrd-v5note" role="status">Saving…</p> : null}
      </Drawer>
      <ConfirmDialog open={confirm} title={toTier ? `Switch to ${toTier.en}?` : ""}
        body={`This is the final step. ${targetName} moves to ${toTier?.en ?? "the new level"} (drawdown budget ${toTier?.budget ?? "—"}) at the next run: weights are recalculated and trades may follow. Nothing is traded now, and you can withdraw the change under Approvals before then.`}
        confirmLabel="Confirm change" confirmClass="mrd-v5act-tier" cancelLabel="Back"
        onConfirm={() => { setConfirm(false); onConfirm(); }} onCancel={() => setConfirm(false)} confirmDisabled={!checked || busy || blockedReason !== null} />
    </>
  );
}

export { RISK_TIERS };
