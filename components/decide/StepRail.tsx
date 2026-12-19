import Link from "next/link";
import { conflictInsights } from "@/lib/baseline";
import type { DecideCase } from "@/lib/decide-case";
import { istTime } from "@/lib/format";

/** The SOP's 7 steps, from the stored records behind this decision. */
export function StepRail({ fc, current = 6, step7 }: { fc: DecideCase; current?: 6 | 7; step7?: string }) {
  const consented = fc.consents.filter((c) => c.consentId !== null).length;
  const conflicts = conflictInsights(fc.insightSheet).length;
  const steps = [
    { n: 1, title: "Need intake", sub: `locked ${istTime(fc.lockedAt)} · v${fc.needVersion}` },
    { n: 2, title: "Who + KYC", sub: fc.kycAt ? `passed ${istTime(fc.kycAt)} (simulated)` : "—" },
    { n: 3, title: "Consent + OTP", sub: `${consented} source${consented === 1 ? "" : "s"} · ${consented} OTPs` },
    { n: 4, title: "Fetch data", sub: fc.consents.map((c) => c.label.toLowerCase()).join(", ") },
    {
      n: 5,
      title: "Insights",
      sub: `${fc.insightSheet.insights.length} computed · ${conflicts} conflict${conflicts === 1 ? "" : "s"}`,
    },
    { n: 6, title: "Match + decide", sub: current === 6 ? "this screen" : fc.decision.outcome.replace(/_/g, " ") },
    { n: 7, title: "Explain + offer", sub: current === 7 ? "this screen" : (step7 ?? "summary, KFS, product consent") },
  ];
  const line = fc.lineCount > 1 ? `?line=${fc.lineNo}` : "";
  const href: Record<number, string> = { 6: `/cases/${fc.caseId}/decide${line}`, 7: `/cases/${fc.caseId}/offer${line}` };
  return (
    <nav className="rail" aria-label="SOP steps">
      <ol>
        {steps.map((s) => (
          <li key={s.n} className={s.n === current ? "current" : s.n < current ? "done" : "todo"} aria-current={s.n === current ? "step" : undefined}>
            <span className="rail-title">
              {s.n < current ? "✓ " : ""}
              {href[s.n] && s.n !== current ? (
                <Link href={href[s.n]!}>
                  {s.n} {s.title}
                </Link>
              ) : (
                <>
                  {s.n} {s.title}
                </>
              )}
            </span>
            <span className="rail-sub">{s.sub}</span>
          </li>
        ))}
      </ol>
      <p className="rail-note">
        <Link href={`/cases/${fc.caseId}`}>Steps 1–5 for this case →</Link>
        <br />
        <Link href={`/cases/${fc.caseId}/audit`}>Audit record →</Link>
      </p>
    </nav>
  );
}
