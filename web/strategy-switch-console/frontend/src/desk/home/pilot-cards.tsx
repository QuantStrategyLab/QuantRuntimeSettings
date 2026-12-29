import { useEffect, useState } from "react";
import { pilotObservation, pilotTimeKey, pilotZeroConfirmed } from "../../../../contracts/pilot-status.js";
import type { FreshnessChipState } from "../components/stateModel.ts";
import { ConfirmDialog } from "./Drawer";
import type { ProgramBrief, TradingBrief } from "./headlineModel.ts";
import { intradayView } from "./intraday.ts";
import { IntradayCard } from "./IntradayCard";
import { ACCEPTED, send, type Action, type Attempt, type Prompt } from "./pilot-command.ts";
import {
  pilotFreshness, pilotNotStarted, stopState, usePilotStatus,
  type CardProps, type Controls, type Operations, type StatusProps,
} from "./pilot-status";
import { agoFrom, approvalSteps, Now, PilotDetails, pilotNotes, pilotSentence, pilotWarnings, programState, sentFrom, Warnings, type Facts, type StopRow } from "./pilot-summary";

const labels: Record<Action, string> = {
  pause: "Pause", emergency: "Emergency stop", resume: "Request resume", reset: "Reset PAPER",
  capture: "Capture registration", reconcile: "Reconcile reset", confirm: "I ran Cancel All", check: "Check zero now",
};
const decision = `Review the decision PR from Telegram. ${approvalSteps} Check expiry in the PR (up to 24 hours).`;
const instructions = {
  pause: "No new trades start. An order that was already sent can still go through. Wait until this page says that it is paused.",
  emergency: "Run Cancel All in the broker app now. This stop does not cancel open orders.",
  resume: decision,
  reset: `Acceptance restarts. Old run data stays. Confirm Cancel All in the broker app after any emergency. ${decision}`,
  reconcile: `Verify the original reset request. This requests a record review only. ${decision}`,
  capture: `Review the Telegram card with the candidate summary and decision PR. ${approvalSteps} Expires at the close of this same market session.`,
  confirm: "Record the time you confirmed broker cancellation.",
  check: "Request two new PAPER samples for this stop.",
};

function BreakGlass({ repository }: Pick<CardProps, "repository">) {
  const href = repository ? `https://github.com/${repository}/actions/workflows/pilot-stop.yml`
    : "https://github.com/search?q=path%3A.github%2Fworkflows%2Fpilot-stop.yml&type=code";
  return <a className="mrd-v5pill" href={href} target="_blank" rel="noreferrer">
    {repository ? "Backup stop on GitHub" : "Find the backup stop on GitHub"}
  </a>;
}

const unavailable = "Cannot confirm stop state. If this is an emergency, run Cancel All in the broker app now";

/** What a person still has to do for one stop. Its evidence is in the details. */
function StopHistory({ stop, result, service, nowIso, act, busy, controls, historical }: StopRow & {
  act: (prompt: Prompt) => void; busy: boolean; controls?: Controls;
} & Pick<CardProps, "service" | "nowIso">) {
  const { request_id: target, confirmed_at, check } = stop;
  const emergency = stop.kind === "emergency";
  const verified = check?.phase !== "rejected" && pilotZeroConfirmed(result?.check, check?.request_id, confirmed_at);
  const pending = emergency && controls?.zero_check_pending && !verified;
  // Only current evidence of a closed emergency can retire an unconfirmed Cancel All. Lost evidence cannot.
  const cancelDue = emergency && !confirmed_at && (!historical || !controls || controls.open_emergency || pending);
  const partial = result && !historical && (!result.jobs_paused || (service === "paper" && !result.permit_disabled));
  if (!partial && !cancelDue && !pending && !verified) return null;
  return <div className="mrd-pilot-status">
    {partial && <div className="mrd-pilot-warn">The {emergency ? "emergency stop" : "pause"} is not complete: {[
      service === "paper" && !result.permit_disabled && "the trading permission may still be on",
      !result.jobs_paused && "planned runs may still start"].filter(Boolean).join(" and ")}. Check the broker app.</div>}
    {cancelDue && <div role="alert" className="mrd-pilot-warn">
      Run Cancel All in the broker app.{" "}
      <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => act({ action: "confirm", target })}>I ran Cancel All</button>
    </div>}
    {confirmed_at && pending && <div>You confirmed Cancel All {agoFrom(nowIso)(confirmed_at)}.{" "}
      <button type="button" className="mrd-v5pill" disabled={busy}
        onClick={() => act({ action: "check", target })}>Check zero now</button>
    </div>}
    {verified && <div>Two checks after Cancel All found no open orders.</div>}
  </div>;
}

type Report = <Part extends keyof TradingBrief>(part: Part, brief: TradingBrief[Part]) => void;

