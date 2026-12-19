/**
 * Compliance dashboard read model: the SOP §10 monthly report metrics,
 * computed from one demo run's data (every query is scoped to the session).
 *
 * Decision metrics read baseline decisions only (D26): a what-if re-run
 * stores decisions of its own, and none of them is counted here. Each metric
 * is one small SELECT over the existing tables; no SQL objects are added.
 * Targets are demo values, not any bank's policy.
 */
import type { Source } from "@/engine";
import { callRpc, type SqlClient } from "./db";

export type Outcome = "offer" | "refer" | "need_more_data" | "decline";
export const OUTCOMES: Outcome[] = ["offer", "refer", "need_more_data", "decline"];

export type ConsentCounts = { granted: number; active: number; withdrawn: number; expired: number };
export type ConsentGroup<K extends string> = { key: K } & ConsentCounts;

export type OverrideKind = "choose_product" | "raise_risk";
export type OverrideStatus = "effective" | "pending" | "approved" | "rejected";

export type Metrics = {
  sessionId: string;
  consents: {
    total: ConsentCounts;
    byNeedType: ConsentGroup<string>[];
    byPurpose: ConsentGroup<string>[];
    bySource: ConsentGroup<Source>[];
  };
  bureau: { pulls: number; withoutBorrowingNeed: number; target: 0; pass: boolean };
  decisions: { decided: number; byOutcome: Record<Outcome, number>; referralRate: number | null };
  redirects: { namedCatalogProduct: number; namedAndOffered: number; redirects: number; rate: number | null };
  overrides: {
    total: number;
    byKindStatus: { kind: OverrideKind; status: OverrideStatus; count: number }[];
    decisionsOverridden: number;
    overrideRate: number | null;
    riskRaising: { requested: number; pending: number; approved: number; rejected: number; approvalRate: number | null };
  };
  productConsents: { yes: number; no: number };
  thirtyDayChecks: { scheduled: number; done: number; understood: number; matchesNeed: number };
  refusals: { total: number; bySource: { source: string; count: number }[] };
  audit: { chain: string; verified: boolean; events: number };
};

const rate = (num: number, den: number) => (den === 0 ? null : num / den);

/**
 * The decision each need line stands on: its newest baseline decision (the
 * same order close_case uses), for need lines of a locked requirement only.
 * A superseded requirement's lines were replaced by the customer's edit, so
 * they are not counted; a draft has no decision yet. $1 is the session.
 */
const LATEST_BASELINE = `
  latest as (
    select distinct on (d.need_line_id) d.id, d.need_line_id, d.outcome, d.offered_product
      from public.baseline_decisions d
      join public.requirements r on r.id = d.requirement_row_id
      join public.cases k on k.id = d.case_id
     where k.demo_session_id = $1 and r.status = 'locked'
     order by d.need_line_id, d.created_at desc, d.id desc)`;

function sumConsents<K extends string>(rows: ConsentRow[], keyOf: (r: ConsentRow) => K): ConsentGroup<K>[] {
  const out = new Map<K, ConsentGroup<K>>();
  for (const r of rows) {
    const key = keyOf(r);
    const g = out.get(key) ?? { key, granted: 0, active: 0, withdrawn: 0, expired: 0 };
    g.granted += r.n;
    g[r.status] += r.n;
    out.set(key, g);
  }
  return [...out.values()].sort((a, b) => b.granted - a.granted || a.key.localeCompare(b.key));
}

type ConsentRow = { need_type: string; purpose: string; source: Source; status: "active" | "withdrawn" | "expired"; n: number };

