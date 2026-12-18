/**
 * Step 6 on fixtures (eng review D24): runs a persona through the public
 * engine API, with no database. Steps 1–5 are represented by a synthetic
 * timeline so the rail and the "Why this offer?" chain have real anchors.
 * Replaced by database reads in build step 6.
 */
import policyDoc from "@/policy/policy.v1.json";
import {
  deriveCandidates,
  evaluateCase,
  parsePolicy,
  SOURCE_LABELS,
  THRESHOLD_IDS,
  type Decision,
  type InsightSheet,
  type Policy,
  type ProductId,
  type Source,
  type ThresholdId,
} from "@/engine";
import { buildPersonas, PERSONA_IDS, type Persona, type PersonaId } from "@/sim/personas";

export const BASELINE: Policy = parsePolicy(policyDoc);

export function isPersonaId(x: string): x is PersonaId {
  return (PERSONA_IDS as readonly string[]).includes(x);
}

/** The demo session starts at 09:00 IST today; every persona date hangs off it. */
export function sessionStartFor(now: Date): string {
  const ist = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  return `${ist}T09:00:00+05:30`;
}

const addMinutes = (iso: string, m: number) => {
  const t = new Date(Date.parse(iso) + m * 60_000);
  // render back in IST so the timeline reads in local time
  const ist = new Date(t.getTime() + 330 * 60_000).toISOString().slice(0, 19);
  return `${ist}+05:30`;
};

export type TimelineConsent = { id: string; source: Source; label: string; granted_at: string; fetch_id: string | null; fetched_at: string | null };

export type FixtureCase = {
  persona: Persona;
  policy: Policy;
  sessionStart: string;
  asOf: string;
  lockedAt: string;
  needVersion: number;
  candidates: ProductId[];
  excluded: { product_id: ProductId; product_name: string; reason: string }[];
  consents: TimelineConsent[];
  insightSheet: InsightSheet;
  decision: Decision;
};

export function loadFixtureCase(id: PersonaId, sessionStart: string, policy: Policy = BASELINE): FixtureCase {
  const persona = buildPersonas(sessionStart)[id];
  // Candidates and sources are fixed at lock under the baseline policy; a
  // what-if changes thresholds only, never the catalog (D26).
  const c = deriveCandidates(persona.needLine, persona.profile.customer_type, BASELINE);
  const lockedAt = addMinutes(sessionStart, -25);
  const asOf = addMinutes(sessionStart, 120);
  const { insightSheet, decision } = evaluateCase({
    needLine: { ...persona.needLine, candidate_products: c.candidates, required_sources: c.requiredSources },
    customerProfile: persona.profile,
    fetches: persona.fetches,
    policy,
    asOf,
  });

  const consents: TimelineConsent[] = c.requiredSources.map((source, i) => {
    const f = persona.fetches.find((x) => x.source === source) ?? null;
    return {
      id: source === "bank_internal" ? "internal record (no consent needed)" : `C-${i + 1}`,
      source,
      label: SOURCE_LABELS[source],
      granted_at: addMinutes(sessionStart, -20 + i),
      fetch_id: f?.id ?? null,
      fetched_at: f?.fetched_at ?? null,
    };
  });

  const name = (pid: ProductId) => BASELINE.products.find((p) => p.id === pid)?.name ?? pid;
  // Only exclusions a banker would ask about: products that serve this purpose
  // but were ruled out (customer type, collateral), not the whole catalog.
  const servesPurpose = (pid: ProductId) =>
    BASELINE.products.find((p) => p.id === pid)?.purposes.includes(persona.needLine.purpose) ?? false;
  const excluded = c.excluded
    .filter((e) => servesPurpose(e.product_id))
    .map((e) => ({ ...e, product_name: name(e.product_id) }));

  return {
    persona,
    policy,
    sessionStart,
    asOf,
    lockedAt,
    needVersion: 1,
    candidates: c.candidates,
    excluded,
    consents,
    insightSheet,
    decision,
  };
}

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
