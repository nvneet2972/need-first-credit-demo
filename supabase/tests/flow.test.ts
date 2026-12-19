import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PERSONA_IDS } from "@/sim/personas";
import { failure, openTestDb, rpc, RM, type TestDb } from "./db";
import {
  consentAndFetchAll,
  evaluate,
  fetchSource,
  lock,
  needLineOf,
  needLinePayload,
  POLICY_V1,
  POLICY_V1_HASH,
  registerBaseline,
  runPersona,
  startSession,
} from "./flow";

let db: TestDb;
let session: string;
beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  session = await startSession(db, RM);
});
afterAll(async () => db.close());

const EXPECTED = {
  p1_salaried_car: { outcome: "offer", product: "car_loan", amount: 600000 },
  p2_salaried_home: { outcome: "offer", product: "home_loan", amount: 2036000 },
  p3_professional_lap: { outcome: "refer", product: null, amount: null },
  p4_trader_wc: { outcome: "refer", product: null, amount: null },
  p5_maker_machine: { outcome: "offer", product: "term_loan_machinery", amount: 1350000 },
  p6_fd_defaulter: { outcome: "decline", product: null, amount: null },
} as const;

describe("personas through the database", () => {
  test.each(PERSONA_IDS)("%s: the stored decision matches policy v1", async (id) => {
    const run = await runPersona(db, RM, session, id);
    const [row] = await db.query<{
      outcome: string; offered_product: string | null; offered_amount: string | number | null; policy_kind: string;
      consent_ids: string[]; fetch_ids: string[];
    }>("select * from public.decisions where id = $1", [run.decision_id]);
    const e = EXPECTED[id];
    expect(row).toMatchObject({ outcome: e.outcome, offered_product: e.product, policy_kind: "baseline" });
    expect(row!.offered_amount === null ? null : Number(row!.offered_amount)).toBe(e.amount);
    // the stored chain names exactly the consents behind the fetches it read
    expect([...row!.consent_ids].sort()).toEqual(Object.values(run.consents).sort());
    expect(row!.fetch_ids).toHaveLength(run.line.required_sources.length);
  });

  test("five callers registering the baseline at once all get the same row", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => registerBaseline(db)));
    expect(new Set(ids).size).toBe(1);
  });

  test("the baseline policy is registered once and checked by content hash (D26)", async () => {
    expect(await registerBaseline(db)).toBeTruthy();
    const err = await failure(
      rpc(db, "register_baseline_policy", {
        p_actor: "system:seeder",
        p_role: "seeder",
        p_version: "v1",
        p_label: "tampered",
        p_document: POLICY_V1,
        p_content_hash: "0".repeat(64),
      }),
    );
    expect(err).toMatch(/already registered with different content/);
    const [row] = await db.query<{ content_hash: string }>("select content_hash from public.policies where version = 'v1'");
    expect(row!.content_hash).toBe(POLICY_V1_HASH);
    expect(await failure(rpc(db, "register_baseline_policy", { ...RM, p_version: "v2", p_label: "x", p_document: POLICY_V1, p_content_hash: "x" }))).toMatch(
      /only the seeding routine/,
    );
  });
});

