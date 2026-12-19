"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { isRole, requireRole, ROLE_COOKIE } from "@/lib/server/actor";
import { getDb } from "@/lib/server/app-db";
import { verifySession } from "@/lib/server/auth";
import { startDemoRun } from "@/sim/seed";

/** The demo's role switcher (D22): signed-in accounts only. Recorded on every audit event the role causes. */
export async function switchRole(formData: FormData) {
  const role = formData.get("role");
  if (!isRole(role) || !(await verifySession())) return;
  (await cookies()).set(ROLE_COOKIE, role, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production" });
  revalidatePath("/", "layout");
}

/** Archives the current demo run and seeds a fresh one: P1 at intake, P2–P6 decided. */
export async function startNewDemoRun(): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await requireRole("rm", "credit_officer");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  try {
    await startDemoRun(await getDb());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    revalidatePath("/", "layout");
  }
}
