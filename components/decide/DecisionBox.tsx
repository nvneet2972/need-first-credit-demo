import type { DecideCase } from "@/lib/decide-case";
import { istDate, istTime, OUTCOME_LABEL, rupees } from "@/lib/format";

const TAG_TEXT: Record<string, string> = {
  margin_from_own_funds: "Margin from own funds: the loan covers part of the price; the customer pays the rest",
  purpose_not_fully_funded: "Purpose not fully funded at this amount",
};

export function DecisionBox({ fc }: { fc: DecideCase }) {
  const d = fc.decision;
  const o = d.offered;
  const productName = o ? fc.policy.products.find((p) => p.id === o.product_id)?.name : null;
  return (
    <section className={`panel decision decision-${d.outcome}`} aria-labelledby="decision-h">
      <h2 id="decision-h">
        Decision: {OUTCOME_LABEL[d.outcome]}
        {o ? (
          <>
            {" "}
            · {productName} {rupees(o.amount)} · {o.tenure_months} months
            {o.emi !== null ? ` · EMI ${rupees(o.emi)}` : " · revolving limit"}
          </>
        ) : null}
      </h2>
      <ul className="reasons">
        {d.reasons.map((r, i) => (
          <li key={i}>{r.message}</li>
        ))}
      </ul>
      {d.tags.length > 0 ? (
        <p>
          {d.tags.map((t) => (
            <span key={t} className="tag" title={TAG_TEXT[t]}>
              {t.replace(/_/g, " ")}
            </span>
          ))}
        </p>
      ) : null}
      {d.alternatives.length > 0 ? (
        <>
          <h3>Alternatives to discuss</h3>
          <ul className="reasons">
            {d.alternatives.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="actions">
        <button type="button" disabled aria-describedby="step7-note">
          Explain to customer →
        </button>
        <button type="button" disabled aria-describedby="step7-note">
          RM override (reason code required)
        </button>
      </div>
      <p className="muted small" id="step7-note">
        Decided {istDate(fc.asOf)} {istTime(fc.asOf)} IST under policy {d.policy_version}, decision{" "}
        <code>{fc.decisionId.slice(0, 8)}</code>. Step 7 (explain, Key Fact Statement, product consent) comes in a later
        build.
      </p>
    </section>
  );
}
