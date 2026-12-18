import { useEffect, useRef, useState } from "react";
import { formatMoney } from "../format.ts";

export interface StoredCashFlow {
  id: string;
  date: string;
  type: "deposit" | "withdrawal";
  amount: number;
  currency: string;
  note?: string;
  fx_conversion?: { to: string; rate: number };
  fx_override_id?: string;
  origin: "auto" | "manual";
  deletable: boolean;
}

export interface CashFlowsReadResult {
  targetId: string;
  flows: StoredCashFlow[];
}

export interface CashFlowEntryInput {
  target_id: string;
  date: string;
  type: "deposit" | "withdrawal";
  amount: number;
  currency: string;
  note?: string;
  fx_conversion?: { to: string; rate: number };
}

function livePairRate(fromCurrency: string, toCurrency: string, usdRates: Readonly<Record<string, string>>): number | null {
  const from = fromCurrency.trim().toUpperCase();
  const to = toCurrency.trim().toUpperCase();
  if (!from || !to || from === to) return null;
  const fromUsd = from === "USD" ? 1 : Number(usdRates[from]);
  const toUsd = to === "USD" ? 1 : Number(usdRates[to]);
  if (!Number.isFinite(fromUsd) || fromUsd <= 0 || !Number.isFinite(toUsd) || toUsd <= 0) return null;
  return Number((fromUsd / toUsd).toFixed(6));
}

function isCrossCurrencyUnpinned(flow: StoredCashFlow, accountCurrency: string): boolean {
  const from = flow.currency.trim().toUpperCase();
  const target = accountCurrency.trim().toUpperCase();
  if (!target || from === target) return false;
  return !(flow.fx_conversion && flow.fx_conversion.to === target && flow.fx_conversion.rate > 0);
}

