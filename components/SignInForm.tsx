"use client";
import { useActionState } from "react";
import { signIn, type SignInState } from "@/app/login/actions";

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<SignInState, FormData>(signIn, { error: null, email: "" });
  return (
    <form action={action} className="signin-form">
      <input type="hidden" name="next" value={next} />
      <label>
        <span>Email</span>
        <input type="email" name="email" autoComplete="username" required defaultValue={state.email} />
      </label>
      <label>
        <span>Password</span>
        <input type="password" name="password" autoComplete="current-password" required />
      </label>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
