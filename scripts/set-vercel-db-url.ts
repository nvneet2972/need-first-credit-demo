/**
 * npm run set-db-url — store the cloud database connection string in Vercel.
 *
 * Builds the transaction-pooler URL (port 6543, encrypted) from the linked
 * project's pooler address, asks for the database password at a hidden
 * prompt, tests the connection as the app would (one transaction, role
 * service_role), and only then saves it as SUPABASE_DB_URL (Production,
 * sensitive) through the Vercel CLI. The password is never printed or
 * written to disk.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { askHidden } from "@/lib/hidden-prompt";

async function main() {
  const saved = readFileSync("supabase/.temp/pooler-url", "utf8").trim();
  const base = new URL(saved);
  if (!base.hostname.endsWith(".pooler.supabase.com")) throw new Error(`Unexpected pooler address: ${base.hostname}`);

  const password = await askHidden(`Database password for ${base.username}@${base.hostname} (not shown): `);
  if (!password) throw new Error("No password entered; nothing changed.");

  const url = new URL(saved);
  url.password = password; // URL-encodes any special characters
  url.port = "6543"; // transaction pooler: suits serverless functions
  url.search = "?sslmode=require&uselibpqcompat=true"; // encrypted
  const value = url.toString();

  process.stdout.write("Testing the connection… ");
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: value });
  try {
    await client.connect();
    await client.query("begin");
    await client.query("set local role service_role");
    const n = Number((await client.query("select count(*)::int as n from public.demo_users")).rows[0]?.n ?? 0);
    await client.query("commit");
    console.log(`ok (${n} invited account${n === 1 ? "" : "s"} in the cloud database).`);
  } catch (e) {
    console.log("failed.");
    throw new Error(`Could not connect: ${e instanceof Error ? e.message : e}. Nothing was saved.`);
  } finally {
    await client.end().catch(() => undefined);
  }

  // Replace any earlier value, then add this one; the value goes over stdin, never the command line.
  spawnSync("vercel", ["env", "rm", "SUPABASE_DB_URL", "production", "--yes"], { stdio: "ignore", shell: true });
  const add = spawnSync("vercel", ["env", "add", "SUPABASE_DB_URL", "production", "--sensitive"], {
    input: value,
    stdio: ["pipe", "ignore", "pipe"],
    shell: true,
  });
  if (add.status !== 0) throw new Error(`Vercel did not save it: ${add.stderr?.toString().replace(value, "<redacted>").trim()}`);
  console.log("Saved SUPABASE_DB_URL to Vercel (Production, sensitive). You can close this terminal.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
