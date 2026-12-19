import type { ReactNode } from "react";
import type { KeyFacts } from "@/lib/kfs";
import { humanize, insightValue, istDate, istTime, pct, rupees } from "@/lib/format";
import type { OfferLine, OfferOption } from "@/lib/server/offer-view";

/** The simplified Key Fact Statement for one option (SOP §9). */
export function KeyFactsTable({ facts }: { facts: KeyFacts }) {
  const rows: [string, ReactNode][] = [
    ["Product", `${facts.product_name} (${facts.secured ? "secured" : "unsecured"}${facts.revolving ? ", revolving limit" : ""})`],
    [facts.revolving ? "Limit" : "Loan amount", rupees(facts.amount)],
    ["Interest rate", `${pct(facts.rate_annual, 2)} a year, fixed`],
    ["Tenure", `${facts.tenure_months} months${facts.revolving ? " (renewed yearly)" : ""}`],
    ...(facts.emi !== null
      ? ([
          ["Monthly instalment (EMI)", `${rupees(facts.emi)} × ${facts.instalments}`],
        ] as [string, ReactNode][])
      : ([["Interest", "charged only on the amount drawn"]] as [string, ReactNode][])),
    ["Processing fee", rupees(facts.processing_fee)],
    ["Amount you receive", rupees(facts.net_disbursed)],
    [facts.revolving ? "Interest for a year if fully drawn" : "Total interest", rupees(facts.total_interest)],
    [facts.revolving ? "Total if fully drawn for a year" : "Total amount you repay (with fee)", rupees(facts.total_payable)],
    ["Annual percentage rate (APR, with the fee)", pct(facts.apr, 2)],
    ["Part-prepayment", facts.part_prepayment ? "Allowed" : "Not allowed"],
    ["Cooling-off period, recovery agents, grievance officer", "Set by the bank's own KFS; not part of this demo"],
  ];
  return (
    <table className="kfs">
      <caption>Key Fact Statement (simplified) · demo values, not any bank&apos;s pricing</caption>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th scope="row">{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function OptionCard({ o, controls }: { o: OfferOption; controls: ReactNode }) {
  const f = o.facts;
  return (
    <article className={`option${o.isOffer ? " option-offer" : ""}`} aria-label={f.product_name}>
      <h3>
        {o.isOffer ? "Recommended: " : "Also suitable: "}
        {f.product_name} · {rupees(f.amount)} · {f.tenure_months} months
        {f.emi !== null ? ` · EMI ${rupees(f.emi)}` : ""}
      </h3>
      <h4>Why it fits your need</h4>
      <ul className="reasons">
        {o.why.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
      <p>
        <strong>Total cost:</strong> {rupees(f.total_payable - f.amount)} over {f.tenure_months} months (interest and fee).{" "}
        <strong>Lock-in:</strong> {f.part_prepayment ? "none; you can prepay part or all of it" : "part-prepayment is not allowed"}.
      </p>
      {o.evaluation.conditions.length > 0 ? (
        <p>
          <strong>Conditions:</strong> {o.evaluation.conditions.join("; ")}
        </p>
      ) : null}
      <KeyFactsTable facts={f} />
      {controls}
    </article>
  );
}

/**
 * The customer summary (SOP §9): the need in their words, the data checked
 * and what it showed, each option with why it fits, its total cost and
 * lock-in, and the Key Fact Statement. The same page prints as the PDF (D6).
 */
export function CustomerSummary({
  line,
  controlsFor,
}: {
  line: OfferLine;
  controlsFor: (o: OfferOption) => ReactNode;
}) {
  const { dc } = line;
  const d = dc.decision;
  const nl = dc.needLine;
  const shown = dc.insightSheet.insights.filter((i) => i.label !== "not_assessed" && i.value !== null);
  const flags = (dc.decision.products.find((p) => p.product_id === line.effective?.productId)?.gates ?? [])
    .filter((g) => g.gate === 2)
    .flatMap((g) => g.reasons);
  return (
    <section className="panel summary" aria-labelledby="summary-h">
      <h2 id="summary-h">Customer summary · need line {dc.lineNo} of {dc.lineCount}</h2>

      <h3>Your need, in your words</h3>
      <blockquote className="verbatim">{dc.verbatim ? `“${dc.verbatim}”` : "(your words were erased at your request)"}</blockquote>
      <p>
        We recorded this as: borrow {rupees(nl.amount)} for {humanize(nl.purpose)}
        {nl.tenure_months ? `, repaid over ${nl.tenure_months} months` : ""}
        {nl.asset_price ? `; the asset costs ${rupees(nl.asset_price)}` : ""}
        {nl.own_contribution ? ` and you put in ${rupees(nl.own_contribution)}` : ""}. Locked {istDate(dc.lockedAt)} {istTime(dc.lockedAt)} IST, version{" "}
        {dc.needVersion}, before any product was shown.
      </p>

      <h3>The data we checked, with your consent</h3>
      <ul className="reasons">
        {dc.consents.map((c) => (
          <li key={c.fetchId}>
            {c.label}: fetched {istDate(c.fetchedAt)} {istTime(c.fetchedAt)} IST
            {c.consentId ? <> under your consent <code>{c.consentId.slice(0, 8)}</code></> : " (the bank's own record; no consent needed)"}
          </li>
        ))}
      </ul>
      <h3>What it showed</h3>
      <table className="facts">
        <tbody>
          {shown.map((i) => (
            <tr key={i.key} className={i.label === "conflicting" ? "conflict" : undefined}>
              <th scope="row">{i.title}</th>
              <td>{insightValue(i)}</td>
              <td>
                <span className={`label label-${i.label}`}>{i.label}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {line.options.length > 0 ? (
        <>
          <h3>Your options</h3>
          {line.options.map((o) => (
            <OptionCard key={o.evaluation.product_id} o={o} controls={controlsFor(o)} />
          ))}
        </>
      ) : d.outcome === "refer" ? (
        <>
          <h3>What happens next</h3>
          <p>A credit officer will review your application, including:</p>
          <ul className="reasons">
            {d.reasons.map((r, i) => (
              <li key={i}>{r.message}</li>
            ))}
          </ul>
          <p>
            Target: a reply the same working day for a personal loan, within 3 working days for a business loan (SOP §10 service
            levels, to agree with the bank).
          </p>
        </>
      ) : d.outcome === "need_more_data" ? (
        <>
          <h3>What we still need</h3>
          <ul className="reasons">
            {d.reasons.map((r, i) => (
              <li key={i}>{r.message}</li>
            ))}
          </ul>
          <p>We will ask for a fresh consent for this; an earlier consent is never stretched to cover it.</p>
        </>
      ) : (
        <>
          <h3>Our decision: we can&apos;t offer a loan for this need</h3>
          <ul className="reasons">
            {d.reasons.map((r, i) => (
              <li key={i}>{r.message}</li>
            ))}
          </ul>
          {d.alternatives.length > 0 ? (
            <>
              <h4>What you could consider instead</h4>
              <ul className="reasons">
                {d.alternatives.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}

      {flags.length > 0 ? (
        <>
          <h3>For your information</h3>
          <p className="muted">Explained, never a condition of any offer (SOP §8, gate 2).</p>
          <ul className="reasons">
            {flags.map((r, i) => (
              <li key={i}>{r.message}</li>
            ))}
          </ul>
        </>
      ) : null}

      <p className="muted small">
        Synthetic data; demo values, not any bank&apos;s policy or pricing. Decision <code>{dc.decisionId.slice(0, 8)}</code> under policy{" "}
        {d.policy_version}, data as of {istDate(dc.asOf)}. Nothing here was recomputed for display.
      </p>
    </section>
  );
}
