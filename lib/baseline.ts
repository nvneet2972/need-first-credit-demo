/**
 * The baseline policy (v1) as the app reads it, and the what-if rules on
 * top of it (D26: a what-if changes threshold values only).
 */
import policyDoc from "@/policy/policy.v1.json";
import { parsePolicy, THRESHOLD_IDS, type InsightSheet, type Policy, type ThresholdId } from "@/engine";

export const BASELINE: Policy = parsePolicy(policyDoc);

/** Insights the Conflicts panel lists: real conflicts, and gaps where the lower figure was used. */
export function conflictInsights(sheet: InsightSheet) {
  return sheet.insights.filter((i) => i.label === "conflicting" || i.flag === "income_lower_used");
}

/** Thresholds the policy panel lets the presenter change (D26: thresholds only). */
export const EDITABLE_THRESHOLDS: ThresholdId[] = [
  "T-FOIR-B1",
  "T-FOIR-B2",
  "T-FOIR-B3",
  "T-INC-CONFLICT",
  "T-SCORE-REFER",
  "T-TURNOVER-GAP",
  "T-DSCR-MIN",
];

/** A case-scoped what-if copy of the baseline with changed threshold values. */
export function whatIfPolicy(overrides: Partial<Record<ThresholdId, number>>): Policy {
  const p = structuredClone(BASELINE);
  p.version = `${BASELINE.version}-wi`;
  p.kind = "what_if";
  p.based_on_version = BASELINE.version;
  p.label = `What-if on ${BASELINE.version}`;
  for (const id of THRESHOLD_IDS) {
    const v = overrides[id];
    if (v === undefined || v === p.thresholds[id].value) continue;
    p.thresholds[id] = { ...p.thresholds[id], value: v, version: p.thresholds[id].version + 1 };
  }
  return parsePolicy(p);
}
