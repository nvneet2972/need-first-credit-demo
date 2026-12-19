/**
 * Where to send someone after sign-in: only a path on this site.
 *
 * Browsers drop tabs and newlines inside URLs and read "\" as "/", so
 * "/\t/evil.com" or "/\\evil.com" would leave the site; those are refused
 * outright, then the path is resolved and must stay on the same origin.
 */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || next.length > 500 || !next.startsWith("/") || /[\x00-\x1f\x7f\\]/.test(next)) return "/";
  let u: URL;
  try {
    u = new URL(next, "http://same.invalid");
  } catch {
    return "/";
  }
  if (u.origin !== "http://same.invalid" || u.pathname === "/login" || u.pathname.startsWith("/login/")) return "/";
  return u.pathname + u.search + u.hash;
}
