import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { failure, openTestDb, rpc, RM, SEEDER, type TestDb } from "./db";
import { registerBaseline, runPersona, startSession } from "./flow";
import { runWhatIf } from "@/lib/server/decide-view";
import { factsFor, loadOfferView, recordProductConsent, requestOverride } from "@/lib/server/offer-view";
import type { Actor } from "@/lib/server/db";

const CO: Actor = { p_actor: "22222222-2222-4222-8222-222222222222", p_role: "credit_officer" };
const COMPLIANCE: Actor = { p_actor: "33333333-3333-4333-8333-333333333333", p_role: "compliance" };

let db: TestDb;
let session: string;
beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  session = await startSession(db, SEEDER);
});
afterAll(async () => db.close());

async function offer(caseId: string) {
  const v = await loadOfferView(db, caseId);
  if (v?.kind !== "ok") throw new Error("not decided");
  return v.line;
}

describe("Key Fact Statement (SOP §9)", () => {
  test.each(["p1_salaried_car", "p2_salaried_home", "p5_maker_machine"] as const)("%s: fee + every EMI is the decision's total cost", async (id) => {
    const { caseId } = await runPersona(db, RM, session, id);
    const line = await offer(caseId);
    const o = line.dc.decision.offered!;
    const f = line.options[0]!.facts;
    expect(line.options[0]!.isOffer).toBe(true);
    expect(f).toMatchObject({ product_id: o.product_id, amount: o.amount, emi: o.emi, instalments: o.tenure_months });
    expect(f.total_payable).toBe(o.total_cost);
    expect(f.total_interest).toBe(o.emi! * o.tenure_months - o.amount);
    expect(f.net_disbursed).toBe(o.amount - f.processing_fee);
    // A fee makes the APR higher than the headline rate.
    expect(f.apr).toBeGreaterThan(f.rate_annual);
  });

  test("a revolving limit has no EMI; interest only on what is drawn", async () => {
    const { caseId } = await runPersona(db, RM, session, "p4_trader_wc");
    const line = await offer(caseId);
    const od = line.dc.decision.products.find((p) => p.product_id === "business_od")!;
    const f = factsFor(line.dc, od);
    expect(f).toMatchObject({ revolving: true, emi: null, instalments: null });
    expect(f.total_payable).toBe(f.amount + f.total_interest + f.processing_fee);
  });
});

