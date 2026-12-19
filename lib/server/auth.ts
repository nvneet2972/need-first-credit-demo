/**
 * Invite-only demo login (D22): the one place that decides who is signed in.
 *
 * Supabase Auth holds the accounts (sign-ups off); every call here asks the
 * Auth server who the session belongs to (getUser, never a cookie read on its
 * own) and then checks the account is on the demo_users allow-list. Pages call
 * requireSession(); server actions reach it through lib/server/actor.ts.
 * All Auth calls run on the server; the browser never gets a Supabase key.
 */
import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServerClient } from "@supabase/ssr";
import { getDb } from "./app-db";

export type DemoUser = { userId: string; email: string; label: string | null };

/**
 * Session cookies: no browser script needs them (all Auth calls are on the
 * server), so page scripts cannot read them, and they travel only over HTTPS
 * in production. proxy.ts sets the same options.
 */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;

export function authConfig() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("CONFIG: SUPABASE_URL and SUPABASE_ANON_KEY must be set for sign-in");
  return { url, key };
}

/** A Supabase client bound to this request's cookies (server components can't write them; that's fine). */
export async function supabaseServer() {
  const { url, key } = authConfig();
  const store = await cookies();
  return createServerClient(url, key, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, { ...options, ...SESSION_COOKIE_OPTIONS });
        } catch {
          // Called from a server component: the proxy refreshes the session cookies instead.
        }
      },
    },
  });
}

/** Is this Auth account on the allow-list (and not removed)? */
export async function allowListed(userId: string): Promise<DemoUser | null> {
  const db = await getDb();
  const [u] = await db.query<{ user_id: string; email: string; label: string | null }>(
    "select user_id, email, label from public.demo_users where user_id = $1 and removed_at is null",
    [userId],
  );
  return u ? { userId: u.user_id, email: u.email, label: u.label } : null;
}

/** The signed-in, allow-listed demo user for this request, or null. Memoised per request. */
export const verifySession = cache(async (): Promise<DemoUser | null> => {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return allowListed(data.user.id);
});

/** For pages: the demo user, or a redirect to the sign-in page. */
export async function requireSession(): Promise<DemoUser> {
  const user = await verifySession();
  if (!user) redirect("/login");
  return user;
}
