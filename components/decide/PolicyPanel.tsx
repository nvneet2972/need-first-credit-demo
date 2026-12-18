"use client";

import { useState, useTransition } from "react";
import { rerunWhatIf, type WhatIfResult } from "@/app/cases/[id]/decide/actions";

export type PanelThreshold = { id: string; label: string; value: number; version: number; kind: "pct" | "score" | "number" };

const toDisplay = (t: PanelThreshold, v: number) => (t.kind === "pct" ? Math.round(v * 1000) / 10 : v);
const fromDisplay = (t: PanelThreshold, v: number) => (t.kind === "pct" ? Math.round(v * 10) / 1000 : v);

export function PolicyPanel({
  personaId,
  sessionStart,
  policyVersion,
  thresholds,
}: {
  personaId: string;
  sessionStart: string;
  policyVersion: string;
  thresholds: PanelThreshold[];
}) {
  const initial = Object.fromEntries(thresholds.map((t) => [t.id, String(toDisplay(t, t.value))]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [result, setResult] = useState<WhatIfResult | null>(null);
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
          start(async () => setResult(await rerunWhatIf({ personaId, sessionStart, overrides })));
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
                onChange={(e) => setValues((s) => ({ ...s, [t.id]: e.target.value }))}
              />
              {t.kind === "pct" ? "%" : ""}
            </span>
          </label>
        ))}
        <div className="actions">
          <button type="submit" disabled={!dirty || pending}>
            {pending ? "Re-running…" : "Re-run as what-if"}
          </button>
          <button
            type="button"
            className="link"
            disabled={pending}
            onClick={() => {
              setValues(initial);
              setResult(null);
            }}
          >
            Reset to {policyVersion}
          </button>
        </div>
      </form>
      <div aria-live="polite">
        {result && !result.ok ? <p className="error">{result.error}</p> : null}
        {result && result.ok ? (
          <div className="diff">
            <h3>What-if {result.policyVersion}</h3>
            <ul className="reasons">
              {result.changed.map((c) => (
                <li key={c.id}>
                  {c.id}: {fmt(c.id, c.from)} → {fmt(c.id, c.to)} (v{c.version})
                </li>
              ))}
            </ul>
            <ul className="diff-rows">
              {result.rows.map((r) => (
                <li key={r.product}>
                  <strong>{r.product}:</strong> {r.before} → {r.after}
                  {r.note ? <span className="muted"> ({r.note})</span> : null}
                </li>
              ))}
            </ul>
            <p className="small">
              Outcome: {result.outcome.before} → {result.outcome.after}
            </p>
            <p className="muted small">
              Not saved in this build. With the database, the what-if is stored as its own policy version and the
              baseline decision stays unchanged in the audit log.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
