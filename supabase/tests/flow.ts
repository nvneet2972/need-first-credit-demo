/**
 * Test helpers over the app's own case flow (lib/server/case-flow.ts), so
 * the database tests exercise the same code the seeder and screens use.
 */
import { createHash } from "node:crypto";
import type { NeedLineDraft, Source } from "@/engine";
import type { Actor } from "@/lib/server/db";
import * as flow from "@/lib/server/case-flow";
import { baselinePolicyFile } from "@/lib/server/policy";
import { buildPersonas, type Persona, type PersonaId } from "@/sim/personas";
import { rpc, type TestDb } from "./db";

const BASELINE = baselinePolicyFile();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const POLICY_V1 = BASELINE.document as any;
export const POLICY_V1_HASH = BASELINE.contentHash;
export { createHash };

export type NeedLineRow = flow.NeedLineRow & { candidate_products: string[]; required_sources: string[] };

/** Register the baseline as the seeder does; returns the policy row id. */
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
  return flow.startDemoSession(db, actor, label);
}

export async function openCase(db: TestDb, actor: Actor, session: string, p: Persona) {
  return flow.openCase(db, actor, {
    session,
    personaTemplate: p.id,
    customerType: p.profile.customer_type,
    dateOfBirth: p.profile.date_of_birth,
    declaredMonthlyIncome: p.profile.declared.monthly_income,
    declaredAnnualTurnover: p.profile.declared.annual_turnover,
  });
}

/** The need-line fields the database stores (the engine's draft, minus the id). */
export function needLinePayload(nl: NeedLineDraft) {
  const rest: Partial<NeedLineDraft> = { ...nl };
  delete rest.id;
  return rest;
}

export async function draft(db: TestDb, actor: Actor, caseId: string, p: Persona, lines: NeedLineDraft[] = [p.needLine]) {
  return flow.draftRequirement(db, actor, { caseId, verbatim: p.says, needLines: lines });
}

/** Lock with engine-derived candidates; the lines are read back from the database. */
export async function lock(db: TestDb, actor: Actor, requirementRow: string, _p?: Persona, _lines?: NeedLineDraft[]) {
  return flow.lockRequirement(db, actor, requirementRow);
}

export async function needLineOf(db: TestDb, requirementRow: string, lineNo = 1) {
  const rows = await flow.needLinesOf(db, requirementRow);
  return rows.find((r) => r.line_no === lineNo)! as NeedLineRow;
}

export async function grant(db: TestDb, actor: Actor, needLine: string, source: Source) {
  return flow.grantConsent(db, actor, needLine, source);
}

/** The app's fetch: authorised by the database before the mock source is called. */
export async function fetchSource(db: TestDb, actor: Actor, needLine: string, source: Source, consent: string | null, _p?: Persona) {
  return (await flow.fetchSource(db, actor, needLine, source, consent)) as { ok: boolean; fetchId?: string; error?: string };
}

/** record_fetch called directly, bypassing authorise_fetch: the insert trigger is the second line of defence. */
export async function recordFetchDirect(db: TestDb, actor: Actor, needLine: string, source: Source, consent: string | null, p: Persona) {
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

export async function consentAndFetchAll(db: TestDb, actor: Actor, line: NeedLineRow, _p?: Persona, reuse: Partial<Record<Source, string>> = {}) {
  return flow.consentAndFetchAll(db, actor, line.id, reuse);
}

export async function evaluate(
  db: TestDb,
  actor: Actor,
  line: NeedLineRow,
  _p?: Persona,
  opts: { policyVersion?: string; rerunOf?: string | null } = {},
) {
  return flow.evaluateNeedLine(db, actor, line.id, { ...opts, engineVersion: "test" });
}

/** A persona from open case to recorded baseline decision. */
export async function runPersona(db: TestDb, actor: Actor, session: string, id: PersonaId) {
  const p = persona(id);
  const caseId = await openCase(db, actor, session, p);
  const req = await draft(db, actor, caseId, p);
  await lock(db, actor, req);
  await flow.recordKyc(db, actor, caseId, p.profile.kyc_passed);
  const line = await needLineOf(db, req);
  const consents = await consentAndFetchAll(db, actor, line);
  const evaluation = await evaluate(db, actor, line);
  return { p, caseId, req, line, consents, ...evaluation };
}
