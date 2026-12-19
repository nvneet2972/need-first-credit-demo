"use server";
/**
 * Steps 1–5 server actions. Each one resolves the actor (D22), checks the
 * case is in the current demo run, and calls the case flow, which is the only
 * code that writes. The database enforces the order; these checks only give
 * a clearer message first. Actions are reachable by direct POST, so none of
 * them trusts ids from the browser without checking they belong to the case.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { COLLATERAL_TYPES, CONSENTED_SOURCES, PRODUCT_IDS, PURPOSES, SOURCES, needLineDraftSchema, type NeedLineDraft, type Source } from "@/engine";
import { describeProblem, verbatimProblem } from "@/lib/intake-guard";
import { requireRole } from "@/lib/server/actor";
import { getDb } from "@/lib/server/app-db";
import {
  draftRequirement,
  evaluateNeedLine,
  fetchSource,
  grantConsent,
  lockRequirement,
  recordKyc,
} from "@/lib/server/case-flow";
import { callRpc, type SqlClient } from "@/lib/server/db";
import { currentSession, isUuid } from "@/lib/server/case-view";
import { INTAKE_MODEL, INTAKE_PROMPT_VERSION, proposeNeedLines, type FallbackReason, type Proposal } from "@/lib/server/intake-ai";

export type ActionResult = { ok: true } | { ok: false; error: string };

/** Postgres and our own errors carry a CODE: prefix the screen shows as is. */
function message(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.length > 400 ? `${m.slice(0, 400)}…` : m;
}

async function caseContext(caseId: string) {
  const actor = await requireRole("rm");
  if (!isUuid(caseId)) throw new Error("INPUT: unknown case");
  const db = await getDb();
  const session = await currentSession(db);
  const [c] = await db.query<{ demo_session_id: string }>("select demo_session_id from public.cases where id = $1", [caseId]);
  if (!c || !session || c.demo_session_id !== session.id) throw new Error("ACCESS: this case is not in the current demo run");
  return { actor, db };
}

async function lineOfCase(db: SqlClient, caseId: string, needLineId: string) {
  if (!isUuid(needLineId)) throw new Error("INPUT: unknown need line");
  const [l] = await db.query<{ id: string }>("select id from public.need_lines where id = $1 and case_id = $2", [needLineId, caseId]);
  if (!l) throw new Error("INPUT: that need line is not part of this case");
  return l.id;
}

async function run(caseId: string, fn: (ctx: Awaited<ReturnType<typeof caseContext>>) => Promise<void>): Promise<ActionResult> {
  // Refused callers (no session, wrong role, other run) return before any page is refreshed.
  let ctx: Awaited<ReturnType<typeof caseContext>>;
  try {
    ctx = await caseContext(caseId);
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  try {
    await fn(ctx);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: message(e) };
  } finally {
    revalidatePath(`/cases/${caseId}`);
  }
}

// ---- Step 1: intake ----------------------------------------------------------

export type ProposeResult =
  | { ok: true; proposal: Proposal; model: string; promptVersion: string }
  | { ok: false; reason: FallbackReason | "error"; error?: string };

/** Asks the AI for need lines. Never saves; logs the outcome (not the words) on the audit chain. */
export async function proposeIntake(caseId: string, verbatim: string): Promise<ProposeResult> {
  let ctx: Awaited<ReturnType<typeof caseContext>>;
  try {
    ctx = await caseContext(caseId);
  } catch (e) {
    return { ok: false, reason: "error", error: message(e) };
  }
  try {
    const { actor, db } = ctx;
    const r = await proposeNeedLines(verbatim);
    await callRpc(db, "record_intake_event", {
      ...actor,
      p_case: caseId,
      p_event: r.ok ? "ai_intake_proposed" : "ai_intake_fallback",
      p_details: r.ok
        ? { model: r.model, prompt_version: r.promptVersion, latency_ms: r.latencyMs, line_count: r.proposal.need_lines.length }
        : { reason: r.reason, model: INTAKE_MODEL, prompt_version: INTAKE_PROMPT_VERSION, latency_ms: r.latencyMs },
    });
    return r.ok ? { ok: true, proposal: r.proposal, model: r.model, promptVersion: r.promptVersion } : { ok: false, reason: r.reason };
  } catch (e) {
    return { ok: false, reason: "error", error: message(e) };
  }
}

const money = z.number().int().nonnegative().nullable();
const formLineSchema = z.strictObject({
  purpose: z.enum(PURPOSES),
  named_product: z.string().trim().max(120).nullable(),
  named_product_id: z.enum(PRODUCT_IDS).nullable(),
  amount: z.number().int().positive(),
  tenure_months: z.number().int().min(1).max(480).nullable(),
  asset_price: money,
  own_contribution: money,
  collateral_type: z.enum(COLLATERAL_TYPES).nullable(),
  collateral_value: money,
  collateral_stock: money,
  collateral_debtors: money,
});
export type FormLine = z.infer<typeof formLineSchema>;

const draftSchema = z.strictObject({
  verbatim: z.string(),
  lines: z.array(formLineSchema).min(1).max(6),
  ai: z.strictObject({ model: z.string().max(80), promptVersion: z.string().max(40) }).nullable(),
});

function toNeedLine(l: FormLine, i: number): NeedLineDraft {
  return needLineDraftSchema.parse({
    id: `line-${i + 1}`,
    need_type: "borrow",
    purpose: l.purpose,
    named_product: l.named_product || null,
    named_product_id: l.named_product_id,
    amount: l.amount,
    tenure_months: l.tenure_months,
    asset_price: l.asset_price,
    own_contribution: l.own_contribution,
    collateral: l.collateral_type
      ? { type: l.collateral_type, value: l.collateral_value, stock: l.collateral_stock, debtors_under_90d: l.collateral_debtors }
      : null,
  });
}

