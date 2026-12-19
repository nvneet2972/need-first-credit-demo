import type { GateReason } from "@/engine";
import type { DecideCase } from "@/lib/decide-case";
import { istTime, rupees } from "@/lib/format";
import { RuleChip } from "./StatusChip";

function ruleRefs(reasons: GateReason[]) {
  const seen = new Map<string, number>();
  for (const r of reasons) if (r.rule) seen.set(r.rule.rule_id, r.rule.rule_version);
  return [...seen.entries()];
}

export function WhyChain({ fc }: { fc: DecideCase }) {
  const d = fc.decision;
  const sheet = fc.insightSheet.insights;
  const income = sheet.find((i) => i.key === "monthly_income");
  const score = sheet.find((i) => i.key === "credit_score");
  const emis = sheet.find((i) => i.key === "existing_emis");
  const top = d.products.find((p) => p.product_id === d.offered?.product_id) ?? null;
  const allReasons = (top ? [top] : d.products).flatMap((p) => p.gates.flatMap((g) => g.reasons));
  const refs = ruleRefs(allReasons);
  const eligible = d.products.filter((p) => p.status === "eligible").sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));

  return (
    <section className="panel" aria-labelledby="why-h">
      <h2 id="why-h">{d.outcome === "offer" ? "Why this offer?" : "Why this decision?"}</h2>
      <ol className="chain">
        <li>
          Need v{fc.needVersion} · locked {istTime(fc.lockedAt)} · verbatim text
        </li>
        <li>
          {fc.consents.map((c) => (
            <span key={c.fetchId} className="chain-line">
              {c.consentId ? `Consent ${c.consentId.slice(0, 8)} (${istTime(c.grantedAt)})` : "Bank record, no consent needed"} ·{" "}
              {c.label} · fetched {istTime(c.fetchedAt)}
            </span>
          ))}
        </li>
        <li>
          {income ? (
            <span className="chain-line">
              Income used: {rupees(typeof income.value === "number" ? income.value : null)} ({income.label})
            </span>
          ) : null}
          {emis ? <span className="chain-line">Existing EMIs: {rupees(emis.value as number)} a month</span> : null}
          {score ? (
            <span className="chain-line">
              Score: {score.value === null ? "no credit history" : String(score.value)} ({score.detail})
            </span>
          ) : null}
        </li>
        <li>
          {top && top.limits ? (
            <>
              <span className="chain-line">
                Lowest of the limits: {rupees(top.limits.eligible)} ({top.limits.binding.replace("_", " ")})
              </span>
              {top.gates
                .flatMap((g) => g.reasons)
                .filter((r) => r.code === "FOIR_AFTER" || r.code === "DSCR_AT_OFFER")
                .map((r) => (
                  <span key={r.code} className="chain-line">
                    {r.message}
                  </span>
                ))}
            </>
          ) : (
            d.reasons.map((r, i) => (
              <span key={i} className="chain-line">
                {r.message}
              </span>
            ))
          )}
        </li>
        {refs.length > 0 ? (
          <li>
            Rules applied:{" "}
            {refs.map(([id, v]) => (
              <RuleChip key={id} id={id} version={v} />
            ))}
          </li>
        ) : null}
        <li>
          {top
            ? `Rank #1 of ${eligible.length} eligible: fit, then total cost${
                eligible.length > 1 ? ` (${eligible.map((p) => `${p.product_name} ${rupees(p.total_cost)}`).join(" vs ")})` : ""
              }. Commission is not an input.`
            : "No product ranked. Commission is never an input."}
        </li>
      </ol>
    </section>
  );
}
