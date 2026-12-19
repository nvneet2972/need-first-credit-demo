import Link from "next/link";
import { connection } from "next/server";
import { OverrideReview } from "@/components/offer/OfferControls";
import { humanize, istDate, istTime, rupees } from "@/lib/format";
import { currentRole, ROLE_LABEL } from "@/lib/server/actor";
import { actorNamer } from "@/lib/server/actor-names";
import { getDb } from "@/lib/server/app-db";
import { currentSession, type SessionRow } from "@/lib/server/case-view";
import { loadQueue, RESOLVED_LIMIT, type Queue } from "@/lib/server/queue-view";
import styles from "./queue.module.css";
import { requireSession } from "@/lib/server/auth";

async function load(): Promise<{ session: SessionRow | null; queue: Queue | null; who: (actor: string | null | undefined) => string } | { error: string }> {
  try {
    const db = await getDb();
    const session = await currentSession(db);
    const queue = session ? await loadQueue(db, session.id) : null;
    const actors = queue ? [...queue.waiting.map((w) => w.requestedBy), ...queue.resolved.flatMap((o) => [o.requestedBy, o.resolvedBy])] : [];
    return { session, queue, who: await actorNamer(db, actors) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Case age on the demo clock. */
function age(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / 1440)} days`;
}

const when = (iso: string) => `${istDate(iso)}, ${istTime(iso)} IST`;

export default async function ReferralQueue() {
  await connection();
  await requireSession();
  const data = await load();

  if ("error" in data) {
    return (
      <main className="cases">
        <h1>Referral queue</h1>
        <div className="panel">
          <h2 className="error">The database is not reachable</h2>
          <p>
            Start the local stack with <code>supabase start</code> (Docker must be running), then reload. Details: <code>{data.error}</code>
          </p>
        </div>
      </main>
    );
  }

  const { session, queue, who } = data;
  const role = await currentRole();
  const canAct = role === "credit_officer";

  return (
    <main className="cases">
      <p className="crumbs">
        <Link href="/">Cases</Link> / Referral queue
      </p>
      <h1>Referral queue</h1>
      <p className="muted">
        What waits for a credit officer in this demo run: overrides that raise risk, and need lines the engine referred. Built from the stored
        baseline decisions only; a what-if never adds a line here or takes one out. Every value is synthetic.
      </p>

      {!session || !queue ? (
        <div className="panel">
          <h2>No demo run yet</h2>
          <p>
            Start one from the <Link href="/">case list</Link>.
          </p>
        </div>
      ) : (
        <>
          <nav className={styles.counts} aria-label="Queue sections">
            <a href="#waiting">
              Waiting for your approval <span className={`${styles.count} ${queue.counts.waiting > 0 ? styles.countHot : ""}`}>{queue.counts.waiting}</span>
            </a>
            <a href="#referred">
              Referred, no override requested <span className={styles.count}>{queue.counts.referred}</span>
            </a>
            <a href="#resolved">
              Recently resolved <span className={styles.count}>{queue.counts.resolved}</span>
            </a>
          </nav>

          {!canAct ? (
            <p className={styles.readOnly}>
              Read-only as {ROLE_LABEL[role]}. Switch to Credit officer (top right) to approve or reject an override.
            </p>
          ) : null}

          <section className="panel" aria-labelledby="waiting">
            <div className={styles.sectionHead}>
              <h2 id="waiting">Waiting for your approval</h2>
              <span className={`${styles.count} ${queue.counts.waiting > 0 ? styles.countHot : ""}`}>{queue.counts.waiting}</span>
            </div>
            {queue.waiting.length === 0 ? (
              <p className="muted">No override is waiting. An RM&apos;s request to offer a referred product appears here (Step 7).</p>
            ) : (
              <ul className={styles.items}>
                {queue.waiting.map((w) => (
                  <li key={w.overrideId} className={styles.item}>
                    <div>
                      <h3>
                        <Link href={w.offerHref}>{w.title}</Link>
                      </h3>
                      <p className="muted small">
                        Need line {w.lineNo}: {humanize(w.purpose)} · {rupees(w.amount)} · case open {age(w.ageMinutes)}
                      </p>
                      <p className={styles.ask}>
                        <strong>
                          RM asks to offer {w.productName} {rupees(w.overrideAmount)}
                        </strong>{" "}
                        · {w.reasonLabel}
                        <span className="cell-sub">
                          RM&apos;s note: {w.note} · requested by {who(w.requestedBy)}, {when(w.requestedAt)}
                        </span>
                      </p>
                      <div className={styles.why}>
                        <h4>The engine referred {w.productName} because</h4>
                        {w.referReasons.length ? (
                          <ul className="reasons">
                            {w.referReasons.map((r) => (
                              <li key={r}>{r}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="muted small">No refer reason is stored for this product.</p>
                        )}
                      </div>
                      {w.superseded ? (
                        <p className={`small ${styles.stale}`}>A newer baseline decision replaced the one this override was asked on.</p>
                      ) : null}
                      <p className={styles.links}>
                        <Link href={w.decideHref}>Step 6 · match + decide →</Link>
                        <Link href={w.offerHref}>Step 7 · explain + offer →</Link>
                      </p>
                    </div>
                    <div>
                      <OverrideReview caseId={w.caseId} overrideId={w.overrideId} canAct={canAct} />
                      {!canAct ? <p className="muted small">Switch to Credit officer to approve or reject it.</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel" aria-labelledby="referred">
            <div className={styles.sectionHead}>
              <h2 id="referred">Referred, no override requested</h2>
              <span className={styles.count}>{queue.counts.referred}</span>
            </div>
            <p className="muted small">
              The engine referred these need lines and no override is waiting or in force. The RM can ask for one in Step 7; until then the case
              stays open.
            </p>
            {queue.referred.length === 0 ? (
              <p className="muted">No referred need line is open.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Case</th>
                      <th scope="col">Need</th>
                      <th scope="col">Referred products and why</th>
                      <th scope="col">Open</th>
                      <th scope="col">Go to</th>
                    </tr>
                  </thead>
                  <tbody>
                    {queue.referred.map((r) => (
                      <tr key={r.needLineId}>
                        <th scope="row">
                          <Link href={r.offerHref}>{r.title}</Link>
                          <span className="cell-sub">{humanize(r.customerType)}</span>
                        </th>
                        <td>
                          <span className="cell-main">
                            {r.lineNo}. {humanize(r.purpose)}
                          </span>
                          <span className="cell-sub">{rupees(r.amount)}</span>
                        </td>
                        <td>
                          {r.referredProducts.map((p) => (
                            <div key={p.productId}>
                              <span className="cell-main">
                                {p.productName} {p.amount !== null ? `· up to ${rupees(p.amount)}` : ""}
                              </span>
                              <ul className="reasons small">
                                {p.reasons.map((x) => (
                                  <li key={x}>{x}</li>
                                ))}
                              </ul>
                            </div>
                          ))}
                          {r.rejectedOverrides > 0 ? (
                            <span className="cell-sub">
                              {r.rejectedOverrides === 1 ? "1 override was" : `${r.rejectedOverrides} overrides were`} rejected on this decision.
                            </span>
                          ) : null}
                        </td>
                        <td className={styles.nowrap}>
                          {age(r.ageMinutes)}
                          <span className="cell-sub">decided {istTime(r.decidedAt)} IST</span>
                        </td>
                        <td className={styles.nowrap}>
                          <Link href={r.decideHref}>Step 6 →</Link>
                          <br />
                          <Link href={r.offerHref}>Step 7 →</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel" aria-labelledby="resolved">
            <div className={styles.sectionHead}>
              <h2 id="resolved">Recently resolved</h2>
              <span className={styles.count}>{queue.counts.resolved}</span>
            </div>
            {queue.resolved.length === 0 ? (
              <p className="muted">Nothing resolved yet in this run.</p>
            ) : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Case</th>
                        <th scope="col">Override asked</th>
                        <th scope="col">Outcome</th>
                        <th scope="col">Credit officer&apos;s note</th>
                        <th scope="col">Resolved</th>
                      </tr>
                    </thead>
                    <tbody>
                      {queue.resolved.map((o) => (
                        <tr key={o.overrideId}>
                          <th scope="row">
                            <Link href={o.offerHref}>{o.title}</Link>
                            <span className="cell-sub">
                              Need line {o.lineNo}: {humanize(o.purpose)} · {rupees(o.amount)}
                            </span>
                          </th>
                          <td>
                            {o.productName} {rupees(o.overrideAmount)}
                            <span className="cell-sub">
                              {o.reasonLabel} · asked by {who(o.requestedBy)}, {when(o.requestedAt)}
                            </span>
                          </td>
                          <td>
                            <span className={o.status === "approved" ? styles.approved : styles.rejected}>
                              {o.status === "approved" ? "Approved" : "Rejected"}
                            </span>
                          </td>
                          <td>{o.resolutionNote ?? "—"}</td>
                          <td className={styles.nowrap}>
                            {who(o.resolvedBy)}
                            <span className="cell-sub">{when(o.resolvedAt)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {queue.counts.resolved > queue.resolved.length ? (
                  <p className="muted small">Showing the newest {RESOLVED_LIMIT} of {queue.counts.resolved}.</p>
                ) : null}
              </>
            )}
          </section>

          <p className="muted small">{session.label}</p>
        </>
      )}
    </main>
  );
}
