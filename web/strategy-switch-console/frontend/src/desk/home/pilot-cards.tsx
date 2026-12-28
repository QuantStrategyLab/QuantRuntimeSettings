import { useEffect, useState } from "react";
import { pilotObservation, pilotTimestamp, pilotTimeKey, pilotZeroConfirmed } from "../../../../contracts/pilot-status.js";
import { HttpError, postJson } from "../../api/client";
import type { FreshnessChipState } from "../components/stateModel.ts";
import { ConfirmDialog } from "./Drawer";
import {
  display, pilotFreshness, sampleFields, stopNeedsOwner, stopState, usePilotStatus,
  type CardProps, type Controls, type Receipt, type Service, type StatusProps, type StopReceipt, type StopResult,
} from "./pilot-status";
import { agoFrom, approvalSteps, PilotStatus } from "./pilot-summary";

const labels = {
  pause: "Pause", emergency: "Emergency stop", resume: "Request resume", reset: "Reset PAPER",
  capture: "Capture registration", reconcile: "Reconcile reset", confirm: "I ran Cancel All", check: "Check zero now",
};
type Action = keyof typeof labels;
const decision = `Review the decision PR from Telegram. ${approvalSteps} Check expiry in the PR (up to 24 hours).`;
const instructions = {
  pause: "Request a pause. Check the workflow result before assuming the service has stopped.",
  emergency: "Run Cancel All in the broker app now. This stop does not cancel open orders.",
  resume: decision,
  reset: `Acceptance restarts. Old run data stays. Confirm Cancel All in the broker app after any emergency. ${decision}`,
  reconcile: `Verify the original reset request. This requests a record review only. ${decision}`,
  capture: `Review the Telegram card with the candidate summary and decision PR. ${approvalSteps} Expires at the close of this same market session.`,
  confirm: "Record the time you confirmed broker cancellation.",
  check: "Request two new PAPER samples for this stop.",
};

const operations = {
  pause: "stop", emergency: "stop", resume: "open-resume", reset: "reset-paper", capture: "register-capture",
  reconcile: "reconcile-reset", confirm: "cancel-all", check: "zero-check",
} as const;

type Prompt = { action: Action; target?: string };
type Attempt = { action: Action; id: string; started: string; message?: string };
type CommandResult = Receipt & {
  service: Service; runtime_applied?: boolean; confirmed_at?: string; check_id?: string; stop_request_id?: string;
  reset_decision_id?: string; cancel_all?: boolean;
};

function refusal(code: string) {
  switch (code) {
    case "pilot_paper_pause_required": return "A current PAPER pause is required. Check for a newer stop or emergency.";
    case "pilot_paper_stop_required": return "Check the latest PAPER stop and permit.";
    case "pilot_cancel_all_required": return "Confirm broker Cancel All first.";
    case "pilot_request_conflict": return "This request conflicts with an earlier one.";
    case "pilot_controls_unavailable": return "Wait for fresh control evidence.";
    default: return "Check the original request.";
  }
}

async function send(service: Service, { action, target }: Prompt, id: string, cancelAll: boolean) {
  const operation = operations[action];
  const path = "/api/desk/pilot/" + (action === "resume" ? "resume-paper" : operation);
  const body = action === "pause" || action === "emergency" ? { service, kind: action, request_id: id }
    : action === "confirm" ? { request_id: target }
    : action === "check" ? { request_id: target, check_id: id }
    : action === "capture" ? { decision_id: id }
    : action === "reconcile" ? { decision_id: id, reset_decision_id: target, cancel_all: cancelAll }
    : { decision_id: id, stop_request_id: target, ...(action === "reset" && { cancel_all: cancelAll }) };
  const unknown = "Outcome unknown. Refresh and check the original request.";
  try {
    const row = await postJson<CommandResult>(path, body);
    if (action === "confirm") return row.request_id === target && pilotTimestamp(row.confirmed_at) ? "Confirmation recorded" : unknown;
    const matches = action === "check" ? row.request_id === target && row.check_id === id : row.request_id === id;
    if (!matches || row.service !== service || row.operation !== operation
        || (operation === "stop" && row.kind !== action)
        || (["resume", "reset"].includes(action) && row.stop_request_id !== target)
        || (action === "reconcile" && row.reset_decision_id !== target)
        || (["reset", "reconcile"].includes(action) && row.cancel_all !== cancelAll)) return unknown;
    if (operation === "stop" && service === "live" && !row.runtime_applied) return "Runtime stop unconfirmed";
    return row.phase === "accepted" && /^[1-9][0-9]*$/.test(row.workflow_run_id ?? "")
      ? "Relay accepted" : unknown;
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 409 || error.status === 400) return `Refused · ${refusal(error.message)} Refresh status.`;
      const rejected = error.payload as CommandResult;
      if (error.status === 502 && rejected?.phase === "rejected"
          && (action === "check" ? rejected.request_id === target && rejected.check_id === id : rejected.request_id === id)) {
        return "Relay refused";
      }
    }
    return unknown;
  }
}

