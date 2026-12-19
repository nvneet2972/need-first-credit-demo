/**
 * Test database for the supabase/ suite.
 *
 * - With SUPABASE_DB_URL set (local Supabase: `supabase start`, then
 *   `supabase db reset` to apply migrations), tests run against real
 *   Postgres through `pg`, including the concurrency test (D12).
 * - Without it, tests run on PGlite (Postgres compiled to WebAssembly) with
 *   the same migrations applied, so the SQL is exercised even before Docker
 *   is installed. Single connection only: the concurrency test is skipped.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export type Role = "service_role" | "anon" | "authenticated" | "postgres";
export type Row = Record<string, unknown>;

export interface TestDb {
  kind: "pglite" | "pg";
  /** Run one statement as a role (default service_role, the app's server key). */
  query<T = Row>(sql: string, params?: unknown[], role?: Role): Promise<T[]>;
  /** Run statements on a dedicated connection (pg only), for concurrency tests. */
  connect?(): Promise<{ query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>; release(): void }>;
  close(): Promise<void>;
}

export const DB_URL = process.env.SUPABASE_DB_URL;
const MIGRATIONS = path.join(process.cwd(), "supabase", "migrations");

/** The roles Supabase creates; PGlite starts without them. */
const BOOTSTRAP = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
`;

export async function openTestDb(): Promise<TestDb> {
  if (DB_URL) {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: DB_URL, max: 8 });
    return {
      kind: "pg",
      async query(sql, params = [], role = "service_role") {
        const client = await pool.connect();
        try {
          await client.query(`set role ${role}`);
          return (await client.query(sql, params)).rows;
        } finally {
          await client.query("reset role").catch(() => undefined);
          client.release();
        }
      },
      async connect() {
        const client = await pool.connect();
        await client.query("set role service_role");
        return {
          query: async (sql, params = []) => (await client.query(sql, params)).rows,
          release: () => {
            void client.query("reset role").finally(() => client.release());
          },
        };
      },
      close: () => pool.end(),
    };
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(BOOTSTRAP);
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(path.join(MIGRATIONS, f), "utf8"));
  }
  return {
    kind: "pglite",
    async query(sql, params = [], role = "service_role") {
      await db.exec(`set role ${role}`);
      try {
        return (await db.query(sql, params)).rows as never;
      } finally {
        await db.exec("reset role");
      }
    },
    close: () => db.close(),
  };
}

/** Encode a JS value as an untyped parameter; Postgres casts it to the function's type. */
function encode(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) {
    return `{${v.map((x) => (x === null ? "NULL" : `"${String(x).replace(/["\\]/g, "\\$&")}"`)).join(",")}}`;
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Call public.<fn>(p_name => …) as the service role, the way the app's RPCs will. */
export async function rpc<T = unknown>(db: TestDb, fn: string, args: Record<string, unknown>, role: Role = "service_role") {
  const keys = Object.keys(args);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as result`;
  const rows = await db.query<{ result: T }>(sql, keys.map((k) => encode(args[k])), role);
  return rows[0]!.result;
}

/** The error message a call fails with, or null if it succeeds. */
export async function failure(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export const RM = { p_actor: "11111111-1111-4111-8111-111111111111", p_role: "rm" } as const;
export const SEEDER = { p_actor: "system:seeder", p_role: "seeder" } as const;
