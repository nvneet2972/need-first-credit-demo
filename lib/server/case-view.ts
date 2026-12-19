/**
 * Read models for the case list and the Steps 1–5 screen. Plain SELECTs as
 * service_role; every view is scoped to the current demo run.
 */
import type { InsightSheet, Source } from "@/engine";
import { SEEDER, type SqlClient } from "./db";
import { needLinesOf, type NeedLineRow } from "./case-flow";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

export type SessionRow = { id: string; label: string; started_at: string };

/** The current demo run: the newest run the seeder started that is not archived. */
export async function currentSession(db: SqlClient): Promise<SessionRow | null> {
  const [s] = await db.query<{ id: string; label: string; started_at: Date }>(
    `select id, label, started_at from public.demo_sessions
      where archived_at is null and created_by = $1 order by started_at desc limit 1`,
    [SEEDER.p_actor],
  );
  return s ? { ...s, started_at: iso(s.started_at)! } : null;
}

export type Stage = 1 | 2 | 3 | 4 | 5 | 6;

export const STAGE_LABEL: Record<Stage, string> = {
  1: "Step 1 · need intake",
  2: "Step 2 · KYC",
  3: "Step 3 · consent",
  4: "Step 4 · fetch",
  5: "Step 5 · insights",
  6: "Decided",
};

export type CaseListLine = {
  line_no: number;
  purpose: string;
  amount: number;
  outcome: string | null;
  offered_product: string | null;
  offered_amount: number | null;
};

export type CaseListItem = {
  id: string;
  persona_template: string | null;
  customer_type: string;
  req_status: "draft" | "locked" | null;
  stage: Stage;
  lines: CaseListLine[];
};

export async function listCases(db: SqlClient, sessionId: string): Promise<CaseListItem[]> {
  const rows = await db.query<{
    id: string;
    persona_template: string | null;
    customer_type: string;
    req_status: "draft" | "locked" | null;
    kyc_passed: boolean | null;
    fetches: number;
    sheets: number;
    required: number;
    lines: CaseListLine[];
  }>(
    `with cur as (
       select distinct on (r.case_id) r.case_id, r.id, r.status
         from public.requirements r join public.cases c on c.id = r.case_id
        where c.demo_session_id = $1 and r.status in ('draft', 'locked')
        order by r.case_id, r.version desc)
     select c.id, c.persona_template, c.customer_type, cur.status as req_status,
            (select k.passed from public.kyc_checks k where k.case_id = c.id order by k.checked_at desc limit 1) as kyc_passed,
            (select count(*)::int from public.fetches f where f.requirement_row_id = cur.id) as fetches,
            (select count(*)::int from public.decisions d where d.requirement_row_id = cur.id and d.policy_kind = 'baseline') as sheets,
            (select coalesce(sum(cardinality(nl.required_sources)), 0)::int from public.need_lines nl where nl.requirement_row_id = cur.id) as required,
            coalesce((
              select jsonb_agg(jsonb_build_object(
                       'line_no', nl.line_no, 'purpose', nl.purpose, 'amount', nl.amount,
                       'outcome', d.outcome, 'offered_product', d.offered_product, 'offered_amount', d.offered_amount)
                     order by nl.line_no)
                from public.need_lines nl
                left join lateral (
                  select dd.outcome, dd.offered_product, dd.offered_amount from public.decisions dd
                   where dd.need_line_id = nl.id and dd.policy_kind = 'baseline'
                   order by dd.created_at desc limit 1) d on true
               where nl.requirement_row_id = cur.id), '[]'::jsonb) as lines
       from public.cases c left join cur on cur.case_id = c.id
      where c.demo_session_id = $1
      order by c.persona_template nulls last, c.created_at`,
    [sessionId],
  );
  return rows.map((r) => {
    const stage: Stage =
      r.req_status !== "locked" ? 1 : !r.kyc_passed ? 2 : r.sheets > 0 ? 6 : r.fetches >= r.required ? 5 : r.fetches > 0 ? 4 : 3;
    return {
      id: r.id,
      persona_template: r.persona_template,
      customer_type: r.customer_type,
      req_status: r.req_status,
      stage,
      lines: r.lines.map((l) => ({ ...l, amount: Number(l.amount), offered_amount: l.offered_amount === null ? null : Number(l.offered_amount) })),
    };
  });
}

// ---- one case ------------------------------------------------------------

export type ConsentRow = {
  id: string;
  need_line_id: string;
  source: Source;
  status: "active" | "withdrawn" | "expired";
  granted_at: string;
  expires_at: string;
  withdrawn_at: string | null;
};

export type FetchRow = { id: string; need_line_id: string; source: Source; consent_id: string | null; fetched_at: string };

export type LineView = {
  row: NeedLineRow;
  consents: ConsentRow[];
  fetches: FetchRow[];
  sheet: { id: string; sheet: InsightSheet; as_of: string; policy_version: string } | null;
  outcome: string | null;
};

export type Refusal = { at: string; source: string | null; message: string };

