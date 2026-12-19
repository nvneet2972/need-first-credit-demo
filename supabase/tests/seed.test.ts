import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PERSONA_IDS } from "@/sim/personas";
import { LIVE_PERSONA, startDemoRun } from "@/sim/seed";
import { openTestDb, rpc, type TestDb } from "./db";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => db.close());

const EXPECTED = {
  p2_salaried_home: { outcome: "offer", offered: { product_id: "home_loan", amount: 2036000 } },
  p3_professional_lap: { outcome: "refer", offered: null },
  p4_trader_wc: { outcome: "refer", offered: null },
  p5_maker_machine: { outcome: "offer", offered: { product_id: "term_loan_machinery", amount: 1350000 } },
  p6_fd_defaulter: { outcome: "decline", offered: null },
};

describe("starting a demo run (design: Demo sessions)", () => {
  test("six cases: persona 1 open at intake, personas 2–6 decided through the real flow", async () => {
    const run = await startDemoRun(db, { label: "seed test" });
    expect(run.chain).toBe("ok");
    expect(run.cases.map((c) => c.persona)).toEqual([...PERSONA_IDS]);

    const live = run.cases.find((c) => c.persona === LIVE_PERSONA)!;
    expect(live.status).toBe("open");
    expect(await db.query("select 1 from public.requirements where case_id = $1", [live.caseId])).toHaveLength(0);

    for (const [persona, e] of Object.entries(EXPECTED)) {
      const c = run.cases.find((x) => x.persona === persona)!;
      expect({ persona, outcome: c.outcome, offered: c.offered }).toEqual({ persona, ...e });
      const [row] = await db.query<{ status: string }>("select status from public.cases where id = $1", [c.caseId]);
      expect(row!.status).toBe("decided");
    }

    // Every seeded event carries the seeder identity, and fetches name their consents.
    const actors = await db.query<{ a: string }>(
      "select distinct actor_user_id || '/' || acting_role as a from public.audit_events where demo_session_id = $1",
      [run.sessionId],
    );
    expect(actors.map((r) => r.a)).toEqual(["system:seeder/seeder"]);
    const unconsented = await db.query(
      `select f.source from public.fetches f join public.cases c on c.id = f.case_id
        where c.demo_session_id = $1 and f.consent_id is null and f.source <> 'bank_internal'`,
      [run.sessionId],
    );
    expect(unconsented).toHaveLength(0);
  });

  test("a new run archives the previous one, whose chain still verifies", async () => {
    const first = await startDemoRun(db, { label: "first" });
    const second = await startDemoRun(db, { label: "second" });
    expect(second.archived).toContain(first.sessionId);
    const active = await db.query<{ id: string }>(
      "select id from public.demo_sessions where archived_at is null and created_by = 'system:seeder'",
    );
    expect(active.map((r) => r.id)).toEqual([second.sessionId]);
    expect(await rpc(db, "verify_audit_chain", { p_session: first.sessionId })).toBe("ok");
    expect(await db.query("select 1 from public.cases where demo_session_id = $1", [first.sessionId])).toHaveLength(6);
  });
});
