import { useEffect, useState } from "react";
import { pilotTimestamp, pilotZeroConfirmed } from "../../../../contracts/pilot-status.js";
import { HttpError, postJson } from "../../api/client";
import type { FreshnessChipState } from "../components/stateModel.ts";
import { ConfirmDialog } from "./Drawer";
import {
  approvalSteps, display, pilotFreshness, PilotStatus, sampleFields, usePilotStatus,
  type CardProps, type Receipt, type Service, type StatusProps, type StopReceipt, type StopResult,
} from "./pilot-status";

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
  reconcile: `Verify the original unknown reset UUID. This requests a record review only. ${decision}`,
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
  service: Service; confirmed_at?: string; check_id?: string; stop_request_id?: string;
  reset_decision_id?: string; cancel_all?: boolean;
};

function refusal(code: string) {
  switch (code) {
    case "pilot_paper_pause_required": return "A current PAPER pause is required. Check for a newer stop or emergency.";
    case "pilot_paper_stop_required": return "Check the latest PAPER stop and permit.";
    case "pilot_cancel_all_required": return "Confirm broker Cancel All first.";
    case "pilot_request_conflict": return "This UUID belongs to another request.";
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
    return row.phase === "accepted" && /^[1-9][0-9]*$/.test(row.workflow_run_id ?? "")
      ? `Relay accepted · Run ${row.workflow_run_id}` : unknown;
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
  return <div role="alert" className="mrd-pilot-warn">
    Stop not confirmed. Verify controls now. Retry with a NEW stop request or use the independent workflow.{" "}
    {repository ? <a href={`https://github.com/${repository}/actions/workflows/pilot-stop.yml`} target="_blank" rel="noreferrer">
      Run pilot-stop.yml on GitHub
    </a> : "Open pilot-stop.yml in the operations repository on GitHub."}
  </div>;
}

function StopHistory({ stop, result, service, nowIso, repository, act, busy }: {
  stop: StopReceipt; result?: StopResult; act: (prompt: Prompt) => void; busy: boolean;
} & Pick<CardProps, "service" | "nowIso" | "repository">) {
  const { requested_at, request_id: target, phase, confirmed_at, check } = stop;
  const emergency = stop.kind === "emergency";
  const timedOut = Date.parse(nowIso) - Date.parse(requested_at) >= 180_000;
  const warn = result ? result.result !== "stopped" : phase === "rejected" || timedOut;
  const state = result ? result.result === "stopped" ? "stopped" : "unconfirmed"
    : phase === "rejected" ? "not delivered" : timedOut ? "unconfirmed" : "running or awaiting delivery";
  const evidence = result?.check;
  const verified = check?.phase !== "rejected" && pilotZeroConfirmed(evidence, check?.request_id, confirmed_at);
  return <div className="mrd-pilot-status">
    <div><strong>{labels[stop.kind]} · Relay {phase === "rejected" ? "refused" : phase}{stop.workflow_run_id && ` · Run ${stop.workflow_run_id}`} · QIO {state}</strong>
      <div>{requested_at} · {target}</div>
    </div>
    {warn && <BreakGlass repository={repository} />}
    {result && <div>Readback {result.at} · {service === "paper" && `Permit disabled ${display(result.permit_disabled)} · Generation ${display(result.permit_generation)} · `}
      Jobs paused {display(result.jobs_paused)}</div>}
    {emergency && (!confirmed_at ? <div role="alert" className="mrd-pilot-warn">
      Run Cancel All in the broker app.{" "}
      <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => act({ action: "confirm", target })}>I ran Cancel All</button>
    </div> : <div>Cancel All confirmed {confirmed_at}{" "}
      {service === "paper" && <button type="button" className="mrd-v5pill" disabled={busy}
        onClick={() => act({ action: "check", target })}>Check zero now</button>}
    </div>)}
    {check && <div>Zero check · Relay {check.phase === "rejected" ? "refused" : check.phase} · {check.request_id}</div>}
    {emergency && service === "paper" && <strong className={verified ? undefined : "mrd-pilot-warn"}>
      {verified ? "Two post-cancellation samples verified zero." : "Incident open · Post-cancellation zero unconfirmed."}
    </strong>}
    {evidence && <div>
      <strong>{!evidence.check_id ? "Automatic samples" : evidence.check_id === check?.request_id ? "Requested samples" : "Other check · historical"}</strong>
      {evidence.samples.map((sample, index) => <div key={index}>Sample {index + 1} · {sample.sampled_at}
        <dl>{sampleFields.map(key => <div key={key}><dt>{key.replaceAll("_", " ")}</dt>
          <dd>{display(sample[key])} · {sample.reasons[key] ?? "no reason"}</dd></div>)}</dl>
      </div>)}
    </div>}
  </div>;
}

