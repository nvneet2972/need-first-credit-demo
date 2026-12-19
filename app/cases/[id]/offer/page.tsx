import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { StepRail } from "@/components/decide/StepRail";
import { CustomerSummary } from "@/components/offer/CustomerSummary";
import {
  AdvanceClockButton,
  CloseCaseButton,
  OverrideForm,
  OverrideReview,
  PrintButton,
  ProductAnswer,
  ThirtyDayCheckForm,
} from "@/components/offer/OfferControls";
import { humanize, istDate, istTime, rupees } from "@/lib/format";
import { currentRole, ROLE_LABEL } from "@/lib/server/actor";
import { getDb } from "@/lib/server/app-db";
import { loadOfferView, OVERRIDE_REASONS, type OfferOption } from "@/lib/server/offer-view";
import { requireSession } from "@/lib/server/auth";

const STATUS_TEXT = {
  effective: "in force",
  pending: "waiting for a credit officer",
  approved: "approved by a credit officer, in force",
  rejected: "rejected by a credit officer",
} as const;

export default async function OfferPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ line?: string }>;
}) {
  const { id } = await params;
  const { line: lineParam } = await searchParams;
  await connection();
  await requireSession();
  const lineNo = lineParam && /^[1-9]$/.test(lineParam) ? Number(lineParam) : 1;
  const view = await loadOfferView(await getDb(), id, lineNo);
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
            Step 7 explains a stored decision. Finish steps 1–6 for this need line first:{" "}
            <Link href={`/cases/${view.caseId}`}>go to the case →</Link>
          </p>
        </div>
      </main>
    );
  }

  const { line, lines, caseStatus } = view;
  const { dc } = line;
  const role = await currentRole();
  const closed = caseStatus === "closed";
  const name = (pid: string) => dc.policy.products.find((p) => p.id === pid)?.name ?? pid;
  const taken = line.options.find((o) => o.answer?.answer === "yes");

  const controlsFor = (o: OfferOption) => {
    if (o.answer) {
      return (
        <p className={`answer-line answer-${o.answer.answer}`}>
          <strong>Customer&apos;s answer: {o.answer.answer === "yes" ? "Yes" : "No"}</strong>
          {o.answer.answer === "yes" ? ` · confirmed by OTP ${istDate(o.answer.otp_verified_at)} ${istTime(o.answer.otp_verified_at)} IST` : ` · recorded ${istTime(o.answer.created_at)} IST`}
          {" · Key Fact Statement "}
          <code title={o.answer.key_facts_sha256}>{o.answer.key_facts_sha256.slice(0, 12)}</code>
        </p>
      );
    }
    const note = closed
      ? "The case is closed."
      : role !== "rm"
        ? `${ROLE_LABEL[role]} can't record the customer's answer; switch to Relationship manager.`
        : line.pending
          ? "An override is waiting for a credit officer; settle it first."
          : taken
            ? `The customer took ${taken.facts.product_name}; one product per need.`
            : null;
    return (
      <ProductAnswer
        caseId={dc.caseId}
        decisionId={dc.decisionId}
        productId={o.evaluation.product_id}
        productName={o.facts.product_name}
        disabled={note !== null}
        disabledNote={note}
      />
    );
  };

  const picks = [
    ...line.choosable.map((p) => ({ id: p.product_id, name: p.product_name, amount: rupees(p.amount), kind: "choose_product" as const })),
    ...line.raisable.map((p) => ({ id: p.product_id, name: p.product_name, amount: rupees(p.amount), kind: "raise_risk" as const })),
  ];
  const overrideBlock =
    closed ? "The case is closed." : line.yesGiven ? "The customer already said yes; the offer is fixed." : line.pending ? "An override is already waiting for a credit officer." : role !== "rm" ? `Only the RM asks for an override; ${ROLE_LABEL[role]} can view them.` : picks.length === 0 ? "No other product was eligible or referred, so there is nothing to override to. A hard stop can never be overridden." : null;

  const allSettled = (() => {
    if (line.pending) return false;
    if (line.effective) return line.options.some((o) => o.answer && (o.isOffer || o.answer.answer === "yes"));
    return dc.decision.outcome === "decline";
  })();

  return (
    <div className="decide offer">
      <StepRail fc={dc} current={7} />
      <main className="decide-main">
        <p className="crumbs no-print">
          <Link href="/">Cases</Link> / <Link href={`/cases/${dc.caseId}`}>{dc.title}</Link> /{" "}
          <Link href={`/cases/${dc.caseId}/decide${dc.lineCount > 1 ? `?line=${dc.lineNo}` : ""}`}>Match + decide</Link> / Explain + offer
        </p>
        {lines.length > 1 ? (
          <nav className="line-tabs no-print" aria-label="Need lines">
            {lines.map((l) => (
              <Link
                key={l.lineNo}
                href={`/cases/${dc.caseId}/offer?line=${l.lineNo}`}
                aria-current={l.lineNo === dc.lineNo ? "page" : undefined}
                className={l.lineNo === dc.lineNo ? "current" : undefined}
              >
                {l.lineNo}. {humanize(l.purpose)}
              </Link>
            ))}
          </nav>
        ) : null}
        <div className="summary-head">
          <h1>Explain, offer and record</h1>
          <PrintButton />
        </div>
        <CustomerSummary line={line} controlsFor={controlsFor} />
      </main>

      <aside className="decide-side no-print">
        <section className="panel" aria-labelledby="override-h">
          <h2 id="override-h">RM override</h2>
          <p className="muted small">
            Allowed only with a reason code and a note (SOP §9). Choosing another product that passed every gate takes effect at once;
            offering one the engine referred raises risk and needs a credit officer. A hard stop is never overridden.
          </p>
          {line.pending ? (
            <div className="pending-override">
              <p>
                <strong>Waiting for a credit officer:</strong> offer {name(line.pending.product_id)} {rupees(line.pending.amount)} ·{" "}
                {OVERRIDE_REASONS[line.pending.reason_code]}
              </p>
              <p className="muted small">RM&apos;s note: {line.pending.note}</p>
              <OverrideReview caseId={dc.caseId} overrideId={line.pending.id} canAct={role === "credit_officer" && !closed} />
              {role !== "credit_officer" ? <p className="muted small">Switch to Credit officer to approve or reject it.</p> : null}
            </div>
          ) : null}
          {overrideBlock ? (
            <p className="muted">{overrideBlock}</p>
          ) : (
            <OverrideForm caseId={dc.caseId} decisionId={dc.decisionId} picks={picks} reasons={Object.entries(OVERRIDE_REASONS)} disabled={false} />
          )}
          {line.overrides.length > 0 ? (
            <>
              <h3>Overrides on this decision</h3>
              <ul className="reasons">
                {line.overrides.map((o) => (
                  <li key={o.id}>
                    {name(o.product_id)} {rupees(o.amount)} · {OVERRIDE_REASONS[o.reason_code]} · <strong>{STATUS_TEXT[o.status]}</strong>
                    <span className="cell-sub">
                      Note: {o.note}
                      {o.resolution_note ? ` · Credit officer: ${o.resolution_note}` : ""} · {istTime(o.created_at)} IST
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>

        <section className="panel" aria-labelledby="close-h">
          <h2 id="close-h">Close the record</h2>
          {closed ? (
            <p>
              <strong>Closed.</strong> The audit record for this case is final: no new decision, consent or override.
            </p>
          ) : (
            <>
              <p className="muted small">
                Closes when every need line has a decision, no override is waiting, and every offer has the customer&apos;s answer. A
                referral stays open until a credit officer settles it.
              </p>
              <CloseCaseButton caseId={dc.caseId} disabled={role !== "rm" || !allSettled} />
              {!allSettled ? <p className="muted small">Not yet: this need line is not settled.</p> : null}
            </>
          )}
        </section>

        <section className="panel" aria-labelledby="check-h">
          <h2 id="check-h">30-day check</h2>
          <p className="muted small">
            An independent call asks whether the customer understood what they bought (SOP §9). Compliance makes it, not the RM. Demo
            clock: {istDate(view.demoNow)}
            {view.clockOffsetDays > 0 ? ` (${view.clockOffsetDays} days ahead)` : ""}.
          </p>
          {line.checks.length === 0 ? (
            <p className="muted">Scheduled when the customer says yes to a product.</p>
          ) : (
            line.checks.map((c) => {
              const due = new Date(c.due_at) <= new Date(view.demoNow);
              return (
                <div key={c.id} className="check">
                  <p>
                    {name(c.product_id)}: due {istDate(c.due_at)} on the demo clock ·{" "}
                    <strong>{c.done_at ? "done" : due ? "due now" : "scheduled"}</strong>
                  </p>
                  {c.done_at ? (
                    <p>
                      Understood: <strong>{c.understood ? "yes" : "no"}</strong> · Product still serves the locked need:{" "}
                      <strong>{c.matches_need ? "yes" : "no"}</strong> · recorded {istDate(c.done_on_demo_clock)} (demo clock)
                      {c.note ? <span className="cell-sub">Note: {c.note}</span> : null}
                    </p>
                  ) : due ? (
                    <>
                      <ThirtyDayCheckForm caseId={dc.caseId} checkId={c.id} canAct={role === "compliance"} />
                      {role !== "compliance" ? <p className="muted small">Switch to Compliance to make the call.</p> : null}
                    </>
                  ) : (
                    <AdvanceClockButton caseId={dc.caseId} />
                  )}
                </div>
              );
            })
          )}
        </section>
      </aside>
    </div>
  );
}
