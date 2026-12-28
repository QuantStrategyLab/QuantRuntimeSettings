import { useEffect, useState } from "react";
import { ConfirmDialog, Drawer } from "./Drawer";
import { tierById, type RiskTierId } from "./model.ts";

/** The two steps before a loss preference is saved: review with an acknowledgement, then a final confirmation. */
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
      <Drawer open={open} title={toTier ? `Save ${toTier.en} preference` : "Risk level"}
        subtitle={`${targetName} · Account preference`} onClose={onClose}
        footer={<><button type="button" className="mrd-v5pill" onClick={onClose}>Cancel</button><button type="button" className="mrd-v5pill mrd-v5solid" disabled={!checked || busy || blockedReason !== null} onClick={() => setConfirm(true)}>Next</button></>}>
        <p className="mrd-v5steps"><span className="mrd-v5step-on"><i>1</i>Review</span><span><i>2</i>Confirm</span></p>
        <table className="mrd-v5diff"><thead><tr><th /><th>Now</th><th>After</th></tr></thead>
          <tbody>
            <tr><td>Risk level</td><td className="mrd-v5was">{fromTier ? fromTier.en : "—"}</td><td className="mrd-v5now">{toTier ? toTier.en : "—"}</td></tr>
            <tr><td>Drawdown budget</td><td className="mrd-v5was">{fromTier?.budget ?? "—"}</td><td className="mrd-v5now">{toTier?.budget ?? "—"}</td></tr>
          </tbody></table>
        <label className="mrd-v5check"><input type="checkbox" checked={checked} disabled={blockedReason !== null} onChange={event => setChecked(event.target.checked)} /><span>I understand this saves a preference. The signed trading tier stays in effect.</span></label>
        {blockedReason ? <p className="mrd-v5note" role="status" data-blocked="true">{blockedReason}</p> : null}
        {error ? <p className="mrd-v5blk" role="alert">{error}</p> : null}
        {busy ? <p className="mrd-v5note" role="status">Saving…</p> : null}
      </Drawer>
      <ConfirmDialog open={confirm} title={toTier ? `Save ${toTier.en} preference?` : ""}
        body={`Save ${toTier?.en ?? "the new level"} (${toTier?.budget ?? "—"} comparison budget) for ${targetName}? This does not change trading weights or place orders.`}
        confirmLabel="Confirm change" confirmClass="mrd-v5act-tier" cancelLabel="Back"
        onConfirm={() => { setConfirm(false); onConfirm(); }} onCancel={() => setConfirm(false)} confirmDisabled={!checked || busy || blockedReason !== null} />
    </>
  );
}
