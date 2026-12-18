"use server";

import { z } from "zod";
import type { ThresholdId } from "@/engine";
import { PERSONA_IDS } from "@/sim/personas";
import { BASELINE, EDITABLE_THRESHOLDS, loadFixtureCase, whatIfPolicy } from "@/lib/fixture-case";
import { OUTCOME_LABEL, productStatusLine } from "@/lib/format";

/** Allowed ranges for the editable thresholds; anything else is refused. */
const RANGES: Record<string, [number, number]> = {
  "T-FOIR-B1": [0.05, 0.9],
  "T-FOIR-B2": [0.05, 0.9],
  "T-FOIR-B3": [0.05, 0.9],
  "T-INC-CONFLICT": [0.01, 0.9],
  "T-TURNOVER-GAP": [0.01, 0.9],
  "T-SCORE-REFER": [300, 900],
  "T-DSCR-MIN": [0.5, 5],
};

const inputSchema = z.strictObject({
  personaId: z.enum(PERSONA_IDS),
  sessionStart: z.string().regex(/^\d{4}-\d{2}-\d{2}T09:00:00\+05:30$/),
  overrides: z.partialRecord(z.enum(EDITABLE_THRESHOLDS as [ThresholdId, ...ThresholdId[]]), z.number().finite()),
});

export type WhatIfResult =
  | {
      ok: true;
      policyVersion: string;
      changed: { id: string; label: string; from: number; to: number; version: number }[];
      outcome: { before: string; after: string };
      rows: { product: string; before: string; after: string; note: string | null }[];
    }
  | { ok: false; error: string };

const BINDS = { foir: "FOIR limit", dscr: "DSCR limit", collateral: "collateral limit", product_cap: "product cap", requested: "requested amount" } as const;

/**
 * Re-run one case under a what-if copy of the baseline policy (thresholds
 * only, D26). Not persisted in this build: what-if versions, the re-run link
 * and the audit rows arrive with the database step.
 */
export async function rerunWhatIf(raw: unknown): Promise<WhatIfResult> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Invalid what-if input" };
  const { personaId, sessionStart, overrides } = parsed.data;
  for (const [id, v] of Object.entries(overrides)) {
    const r = RANGES[id];
    if (!r || v < r[0] || v > r[1]) return { ok: false, error: `${id} must be between ${r?.[0]} and ${r?.[1]}` };
  }

  const policy = whatIfPolicy(overrides);
  const before = loadFixtureCase(personaId, sessionStart, BASELINE).decision;
  const after = loadFixtureCase(personaId, sessionStart, policy).decision;

  const changed = EDITABLE_THRESHOLDS.filter((id) => policy.thresholds[id].value !== BASELINE.thresholds[id].value).map((id) => ({
    id,
    label: BASELINE.thresholds[id].label,
    from: BASELINE.thresholds[id].value,
    to: policy.thresholds[id].value,
    version: policy.thresholds[id].version,
  }));

  // Offered product first, then the rest by their baseline rank.
  const order = [...before.products].sort((x, y) => (x.rank ?? 99) - (y.rank ?? 99));
  const rows = order.map((b) => {
    const a = after.products.find((x) => x.product_id === b.product_id)!;
    const bl = productStatusLine(b, before.offered?.product_id ?? null);
    const al = productStatusLine(a, after.offered?.product_id ?? null);
    let note: string | null = null;
    if (a.limits && b.limits && a.limits.binding !== b.limits.binding) note = `${BINDS[a.limits.binding]} now binds`;
    else if (a.status !== b.status) note = "status changed";
    return { product: b.product_name, before: bl, after: al, note };
  });

  return {
    ok: true,
    policyVersion: policy.version,
    changed,
    outcome: { before: OUTCOME_LABEL[before.outcome], after: OUTCOME_LABEL[after.outcome] },
    rows,
  };
}
