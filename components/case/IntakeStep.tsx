"use client";
import { useState, useTransition } from "react";
import { proposeIntake, saveDraft, type FormLine } from "@/app/cases/[id]/actions";
import type { Proposal } from "@/lib/server/intake-ai";
import { describeProblem, verbatimProblem, VERBATIM_MAX } from "@/lib/intake-guard";
import { EMPTY_LINE, lineGaps, NeedLineEditor, toInt, type LineDraft } from "./NeedLineEditor";

type Origin =
  | { kind: "ai"; model: string; promptVersion: string; note: string | null; empty: boolean }
  | { kind: "guided"; reason: string | null };

const FALLBACK_TEXT: Record<string, string> = {
  personal_id: "The words look like they contain an identifier, so they were not sent to the AI.",
  too_long: `The words are over ${VERBATIM_MAX} characters.`,
  no_credentials: "AI intake is not set up on this server (no Anthropic credentials).",
  timeout: "The AI did not answer within 10 seconds.",
  http_error: "The AI service returned an error.",
  refusal: "The AI declined to answer.",
  invalid_output: "The AI's answer did not pass validation.",
  error: "The AI proposal could not be made.",
};

const str = (n: number | null) => (n === null ? "" : String(n));

function fromProposal(p: Proposal): LineDraft[] {
  return p.need_lines.map((l) => ({
    ...EMPTY_LINE,
    purpose: l.purpose ?? "",
    named_product: l.named_product ?? "",
    named_product_id: l.named_product_id ?? "",
    amount: str(l.amount),
    tenure_months: str(l.tenure_months),
    asset_price: str(l.asset_price),
    own_contribution: str(l.own_contribution),
    collateral_type: l.collateral_type ?? "",
    collateral_value: str(l.collateral_value),
  }));
}

function toForm(l: LineDraft): FormLine {
  return {
    purpose: l.purpose as FormLine["purpose"],
    named_product: l.named_product.trim() || null,
    named_product_id: (l.named_product_id || null) as FormLine["named_product_id"],
    amount: toInt(l.amount) ?? 0,
    tenure_months: toInt(l.tenure_months),
    asset_price: toInt(l.asset_price),
    own_contribution: toInt(l.own_contribution),
    collateral_type: (l.collateral_type || null) as FormLine["collateral_type"],
    collateral_value: l.collateral_type ? toInt(l.collateral_value) : null,
    collateral_stock: l.collateral_type === "stock_debtors" ? toInt(l.collateral_stock) : null,
    collateral_debtors: l.collateral_type === "stock_debtors" ? toInt(l.collateral_debtors) : null,
  };
}

/** Step 1 before a draft exists: the customer's words, the AI proposal or the guided form, then Save. */
export function IntakeEditor({ caseId, hint }: { caseId: string; hint: string | null }) {
  const [text, setText] = useState("");
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const problem = verbatimProblem(text);
  const idProblem = problem?.kind === "personal_id" || problem?.kind === "too_long" ? problem : null;
  const gaps = lines.flatMap((l, i) => lineGaps(l).map((g) => `line ${i + 1}: ${g}`));

  const propose = () =>
    start(async () => {
      setError(null);
      const r = await proposeIntake(caseId, text);
      if (r.ok) {
        const proposed = fromProposal(r.proposal);
        setLines(proposed.length ? proposed : [{ ...EMPTY_LINE }]);
        setOrigin({ kind: "ai", model: r.model, promptVersion: r.promptVersion, note: r.proposal.note, empty: proposed.length === 0 });
      } else {
        // Same screen either way (D10): the guided form, pre-filled with the words.
        setLines([{ ...EMPTY_LINE }]);
        setOrigin({ kind: "guided", reason: r.reason === "error" ? (r.error ?? "error") : r.reason });
      }
    });

  const guided = () => {
    setError(null);
    setLines([{ ...EMPTY_LINE }]);
    setOrigin({ kind: "guided", reason: null });
  };

  const save = () =>
    start(async () => {
      setError(null);
      const r = await saveDraft(caseId, {
        verbatim: text,
        lines: lines.map(toForm),
        ai: origin?.kind === "ai" ? { model: origin.model, promptVersion: origin.promptVersion } : null,
      });
      if (!r.ok) setError(r.error);
    });

  return (
    <div>
      <label className="field">
        <span>What the customer said, in their words</span>
        <textarea
          rows={3}
          value={text}
          maxLength={VERBATIM_MAX}
          disabled={origin !== null}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. I need a personal loan of about 6 lakh to buy a car…"
        />
        <span className="field-hint">
          {text.length}/{VERBATIM_MAX} · never a name, PAN, Aadhaar or phone number
        </span>
      </label>
      {hint ? (
        <p className="muted">
          Script for this persona: “{hint}”{" "}
          {origin === null ? (
            <button type="button" className="link" onClick={() => setText(hint)}>
              Use it
            </button>
          ) : null}
        </p>
      ) : null}
      {idProblem ? (
        <p className="error" role="alert">
          {describeProblem(idProblem)}
        </p>
      ) : null}

      {origin === null ? (
        <div className="actions">
          <button type="submit" onClick={propose} disabled={pending || problem !== null}>
            {pending ? "Asking the AI…" : "Propose need lines (AI)"}
          </button>
          <button type="button" onClick={guided} disabled={pending || problem?.kind === "empty"}>
            Use the guided form
          </button>
        </div>
      ) : (
        <>
          {origin.kind === "ai" ? (
            <div className="ai-note">
              <p>
                <strong>AI proposal</strong> · {origin.model} · prompt {origin.promptVersion}. Check every field against what the customer said;
                you confirm, not the AI.
              </p>
              {origin.empty ? <p>The AI found no borrowing need in these words. Add a line only if the customer does want to borrow.</p> : null}
              {origin.note ? <p>Note: {origin.note}</p> : null}
            </div>
          ) : (
            <div className="ai-note guided">
              <p>
                <strong>Guided form.</strong> {origin.reason ? `${FALLBACK_TEXT[origin.reason] ?? origin.reason} ` : ""}Fill the need lines from the
                customer&apos;s words.
              </p>
            </div>
          )}
          <NeedLineEditor lines={lines} onChange={setLines} />
          {gaps.length ? <p className="muted">Still needed: {gaps.join(", ")}</p> : null}
          <div className="actions">
            <button type="submit" onClick={save} disabled={pending || gaps.length > 0 || lines.length === 0 || problem !== null}>
              {pending ? "Saving…" : "Save as draft"}
            </button>
            <button
              type="button"
              onClick={() => {
                setOrigin(null);
                setLines([]);
                setError(null);
              }}
              disabled={pending}
            >
              Start over
            </button>
          </div>
        </>
      )}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
