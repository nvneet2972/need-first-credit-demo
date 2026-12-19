import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openTestDb, rpc, RM, SEEDER, type TestDb } from "./db";
import { registerBaseline, runPersona, startSession } from "./flow";
import { runWhatIf } from "@/lib/server/decide-view";
import { loadOfferView, requestOverride } from "@/lib/server/offer-view";
import { loadQueue, type Queue } from "@/lib/server/queue-view";
import type { Actor } from "@/lib/server/db";

const CO: Actor = { p_actor: "22222222-2222-4222-8222-222222222222", p_role: "credit_officer" };

let db: TestDb;
let session: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  session = await startSession(db, SEEDER);
  for (const p of ["p1_salaried_car", "p2_salaried_home", "p3_professional_lap", "p4_trader_wc", "p5_maker_machine", "p6_fd_defaulter"] as const) {
    ids[p] = (await runPersona(db, RM, session, p)).caseId;
  }
});
afterAll(async () => db.close());

const where = (q: Queue, caseId: string) => ({
  waiting: q.waiting.filter((x) => x.caseId === caseId).length,
  referred: q.referred.filter((x) => x.caseId === caseId).length,
  resolved: q.resolved.filter((x) => x.caseId === caseId).length,
});

async function decisionOf(caseId: string) {
  const v = await loadOfferView(db, caseId);
  if (v?.kind !== "ok") throw new Error("not decided");
  return v.line.dc;
}

