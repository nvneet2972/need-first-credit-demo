/**
 * The case flow, step by step (SOP §3–8). These are the only functions that
 * write a case: the seeding routine calls them now, and the Step 1–5 server
 * actions will call them too, so seeded cases have the same trace and audit
 * chain as live ones. Each step is one database function call (one
 * transaction); the engine runs here, between them.
 */
import {
  deriveCandidates,
  evaluateCase,
  SOURCE_LABELS,
  type CustomerProfile,
  type Decision,
  type InsightSheet,
  type NeedLineDraft,
  type Source,
} from "@/engine";
import { fetchFromSource } from "@/sim/adapters";
import { callRpc, type Actor, type SqlClient } from "./db";
import { baselinePolicyFile, loadPolicy } from "./policy";

// ---- reads -------------------------------------------------------------------

export type NeedLineRow = {
  id: string;
  case_id: string;
  requirement_row_id: string;
  line_no: number;
  purpose: string;
  named_product: string | null;
  named_product_id: string | null;
  amount: string | number;
  tenure_months: number | null;
  asset_price: string | number | null;
  own_contribution: string | number | null;
  collateral: NeedLineDraft["collateral"];
  candidate_products: string[] | null;
  required_sources: string[] | null;
};

const num = (x: string | number | null) => (x === null ? null : Number(x));

export async function needLinesOf(db: SqlClient, requirementRow: string) {
  return db.query<NeedLineRow>("select * from public.need_lines where requirement_row_id = $1 order by line_no", [requirementRow]);
}

export async function needLine(db: SqlClient, id: string) {
  const [row] = await db.query<NeedLineRow>("select * from public.need_lines where id = $1", [id]);
  if (!row) throw new Error(`unknown need line ${id}`);
  return row;
}

/** A stored need line as the engine's draft (what lock derives from). */
export function toDraftNeedLine(row: NeedLineRow): NeedLineDraft {
  return {
    id: row.id,
    need_type: "borrow",
    purpose: row.purpose,
    named_product: row.named_product,
    named_product_id: row.named_product_id,
    amount: Number(row.amount),
    tenure_months: row.tenure_months,
    asset_price: num(row.asset_price),
    own_contribution: num(row.own_contribution),
    collateral: row.collateral,
  } as NeedLineDraft;
}

/** A locked need line, with the candidates and sources fixed at lock (what evaluation reads). */
export function toLockedNeedLine(row: NeedLineRow) {
  if (!row.candidate_products || !row.required_sources) throw new Error(`need line ${row.id} is not locked`);
  return { ...toDraftNeedLine(row), candidate_products: row.candidate_products, required_sources: row.required_sources };
}

/** The customer as the engine sees them: the case row plus the latest KYC result. */
export async function customerProfile(db: SqlClient, caseId: string): Promise<CustomerProfile> {
  const [c] = await db.query<{
    customer_type: CustomerProfile["customer_type"];
    dob: string;
    declared_monthly_income: string | null;
    declared_annual_turnover: string | null;
    kyc_passed: boolean | null;
  }>(
    `select c.customer_type, c.date_of_birth::text as dob, c.declared_monthly_income, c.declared_annual_turnover,
            (select k.passed from public.kyc_checks k where k.case_id = c.id order by k.checked_at desc limit 1) as kyc_passed
       from public.cases c where c.id = $1`,
    [caseId],
  );
  if (!c) throw new Error(`unknown case ${caseId}`);
  return {
    customer_type: c.customer_type,
    date_of_birth: c.dob,
    kyc_passed: c.kyc_passed === true,
    declared: { monthly_income: num(c.declared_monthly_income), annual_turnover: num(c.declared_annual_turnover) },
  };
}

// ---- steps -------------------------------------------------------------------

export async function startDemoSession(db: SqlClient, actor: Actor, label: string) {
  return callRpc<string>(db, "start_demo_session", { ...actor, p_label: label });
}

