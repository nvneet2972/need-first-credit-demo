import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { COLLATERAL_TYPES, CONSENTED_SOURCES, CUSTOMER_TYPES, PRODUCT_IDS, PURPOSES, SOURCES } from "@/engine";
import { failure, openTestDb, rpc, RM, type TestDb } from "./db";
import { openCase, persona, startSession } from "./flow";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => db.close());

describe("catalog lists stay in sync with engine/ (D8, D21)", () => {
  test.each([
    ["catalog_sources", SOURCES],
    ["catalog_consented_sources", CONSENTED_SOURCES],
    ["catalog_products", PRODUCT_IDS],
    ["catalog_purposes", PURPOSES],
    ["catalog_customer_types", CUSTOMER_TYPES],
    ["catalog_collateral_types", COLLATERAL_TYPES],
  ])("%s", async (fn, list) => {
    expect(await rpc<string[]>(db, fn, {})).toEqual([...list]);
  });
});

describe("access model (CF1, D16)", () => {
  const TABLES = [
    "demo_sessions", "cases", "requirements", "requirement_texts", "need_lines", "kyc_checks", "consents",
    "consent_links", "fetches", "policies", "insight_sheets", "decisions", "audit_events", "baseline_decisions",
    "overrides", "product_consents", "thirty_day_checks", "demo_users",
  ];

  test.each(["anon", "authenticated"] as const)("%s can read no table or view", async (role) => {
    for (const t of TABLES) {
      expect(await failure(db.query(`select 1 from public.${t} limit 1`, [], role)), t).toMatch(/permission denied/);
    }
  });

  test.each(["anon", "authenticated"] as const)("%s can call no function, not even the verifier", async (role) => {
    expect(await failure(rpc(db, "verify_audit_chain", { p_session: crypto.randomUUID() }, role))).toMatch(/permission denied/);
    expect(await failure(rpc(db, "start_demo_session", { ...RM, p_label: "x" }, role))).toMatch(/permission denied/);
    expect(await failure(rpc(db, "catalog_sources", {}, role))).toMatch(/permission denied/);
  });

  test("the service role reads tables but writes only through the functions", async () => {
    const session = await startSession(db, RM);
    expect(await db.query("select id from public.demo_sessions where id = $1", [session])).toHaveLength(1);
    expect(await failure(db.query("insert into public.demo_sessions (label, created_by) values ('x', 'y')"))).toMatch(
      /permission denied/,
    );
    expect(await failure(db.query("update public.cases set status = 'closed'"))).toMatch(/permission denied/);
    expect(await failure(db.query("delete from public.decisions"))).toMatch(/permission denied/);
    expect(
      await failure(
        db.query(
          "insert into public.audit_events (demo_session_id, chain_pos, event_type, created_at, prev_hash, row_hash) values ($1, 1, 'forged', now(), '', '')",
          [session],
        ),
      ),
    ).toMatch(/permission denied/);
  });

  test("internal helpers are not callable, even by the service role", async () => {
    expect(await failure(db.query("select public._begin('x', 'rm')"))).toMatch(/permission denied/);
    expect(await failure(db.query("select public._audit(gen_random_uuid(), null, 'forged', '{}')"))).toMatch(/permission denied/);
  });

  test("every write needs a known role; the seeder identity is fixed (CF4)", async () => {
    expect(await failure(rpc(db, "start_demo_session", { p_actor: "u1", p_role: "admin", p_label: "x" }))).toMatch(/ACCESS: unknown role/);
    expect(await failure(rpc(db, "start_demo_session", { p_actor: "", p_role: "rm", p_label: "x" }))).toMatch(/ACCESS: an actor/);
    expect(await failure(rpc(db, "start_demo_session", { p_actor: "u1", p_role: "seeder", p_label: "x" }))).toMatch(/system:seeder/);
    expect(await failure(rpc(db, "start_demo_session", { p_actor: "system:seeder", p_role: "rm", p_label: "x" }))).toMatch(/system:seeder/);
  });

  test("an archived session takes no new cases", async () => {
    const session = await startSession(db, RM);
    await rpc(db, "archive_demo_session", { ...RM, p_session: session });
    expect(await failure(openCase(db, RM, session, persona("p1_salaried_car")))).toMatch(/archived/);
  });
});
