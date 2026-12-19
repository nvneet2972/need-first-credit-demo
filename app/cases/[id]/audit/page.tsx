import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { istDate, istTime } from "@/lib/format";
import { actorNamer } from "@/lib/server/actor-names";
import { getDb } from "@/lib/server/app-db";
import { loadAuditView } from "@/lib/server/audit-view";
import styles from "./audit.module.css";
import { requireSession } from "@/lib/server/auth";

/** Design screen 7: the case's audit timeline, chain verification and policy versions. Read-only, every role. */
export default async function AuditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connection();
  await requireSession();
  const db = await getDb();
  const view = await loadAuditView(db, id);
  if (!view) notFound();
  const who = await actorNamer(db, view.events.map((e) => e.actor));

  const { check, events, policies } = view;
  const brokenAt = check.status === "broken" ? check.position : null;

  return (
    <main className={styles.page}>
      <p className="crumbs">
        <Link href="/">Cases</Link> / <Link href={`/cases/${view.caseId}`}>{view.title}</Link> /{" "}
        <Link href={`/cases/${view.caseId}/decide`}>Step 6 · Match + decide</Link> /{" "}
        <Link href={`/cases/${view.caseId}/offer`}>Step 7 · Explain + offer</Link> / Audit
      </p>
      <div className={styles.head}>
        <h1>Audit record</h1>
        <span className="muted small">
          Case status: <strong>{view.caseStatus}</strong> · demo run &ldquo;{view.session.label}&rdquo; started {istDate(view.session.startedAt)}
        </span>
      </div>

      <div className={`${styles.banner} ${check.status === "ok" ? styles.ok : styles.broken}`} role="status">
        {check.status === "ok" ? (
          <>
            Chain verified ✓ ({check.chainLength} events)
            <p>
              Every hash in this demo run&apos;s chain was recomputed in the database and matches, up to the stored head. {view.caseEventCount} of
              those events belong to this case.
            </p>
          </>
        ) : (
          <>
            {check.position !== null ? `Chain broken at position ${check.position}` : "Chain could not be verified"}
            <p>{check.message}</p>
          </>
        )}
      </div>

      <section className="panel" aria-labelledby="timeline-h">
        <h2 id="timeline-h">Event timeline</h2>
        <p className="muted small">
          In chain order. The chain covers the whole demo run, so positions skip where other cases wrote. Shaded rows are events of the run itself
          (start, demo clock, archive). Free text is on the chain only as a hash.
        </p>
        <div className="table-wrap">
          <table className={styles.timeline}>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Event</th>
                <th scope="col">Details</th>
                <th scope="col">Who</th>
                <th scope="col">When (IST)</th>
                <th scope="col">Row hash</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr
                  key={e.chainPos}
                  className={e.chainPos === brokenAt ? styles.brokenRow : e.scope === "run" ? styles.runRow : undefined}
                >
                  <td className={styles.pos}>{e.chainPos}</td>
                  <th scope="row">
                    <span className="cell-main">{e.label}</span>
                    <span className="cell-sub">
                      <code>{e.eventType}</code>
                      {e.scope === "run" ? " · demo run" : ""}
                    </span>
                  </th>
                  <td>{e.summary}</td>
                  <td>
                    <span className="cell-main">{e.roleLabel}</span>
                    <span className="cell-sub">{who(e.actor)}</span>
                  </td>
                  <td className={styles.nowrap}>
                    {istDate(e.createdAt)}
                    <span className="cell-sub">{istTime(e.createdAt)}</span>
                  </td>
                  <td>
                    <code className={styles.hash}>{e.hashPrefix}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel" aria-labelledby="policies-h">
        <h2 id="policies-h">Policy versions used</h2>
        {policies.length === 0 ? (
          <p className="muted">No decision has been recorded for this case yet.</p>
        ) : (
          <ul className={styles.policies}>
            {policies.map((p) => (
              <li key={`${p.version}-${p.policyKind}`}>
                <strong>{p.version}</strong>
                <span className="tag">{p.policyKind === "baseline" ? "baseline" : "what-if"}</span> {p.label}
                <span className="cell-sub">
                  {p.decisions} decision{p.decisions === 1 ? "" : "s"} · need line{p.lineNos.length === 1 ? "" : "s"} {p.lineNos.join(", ")} · first used{" "}
                  {istDate(p.firstUsedAt)} {istTime(p.firstUsedAt)} IST · content sha256 <code className={styles.hash}>{p.contentHashPrefix}</code>
                  {p.basedOn ? ` · based on ${p.basedOn}` : ""}
                </span>
                {p.changes.length > 0 ? (
                  <span className="cell-sub">
                    Changed thresholds: {p.changes.map((c) => `${c.id} ${c.from ?? "—"} → ${c.to ?? "—"}`).join(", ")}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">A what-if is stored as its own policy version and never replaces the baseline decision or reaches the customer.</p>
      </section>
    </main>
  );
}
