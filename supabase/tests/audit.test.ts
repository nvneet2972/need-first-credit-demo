import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DB_URL, failure, openTestDb, rpc, RM, SEEDER, type TestDb } from "./db";
import { draft, openCase, persona, registerBaseline, runPersona, startSession } from "./flow";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
});
afterAll(async () => db.close());

const verify = (session: string) => rpc<string>(db, "verify_audit_chain", { p_session: session });

type Ev = { chain_pos: string | number; event_type: string; actor_user_id: string; acting_role: string; payload: Record<string, unknown> };

describe("hash-chained audit (D15, D19, D26, CF3, CF5)", () => {
  test("a full persona run writes a gap-free chain that verifies", async () => {
    const session = await startSession(db, RM);
    const run = await runPersona(db, RM, session, "p1_salaried_car");
    expect(await verify(session)).toBe("ok");
    const events = await db.query<Ev>("select * from public.audit_events where demo_session_id = $1 order by chain_pos", [session]);
    expect(events.map((e) => Number(e.chain_pos))).toEqual(events.map((_, i) => i + 1));
    expect(events.map((e) => e.event_type)).toEqual([
      "demo_session_started",
      "case_opened",
      "requirement_drafted",
      "verbatim_text_stored",
      "need_line_recorded",
      "requirement_locked",
      "kyc_checked",
      "consent_granted",
      "data_fetched",
      "consent_granted",
      "data_fetched",
      "consent_granted",
      "data_fetched",
      "insights_computed",
      "decision_recorded",
      "case_decided",
    ]);
    expect(new Set(events.map((e) => `${e.actor_user_id}/${e.acting_role}`))).toEqual(new Set([`${RM.p_actor}/rm`]));
    const decided = events.find((e) => e.event_type === "decision_recorded")!;
    expect(decided.payload).toMatchObject({ id: run.decision_id, outcome: "offer", offered_amount: 600000 });
  });

  test("the customer's words never enter the audit log, only their hash (D20)", async () => {
    const session = await startSession(db, RM);
    const p = persona("p3_professional_lap");
    const caseId = await openCase(db, RM, session, p);
    const req = await draft(db, RM, caseId, p);
    const rows = await db.query<{ t: string }>("select payload::text as t from public.audit_events where demo_session_id = $1", [session]);
    expect(rows.some((r) => r.t.includes("clinic"))).toBe(false);
    const hash = createHash("sha256").update(p.says, "utf8").digest("hex");
    expect(rows.some((r) => r.t.includes(hash))).toBe(true);
    await rpc(db, "erase_verbatim_text", { ...RM, p_requirement_row: req });
    expect(await db.query("select 1 from public.requirement_texts where requirement_row_id = $1", [req])).toHaveLength(0);
    expect(await verify(session)).toBe("ok");
  });

  test("seeded events carry the system:seeder identity (CF4)", async () => {
    const session = await startSession(db, SEEDER, "seeded");
    const rows = await db.query<{ actor_user_id: string; acting_role: string }>(
      "select actor_user_id, acting_role from public.audit_events where demo_session_id = $1",
      [session],
    );
    expect(rows).toEqual([{ actor_user_id: "system:seeder", acting_role: "seeder" }]);
  });

  test("the row hash can be recomputed outside the database (hash_v 1)", async () => {
    const session = await startSession(db, RM);
    const [r] = await db.query<{
      prev_hash: string; chain_pos: string | number; case_id: string | null; event_type: string; p: string;
      actor_user_id: string; acting_role: string; ts: string; row_hash: string;
    }>(
      `select prev_hash, chain_pos, case_id, event_type, payload::text as p, actor_user_id, acting_role,
              to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as ts, row_hash
         from public.audit_events where demo_session_id = $1 and chain_pos = 1`,
      [session],
    );
    const input = [r!.prev_hash, String(r!.chain_pos), r!.case_id ?? "-", r!.event_type, r!.p, r!.actor_user_id, r!.acting_role, r!.ts].join("|");
    expect(createHash("sha256").update(input, "utf8").digest("hex")).toBe(r!.row_hash);
    expect(r!.prev_hash).toBe("GENESIS");
  });

  test("update, delete and truncate are refused, even for the database owner", async () => {
    const session = await startSession(db, RM);
    for (const sql of [
      "update public.audit_events set event_type = 'x' where demo_session_id = $1",
      "delete from public.audit_events where demo_session_id = $1",
    ]) {
      expect(await failure(db.query(sql, [session], "postgres"))).toMatch(/IMMUTABLE: audit_events is append-only/);
    }
    expect(await failure(db.query("truncate public.audit_events cascade", [], "postgres"))).toMatch(/IMMUTABLE/);
    expect(
      await failure(db.query("update public.demo_sessions set chain_head_pos = 0 where id = $1", [session], "postgres")),
    ).toMatch(/chain head changes only/);
    expect(await verify(session)).toBe("ok");
  });

  test("tampering is detected: an edited row, and a deleted tail row", async () => {
    const session = await startSession(db, RM);
    await runPersona(db, RM, session, "p6_fd_defaulter");
    expect(await verify(session)).toBe("ok");

    // Simulate a database owner bypassing the guards (the stated limit).
    const owner = (sql: string, params: unknown[] = []) => db.query(sql, params, "postgres");
    await owner("alter table public.audit_events disable trigger audit_events_no_update_delete");
    try {
      await owner(`update public.audit_events set payload = payload || '{"outcome":"offer"}' where demo_session_id = $1 and event_type = 'decision_recorded'`, [session]);
      expect(await verify(session)).toMatch(/^broken at chain_pos \d+: row_hash does not match/);
    } finally {
      await owner("alter table public.audit_events enable trigger audit_events_no_update_delete");
    }

    const tail = await startSession(db, RM);
    await runPersona(db, RM, tail, "p5_maker_machine");
    await db.query("alter table public.audit_events disable trigger audit_events_no_update_delete", [], "postgres");
    try {
      await db.query(
        "delete from public.audit_events where demo_session_id = $1 and chain_pos = (select max(chain_pos) from public.audit_events where demo_session_id = $1)",
        [tail],
        "postgres",
      );
      expect(await rpc<string>(db, "verify_audit_chain", { p_session: tail })).toMatch(/^head mismatch/);
    } finally {
      await db.query("alter table public.audit_events enable trigger audit_events_no_update_delete", [], "postgres");
    }
  });

  test.skipIf(!DB_URL)("5 concurrent transactions on one session: no deadlock, chain verifies (D15)", async () => {
    const session = await startSession(db, RM);
    const p = persona("p1_salaried_car");
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        const c = await db.connect!();
        try {
          await c.query("begin");
          const [{ id }] = (await c.query<{ id: string }>(
            "select public.open_case(p_actor => $1, p_role => 'rm', p_session => $2, p_persona_template => 'p1', p_customer_type => 'salaried', p_date_of_birth => $3, p_declared_monthly_income => 90000, p_declared_annual_turnover => null) as id",
            [RM.p_actor, session, p.profile.date_of_birth],
          )) as [{ id: string }];
          await c.query(
            "select public.draft_requirement(p_actor => $1, p_role => 'rm', p_case => $2, p_verbatim => $3, p_channel => 'branch', p_ai_model => null, p_ai_prompt_version => null, p_need_lines => $4)",
            [RM.p_actor, id, p.says, JSON.stringify([{ ...p.needLine, id: undefined }])],
          );
          await c.query("commit");
        } catch (e) {
          await c.query("rollback");
          throw e;
        } finally {
          c.release();
        }
      }),
    );
    expect(await verify(session)).toBe("ok");
    const [{ n }] = (await db.query<{ n: string }>("select count(*) as n from public.audit_events where demo_session_id = $1", [session])) as [{ n: string }];
    expect(Number(n)).toBe(1 + 5 * 4);
  });
});
