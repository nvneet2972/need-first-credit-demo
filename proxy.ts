/**
 * Runs before every page and server action (design D22).
 *
 * 1. Refreshes the Supabase session cookies (server components cannot write
 *    cookies, so an expiring token is renewed here).
 * 2. Optimistic gate: a visitor with no valid session is sent to /login.
 *
 * This is not the security boundary: every page calls requireSession() and
 * every server action resolves its actor through verifySession(), which also
 * checks the demo allow-list in the database. See lib/server/auth.ts.
 */
import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

/** Same as SESSION_COOKIE_OPTIONS in lib/server/auth.ts (that module is server-only). */
const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;

export async function proxy(request: NextRequest) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    return new NextResponse("Sign-in is not configured (SUPABASE_URL / SUPABASE_ANON_KEY).", { status: 503 });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list, headers) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, { ...options, ...SESSION_COOKIE_OPTIONS });
        // A refreshed session must never be cached and served to someone else.
        for (const [k, v] of Object.entries(headers ?? {})) response.headers.set(k, v);
      },
    },
  });

  // getUser asks the Auth server, so a revoked or forged token is not trusted.
  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;

  if (!data.user && path !== "/login") {
    const to = request.nextUrl.clone();
    to.pathname = "/login";
    to.search = request.method === "GET" ? `?next=${encodeURIComponent(path + request.nextUrl.search)}` : "";
    const redirect = NextResponse.redirect(to);
    for (const c of response.cookies.getAll()) redirect.cookies.set(c);
    redirect.headers.set("Cache-Control", "private, no-store");
    return redirect;
  }
  return response;
}

export const config = {
  // Everything but Next's own static files. There is no public/ folder, so no
  // other path needs to skip the proxy.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
