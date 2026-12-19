"use client";
import { useState, useTransition } from "react";
import {
  computeInsights,
  fetchData,
  giveConsent,
  lockDraft,
  tryFetchNow,
  verifyKyc,
  withdrawConsent,
  type ActionResult,
} from "@/app/cases/[id]/actions";

function useAction() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<ActionResult>) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
    });
  return { pending, error, run };
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
}

export function LockButton({ caseId, disabled }: { caseId: string; disabled?: boolean }) {
  const a = useAction();
  return (
    <>
      <button type="submit" disabled={disabled || a.pending} onClick={() => a.run(() => lockDraft(caseId))}>
        {a.pending ? "Locking…" : "Lock the need"}
      </button>
      <ErrorLine error={a.error} />
    </>
  );
}

export function FetchButton({ caseId, needLineId, source, disabled }: { caseId: string; needLineId: string; source: string; disabled?: boolean }) {
  const a = useAction();
  return (
    <>
      <button type="submit" disabled={disabled || a.pending} onClick={() => a.run(() => fetchData(caseId, needLineId, source))}>
        {a.pending ? "Fetching…" : "Fetch data"}
      </button>
      <ErrorLine error={a.error} />
    </>
  );
}

export function ComputeButton({ caseId, needLineId, disabled }: { caseId: string; needLineId: string; disabled?: boolean }) {
  const a = useAction();
  return (
    <>
      <button type="submit" disabled={disabled || a.pending} onClick={() => a.run(() => computeInsights(caseId, needLineId))}>
        {a.pending ? "Computing…" : "Compute insights"}
      </button>
      <ErrorLine error={a.error} />
    </>
  );
}

export function WithdrawButton({ caseId, consentId, disabled }: { caseId: string; consentId: string; disabled?: boolean }) {
  const a = useAction();
  return (
    <>
      <button type="button" disabled={disabled || a.pending} onClick={() => a.run(() => withdrawConsent(caseId, consentId))}>
        {a.pending ? "Withdrawing…" : "Customer withdraws consent"}
      </button>
      <ErrorLine error={a.error} />
    </>
  );
}

/**
 * A simulated OTP: "Send" shows where it went (a masked number registered
 * with the source, never typed by the RM); any 6 digits verify in the demo.
 */
export function OtpAction({
  sendLabel,
  sentTo,
  verifyLabel,
  disabled,
  onVerify,
}: {
  sendLabel: string;
  sentTo: string;
  verifyLabel: string;
  disabled?: boolean;
  onVerify: (otp: string) => Promise<ActionResult>;
}) {
  const [sent, setSent] = useState(false);
  const [otp, setOtp] = useState("");
  const a = useAction();
  if (!sent)
    return (
      <button type="button" disabled={disabled} onClick={() => setSent(true)}>
        {sendLabel}
      </button>
    );
  return (
    <div className="otp">
      <p className="muted">OTP sent to {sentTo} (simulated: the customer reads it out; any 6 digits work in the demo).</p>
      <label className="field otp-field">
        <span>OTP from the customer</span>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={otp}
          onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
        />
      </label>
      <button type="submit" disabled={disabled || a.pending || otp.length !== 6} onClick={() => a.run(() => onVerify(otp))}>
        {a.pending ? "Verifying…" : verifyLabel}
      </button>
      <ErrorLine error={a.error} />
    </div>
  );
}

export function KycOtp({ caseId, disabled }: { caseId: string; disabled?: boolean }) {
  return (
    <OtpAction
      sendLabel="Send Aadhaar OTP (simulated)"
      sentTo="the mobile linked to the customer's Aadhaar"
      verifyLabel="Verify and record KYC"
      disabled={disabled}
      onVerify={(otp) => verifyKyc(caseId, otp)}
    />
  );
}

export function ConsentOtp({ caseId, needLineId, source, sentTo, disabled }: { caseId: string; needLineId: string; source: string; sentTo: string; disabled?: boolean }) {
  return (
    <OtpAction
      sendLabel={`Send consent OTP to ${sentTo}`}
      sentTo={sentTo}
      verifyLabel="Verify OTP and record consent"
      disabled={disabled}
      onVerify={(otp) => giveConsent(caseId, needLineId, source, otp)}
    />
  );
}

/**
 * "Try it": the same fetch with none of this screen's gating. The database
 * refuses it when it is out of order, and records the refusal on the audit
 * chain; the panel shows exactly what came back.
 */
export function TryFetch({ caseId, needLineId, source, label, disabled }: { caseId: string; needLineId: string; source: string; label: string; disabled?: boolean }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<(ActionResult & { fetched?: boolean }) | null>(null);
  return (
    <div className="try-it">
      <button
        type="button"
        className="try-it-button"
        disabled={disabled || pending}
        onClick={() =>
          start(async () => {
            setResult(await tryFetchNow(caseId, needLineId, source));
          })
        }
      >
        {pending ? "Calling the source…" : label}
      </button>
      {result && !result.ok ? (
        <div className="refusal" role="alert">
          <strong>Refused by the database.</strong>
          <code>{result.error}</code>
          <span>The source was never called. The attempt is on the audit chain as order_violation_refused.</span>
        </div>
      ) : null}
      {result?.ok ? (
        <div className="ok-panel" role="status">
          Fetched: the need was locked and an active consent covered this source, so the database allowed it.
        </div>
      ) : null}
    </div>
  );
}