export type NewCase = {
  session: string;
  personaTemplate: string | null;
  customerType: CustomerProfile["customer_type"];
  dateOfBirth: string;
  declaredMonthlyIncome: number | null;
  declaredAnnualTurnover: number | null;
};

export async function openCase(db: SqlClient, actor: Actor, c: NewCase) {
  return callRpc<string>(db, "open_case", {
    ...actor,
    p_session: c.session,
    p_persona_template: c.personaTemplate,
    p_customer_type: c.customerType,
    p_date_of_birth: c.dateOfBirth,
    p_declared_monthly_income: c.declaredMonthlyIncome,
    p_declared_annual_turnover: c.declaredAnnualTurnover,
  });
}

/** Step 1: the customer's words and the need lines the RM confirmed, as a draft. */
export async function draftRequirement(
  db: SqlClient,
  actor: Actor,
  d: { caseId: string; verbatim: string; channel?: string; aiModel?: string | null; aiPromptVersion?: string | null; needLines: NeedLineDraft[] },
) {
  return callRpc<string>(db, "draft_requirement", {
    ...actor,
    p_case: d.caseId,
    p_verbatim: d.verbatim,
    p_channel: d.channel ?? "branch",
    p_ai_model: d.aiModel ?? null,
    p_ai_prompt_version: d.aiPromptVersion ?? null,
    p_need_lines: d.needLines.map(({ id: _id, ...rest }) => rest),
  });
}

/** Lock: the engine fixes each need line's candidates and required sources under the baseline policy. */
export async function lockRequirement(db: SqlClient, actor: Actor, requirementRow: string) {
  const lines = await needLinesOf(db, requirementRow);
  if (lines.length === 0) throw new Error(`requirement ${requirementRow} has no need lines`);
  const { customer_type } = await customerProfile(db, lines[0]!.case_id);
  const policy = await loadPolicy(db, baselinePolicyFile().document.version);
  const derivations = lines.map((row) => {
    const c = deriveCandidates(toDraftNeedLine(row), customer_type, policy);
    return { line_no: row.line_no, candidate_products: c.candidates, required_sources: c.requiredSources };
  });
  return callRpc<{ requirement_row_id: string; version: number; consents_carried_forward: number }>(db, "lock_requirement", {
    ...actor,
    p_requirement_row: requirementRow,
    p_derivations: derivations,
  });
}

/** Step 2: simulated PAN + Aadhaar OTP e-KYC. */
export async function recordKyc(db: SqlClient, actor: Actor, caseId: string, passed = true) {
  return callRpc<string>(db, "record_kyc", {
    ...actor,
    p_case: caseId,
    p_method: "aadhaar_otp_simulated",
    p_passed: passed,
    p_details: { pan: "verified (simulated)", aadhaar: "OTP verified (simulated)" },
  });
}

/** The plain-language notice shown before a consent (SOP §5). */
export function consentNotice(source: Source, purpose: string) {
  return {
    what: `${SOURCE_LABELS[source]} (synthetic data in this demo)`,
    why: `To evaluate your locked need: ${purpose.replace(/_/g, " ")}`,
    retention: "Kept for this demo session only",
    withdraw: "Ask your relationship manager at any time; nothing more is fetched after you withdraw",
  };
}

/** Step 3: one consent for one source, after the simulated OTP. */
export async function grantConsent(db: SqlClient, actor: Actor, needLineId: string, source: Source, validDays = 30) {
  const line = await needLine(db, needLineId);
  return callRpc<string>(db, "grant_consent", {
    ...actor,
    p_need_line: needLineId,
    p_source: source,
    p_notice: consentNotice(source, line.purpose),
    p_valid_days: validDays,
  });
}

export type FetchResult = { ok: true; fetchId: string } | { ok: false; error: string };

/**
 * Step 4: fetch one source. The database authorises the fetch first (locked
 * need, required source, active consent bound to this need line), so the
 * source is never contacted out of order; the insert re-checks.
 */
