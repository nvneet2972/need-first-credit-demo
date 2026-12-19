/**
 * The credit officer's referral queue (SOP §8–9). Read-only, current demo run
 * only, and built from baseline decisions alone (D26): a what-if never puts a
 * line in the queue or takes one out of it. For each need line only its
 * latest baseline decision counts.
 *
 *  - waiting:  overrides that raise risk and wait for a credit officer
 *  - referred: lines the engine referred, with no override pending or in force
 *  - resolved: overrides a credit officer approved or rejected, newest first
 */
import { NOTE_CODES, type Decision, type ProductEvaluation, type ProductId } from "@/engine";
import { buildPersonas, isPersonaId } from "@/sim/personas";
import type { SqlClient } from "./db";
import { OVERRIDE_REASONS, type OverrideReason } from "./offer-view";

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

/** How many resolved overrides the queue lists; the count covers all of them. */
export const RESOLVED_LIMIT = 20;

export type QueueCase = {
  caseId: string;
  title: string;
  customerType: string;
  openedAt: string;
  /** Case age on the demo clock, in minutes. */
  ageMinutes: number;
};

export type QueueLine = QueueCase & {
  needLineId: string;
  lineNo: number;
  purpose: string;
  amount: number;
  decisionId: string;
  decidedAt: string;
  /** Links to Step 6 and Step 7 for this need line. */
  decideHref: string;
  offerHref: string;
};

export type ReferredProduct = {
  productId: ProductId;
  productName: string;
  amount: number | null;
  /** Why the engine referred it, from the stored gate results. */
  reasons: string[];
};

export type WaitingItem = QueueLine & {
  overrideId: string;
  productId: ProductId;
  productName: string;
  overrideAmount: number;
  reasonCode: OverrideReason;
  reasonLabel: string;
  note: string;
  requestedBy: string;
  requestedAt: string;
  /** The engine's refer reasons for the product the RM wants to offer. */
  referReasons: string[];
  /** True if a newer baseline decision (or requirement version) replaced the one the override is on. */
  superseded: boolean;
};

export type ReferredItem = QueueLine & {
  /** The decision's own plain-language reasons for the outcome. */
  decisionReasons: string[];
  /** Products the engine referred on this line, each with its reasons. */
  referredProducts: ReferredProduct[];
  /** Risk-raising overrides a credit officer already rejected on this decision. */
  rejectedOverrides: number;
};

export type ResolvedItem = QueueLine & {
  overrideId: string;
  productId: ProductId;
  productName: string;
  overrideAmount: number;
  reasonLabel: string;
  note: string;
  status: "approved" | "rejected";
  requestedBy: string;
  requestedAt: string;
  resolvedBy: string;
  resolvedAt: string;
  resolutionNote: string | null;
};

export type Queue = {
  sessionId: string;
  waiting: WaitingItem[];
  referred: ReferredItem[];
  resolved: ResolvedItem[];
  counts: { waiting: number; referred: number; resolved: number };
};

type LineRow = {
  decision_id: string;
  need_line_id: string;
  case_id: string;
  outcome: Decision["outcome"];
  decision: Decision;
  decided_at: Date;
  line_no: number;
  purpose: string;
  amount: string | number;
  persona_template: string | null;
  customer_type: string;
  case_status: "open" | "decided" | "closed";
  case_opened: Date;
  age_seconds: number;
  is_latest: boolean;
};

type OverrideRow = {
  id: string;
  decision_id: string;
  product_id: ProductId;
  amount: string | number;
  reason_code: OverrideReason;
  note: string;
  status: "effective" | "pending" | "approved" | "rejected";
  requested_by: string;
  resolved_by: string | null;
  resolved_at: Date | null;
  resolution_note: string | null;
  created_at: Date;
};

/** Why the engine referred one product, from its stored gate results (gate 1 never refers). */
export function referReasons(p: ProductEvaluation | undefined): string[] {
  if (!p) return [];
  const out: string[] = [];
  for (const g of p.gates) {
    if (g.status !== "refer") continue;
    for (const r of g.reasons) if (!NOTE_CODES.has(r.code) && !out.includes(r.message)) out.push(r.message);
  }
  return out;
}

