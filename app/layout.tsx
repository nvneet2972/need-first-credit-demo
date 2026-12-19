import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { RoleSwitcher } from "@/components/DemoControls";
import { BASELINE } from "@/lib/baseline";
import { currentRole, ROLE_LABEL, ROLES } from "@/lib/server/actor";
import { verifySession } from "@/lib/server/auth";
import { signOut } from "./login/actions";
import "./globals.css";

export const metadata: Metadata = {
  title: "Need-first credit evaluation (demo)",
  description: "Synthetic-data demo of a need-first customer evaluation SOP.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // If the database is down, show the header without the signed-in parts;
  // the page underneath then shows app/error.tsx.
  const [user, role] = await Promise.all([verifySession().catch(() => null), currentRole()]);
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            Need-first evaluation · demo
          </Link>
          {user ? (
            <nav className="topnav" aria-label="Main">
              <Link href="/">Cases</Link>
              <Link href="/queue">Referral queue</Link>
              <Link href="/compliance">Compliance metrics</Link>
            </nav>
          ) : null}
          <span className="topbar-meta">
            <span className="sim-badge">Synthetic data</span> · Policy {BASELINE.version} (SOP starting thresholds)
            {user ? (
              <>
                <RoleSwitcher role={role} roles={ROLES.map((r) => ({ id: r, label: ROLE_LABEL[r] }))} />
                <form action={signOut} className="signout">
                  <span title={user.email}>{user.label ?? user.email}</span>
                  <button type="submit" className="link-button">
                    Sign out
                  </button>
                </form>
              </>
            ) : null}
          </span>
        </header>
        {children}
      </body>
    </html>
  );
}
