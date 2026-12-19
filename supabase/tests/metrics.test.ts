/**
 * Compliance dashboard metrics (SOP §10) over one demo run: all six personas
 * seeded through the shared case flow, then Step 7 actions on top. Every
 * number is exact; each test states the delta it expects.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openTestDb, rpc, RM, SEEDER, type TestDb } from "./db";
import { registerBaseline, runPersona, startSession } from "./flow";
import { fetchSource } from "@/lib/server/case-flow";
import { runWhatIf } from "@/lib/server/decide-view";
import type { Actor } from "@/lib/server/db";
import { loadMetrics, type Metrics } from "@/lib/server/metrics";
import { recordProductConsent, requestOverride } from "@/lib/server/offer-view";
import { PERSONA_IDS, type PersonaId } from "@/sim/personas";

const CO: Actor = { p_actor: "22222222-2222-4222-8222-222222222222", p_role: "credit_officer" };
const COMPLIANCE: Actor = { p_actor: "33333333-3333-4333-8333-333333333333", p_role: "compliance" };

type Run = Awaited<ReturnType<typeof runPersona>>;

let db: TestDb;
let session: string;
const runs = {} as Record<PersonaId, Run>;

beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  session = await startSession(db, SEEDER);
  for (const id of PERSONA_IDS) runs[id] = await runPersona(db, RM, session, id);
}, 120_000);
afterAll(async () => db.close());

const metrics = () => loadMetrics(db, session);
const consentRow = (m: Metrics, key: string) => m.consents.bySource.find((g) => g.key === key);

describe("six personas, one demo run", () => {
  test("decisions by outcome: 3 offers, 2 referrals, 1 decline", async () => {
    const m = await metrics();
    expect(m.decisions.decided).toBe(6);
    expect(m.decisions.byOutcome).toEqual({ offer: 3, refer: 2, need_more_data: 0, decline: 1 });
    expect(m.decisions.referralRate).toBeCloseTo(2 / 6);
  });

  test("consents per need type, purpose and source", async () => {
    const m = await metrics();
    // One consent per required source except the bank's own records (D18): 3+4+4+5+5+3.
    expect(m.consents.total).toMatchObject({ granted: 24, active: 24, withdrawn: 0, expired: 0 });
    expect(m.consents.byNeedType).toEqual([{ key: "borrow", granted: 24, active: 24, withdrawn: 0, expired: 0 }]);
    expect(Object.fromEntries(m.consents.byPurpose.map((g) => [g.key, g.granted]))).toEqual({
      car_purchase: 3,
      home_purchase: 4,
      business_expansion: 4,
      working_capital: 5,
      machinery_purchase: 5,
      short_term_personal: 3,
    });
    expect(Object.fromEntries(m.consents.bySource.map((g) => [g.key, g.granted]))).toEqual({
      bureau: 6,
      aa_statements: 6,
      epfo_salary: 3,
      itr: 3,
      gst: 2,
      land_records: 2,
      commercial_bureau: 1,
      udyam: 1,
    });
  });

  test("bureau pulls without a borrowing need: 0 of 7, target met", async () => {
    const m = await metrics();
    // Every Borrow need pulls the credit bureau; persona 4 also pulls the commercial bureau.
    expect(m.bureau).toEqual({ pulls: 7, withoutBorrowingNeed: 0, target: 0, pass: true });
  });

  test("product-first redirects: persona 1 named a personal loan and was offered a car loan", async () => {
    const m = await metrics();
    // Named a catalog product: personas 1, 2, 3. Of those, offered something: 1 and 2 (3 is referred).
    expect(m.redirects).toEqual({ namedCatalogProduct: 3, namedAndOffered: 2, redirects: 1, rate: 0.5 });
  });

  test("no Step 7 activity yet; the chain verifies", async () => {
    const m = await metrics();
    expect(m.overrides).toMatchObject({ total: 0, decisionsOverridden: 0, overrideRate: 0 });
    expect(m.overrides.riskRaising.approvalRate).toBeNull();
    expect(m.productConsents).toEqual({ yes: 0, no: 0 });
    expect(m.thirtyDayChecks).toEqual({ scheduled: 0, done: 0, understood: 0, matchesNeed: 0 });
    expect(m.refusals).toEqual({ total: 0, bySource: [] });
    expect(m.audit.chain).toBe("ok");
    expect(m.audit.verified).toBe(true);
    expect(m.audit.events).toBeGreaterThan(0);
  });

  test("a what-if re-run changes no metric (D26)", async () => {
    const before = await metrics();
    const p1 = runs.p1_salaried_car;
    await runWhatIf(db, RM, p1.caseId, p1.line.id, { "T-FOIR-B2": 0.35 });
    await runWhatIf(db, RM, runs.p3_professional_lap.caseId, runs.p3_professional_lap.line.id, { "T-FOIR-B2": 0.6 });
    const [w] = await db.query<{ n: number }>("select count(*)::int as n from public.decisions where policy_kind = 'what_if'");
    expect(w!.n).toBe(2);

    const after = await metrics();
    // The what-ifs are themselves audited, so only the event count moves.
    expect(after.audit.events).toBeGreaterThan(before.audit.events);
    expect({ ...after, audit: { ...after.audit, events: 0 } }).toEqual({ ...before, audit: { ...before.audit, events: 0 } });
  });

  test("overrides and product consents change the right counts", async () => {
    const p1 = runs.p1_salaried_car.decision_id;
    const p3 = runs.p3_professional_lap.decision_id;
    const p4 = runs.p4_trader_wc.decision_id;
    await requestOverride(db, RM, runs.p1_salaried_car.caseId, p1, "choose_product", "personal_loan", "customer_preference", "Customer prefers no hypothecation on the car");
    const approve = (await requestOverride(db, RM, runs.p3_professional_lap.caseId, p3, "raise_risk", "lap", "income_not_captured", "ITR shows consulting income not in the bank feed")) as { override_id: string };
    await rpc(db, "resolve_override", { ...CO, p_override: approve.override_id, p_approve: true, p_note: "ITR verified" });
    const reject = (await requestOverride(db, RM, runs.p4_trader_wc.caseId, p4, "raise_risk", "cash_credit", "existing_relationship", "Ten-year current account relationship")) as { override_id: string };
    await rpc(db, "resolve_override", { ...CO, p_override: reject.override_id, p_approve: false, p_note: "Turnover gap unexplained" });

    let m = await metrics();
    expect(m.overrides.total).toBe(3);
    expect(m.overrides.byKindStatus).toEqual([
      { kind: "choose_product", status: "effective", count: 1 },
      { kind: "raise_risk", status: "approved", count: 1 },
      { kind: "raise_risk", status: "rejected", count: 1 },
    ]);
    expect(m.overrides.decisionsOverridden).toBe(3);
    expect(m.overrides.overrideRate).toBe(0.5);
    expect(m.overrides.riskRaising).toEqual({ requested: 2, pending: 0, approved: 1, rejected: 1, approvalRate: 0.5 });
    // Overrides change the offer in force, not the stored decision: outcomes and redirects stay put.
    expect(m.decisions.byOutcome).toEqual({ offer: 3, refer: 2, need_more_data: 0, decline: 1 });
    expect(m.redirects.redirects).toBe(1);

    await recordProductConsent(db, RM, runs.p1_salaried_car.caseId, p1, "personal_loan", "yes", true);
    await recordProductConsent(db, RM, runs.p2_salaried_home.caseId, runs.p2_salaried_home.decision_id, "home_loan", "no", false);
    m = await metrics();
    expect(m.productConsents).toEqual({ yes: 1, no: 1 });
    expect(m.thirtyDayChecks).toEqual({ scheduled: 1, done: 0, understood: 0, matchesNeed: 0 });

    await rpc(db, "advance_demo_clock", { ...RM, p_session: session, p_days: 30 });
    const [check] = await db.query<{ id: string }>(
      "select t.id from public.thirty_day_checks t where t.case_id = $1",
      [runs.p1_salaried_car.caseId],
    );
    await rpc(db, "record_thirty_day_check", { ...COMPLIANCE, p_check: check!.id, p_understood: true, p_note: "Customer explained the EMI back" });
    m = await metrics();
    expect(m.thirtyDayChecks).toEqual({ scheduled: 1, done: 1, understood: 1, matchesNeed: 1 });
    expect(m.audit.chain).toBe("ok");
  });

  test("a withdrawn consent and the refused fetch it causes", async () => {
    const before = await metrics();
    const p2 = runs.p2_salaried_home;
    await rpc(db, "withdraw_consent", { ...RM, p_consent: p2.consents.bureau });
    const r = await fetchSource(db, RM, p2.line.id, "bureau", p2.consents.bureau!);
    expect(r.ok).toBe(false);

    const m = await metrics();
    expect(m.consents.total).toMatchObject({ granted: 24, active: 23, withdrawn: 1, expired: 0 });
    expect(consentRow(m, "bureau")).toMatchObject({ granted: 6, active: 5, withdrawn: 1 });
    expect(m.refusals).toEqual({ total: 1, bySource: [{ source: "bureau", count: 1 }] });
    // A refused pull never reached the bureau.
    expect(m.bureau).toEqual(before.bureau);
    expect(m.audit.chain).toBe("ok");
  });
});

describe("scoped to one demo run", () => {
  test("another run's data doesn't leak in; a pull from before the lock counts against zero", async () => {
    const before = await metrics();
    const other = await startSession(db, SEEDER, "other run");
    const p1 = await runPersona(db, RM, other, "p1_salaried_car");
    await requestOverride(db, RM, p1.caseId, p1.decision_id, "choose_product", "personal_loan", "customer_preference", "Customer prefers no hypothecation on the car");
    await recordProductConsent(db, RM, p1.caseId, p1.decision_id, "personal_loan", "yes", true);

    // A bureau pull stamped before its need was locked: the guards stop this
    // through the app, so the table owner writes it directly to test the metric.
    const [locked] = await db.query<{ locked_at: Date }>("select locked_at from public.requirements where id = $1", [p1.req]);
    await db.query(
      `with actor as (select public._begin('system:seeder', 'seeder'))
       insert into public.fetches (case_id, requirement_row_id, need_line_id, consent_id, source, payload, fetched_at)
       select $1, $2, $3, $4, 'bureau', '{}', $5::timestamptz - interval '1 hour' from actor`,
      [p1.caseId, p1.req, p1.line.id, p1.consents.bureau, new Date(locked!.locked_at).toISOString()],
      "postgres",
    );

    const o = await loadMetrics(db, other);
    expect(o.decisions).toEqual({ decided: 1, byOutcome: { offer: 1, refer: 0, need_more_data: 0, decline: 0 }, referralRate: 0 });
    expect(o.consents.total.granted).toBe(3);
    expect(o.bureau).toEqual({ pulls: 2, withoutBorrowingNeed: 1, target: 0, pass: false });
    expect(o.overrides).toMatchObject({ total: 1, decisionsOverridden: 1, overrideRate: 1 });
    expect(o.productConsents).toEqual({ yes: 1, no: 0 });
    expect(o.thirtyDayChecks.scheduled).toBe(1);
    expect(o.redirects.redirects).toBe(1);

    // The first run is untouched, down to its audit event count.
    expect(await metrics()).toEqual(before);
  });
});
