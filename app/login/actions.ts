"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { cookies } from "next/headers";
import { safeNext } from "@/lib/safe-next";
import { ROLE_COOKIE } from "@/lib/server/actor";
import { allowListed, supabaseServer } from "@/lib/server/auth";

export type SignInState = { error: string | null; email: string };

const signInSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(200),
});

const REFUSED = "That email and password did not match an invited demo account.";

/** Signs in an invited demo account; anyone not on the allow-list is signed straight back out. */
export async function signIn(_prev: SignInState, form: FormData): Promise<SignInState> {
  const parsed = signInSchema.safeParse({
    email: form.get("email"),
    password: form.get("password"),
  });
  const email = typeof form.get("email") === "string" ? String(form.get("email")).slice(0, 320) : "";
  if (!parsed.success) return { error: "Enter the email and password of an invited demo account.", email };

  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.signInWithPassword({ email: parsed.data.email, password: parsed.data.password });
  if (error || !data.user) {
    const throttled = error?.status === 429;
    return { error: throttled ? "Too many attempts. Wait a few minutes and try again." : REFUSED, email };
  }
  if (!(await allowListed(data.user.id))) {
    // "local" clears this browser's session cookies before any network call,
    // so a failing Auth server cannot leave the session in place.
    await supabase.auth.signOut({ scope: "local" });
    return { error: REFUSED, email };
  }
  redirect(safeNext(form.get("next")));
}

export async function signOut() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: "local" });
  (await cookies()).delete(ROLE_COOKIE);
  redirect("/login");
}
