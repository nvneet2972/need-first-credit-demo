/**
 * Who is acting (design D22). Every server action resolves the actor here.
 *
 * This build uses a role switcher stored in a cookie: RM, credit officer or
 * compliance, recorded on every audit event. Invite-only Supabase Auth
 * sign-in, which ties the actor to a named demo account on an allow-list,
 * replaces the cookie in a later build step; only this file changes then.
 */
import { cookies } from "next/headers";
import type { Actor } from "./db";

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

export async function currentRole(): Promise<Role> {
  const v = (await cookies()).get(ROLE_COOKIE)?.value;
  return isRole(v) ? v : "rm";
}

export async function currentActor(): Promise<Actor & { p_role: Role }> {
  const role = await currentRole();
  return { p_actor: `demo:${role}`, p_role: role };
}

/** The actor, if their role may do this; otherwise an ACCESS error. */
export async function requireRole(...allowed: Role[]) {
  const actor = await currentActor();
  if (!allowed.includes(actor.p_role)) {
    throw new Error(`ACCESS: ${ROLE_LABEL[actor.p_role]} cannot do this; switch role to ${allowed.map((r) => ROLE_LABEL[r]).join(" or ")}`);
  }
  return actor;
}