/** Saves the customer's words and the need lines the RM confirmed, as a draft. */
export async function saveDraft(caseId: string, input: z.input<typeof draftSchema>): Promise<ActionResult> {
  return run(caseId, async ({ actor, db }) => {
    const d = draftSchema.safeParse(input);
    if (!d.success) throw new Error(`INPUT: ${d.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    const problem = verbatimProblem(d.data.verbatim);
    if (problem) throw new Error(`INPUT: ${describeProblem(problem)}`);
    await draftRequirement(db, actor, {
      caseId,
      verbatim: d.data.verbatim,
      aiModel: d.data.ai?.model ?? null,
      aiPromptVersion: d.data.ai?.promptVersion ?? null,
      needLines: d.data.lines.map(toNeedLine),
    });
  });
}

export async function lockDraft(caseId: string): Promise<ActionResult> {
  return run(caseId, async ({ actor, db }) => {
    const [r] = await db.query<{ id: string }>("select id from public.requirements where case_id = $1 and status = 'draft'", [caseId]);
    if (!r) throw new Error("INPUT: there is no draft to lock");
    await lockRequirement(db, actor, r.id);
  });
}

// ---- Step 2: KYC -------------------------------------------------------------

const otpSchema = z.string().regex(/^\d{6}$/, "the OTP is 6 digits");

export async function verifyKyc(caseId: string, otp: string): Promise<ActionResult> {
  return run(caseId, async ({ actor, db }) => {
    if (!otpSchema.safeParse(otp).success) throw new Error("INPUT: the OTP is 6 digits");
    const [r] = await db.query<{ id: string }>("select id from public.requirements where case_id = $1 and status = 'locked'", [caseId]);
    if (!r) throw new Error("ORDER_VIOLATION: lock the need (step 1) before KYC");
    await recordKyc(db, actor, caseId, true);
  });
}

// ---- Steps 3–4: consent and fetch ---------------------------------------------

const consentedSource = z.enum(CONSENTED_SOURCES);
const anySource = z.enum(SOURCES);

export async function giveConsent(caseId: string, needLineId: string, source: string, otp: string): Promise<ActionResult> {
  return run(caseId, async ({ actor, db }) => {
    const line = await lineOfCase(db, caseId, needLineId);
    const s = consentedSource.parse(source);
    if (!otpSchema.safeParse(otp).success) throw new Error("INPUT: the OTP is 6 digits");
    const [k] = await db.query<{ passed: boolean }>(
      "select passed from public.kyc_checks where case_id = $1 order by checked_at desc limit 1",
      [caseId],
    );
    if (!k?.passed) throw new Error("ORDER_VIOLATION: complete KYC (step 2) before asking for consent");
    await grantConsent(db, actor, line, s);
  });
}

export async function withdrawConsent(caseId: string, consentId: string): Promise<ActionResult> {
  return run(caseId, async ({ actor, db }) => {
    if (!isUuid(consentId)) throw new Error("INPUT: unknown consent");
    const [c] = await db.query<{ id: string }>("select id from public.consents where id = $1 and case_id = $2", [consentId, caseId]);
    if (!c) throw new Error("INPUT: that consent is not part of this case");
    await callRpc(db, "withdraw_consent", { ...actor, p_consent: c.id });
  });
}

/** The consent a fetch would rely on: the newest one for this need line and source, whatever its status. */
async function newestConsent(db: SqlClient, needLineId: string, source: Source) {
  if (source === "bank_internal") return null;
  const [c] = await db.query<{ id: string }>(
    "select id from public.consents where need_line_id = $1 and source = $2 order by granted_at desc limit 1",
    [needLineId, source],
  );
  return c?.id ?? null;
}

export async function fetchData(caseId: string, needLineId: string, source: string): Promise<ActionResult> {
  return run(caseId, async ({ actor, db }) => {
    const line = await lineOfCase(db, caseId, needLineId);
    const s = anySource.parse(source);
    const r = await fetchSource(db, actor, line, s, await newestConsent(db, line, s));
    if (!r.ok) throw new Error(r.error);
  });
}

/**
 * "Try it: fetch bureau data now". The same fetch, with none of the screen's
 * gating, so the audience sees the database refuse an out-of-order call and
 * the refusal land on the audit chain (order_violation_refused).
 */
export async function tryFetchNow(caseId: string, needLineId: string, source: string): Promise<ActionResult & { fetched?: boolean }> {
  let ctx: Awaited<ReturnType<typeof caseContext>>;
  try {
    ctx = await caseContext(caseId);
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  try {
    const { actor, db } = ctx;
    const line = await lineOfCase(db, caseId, needLineId);
    const s = anySource.parse(source);
    const r = await fetchSource(db, actor, line, s, await newestConsent(db, line, s));
    return r.ok ? { ok: true, fetched: true } : { ok: false, error: r.error };
  } catch (e) {
    return { ok: false, error: message(e) };
  } finally {
    revalidatePath(`/cases/${caseId}`);
  }
}

// ---- Step 5: insights ----------------------------------------------------------

/** Computes the insight sheet (and the engine's decision, recorded with it) from what the database holds. */
export async function computeInsights(caseId: string, needLineId: string): Promise<ActionResult> {
  return run(caseId, async ({ actor, db }) => {
    const line = await lineOfCase(db, caseId, needLineId);
    await evaluateNeedLine(db, actor, line);
  });
}
