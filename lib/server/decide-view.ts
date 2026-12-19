/**
 * Step 6 read model and what-if re-runs (D26). The screen renders the stored
 * baseline decision and the records it references; a what-if is stored as
 * its own policy version plus a decision that points back at the baseline
 * one (rerun_of_decision_id), so the baseline decision is never touched.
 */
import { createHash } from "node:crypto";
import { deriveCandidates, parsePolicy, SOURCE_LABELS, type Decision, type InsightSheet, type Policy, type ProductId, type Source, type ThresholdId } from "@/engine";
import { BASELINE, EDITABLE_THRESHOLDS } from "@/lib/baseline";
import type { ChainConsent, DecideCase, WhatIfDiff } from "@/lib/decide-case";
import { OUTCOME_LABEL, productStatusLine } from "@/lib/format";
import { buildPersonas, isPersonaId } from "@/sim/personas";
import { evaluateNeedLine, toDraftNeedLine } from "./case-flow";
import { loadCaseView } from "./case-view";
import { callRpc, type Actor, type SqlClient } from "./db";
import { loadPolicy } from "./policy";

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

type DecisionRow = {
  id: string;
  need_line_id: string;
  insight_sheet_id: string;
  policy_version: string;
  as_of: Date;
  fetch_ids: string[];
  decision: Decision;
  created_at: Date;
};

async function latestBaselineDecision(db: SqlClient, needLineId: string) {
  const [d] = await db.query<DecisionRow>(
    `select id, need_line_id, insight_sheet_id, policy_version, as_of, fetch_ids, decision, created_at
       from public.decisions where need_line_id = $1 and policy_kind = 'baseline'
      order by created_at desc limit 1`,
    [needLineId],
  );
  return d ?? null;
}

export type DecideView =
  | { kind: "ok"; dc: DecideCase; whatIfs: WhatIfDiff[]; lines: { lineNo: number; purpose: string }[] }
  | { kind: "not_decided"; caseId: string; title: string }
  | null;

/** Step 6 for one need line of a case in the current demo run (line 1 by default). */
export async function loadDecideView(db: SqlClient, caseId: string, lineNo = 1): Promise<DecideView> {
  const v = await loadCaseView(db, caseId);
  if (!v) return null;
  const persona = v.persona_template && isPersonaId(v.persona_template) ? buildPersonas(v.session.started_at)[v.persona_template] : null;
  const title = persona?.title ?? v.customer_type.replace(/_/g, " ");
  const line = v.lines.find((l) => l.row.line_no === lineNo);
  if (!v.requirement || v.requirement.status !== "locked" || !line) return { kind: "not_decided", caseId, title };
  const d = await latestBaselineDecision(db, line.row.id);
  if (!d) return { kind: "not_decided", caseId, title };

  const [sheet] = await db.query<{ sheet: InsightSheet }>("select sheet from public.insight_sheets where id = $1", [d.insight_sheet_id]);
  const policy = await loadPolicy(db, d.policy_version);

  // The chain: exactly the fetches this decision used, and the consent each one was made under.
  const used = await db.query<{ id: string; source: Source; fetched_at: Date; consent_id: string | null; granted_at: Date | null }>(
    `select f.id, f.source, f.fetched_at, f.consent_id, c.granted_at
       from public.fetches f left join public.consents c on c.id = f.consent_id
      where f.id = any ($1) order by f.fetched_at`,
    [d.fetch_ids],
  );
  const consents: ChainConsent[] = used.map((f) => ({
    source: f.source,
    label: SOURCE_LABELS[f.source],
    consentId: f.consent_id,
    grantedAt: iso(f.granted_at),
    fetchId: f.id,
    fetchedAt: iso(f.fetched_at)!,
  }));

  // Exclusions are re-derived under the lock-time policy for the explanation only;
  // the candidates themselves are the ones stored at lock.
  const draft = toDraftNeedLine(line.row);
  const derived = deriveCandidates(draft, v.customer_type as never, BASELINE);
  const name = (pid: ProductId) => BASELINE.products.find((p) => p.id === pid)?.name ?? pid;
  const servesPurpose = (pid: ProductId) => BASELINE.products.find((p) => p.id === pid)?.purposes.includes(draft.purpose) ?? false;

  const dc: DecideCase = {
    caseId: v.id,
    title,
    proves: persona?.proves ?? null,
    verbatim: v.requirement.verbatim,
    needLineId: line.row.id,
    lineNo,
    lineCount: v.lines.length,
    needLine: {
      purpose: draft.purpose,
      amount: draft.amount,
      tenure_months: draft.tenure_months,
      asset_price: draft.asset_price,
      own_contribution: draft.own_contribution,
      named_product: draft.named_product,
      named_product_id: draft.named_product_id,
    },
    policy,
    needVersion: v.requirement.version,
    lockedAt: v.requirement.locked_at!,
    kycAt: v.kyc?.checked_at ?? null,
    consents,
    candidates: (line.row.candidate_products ?? []) as ProductId[],
    excluded: derived.excluded.filter((e) => servesPurpose(e.product_id)).map((e) => ({ ...e, product_name: name(e.product_id) })),
    decisionId: d.id,
    asOf: iso(d.as_of)!,
    insightSheet: sheet!.sheet,
    decision: d.decision,
  };

  return {
    kind: "ok",
    dc,
    whatIfs: await listWhatIfs(db, d, policy),
    lines: v.lines.map((l) => ({ lineNo: l.row.line_no, purpose: l.row.purpose })),
  };
}

// ---- what-ifs --------------------------------------------------------------

