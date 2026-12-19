import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { SOURCE_LABELS, type Source } from "@/engine";
import { IntakeEditor } from "@/components/case/IntakeStep";
import { ComputeButton, ConsentOtp, FetchButton, KycOtp, LockButton, TryFetch, WithdrawButton } from "@/components/case/StepControls";
import { InsightSheetTable } from "@/components/decide/InsightSheetTable";
import { humanize, istDate, istTime, OUTCOME_LABEL, PRODUCT_NAMES, rupees } from "@/lib/format";
import { currentRole, ROLE_LABEL } from "@/lib/server/actor";
import { getDb } from "@/lib/server/app-db";
import { consentNotice } from "@/lib/server/case-flow";
import { latestConsentBySource, loadCaseView, type CaseView, type LineView } from "@/lib/server/case-view";
import { buildPersonas, isPersonaId } from "@/sim/personas";
import { requireSession } from "@/lib/server/auth";

/** A number "registered with the source", masked; the RM never sees or types it (SOP §5). */
function maskedMobile(caseId: string, source: string) {
  let h = 0;
  for (const ch of caseId + source) h = (h * 31 + ch.charCodeAt(0)) % 10_000;
  return `••••••${String(h).padStart(4, "0")}`;
}

type StepState = "done" | "current" | "todo";

function Step({ n, title, state, summary, children }: { n: number; title: string; state: StepState; summary?: ReactNode; children?: ReactNode }) {
  return (
    <section className={`panel step step-${state}`} aria-labelledby={`step-${n}`}>
      <h2 id={`step-${n}`}>
        <span className="step-num">{state === "done" ? "✓" : n}</span> {title}
        {summary ? <span className="step-summary">{summary}</span> : null}
      </h2>
      {children}
    </section>
  );
}

function linesFetched(l: LineView) {
  const sources = (l.row.required_sources ?? []) as Source[];
  return sources.filter((s) => l.fetches.some((f) => f.source === s)).length;
}

