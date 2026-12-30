import { useEffect, useState } from "react";
import { ConfirmDialog, Drawer } from "./Drawer";
import { isEarlierRiskTier, lossLimitById, type LossLimitId } from "../../lib/riskTiers.ts";

/** The two steps before a loss preference is saved: review with an acknowledgement, then a final confirmation. */
export function RiskChangeDrawer({ open, targetName, from, to, busy, error, blockedReason = null, onClose, onConfirm }: {
  open: boolean;
  targetName: string;
  from: string | null;
  to: LossLimitId | null;
  busy: boolean;
  error: string | null;
  /** Sample data or an account that may not change its limit: the change cannot be confirmed. */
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
  const saved = lossLimitById(from);
  const now = saved ? `${saved.percent}%` : isEarlierRiskTier(from) ? "Earlier setting" : "—";
  const next = lossLimitById(to);
  const after = next ? `${next.percent}%` : "—";
  return (
    <>
      <Drawer open={open} title={next ? `Save ${after} as the largest loss` : "Largest loss"}
        subtitle={`${targetName}`} onClose={onClose}
        footer={<><button type="button" className="mrd-v5pill" onClick={onClose}>Cancel</button><button type="button" className="mrd-v5pill mrd-v5solid" disabled={!checked || busy || blockedReason !== null} onClick={() => setConfirm(true)}>Next</button></>}>
        <table className="mrd-v5diff"><thead><tr><th /><th>Now</th><th>After</th></tr></thead>
          <tbody>
            <tr><td>Largest loss</td><td>{now}</td><td className="mrd-v5now">{after}</td></tr>
          </tbody></table>
        <label className="mrd-v5check"><input type="checkbox" checked={checked} disabled={blockedReason !== null} onChange={event => setChecked(event.target.checked)} /><span>I understand that a real-money account sends no orders until the new limit is approved.</span></label>
        {blockedReason ? <p className="mrd-v5note" role="status" data-blocked="true">{blockedReason}</p> : null}
        {error ? <p className="mrd-v5blk" role="alert">{error}</p> : null}
        {busy ? <p className="mrd-v5note" role="status">Saving…</p> : null}
      </Drawer>
      <ConfirmDialog open={confirm} title={next ? `Save ${after} as the largest loss?` : ""}
        body={`Save ${after} for ${targetName}? This does not change trading weights or place orders.`}
        confirmLabel="Confirm change" confirmClass="mrd-v5act-tier" cancelLabel="Back"
        onConfirm={() => { setConfirm(false); onConfirm(); }} onCancel={() => setConfirm(false)} confirmDisabled={!checked || busy || blockedReason !== null} />
    </>
  );
}
