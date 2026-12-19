"use client";
import { useState, useTransition } from "react";
import { startNewDemoRun, switchRole } from "@/app/actions";

export function RoleSwitcher({ role, roles }: { role: string; roles: { id: string; label: string }[] }) {
  return (
    <form action={switchRole} className="role-switcher">
      <label>
        <span>Acting as</span>
        <select key={role} name="role" defaultValue={role} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      <noscript>
        <button type="submit">Switch</button>
      </noscript>
    </form>
  );
}

export function NewDemoRunButton({ hasRun }: { hasRun: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <button
        type={hasRun ? "button" : "submit"}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await startNewDemoRun();
            if (!r.ok) setError(r.error);
          })
        }
      >
        {pending ? "Seeding the six personas…" : hasRun ? "Start a new demo run" : "Start the demo run"}
      </button>
      {hasRun ? <span className="muted"> Archives this run (kept, hidden) and seeds a fresh one.</span> : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
