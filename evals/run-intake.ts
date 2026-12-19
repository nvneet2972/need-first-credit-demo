/**
 * The 12-case intake eval (design D11). Calls the same proposeNeedLines the
 * app uses, grades each answer against evals/intake.cases.json, and exits
 * non-zero below the bar: 6/6 persona cases, at least 5/6 edge cases, 12/12
 * schema-valid. Every run is 12 billed API calls at effort "low".
 *
 *   npm run eval:intake            (credentials: ant auth login, or ANTHROPIC_API_KEY in .env.local)
 *
 * Opus 5.5 takes no temperature, so answers can vary between runs; run it
 * more than once before trusting a borderline result.
 */
import { existsSync, readFileSync } from "node:fs";
import { proposalProblems, proposeNeedLines } from "@/lib/server/intake-ai";
import { grade, type Case } from "./grade";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const { cases } = JSON.parse(readFileSync(new URL("./intake.cases.json", import.meta.url), "utf8")) as { cases: Case[] };
// The eval grades quality; latency is reported against the app's 10 s budget separately.
const EVAL_TIMEOUT_MS = 30_000;
const APP_BUDGET_MS = 10_000;

const rows: { c: Case; pass: boolean; valid: boolean; note: string; ms: number; model: string }[] = [];
for (const c of cases) {
  const r = await proposeNeedLines(c.text, { timeoutMs: EVAL_TIMEOUT_MS });
  if (!r.ok && r.reason === "no_credentials") {
    console.error("No Anthropic credentials. Run:  ant auth login   # or set ANTHROPIC_API_KEY in .env.local");
    process.exit(2);
  }
  if (!r.ok) {
    rows.push({ c, pass: false, valid: false, note: `fallback: ${r.reason}`, ms: r.latencyMs, model: "—" });
  } else {
    const schema = proposalProblems(r.proposal);
    const problems = grade(c, r.proposal.need_lines);
    rows.push({ c, pass: problems.length === 0, valid: schema.length === 0, note: [...schema, ...problems].join("; "), ms: r.latencyMs, model: r.model });
  }
  const last = rows.at(-1)!;
  console.log(`${last.pass ? "PASS" : "FAIL"}  ${c.group.padEnd(7)} ${c.id.padEnd(24)} ${String(last.ms).padStart(6)} ms  ${last.model}  ${last.note}`);
}

const persona = rows.filter((r) => r.c.group === "persona");
const edge = rows.filter((r) => r.c.group === "edge");
const personaPass = persona.filter((r) => r.pass).length;
const edgePass = edge.filter((r) => r.pass).length;
const valid = rows.filter((r) => r.valid).length;
const slow = rows.filter((r) => r.ms > APP_BUDGET_MS).length;
const fellBack = rows.filter((r) => r.model !== "—" && !r.model.startsWith("claude-opus-5-5")).length;

console.log(`\npersona ${personaPass}/${persona.length} (need ${persona.length}) · edge ${edgePass}/${edge.length} (need 5) · schema-valid ${valid}/${rows.length} (need ${rows.length})`);
console.log(`over the app's 10 s budget: ${slow} · answered by a fallback model: ${fellBack}`);
const ok = personaPass === persona.length && edgePass >= 5 && valid === rows.length;
console.log(ok ? "PASS" : "BELOW THE BAR");
process.exit(ok ? 0 : 1);