describe("product consent: No by default, Yes only with an OTP", () => {
  test("persona 1: No, then Yes with OTP; one Yes per need; a 30-day check is scheduled", async () => {
    const { caseId } = await runPersona(db, RM, session, "p1_salaried_car");
    const line = await offer(caseId);
    const d = line.dc.decisionId;
    expect(line.options.map((o) => o.evaluation.product_id)).toEqual(["car_loan", "personal_loan"]);

    expect(await failure(recordProductConsent(db, RM, caseId, d, "car_loan", "yes", false))).toMatch(/OTP/);
    expect(await failure(recordProductConsent(db, CO, caseId, d, "car_loan", "yes", true))).toMatch(/ACCESS/);
    await recordProductConsent(db, RM, caseId, d, "personal_loan", "no", false);
    const r = (await recordProductConsent(db, RM, caseId, d, "car_loan", "yes", true)) as { thirty_day_check_id: string };
    expect(r.thirty_day_check_id).toBeTruthy();
    expect(await failure(recordProductConsent(db, RM, caseId, d, "car_loan", "no", false))).toMatch(/already/);

    const after = await offer(caseId);
    expect(after.yesGiven).toBe(true);
    const yes = after.options.find((o) => o.answer?.answer === "yes")!;
    expect(yes.answer!.key_facts_sha256).toMatch(/^[0-9a-f]{64}$/);
    const [stored] = await db.query<{ ok: boolean }>(
      "select key_facts_sha256 = encode(sha256(convert_to(key_facts::text, 'UTF8')), 'hex') as ok from public.product_consents where id = $1",
      [yes.answer!.id],
    );
    expect(stored!.ok).toBe(true);
    const days = (new Date(after.checks[0]!.due_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    expect(await failure(db.query("update public.product_consents set answer = 'no'"))).toMatch(/permission denied/);
  });

  test("the key facts must be the ones the decision stores", async () => {
    const { caseId } = await runPersona(db, RM, session, "p1_salaried_car");
    const line = await offer(caseId);
    const facts = { ...line.options[0]!.facts, amount: 900000 };
    expect(
      await failure(rpc(db, "record_product_consent", { ...RM, p_decision: line.dc.decisionId, p_product: "car_loan", p_answer: "yes", p_otp_verified: true, p_key_facts: facts })),
    ).toMatch(/Key Fact Statement shown does not match/);
  });

  test("a what-if decision is never offered (D26)", async () => {
    const { caseId, line } = await runPersona(db, RM, session, "p1_salaried_car");
    const w = await runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B2": 0.35 });
    const facts = { decision_id: w.decisionId, product_id: "car_loan", amount: 522000 };
    expect(
      await failure(rpc(db, "record_product_consent", { ...RM, p_decision: w.decisionId, p_product: "car_loan", p_answer: "no", p_otp_verified: false, p_key_facts: facts })),
    ).toMatch(/what-if is never offered/);
  });
});

describe("RM override (SOP §9)", () => {
  test("choosing another eligible product takes effect at once, with a reason code and a note", async () => {
    const { caseId } = await runPersona(db, RM, session, "p1_salaried_car");
    const d = (await offer(caseId)).dc.decisionId;
    expect(await failure(requestOverride(db, RM, caseId, d, "choose_product", "personal_loan", "customer_preference", "short"))).toMatch(/note/);
    expect(await failure(requestOverride(db, RM, caseId, d, "choose_product", "personal_loan", "because" as never, "Customer prefers no hypothecation on the car"))).toMatch(/reason code/);
    expect(await failure(requestOverride(db, RM, caseId, d, "choose_product", "home_loan", "customer_preference", "Customer prefers a home loan instead"))).toMatch(/cannot add a product/);
    expect(await failure(requestOverride(db, RM, caseId, d, "raise_risk", "personal_loan", "customer_preference", "Customer prefers no hypothecation on the car"))).toMatch(/only a product the engine referred/);
    expect(await failure(requestOverride(db, RM, caseId, d, "choose_product", "car_loan", "customer_preference", "Customer prefers the car loan after all"))).toMatch(/already the offer/);

    await requestOverride(db, RM, caseId, d, "choose_product", "personal_loan", "customer_preference", "Customer prefers no hypothecation on the car");
    const line = await offer(caseId);
    expect(line.effective).toMatchObject({ productId: "personal_loan", amount: 600000 });
    expect(line.options[0]!.evaluation.product_id).toBe("personal_loan");
    expect(line.overrides[0]).toMatchObject({ status: "effective", kind: "choose_product" });

    await recordProductConsent(db, RM, caseId, d, "personal_loan", "yes", true);
    const [pc] = await db.query<{ override_id: string | null }>("select override_id from public.product_consents where decision_id = $1", [d]);
    expect(pc!.override_id).toBe(line.overrides[0]!.id);
    expect(await failure(requestOverride(db, RM, caseId, d, "choose_product", "car_loan", "other", "Customer changed their mind again"))).toMatch(/already said yes/);
  });

  test("persona 3: offering a referred product raises risk and waits for a credit officer", async () => {
    const { caseId } = await runPersona(db, RM, session, "p3_professional_lap");
    const d = (await offer(caseId)).dc.decisionId;
    expect(await failure(rpc(db, "close_case", { ...RM, p_case: caseId }))).toMatch(/refer/);
    expect(await failure(requestOverride(db, RM, caseId, d, "choose_product", "lap", "income_not_captured", "ITR shows consulting income not in the bank feed"))).toMatch(/raises risk/);

    const r = (await requestOverride(db, RM, caseId, d, "raise_risk", "lap", "income_not_captured", "ITR shows consulting income not in the bank feed")) as { override_id: string };
    let line = await offer(caseId);
    expect(line.pending?.id).toBe(r.override_id);
    expect(line.effective).toBeNull();
    expect(await failure(requestOverride(db, RM, caseId, d, "raise_risk", "personal_loan", "other", "A second request while one is pending"))).toMatch(/already waiting/);
    expect(await failure(rpc(db, "close_case", { ...RM, p_case: caseId }))).toMatch(/waiting for a credit officer/);

    expect(await failure(rpc(db, "resolve_override", { ...RM, p_override: r.override_id, p_approve: true, p_note: "fine" }))).toMatch(/only a credit officer/);
    const sameActor = { p_actor: RM.p_actor, p_role: "credit_officer" };
    expect(await failure(rpc(db, "resolve_override", { ...sameActor, p_override: r.override_id, p_approve: true, p_note: "fine" }))).toMatch(/cannot approve it/);
    await rpc(db, "resolve_override", { ...CO, p_override: r.override_id, p_approve: true, p_note: "ITR verified" });
    expect(await failure(rpc(db, "resolve_override", { ...CO, p_override: r.override_id, p_approve: false, p_note: "changed mind" }))).toMatch(/approved already/);

    line = await offer(caseId);
    expect(line.effective).toMatchObject({ productId: "lap", amount: 1500000 });
    expect(line.options.map((o) => o.evaluation.product_id)).toEqual(["lap"]);
    await recordProductConsent(db, RM, caseId, d, "lap", "yes", true);

    await rpc(db, "close_case", { ...RM, p_case: caseId });
    const [c] = await db.query<{ status: string }>("select status from public.cases where id = $1", [caseId]);
    expect(c!.status).toBe("closed");
    expect(await failure(rpc(db, "close_case", { ...RM, p_case: caseId }))).toMatch(/already closed/);
    expect(await failure(recordProductConsent(db, RM, caseId, d, "lap", "no", false))).toMatch(/closed/);

    const types = (await db.query<{ event_type: string }>("select event_type from public.audit_events where case_id = $1 order by chain_pos", [caseId])).map((e) => e.event_type);
    expect(types).toEqual(expect.arrayContaining(["override_requested", "override_approved", "product_consent_yes", "thirty_day_check_scheduled", "case_closed"]));
    const [ev] = await db.query<{ payload: Record<string, unknown> }>("select payload from public.audit_events where case_id = $1 and event_type = 'override_requested'", [caseId]);
    expect(ev!.payload.note_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(ev!.payload)).not.toContain("consulting income");
  });

  test("a rejected override leaves the referral open", async () => {
    const { caseId } = await runPersona(db, RM, session, "p4_trader_wc");
    const d = (await offer(caseId)).dc.decisionId;
    const r = (await requestOverride(db, RM, caseId, d, "raise_risk", "cash_credit", "existing_relationship", "Ten-year current account relationship")) as { override_id: string };
    await rpc(db, "resolve_override", { ...CO, p_override: r.override_id, p_approve: false, p_note: "Turnover gap unexplained" });
    const line = await offer(caseId);
    expect(line.effective).toBeNull();
    expect(line.overrides[0]!.status).toBe("rejected");
    expect(await failure(rpc(db, "close_case", { ...RM, p_case: caseId }))).toMatch(/refer/);
  });

  test("persona 6: a hard stop is never overridden; a decline closes without an answer", async () => {
    const { caseId } = await runPersona(db, RM, session, "p6_fd_defaulter");
    const d = (await offer(caseId)).dc.decisionId;
    expect(await failure(requestOverride(db, RM, caseId, d, "raise_risk", "personal_loan", "other", "Customer says the default was a bank error"))).toMatch(/hard stop/);
    await rpc(db, "close_case", { ...RM, p_case: caseId });
    const [c] = await db.query<{ status: string }>("select status from public.cases where id = $1", [caseId]);
    expect(c!.status).toBe("closed");
    expect(await db.query("select 1 from public.product_consents where case_id = $1", [caseId])).toHaveLength(0);
  });
});

describe("close and the 30-day check (SOP §9, D5)", () => {
  test("closing needs an answer to the offer; a closed case gets no new decision", async () => {
    const { caseId, line: nl } = await runPersona(db, RM, session, "p2_salaried_home");
    expect(await failure(rpc(db, "close_case", { ...RM, p_case: caseId }))).toMatch(/answer to the offer/);
    const d = (await offer(caseId)).dc.decisionId;
    await recordProductConsent(db, RM, caseId, d, "home_loan", "no", false);
    await rpc(db, "close_case", { ...RM, p_case: caseId });
    const { evaluateNeedLine } = await import("@/lib/server/case-flow");
    expect(await failure(evaluateNeedLine(db, RM, nl.id, { engineVersion: "test" }))).toMatch(/closed/);
  });

  test("compliance runs it once, only when due on the demo clock", async () => {
    const own = await startSession(db, SEEDER, "30-day run");
    const { caseId } = await runPersona(db, RM, own, "p5_maker_machine");
    const d = (await offer(caseId)).dc.decisionId;
    await recordProductConsent(db, RM, caseId, d, "term_loan_machinery", "yes", true);
    const check = (await offer(caseId)).checks[0]!;

    expect(await failure(rpc(db, "record_thirty_day_check", { ...RM, p_check: check.id, p_understood: true, p_note: "" }))).toMatch(/compliance runs it/);
    expect(await failure(rpc(db, "record_thirty_day_check", { ...COMPLIANCE, p_check: check.id, p_understood: true, p_note: "" }))).toMatch(/ORDER_VIOLATION: the 30-day check is not due/);
    expect(await failure(rpc(db, "advance_demo_clock", { ...RM, p_session: own, p_days: 61 }))).toMatch(/1 to 60/);
    expect(await rpc(db, "advance_demo_clock", { ...RM, p_session: own, p_days: 30 })).toBe(30);

    expect(await rpc(db, "record_thirty_day_check", { ...COMPLIANCE, p_check: check.id, p_understood: true, p_note: "Customer explained the EMI and tenure back" })).toEqual({ matches_need: true });
    expect(await failure(rpc(db, "record_thirty_day_check", { ...COMPLIANCE, p_check: check.id, p_understood: false, p_note: "" }))).toMatch(/recorded already/);
    const done = (await offer(caseId)).checks[0]!;
    expect(done).toMatchObject({ understood: true, matches_need: true });

    const types = (await db.query<{ event_type: string }>("select event_type from public.audit_events where demo_session_id = $1 order by chain_pos", [own])).map((e) => e.event_type);
    expect(types).toEqual(expect.arrayContaining(["demo_session_updated", "thirty_day_check_done"]));
    expect(await rpc(db, "verify_audit_chain", { p_session: own })).toBe("ok");
  });
});
