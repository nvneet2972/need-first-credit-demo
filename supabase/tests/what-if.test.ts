import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { failure, openTestDb, RM, SEEDER, type TestDb } from "./db";
import { registerBaseline, runPersona, startSession } from "./flow";
import { listCases, loadCaseView } from "@/lib/server/case-view";
import { loadDecideView, runWhatIf } from "@/lib/server/decide-view";

let db: TestDb;
let session: string;
beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  session = await startSession(db, SEEDER); // demo runs are the seeder's; the app reads only those
});
afterAll(async () => db.close());

describe("what-if re-runs on stored decisions (D26)", () => {
  test("persona 1: T-FOIR-B2 50% → 35% turns ₹6.0L into ₹5.22L, FOIR now binds", async () => {
    const { caseId, line } = await runPersona(db, RM, session, "p1_salaried_car");
    const w = await runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B2": 0.35 });
    expect(w.policyVersion).toMatch(new RegExp(`^v1-wi-${caseId.slice(0, 8)}-1$`));
    expect(w.changed).toEqual([expect.objectContaining({ id: "T-FOIR-B2", from: 0.5, to: 0.35, version: 2 })]);
    expect(w.rows).toContainEqual({ product: "Car loan", before: "Offer ₹6.0L", after: "Offer ₹5.22L", note: "FOIR limit now binds" });
    expect(w.outcome).toEqual({ before: "Offer (in-principle)", after: "Offer (in-principle)" });
  });

  test("persona 3: raising the income-conflict threshold to 40% turns the refer into an offer", async () => {
    const { caseId, line } = await runPersona(db, RM, session, "p3_professional_lap");
    const w = await runWhatIf(db, RM, caseId, line.id, { "T-INC-CONFLICT": 0.4 });
    expect(w.outcome).toEqual({ before: "Refer to credit officer", after: "Offer (in-principle)" });
  });

  test("the baseline decision is untouched; the re-run is stored, linked, and uses the same fetches and as-of", async () => {
    const { caseId, line } = await runPersona(db, RM, session, "p1_salaried_car");
    const [base] = await db.query<{ id: string; outcome: string; offered_amount: string; as_of: Date; fetch_ids: string[] }>(
      "select id, outcome, offered_amount, as_of, fetch_ids from public.decisions where need_line_id = $1 and policy_kind = 'baseline'",
      [line.id],
    );
    const w = await runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B2": 0.35 });
    const second = await runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B2": 0.3 });
    expect(second.policyVersion).toMatch(/-2$/);

    const rows = await db.query<{ id: string; policy_kind: string; rerun_of_decision_id: string | null; offered_amount: string; as_of: Date; fetch_ids: string[] }>(
      "select id, policy_kind, rerun_of_decision_id, offered_amount, as_of, fetch_ids from public.decisions where need_line_id = $1 order by created_at",
      [line.id],
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ id: base!.id, policy_kind: "baseline", rerun_of_decision_id: null, });
    expect(String(rows[0]!.offered_amount)).toBe(String(base!.offered_amount));
    for (const r of rows.slice(1)) {
      expect(r).toMatchObject({ policy_kind: "what_if", rerun_of_decision_id: base!.id });
      expect(new Date(r.as_of).toISOString()).toBe(new Date(base!.as_of).toISOString());
      expect([...r.fetch_ids].sort()).toEqual([...base!.fetch_ids].sort());
    }
    expect(Number(rows.find((r) => r.id === w.decisionId)!.offered_amount)).toBe(522000);

    // A what-if never moves the case's status or its baseline view.
    const [c] = await db.query<{ status: string }>("select status from public.cases where id = $1", [caseId]);
    expect(c!.status).toBe("decided");
  });

  test("refuses out-of-range values, non-editable thresholds, no-op what-ifs and another case's line", async () => {
    const { caseId, line } = await runPersona(db, RM, session, "p1_salaried_car");
    const other = await runPersona(db, RM, session, "p5_maker_machine");
    expect(await failure(runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B2": 5 }))).toMatch(/between/);
    expect(await failure(runWhatIf(db, RM, caseId, line.id, { "T-AGE-MIN": 18 } as never))).toMatch(/cannot be changed/);
    expect(await failure(runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B2": 0.5 }))).toMatch(/at least one/);
    expect(await failure(runWhatIf(db, RM, caseId, other.line.id, { "T-FOIR-B2": 0.35 }))).toMatch(/another case/);
    expect(await db.query("select 1 from public.policies where case_id = $1", [caseId])).toHaveLength(0);
  });

  test("the Step 6 view reads the stored baseline decision and lists what-ifs", async () => {
    const { caseId, line } = await runPersona(db, RM, session, "p2_salaried_home");
    await runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B1": 0.3 });
    const v = await loadDecideView(db, caseId);
    expect(v?.kind).toBe("ok");
    if (v?.kind !== "ok") return;
    expect(v.dc.decision.policy_version).toBe("v1");
    expect(v.dc.verbatim).toBe("We want to buy a flat for 50 lakh, we have 12 lakh saved.");
    expect(v.dc.consents.map((c) => c.source).sort()).toEqual([...line.required_sources].sort());
    expect(v.whatIfs).toHaveLength(1);
    expect(v.whatIfs[0]!.changed.map((c) => c.id)).toEqual(["T-FOIR-B1"]);

    // Steps 1–5 and the case list still show the baseline, never the what-if (D26).
    const cv = await loadCaseView(db, caseId);
    expect(cv!.lines[0]!.sheet!.policy_version).toBe("v1");
    expect(cv!.lines[0]!.outcome).toBe(v.dc.decision.outcome);
    const item = (await listCases(db, session)).find((c) => c.id === caseId)!;
    expect(item.lines[0]).toMatchObject({ outcome: v.dc.decision.outcome, offered_amount: v.dc.decision.offered?.amount ?? null });
    expect(await loadDecideView(db, caseId, 2)).toMatchObject({ kind: "not_decided" });
  });
});