export async function loadMetrics(db: SqlClient, sessionId: string): Promise<Metrics> {
  // Consents granted (SOP §5), one row per source per need line, attributed to
  // the need line it was given for. An active consent past its expiry counts
  // as expired, as the case screen shows it.
  const consentRows = await db.query<ConsentRow>(
    `select nl.need_type, nl.purpose, c.source,
            case when c.status = 'active' and c.expires_at <= clock_timestamp() then 'expired' else c.status end as status,
            count(*)::int as n
       from public.consents c
       join public.need_lines nl on nl.id = c.need_line_id
       join public.cases k on k.id = c.case_id
      where k.demo_session_id = $1
      group by 1, 2, 3, 4`,
    [sessionId],
  );
  const [total] = sumConsents(consentRows, () => "all");

  // Bureau pulls without a borrowing need (target 0). A bureau pull is a fetch
  // from the credit bureau or the commercial bureau. It has a borrowing need
  // when the need line it was fetched for is a Borrow need (need_type =
  // 'borrow') of the same case, and that line's requirement version was locked
  // before the pull (locked_at <= fetched_at; locked_at stays set when a later
  // edit supersedes the version). Every other bureau pull counts against zero.
  const [bureau] = await db.query<{ pulls: number; without_need: number }>(
    `select count(*)::int as pulls,
            count(*) filter (where not exists (
              select 1 from public.need_lines nl join public.requirements r on r.id = nl.requirement_row_id
               where nl.id = f.need_line_id and nl.case_id = f.case_id and nl.need_type = 'borrow'
                 and r.locked_at is not null and r.locked_at <= f.fetched_at))::int as without_need
       from public.fetches f join public.cases k on k.id = f.case_id
      where k.demo_session_id = $1 and f.source in ('bureau', 'commercial_bureau')`,
    [sessionId],
  );

  // Decisions by outcome: the latest baseline decision per need line.
  const outcomeRows = await db.query<{ outcome: Outcome; n: number }>(
    `with ${LATEST_BASELINE}
     select outcome, count(*)::int as n from latest group by outcome`,
    [sessionId],
  );
  const byOutcome = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<Outcome, number>;
  for (const r of outcomeRows) byOutcome[r.outcome] = r.n;
  const decided = outcomeRows.reduce((s, r) => s + r.n, 0);

  // Product-first redirects, as the need panel defines one: the customer named
  // a catalog product and the engine offered a different one.
  const [redirect] = await db.query<{ named: number; named_offered: number; redirects: number }>(
    `with ${LATEST_BASELINE}
     select count(*) filter (where nl.named_product_id is not null)::int as named,
            count(*) filter (where nl.named_product_id is not null and l.offered_product is not null)::int as named_offered,
            count(*) filter (where l.offered_product <> nl.named_product_id)::int as redirects
       from latest l join public.need_lines nl on nl.id = l.need_line_id`,
    [sessionId],
  );

  // RM overrides (SOP §9) on the decisions counted above.
  const overrideRows = await db.query<{ kind: OverrideKind; status: OverrideStatus; n: number }>(
    `with ${LATEST_BASELINE}
     select o.kind, o.status, count(*)::int as n
       from public.overrides o join latest l on l.id = o.decision_id
      group by 1, 2 order by 1, 2`,
    [sessionId],
  );
  const [overridden] = await db.query<{ n: number }>(
    `with ${LATEST_BASELINE}
     select count(*)::int as n from latest l
      where exists (select 1 from public.overrides o where o.decision_id = l.id)`,
    [sessionId],
  );
  const raise = (s: OverrideStatus) => overrideRows.find((r) => r.kind === "raise_risk" && r.status === s)?.n ?? 0;
  const risk = { requested: 0, pending: raise("pending"), approved: raise("approved"), rejected: raise("rejected"), approvalRate: null as number | null };
  risk.requested = risk.pending + risk.approved + risk.rejected;
  risk.approvalRate = rate(risk.approved, risk.approved + risk.rejected);

  // The customer's answer per product (SOP §9).
  const [pc] = await db.query<{ yes: number; no: number }>(
    `select count(*) filter (where p.answer = 'yes')::int as yes, count(*) filter (where p.answer = 'no')::int as no
       from public.product_consents p join public.cases k on k.id = p.case_id
      where k.demo_session_id = $1`,
    [sessionId],
  );

  // 30-day checks: scheduled by every Yes; done by compliance on the demo clock.
  const [checks] = await db.query<{ scheduled: number; done: number; understood: number; matches_need: number }>(
    `select count(*)::int as scheduled,
            count(*) filter (where t.done_at is not null)::int as done,
            count(*) filter (where t.understood)::int as understood,
            count(*) filter (where t.matches_need)::int as matches_need
       from public.thirty_day_checks t join public.cases k on k.id = t.case_id
      where k.demo_session_id = $1`,
    [sessionId],
  );

  // Out-of-order actions the database refused and logged on the audit chain.
  const refusalRows = await db.query<{ source: string | null; n: number }>(
    `select payload ->> 'source' as source, count(*)::int as n
       from public.audit_events
      where demo_session_id = $1 and event_type = 'order_violation_refused'
      group by 1 order by 2 desc, 1`,
    [sessionId],
  );

  // The session's hash chain, recomputed row by row in the database.
  const chain = await callRpc<string>(db, "verify_audit_chain", { p_session: sessionId });
  const [events] = await db.query<{ n: number }>(
    "select count(*)::int as n from public.audit_events where demo_session_id = $1",
    [sessionId],
  );

  const overridesTotal = overrideRows.reduce((s, r) => s + r.n, 0);
  const without = bureau?.without_need ?? 0;
  return {
    sessionId,
    consents: {
      total: total ? { granted: total.granted, active: total.active, withdrawn: total.withdrawn, expired: total.expired } : { granted: 0, active: 0, withdrawn: 0, expired: 0 },
      byNeedType: sumConsents(consentRows, (r) => r.need_type),
      byPurpose: sumConsents(consentRows, (r) => r.purpose),
      bySource: sumConsents(consentRows, (r) => r.source),
    },
    bureau: { pulls: bureau?.pulls ?? 0, withoutBorrowingNeed: without, target: 0, pass: without === 0 },
    decisions: { decided, byOutcome, referralRate: rate(byOutcome.refer, decided) },
    redirects: {
      namedCatalogProduct: redirect?.named ?? 0,
      namedAndOffered: redirect?.named_offered ?? 0,
      redirects: redirect?.redirects ?? 0,
      rate: rate(redirect?.redirects ?? 0, redirect?.named_offered ?? 0),
    },
    overrides: {
      total: overridesTotal,
      byKindStatus: overrideRows.map((r) => ({ kind: r.kind, status: r.status, count: r.n })),
      decisionsOverridden: overridden?.n ?? 0,
      overrideRate: rate(overridden?.n ?? 0, decided),
      riskRaising: risk,
    },
    productConsents: { yes: pc?.yes ?? 0, no: pc?.no ?? 0 },
    thirtyDayChecks: {
      scheduled: checks?.scheduled ?? 0,
      done: checks?.done ?? 0,
      understood: checks?.understood ?? 0,
      matchesNeed: checks?.matches_need ?? 0,
    },
    refusals: {
      total: refusalRows.reduce((s, r) => s + r.n, 0),
      bySource: refusalRows.map((r) => ({ source: r.source ?? "(none)", count: r.n })),
    },
    audit: { chain, verified: chain === "ok", events: events?.n ?? 0 },
  };
}