describe("requirement versioning (eng review C3)", () => {
  test("persona 1 re-versioned from ₹6L to ₹7L: consents re-collected, new decision offers ₹6.4L (LTV binds)", async () => {
    const run = await runPersona(db, RM, session, "p1_salaried_car");
    const revised = { ...run.p.needLine, amount: 700000 };
    const v2 = await rpc<string>(db, "revise_requirement", {
      ...RM,
      p_requirement_row: run.req,
      p_change_reason: "Customer now wants ₹7 lakh",
      p_verbatim: null,
      p_need_lines: [needLinePayload(revised)],
    });
    const locked = await lock(db, RM, v2, run.p, [revised]);
    expect(locked.consents_carried_forward).toBe(0);
    const line = await needLineOf(db, v2);

    // the old consent does not stretch to the changed need
    const stale = await fetchSource(db, RM, line.id, "bureau", run.consents.bureau!, run.p);
    expect(stale.error).toMatch(/never stretched/);

    await consentAndFetchAll(db, RM, line, run.p);
    const r = await evaluate(db, RM, line, { ...run.p, needLine: revised });
    expect(r.decision.outcome).toBe("offer");
    expect(r.decision.offered).toMatchObject({ product_id: "car_loan", amount: 640000 });

    // the v1 decision stays in place, on the superseded version
    const [old] = await db.query<{ status: string }>("select status from public.requirements where id = $1", [run.req]);
    expect(old!.status).toBe("superseded");
    expect(await db.query("select 1 from public.decisions where id = $1", [run.decision_id])).toHaveLength(1);
  });

  test("an unchanged need line carries its consents forward, each audited with both versions", async () => {
    const run = await runPersona(db, RM, session, "p1_salaried_car");
    const revised = { ...run.p.needLine, tenure_months: 48 };
    const v2 = await rpc<string>(db, "revise_requirement", {
      ...RM,
      p_requirement_row: run.req,
      p_change_reason: "Shorter tenure",
      p_verbatim: null,
      p_need_lines: [needLinePayload(revised)],
    });
    const locked = await lock(db, RM, v2, run.p, [revised]);
    expect(locked.consents_carried_forward).toBe(3);
    const line = await needLineOf(db, v2);
    await consentAndFetchAll(db, RM, line, run.p, run.consents);
    const r = await evaluate(db, RM, line, { ...run.p, needLine: revised });
    expect(r.decision.offered).toMatchObject({ product_id: "car_loan", amount: 600000, tenure_months: 48 });
    const events = await db.query<{ payload: { from_requirement_row_id: string; requirement_row_id: string } }>(
      "select payload from public.audit_events where case_id = $1 and event_type = 'consent_carried_forward'",
      [run.caseId],
    );
    expect(events).toHaveLength(3);
    expect(events[0]!.payload).toMatchObject({ from_requirement_row_id: run.req, requirement_row_id: v2 });
  });

  test("a revision needs a reason, and only the locked version can be revised", async () => {
    const run = await runPersona(db, RM, session, "p2_salaried_home");
    const args = { ...RM, p_requirement_row: run.req, p_verbatim: null, p_need_lines: [needLinePayload(run.p.needLine)] };
    expect(await failure(rpc(db, "revise_requirement", { ...args, p_change_reason: " " }))).toMatch(/check constraint/);
    await rpc(db, "revise_requirement", { ...args, p_change_reason: "ok" });
    expect(await failure(rpc(db, "revise_requirement", { ...args, p_change_reason: "again" }))).toMatch(
      /only the current locked version/,
    );
  });
});

describe("case-scoped what-if policies (D26)", () => {
  test("persona 1 at T-FOIR-B2 35%: stored as a what-if re-run, ₹5.22L, baseline untouched", async () => {
    const run = await runPersona(db, RM, session, "p1_salaried_car");
    const doc = structuredClone(POLICY_V1);
    doc.thresholds["T-FOIR-B2"] = { ...doc.thresholds["T-FOIR-B2"], value: 0.35, version: 2 };
    const version = await rpc<string>(db, "create_what_if_policy", {
      ...RM,
      p_case: run.caseId,
      p_based_on: "v1",
      p_document: doc,
      p_content_hash: "wi",
    });
    expect(version).toMatch(/^v1-wi-/);
    const r = await evaluate(db, RM, run.line, run.p, { policyVersion: version, rerunOf: run.decision_id });
    expect(r.decision.offered).toMatchObject({ amount: 522000 });

    const [row] = await db.query<{ policy_kind: string; rerun_of_decision_id: string }>(
      "select policy_kind, rerun_of_decision_id from public.decisions where id = $1",
      [r.decision_id],
    );
    expect(row).toEqual({ policy_kind: "what_if", rerun_of_decision_id: run.decision_id });
    const baseline = await db.query<{ id: string }>("select id from public.baseline_decisions where need_line_id = $1", [run.line.id]);
    expect(baseline.map((b) => b.id)).toEqual([run.decision_id]);
  });

  test("a what-if may change threshold values only", async () => {
    const run = await runPersona(db, RM, session, "p1_salaried_car");
    const base = { ...RM, p_case: run.caseId, p_based_on: "v1", p_content_hash: "x" };
    const product = structuredClone(POLICY_V1);
    product.products[0].rate_annual = 0.01;
    expect(await failure(rpc(db, "create_what_if_policy", { ...base, p_document: product }))).toMatch(/threshold values only/);
    const label = structuredClone(POLICY_V1);
    label.thresholds["T-FOIR-B2"].why = "changed";
    expect(await failure(rpc(db, "create_what_if_policy", { ...base, p_document: label }))).toMatch(/value only/);
    const commission = structuredClone(POLICY_V1);
    commission.commission = 0.02;
    expect(await failure(rpc(db, "create_what_if_policy", { ...base, p_document: commission }))).toMatch(/threshold values only/);
  });

  test("a what-if belongs to its own case", async () => {
    const a = await runPersona(db, RM, session, "p1_salaried_car");
    const b = await runPersona(db, RM, session, "p1_salaried_car");
    const version = await rpc<string>(db, "create_what_if_policy", {
      ...RM,
      p_case: a.caseId,
      p_based_on: "v1",
      p_document: POLICY_V1,
      p_content_hash: "x",
    });
    expect(await failure(evaluate(db, RM, b.line, b.p, { policyVersion: version }))).toMatch(/belongs to another case/);
  });
});
