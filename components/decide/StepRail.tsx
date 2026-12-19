import Link from "next/link";
import { conflictInsights } from "@/lib/baseline";
import type { DecideCase } from "@/lib/decide-case";
import { istTime } from "@/lib/format";

/** The SOP's 7 steps, from the stored records behind this decision. */
export function StepRail({ fc }: { fc: DecideCase }) {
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
    { n: 6, title: "Match + decide", sub: "this screen" },
    { n: 7, title: "Explain + offer", sub: "KFS, product consent" },
  ];
  return (
    <nav className="rail" aria-label="SOP steps">
      <ol>
        {steps.map((s) => (
          <li key={s.n} className={s.n === 6 ? "current" : s.n < 6 ? "done" : "todo"} aria-current={s.n === 6 ? "step" : undefined}>
            <span className="rail-title">
              {s.n < 6 ? "✓ " : ""}
              {s.n} {s.title}
            </span>
            <span className="rail-sub">{s.sub}</span>
          </li>
        ))}
      </ol>
      <p className="rail-note">
        <Link href={`/cases/${fc.caseId}`}>Steps 1–5 for this case →</Link>
      </p>
    </nav>
  );
}