export type CaseView = {
  id: string;
  persona_template: string | null;
  customer_type: string;
  status: string;
  session: SessionRow;
  requirement: {
    id: string;
    version: number;
    status: "draft" | "locked";
    locked_at: string | null;
    ai_model: string | null;
    ai_prompt_version: string | null;
    verbatim: string | null;
  } | null;
  lines: LineView[];
  kyc: { passed: boolean; checked_at: string } | null;
  refusals: Refusal[];
};

/** The case if it belongs to the current demo run, else null. */
export async function loadCaseView(db: SqlClient, caseId: string): Promise<CaseView | null> {
  if (!isUuid(caseId)) return null;
  const session = await currentSession(db);
  if (!session) return null;
  const [c] = await db.query<{ id: string; persona_template: string | null; customer_type: string; status: string; demo_session_id: string }>(
    "select id, persona_template, customer_type, status, demo_session_id from public.cases where id = $1",
    [caseId],
  );
  if (!c || c.demo_session_id !== session.id) return null;

  const [req] = await db.query<{
    id: string;
    version: number;
    status: "draft" | "locked";
    locked_at: Date | null;
    ai_model: string | null;
    ai_prompt_version: string | null;
    verbatim: string | null;
  }>(
    `select r.id, r.version, r.status, r.locked_at, r.ai_model, r.ai_prompt_version, t.verbatim
       from public.requirements r left join public.requirement_texts t on t.requirement_row_id = r.id
      where r.case_id = $1 and r.status in ('draft', 'locked') order by r.version desc limit 1`,
    [caseId],
  );

  const [kyc] = await db.query<{ passed: boolean; checked_at: Date }>(
    "select passed, checked_at from public.kyc_checks where case_id = $1 order by checked_at desc limit 1",
    [caseId],
  );

  const refusals = (
    await db.query<{ created_at: Date; payload: { source?: string; message?: string } }>(
      `select created_at, payload from public.audit_events
        where case_id = $1 and event_type = 'order_violation_refused' order by chain_pos desc limit 5`,
      [caseId],
    )
  ).map((r) => ({ at: iso(r.created_at)!, source: r.payload.source ?? null, message: r.payload.message ?? "" }));

  let lines: LineView[] = [];
  if (req) {
    const rows = await needLinesOf(db, req.id);
    const consents = await db.query<ConsentRow & { granted_at: Date; expires_at: Date; withdrawn_at: Date | null }>(
      `select id, need_line_id, source, status, granted_at, expires_at, withdrawn_at
         from public.consents where requirement_row_id = $1 order by granted_at`,
      [req.id],
    );
    const fetches = await db.query<FetchRow & { fetched_at: Date }>(
      "select id, need_line_id, source, consent_id, fetched_at from public.fetches where requirement_row_id = $1 order by fetched_at",
      [req.id],
    );
    const sheets = await db.query<{ id: string; need_line_id: string; sheet: InsightSheet; as_of: Date; policy_version: string }>(
      // Baseline sheets only: a what-if re-run stores a sheet of its own (D26).
      `select distinct on (s.need_line_id) s.id, s.need_line_id, s.sheet, s.as_of, s.policy_version
         from public.insight_sheets s join public.policies p on p.version = s.policy_version and p.kind = 'baseline'
        where s.requirement_row_id = $1 order by s.need_line_id, s.created_at desc`,
      [req.id],
    );
    const decisions = await db.query<{ need_line_id: string; outcome: string }>(
      `select distinct on (need_line_id) need_line_id, outcome
         from public.decisions where requirement_row_id = $1 and policy_kind = 'baseline'
        order by need_line_id, created_at desc`,
      [req.id],
    );
    const now = Date.now();
    lines = rows.map((row) => {
      const s = sheets.find((x) => x.need_line_id === row.id);
      return {
        row,
        consents: consents
          .filter((x) => x.need_line_id === row.id)
          .map((x) => ({
            ...x,
            // An active consent past its expiry is expired, whether or not a job has marked it yet.
            status: x.status === "active" && new Date(x.expires_at).getTime() <= now ? "expired" : x.status,
            granted_at: iso(x.granted_at)!,
            expires_at: iso(x.expires_at)!,
            withdrawn_at: iso(x.withdrawn_at),
          })),
        fetches: fetches.filter((x) => x.need_line_id === row.id).map((x) => ({ ...x, fetched_at: iso(x.fetched_at)! })),
        sheet: s ? { id: s.id, sheet: s.sheet, as_of: iso(s.as_of)!, policy_version: s.policy_version } : null,
        outcome: decisions.find((x) => x.need_line_id === row.id)?.outcome ?? null,
      };
    });
  }

  return {
    id: c.id,
    persona_template: c.persona_template,
    customer_type: c.customer_type,
    status: c.status,
    session,
    requirement: req ? { ...req, locked_at: iso(req.locked_at) } : null,
    lines,
    kyc: kyc ? { passed: kyc.passed, checked_at: iso(kyc.checked_at)! } : null,
    refusals,
  };
}

/** The latest consent of each source for a need line (what its consent card shows). */
export function latestConsentBySource(line: LineView): Partial<Record<Source, ConsentRow>> {
  const out: Partial<Record<Source, ConsentRow>> = {};
  for (const c of line.consents) out[c.source] = c; // ordered by granted_at, so the last one wins
  return out;
}
