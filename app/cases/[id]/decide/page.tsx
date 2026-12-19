import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ConflictsPanel } from "@/components/decide/ConflictsPanel";
import { DecisionBox } from "@/components/decide/DecisionBox";
import { GateTable } from "@/components/decide/GateTable";
import { InsightSheetTable } from "@/components/decide/InsightSheetTable";
import { NeedPanel } from "@/components/decide/NeedPanel";
import { PolicyPanel, type PanelThreshold } from "@/components/decide/PolicyPanel";
import { StepRail } from "@/components/decide/StepRail";
import { WhyChain } from "@/components/decide/WhyChain";
import { BASELINE, EDITABLE_THRESHOLDS, isPersonaId, loadFixtureCase, sessionStartFor } from "@/lib/fixture-case";

export default async function DecidePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPersonaId(id)) notFound();
  await connection(); // the demo session is "today"; render per request
  const sessionStart = sessionStartFor(new Date());
  const fc = loadFixtureCase(id, sessionStart);

  const thresholds: PanelThreshold[] = EDITABLE_THRESHOLDS.map((tid) => {
    const t = BASELINE.thresholds[tid];
    return {
      id: tid,
      label: t.label,
      value: t.value,
      version: t.version,
      kind: tid === "T-SCORE-REFER" ? "score" : tid === "T-DSCR-MIN" ? "number" : "pct",
    };
  });

  return (
    <div className="decide">
      <StepRail fc={fc} />
      <main className="decide-main">
        <p className="crumbs">
          <Link href="/">Cases</Link> / {fc.persona.title}
        </p>
        <NeedPanel fc={fc} />
        <GateTable fc={fc} />
        <DecisionBox fc={fc} />
        <InsightSheetTable sheet={fc.insightSheet} />
      </main>
      <aside className="decide-side">
        <WhyChain fc={fc} />
        <PolicyPanel personaId={id} sessionStart={sessionStart} policyVersion={BASELINE.version} thresholds={thresholds} />
        <ConflictsPanel fc={fc} />
      </aside>
    </div>
  );
}