function PilotCard({ service, ops, intradayOps, repository, reload, readOnly = false, masked = false, onBrief, ...status }: CardProps & { intradayOps?: Operations; onBrief?: Report }) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [cancelAll, setCancelAll] = useState(false);
  const [last, setLast] = useState<Attempt | null>(null);
  const waiting = !!last && !last.message;
  const busy = readOnly || waiting;
  const untracked = last && (last.action === "emergency" || last.action === "pause")
    && !ops?.stops.some(row => row.request_id === last.id);
  const overdue = last && Date.parse(status.nowIso) - Date.parse(last.started) >= 180_000;
  const paper = service === "paper";
  const label = service.toUpperCase();
  const summary = status.record?.status;
  const ago = agoFrom(status.nowIso);
  const observation = pilotObservation(status.record, ops?.latest_request_at, status.nowIso);
  const asOf = summary?.controls?.as_of ?? status.record?.generated_at;
  const pending = observation.pending || !!(last
    && (waiting || !asOf || pilotTimeKey(last.started) > pilotTimeKey(asOf)));
  const available = observation.available && !pending;
  const state = untracked ? (overdue || (last.message && last.message !== ACCEPTED) ? "not_confirmed" : "stop_sent")
    : stopState({ service, ops, ...status }, available);
  const controls = paper && available ? summary?.controls : undefined;
  const target = summary?.stops?.[0]?.request_id;
  const resume = controls?.resume_allowed && target;
  const reset = controls?.reset_allowed && target;
  const reconcile = controls?.reconcile_reset_allowed
    && ops?.decisions?.find(row => row.operation === "reset-paper" && row.phase !== "rejected");
  // The independent stop stays in sight while this console cannot prove the state.
  const waitingForStart = !last && pilotNotStarted({ ...status, ops });
  const urgent = !waitingForStart && (!ops || !summary || state === "not_confirmed");
  const facts: Facts = { service, ops, ...status, available, pending, state, controls };
  const warnings = pilotWarnings(facts);
  // The page's headline says what this card knows, also about a request that no report lists yet.
  const brief: ProgramBrief = { state: programState(facts, warnings.length > 0), at: untracked ? last.started : ops?.stops[0]?.requested_at ?? summary?.stops?.[0]?.at ?? null };
  useEffect(() => { onBrief?.(service, brief); }, [brief.state, brief.at, service, onBrief]);
  const rows: StopRow[] = (ops?.stops ?? []).map((stop, index) => {
    const result = summary?.stops?.find(item => item.request_id === stop.request_id && item.kind === stop.kind);
    const outside = !result && (summary?.stops?.length === 3 && summary.stops.every(row =>
      pilotTimeKey(row.at) > pilotTimeKey(stop.requested_at)));
    const priorEmergency = !result && stop.confirmed_at && controls && !controls.open_emergency
      && (controls.resume_allowed || controls.awaiting === "registration");
    return { stop, result, historical: !!(index || outside || priorEmergency || (result && !available)
      || (!result && stop.check && controls && !controls.zero_check_pending)) };
  });
  const attest = prompt?.action === "reset" || prompt?.action === "reconcile";
  const emergencyReset = controls?.cancel_all_required;
  const disabled = !!(attest && emergencyReset && !cancelAll)
    || (prompt?.action === "resume" && prompt.target !== resume)
    || (prompt?.action === "reset" && prompt.target !== reset)
    || (prompt?.action === "reconcile" && (!reconcile || prompt.target !== reconcile.request_id));

  function closePrompt() {
    setPrompt(null);
    setCancelAll(false);
  }

  async function submit(next: Prompt) {
    if (readOnly) return;
    const id = next.action === "confirm" ? next.target! : crypto.randomUUID();
    const started = new Date(Math.max(Date.now(), Date.parse(status.nowIso))).toISOString();
    setLast({ action: next.action, id, started });
    closePrompt();
    const message = await send(service, next, id, cancelAll);
    // An emergency stop can overtake a pending pause or decision.
    setLast(current => current?.id === id ? { ...current, message } : current);
    reload();
  }

  function stop(action: "pause" | "emergency") {
    return paper ? setPrompt({ action }) : submit({ action });
  }

  const backup = <BreakGlass repository={repository} />;
  return (
    <section className="mrd-pilot" aria-label={`Pilot ${label}`}>
      <h3>{paper ? "Practice" : "Real money"} <span>{label}</span></h3>
      <Now {...pilotSentence(facts, warnings.length > 0)} checked={asOf && (available ? `Last checked ${ago(asOf)}.` : `Last known data is from ${ago(asOf)}.`)} />
      <div className="mrd-pilot-main">
        <button type="button" className="mrd-v5pill" disabled={readOnly} onClick={() => stop("pause")}>Pause</button>
        <button type="button" className="mrd-v5pill mrd-v5act-stop" disabled={readOnly} onClick={() => stop("emergency")}>Emergency stop</button>
      </div>
      {!waitingForStart && (!ops || !summary) && <div role="alert" className="mrd-pilot-warn">{unavailable}</div>}
      <Warnings texts={warnings} />
      {last && <div role="status" className="mrd-pilot-status">
        <div>{labels[last.action]}: {last.message ?? "Sending…"} ({sentFrom(status.nowIso, last.started)})</div>
        {untracked && last.action === "emergency" && <strong>Run Cancel All in the broker app now.</strong>}
      </div>}
      {rows.map(row => <StopHistory key={row.stop.request_id} {...row} service={service} controls={controls}
        nowIso={status.nowIso} busy={busy} act={submit} />)}
      {pilotNotes(facts).map(text => <div key={text} className="mrd-v5note">{text}</div>)}
      {(urgent || resume || reset || reconcile) && <div className="mrd-pilot-more">
        {urgent && backup}
        {resume && <button type="button" className="mrd-v5pill mrd-v5act-resume" disabled={busy} onClick={() => setPrompt({ action: "resume", target: resume })}>Request resume</button>}
        {reset && <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => setPrompt({ action: "reset", target: reset })}>Reset PAPER</button>}
        {reconcile && <button type="button" className="mrd-v5pill" disabled={busy}
          onClick={() => setPrompt({ action: "reconcile", target: reconcile.request_id })}>Reconcile reset</button>}
      </div>}
      {!paper && <div className="mrd-v5note">In an emergency, run Cancel All in the broker app immediately.</div>}
      {readOnly && <div className="mrd-v5note">Read-only verification, commands disabled</div>}
      <PilotDetails {...facts} stops={rows} />
      <details className="mrd-pilot-evidence mrd-pilot-rare">
        <summary>More actions</summary>
        <div className="mrd-acts">
          {!urgent && backup}
          {paper && <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => setPrompt({ action: "capture" })}>Capture registration</button>}
          <button type="button" className="mrd-v5pill" onClick={reload}>Refresh status</button>
        </div>
      </details>
      {paper && <IntradayCard record={status.record} ops={intradayOps} nowIso={status.nowIso} session={status.session}
        masked={masked} readOnly={readOnly} reload={reload} backup={backup} onBrief={onBrief && (part => onBrief("intraday", part))} />}
      {prompt && <ConfirmDialog open title={`${labels[prompt.action]} for ${label}?`} body={instructions[prompt.action]}
        confirmLabel={labels[prompt.action]} cancelLabel="Cancel" onCancel={closePrompt} confirmDisabled={disabled}
        confirmClass={prompt.action === "resume" ? "mrd-v5act-resume" : prompt.action === "capture" ? "mrd-v5solid" : "mrd-v5act-stop"}
        onConfirm={() => !disabled && submit(prompt)}>
        {prompt.action === "reconcile" && reconcile && <p>Original PAPER reset: {reconcile.requested_at}</p>}
        {attest && <p><label>
          <input type="checkbox" required={emergencyReset} checked={cancelAll} onChange={event => setCancelAll(event.target.checked)} />
          {" "}I ran Cancel All in the broker app.{!emergencyReset && " (Only for an emergency in this run.)"}
        </label></p>}
      </ConfirmDialog>}
    </section>
  );
}