export function CashFlowsSection({ open, targetId, accountCurrency, hideAmounts, usdRates = {}, onLoadCashFlows, onRecordCashFlow, onDeleteCashFlow }: {
  open: boolean;
  targetId: string;
  accountCurrency: string;
  hideAmounts: boolean;
  usdRates?: Readonly<Record<string, string>>;
  onLoadCashFlows?: (targetId: string) => Promise<CashFlowsReadResult>;
  onRecordCashFlow: (entry: CashFlowEntryInput) => Promise<void>;
  onDeleteCashFlow?: (targetId: string, id: string) => Promise<void>;
}) {
  const [cfOpen, setCfOpen] = useState(false);
  const cfForm = useRef<HTMLDivElement>(null);
  useEffect(() => { if (cfOpen) cfForm.current?.scrollIntoView({ block: "nearest" }); }, [cfOpen]);
  const [cfDate, setCfDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cfType, setCfType] = useState<"deposit" | "withdrawal">("withdrawal");
  const [cfAmount, setCfAmount] = useState("");
  const [cfNote, setCfNote] = useState("");
  const [cfBusy, setCfBusy] = useState(false);
  const [cfMsg, setCfMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [flows, setFlows] = useState<StoredCashFlow[]>([]);
  const [canonicalTargetId, setCanonicalTargetId] = useState(targetId);
  const [flowsState, setFlowsState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [fxEdit, setFxEdit] = useState<{ id: string; rate: string } | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    if (!open) {
      setCfOpen(false);
      setCfMsg(null);
      setCfAmount("");
      setCfNote("");
      setFlows([]);
      setFlowsState("idle");
      return;
    }
    if (!onLoadCashFlows) {
      setFlows([]);
      setCanonicalTargetId(targetId);
      setFlowsState("idle");
      return;
    }
    let active = true;
    setCanonicalTargetId(targetId);
    setFlowsState("loading");
    onLoadCashFlows(targetId)
      .then((res) => {
        if (!active) return;
        setCanonicalTargetId(res?.targetId || targetId);
        setFlows(Array.isArray(res?.flows) ? res.flows : []);
        setFlowsState("ready");
      })
      .catch(() => {
        if (!active) return;
        setFlows([]);
        setFlowsState("error");
      });
    return () => { active = false; };
  }, [open, targetId, reloadSeq, onLoadCashFlows]);

  return (
    <section>
      <div className="mrd-v5setting">
        <span>Cash flow (adjusts curve)</span>
        <button type="button" className="mrd-v5pill" onClick={() => setCfOpen(v => !v)}>
          {cfOpen ? "Close" : "Record flow"}
        </button>
      </div>
      {flowsState === "ready" && flows.length > 0 ? (
        <ul className="mrd-v5list" data-testid="cash-flow-list" style={{ listStyle: "none", padding: 0, margin: "8px 0" }}>
          {flows.map(flow => {
            const unpinnedCross = isCrossCurrencyUnpinned(flow, accountCurrency);
            const liveRate = unpinnedCross ? livePairRate(flow.currency, accountCurrency, usdRates) : null;
            const autoLiveFx = unpinnedCross && flow.origin === "auto" && liveRate !== null;
            const mismatch = unpinnedCross && !autoLiveFx;
            const signed = `${flow.type === "deposit" ? "+" : "−"}${formatMoney(flow.amount, flow.currency, { digits: 2 }) ?? `${flow.amount} ${flow.currency}`}`;
            const editingFx = fxEdit?.id === flow.id;
            const suggestedRate = liveRate !== null ? String(liveRate) : "";
            return (
              <li key={flow.id} className="mrd-v5setting" style={{ flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <span>
                  {flow.date} · {flow.type === "deposit" ? "Deposit" : "Withdrawal"} · {hideAmounts ? "••••" : signed}
                  {" "}
                  <span className="mrd-v5tag">{flow.origin}</span>
                  {flow.fx_conversion ? <> <span className="mrd-v5tag">{`FX ${flow.fx_conversion.rate} → ${flow.fx_conversion.to}`}</span></> : null}
                  {autoLiveFx ? <> <span className="mrd-v5tag">{`Auto FX ${liveRate} → ${accountCurrency}`}</span></> : null}
                  {mismatch ? <> <span className="mrd-v5tag mrd-v5attn">Currency mismatch · not applied</span></> : null}
                  {flow.note ? <> · {flow.note}</> : null}
                </span>
                <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  {unpinnedCross && !editingFx ? (
                    <button
                      type="button"
                      className="mrd-v5pill"
                      onClick={() => {
                        setCfMsg(null);
                        setFxEdit({ id: flow.id, rate: suggestedRate });
                      }}
                    >
                      {autoLiveFx ? "Pin FX rate" : "Set FX rate"}
                    </button>
                  ) : null}
                  {flow.fx_override_id && onDeleteCashFlow ? (
                    <button
                      type="button"
                      className="mrd-v5pill"
                      disabled={deletingId === flow.fx_override_id}
                      onClick={async () => {
                        if (!flow.fx_override_id) return;
                        setDeletingId(flow.fx_override_id);
                        setCfMsg(null);
                        try {
                          await onDeleteCashFlow(canonicalTargetId, flow.fx_override_id);
                          setReloadSeq(n => n + 1);
                        } catch (err) {
                          const msg = err instanceof Error ? err.message : String(err);
                          setCfMsg({ ok: false, text: `Clear FX failed (${msg})` });
                        } finally {
                          setDeletingId(null);
                        }
                      }}
                    >
                      {deletingId === flow.fx_override_id ? "Clearing…" : "Clear FX"}
                    </button>
                  ) : null}
                  {flow.deletable && onDeleteCashFlow ? (
                    <button
                      type="button"
                      className="mrd-v5pill"
                      disabled={deletingId === flow.id}
                      onClick={async () => {
                        setDeletingId(flow.id);
                        setCfMsg(null);
                        try {
                          await onDeleteCashFlow(canonicalTargetId, flow.id);
                          setReloadSeq(n => n + 1);
                        } catch (err) {
                          const msg = err instanceof Error ? err.message : String(err);
                          setCfMsg({ ok: false, text: `Delete failed (${msg})` });
                        } finally {
                          setDeletingId(null);
                        }
                      }}
                    >
                      {deletingId === flow.id ? "Deleting…" : "Delete"}
                    </button>
                  ) : null}
                </span>
                {editingFx ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", width: "100%" }}>
                    <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: "0.85em" }}>
                      <span>{`1 ${flow.currency} =`}</span>
                      <input
                        type="number"
                        min="0.000001"
                        step="0.0001"
                        value={fxEdit.rate}
                        disabled={cfBusy}
                        onChange={e => setFxEdit({ id: flow.id, rate: e.target.value })}
                        placeholder="0.1285"
                        style={{ width: 96 }}
                      />
                      <span>{accountCurrency}</span>
                    </label>
                    <button
                      type="button"
                      className="mrd-v5pill mrd-v5solid"
                      disabled={cfBusy || !(Number(fxEdit.rate) > 0)}
                      onClick={async () => {
                        const rate = Number(fxEdit.rate);
                        if (!Number.isFinite(rate) || rate <= 0) return;
                        setCfBusy(true);
                        setCfMsg(null);
                        try {
                          await onRecordCashFlow({
                            target_id: canonicalTargetId,
                            date: flow.date,
                            type: flow.type,
                            amount: flow.amount,
                            currency: flow.currency,
                            fx_conversion: { to: accountCurrency, rate },
                          });
                          setFxEdit(null);
                          setReloadSeq(n => n + 1);
                          setCfMsg({ ok: true, text: `Saved FX rate (${rate} ${accountCurrency}/${flow.currency}).` });
                        } catch (err) {
                          const msg = err instanceof Error ? err.message : String(err);
                          setCfMsg({ ok: false, text: `Save FX failed (${msg})` });
                        } finally {
                          setCfBusy(false);
                        }
                      }}
                    >
                      {cfBusy ? "Saving…" : "Save FX"}
                    </button>
                    <button type="button" className="mrd-v5pill" disabled={cfBusy} onClick={() => setFxEdit(null)}>
                      Cancel
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {cfMsg && !cfOpen ? <p className={cfMsg.ok ? "mrd-v5note mrd-v5ok" : "mrd-v5note mrd-v5dn"} role="status">{cfMsg.text}</p> : null}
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
              <span>{`Amount (${accountCurrency})`}</span>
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
                if (!Number.isFinite(num) || num <= 0) return;
                setCfBusy(true);
                setCfMsg(null);
                try {
                  await onRecordCashFlow({
                    target_id: targetId,
                    date: cfDate,
                    type: cfType,
                    amount: num,
                    currency: accountCurrency,
                    note: cfNote.trim() || undefined,
                  });
                  setCfAmount("");
                  setCfNote("");
                  setReloadSeq(n => n + 1);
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
  );
}
