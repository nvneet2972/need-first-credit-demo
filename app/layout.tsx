import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { BASELINE } from "@/lib/fixture-case";
import "./globals.css";

export const metadata: Metadata = {
  title: "Need-first credit evaluation (demo)",
  description: "Synthetic-data demo of a need-first customer evaluation SOP.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            Need-first evaluation · demo
          </Link>
          <span className="topbar-meta">
            <span className="sim-badge">Synthetic data</span> · Policy {BASELINE.version} (SOP starting thresholds) · RM: demo
            user
          </span>
        </header>
        {children}
      </body>
    </html>
  );
}