function BreakGlass({ repository }: Pick<CardProps, "repository">) {
  const href = repository ? `https://github.com/${repository}/actions/workflows/pilot-stop.yml`
    : "https://github.com/search?q=path%3A.github%2Fworkflows%2Fpilot-stop.yml&type=code";
  return <a className="mrd-v5pill" href={href} target="_blank" rel="noreferrer">
    {repository ? "Backup stop on GitHub" : "Find the backup stop on GitHub"}
  </a>;
}

const verifyStop = "Stop not confirmed. Verify controls now. Use a NEW stop request if needed or the independent workflow.";
const unavailable = "Cannot confirm stop state — if this is an emergency, run Cancel All in the broker app now";
const states = {
  stop_sent: "Stop sent.",
  draining: "Stop applied, draining. An order already authorized can still reach the broker or fill.",
  stopped: "Stopped.",
  not_confirmed: "Not confirmed, act now. Use the broker app.",
};

function readback(result: StopResult, service: Service) {
  return (service === "paper" || result.permit_disabled ? `Permit disabled ${display(result.permit_disabled)} · ` : "") + `Jobs paused ${display(result.jobs_paused)}`;
}

function StopEvidence({ stop, result, service }: { stop: StopReceipt; result?: StopResult; service: Service }) {
  const { requested_at, confirmed_at, check } = stop;
  const evidence = result?.check;
  return <details className="mrd-pilot-evidence">
    <summary>Stop evidence</summary>
    <div>Requested {requested_at}{confirmed_at && ` · Cancel All confirmed ${confirmed_at}`}
      {check && ` · Zero check requested ${check.requested_at}`}</div>
    {result && <div>Readback {result.at} · {readback(result, service)}</div>}
    {evidence && <div>
      <strong>{!evidence.check_id ? "Automatic samples" : evidence.check_id === check?.request_id ? "Requested samples" : "Other check · historical"}</strong>
      {evidence.samples.map((sample, index) => <div key={index}>Sample {index + 1} · {sample.sampled_at}
        <dl>{sampleFields.map(key => <div key={key}><dt>{key.replaceAll("_", " ")}</dt>
          <dd>{display(sample[key])} · {sample.reasons[key] ?? "no reason"}</dd></div>)}</dl>
      </div>)}
    </div>}
  </details>;
}

function StopHistory({ stop, result, service, nowIso, act, busy, controls, historical }: {
  stop: StopReceipt; result?: StopResult; act: (prompt: Prompt) => void; busy: boolean;
  controls?: Controls; historical: boolean;
} & Pick<CardProps, "service" | "nowIso">) {
  const { requested_at, request_id: target, phase, confirmed_at, check } = stop;
  const emergency = stop.kind === "emergency";
  const evidence = result?.check;
  const ago = agoFrom(nowIso);
  const verified = check?.phase !== "rejected" && pilotZeroConfirmed(evidence, check?.request_id, confirmed_at);
  const pending = emergency && controls?.zero_check_pending && !verified;
  // Only current evidence of a closed emergency can retire an unconfirmed Cancel All. Lost evidence cannot.
  const cancelDue = emergency && !confirmed_at && (!historical || !controls || controls.open_emergency || pending);
  return <div className="mrd-pilot-status">
    <strong>{service.toUpperCase()} · {labels[stop.kind]} · Relay {phase === "rejected" ? "refused" : phase}
      {historical && " · History"}</strong>
    <div>Requested {ago(requested_at)}</div>
    {result && !historical && (!result.jobs_paused || (service === "paper" && !result.permit_disabled))
      && <div className="mrd-pilot-warn">{readback(result, service)}</div>}
    {cancelDue && <div role="alert" className="mrd-pilot-warn">
      Run Cancel All in the broker app.{" "}
      <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => act({ action: "confirm", target })}>I ran Cancel All</button>
    </div>}
    {confirmed_at && <div>Cancel All confirmed {ago(confirmed_at)}{" "}
      {pending && <button type="button" className="mrd-v5pill" disabled={busy}
        onClick={() => act({ action: "check", target })}>Check zero now</button>}
    </div>}
    {check && <div>Zero check · Relay {check.phase === "rejected" ? "refused" : check.phase} · {ago(check.requested_at)}</div>}
    {verified && <strong>Two post-cancellation samples verified zero.</strong>}
    <StopEvidence stop={stop} result={result} service={service} />
  </div>;
}

