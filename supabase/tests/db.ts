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
import { callRpc, type Actor } from "@/lib/server/db";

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

/**
 * What Supabase sets up in its own database before any migration runs: the
 * API roles can use the public schema and get every new object by default.
 * The migrations must revoke those defaults, so the scratch database starts
 * from the same place (the access tests would prove nothing otherwise).
 */
const SUPABASE_DEFAULTS = `
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

const migrationFiles = () =>
  readdirSync(MIGRATIONS)
    .filter((x) => x.endsWith(".sql"))
    .sort()
    .map((f) => readFileSync(path.join(MIGRATIONS, f), "utf8"));

export async function openTestDb(): Promise<TestDb> {
  if (DB_URL) {
    // A scratch database on the same Postgres server, one per test file, with
    // the migrations applied: tests never touch the app's own data (the demo run).
    const { default: pg } = await import("pg");
    const name = `test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const admin = new pg.Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin.end();
    const url = new URL(DB_URL);
    url.pathname = `/${name}`;
    const pool = new pg.Pool({ connectionString: url.toString(), max: 8 });
    await pool.query(SUPABASE_DEFAULTS);
    for (const sql of migrationFiles()) await pool.query(sql);
    const dropScratch = async () => {
      await pool.end();
      const a = new pg.Client({ connectionString: DB_URL });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    };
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
      close: dropScratch,
    };
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(BOOTSTRAP);
  for (const sql of migrationFiles()) await db.exec(sql);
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

/** Call public.<fn>(p_name => …) through the app's own helper, as the given role. */
export async function rpc<T = unknown>(db: TestDb, fn: string, args: Record<string, unknown>, role: Role = "service_role") {
  return callRpc<T>({ query: (sql, params) => db.query(sql, params, role) }, fn, args);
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

export const RM: Actor = { p_actor: "11111111-1111-4111-8111-111111111111", p_role: "rm" };
export { SEEDER } from "@/lib/server/db";
