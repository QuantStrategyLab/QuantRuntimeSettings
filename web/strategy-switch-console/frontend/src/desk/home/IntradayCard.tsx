// The intraday part of PAPER: its own state, result and pause. It has no emergency stop because its pause closes the position.
import { useEffect, useState, type ReactNode } from "react";
import { formatDecimal } from "../format";
import { ConfirmDialog } from "./Drawer";
import type { IntradayBrief } from "./headlineModel.ts";
import { intradayView, tradingDay, type IntradayPhase } from "./intraday.ts";
import { ACCEPTED, send, type Attempt, type Prompt } from "./pilot-command.ts";
import { display, type StatusProps } from "./pilot-status";
import { agoFrom, Now, sentFrom, Warnings, type Sentence } from "./pilot-summary";

const SENTENCES: Record<Exclude<IntradayPhase, "loading">, Sentence> = {
  absent: { text: "Not reported yet.", tone: "quiet" },
  unread: { text: "Cannot be read right now. It may still be trading.", tone: "warn" },
  unknown: { text: "State unknown. It may still be trading.", tone: "warn" },
  running: { text: "Running normally.", tone: "good" },
  closing: { text: "Closing its position.", tone: "quiet" },
  stopped: { text: "Stopped by itself. It opens no new trades.", tone: "warn" },
  sent: { text: "Pausing, not finished yet. Treat it as possibly on until it is confirmed.", tone: "warn" },
  sent_overnight: { text: "Pause sent. It is confirmed when the next trading session starts.", tone: "warn" },
  pausing: { text: "Pausing, not finished yet. It is closing its position.", tone: "warn" },
  paused: { text: "Paused. It holds no position.", tone: "quiet" },
  unconfirmed: { text: "Pause not confirmed. Act now: check the broker app, then pause again here or use the backup stop on GitHub.", tone: "block" },
};
const SHADOW = "Test mode: it only records and places no orders.";
const labels = { pause: "Pause", resume: "Request resume" };
const titles = { pause: "Pause the intraday part?", resume: "Ask to resume the intraday part?" };
const instructions = {
  pause: "It opens no new trades and closes its own position by itself. The rest of PAPER goes on. Wait until this page says that it is paused.",
  resume: "This does not start it yet. You get an approval card in the GitHub Telegram bot. It starts again only after you approve the card, within 24 hours.",
};

const dayName = (at: string) => new Date(at).toLocaleDateString("en-GB", { month: "short", day: "numeric", timeZone: "America/New_York" });
const number = (value: number | null) => value === null ? null : formatDecimal(value.toFixed(2), 2);
/** The report names no currency, so the page shows none. */
const result = (value: number | null) => {
  const text = number(value);
  return text === null ? "Not reported" : value! >= 0.005 ? `+${text}` : text;
};

