import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { RoleSwitcher } from "@/components/DemoControls";
import { BASELINE } from "@/lib/fixture-case";
import { currentRole, ROLE_LABEL, ROLES } from "@/lib/server/actor";
import "./globals.css";

export const metadata: Metadata = {
  title: "Need-first credit evaluation (demo)",
  description: "Synthetic-data demo of a need-first customer evaluation SOP.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const role = await currentRole();
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            Need-first evaluation · demo
          </Link>
          <span className="topbar-meta">
            <span className="sim-badge">Synthetic data</span> · Policy {BASELINE.version} (SOP starting thresholds)
            <RoleSwitcher role={role} roles={ROLES.map((r) => ({ id: r, label: ROLE_LABEL[r] }))} />
          </span>
        </header>
        {children}
      </body>
    </html>
  );
}
