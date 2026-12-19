"use server";
/**
 * Step 7 server actions (SOP §9). Each resolves the actor and the role the
 * SOP gives the job, checks the case is in the current demo run and that ids
 * from the browser belong to it, then calls one database function. The
 * database enforces the rules; these checks only give a clearer message.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PRODUCT_IDS } from "@/engine";
import { requireRole, type Role } from "@/lib/server/actor";
import { getDb } from "@/lib/server/app-db";
import { currentSession } from "@/lib/server/case-view";
import { callRpc } from "@/lib/server/db";
import { OVERRIDE_REASONS, recordProductConsent, requestOverride, type OverrideReason } from "@/lib/server/offer-view";

export type ActionResult = { ok: true } | { ok: false; error: string };

const uuid = z.string().uuid();
const otp = z.string().regex(/^\d{6}$/, "the OTP is 6 digits");

function message(e: unknown): string {
  if (e instanceof z.ZodError) return `INPUT: ${e.issues.map((i) => i.message).join("; ")}`;
  const m = e instanceof Error ? e.message : String(e);
  return m.length > 400 ? `${m.slice(0, 400)}…` : m;
}

async function run(caseId: unknown, roles: Role[], fn: (ctx: { actor: Awaited<ReturnType<typeof requireRole>>; db: Awaited<ReturnType<typeof getDb>>; caseId: string; sessionId: string }) => Promise<void>): Promise<ActionResult> {
  const id = uuid.safeParse(caseId);
  if (!id.success) return { ok: false, error: "INPUT: unknown case" };
  let actor: Awaited<ReturnType<typeof requireRole>>;
  try {
    actor = await requireRole(...roles);
  } catch (e) {
    return { ok: false, error: message(e) };
  }
  try {
    const db = await getDb();
    const session = await currentSession(db);
    const [c] = await db.query<{ demo_session_id: string }>("select demo_session_id from public.cases where id = $1", [id.data]);
    if (!c || !session || c.demo_session_id !== session.id) throw new Error("ACCESS: this case is not in the current demo run");
    await fn({ actor, db, caseId: id.data, sessionId: session.id });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: message(e) };
  } finally {
    revalidatePath(`/cases/${id.data}/offer`);
    revalidatePath(`/cases/${id.data}`);
    revalidatePath("/");
    revalidatePath("/queue");
    revalidatePath("/compliance");
  }
}

const answerSchema = z
  .object({
    caseId: uuid,
    decisionId: uuid,
    productId: z.enum(PRODUCT_IDS),
    answer: z.enum(["yes", "no"]),
    otp: otp.optional(),
  })
  .strict()
  .refine((a) => a.answer === "no" || a.otp !== undefined, { message: "a Yes is confirmed by the customer's OTP" });

/** The customer's answer for one product: "No" by default, "Yes" only with an OTP. */
export async function answerProduct(raw: unknown): Promise<ActionResult> {
  const p = answerSchema.safeParse(raw);
  if (!p.success) return { ok: false, error: message(p.error) };
  const a = p.data;
  return run(a.caseId, ["rm"], ({ actor, db, caseId }) =>
    recordProductConsent(db, actor, caseId, a.decisionId, a.productId, a.answer, a.answer === "yes").then(() => undefined),
  );
}

const overrideSchema = z
  .object({
    caseId: uuid,
    decisionId: uuid,
    kind: z.enum(["choose_product", "raise_risk"]),
    productId: z.enum(PRODUCT_IDS),
    reason: z.enum(Object.keys(OVERRIDE_REASONS) as [OverrideReason, ...OverrideReason[]]),
    note: z.string().trim().min(10, "the note needs at least 10 characters").max(500),
  })
  .strict();

/** An RM override: a reason code and a note, always (SOP §9). */
export async function askOverride(raw: unknown): Promise<ActionResult> {
  const p = overrideSchema.safeParse(raw);
  if (!p.success) return { ok: false, error: message(p.error) };
  const o = p.data;
  return run(o.caseId, ["rm"], ({ actor, db, caseId }) =>
    requestOverride(db, actor, caseId, o.decisionId, o.kind, o.productId, o.reason, o.note).then(() => undefined),
  );
}

const resolveSchema = z.object({ caseId: uuid, overrideId: uuid, approve: z.boolean(), note: z.string().trim().min(3, "say why, in a short note").max(500) }).strict();

/** A credit officer approves or rejects an override that raises risk. */
export async function decideOverride(raw: unknown): Promise<ActionResult> {
  const p = resolveSchema.safeParse(raw);
  if (!p.success) return { ok: false, error: message(p.error) };
  const r = p.data;
  return run(r.caseId, ["credit_officer"], async ({ actor, db, caseId }) => {
    const [o] = await db.query<{ id: string }>("select id from public.overrides where id = $1 and case_id = $2", [r.overrideId, caseId]);
    if (!o) throw new Error("INPUT: that override is not part of this case");
    await callRpc(db, "resolve_override", { ...actor, p_override: o.id, p_approve: r.approve, p_note: r.note });
  });
}

/** Close the audit record once every need line is settled. */
export async function closeCase(caseId: string): Promise<ActionResult> {
  return run(caseId, ["rm"], async ({ actor, db, caseId: id }) => {
    await callRpc(db, "close_case", { ...actor, p_case: id });
  });
}

const checkSchema = z.object({ caseId: uuid, checkId: uuid, understood: z.boolean(), note: z.string().trim().max(500) }).strict();

/** The 30-day check: compliance, independent of the RM, asks whether the customer understood. */
export async function runThirtyDayCheck(raw: unknown): Promise<ActionResult> {
  const p = checkSchema.safeParse(raw);
  if (!p.success) return { ok: false, error: message(p.error) };
  const c = p.data;
  return run(c.caseId, ["compliance"], async ({ actor, db, caseId }) => {
    const [t] = await db.query<{ id: string }>("select id from public.thirty_day_checks where id = $1 and case_id = $2", [c.checkId, caseId]);
    if (!t) throw new Error("INPUT: that check is not part of this case");
    await callRpc(db, "record_thirty_day_check", { ...actor, p_check: t.id, p_understood: c.understood, p_note: c.note });
  });
}

/** Move this demo run's clock forward (D5), so the 30-day check can be shown live. */
export async function advanceClock(caseId: string, days: number): Promise<ActionResult> {
  if (!Number.isInteger(days) || days < 1 || days > 60) return { ok: false, error: "INPUT: advance the clock by 1 to 60 days" };
  return run(caseId, ["rm", "credit_officer", "compliance"], async ({ actor, db, sessionId }) => {
    await callRpc(db, "advance_demo_clock", { ...actor, p_session: sessionId, p_days: days });
  });
}
