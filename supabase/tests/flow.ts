/**
 * Drives a persona through the database the way the app's server actions
 * will: open case → draft → lock (engine-derived candidates) → consent per
 * source → fetch → evaluate with the engine → record the evaluation.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deriveCandidates, evaluateCase, parsePolicy, type Decision, type NeedLineDraft } from "@/engine";
import { buildPersonas, type Persona, type PersonaId } from "@/sim/personas";
import { rpc, type TestDb } from "./db";

type Actor = { p_actor: string; p_role: string };

const POLICY_FILE = path.join(process.cwd(), "policy", "policy.v1.json");
export const POLICY_V1_BYTES = readFileSync(POLICY_FILE);
export const POLICY_V1 = JSON.parse(POLICY_V1_BYTES.toString("utf8"));
export const POLICY_V1_HASH = createHash("sha256").update(POLICY_V1_BYTES).digest("hex");

export async function registerBaseline(db: TestDb) {
  return rpc<string>(db, "register_baseline_policy", {
    p_actor: "system:seeder",
    p_role: "seeder",
    p_version: POLICY_V1.version,
    p_label: POLICY_V1.label,
    p_document: POLICY_V1,
    p_content_hash: POLICY_V1_HASH,
  });
}

export function persona(id: PersonaId): Persona {
  return buildPersonas(new Date().toISOString())[id];
}

export async function startSession(db: TestDb, actor: Actor, label = "test run") {
  return rpc<string>(db, "start_demo_session", { ...actor, p_label: label });
}

export async function openCase(db: TestDb, actor: Actor, session: string, p: Persona) {
  return rpc<string>(db, "open_case", {
    ...actor,
    p_session: session,
    p_persona_template: p.id,
    p_customer_type: p.profile.customer_type,
    p_date_of_birth: p.profile.date_of_birth,
    p_declared_monthly_income: p.profile.declared.monthly_income,
    p_declared_annual_turnover: p.profile.declared.annual_turnover,
  });
}

/** The need-line fields the database stores (the engine's draft, minus the id). */
export function needLinePayload(nl: NeedLineDraft) {
  const rest: Partial<NeedLineDraft> = { ...nl };
  delete rest.id;
  return rest;
}

export async function draft(db: TestDb, actor: Actor, caseId: string, p: Persona, lines: NeedLineDraft[] = [p.needLine]) {
  return rpc<string>(db, "draft_requirement", {
    ...actor,
    p_case: caseId,
    p_verbatim: p.says,
    p_channel: "branch",
    p_ai_model: null,
    p_ai_prompt_version: null,
    p_need_lines: lines.map(needLinePayload),
  });
}

export async function lock(db: TestDb, actor: Actor, requirementRow: string, p: Persona, lines: NeedLineDraft[] = [p.needLine]) {
  const derivations = lines.map((nl, i) => {
    const c = deriveCandidates(nl, p.profile.customer_type, POLICY_V1);
    return { line_no: i + 1, candidate_products: c.candidates, required_sources: c.requiredSources };
  });
  return rpc<{ consents_carried_forward: number }>(db, "lock_requirement", {
    ...actor,
    p_requirement_row: requirementRow,
    p_derivations: derivations,
  });
}

export type NeedLineRow = {
  id: string;
  requirement_row_id: string;
  case_id: string;
  line_no: number;
  purpose: string;
  named_product: string | null;
  named_product_id: string | null;
  amount: number | string;
  tenure_months: number | null;
  asset_price: number | string | null;
  own_contribution: number | string | null;
  collateral: NeedLineDraft["collateral"];
  candidate_products: string[];
  required_sources: string[];
};

export async function needLineOf(db: TestDb, requirementRow: string, lineNo = 1) {
  const rows = await db.query<NeedLineRow>("select * from public.need_lines where requirement_row_id = $1 and line_no = $2", [
    requirementRow,
    lineNo,
  ]);
  return rows[0]!;
}

const NOTICE = {
  what: "Synthetic data for the demo",
  why: "To evaluate the locked borrowing need",
  retention: "Kept for the demo session only",
  withdraw: "Ask the RM at any time",
};

