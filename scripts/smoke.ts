/**
 * npm run smoke — the read-only pre-meeting check (see e2e/smoke.spec.ts).
 *
 * Against the deployed URL set E2E_BASE_URL and E2E_EMAIL (an invited
 * account); the password is asked for here, at a hidden prompt, before
 * Playwright starts (Playwright's own setup step gets no keyboard input). It
 * reaches Playwright only through that process's environment, never the
 * command line or the shell's history.
 */
import { spawnSync } from "node:child_process";
import { askHidden } from "@/lib/hidden-prompt";

async function main() {
  const env = { ...process.env };
  if (env.E2E_EMAIL && !env.E2E_PASSWORD) {
    env.E2E_PASSWORD = await askHidden(`Password for ${env.E2E_EMAIL} (not shown): `);
    if (!env.E2E_PASSWORD) throw new Error("No password entered.");
  }
  const r = spawnSync("npx", ["playwright", "test", "e2e/smoke.spec.ts", ...process.argv.slice(2)], { stdio: "inherit", env, shell: true });
  process.exit(r.status ?? 1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
