import { useEffect, useState } from "react";
import { AccessError, HttpError } from "../../api/client";
import { newRequestId } from "../../api/cockpit";
import type { CredentialRotationEnvelope, CredentialRotationStepUpMethod } from "../../api/contracts";
import {
  cancelCredentialRotation,
  finalizeCredentialRotation,
  loadCredentialRotation,
  stageCredentialRotation,
} from "../../api/endpoints";

function defaultExpiryIso(): string {
  const d = new Date(Date.now() + 365 * 86400 * 1000);
  return `${d.toISOString().slice(0, 10)}T00:00:00Z`;
}

function errorMessage(err: unknown): string {
  if (err instanceof AccessError) {
    if (err.code === "step_up_invalid") return "Invalid step-up code.";
    if (err.code === "step_up_rate_limited") return "Too many attempts; try later.";
    if (err.code === "rotation_owner_required") return "Owner permission required.";
    return "Access denied or session expired.";
  }
  if (err instanceof HttpError) {
    return `Update failed (${err.message})`;
  }
  return "Outcome unconfirmed; refresh to verify state.";
}

export function NativeCredentialRotation({ onRotated }: {
  onRotated?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [envelope, setEnvelope] = useState<CredentialRotationEnvelope | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newValue, setNewValue] = useState("");
  const [expiresAt, setExpiresAt] = useState(defaultExpiryIso);
  const [method, setMethod] = useState<CredentialRotationStepUpMethod>("totp");
  const [code, setCode] = useState("");
  const [verified, setVerified] = useState(false);

  const reload = async () => {
    setLoading(true);
    setError(null);
    try {
      setEnvelope(await loadCredentialRotation());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const op = envelope?.operation ?? null;
  const actions = envelope?.allowed_actions ?? [];
  const canStage = actions.includes("stage");
  const canFinalize = Boolean(op && op.allowed_actions.includes("finalize"));
  const canCancel = Boolean(op && op.allowed_actions.includes("cancel"));

  const handleStage = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await stageCredentialRotation({
        request_id: newRequestId(),
        new_value: newValue.trim(),
        expires_at: expiresAt.trim(),
        step_up: { method, code: code.trim() },
      });
      setEnvelope(next);
      setNewValue("");
      setCode("");
      setNotice("New token staged. Verify downstream and click Finalize.");
      onRotated?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFinalize = async () => {
    if (!op) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await finalizeCredentialRotation({
        operation_id: op.operation_id,
        request_id: newRequestId(),
        downstream_verified: true,
        step_up: { method, code: code.trim() },
      });
      setEnvelope(next);
      setCode("");
      setVerified(false);
      setNotice("Token rotation finalized.");
      onRotated?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!op) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await cancelCredentialRotation({
        operation_id: op.operation_id,
        request_id: newRequestId(),
        step_up: { method, code: code.trim() },
      });
      setEnvelope(next);
      setCode("");
      setVerified(false);
      setNotice("Staged rotation canceled.");
      onRotated?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <p className="mrd-v5note">Loading rotation state…</p>;
  }

  return (
    <div className="mrd-v5rot" data-native-rotation="ibkr_flex">
      {op ? (
        <p className="mrd-v5note">
          {`Current state: ${op.state}`}
          {op.requested_expires_at ? ` · New expiry ${op.requested_expires_at}` : ""}
        </p>
      ) : null}
      {error ? <p className="mrd-v5note mrd-v5dn" role="alert">{error}</p> : null}
      {notice ? <p className="mrd-v5note mrd-v5ok" role="status">{notice}</p> : null}

      {canStage ? (
        <div className="mrd-v5rot-form">
          <label className="mrd-v5rot-field">
            <span>New Flex token</span>
            <input type="password" autoComplete="off" value={newValue} onChange={e => setNewValue(e.target.value)} disabled={busy} />
          </label>
          <label className="mrd-v5rot-field">
            <span>New expiry (ISO UTC)</span>
            <input type="text" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} disabled={busy} placeholder="2027-12-08T00:00:00Z" />
          </label>
          <div className="mrd-v5rot-row">
            <label className="mrd-v5rot-field">
              <span>Step-up method</span>
              <select value={method} onChange={e => setMethod(e.target.value as CredentialRotationStepUpMethod)} disabled={busy}>
                <option value="totp">TOTP</option>
                <option value="recovery">Recovery code</option>
              </select>
            </label>
            <label className="mrd-v5rot-field">
              <span>Code</span>
              <input type="text" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} disabled={busy} />
            </label>
          </div>
          <div className="mrd-v5rot-acts">
            <button type="button" className="mrd-v5pill mrd-v5solid" disabled={busy || !newValue.trim() || !expiresAt.trim() || !code.trim()} onClick={handleStage}>
              {busy ? "Submitting…" : "Stage new token"}
            </button>
          </div>
        </div>
      ) : null}

      {(canFinalize || canCancel) ? (
        <div className="mrd-v5rot-form">
          {canFinalize ? (
            <label className="mrd-v5check">
              <input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} disabled={busy} />
              <span>I have verified downstream services with the new token.</span>
            </label>
          ) : null}
          <div className="mrd-v5rot-row">
            <label className="mrd-v5rot-field">
              <span>Step-up method</span>
              <select value={method} onChange={e => setMethod(e.target.value as CredentialRotationStepUpMethod)} disabled={busy}>
                <option value="totp">TOTP</option>
                <option value="recovery">Recovery code</option>
              </select>
            </label>
            <label className="mrd-v5rot-field">
              <span>Code</span>
              <input type="text" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} disabled={busy} />
            </label>
          </div>
          <div className="mrd-v5rot-acts">
            {canFinalize ? (
              <button type="button" className="mrd-v5pill mrd-v5solid" disabled={busy || !verified || !code.trim()} onClick={handleFinalize}>
                Finalize
              </button>
            ) : null}
            {canCancel ? (
              <button type="button" className="mrd-v5pill" disabled={busy || !code.trim()} onClick={handleCancel}>
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
