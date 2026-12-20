/**
 * Signs the browser tests in (design D22) and saves the session for every test.
 *
 * - E2E_EMAIL and E2E_PASSWORD set: signs in with that invited account. This
 *   is how the smoke test runs against the deployed URL; `npm run smoke`
 *   (scripts/smoke.ts) asks for the password and passes it in.
 * - Otherwise, on a local URL only: (re)creates the local test account
 *   e2e@demo.test with a fresh random password that is never printed, puts it
 *   on the allow-list, and signs in. globalTeardown takes it off again.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { chromium, type FullConfig } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { pgClient } from "../lib/server/db";
import { isLocalUrl } from "./helpers";

export const STATE = "e2e/.auth/state.json";
export const LOCAL_E2E_EMAIL = "e2e@demo.test";
const LOCAL_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

async function localTestAccount(): Promise<{ email: string; password: string }> {
  if (existsSync(".env.development.local") && !process.env.SUPABASE_SERVICE_ROLE_KEY) process.loadEnvFile(".env.development.local");
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !isLocalUrl(url)) throw new Error("Local E2E sign-in needs the local SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (.env.development.local).");
  const dbUrl = process.env.SUPABASE_DB_URL ?? LOCAL_DB;
  if (!isLocalUrl(dbUrl.replace(/^postgres(ql)?:/, "http:"))) throw new Error("Local E2E sign-in refuses a non-local SUPABASE_DB_URL.");
  const password = randomBytes(24).toString("base64url");
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: list, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw new Error(`Could not list local accounts: ${error.message}`);
  let id = list.users.find((u) => u.email === LOCAL_E2E_EMAIL)?.id;
  if (id) {
    const r = await admin.auth.admin.updateUserById(id, { password });
    if (r.error) throw new Error(r.error.message);
  } else {
    const r = await admin.auth.admin.createUser({ email: LOCAL_E2E_EMAIL, password, email_confirm: true });
    if (!r.data.user) throw new Error(r.error?.message ?? "could not create the local test account");
    id = r.data.user.id;
  }
  const db = await pgClient(dbUrl);
  try {
    await db.query("select public.allow_demo_user($1, $2, $3)", [id, LOCAL_E2E_EMAIL, "E2E test account"]);
  } finally {
    await db.close();
  }
  return { email: LOCAL_E2E_EMAIL, password };
}

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]!.use.baseURL!;
  const email = process.env.E2E_EMAIL;
  const creds = email
    ? { email, password: process.env.E2E_PASSWORD ?? "" }
    : isLocalUrl(baseURL)
      ? await localTestAccount()
      : null;
  if (!creds) throw new Error(`Set E2E_EMAIL (an invited demo account) to test ${baseURL}, and run it with npm run smoke.`);
  if (!creds.password) throw new Error("E2E_EMAIL is set but no password was given: run the smoke test with npm run smoke, which asks for it.");

  mkdirSync("e2e/.auth", { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL });
    await page.goto("/login");
    await page.getByLabel("Email").fill(creds.email);
    await page.getByLabel("Password").fill(creds.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname === "/", { timeout: 60_000 });
    await page.context().storageState({ path: STATE });
  } finally {
    await browser.close();
  }
}
