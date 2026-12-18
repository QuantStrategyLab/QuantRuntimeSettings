import { useState } from "react";
import { HttpError, postJson } from "../../api/client";
import { ConfirmDialog } from "./Drawer";

type Service = "paper" | "live";
type Action = "pause" | "emergency" | "resume";
type Receipt = {
  request_id: string;
  operation: "stop" | "open-resume";
  service: Service;
  kind: "pause" | "emergency";
  phase: "reserved" | "accepted" | "unknown" | "rejected";
  workflow_run_id: string | null;
};

const labels = { pause: "Pause", emergency: "Emergency stop", resume: "Request resume" };
const instructions = {
  pause: "Request a pause. Check the workflow result before assuming the service has stopped.",
  emergency: "Run Cancel All in the broker app now. This stop does not cancel open orders.",
  resume: "A decision PR will arrive in Telegram for approval in the GitHub app. This request alone cannot resume PAPER.",
};

async function send(service: Service, action: Action, id: string, pauseId?: string): Promise<Receipt | null> {
  try {
    const receipt = action === "resume"
      ? await postJson<Receipt>("/api/desk/pilot/resume-paper", { stop_request_id: pauseId, decision_id: id })
      : await postJson<Receipt>("/api/desk/pilot/stop", { service, kind: action, request_id: id });
    if (receipt.request_id !== id || receipt.service !== service
        || receipt.operation !== (action === "resume" ? "open-resume" : "stop")
        || receipt.kind !== (action === "resume" ? "pause" : action)) return null;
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

function PilotCard({ service }: { service: Service }) {
  const [prompt, setPrompt] = useState<Action | null>(null);
  const [last, setLast] = useState<Attempt | null>(null);
  const receipt = last?.receipt;
  const pauseId = service === "paper" && last?.action === "pause" && receipt?.phase === "accepted"
    ? receipt.request_id : undefined;
  const label = service.toUpperCase();

  async function confirm() {
    if (!prompt || (prompt === "resume" && !pauseId)) return;
    setPrompt(null);
    const id = crypto.randomUUID();
    setLast({ action: prompt, id });
    const result = await send(service, prompt, id, pauseId);
    // An emergency stop can overtake a pending pause or decision.
    setLast(current => current?.id === id ? { ...current, receipt: result } : current);
  }

  return (
    <section className="mrd-v5card mrd-pilot" aria-label={`Pilot ${label}`}>
      <h2>Pilot <span className="mrd-v5tag">{label}</span></h2>
      <div className="mrd-v5ap-acts">
        <button type="button" className="mrd-v5pill" onClick={() => setPrompt("pause")}>Pause</button>
        <button type="button" className="mrd-v5pill mrd-v5act-stop" onClick={() => setPrompt("emergency")}>Emergency stop</button>
        {pauseId && <button type="button" className="mrd-v5pill mrd-v5act-resume" onClick={() => setPrompt("resume")}>Request resume</button>}
      </div>
      {last && <p role="status" className="mrd-v5note">
        {labels[last.action]} · Relay {receipt?.phase ?? (receipt === null ? "unconfirmed" : "pending")}
        {receipt?.workflow_run_id && ` · Run ${receipt.workflow_run_id}`}
      </p>}
      {prompt && <ConfirmDialog open title={`${labels[prompt]} for ${label}?`} body={instructions[prompt]}
        confirmLabel={labels[prompt]} cancelLabel="Cancel" onCancel={() => setPrompt(null)}
        confirmClass={prompt === "resume" ? "mrd-v5act-resume" : "mrd-v5act-stop"} onConfirm={confirm} />}
    </section>
  );
}

export function PilotCards() {
  return <div className="mrd-pilots"><PilotCard service="paper" /><PilotCard service="live" /></div>;
}
