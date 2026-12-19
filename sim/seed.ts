/**
 * Start a demo run (design: "Demo sessions"). Archives the earlier demo runs
 * (hidden, never deleted; their chains still verify), starts a fresh one, and
 * instantiates the six persona templates under it:
 *  - persona 1 is opened and left at intake, for the live walkthrough;
 *  - personas 2–6 are driven to a recorded decision through the same case
 *    flow, triggers and engine as a live run, acting as system:seeder (CF4).
 */
import { buildPersonas, PERSONA_IDS, type PersonaId } from "@/sim/personas";
import { callRpc, SEEDER, type SqlClient } from "@/lib/server/db";
import { ensureBaselinePolicy } from "@/lib/server/policy";
import {
  consentAndFetchAll,
  draftRequirement,
  evaluateNeedLine,
  lockRequirement,
  needLinesOf,
  openCase,
  recordKyc,
  startDemoSession,
} from "@/lib/server/case-flow";

/** Left at intake so the RM can take it end to end, live. */
export const LIVE_PERSONA: PersonaId = "p1_salaried_car";

export type SeededCase = {
  persona: PersonaId;
  caseId: string;
  status: "open" | "decided";
  outcome?: string;
  offered?: { product_id: string; amount: number } | null;
};

export async function startDemoRun(db: SqlClient, opts: { label?: string; archivePrevious?: boolean } = {}) {
  await ensureBaselinePolicy(db);

  const archived: string[] = [];
  if (opts.archivePrevious ?? true) {
    // Demo runs replace earlier demo runs: sessions the seeder started.
    const active = await db.query<{ id: string }>(
      "select id from public.demo_sessions where archived_at is null and created_by = $1 order by started_at",
      [SEEDER.p_actor],
    );
    for (const { id } of active) {
      await callRpc(db, "archive_demo_session", { ...SEEDER, p_session: id });
      archived.push(id);
    }
  }

  const sessionId = await startDemoSession(db, SEEDER, opts.label ?? `Demo run ${new Date().toISOString().slice(0, 16).replace("T", " ")}`);
  const [{ started_at }] = (await db.query<{ started_at: Date | string }>("select started_at from public.demo_sessions where id = $1", [
    sessionId,
  ])) as [{ started_at: Date | string }];
  const personas = buildPersonas(new Date(started_at).toISOString());

  const cases: SeededCase[] = [];
  for (const id of PERSONA_IDS) {
    const p = personas[id];
    const caseId = await openCase(db, SEEDER, {
      session: sessionId,
      personaTemplate: id,
      customerType: p.profile.customer_type,
      dateOfBirth: p.profile.date_of_birth,
      declaredMonthlyIncome: p.profile.declared.monthly_income,
      declaredAnnualTurnover: p.profile.declared.annual_turnover,
    });
    if (id === LIVE_PERSONA) {
      cases.push({ persona: id, caseId, status: "open" });
      continue;
    }

    const req = await draftRequirement(db, SEEDER, { caseId, verbatim: p.says, needLines: [p.needLine] });
    await lockRequirement(db, SEEDER, req);
    await recordKyc(db, SEEDER, caseId, p.profile.kyc_passed);
    const decisions = [];
    for (const line of await needLinesOf(db, req)) {
      await consentAndFetchAll(db, SEEDER, line.id);
      decisions.push(await evaluateNeedLine(db, SEEDER, line.id));
    }
    const d = decisions[0]!.decision;
    cases.push({
      persona: id,
      caseId,
      status: "decided",
      outcome: d.outcome,
      offered: d.offered ? { product_id: d.offered.product_id, amount: d.offered.amount } : null,
    });
  }

  const chain = await callRpc<string>(db, "verify_audit_chain", { p_session: sessionId });
  if (chain !== "ok") throw new Error(`seeded session ${sessionId} does not verify: ${chain}`);
  return { sessionId, archived, cases, chain };
}
