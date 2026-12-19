/**
 * Display names for audit actors. Actor ids are "<account id>/<role>" for a
 * signed-in demo account (actor.ts), "demo:<role>" from builds before the
 * login, and "system:seeder" for the seeding routine.
 */
import "server-only";
import { ROLE_LABEL, isRole } from "./actor";
import type { SqlClient } from "./db";

const SIGNED_IN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([a-z_]+)$/;

/** A function naming each actor, with the demo accounts looked up once. */
export async function actorNamer(db: SqlClient, actors: (string | null | undefined)[]): Promise<(actor: string | null | undefined) => string> {
  const ids = [...new Set(actors.map((a) => (a ? SIGNED_IN.exec(a)?.[1] : undefined)).filter((x): x is string => !!x))];
  const rows = ids.length
    ? await db.query<{ user_id: string; email: string; label: string | null }>(
        "select user_id, email, label from public.demo_users where user_id = any ($1)",
        [ids],
      )
    : [];
  const person = new Map(rows.map((r) => [r.user_id, r.label ?? r.email]));
  return (actor) => {
    if (!actor) return "—";
    if (actor === "system:seeder") return "Seeder (system)";
    const m = SIGNED_IN.exec(actor);
    if (m) {
      const role = isRole(m[2]) ? ROLE_LABEL[m[2]] : m[2]!;
      return `${person.get(m[1]!) ?? "Unknown account"} as ${role}`;
    }
    if (actor.startsWith("demo:")) {
      const r = actor.slice(5);
      return isRole(r) ? ROLE_LABEL[r] : actor;
    }
    return actor;
  };
}
