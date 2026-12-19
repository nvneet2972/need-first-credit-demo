/** Takes the local E2E test account off the allow-list again (see global-setup.ts). */
import { rmSync } from "node:fs";
import type { FullConfig } from "@playwright/test";
import { pgClient } from "../lib/server/db";
import { LOCAL_E2E_EMAIL, STATE } from "./global-setup";
import { isLocalUrl } from "./helpers";

export default async function globalTeardown(config: FullConfig) {
  rmSync(STATE, { force: true });
  if (process.env.E2E_EMAIL || !isLocalUrl(config.projects[0]!.use.baseURL!)) return;
  const dbUrl = process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  if (!isLocalUrl(dbUrl.replace(/^postgres(ql)?:/, "http:"))) return;
  const db = await pgClient(dbUrl);
  try {
    await db.query("select public.remove_demo_user(user_id) from public.demo_users where email = $1 and removed_at is null", [LOCAL_E2E_EMAIL]);
  } finally {
    await db.close();
  }
}