function PilotCard({ service, ops, repository, reload, ...status }: CardProps) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [cancelAll, setCancelAll] = useState(false);
  const [last, setLast] = useState<Attempt | null>(null);
  const busy = !!last && !last.message;
  const untracked = last && (last.action === "emergency" || last.action === "pause")
    && !ops?.stops.some(row => row.request_id === last.id);
  const overdue = last && Date.parse(status.nowIso) - Date.parse(last.started) >= 180_000;
  const paper = service === "paper";
  const label = service.toUpperCase();
  const summary = status.record?.status;
  const controls = paper ? ops?.controls : undefined;
  const emergency = paper && (controls?.latched || summary?.run.awaiting === "reset");
  const resume = !emergency && controls?.resume_id;
  const reset = controls?.reset_id;
  const attest = prompt?.action === "reset" || prompt?.action === "reconcile";
  const emergencyReset = emergency || (prompt?.action === "reconcile"
    && ops?.decisions?.some(row => row.request_id === prompt.target && row.kind === "emergency"));
  const disabled = !!(attest && emergencyReset && !cancelAll)
    || (prompt?.action === "resume" && prompt.target !== resume)
    || (prompt?.action === "reset" && prompt.target !== reset);

  function closePrompt() {
    setPrompt(null);
    setCancelAll(false);
  }

  async function submit(next: Prompt) {
    const id = next.action === "confirm" ? next.target! : crypto.randomUUID();
    setLast({ action: next.action, id, started: status.nowIso });
    closePrompt();
    const message = await send(service, next, id, cancelAll);
    // An emergency stop can overtake a pending pause or decision.
    setLast(current => current?.id === id ? { ...current, message } : current);
    reload();
  }

  return (
    <section className="mrd-v5card mrd-pilot" aria-label={`Pilot ${label}`}>
      <h2>Pilot <span className="mrd-v5tag">{label}</span></h2>
      <div className="mrd-v5ap-acts">
        <button type="button" className="mrd-v5pill" onClick={() => setPrompt({ action: "pause" })}>Pause</button>
        <button type="button" className="mrd-v5pill mrd-v5act-stop" onClick={() => setPrompt({ action: "emergency" })}>Emergency stop</button>
        {resume && <button type="button" className="mrd-v5pill mrd-v5act-resume" disabled={busy} onClick={() => setPrompt({ action: "resume", target: resume })}>Request resume</button>}
        {reset && <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => setPrompt({ action: "reset", target: reset })}>Reset PAPER</button>}
        {paper && <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => setPrompt({ action: "capture" })}>Capture registration</button>}
        <button type="button" className="mrd-v5pill" onClick={reload}>Refresh status</button>
      </div>
      {last && <div role="status" className="mrd-pilot-status">
        {labels[last.action]} · {last.message ?? "Pending"} · {last.id}
        {untracked && last.action === "emergency" && <strong>Run Cancel All in the broker app</strong>}
        {untracked && (overdue || (last.message && !last.message.startsWith("Relay accepted"))) && <BreakGlass repository={repository} />}
      </div>}
      {status.record !== undefined && !ops && <p className="mrd-v5note">Stop receipts unavailable. Verify controls independently.</p>}
      {emergency && <strong className="mrd-v5note">Emergency latch · Awaiting reset. Confirm Cancel All before reset.</strong>}
      {ops?.stops.map(stop => <StopHistory key={stop.request_id} stop={stop} service={service} repository={repository}
        nowIso={status.nowIso} busy={busy} act={submit}
        result={summary?.stops?.find(item => item.request_id === stop.request_id && item.kind === stop.kind)} />)}
      {ops && !ops.complete && <div className="mrd-v5note">Recent stops only · Older requests omitted</div>}
      {paper && ops?.decisions?.length ? <details className="mrd-pilot-status">
        <summary>Recent decision requests ({ops.decisions.length})</summary>
        {ops.decisions.map(row => <div key={row.request_id}>{row.operation} · Relay {row.phase === "rejected" ? "refused" : row.phase} · {row.requested_at} · {row.request_id}
          {row.operation === "reset-paper" && row.phase !== "rejected" && (row.phase === "unknown" || summary?.decisions.some(item =>
            item.action === "reset-paper" && item.result === "unknown")) &&
            <button type="button" className="mrd-v5pill" disabled={busy} onClick={() => setPrompt({ action: "reconcile", target: row.request_id })}>Reconcile reset</button>}
        </div>)}
        {approvalSteps} Check PR expiry (up to 24 hours, or session close for registration).
      </details> : null}
      <PilotStatus {...status} />
      {prompt && <ConfirmDialog open title={`${labels[prompt.action]} for ${label}?`} body={instructions[prompt.action]}
        confirmLabel={labels[prompt.action]} cancelLabel="Cancel" onCancel={closePrompt} confirmDisabled={disabled}
        confirmClass={prompt.action === "resume" ? "mrd-v5act-resume" : prompt.action === "capture" ? "mrd-v5solid" : "mrd-v5act-stop"}
        onConfirm={() => !disabled && submit(prompt)}>
        {prompt.target && <p className="mrd-pilot-status">{prompt.target}</p>}
        {attest && <p><label>
          <input type="checkbox" required={emergencyReset} checked={cancelAll} onChange={event => setCancelAll(event.target.checked)} />
          {" "}I ran Cancel All in the broker app.{!emergencyReset && " (Only for an emergency in this run.)"}
        </label></p>}
      </ConfirmDialog>}
    </section>
  );
}

type PilotCardsProps = Pick<StatusProps, "nowIso" | "session"> & {
  refreshToken: number; onFreshness?: (reads: readonly FreshnessChipState[]) => void;
};

export function PilotCards({ nowIso, session, refreshToken, onFreshness }: PilotCardsProps) {
  const { read, reload } = usePilotStatus(refreshToken);
  const cards = (["paper", "live"] as const).map(service => ({
    service, record: read?.services[service], ops: read?.ops?.[service], repository: read?.stop_repository, reload, nowIso, session,
  }));
  const reads = cards.map(pilotFreshness);
  const key = JSON.stringify(reads);
  useEffect(() => { onFreshness?.(reads); }, [key, onFreshness]);
  return <div className="mrd-pilots">{cards.map(props => <PilotCard key={props.service} {...props} />)}</div>;
}
