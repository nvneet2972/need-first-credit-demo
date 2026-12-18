import Link from "next/link";
import { connection } from "next/server";
import { humanize, OUTCOME_LABEL, rupees } from "@/lib/format";
import { loadFixtureCase, sessionStartFor } from "@/lib/fixture-case";
import { PERSONA_IDS } from "@/sim/personas";

export default async function CaseList() {
  await connection();
  const sessionStart = sessionStartFor(new Date());
  const cases = PERSONA_IDS.map((id) => loadFixtureCase(id, sessionStart));
  return (
    <main className="cases">
      <h1>Cases</h1>
      <p className="muted">
        Six synthetic personas, each proving one SOP rule. Every value is fictional. Open a case at step 6 (match +
        decide).
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Persona</th>
              <th scope="col">Customer said</th>
              <th scope="col">Need</th>
              <th scope="col">Decision</th>
            </tr>
          </thead>
          <tbody>
            {cases.map((fc, i) => {
              const o = fc.decision.offered;
              const name = o ? fc.policy.products.find((p) => p.id === o.product_id)?.name : null;
              return (
                <tr key={fc.persona.id}>
                  <td>{i + 1}</td>
                  <th scope="row">
                    <Link href={`/cases/${fc.persona.id}/decide`}>{fc.persona.title}</Link>
                    <span className="cell-sub">{humanize(fc.persona.profile.customer_type)}</span>
                  </th>
                  <td className="verbatim-cell">“{fc.persona.says}”</td>
                  <td>
                    {humanize(fc.persona.needLine.purpose)} · {rupees(fc.persona.needLine.amount)}
                  </td>
                  <td>
                    <span className={`outcome outcome-${fc.decision.outcome}`}>{OUTCOME_LABEL[fc.decision.outcome]}</span>
                    {o ? <span className="cell-sub">{name} {rupees(o.amount)}</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}