function NeedLineSummary({ l, locked }: { l: LineView; locked: boolean }) {
  const r = l.row;
  const collateral = r.collateral ? `${humanize(r.collateral.type)}${r.collateral.value ? ` worth ${rupees(r.collateral.value)}` : ""}` : null;
  return (
    <li className="need-line">
      <strong>
        {r.line_no}. {humanize(r.purpose)} · {rupees(Number(r.amount))}
      </strong>
      <span className="cell-sub">
        {[
          r.tenure_months ? `${r.tenure_months} months` : null,
          r.asset_price ? `price ${rupees(Number(r.asset_price))}` : null,
          r.own_contribution ? `own money ${rupees(Number(r.own_contribution))}` : null,
          collateral ? `security: ${collateral}` : null,
          r.named_product ? `customer named “${r.named_product}”` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {locked && r.candidate_products ? (
        <span className="cell-sub">
          Candidates fixed at lock: {r.candidate_products.map((p) => PRODUCT_NAMES[p] ?? p).join(", ") || "none"} · sources:{" "}
          {(r.required_sources ?? []).map((s) => SOURCE_LABELS[s as Source]).join(", ")}
        </span>
      ) : null}
    </li>
  );
}

function ConsentCard({ v, l, source, canAct }: { v: CaseView; l: LineView; source: Source; canAct: boolean }) {
  const consent = latestConsentBySource(l)[source] ?? null;
  const fetched = l.fetches.find((f) => f.source === source) ?? null;
  const notice = consentNotice(source, l.row.purpose);
  const sentTo = maskedMobile(v.id, source);
  const status = source === "bank_internal" ? "not needed" : (consent?.status ?? "not asked");
  return (
    <div className={`consent-card consent-${status.replace(" ", "_")}`}>
      <h3>
        {SOURCE_LABELS[source]} <span className={`chip consent-chip-${status.replace(" ", "_")}`}>{status}</span>
      </h3>
      {source === "bank_internal" ? (
        <p className="muted">The bank&apos;s own records: no customer consent is needed.</p>
      ) : (
        <dl className="notice">
          <dt>What</dt>
          <dd>{notice.what}</dd>
          <dt>Why</dt>
          <dd>{notice.why}</dd>
          <dt>Kept</dt>
          <dd>{notice.retention}</dd>
          <dt>Withdraw</dt>
          <dd>{notice.withdraw}</dd>
        </dl>
      )}
      {consent ? (
        <p className="muted">
          Granted {istTime(consent.granted_at)} · OTP to {sentTo}
          {consent.status === "active" ? ` · valid to ${istDate(consent.expires_at)}` : null}
          {consent.withdrawn_at ? ` · withdrawn ${istTime(consent.withdrawn_at)}` : null}
        </p>
      ) : null}
      {fetched ? (
        <p className="fetched">
          ✓ Fetched {istTime(fetched.fetched_at)}
          {fetched.consent_id ? " under consent " + fetched.consent_id.slice(0, 8) : ""}
          {consent && consent.status !== "active" ? " (before the consent ended; nothing more is fetched)" : ""}
        </p>
      ) : null}
      <div className="actions">
        {source !== "bank_internal" && consent?.status !== "active" ? (
          <ConsentOtp caseId={v.id} needLineId={l.row.id} source={source} sentTo={sentTo} disabled={!canAct} />
        ) : null}
        {!fetched && (source === "bank_internal" || consent?.status === "active") ? (
          <FetchButton caseId={v.id} needLineId={l.row.id} source={source} disabled={!canAct} />
        ) : null}
        {consent?.status === "active" ? <WithdrawButton caseId={v.id} consentId={consent.id} disabled={!canAct} /> : null}
      </div>
      {consent?.status === "withdrawn" ? (
        <TryFetch caseId={v.id} needLineId={l.row.id} source={source} label={`Try it: fetch ${SOURCE_LABELS[source].toLowerCase()} now`} disabled={!canAct} />
      ) : null}
    </div>
  );
}

export default async function CasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connection();
  await requireSession();
  const db = await getDb();
  const v = await loadCaseView(db, id);
  if (!v) notFound();
  const role = await currentRole();
  const canAct = role === "rm";

  const persona = v.persona_template && isPersonaId(v.persona_template) ? buildPersonas(v.session.started_at)[v.persona_template] : null;
  const req = v.requirement;
  const locked = req?.status === "locked";
  const kycDone = v.kyc?.passed === true;
  const allConsented = v.lines.every((l) =>
    ((l.row.required_sources ?? []) as Source[]).every((s) => s === "bank_internal" || latestConsentBySource(l)[s]?.status === "active" || l.fetches.some((f) => f.source === s)),
  );
  const allFetched = v.lines.length > 0 && v.lines.every((l) => linesFetched(l) === (l.row.required_sources ?? []).length);
  const allSheets = v.lines.length > 0 && v.lines.every((l) => l.sheet);

  const state = (done: boolean, ready: boolean): StepState => (done ? "done" : ready ? "current" : "todo");
  const s1 = state(locked, true);
  const s2 = state(kycDone, locked);
  const s34 = state(locked && kycDone && allConsented && allFetched, locked && kycDone);
  const s5 = state(allSheets, locked && kycDone && v.lines.some((l) => l.fetches.length > 0));

  const rail = [
    { n: 1, title: "Need intake", state: s1, sub: req ? `v${req.version} · ${req.status}${req.locked_at ? ` ${istTime(req.locked_at)}` : ""}` : "not started" },
    { n: 2, title: "Who + KYC", state: s2, sub: v.kyc ? `${v.kyc.passed ? "passed" : "failed"} ${istTime(v.kyc.checked_at)}` : "PAN + Aadhaar OTP (simulated)" },
    { n: 3, title: "Consent + OTP", state: s34, sub: `${v.lines.flatMap((l) => l.consents).filter((c) => c.status === "active").length} active` },
    { n: 4, title: "Fetch data", state: s34, sub: `${v.lines.reduce((n, l) => n + linesFetched(l), 0)} of ${v.lines.reduce((n, l) => n + (l.row.required_sources ?? []).length, 0)} sources` },
    { n: 5, title: "Insights", state: s5, sub: allSheets ? "computed" : "—" },
    { n: 6, title: "Match + decide", state: (allSheets ? "current" : "todo") as StepState, sub: allSheets ? "decided: open" : "—", href: allSheets ? `/cases/${v.id}/decide` : undefined },
  ];

  return (
    <div className="case">
      <nav className="rail" aria-label="SOP steps">
        <ol>
          {rail.map((s) => (
            <li key={s.n} className={s.state} aria-current={s.state === "current" ? "step" : undefined}>
              <span className="rail-title">
                {s.state === "done" ? "✓ " : ""}
                {"href" in s && s.href ? (
                  <Link href={s.href}>
                    {s.n} {s.title} →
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
        <p className="rail-note">The database refuses any step out of order; the screen only explains it first.</p>
      </nav>

      <main className="case-main">
        <p className="crumbs">
          <Link href="/">Cases</Link> / {persona?.title ?? humanize(v.customer_type)} ·{" "}
          <Link href={`/cases/${v.id}/audit`}>Audit record</Link>
        </p>
        <p className="banner-sim" role="note">
          Synthetic data only. Never enter a real customer&apos;s name, PAN, Aadhaar, phone number or words.
        </p>
        {!canAct ? (
          <p className="ai-note guided">
            You are viewing as {ROLE_LABEL[role]}. Steps 1–5 are the relationship manager&apos;s: switch role in the top bar to act.
          </p>
        ) : null}

        <Step n={1} title="Need intake" state={s1} summary={locked ? `locked ${istTime(req!.locked_at)}` : req ? "draft" : null}>
          {!req ? (
            canAct ? (
              <IntakeEditor caseId={v.id} hint={persona?.says ?? null} />
            ) : (
              <p className="muted">Not started.</p>
            )
          ) : (
            <>
              <blockquote className="verbatim">“{req.verbatim ?? "(words erased)"}”</blockquote>
              <p className="muted">
                {req.ai_model ? `Proposed by ${req.ai_model} (prompt ${req.ai_prompt_version}), confirmed by the RM.` : "Entered by the RM in the guided form."}
              </p>
              <ul className="need-lines">
                {v.lines.map((l) => (
                  <NeedLineSummary key={l.row.id} l={l} locked={locked} />
                ))}
              </ul>
              {!locked ? (
                <>
                  <p>Locking fixes the candidate products and the data sources each need line requires. Nothing can be fetched before it.</p>
                  <div className="actions">
                    <LockButton caseId={v.id} disabled={!canAct} />
                  </div>
                  <TryFetch caseId={v.id} needLineId={v.lines[0]!.row.id} source="bureau" label="Try it: fetch bureau data now" disabled={!canAct} />
                </>
              ) : null}
            </>
          )}
        </Step>

        <Step n={2} title="Who + KYC" state={s2} summary={v.kyc ? `${v.kyc.passed ? "passed" : "failed"} ${istTime(v.kyc.checked_at)}` : null}>
          {kycDone ? (
            <p className="muted">PAN verified and Aadhaar OTP e-KYC passed (both simulated).</p>
          ) : locked ? (
            <>
              <p>
                PAN: <code>XXXXX0000X</code> <span className="muted">(synthetic; verified, simulated)</span>
              </p>
              <KycOtp caseId={v.id} disabled={!canAct} />
            </>
          ) : (
            <p className="muted">After the need is locked.</p>
          )}
        </Step>

        <Step n={3} title="Consent + OTP, then fetch (step 4)" state={s34}>
          {locked && kycDone ? (
            v.lines.map((l) => (
              <div key={l.row.id}>
                {v.lines.length > 1 ? (
                  <h3>
                    Need line {l.row.line_no}: {humanize(l.row.purpose)}
                  </h3>
                ) : null}
                <p className="muted">
                  One consent per source this need requires, nothing more. The OTP goes to the number registered with the source.
                </p>
                <div className="consent-grid">
                  {((l.row.required_sources ?? []) as Source[]).map((s) => (
                    <ConsentCard key={s} v={v} l={l} source={s} canAct={canAct} />
                  ))}
                </div>
              </div>
            ))
          ) : (
            <p className="muted">After KYC.</p>
          )}
        </Step>

        <Step n={5} title="Insights" state={s5}>
          {v.lines.map((l) => {
            const missing = ((l.row.required_sources ?? []) as Source[]).filter((s) => !l.fetches.some((f) => f.source === s));
            return (
              <div key={l.row.id}>
                {l.sheet ? (
                  <>
                    <InsightSheetTable
                      sheet={l.sheet.sheet}
                      open
                      title={v.lines.length > 1 ? `Need line ${l.row.line_no}` : "Insight sheet"}
                    />
                    <p className="muted">
                      Computed {istTime(l.sheet.as_of)} under policy {l.sheet.policy_version}; conflicting values are highlighted.
                      {l.outcome ? ` Engine outcome recorded: ${OUTCOME_LABEL[l.outcome as keyof typeof OUTCOME_LABEL] ?? l.outcome}.` : ""}
                    </p>
                  </>
                ) : locked && kycDone && l.fetches.length > 0 ? (
                  <>
                    {missing.length ? (
                      <p className="muted">Not fetched yet: {missing.map((s) => SOURCE_LABELS[s]).join(", ")}. Insights that need them will show as not assessed.</p>
                    ) : null}
                    <div className="actions">
                      <ComputeButton caseId={v.id} needLineId={l.row.id} disabled={!canAct} />
                    </div>
                  </>
                ) : (
                  <p className="muted">After data is fetched.</p>
                )}
              </div>
            );
          })}
          {v.lines.some((l) => l.sheet) ? (
            <p>
              <Link href={`/cases/${v.id}/decide`}>Go to step 6: match + decide →</Link>
            </p>
          ) : null}
        </Step>
      </main>

      <aside className="case-side">
        <section className="panel">
          <h2>Refused calls</h2>
          {v.refusals.length ? (
            <ul className="refusal-log">
              {v.refusals.map((r, i) => (
                <li key={i}>
                  <span className="muted">
                    {istTime(r.at)} · {r.source ? SOURCE_LABELS[r.source as Source] : "—"}
                  </span>
                  <code>{r.message}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None yet. Use a “Try it” button to see the database refuse an out-of-order fetch.</p>
          )}
        </section>
        <section className="panel small">
          <h2>This demo run</h2>
          <p className="muted">
            {v.session.label} · started {istTime(v.session.started_at)}. Acting as {ROLE_LABEL[role]}; every step is recorded on the audit chain with that role.
          </p>
        </section>
      </aside>
    </div>
  );
}