describe("referral queue (SOP §8–9)", () => {
  test("persona 3 and persona 4 are referred; offers and declines never appear", async () => {
    const q = await loadQueue(db, session);
    expect(q.waiting).toHaveLength(0);
    expect(q.resolved).toHaveLength(0);
    expect(q.referred.map((r) => r.caseId).sort()).toEqual([ids.p3_professional_lap, ids.p4_trader_wc].sort());
    expect(q.counts).toEqual({ waiting: 0, referred: 2, resolved: 0 });

    const p3 = q.referred.find((r) => r.caseId === ids.p3_professional_lap)!;
    expect(p3).toMatchObject({ lineNo: 1, purpose: expect.any(String), rejectedOverrides: 0 });
    expect(p3.amount).toBeGreaterThan(0);
    expect(p3.decideHref).toBe(`/cases/${p3.caseId}/decide?line=1`);
    expect(p3.offerHref).toBe(`/cases/${p3.caseId}/offer?line=1`);
    expect(p3.title).not.toBe("");
    expect(p3.ageMinutes).toBeGreaterThanOrEqual(0);
    expect(p3.referredProducts.map((p) => p.productId)).toContain("lap");
    // Only the reasons that referred each product, not the limit workings stored beside them;
    // on a refer outcome, together they are the decision's own reasons.
    for (const r of q.referred) {
      expect(r.decisionReasons.length).toBeGreaterThan(0);
      for (const p of r.referredProducts) expect(p.reasons.length).toBeGreaterThan(0);
      expect([...new Set(r.referredProducts.flatMap((p) => p.reasons))].sort()).toEqual([...r.decisionReasons].sort());
    }
    expect(p3.referredProducts.find((p) => p.productId === "lap")!.reasons.join(" ")).toMatch(/income conflict/);
    expect(p3.referredProducts.find((p) => p.productId === "lap")!.reasons.join(" ")).not.toMatch(/FOIR|tenure/i);

    for (const p of ["p1_salaried_car", "p2_salaried_home", "p5_maker_machine", "p6_fd_defaulter"]) expect(where(q, ids[p]!)).toEqual({ waiting: 0, referred: 0, resolved: 0 });
  });

  test("a what-if that turns persona 3's refer into an offer does not take it out of the queue", async () => {
    const dc = await decisionOf(ids.p3_professional_lap!);
    const w = await runWhatIf(db, RM, dc.caseId, dc.needLineId, { "T-INC-CONFLICT": 0.4 });
    expect(w.outcome.after).not.toBe(w.outcome.before);
    const [d] = await db.query<{ outcome: string }>("select outcome from public.decisions where id = $1", [w.decisionId]);
    expect(d!.outcome).toBe("offer");

    const q = await loadQueue(db, session);
    expect(where(q, ids.p3_professional_lap!)).toEqual({ waiting: 0, referred: 1, resolved: 0 });
    expect(q.referred.find((r) => r.caseId === ids.p3_professional_lap)!.decisionId).toBe(dc.decisionId);
  });

  test("persona 3: a raise_risk override moves it to approval; approving moves it to resolved", async () => {
    const dc = await decisionOf(ids.p3_professional_lap!);
    const note = "ITR shows consulting income not in the bank feed";
    const r = (await requestOverride(db, RM, dc.caseId, dc.decisionId, "raise_risk", "lap", "income_not_captured", note)) as { override_id: string };

    let q = await loadQueue(db, session);
    expect(where(q, ids.p3_professional_lap!)).toEqual({ waiting: 1, referred: 0, resolved: 0 });
    expect(q.counts).toEqual({ waiting: 1, referred: 1, resolved: 0 });
    const w = q.waiting[0]!;
    expect(w).toMatchObject({
      overrideId: r.override_id,
      decisionId: dc.decisionId,
      productId: "lap",
      productName: expect.any(String),
      overrideAmount: 1500000,
      reasonCode: "income_not_captured",
      reasonLabel: "Documented income the sources did not capture",
      note,
      requestedBy: RM.p_actor,
      superseded: false,
    });
    // The engine's own reasons for referring LAP, read from the stored decision.
    expect(w.referReasons).toEqual(dc.decision.reasons.map((x) => x.message));
    expect(w.referReasons.join(" ")).toMatch(/income conflict/);

    await rpc(db, "resolve_override", { ...CO, p_override: r.override_id, p_approve: true, p_note: "ITR verified" });
    q = await loadQueue(db, session);
    expect(where(q, ids.p3_professional_lap!)).toEqual({ waiting: 0, referred: 0, resolved: 1 });
    expect(q.resolved[0]).toMatchObject({ overrideId: r.override_id, status: "approved", resolvedBy: CO.p_actor, resolutionNote: "ITR verified" });
    expect(q.counts).toEqual({ waiting: 0, referred: 1, resolved: 1 });
  });

  test("a rejected override is resolved and leaves the line referred; resolved lists newest first", async () => {
    const dc = await decisionOf(ids.p4_trader_wc!);
    const r = (await requestOverride(db, RM, dc.caseId, dc.decisionId, "raise_risk", "cash_credit", "existing_relationship", "Ten-year current account relationship")) as {
      override_id: string;
    };
    expect(where(await loadQueue(db, session), ids.p4_trader_wc!)).toMatchObject({ waiting: 1, referred: 0 });
    await rpc(db, "resolve_override", { ...CO, p_override: r.override_id, p_approve: false, p_note: "Turnover gap unexplained" });

    const q = await loadQueue(db, session);
    expect(where(q, ids.p4_trader_wc!)).toEqual({ waiting: 0, referred: 1, resolved: 1 });
    expect(q.referred.find((x) => x.caseId === ids.p4_trader_wc)!.rejectedOverrides).toBe(1);
    expect(q.resolved.map((x) => x.status)).toEqual(["rejected", "approved"]);
  });

  test("a case from another demo run never appears", async () => {
    const other = await startSession(db, SEEDER, "other run");
    const { caseId } = await runPersona(db, RM, other, "p3_professional_lap");
    const q = await loadQueue(db, session);
    expect(where(q, caseId)).toEqual({ waiting: 0, referred: 0, resolved: 0 });
    const own = await loadQueue(db, other);
    expect(own.referred.map((x) => x.caseId)).toEqual([caseId]);
    expect(own.waiting).toHaveLength(0);
    expect(own.resolved).toHaveLength(0);
  });
});
