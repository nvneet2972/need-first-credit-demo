/**
 * npm run seed — start a fresh demo run on the local Supabase database.
 *
 * Uses SUPABASE_DB_URL, defaulting to local Supabase. A non-local database
 * needs --allow-remote, so the cloud project is never seeded by accident.
 */
import { pgClient } from "@/lib/server/db";
import { startDemoRun } from "@/sim/seed";

const LOCAL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

async function main() {
  const url = process.env.SUPABASE_DB_URL ?? LOCAL;
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host) && !process.argv.includes("--allow-remote")) {
    throw new Error(`Refusing to seed ${host}: pass --allow-remote to seed a non-local database.`);
  }
  const db = await pgClient(url);
  try {
    const run = await startDemoRun(db);
    console.log(`Demo session ${run.sessionId} on ${host}; audit chain: ${run.chain}`);
    if (run.archived.length) console.log(`Archived ${run.archived.length} earlier session(s).`);
    for (const c of run.cases) {
      const result =
        c.status === "open" ? "open at intake (live walkthrough)" : `${c.outcome}${c.offered ? ` ${c.offered.product_id} ₹${c.offered.amount.toLocaleString("en-IN")}` : ""}`;
      console.log(`  ${c.persona.padEnd(22)} ${result}`);
    }
  } finally {
    await db.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