export async function fetchSource(db: SqlClient, actor: Actor, needLineId: string, source: Source, consentId: string | null): Promise<FetchResult> {
  const auth = await callRpc<{ ok: boolean; error?: string; persona_template?: string | null; session_started_at?: string }>(
    db,
    "authorise_fetch",
    { ...actor, p_need_line: needLineId, p_source: source, p_consent: consentId },
  );
  if (!auth.ok) return { ok: false, error: auth.error! };
  const answer = fetchFromSource(source, {
    personaTemplate: auth.persona_template ?? "",
    sessionStart: new Date(auth.session_started_at!).toISOString(),
  });
  if (!answer.found) return { ok: false, error: `NOT_FOUND: ${answer.reason}` };
  const r = await callRpc<{ ok: boolean; fetch_id?: string; error?: string }>(db, "record_fetch", {
    ...actor,
    p_need_line: needLineId,
    p_source: source,
    p_consent: consentId,
    p_payload: answer.payload,
  });
  return r.ok ? { ok: true, fetchId: r.fetch_id! } : { ok: false, error: r.error! };
}

/** Steps 3–4 for every required source of a locked need line. Returns consent ids by source. */
export async function consentAndFetchAll(db: SqlClient, actor: Actor, needLineId: string, reuse: Partial<Record<Source, string>> = {}) {
  const line = await needLine(db, needLineId);
  const consents: Partial<Record<Source, string>> = {};
  for (const source of (line.required_sources ?? []) as Source[]) {
    const consent = source === "bank_internal" ? null : (reuse[source] ?? (await grantConsent(db, actor, needLineId, source)));
    if (consent) consents[source] = consent;
    const r = await fetchSource(db, actor, needLineId, source, consent);
    if (!r.ok) throw new Error(r.error);
  }
  return consents;
}

/** Steps 5–6: insights and decision from what the database holds, recorded together. */
export async function evaluateNeedLine(
  db: SqlClient,
  actor: Actor,
  needLineId: string,
  opts: { policyVersion?: string; rerunOf?: string | null; asOf?: string; engineVersion?: string; fetchIds?: string[] } = {},
) {
  const line = await needLine(db, needLineId);
  const policy = await loadPolicy(db, opts.policyVersion ?? baselinePolicyFile().document.version);
  const profile = await customerProfile(db, line.case_id);
  // A re-run passes the fetches its baseline decision used, so only the policy differs.
  const fetches = await db.query<{ id: string; source: Source; fetched_at: Date | string; payload: unknown }>(
    `select id, source, fetched_at, payload from public.fetches
      where need_line_id = $1 and ($2::uuid[] is null or id = any ($2)) order by fetched_at`,
    [needLineId, opts.fetchIds ?? null],
  );
  const asOf = opts.asOf ?? new Date().toISOString();
  const { insightSheet, decision } = evaluateCase({
    needLine: toLockedNeedLine(line) as never,
    customerProfile: profile,
    fetches: fetches.map((f) => ({ id: f.id, source: f.source, fetched_at: new Date(f.fetched_at).toISOString(), payload: f.payload })) as never,
    policy,
    asOf,
  });
  const ids = await callRpc<{ insight_sheet_id: string; decision_id: string }>(db, "record_evaluation", {
    ...actor,
    p_need_line: needLineId,
    p_policy_version: policy.version,
    p_engine_version: opts.engineVersion ?? ENGINE_VERSION,
    p_as_of: asOf,
    p_insight_sheet: insightSheet,
    p_fetch_ids: fetches.map((f) => f.id),
    p_decision: decision,
    p_rerun_of: opts.rerunOf ?? null,
  });
  return { decision: decision as Decision, insightSheet: insightSheet as InsightSheet, ...ids };
}

export const ENGINE_VERSION = "engine-0.1.0";