function PilotCard({ service, ops, repository, reload, readOnly = false, ...status }: CardProps) {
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
  const observation = pilotObservation(status.record, ops?.latest_request_at, status.nowIso);
  const asOf = summary?.controls?.as_of ?? status.record?.generated_at;
  const pending = observation.pending || !!(last
    && (waiting || !asOf || pilotTimeKey(last.started) > pilotTimeKey(asOf)));
  const available = observation.available && !pending;
  const state = untracked ? (overdue || (last.message && last.message !== "Relay accepted") ? "not_confirmed" : "stop_sent")
    : stopState({ service, ops, ...status }, available);
  const controls = paper && available ? summary?.controls : undefined;
  const target = summary?.stops?.[0]?.request_id;
  const resume = controls?.resume_allowed && target;
  const reset = controls?.reset_allowed && target;
  const reconcile = controls?.reconcile_reset_allowed
    && ops?.decisions?.find(row => row.operation === "reset-paper" && row.phase !== "rejected");
  // The independent stop stays in sight while this console cannot prove the state.
  const urgent = !ops || !summary || state === "not_confirmed";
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

  return (
    <section className="mrd-v5card mrd-pilot" aria-label={`Pilot ${label}`}>
      <h3>{paper ? "Practice" : "Real money"} <span>{label}</span></h3>
      <div className="mrd-v5ap-acts mrd-pilot-main">
        <button type="button" className="mrd-v5pill" disabled={readOnly} onClick={() => stop("pause")}>Pause</button>
        <button type="button" className="mrd-v5pill mrd-v5act-stop" disabled={readOnly} onClick={() => stop("emergency")}>Emergency stop</button>
      </div>
      <div className="mrd-v5ap-acts mrd-pilot-more">
        {urgent && <BreakGlass repository={repository} />}
        {resume && <button type="button" className="mrd-v5pill mrd-pilot-step mrd-v5act-resume" disabled={busy} onClick={() => setPrompt({ action: "resume", target: resume })}>Request resume</button>}
        {reset && <button type="button" className="mrd-v5pill mrd-pilot-step" disabled={busy} onClick={() => setPrompt({ action: "reset", target: reset })}>Reset PAPER</button>}
        {reconcile && <button type="button" className="mrd-v5pill mrd-pilot-step" disabled={busy}
          onClick={() => setPrompt({ action: "reconcile", target: reconcile.request_id })}>Reconcile reset</button>}
      </div>
      {readOnly && <div className="mrd-v5note">Read-only verification · commands disabled</div>}
      {!paper && <div className="mrd-v5note">In an emergency, run Cancel All in the broker app immediately.</div>}
      {state && <div className={state === "not_confirmed" ? "mrd-pilot-warn" : "mrd-pilot-status"}
        role={state === "not_confirmed" ? "alert" : "status"}>
        <strong>{states[state]}</strong>{state === "not_confirmed" && ` ${verifyStop}`}
      </div>}
      {(!ops || !summary) && <div role="alert" className="mrd-pilot-warn">{unavailable}</div>}
      {pending && <div role="alert" className="mrd-pilot-warn">Pending — current state unknown, may be enabled</div>}
      {last && <div role="status" className="mrd-pilot-status">
        {label} · {labels[last.action]} · {last.message ?? "Pending"} · {last.started}
        {untracked && last.action === "emergency" && <strong>Run Cancel All in the broker app</strong>}
      </div>}
      {controls?.open_emergency && <strong className="mrd-pilot-warn">Emergency open. Confirm Cancel All before reset.</strong>}
      {controls?.zero_check_pending && <div className="mrd-pilot-warn">Incident open · Post-cancellation zero unconfirmed.</div>}
      {controls?.open_emergency && !controls.zero_check_pending && <div>No pending zero check reported by QIO.</div>}
      {ops?.stops.map((stop, index) => {
        const result = summary?.stops?.find(item => item.request_id === stop.request_id && item.kind === stop.kind);
        const outside = !result && (summary?.stops?.length === 3 && summary.stops.every(row =>
          pilotTimeKey(row.at) > pilotTimeKey(stop.requested_at)));
        const priorEmergency = !result && stop.confirmed_at && controls && !controls.open_emergency
          && (controls.resume_allowed || controls.awaiting === "registration");
        const historical = !!(index || outside || priorEmergency || (result && !available)
          || (!result && stop.check && controls && !controls.zero_check_pending));
        return <StopHistory key={stop.request_id} stop={stop} service={service} controls={controls}
          nowIso={status.nowIso} busy={busy} act={submit} result={result} historical={historical} />;
      })}
      {ops && !ops.complete && <div className="mrd-v5note">Recent stops only · Older requests omitted</div>}
      {paper && ops?.decisions?.length ? <details className="mrd-pilot-status">
        <summary>Recent decision requests ({ops.decisions.length})</summary>
        {ops.decisions.map(row => <div key={row.request_id}>
          PAPER · {row.operation} · Relay {row.phase === "rejected" ? "refused" : row.phase} · {row.requested_at}
        </div>)}
        {approvalSteps} Check PR expiry (up to 24 hours, or session close for registration).
      </details> : null}
      <PilotStatus {...status} service={service} ops={ops} available={available} pending={pending} />
      <details className="mrd-pilot-evidence mrd-pilot-rare">
        <summary>More actions</summary>
        <div className="mrd-acts">
          {!urgent && <BreakGlass repository={repository} />}
          {paper && <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => setPrompt({ action: "capture" })}>Capture registration</button>}
          <button type="button" className="mrd-v5pill" onClick={reload}>Refresh status</button>
        </div>
      </details>
      {prompt && <ConfirmDialog open title={`${labels[prompt.action]} for ${label}?`} body={instructions[prompt.action]}
        confirmLabel={labels[prompt.action]} cancelLabel="Cancel" onCancel={closePrompt} confirmDisabled={disabled}
        confirmClass={prompt.action === "resume" ? "mrd-v5act-resume" : prompt.action === "capture" ? "mrd-v5solid" : "mrd-v5act-stop"}
        onConfirm={() => !disabled && submit(prompt)}>
        {prompt.action === "reconcile" && reconcile && <p>Original PAPER reset · {reconcile.requested_at}</p>}
        {attest && <p><label>
          <input type="checkbox" required={emergencyReset} checked={cancelAll} onChange={event => setCancelAll(event.target.checked)} />
          {" "}I ran Cancel All in the broker app.{!emergencyReset && " (Only for an emergency in this run.)"}
        </label></p>}
      </ConfirmDialog>}
    </section>
  );
}

type PilotCardsProps = Pick<StatusProps, "nowIso" | "session"> & {
  refreshToken: number; readOnly?: boolean; onStopOpen?: (open: boolean) => void; onFreshness?: (reads: readonly FreshnessChipState[]) => void;
};

export function PilotCards({ nowIso, session, refreshToken, readOnly = false, onStopOpen, onFreshness }: PilotCardsProps) {
  const { read, reload } = usePilotStatus(refreshToken);
  const cards = (["paper", "live"] as const).map(service => ({
    service, record: read?.services[service], ops: read?.ops?.[service], repository: read?.stop_repository, reload, readOnly, nowIso, session,
  }));
  const reads = cards.map(pilotFreshness);
  const stopOpen = cards.some(stopNeedsOwner);
  useEffect(() => { onStopOpen?.(stopOpen); }, [stopOpen, onStopOpen]);
  const key = JSON.stringify(reads);
  useEffect(() => { onFreshness?.(reads); }, [key, onFreshness]);
  return <div className="mrd-pilots">{cards.map(props => <PilotCard key={props.service} {...props} />)}</div>;
}
