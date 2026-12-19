import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { actorNamer } from "@/lib/server/actor-names";
import { failure, openTestDb, rpc, type TestDb } from "./db";

/** The invite-only allow-list behind the demo login (D22). */
let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => db.close());

const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function active(userId: string) {
  return db.query<{ email: string; label: string | null }>(
    "select email, label from public.demo_users where user_id = $1 and removed_at is null",
    [userId],
  );
}

describe("allow-list", () => {
  test("an account is added with a normalised email and can be removed and re-admitted", async () => {
    await rpc(db, "allow_demo_user", { p_user_id: ALICE, p_email: "  Alice@Example.TEST ", p_label: " Alice " });
    expect(await active(ALICE)).toEqual([{ email: "alice@example.test", label: "Alice" }]);

    expect(await rpc<boolean>(db, "remove_demo_user", { p_user_id: ALICE })).toBe(true);
    expect(await active(ALICE)).toEqual([]);
    expect(await rpc<boolean>(db, "remove_demo_user", { p_user_id: ALICE })).toBe(false);

    await rpc(db, "allow_demo_user", { p_user_id: ALICE, p_email: "alice@example.test", p_label: null });
    expect(await active(ALICE)).toEqual([{ email: "alice@example.test", label: null }]);
  });

  test("re-inviting an email under a new account retires the old row", async () => {
    const OLD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const NEW = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await rpc(db, "allow_demo_user", { p_user_id: OLD, p_email: "carol@x.test", p_label: null });
    await rpc(db, "allow_demo_user", { p_user_id: NEW, p_email: "Carol@X.test", p_label: null });
    expect(await active(OLD)).toEqual([]);
    expect(await active(NEW)).toEqual([{ email: "carol@x.test", label: null }]);
    const rows = await db.query("select 1 from public.demo_users where email = 'carol@x.test' and removed_at is null");
    expect(rows).toHaveLength(1);
  });

  test("a user id and an email are required", async () => {
    expect(await failure(rpc(db, "allow_demo_user", { p_user_id: null, p_email: "x@y.test", p_label: null }))).toMatch(/INPUT:/);
    expect(await failure(rpc(db, "allow_demo_user", { p_user_id: BOB, p_email: " ", p_label: null }))).toMatch(/INPUT:/);
  });

  test.each(["anon", "authenticated"] as const)("%s can neither read the list nor change it", async (role) => {
    expect(await failure(db.query("select 1 from public.demo_users", [], role))).toMatch(/permission denied/);
    expect(await failure(rpc(db, "allow_demo_user", { p_user_id: BOB, p_email: "bob@x.test", p_label: null }, role))).toMatch(
      /permission denied/,
    );
    expect(await failure(rpc(db, "remove_demo_user", { p_user_id: ALICE }, role))).toMatch(/permission denied/);
  });

  test("the service role changes the list only through the functions", async () => {
    expect(await failure(db.query("insert into public.demo_users (user_id, email) values ($1, 'bob@x.test')", [BOB]))).toMatch(
      /permission denied/,
    );
    expect(await failure(db.query("update public.demo_users set removed_at = null"))).toMatch(/permission denied/);
    expect(await failure(db.query("delete from public.demo_users"))).toMatch(/permission denied/);
  });
});

describe("actor names on the audit trail and queue", () => {
  test("signed-in accounts show as name and role; others as before", async () => {
    await rpc(db, "allow_demo_user", { p_user_id: BOB, p_email: "bob@x.test", p_label: "Bob" });
    const who = await actorNamer(db, [`${ALICE}/rm`, `${BOB}/credit_officer`, "system:seeder"]);
    expect(who(`${ALICE}/rm`)).toBe("alice@example.test as Relationship manager");
    expect(who(`${BOB}/credit_officer`)).toBe("Bob as Credit officer");
    expect(who(`cccccccc-cccc-4ccc-8ccc-cccccccccccc/compliance`)).toBe("Unknown account as Compliance");
    expect(who("system:seeder")).toBe("Seeder (system)");
    expect(who("demo:rm")).toBe("Relationship manager");
    expect(who(null)).toBe("—");
  });
});