export async function grant(db: TestDb, actor: Actor, needLine: string, source: string) {
  return rpc<string>(db, "grant_consent", { ...actor, p_need_line: needLine, p_source: source, p_notice: NOTICE, p_valid_days: 30 });
}

export async function fetchSource(db: TestDb, actor: Actor, needLine: string, source: string, consent: string | null, p: Persona) {
  const f = p.fetches.find((x) => x.source === source);
  if (!f) throw new Error(`persona ${p.id} has no ${source} data`);
  return rpc<{ ok: boolean; fetch_id?: string; error?: string }>(db, "record_fetch", {
    ...actor,
    p_need_line: needLine,
    p_source: source,
    p_consent: consent,
    p_payload: f.payload,
  });
}

/** Consent (where needed) and fetch every required source; returns consent ids by source. */
export async function consentAndFetchAll(db: TestDb, actor: Actor, line: NeedLineRow, p: Persona, reuse: Record<string, string> = {}) {
  const consents: Record<string, string> = {};
  for (const source of line.required_sources) {
    const consent = source === "bank_internal" ? null : (reuse[source] ?? (await grant(db, actor, line.id, source)));
    if (consent) consents[source] = consent;
    const r = await fetchSource(db, actor, line.id, source, consent, p);
    if (!r.ok) throw new Error(r.error);
  }
  return consents;
}

const num = (x: number | string | null) => (x === null ? null : Number(x));

export function engineNeedLine(row: NeedLineRow) {
  return {
    id: row.id,
    need_type: "borrow" as const,
    purpose: row.purpose,
    named_product: row.named_product,
    named_product_id: row.named_product_id,
    amount: Number(row.amount),
    tenure_months: row.tenure_months,
    asset_price: num(row.asset_price),
    own_contribution: num(row.own_contribution),
    collateral: row.collateral,
    candidate_products: row.candidate_products,
    required_sources: row.required_sources,
  };
}

/** Evaluate with the engine from what the database holds, and record it. */
export async function evaluate(
  db: TestDb,
  actor: Actor,
  line: NeedLineRow,
  p: Persona,
  opts: { policyVersion?: string; rerunOf?: string | null } = {},
) {
  const version = opts.policyVersion ?? POLICY_V1.version;
  const [policyRow] = await db.query<{ document: unknown }>("select document from public.policies where version = $1", [version]);
  const policy = parsePolicy(policyRow!.document);
  const fetches = await db.query<{ id: string; source: string; fetched_at: Date | string; payload: unknown }>(
    "select id, source, fetched_at, payload from public.fetches where need_line_id = $1 order by fetched_at",
    [line.id],
  );
  const asOf = new Date(Date.now() + 1000).toISOString();
  const { insightSheet, decision } = evaluateCase({
    needLine: engineNeedLine(line) as never,
    customerProfile: p.profile,
    fetches: fetches.map((f) => ({
      id: f.id,
      source: f.source as never,
      fetched_at: new Date(f.fetched_at).toISOString(),
      payload: f.payload,
    })),
    policy,
    asOf,
  });
  const ids = await rpc<{ insight_sheet_id: string; decision_id: string }>(db, "record_evaluation", {
    ...actor,
    p_need_line: line.id,
    p_policy_version: policy.version,
    p_engine_version: "test",
    p_as_of: asOf,
    p_insight_sheet: insightSheet,
    p_fetch_ids: fetches.map((f) => f.id),
    p_decision: decision,
    p_rerun_of: opts.rerunOf ?? null,
  });
  return { decision: decision as Decision, ...ids };
}

/** A persona from open case to recorded baseline decision. */
export async function runPersona(db: TestDb, actor: Actor, session: string, id: PersonaId) {
  const p = persona(id);
  const caseId = await openCase(db, actor, session, p);
  const req = await draft(db, actor, caseId, p);
  await lock(db, actor, req, p);
  const line = await needLineOf(db, req);
  const consents = await consentAndFetchAll(db, actor, line, p);
  const evaluation = await evaluate(db, actor, line, p);
  return { p, caseId, req, line, consents, ...evaluation };
}
