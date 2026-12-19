"use client";

import { useState, useTransition } from "react";
import { rerunWhatIf } from "@/app/cases/[id]/decide/actions";
import type { WhatIfDiff } from "@/lib/decide-case";

export type PanelThreshold = { id: string; label: string; value: number; version: number; kind: "pct" | "score" | "number" };

const toDisplay = (t: PanelThreshold, v: number) => (t.kind === "pct" ? Math.round(v * 1000) / 10 : v);
const fromDisplay = (t: PanelThreshold, v: number) => (t.kind === "pct" ? Math.round(v * 10) / 1000 : v);

export function PolicyPanel({
  caseId,
  needLineId,
  policyVersion,
  thresholds,
  whatIfs,
  canRun,
  roleNote,
}: {
  caseId: string;
  needLineId: string;
  policyVersion: string;
  thresholds: PanelThreshold[];
  whatIfs: WhatIfDiff[];
  canRun: boolean;
  roleNote: string | null;
}) {
  const initial = Object.fromEntries(thresholds.map((t) => [t.id, String(toDisplay(t, t.value))]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const overrides: Record<string, number> = {};
  for (const t of thresholds) {
    const n = Number(values[t.id]);
    if (values[t.id] !== "" && Number.isFinite(n) && fromDisplay(t, n) !== t.value) overrides[t.id] = fromDisplay(t, n);
  }
  const dirty = Object.keys(overrides).length > 0;
  const fmt = (id: string, v: number) => {
    const t = thresholds.find((x) => x.id === id);
    return t?.kind === "pct" ? `${toDisplay(t, v)}%` : String(v);
  };

  return (
    <section className="panel" aria-labelledby="policy-h">
      <h2 id="policy-h">Policy panel (demo)</h2>
      <p className="muted small">Baseline {policyVersion}: SOP starting thresholds, not any bank&apos;s policy.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(null);
            const r = await rerunWhatIf({ caseId, needLineId, overrides });
            if (!r.ok) setError(r.error);
          });
        }}
      >
        {thresholds.map((t) => (
          <label key={t.id} className="threshold">
            <span>
              {t.label} <span className="rule-chip">{t.id} v{t.version}</span>
            </span>
            <span className="threshold-input">
              <input
                type="number"
                inputMode="decimal"
                aria-label={`${t.label} (${t.id})${t.kind === "pct" ? ", percent" : ""}`}
                step={t.kind === "pct" ? 1 : t.kind === "score" ? 5 : 0.05}
                value={values[t.id] ?? ""}
                disabled={!canRun}
                onChange={(e) => setValues((s) => ({ ...s, [t.id]: e.target.value }))}
              />
              {t.kind === "pct" ? "%" : ""}
            </span>
          </label>
        ))}
        <div className="actions">
          <button type="submit" disabled={!canRun || !dirty || pending}>
            {pending ? "Re-running…" : "Re-run as what-if"}
          </button>
          <button
            type="button"
            className="link"
            disabled={pending}
            onClick={() => {
              setValues(initial);
              setError(null);
            }}
          >
            Reset to {policyVersion}
          </button>
        </div>
        {roleNote ? <p className="muted small">{roleNote}</p> : null}
      </form>
      <div aria-live="polite">
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        {whatIfs.length > 0 ? (
          <>
            <h3>Saved what-ifs ({whatIfs.length})</h3>
            <p className="muted small">
              Each is its own policy version with a re-run decision linked to the baseline one. The baseline decision above
              is unchanged; Step 7 and metrics read baseline decisions only.
            </p>
            {whatIfs.map((w, i) => (
              <details key={w.decisionId} className="diff" open={i === 0}>
                <summary>
                  {w.policyVersion} · {w.outcome.before} → {w.outcome.after}
                </summary>
                <ul className="reasons">
                  {w.changed.map((c) => (
                    <li key={c.id}>
                      {c.id}: {fmt(c.id, c.from)} → {fmt(c.id, c.to)} (v{c.version})
                    </li>
                  ))}
                </ul>
                <ul className="diff-rows">
                  {w.rows.map((r) => (
                    <li key={r.product}>
                      <strong>{r.product}:</strong> {r.before} → {r.after}
                      {r.note ? <span className="muted"> ({r.note})</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </>
        ) : null}
      </div>
    </section>
  );
}
