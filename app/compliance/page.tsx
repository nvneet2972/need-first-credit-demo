import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { SOURCE_LABELS, type Source } from "@/engine";
import { humanize, OUTCOME_LABEL, pct } from "@/lib/format";
import { getDb } from "@/lib/server/app-db";
import { currentSession, type SessionRow } from "@/lib/server/case-view";
import { loadMetrics, OUTCOMES, type ConsentCounts, type ConsentGroup, type Metrics } from "@/lib/server/metrics";
import styles from "./compliance.module.css";
import { requireSession } from "@/lib/server/auth";

const KIND_LABEL = { choose_product: "Another eligible product (no approval)", raise_risk: "Referred product (raises risk)" } as const;
const STATUS_LABEL = { effective: "in force", pending: "waiting for a credit officer", approved: "approved", rejected: "rejected" } as const;

async function load(): Promise<{ session: SessionRow | null; metrics: Metrics | null } | { error: string }> {
  try {
    const db = await getDb();
    const session = await currentSession(db);
    return { session, metrics: session ? await loadMetrics(db, session.id) : null };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function Tile({ label, value, note, status }: { label: string; value: string; note: string; status?: "pass" | "fail" }) {
  return (
    <div className={`${styles.tile} ${status ? styles[status] : ""}`}>
      <p className={styles.tileLabel}>{label}</p>
      <p className={styles.tileValue}>{value}</p>
      <p className={styles.tileNote}>{note}</p>
    </div>
  );
}

function Group({ id, title, definition, children }: { id: string; title: string; definition: ReactNode; children: ReactNode }) {
  return (
    <section className="panel" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <p className={styles.definition}>{definition}</p>
      <div className="table-wrap">{children}</div>
    </section>
  );
}

/** A two-column table of counts. */
function Counts({ rows, head }: { rows: [ReactNode, ReactNode][]; head: [string, string] }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">{head[0]}</th>
          <th scope="col" className={styles.num}>
            {head[1]}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([k, v], i) => (
          <tr key={i}>
            <th scope="row">{k}</th>
            <td className={styles.num}>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ConsentTable({ head, groups, label, total }: { head: string; groups: ConsentGroup<string>[]; label: (k: string) => string; total?: ConsentCounts }) {
  const row = (g: ConsentCounts, name: string, cls?: string) => (
    <tr key={name} className={cls}>
      <th scope="row">{name}</th>
      <td className={styles.num}>{g.granted}</td>
      <td className={styles.num}>{g.active}</td>
      <td className={styles.num}>{g.withdrawn}</td>
      <td className={styles.num}>{g.expired}</td>
    </tr>
  );
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">{head}</th>
          <th scope="col" className={styles.num}>Granted</th>
          <th scope="col" className={styles.num}>Active</th>
          <th scope="col" className={styles.num}>Withdrawn</th>
          <th scope="col" className={styles.num}>Expired</th>
        </tr>
      </thead>
      <tbody>
        {groups.length === 0 ? (
          <tr>
            <td colSpan={5} className="muted">
              No consents yet.
            </td>
          </tr>
        ) : (
          groups.map((g) => row(g, label(g.key)))
        )}
        {total && groups.length > 1 ? row(total, "All", styles.total) : null}
      </tbody>
    </table>
  );
}

export default async function CompliancePage() {
  await connection();
  await requireSession();
  const data = await load();

  if ("error" in data) {
    return (
      <main className="cases">
        <h1>Compliance metrics</h1>
        <div className="panel">
          <h2 className="error">The database is not reachable</h2>
          <p>
            Start the local stack with <code>supabase start</code> (Docker must be running), then reload. Details: <code>{data.error}</code>
          </p>
        </div>
      </main>
    );
  }

  const { session, metrics: m } = data;
  if (!session || !m) {
    return (
      <main className="cases">
        <p className="crumbs">
          <Link href="/">Cases</Link> / Compliance metrics
        </p>
        <h1>Compliance metrics</h1>
        <div className="panel">
          <h2>No demo run yet</h2>
          <p>
            Start a demo run from the <Link href="/">case list</Link>; the metrics are computed from its data.
          </p>
        </div>
      </main>
    );
  }

  const { decisions: d, overrides: o, bureau: b } = m;
  const ratio = (x: number | null, num: number, den: number) => (x === null ? "—" : `${pct(x)} (${num} of ${den})`);

  return (
    <main className="cases">
      <p className="crumbs">
        <Link href="/">Cases</Link> / Compliance metrics
      </p>
      <h1>Compliance metrics (SOP §10 monthly report)</h1>
      <p className="muted">
        Computed live from this demo run&apos;s synthetic data ({session.label}), not from any real portfolio. Read-only and visible to every role;
        Compliance is the intended reader. Decision metrics read baseline decisions only: a what-if re-run is never counted. Targets are demo
        values, not any bank&apos;s policy.
      </p>

      <div className={styles.headline}>
        <Tile
          label="Audit chain"
          value={m.audit.verified ? "Verified ✓" : "Broken ✗"}
          note={m.audit.verified ? `${m.audit.events} events, every hash recomputed in the database` : m.audit.chain}
          status={m.audit.verified ? "pass" : "fail"}
        />
        <Tile
          label="Bureau pulls without a borrowing need"
          value={`${b.withoutBorrowingNeed} ${b.pass ? "✓" : "✗"}`}
          note={`Target ${b.target} · ${b.pulls} bureau pull${b.pulls === 1 ? "" : "s"} in this run`}
          status={b.pass ? "pass" : "fail"}
        />
        <Tile label="Referral rate" value={d.referralRate === null ? "—" : pct(d.referralRate)} note={`${d.byOutcome.refer} of ${d.decided} decided need lines`} />
        <Tile label="Override rate" value={o.overrideRate === null ? "—" : pct(o.overrideRate)} note={`${o.decisionsOverridden} of ${d.decided} decisions overridden`} />
      </div>

      <div className={styles.groups}>
        <Group
          id="consent-need-h"
          title="Consents per need type"
          definition="Every consent the customer gave (SOP §5), one per source per need line, by the need type of the line it was given for. An active consent past its expiry counts as expired."
        >
          <ConsentTable head="Need type" groups={m.consents.byNeedType} label={(k) => humanize(k)} />
        </Group>

        <Group id="consent-purpose-h" title="Consents per purpose" definition="The same consents, by the purpose of the need line they were given for.">
          <ConsentTable head="Purpose" groups={m.consents.byPurpose} label={(k) => humanize(k)} total={m.consents.total} />
        </Group>

        <Group id="consent-source-h" title="Consents per source" definition="The same consents, by the data source each one opens. The bank's own records need no consent and are not listed.">
          <ConsentTable head="Source" groups={m.consents.bySource} label={(k) => SOURCE_LABELS[k as Source] ?? humanize(k)} total={m.consents.total} />
        </Group>

        <Group
          id="bureau-h"
          title="Bureau pulls"
          definition={
            <>
              A bureau pull is a fetch from the credit or commercial bureau. It has a borrowing need when the need line it was fetched for is a Borrow
              need whose requirement was locked before the pull. Target for the rest: {b.target}.
            </>
          }
        >
          <Counts
            head={["Measure", "Count"]}
            rows={[
              ["Bureau pulls", b.pulls],
              ["Without a borrowing need", b.withoutBorrowingNeed],
              ["Against the target of 0", b.pass ? "met ✓" : "missed ✗"],
            ]}
          />
        </Group>

        <Group
          id="outcomes-h"
          title="Decisions by outcome"
          definition="The newest baseline decision on each need line of a locked requirement. Referral rate = referrals ÷ decided need lines."
        >
          <Counts
            head={["Outcome", "Need lines"]}
            rows={[...OUTCOMES.map((x) => [OUTCOME_LABEL[x], d.byOutcome[x]] as [ReactNode, ReactNode]), ["Referral rate", ratio(d.referralRate, d.byOutcome.refer, d.decided)]]}
          />
        </Group>

        <Group
          id="redirect-h"
          title="Product-first redirects"
          definition="The customer named a catalog product and the decision offered a different one, because the need decides the product (SOP §3a)."
        >
          <Counts
            head={["Measure", "Need lines"]}
            rows={[
              ["Customer named a catalog product", m.redirects.namedCatalogProduct],
              ["… and the decision made an offer", m.redirects.namedAndOffered],
              ["… of a different product (redirect)", m.redirects.redirects],
              ["Redirect rate", ratio(m.redirects.rate, m.redirects.redirects, m.redirects.namedAndOffered)],
            ]}
          />
        </Group>

        <Group
          id="overrides-h"
          title="RM overrides"
          definition="Overrides on the decisions counted above (SOP §9), each with a reason code and a note. Override rate = decisions with an override ÷ decided need lines. Risk-raising approval rate = approved ÷ (approved + rejected)."
        >
          <Counts
            head={["Override", "Count"]}
            rows={[
              ...(o.byKindStatus.length === 0
                ? [["No overrides yet", 0] as [ReactNode, ReactNode]]
                : o.byKindStatus.map((r) => [`${KIND_LABEL[r.kind]}: ${STATUS_LABEL[r.status]}`, r.count] as [ReactNode, ReactNode])),
              ["Override rate", ratio(o.overrideRate, o.decisionsOverridden, d.decided)],
              [
                "Risk-raising approval rate",
                o.riskRaising.approvalRate === null
                  ? `— (${o.riskRaising.pending} waiting)`
                  : `${ratio(o.riskRaising.approvalRate, o.riskRaising.approved, o.riskRaising.approved + o.riskRaising.rejected)}${o.riskRaising.pending ? `, ${o.riskRaising.pending} waiting` : ""}`,
              ],
            ]}
          />
        </Group>

        <Group
          id="product-consent-h"
          title="Product consent and the 30-day check"
          definition="The customer's answer per product offered (Yes needs an OTP), and the independent call 30 days after a Yes, on the demo clock."
        >
          <Counts
            head={["Measure", "Count"]}
            rows={[
              ["Customer said Yes", m.productConsents.yes],
              ["Customer said No", m.productConsents.no],
              ["30-day checks scheduled", m.thirtyDayChecks.scheduled],
              ["… done", m.thirtyDayChecks.done],
              ["… customer understood the product", m.thirtyDayChecks.understood],
              ["… product still serves the locked need", m.thirtyDayChecks.matchesNeed],
            ]}
          />
        </Group>

        <Group
          id="refusals-h"
          title="Refused by the database"
          definition="Out-of-order actions the database refused and logged on the audit chain, such as a fetch before the need was locked or without an active consent."
        >
          <Counts
            head={["Source asked for", "Refusals"]}
            rows={[
              ...m.refusals.bySource.map((r) => [SOURCE_LABELS[r.source as Source] ?? humanize(r.source), r.count] as [ReactNode, ReactNode]),
              ["All refusals", m.refusals.total],
            ]}
          />
        </Group>

        <Group
          id="audit-h"
          title="Audit chain"
          definition="Every event of this run on one hash chain; the database recomputes each hash and checks the chain head."
        >
          <Counts
            head={["Measure", "Value"]}
            rows={[
              ["Chain status", m.audit.verified ? "verified ✓" : m.audit.chain],
              ["Events on the chain", m.audit.events],
            ]}
          />
        </Group>
      </div>
    </main>
  );
}
