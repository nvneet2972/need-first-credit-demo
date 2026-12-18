import { conflictInsights, type FixtureCase } from "@/lib/fixture-case";
import { hhmm } from "@/lib/format";

/** The SOP's 7 steps. Steps 1–5 come from fixtures until their screens are built. */
export function StepRail({ fc }: { fc: FixtureCase }) {
  const consented = fc.consents.filter((c) => !c.id.startsWith("internal")).length;
  const conflicts = conflictInsights(fc.insightSheet).length;
  const steps = [
    { n: 1, title: "Need intake", sub: `locked ${hhmm(fc.lockedAt)} · v${fc.needVersion}` },
    { n: 2, title: "Who + KYC", sub: "PAN + Aadhaar OTP (simulated)" },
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
        Steps 1–5 are shown from synthetic fixtures in this build. Data cannot be fetched before step 1 is locked: the
        database refuses out-of-order calls once it is connected.
      </p>
    </nav>
  );
}
