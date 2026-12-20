/**
 * npm run invite — manage the demo's invite-only accounts (design D22).
 *
 *   npm run invite -- add <email> [--label "Display name"]   create or re-admit; you type the password
 *   (in PowerShell quote the dashes: npm run invite '--' add …, or npm drops them)
 *   npm run invite -- remove <email>                          take off the allow-list (next request refused)
 *   npm run invite -- list
 *
 * Run it yourself, in your own terminal: the password is typed at a hidden
 * prompt and goes straight to Supabase Auth; it is never printed or stored.
 *
 * Locally everything comes from .env.development.local. For the cloud project,
 * set SUPABASE_URL (the project's API URL, not a secret) and pass
 * --allow-remote, so it is never changed by accident; the database connection
 * string and the service-role key are then asked for at hidden prompts, so
 * they never land in your shell history.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { askHidden } from "@/lib/hidden-prompt";
import { pgClient } from "@/lib/server/db";

const LOCAL_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "::1"];
const MIN_PASSWORD = 12;

function usage(): never {
  console.error('Usage: npm run invite -- add <email> [--label "Name"] | remove <email> | list   [--allow-remote]');
  process.exit(2);
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** The linked project's pooler address plus the database password, typed at a hidden prompt. */
async function linkedDbUrl(): Promise<string> {
  if (!existsSync("supabase/.temp/pooler-url")) return (await askHidden("Cloud database connection string (not shown): ")).trim();
  const url = new URL(readFileSync("supabase/.temp/pooler-url", "utf8").trim());
  url.password = await askHidden(`Database password for ${url.username}@${url.hostname} (not shown): `);
  url.search = "?sslmode=require&uselibpqcompat=true";
  return url.toString();
}

/** The service-role key from the Supabase CLI's own login; never printed. */
function serviceKeyFromCli(ref: string): string | null {
  const r = spawnSync("supabase", ["projects", "api-keys", "--project-ref", ref, "-o", "json"], { encoding: "utf8", shell: true });
  if (r.status !== 0 || !r.stdout.includes("[")) return null;
  try {
    const keys = JSON.parse(r.stdout.slice(r.stdout.indexOf("["))) as { name?: string; api_key?: string }[];
    return keys.find((k) => k.name === "service_role")?.api_key ?? null;
  } catch {
    return null;
  }
}

async function findAuthUser(admin: SupabaseClient, email: string): Promise<string | null> {
  for (let page = 1; page < 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Could not list accounts: ${error.message}`);
    const u = data.users.find((x) => x.email?.toLowerCase() === email);
    if (u) return u.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function main() {
  const remoteAllowed = process.argv.includes("--allow-remote");
  if (!remoteAllowed && existsSync(".env.development.local") && !process.env.SUPABASE_URL) process.loadEnvFile(".env.development.local");
  const [cmd, rawEmail] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && all[i - 1] === "--label"));
  if (!cmd || !["add", "remove", "list"].includes(cmd)) usage();

  // With --allow-remote, the linked cloud project (supabase link) supplies the
  // addresses; only the database password is typed, at a hidden prompt.
  const linkedRef = remoteAllowed && existsSync("supabase/.temp/project-ref") ? readFileSync("supabase/.temp/project-ref", "utf8").trim() : null;
  const authUrl = process.env.SUPABASE_URL || (linkedRef ? `https://${linkedRef}.supabase.co` : undefined);
  const dbUrl = process.env.SUPABASE_DB_URL || (remoteAllowed ? await linkedDbUrl() : LOCAL_DB);
  if (!authUrl) throw new Error("Set SUPABASE_URL (locally it comes from .env.development.local).");
  const remote = [new URL(authUrl).hostname, new URL(dbUrl).hostname].filter((h) => !LOCAL_HOSTS.includes(h));
  if (remote.length && !process.argv.includes("--allow-remote")) {
    throw new Error(`Refusing to change accounts on ${remote.join(", ")}: pass --allow-remote for a non-local project.`);
  }
  const serviceKey =
    cmd === "add"
      ? process.env.SUPABASE_SERVICE_ROLE_KEY || (linkedRef && serviceKeyFromCli(linkedRef)) || (await askHidden("Service-role key (not shown): ")).trim()
      : "";
  if (cmd === "add" && !serviceKey) throw new Error("A service-role key is needed to create accounts.");

  const db = await pgClient(dbUrl);
  try {
    if (cmd === "list") {
      const rows = await db.query<{ email: string; label: string | null; added_at: string; removed_at: string | null }>(
        "select email, label, added_at, removed_at from public.demo_users order by added_at",
      );
      if (!rows.length) console.log("No invited accounts yet.");
      for (const r of rows) console.log(`${r.removed_at ? "removed " : "active  "} ${r.email}${r.label ? ` (${r.label})` : ""}`);
      return;
    }

    const email = rawEmail?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) usage();

    if (cmd === "remove") {
      const rows = await db.query<{ user_id: string }>("select user_id from public.demo_users where email = $1 and removed_at is null", [email]);
      if (!rows.length) {
        console.log(`${email} is not on the allow-list.`);
        return;
      }
      for (const u of rows) await db.query("select public.remove_demo_user($1)", [u.user_id]);
      console.log(`Removed ${email}: their next request is refused.`);
      return;
    }

    // add
    const label = argValue("--label")?.trim() || null;
    const password = await askHidden(`Password for ${email} (at least ${MIN_PASSWORD} characters, not shown): `);
    if (password.length < MIN_PASSWORD) throw new Error(`The password must be at least ${MIN_PASSWORD} characters.`);
    if ((await askHidden("Type it again: ")) !== password) throw new Error("The two passwords did not match; nothing changed.");

    const admin = createClient(authUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    let userId: string;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.data.user) {
      userId = created.data.user.id;
    } else {
      const existing = await findAuthUser(admin, email);
      if (!existing) throw new Error(`Could not create ${email}: ${created.error?.message ?? "unknown error"}`);
      const updated = await admin.auth.admin.updateUserById(existing, { password });
      if (updated.error) throw new Error(`Could not set the password: ${updated.error.message}`);
      userId = existing;
    }
    await db.query("select public.allow_demo_user($1, $2, $3)", [userId, email, label]);
    console.log(`Invited ${email}${label ? ` (${label})` : ""}. They can sign in now.`);
  } finally {
    await db.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
