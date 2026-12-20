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
  const url = process.env.SUPABASE_DB_URL;
  if (!url && process.env.NODE_ENV === "production") {
    return Promise.reject(new Error("CONFIG: SUPABASE_DB_URL is not set for this deployment"));
  }
  cache.__needFirstDb ??= pgClient(url ?? LOCAL_DB_URL);
  return cache.__needFirstDb;
}
