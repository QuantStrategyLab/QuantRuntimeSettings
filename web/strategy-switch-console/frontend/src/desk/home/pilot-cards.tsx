import { useState } from "react";
import { HttpError, postJson } from "../../api/client";
import { ConfirmDialog } from "./Drawer";
import { PilotStatus, usePilotStatus, type Service, type StatusProps } from "./pilot-status";

type Action = "pause" | "emergency" | "resume" | "reset" | "capture";
type Receipt = {
  request_id: string;
  operation: "stop" | "open-resume" | "reset-paper" | "register-capture";
  stop_request_id?: string | null;
  cancel_all?: boolean;
  service: Service;
  kind: "pause" | "emergency";
  phase: "reserved" | "accepted" | "unknown" | "rejected";
  workflow_run_id: string | null;
};

const labels = {
  pause: "Pause", emergency: "Emergency stop", resume: "Request resume",
  reset: "Reset PAPER", capture: "Capture registration",
};
const instructions = {
  pause: "Request a pause. Check the workflow result before assuming the service has stopped.",
  emergency: "Run Cancel All in the broker app now. This stop does not cancel open orders.",
  resume: "A decision PR will arrive in Telegram for approval in the GitHub app. This request alone cannot resume PAPER.",
  reset: "Acceptance restarts. Old run data stays. For an emergency confirm you ran Cancel All in the broker app.",
  capture: "A Telegram card with the candidate summary and a decision PR will follow. Approve the PR in the GitHub app during the same market session.",
};

const operations = {
  pause: "stop", emergency: "stop", resume: "open-resume", reset: "reset-paper", capture: "register-capture",
} as const;

async function send(service: Service, action: Action, id: string, stop: Receipt | undefined, cancelAll: boolean): Promise<Receipt | null> {
  try {
    let receipt: Receipt;
    let kind: Receipt["kind"] = "pause";
    if (action === "capture") {
      receipt = await postJson<Receipt>("/api/desk/pilot/register-capture", { decision_id: id });
    } else if (action === "reset") {
      if (!stop) return null;
      kind = stop.kind;
      receipt = await postJson<Receipt>("/api/desk/pilot/reset-paper", {
        stop_request_id: stop.request_id, cancel_all: cancelAll, decision_id: id,
      });
      if (receipt.stop_request_id !== stop.request_id || receipt.cancel_all !== cancelAll) return null;
    } else if (action === "resume") {
      receipt = await postJson<Receipt>("/api/desk/pilot/resume-paper", { stop_request_id: stop?.request_id, decision_id: id });
    } else {
      kind = action;
      receipt = await postJson<Receipt>("/api/desk/pilot/stop", { service, kind, request_id: id });
    }
    if (receipt.request_id !== id || receipt.service !== service || receipt.operation !== operations[action]
        || receipt.kind !== kind) return null;
    if (receipt.phase === "accepted" && !/^[1-9][0-9]*$/.test(receipt.workflow_run_id ?? "")) return null;
    return receipt;
  } catch (error) {
    if (error instanceof HttpError && error.status === 502) {
      const receipt = error.payload as Receipt;
      if (receipt?.request_id === id && receipt.phase === "rejected") return receipt;
    }
    return null;
  }
}

type Attempt = { action: Action; id: string; receipt?: Receipt | null };

function PilotCard({ service, ...status }: { service: Service } & StatusProps) {
  const [prompt, setPrompt] = useState<Action | null>(null);
  const [cancelAll, setCancelAll] = useState(false);
  const [last, setLast] = useState<Attempt | null>(null);
  const receipt = last?.receipt;
  const stop = service === "paper" && receipt?.operation === "stop" && receipt.phase === "accepted" ? receipt : undefined;
  const emergency = stop?.kind === "emergency";
  const label = service.toUpperCase();

  function closePrompt() {
    setPrompt(null);
    setCancelAll(false);
  }

  async function confirm() {
    if (!prompt || (prompt === "resume" && stop?.kind !== "pause")
        || (prompt === "reset" && (!stop || (emergency && !cancelAll)))) return;
    closePrompt();
    const id = crypto.randomUUID();
    setLast({ action: prompt, id });
    const result = await send(service, prompt, id, stop, cancelAll);
    // An emergency stop can overtake a pending pause or decision.
    setLast(current => current?.id === id ? { ...current, receipt: result } : current);
  }

  return (
    <section className="mrd-v5card mrd-pilot" aria-label={`Pilot ${label}`}>
      <h2>Pilot <span className="mrd-v5tag">{label}</span></h2>
      <div className="mrd-v5ap-acts">
        <button type="button" className="mrd-v5pill" onClick={() => setPrompt("pause")}>Pause</button>
        <button type="button" className="mrd-v5pill mrd-v5act-stop" onClick={() => setPrompt("emergency")}>Emergency stop</button>
        {stop?.kind === "pause" && <button type="button" className="mrd-v5pill mrd-v5act-resume" onClick={() => setPrompt("resume")}>Request resume</button>}
        {stop && <button type="button" className="mrd-v5pill" onClick={() => setPrompt("reset")}>Reset PAPER</button>}
        {service === "paper" && <button type="button" className="mrd-v5pill" disabled={last !== null && receipt === undefined}
          onClick={() => setPrompt("capture")}>Capture registration</button>}
      </div>
      {last && <p role="status" className="mrd-v5note">
        {labels[last.action]} · Relay {receipt?.phase ?? (receipt === null ? "unconfirmed" : "pending")}
        {receipt?.workflow_run_id && ` · Run ${receipt.workflow_run_id}`}
      </p>}
      <PilotStatus {...status} />
      {prompt && <ConfirmDialog open title={prompt === "reset" ? "Reset PAPER?" : `${labels[prompt]} for ${label}?`} body={instructions[prompt]}
        confirmLabel={labels[prompt]} cancelLabel="Cancel" onCancel={closePrompt}
        confirmDisabled={prompt === "reset" && emergency && !cancelAll}
        confirmClass={prompt === "resume" ? "mrd-v5act-resume" : prompt === "capture" ? "mrd-v5solid" : "mrd-v5act-stop"} onConfirm={confirm}>
        {prompt === "reset" && <p><label>
          <input type="checkbox" required={emergency} checked={cancelAll} onChange={event => setCancelAll(event.target.checked)} />
          {" "}I ran Cancel All in the broker app.{!emergency && " (Only for an emergency in this run.)"}
        </label></p>}
      </ConfirmDialog>}
    </section>
  );
}

type PilotCardsProps = Pick<StatusProps, "nowIso" | "session"> & { refreshToken: number };

export function PilotCards({ nowIso, session, refreshToken }: PilotCardsProps) {
  const services = usePilotStatus(refreshToken);
  return <div className="mrd-pilots">
    <PilotCard service="paper" record={services?.paper} nowIso={nowIso} session={session} />
    <PilotCard service="live" record={services?.live} nowIso={nowIso} session={session} />
  </div>;
}