export function IntradayCard({ record, ops, nowIso, session, masked, readOnly, reload, backup, onBrief }: StatusProps & {
  masked: boolean; readOnly: boolean; reload: () => void; backup: ReactNode; onBrief?: (brief: IntradayBrief) => void;
}) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [last, setLast] = useState<Attempt | null>(null);
  const view = intradayView({ record, ops, nowIso, session });
  const { report, asked, problem } = view;
  // Until the server lists the pause, this page knows only what it sent.
  const untracked = last?.action === "pause" && !ops?.stops.some(row => row.request_id === last.id);
  const failed = untracked && ((last.message && last.message !== ACCEPTED) || Date.parse(nowIso) - Date.parse(last.started) >= 180_000);
  const phase = untracked ? failed ? "unconfirmed" : "sent" : view.phase;
  const shadow = report?.mode === "shadow";
  const at = untracked ? last.started : ops?.stops[0]?.requested_at ?? null;
  const warned = phase === "running" && problem !== null;
  useEffect(() => { onBrief?.({ phase, shadow, at, warned }); }, [phase, shadow, at, warned]);
  if (phase === "loading") return null;

  const waiting = !!last && !last.message;
  const resume = untracked ? null : view.resume;
  const ago = agoFrom(nowIso);
  const checked = report && (report.sampled_at ?? report.generated_at);
  const today = checked && tradingDay(checked) === tradingDay(nowIso);
  const sentence = warned ? { text: "Running, but something needs a look.", tone: "warn" as const } : SENTENCES[phase];
  const trade = report?.last_trade;

  async function submit(next: Prompt) {
    if (readOnly) return;
    const id = crypto.randomUUID();
    setLast({ action: next.action, id, started: new Date(Math.max(Date.now(), Date.parse(nowIso))).toISOString() });
    setPrompt(null);
    const message = await send("intraday", next, id);
    setLast(current => current?.id === id ? { ...current, message } : current);
    reload();
  }

  const action = prompt?.action === "resume" ? "resume" : "pause";
  return (
    <section className="mrd-pilot mrd-pilot-part" aria-label="Intraday in PAPER">
      <h4>Intraday{shadow && <span>Records only</span>}</h4>
      <Now {...sentence} checked={checked && `Last checked ${ago(checked)}.`} />
      {!["absent", "paused"].includes(phase) && <div className="mrd-pilot-main">
        <button type="button" className="mrd-v5pill" disabled={readOnly || waiting} onClick={() => setPrompt({ action: "pause" })}>Pause</button>
      </div>}
      {shadow && <div className="mrd-pilot-status">{SHADOW}</div>}
      <Warnings texts={problem ? [problem] : []} />
      {last && <div role="status" className="mrd-pilot-status">{labels[last.action === "resume" ? "resume" : "pause"]}: {last.message ?? "Sending…"} ({sentFrom(nowIso, last.started)})</div>}
      {asked && <div role="status" className="mrd-pilot-status">{asked.clear
        ? `Resume requested ${ago(asked.at)}. The approval card waits in the GitHub Telegram bot. Approve it there within 24 hours.`
        : `Resume requested ${ago(asked.at)}, but it is not known whether it arrived. Look for the approval card in the GitHub Telegram bot.`}</div>}
      {report && <dl className="mrd-pilot-facts">
        <div><dt>{today ? "Today" : `On ${dayName(checked!)}`}</dt><dd>{masked ? "••••" : result(report.today)}</dd></div>
        <div><dt>Since start</dt><dd>{masked ? "••••" : result(report.since_start)}</dd></div>
        <div><dt>Last trade</dt><dd>{trade
          ? <>{trade.side === "buy" ? "Bought" : "Sold"} {!masked && `${trade.quantity} `}{trade.symbol} at {number(trade.price)} <small>{ago(trade.at)}</small></>
          : "None reported"}</dd></div>
      </dl>}
      {(phase === "unconfirmed" || resume) && <div className="mrd-pilot-more">
        {phase === "unconfirmed" && backup}
        {resume && <button type="button" className="mrd-v5pill mrd-v5act-resume" disabled={readOnly || waiting}
          onClick={() => setPrompt({ action: "resume", target: resume })}>Request resume</button>}
      </div>}
      {(report || !!ops?.stops.length) && <details className="mrd-pilot-evidence mrd-pilot-status">
        <summary>Details</summary>
        {report && <>
          <div>Mode {report.mode}, State {report.state}, Paused {display(report.paused)}</div>
          <div>Sampled {display(report.sampled_at)}, Generated {report.generated_at}</div>
          <div>Position value: {masked ? "••••" : number(report.position_value) ?? "unknown"}</div>
          <div>Last problem: {report.last_problem ?? "none"}</div>
          {trade && <div>Last trade: {trade.at}</div>}
          <div>It reports on weekdays from 09:19 to 16:10 New York time. An older time outside these hours is normal.</div>
        </>}
        {ops?.stops.map(row => <div key={row.request_id}>{row.kind}, Relay {row.phase === "rejected" ? "refused" : row.phase}, {row.requested_at}</div>)}
        {ops?.decisions?.map(row => <div key={row.request_id}>{row.operation}, Relay {row.phase === "rejected" ? "refused" : row.phase}, {row.requested_at}</div>)}
      </details>}
      {prompt && <ConfirmDialog open title={titles[action]} body={instructions[action]}
        confirmLabel={labels[action]} cancelLabel="Cancel" onCancel={() => setPrompt(null)}
        confirmDisabled={action === "resume" && prompt.target !== resume}
        confirmClass={action === "resume" ? "mrd-v5act-resume" : "mrd-v5act-stop"} onConfirm={() => submit(prompt)} />}
    </section>
  );
}
