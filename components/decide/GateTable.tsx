import type { GateResult, Policy, ProductEvaluation } from "@/engine";
import type { FixtureCase } from "@/lib/fixture-case";
import { short } from "@/lib/format";
import { RuleChip, StatusChip } from "./StatusChip";

/** Workings shown under "Show workings" rather than in the cell. NO_HISTORY and DSCR_AT_OFFER stay visible: they are the lesson. */
const NOTE_CODES = new Set(["TENURE", "FOIR_LIMIT", "DSCR_LIMIT", "COLLATERAL_LIMIT", "FOIR_AFTER"]);

const BINDING_LABEL = { foir: "FOIR limit", dscr: "DSCR limit", collateral: "collateral limit", product_cap: "product cap", requested: "requested" } as const;

function collateralLabel(policy: Policy, p: ProductEvaluation): string {
  const basis = policy.products.find((x) => x.id === p.product_id)?.limit_basis;
  if (basis === "od_credits") return "1.5× credits";
  if (basis === "drawing_power") return "drawing power";
  return "LTV";
}

function Reasons({ g, skip }: { g: GateResult; skip?: Set<string> }) {
  const shown = g.reasons.filter((r) => !skip?.has(r.code));
  if (shown.length === 0) return null;
  return (
    <ul className="reasons">
      {shown.map((r, i) => (
        <li key={i}>
          {r.message}
          {r.rule ? (
            <>
              {" "}
              <RuleChip id={r.rule.rule_id} version={r.rule.rule_version} />
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function EligibilityCell({ g, p, policy }: { g: GateResult; p: ProductEvaluation; policy: Policy }) {
  const notes = g.reasons.filter((r) => NOTE_CODES.has(r.code));
  const l = p.limits;
  return (
    <>
      <StatusChip status={g.status} />
      {l && g.status !== "fail" ? (
        <p className="cell-main">
          {short(l.eligible)} = {BINDING_LABEL[l.binding]}
        </p>
      ) : null}
      {l ? (
        <p className="cell-sub">
          {[
            l.foir !== null ? `FOIR ${short(l.foir)}` : null,
            l.dscr !== null ? `DSCR ${short(l.dscr)}` : null,
            l.collateral !== null ? `${collateralLabel(policy, p)} ${short(l.collateral)}` : null,
            `cap ${short(l.product_cap)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      <Reasons g={g} skip={NOTE_CODES} />
      {notes.length > 0 ? (
        <details className="workings">
          <summary>Show workings</summary>
          <Reasons g={{ ...g, reasons: notes }} />
        </details>
      ) : null}
    </>
  );
}

function Cell({ g, p, policy }: { g: GateResult | undefined; p: ProductEvaluation; policy: Policy }) {
  if (!g || g.status === "not_reached") return <span className="muted">—</span>;
  if (g.gate === 3) return <EligibilityCell g={g} p={p} policy={policy} />;
  if (g.gate === 4) {
    return (
      <>
        <StatusChip status={g.status} />
        {g.reasons.length === 0 ? <p className="cell-sub">no business rule applies</p> : <Reasons g={g} />}
        {p.tags.length > 0 ? <p className="cell-sub">tags: {p.tags.join(", ")}</p> : null}
      </>
    );
  }
  return (
    <>
      <StatusChip status={g.status} />
      <Reasons g={g} />
    </>
  );
}

const STATUS_ORDER = { eligible: 0, refer: 1, need_data: 2, declined: 3 } as const;

export function GateTable({ fc }: { fc: FixtureCase }) {
  const { decision, policy, excluded } = fc;
  // Ranked products first, in rank order; then referred, need-data, declined.
  const products = [...decision.products].sort(
    (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.rank ?? 99) - (b.rank ?? 99),
  );
  return (
    <section className="panel" aria-labelledby="gates-h">
      <h2 id="gates-h">Five gates · every product considered</h2>
      <div className="table-wrap">
        <table className="gates">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">1 Hard stops</th>
              <th scope="col">2 Foundation</th>
              <th scope="col">3 Eligibility (lowest of 4 limits)</th>
              <th scope="col">4 Business rules</th>
              <th scope="col">5 Rank</th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.product_id} className={p.product_id === decision.offered?.product_id ? "offered" : undefined}>
                <th scope="row">
                  {p.product_name}
                  <span className="cell-sub">
                    {(p.rate_annual * 100).toFixed(2)}% a year
                    {p.emi ? ` · EMI ${short(p.emi)}` : ""}
                  </span>
                </th>
                {([1, 2, 3, 4, 5] as const).map((n) => (
                  <td key={n}>
                    <Cell g={p.gates.find((g) => g.gate === n)} p={p} policy={policy} />
                  </td>
                ))}
              </tr>
            ))}
            {excluded.map((e) => (
              <tr key={e.product_id} className="excluded">
                <th scope="row">{e.product_name}</th>
                <td colSpan={5} className="muted">
                  Not considered: {e.reason.charAt(0).toLowerCase() + e.reason.slice(1)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
