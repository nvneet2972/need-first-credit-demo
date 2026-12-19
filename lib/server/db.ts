/**
 * Server-side database access. Writes go only through the SECURITY DEFINER
 * functions (D16); reads are plain SELECTs. Every statement runs as
 * service_role, the role the access migration grants.
 */
export type Row = Record<string, unknown>;

export interface SqlClient {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** Who is acting; stamped on every audit event (CF3, CF4). */
export type Actor = { p_actor: string; p_role: "rm" | "credit_officer" | "compliance" | "seeder" };

export const SEEDER: Actor = { p_actor: "system:seeder", p_role: "seeder" };

/** Encode a JS value as an untyped parameter; Postgres casts it to the function's type. */
export function encodeParam(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) {
    return `{${v.map((x) => (x === null ? "NULL" : `"${String(x).replace(/["\\]/g, "\\$&")}"`)).join(",")}}`;
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Call public.<fn>(p_name => …). */
export async function callRpc<T = unknown>(db: SqlClient, fn: string, args: Record<string, unknown>): Promise<T> {
  if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error(`bad function name ${fn}`);
  const keys = Object.keys(args);
  for (const k of keys) if (!/^p_[a-z0-9_]+$/.test(k)) throw new Error(`bad argument name ${k}`);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as result`;
  const rows = await db.query<{ result: T }>(sql, keys.map((k) => encodeParam(args[k])));
  return rows[0]!.result;
}

/** A pooled `pg` client that runs every statement as service_role. */
export async function pgClient(connectionString: string) {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString, max: 8 });
  const client: SqlClient & { close(): Promise<void>; pool: InstanceType<typeof pg.Pool> } = {
    pool,
    async query(sql, params = []) {
      const c = await pool.connect();
      try {
        await c.query("set role service_role");
        return (await c.query(sql, params)).rows;
      } finally {
        await c.query("reset role").catch(() => undefined);
        c.release();
      }
    },
    close: () => pool.end(),
  };
  return client;
}
