"use client";
import { useState, useTransition } from "react";
import { advanceClock, answerProduct, askOverride, closeCase, decideOverride, runThirtyDayCheck, type ActionResult } from "@/app/cases/[id]/offer/actions";
import { OtpAction } from "@/components/case/StepControls";

function useAction() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<ActionResult>, onOk?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
      else onOk?.();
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

export function PrintButton() {
  return (
    <button type="button" className="no-print" onClick={() => window.print()}>
      Print / Save as PDF
    </button>
  );
}

/** One product's consent: "No" until the customer says Yes and confirms with an OTP. */
export function ProductAnswer({
  caseId,
  decisionId,
  productId,
  productName,
  disabled,
  disabledNote,
}: {
  caseId: string;
  decisionId: string;
  productId: string;
  productName: string;
  disabled: boolean;
  disabledNote: string | null;
}) {
  const a = useAction();
  return (
    <div className="consent-box no-print" role="group" aria-label={`Consent for ${productName}`}>
      <p>
        <strong>Customer&apos;s consent for {productName}:</strong> <span className="answer answer-no">No (the default)</span>
      </p>
      {disabledNote ? <p className="muted small">{disabledNote}</p> : null}
      <div className="actions">
        <OtpAction
          sendLabel={`Customer says Yes: send OTP`}
          sentTo="the mobile registered with the bank (+91 ••••• ••417, simulated)"
          verifyLabel={`Verify OTP and record Yes for ${productName}`}
          disabled={disabled}
          onVerify={(otp) => answerProduct({ caseId, decisionId, productId, answer: "yes", otp })}
        />
        <button type="button" disabled={disabled || a.pending} onClick={() => a.run(() => answerProduct({ caseId, decisionId, productId, answer: "no" }))}>
          {a.pending ? "Recording…" : "Record No"}
        </button>
      </div>
      <ErrorLine error={a.error} />
    </div>
  );
}

type Pick = { id: string; name: string; amount: string; kind: "choose_product" | "raise_risk" };

/** RM override: a reason code and a note, always. Risk-raising ones go to a credit officer. */
export function OverrideForm({
  caseId,
  decisionId,
  picks,
  reasons,
  disabled,
}: {
  caseId: string;
  decisionId: string;
  picks: Pick[];
  reasons: [string, string][];
  disabled: boolean;
}) {
  const [product, setProduct] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const a = useAction();
  const pick = picks.find((p) => p.id === product);
  return (
    <form
      className="override-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pick) return;
        a.run(
          () => askOverride({ caseId, decisionId, kind: pick.kind, productId: pick.id, reason, note }),
          () => {
            setProduct("");
            setReason("");
            setNote("");
          },
        );
      }}
    >
      <label className="field">
        <span>Offer instead</span>
        <select value={product} onChange={(e) => setProduct(e.target.value)} disabled={disabled} required>
          <option value="">Choose a product…</option>
          {picks.some((p) => p.kind === "choose_product") ? (
            <optgroup label="Passed every gate (takes effect at once)">
              {picks
                .filter((p) => p.kind === "choose_product")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.amount}
                  </option>
                ))}
            </optgroup>
          ) : null}
          {picks.some((p) => p.kind === "raise_risk") ? (
            <optgroup label="Referred by the engine (raises risk: a credit officer must approve)">
              {picks
                .filter((p) => p.kind === "raise_risk")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.amount}
                  </option>
                ))}
            </optgroup>
          ) : null}
        </select>
      </label>
      <label className="field">
        <span>Reason code</span>
        <select value={reason} onChange={(e) => setReason(e.target.value)} disabled={disabled} required>
          <option value="">Choose a reason…</option>
          {reasons.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Note (at least 10 characters; kept on the case, only its hash goes on the audit chain)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} disabled={disabled} required />
      </label>
      {pick?.kind === "raise_risk" ? <p className="muted small">This raises risk, so it waits for a credit officer&apos;s approval.</p> : null}
      <button type="submit" disabled={disabled || a.pending || !pick || !reason || note.trim().length < 10}>
        {a.pending ? "Saving…" : pick?.kind === "raise_risk" ? "Send for approval" : "Apply override"}
      </button>
      <ErrorLine error={a.error} />
    </form>
  );
}

/** A credit officer approves or rejects an override that raises risk. */
export function OverrideReview({ caseId, overrideId, canAct }: { caseId: string; overrideId: string; canAct: boolean }) {
  const [note, setNote] = useState("");
  const a = useAction();
  const go = (approve: boolean) => a.run(() => decideOverride({ caseId, overrideId, approve, note }), () => setNote(""));
  return (
    <div className="override-review">
      <label className="field">
        <span>Credit officer&apos;s note</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} disabled={!canAct} />
      </label>
      <div className="actions">
        <button type="button" disabled={!canAct || a.pending || note.trim().length < 3} onClick={() => go(true)}>
          Approve
        </button>
        <button type="button" disabled={!canAct || a.pending || note.trim().length < 3} onClick={() => go(false)}>
          Reject
        </button>
      </div>
      <ErrorLine error={a.error} />
    </div>
  );
}

export function CloseCaseButton({ caseId, disabled }: { caseId: string; disabled: boolean }) {
  const a = useAction();
  return (
    <>
      <button type="button" disabled={disabled || a.pending} onClick={() => a.run(() => closeCase(caseId))}>
        {a.pending ? "Closing…" : "Close the case (audit record becomes final)"}
      </button>
      <ErrorLine error={a.error} />
    </>
  );
}

export function AdvanceClockButton({ caseId }: { caseId: string }) {
  const a = useAction();
  return (
    <>
      <button type="button" disabled={a.pending} onClick={() => a.run(() => advanceClock(caseId, 30))}>
        {a.pending ? "Advancing…" : "Advance the demo clock 30 days"}
      </button>
      <ErrorLine error={a.error} />
    </>
  );
}

/** The independent 30-day call (compliance): did the customer understand what they bought? */
export function ThirtyDayCheckForm({ caseId, checkId, canAct }: { caseId: string; checkId: string; canAct: boolean }) {
  const [understood, setUnderstood] = useState<"" | "yes" | "no">("");
  const [note, setNote] = useState("");
  const a = useAction();
  return (
    <form
      className="check-form"
      onSubmit={(e) => {
        e.preventDefault();
        a.run(() => runThirtyDayCheck({ caseId, checkId, understood: understood === "yes", note }));
      }}
    >
      <fieldset disabled={!canAct}>
        <legend>Did the customer understand what they bought?</legend>
        <label>
          <input type="radio" name={`u-${checkId}`} value="yes" checked={understood === "yes"} onChange={() => setUnderstood("yes")} /> Yes
        </label>{" "}
        <label>
          <input type="radio" name={`u-${checkId}`} value="no" checked={understood === "no"} onChange={() => setUnderstood("no")} /> No
        </label>
      </fieldset>
      <label className="field">
        <span>Note from the call (optional)</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} disabled={!canAct} />
      </label>
      <button type="submit" disabled={!canAct || a.pending || understood === ""}>
        {a.pending ? "Recording…" : "Record the 30-day check"}
      </button>
      <ErrorLine error={a.error} />
    </form>
  );
}
