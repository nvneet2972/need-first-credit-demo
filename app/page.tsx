import Link from "next/link";
import { connection } from "next/server";
import { NewDemoRunButton } from "@/components/DemoControls";
import { humanize, istTime, OUTCOME_LABEL, PRODUCT_NAMES, rupees } from "@/lib/format";
import { getDb } from "@/lib/server/app-db";
import { currentSession, listCases, STAGE_LABEL, type CaseListItem, type SessionRow } from "@/lib/server/case-view";
import { buildPersonas, isPersonaId } from "@/sim/personas";

async function load(): Promise<{ session: SessionRow | null; cases: CaseListItem[] } | { error: string }> {
  try {
    const db = await getDb();
    const session = await currentSession(db);
    return { session, cases: session ? await listCases(db, session.id) : [] };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export default async function CaseList() {
  await connection();
  const data = await load();

  if ("error" in data) {
    return (
      <main className="cases">
        <h1>Cases</h1>
        <div className="panel">
          <h2 className="error">The database is not reachable</h2>
          <p>
            Start the local stack with <code>supabase start</code> (Docker must be running), then reload. Details: <code>{data.error}</code>
          </p>
        </div>
      </main>
    );
  }

  const { session, cases } = data;
  const personas = session ? buildPersonas(session.started_at) : null;

  return (
    <main className="cases">
      <h1>Cases</h1>
      <p className="muted">
        Six synthetic personas, each proving one SOP rule. Every value is fictional. Persona 1 waits at intake for a live walkthrough; personas 2–6
        were driven to a decision through the same steps by the seeding routine.
      </p>
      {!session ? (
        <div className="panel">
          <h2>No demo run yet</h2>
          <NewDemoRunButton hasRun={false} />
        </div>
      ) : (
        <>
          <div className="table-wrap panel">
            <table>
              <thead>
                <tr>
                  <th scope="col">Persona</th>
                  <th scope="col">Customer said</th>
                  <th scope="col">Where it is</th>
                  <th scope="col">Need</th>
                  <th scope="col">Decision</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((c) => {
                  const p = personas && c.persona_template && isPersonaId(c.persona_template) ? personas[c.persona_template] : null;
                  return (
                    <tr key={c.id}>
                      <th scope="row">
                        <Link href={`/cases/${c.id}`}>{p?.title ?? humanize(c.customer_type)}</Link>
                        <span className="cell-sub">{humanize(c.customer_type)}</span>
                      </th>
                      <td className="verbatim-cell">{p ? `“${p.says}”` : "—"}</td>
                      <td>
                        <span className={`stage stage-${c.stage}`}>{STAGE_LABEL[c.stage]}</span>
                      </td>
                      <td>
                        {c.lines.length
                          ? c.lines.map((l) => (
                              <span key={l.line_no} className="cell-main">
                                {humanize(l.purpose)} · {rupees(l.amount)}
                              </span>
                            ))
                          : "—"}
                      </td>
                      <td>
                        {c.lines.some((l) => l.outcome)
                          ? c.lines.map((l) =>
                              l.outcome ? (
                                <span key={l.line_no} className="cell-main">
                                  <span className={`outcome outcome-${l.outcome}`}>{OUTCOME_LABEL[l.outcome as keyof typeof OUTCOME_LABEL] ?? l.outcome}</span>
                                  {l.offered_product ? (
                                    <span className="cell-sub">
                                      {PRODUCT_NAMES[l.offered_product] ?? l.offered_product} {rupees(l.offered_amount)}
                                    </span>
                                  ) : null}
                                  {p ? (
                                    <Link className="cell-sub" href={`/cases/${p.id}/decide`}>
                                      Step 6 view →
                                    </Link>
                                  ) : null}
                                </span>
                              ) : null,
                            )
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted">
            {session.label} · started {istTime(session.started_at)}
          </p>
          <NewDemoRunButton hasRun />
        </>
      )}
    </main>
  );
}
