/**
 * Who is acting (design D22). Every server action resolves the actor here.
 *
 * The person is the signed-in demo account (Supabase Auth, invite-only, on
 * the demo_users allow-list; see auth.ts). The role (RM, credit officer or
 * compliance) comes from the demo's role switcher, which only works inside a
 * signed-in session. The actor recorded on every audit event is
 * "<account id>/<role>", so the chain shows both who and in which role.
 *
 * Demo concession: one presenter plays every role, so a credit officer's
 * approval of an override is refused only when the same account asked for it
 * in the same role. A bank deployment would give each role its own accounts.
 */
import "server-only";
import { cookies } from "next/headers";
import type { Actor } from "./db";
import { verifySession } from "./auth";

export const ROLES = ["rm", "credit_officer", "compliance"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  rm: "Relationship manager",
  credit_officer: "Credit officer",
  compliance: "Compliance",
};

export const ROLE_COOKIE = "demo_role";

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

/** The role picked in the switcher (RM by default). Meaningful only with a session. */
export async function currentRole(): Promise<Role> {
  const v = (await cookies()).get(ROLE_COOKIE)?.value;
  return isRole(v) ? v : "rm";
}

/** The audit actor id for a demo account acting in a role. */
export function actorId(userId: string, role: Role) {
  return `${userId}/${role}`;
}

/** The signed-in actor, or an ACCESS error (server actions are reachable by direct POST). */
export async function currentActor(): Promise<Actor & { p_role: Role }> {
  const user = await verifySession();
  if (!user) throw new Error("ACCESS: sign in with an invited demo account first");
  const role = await currentRole();
  return { p_actor: actorId(user.userId, role), p_role: role };
}

/** The actor, if their role may do this; otherwise an ACCESS error. */
export async function requireRole(...allowed: Role[]) {
  const actor = await currentActor();
  if (!allowed.includes(actor.p_role)) {
    throw new Error(`ACCESS: ${ROLE_LABEL[actor.p_role]} cannot do this; switch role to ${allowed.map((r) => ROLE_LABEL[r]).join(" or ")}`);
  }
  return actor;
}
