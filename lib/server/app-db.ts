/**
 * The app's database connection: one pool per server process, kept across
 * dev-server reloads. SUPABASE_DB_URL points elsewhere; the default is the
 * local Supabase stack started with `supabase start`.
 */
import "server-only";
import { pgClient, type SqlClient } from "./db";

export const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const cache = globalThis as typeof globalThis & { __needFirstDb?: Promise<SqlClient> };

export function getDb(): Promise<SqlClient> {
  cache.__needFirstDb ??= pgClient(process.env.SUPABASE_DB_URL ?? LOCAL_DB_URL);
  return cache.__needFirstDb;
}
