"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ThresholdId } from "@/engine";
import { EDITABLE_THRESHOLDS } from "@/lib/baseline";
import { requireRole } from "@/lib/server/actor";
import { getDb } from "@/lib/server/app-db";
import { currentSession, isUuid } from "@/lib/server/case-view";
import { runWhatIf } from "@/lib/server/decide-view";

const inputSchema = z.strictObject({
  caseId: z.string().refine(isUuid),
  needLineId: z.string().refine(isUuid),
  overrides: z.partialRecord(z.enum(EDITABLE_THRESHOLDS as [ThresholdId, ...ThresholdId[]]), z.number().finite()),
});

export type WhatIfResult = { ok: true; policyVersion: string } | { ok: false; error: string };

/**
 * Re-run one need line under a what-if copy of its baseline policy (threshold
 * values only, D26). The what-if is stored as its own policy version and a
 * decision linked to the baseline one; the baseline decision is unchanged.
 */
export async function rerunWhatIf(raw: unknown): Promise<WhatIfResult> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Invalid what-if input" };
  const { caseId, needLineId, overrides } = parsed.data;
  let actor: Awaited<ReturnType<typeof requireRole>>;
  try {
    actor = await requireRole("rm", "credit_officer");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  try {
    const db = await getDb();
    const session = await currentSession(db);
    const [c] = await db.query<{ demo_session_id: string }>("select demo_session_id from public.cases where id = $1", [caseId]);
    if (!c || !session || c.demo_session_id !== session.id) throw new Error("ACCESS: this case is not in the current demo run");
    const diff = await runWhatIf(db, actor, caseId, needLineId, overrides);
    return { ok: true, policyVersion: diff.policyVersion };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { ok: false, error: m.length > 400 ? `${m.slice(0, 400)}…` : m };
  } finally {
    revalidatePath(`/cases/${caseId}/decide`);
  }
}