export async function loadQueue(db: SqlClient, sessionId: string): Promise<Queue> {
  const [session] = await db.query<{ started_at: Date }>("select started_at from public.demo_sessions where id = $1", [sessionId]);
  if (!session) return { sessionId, waiting: [], referred: [], resolved: [], counts: { waiting: 0, referred: 0, resolved: 0 } };
  const personas = buildPersonas(iso(session.started_at)!);

  // Baseline decisions of this run: the latest per need line of each case's
  // current (locked) requirement, plus any older one an override still hangs on.
  const lines = await db.query<LineRow>(
    `with base as (
       select d.*, row_number() over (partition by d.need_line_id order by d.created_at desc, d.id desc) as rn
         from public.baseline_decisions d join public.cases c on c.id = d.case_id
        where c.demo_session_id = $1)
     select b.id as decision_id, b.need_line_id, b.case_id, b.outcome, b.decision, b.created_at as decided_at,
            nl.line_no, nl.purpose, nl.amount,
            c.persona_template, c.customer_type, c.status as case_status, c.created_at as case_opened,
            extract(epoch from (clock_timestamp() + make_interval(days => s.clock_offset_days) - c.created_at))::float8 as age_seconds,
            (b.rn = 1 and r.status = 'locked') as is_latest
       from base b
       join public.need_lines nl on nl.id = b.need_line_id
       join public.requirements r on r.id = nl.requirement_row_id
       join public.cases c on c.id = b.case_id
       join public.demo_sessions s on s.id = c.demo_session_id
      where (b.rn = 1 and r.status = 'locked')
         or exists (select 1 from public.overrides o where o.decision_id = b.id and o.status in ('pending', 'approved', 'rejected'))`,
    [sessionId],
  );

  const overrides = await db.query<OverrideRow>(
    `select o.id, o.decision_id, o.product_id, o.amount, o.reason_code, o.note, o.status, o.requested_by,
            o.resolved_by, o.resolved_at, o.resolution_note, o.created_at
       from public.overrides o
       join public.baseline_decisions d on d.id = o.decision_id
       join public.cases c on c.id = o.case_id
      where c.demo_session_id = $1
      order by o.created_at desc, o.id desc`,
    [sessionId],
  );

  const byDecision = new Map(lines.map((l) => [l.decision_id, l]));
  const lineOf = (l: LineRow): QueueLine => {
    const persona = l.persona_template && isPersonaId(l.persona_template) ? personas[l.persona_template] : null;
    return {
      caseId: l.case_id,
      title: persona?.title ?? l.customer_type.replace(/_/g, " "),
      customerType: l.customer_type,
      openedAt: iso(l.case_opened)!,
      ageMinutes: Math.max(0, Math.floor(Number(l.age_seconds) / 60)),
      needLineId: l.need_line_id,
      lineNo: l.line_no,
      purpose: l.purpose,
      amount: Number(l.amount),
      decisionId: l.decision_id,
      decidedAt: iso(l.decided_at)!,
      decideHref: `/cases/${l.case_id}/decide?line=${l.line_no}`,
      offerHref: `/cases/${l.case_id}/offer?line=${l.line_no}`,
    };
  };
  const productOf = (l: LineRow, pid: ProductId) => l.decision.products.find((p) => p.product_id === pid);

  const waiting: WaitingItem[] = [];
  const resolved: ResolvedItem[] = [];
  for (const o of overrides) {
    const l = byDecision.get(o.decision_id);
    if (!l) continue;
    const p = productOf(l, o.product_id);
    const common = {
      ...lineOf(l),
      overrideId: o.id,
      productId: o.product_id,
      productName: p?.product_name ?? o.product_id.replace(/_/g, " "),
      overrideAmount: Number(o.amount),
      reasonLabel: OVERRIDE_REASONS[o.reason_code] ?? o.reason_code,
      note: o.note,
      requestedBy: o.requested_by,
      requestedAt: iso(o.created_at)!,
    };
    if (o.status === "pending") {
      waiting.push({ ...common, reasonCode: o.reason_code, referReasons: referReasons(p), superseded: !l.is_latest });
    } else if (o.status === "approved" || o.status === "rejected") {
      resolved.push({
        ...common,
        status: o.status,
        resolvedBy: o.resolved_by!,
        resolvedAt: iso(o.resolved_at)!,
        resolutionNote: o.resolution_note,
      });
    }
  }
  // Oldest request first: it has waited longest.
  waiting.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  resolved.sort((a, b) => b.resolvedAt.localeCompare(a.resolvedAt) || b.overrideId.localeCompare(a.overrideId));

  // An override pending or in force (approved, or a risk-neutral choice) takes the line out of "referred".
  const settled = new Set(overrides.filter((o) => o.status !== "rejected").map((o) => o.decision_id));
  const referred: ReferredItem[] = lines
    .filter((l) => l.is_latest && l.outcome === "refer" && l.case_status !== "closed" && !settled.has(l.decision_id))
    .map((l) => ({
      ...lineOf(l),
      decisionReasons: (l.decision.reasons ?? []).map((r) => r.message),
      referredProducts: l.decision.products
        .filter((p) => p.status === "refer")
        .map((p) => ({ productId: p.product_id, productName: p.product_name, amount: p.amount, reasons: referReasons(p) })),
      rejectedOverrides: overrides.filter((o) => o.decision_id === l.decision_id && o.status === "rejected").length,
    }))
    // Oldest case first, then line order.
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt) || a.caseId.localeCompare(b.caseId) || a.lineNo - b.lineNo);

  return {
    sessionId,
    waiting,
    referred,
    resolved: resolved.slice(0, RESOLVED_LIMIT),
    counts: { waiting: waiting.length, referred: referred.length, resolved: resolved.length },
  };
}
