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
import { EDITABLE_THRESHOLDS } from "@/lib/baseline";
import { humanize } from "@/lib/format";
import { currentRole, ROLE_LABEL } from "@/lib/server/actor";
import { getDb } from "@/lib/server/app-db";
import { loadDecideView } from "@/lib/server/decide-view";
import { requireSession } from "@/lib/server/auth";

export default async function DecidePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ line?: string }>;
}) {
  const { id } = await params;
  const { line } = await searchParams;
  await connection();
  await requireSession();
  const lineNo = line && /^[1-9]$/.test(line) ? Number(line) : 1;
  const view = await loadDecideView(await getDb(), id, lineNo);
  if (!view) notFound();

  if (view.kind === "not_decided") {
    return (
      <main className="cases">
        <p className="crumbs">
          <Link href="/">Cases</Link> / {view.title}
        </p>
        <div className="panel">
          <h1>Not decided yet</h1>
          <p>
            Step 6 shows a stored decision. Finish steps 1–5 for this need line first:{" "}
            <Link href={`/cases/${view.caseId}`}>go to the case →</Link>
          </p>
        </div>
      </main>
    );
  }

  const { dc, whatIfs, lines } = view;
  const role = await currentRole();
  const canRun = role === "rm" || role === "credit_officer";
  const thresholds: PanelThreshold[] = EDITABLE_THRESHOLDS.map((tid) => {
    const t = dc.policy.thresholds[tid];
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
      <StepRail fc={dc} />
      <main className="decide-main">
        <p className="crumbs">
          <Link href="/">Cases</Link> / <Link href={`/cases/${dc.caseId}`}>{dc.title}</Link> / Match + decide
        </p>
        {lines.length > 1 ? (
          <nav className="line-tabs" aria-label="Need lines">
            {lines.map((l) => (
              <Link
                key={l.lineNo}
                href={`/cases/${dc.caseId}/decide?line=${l.lineNo}`}
                aria-current={l.lineNo === dc.lineNo ? "page" : undefined}
                className={l.lineNo === dc.lineNo ? "current" : undefined}
              >
                {l.lineNo}. {humanize(l.purpose)}
              </Link>
            ))}
          </nav>
        ) : null}
        <NeedPanel fc={dc} />
        <GateTable fc={dc} />
        <DecisionBox fc={dc} />
        <InsightSheetTable sheet={dc.insightSheet} />
      </main>
      <aside className="decide-side">
        <WhyChain fc={dc} />
        <PolicyPanel
          key={dc.decisionId}
          caseId={dc.caseId}
          needLineId={dc.needLineId}
          policyVersion={dc.policy.version}
          thresholds={thresholds}
          whatIfs={whatIfs}
          canRun={canRun}
          roleNote={canRun ? null : `${ROLE_LABEL[role]} can view what-ifs but not run them.`}
        />
        <ConflictsPanel fc={dc} />
      </aside>
    </div>
  );
}