const BINDS = { foir: "FOIR limit", dscr: "DSCR limit", collateral: "collateral limit", product_cap: "product cap", requested: "requested amount" } as const;

/** Allowed ranges for the editable thresholds; anything else is refused. */
export const WHAT_IF_RANGES: Record<string, [number, number]> = {
  "T-FOIR-B1": [0.05, 0.9],
  "T-FOIR-B2": [0.05, 0.9],
  "T-FOIR-B3": [0.05, 0.9],
  "T-INC-CONFLICT": [0.01, 0.9],
  "T-TURNOVER-GAP": [0.01, 0.9],
  "T-SCORE-REFER": [300, 900],
  "T-DSCR-MIN": [0.5, 5],
};

export function diffDecisions(before: Decision, beforePolicy: Policy, after: Decision, afterPolicy: Policy) {
  const changed = EDITABLE_THRESHOLDS.filter((id) => afterPolicy.thresholds[id].value !== beforePolicy.thresholds[id].value).map((id) => ({
    id,
    label: beforePolicy.thresholds[id].label,
    from: beforePolicy.thresholds[id].value,
    to: afterPolicy.thresholds[id].value,
    version: afterPolicy.thresholds[id].version,
  }));
  // Offered product first, then the rest by their baseline rank.
  const order = [...before.products].sort((x, y) => (x.rank ?? 99) - (y.rank ?? 99));
  const rows = order.map((b) => {
    const a = after.products.find((x) => x.product_id === b.product_id)!;
    let note: string | null = null;
    if (a.limits && b.limits && a.limits.binding !== b.limits.binding) note = `${BINDS[a.limits.binding]} now binds`;
    else if (a.status !== b.status) note = "status changed";
    return {
      product: b.product_name,
      before: productStatusLine(b, before.offered?.product_id ?? null),
      after: productStatusLine(a, after.offered?.product_id ?? null),
      note,
    };
  });
  return { changed, outcome: { before: OUTCOME_LABEL[before.outcome], after: OUTCOME_LABEL[after.outcome] }, rows };
}

async function listWhatIfs(db: SqlClient, base: DecisionRow, basePolicy: Policy): Promise<WhatIfDiff[]> {
  const reruns = await db.query<{ id: string; policy_version: string; decision: Decision; created_at: Date }>(
    `select id, policy_version, decision, created_at from public.decisions
      where rerun_of_decision_id = $1 and policy_kind = 'what_if' order by created_at desc`,
    [base.id],
  );
  const out: WhatIfDiff[] = [];
  for (const r of reruns) {
    const p = await loadPolicy(db, r.policy_version);
    out.push({ decisionId: r.id, policyVersion: r.policy_version, createdAt: iso(r.created_at)!, ...diffDecisions(base.decision, basePolicy, r.decision, p) });
  }
  return out;
}

/**
 * Store a what-if policy for this case (threshold values only) and re-run the
 * need line's baseline decision under it: same fetches, same as-of time.
 */
export async function runWhatIf(
  db: SqlClient,
  actor: Actor,
  caseId: string,
  needLineId: string,
  overrides: Partial<Record<ThresholdId, number>>,
): Promise<WhatIfDiff> {
  for (const [id, v] of Object.entries(overrides)) {
    const r = WHAT_IF_RANGES[id];
    if (!r || !EDITABLE_THRESHOLDS.includes(id as ThresholdId)) throw new Error(`INPUT: ${id} cannot be changed in a what-if`);
    if (v === undefined || !Number.isFinite(v) || v < r[0] || v > r[1]) throw new Error(`INPUT: ${id} must be between ${r[0]} and ${r[1]}`);
  }
  const base = await latestBaselineDecision(db, needLineId);
  if (!base) throw new Error("INPUT: this need line has no baseline decision yet");
  const lines = await db.query<{ case_id: string }>("select case_id from public.need_lines where id = $1", [needLineId]);
  if (lines[0]?.case_id !== caseId) throw new Error("INPUT: the need line belongs to another case");

  // Start from the stored baseline document so only threshold values (and their versions) differ.
  const [row] = await db.query<{ document: Record<string, unknown> & { thresholds: Record<string, { value: number; version: number }> } }>(
    "select document from public.policies where version = $1",
    [base.policy_version],
  );
  const doc = structuredClone(row!.document);
  let changes = 0;
  for (const [id, v] of Object.entries(overrides)) {
    const t = doc.thresholds[id]!;
    if (t.value === v) continue;
    doc.thresholds[id] = { ...t, value: v!, version: t.version + 1 };
    changes++;
  }
  if (changes === 0) throw new Error("INPUT: change at least one threshold for a what-if");
  parsePolicy({ ...doc, kind: "what_if", based_on_version: base.policy_version }); // fail here, not in the database, if it is malformed

  const version = await callRpc<string>(db, "create_what_if_policy", {
    ...actor,
    p_case: caseId,
    p_based_on: base.policy_version,
    p_document: doc,
    p_content_hash: createHash("sha256").update(JSON.stringify(doc)).digest("hex"),
  });
  const r = await evaluateNeedLine(db, actor, needLineId, {
    policyVersion: version,
    rerunOf: base.id,
    asOf: iso(base.as_of)!,
    fetchIds: base.fetch_ids,
  });
  const basePolicy = await loadPolicy(db, base.policy_version);
  const afterPolicy = await loadPolicy(db, version);
  return {
    decisionId: r.decision_id,
    policyVersion: version,
    createdAt: new Date().toISOString(),
    ...diffDecisions(base.decision, basePolicy, r.decision, afterPolicy),
  };
}
