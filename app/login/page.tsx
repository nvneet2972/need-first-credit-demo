import { redirect } from "next/navigation";
import { connection } from "next/server";
import { SignInForm } from "@/components/SignInForm";
import { safeNext } from "@/lib/safe-next";
import { supabaseServer, verifySession } from "@/lib/server/auth";
import { signOut } from "./actions";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  await connection();
  if (await verifySession()) redirect("/");
  const next = safeNext((await searchParams).next);

  // Signed in to Supabase but not (or no longer) on the demo's allow-list.
  const { data } = await (await supabaseServer()).auth.getUser();
  const notListed = !!data.user;

  return (
    <main className="signin">
      <div className="panel">
        <h1>Sign in</h1>
        <p className="muted">
          This demo is open to invited accounts only. It holds synthetic data, never a real customer&apos;s. Accounts are added by the
          demo&apos;s owner; there is no sign-up.
        </p>
        {notListed ? (
          <>
            <p className="error" role="alert">
              This account is signed in but is not on the demo&apos;s invite list, or was removed from it.
            </p>
            <form action={signOut}>
              <button type="submit">Sign out</button>
            </form>
          </>
        ) : (
          <SignInForm next={next} />
        )}
      </div>
    </main>
  );
}