type PilotCardsProps = Pick<StatusProps, "nowIso" | "session"> & {
  refreshToken: number; readOnly?: boolean; masked?: boolean; onBrief?: Report;
  onFreshness?: (reads: readonly FreshnessChipState[]) => void;
};

export function PilotCards({ nowIso, session, refreshToken, readOnly = false, masked = false, onBrief, onFreshness }: PilotCardsProps) {
  const { read, reload } = usePilotStatus(refreshToken);
  const cards = (["paper", "live"] as const).map(service => ({
    service, record: read?.services[service], ops: read?.ops?.[service], unreported: read?.unreported?.includes(service), repository: read?.stop_repository, reload, readOnly, masked, nowIso, session, onBrief,
    ...(service === "paper" && { intradayOps: read?.ops?.intraday }),
  }));
  const { phase } = intradayView({ record: read?.services.paper, ops: read?.ops?.intraday, nowIso, session });
  // A PAPER record that cannot vouch for its intraday part must not leave the page looking healthy.
  const blind = !!read?.services.paper && ["unknown", "unread", "unconfirmed"].includes(phase);
  const reads = [...cards.map(pilotFreshness), ...(blind ? [{ kind: "failed", source: "pilot" } as const] : [])];
  const key = JSON.stringify(reads);
  useEffect(() => { onFreshness?.(reads); }, [key, onFreshness]);
  return <div>{cards.map(props => <PilotCard key={props.service} {...props} />)}</div>;
}
