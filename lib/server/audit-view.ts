/**
 * Audit viewer read model (design screen 7): every audit event of one case,
 * in chain order, the verification of the demo run's hash chain, and the
 * policy versions the case's decisions used.
 *
 * The chain belongs to the demo run (one chain per session, D15), so a
 * case's own events have gaps in chain_pos where other cases wrote. Events of
 * the run itself (no case_id: the run starting, the demo clock moving, the
 * run being archived) are shown too, marked as run events, because the demo
 * clock decides when a 30-day check falls due. Verification always covers
 * the whole run's chain; a case cannot be verified on its own.
 *
 * Summaries are built from the fixed payload keys each trigger writes. Free
 * text the audit keeps only as a hash (the customer's words, override and
 * check notes) is shown as a hash prefix, never as text.
 */
import { SOURCE_LABELS, type Source } from "@/engine";
import { istDate, OUTCOME_LABEL, PRODUCT_NAMES, rupees } from "@/lib/format";
import { buildPersonas, isPersonaId } from "@/sim/personas";
import { currentSession, isUuid } from "./case-view";
import { callRpc, type SqlClient } from "./db";
import { OVERRIDE_REASONS } from "./offer-view";

const iso = (d: Date | string) => new Date(d).toISOString();

export const HASH_PREFIX = 12;
const short = (h: unknown) => (typeof h === "string" ? h.slice(0, HASH_PREFIX) : "—");

export const ACTING_ROLE_LABEL: Record<string, string> = {
  rm: "Relationship manager",
  credit_officer: "Credit officer",
  compliance: "Compliance",
  seeder: "Seeder (system)",
};

export const EVENT_LABEL: Record<string, string> = {
  demo_session_started: "Demo run started",
  demo_session_updated: "Demo run updated",
  case_opened: "Case opened",
  case_open: "Case reopened",
  case_decided: "Case decided",
  case_closed: "Case closed",
  requirement_drafted: "Need drafted",
  requirement_draft: "Need back to draft",
  requirement_locked: "Need locked",
  requirement_superseded: "Need superseded",
  verbatim_text_stored: "Customer's words stored",
  verbatim_text_deleted: "Customer's words erased",
  need_line_recorded: "Need line recorded",
  ai_intake_proposed: "AI intake proposed",
  ai_intake_fallback: "AI intake fell back",
  kyc_checked: "KYC checked",
  consent_granted: "Consent granted",
  consent_active: "Consent active",
  consent_withdrawn: "Consent withdrawn",
  consent_expired: "Consent expired",
  consent_carried_forward: "Consent carried forward",
  data_fetched: "Data fetched",
  order_violation_refused: "Out-of-order step refused",
  policy_what_if_created: "What-if policy created",
  insights_computed: "Insights computed",
  decision_recorded: "Decision recorded",
  override_applied: "Override applied",
  override_requested: "Override requested",
  override_approved: "Override approved",
  override_rejected: "Override rejected",
  product_consent_yes: "Customer said yes",
  product_consent_no: "Customer said no",
  thirty_day_check_scheduled: "30-day check scheduled",
  thirty_day_check_done: "30-day check done",
};

export type AuditEvent = {
  chainPos: number;
  /** "run" for events of the demo run itself (no case_id). */
  scope: "case" | "run";
  eventType: string;
  label: string;
  actor: string | null;
  role: string | null;
  roleLabel: string;
  createdAt: string;
  summary: string;
  hashPrefix: string;
};

export type ChainCheck =
  | { status: "ok"; chainLength: number; message: "ok" }
  | { status: "broken"; chainLength: number; position: number | null; message: string };

export type PolicyUse = {
  version: string;
  /** The decisions' policy_kind (baseline or what_if). */
  policyKind: "baseline" | "what_if";
  label: string;
  basedOn: string | null;
  contentHashPrefix: string;
  createdAt: string;
  decisions: number;
  lineNos: number[];
  firstUsedAt: string;
  /** For a what-if: the thresholds that differ from the policy it is based on. */
  changes: { id: string; from: number | null; to: number | null }[];
};

export type AuditView = {
  caseId: string;
  title: string;
  caseStatus: string;
  session: { id: string; label: string; startedAt: string };
  events: AuditEvent[];
  caseEventCount: number;
  check: ChainCheck;
  policies: PolicyUse[];
};

type Payload = Record<string, unknown>;
type Ctx = { lineNo: (needLineId: unknown) => number | null };

const s = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? null : String(v));
const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const product = (v: unknown) => (typeof v === "string" ? (PRODUCT_NAMES[v] ?? v.replace(/_/g, " ")) : "—");
const source = (v: unknown) => (typeof v === "string" ? (SOURCE_LABELS[v as Source] ?? v.replace(/_/g, " ")) : "—");
const words = (v: unknown) => (typeof v === "string" ? v.replace(/_/g, " ") : "—");
const join = (...parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(" · ");

function lineRef(ctx: Ctx, p: Payload) {
  const no = ctx.lineNo(p.need_line_id);
  return no === null ? null : `line ${no}`;
}

/**
 * A one-line, human summary of an event's payload, from the keys its trigger
 * writes. Hash-only free text appears as a hash prefix; unknown event types
 * list their field names only.
 */
export function summarizePayload(type: string, p: Payload, ctx: Ctx = { lineNo: () => null }): string {
  switch (type) {
    case "demo_session_started":
      return join(`Run "${s(p.label) ?? "—"}" started`, p.created_by ? `by ${s(p.created_by)}` : null);
    case "demo_session_updated":
      return p.archived_at
        ? `Run archived ${istDate(s(p.archived_at))}`
        : `Demo clock set to ${n(p.clock_offset_days) ?? 0} day${n(p.clock_offset_days) === 1 ? "" : "s"} ahead`;
    case "case_opened":
      return join(
        `Customer type: ${words(p.customer_type)}`,
        p.persona_template ? `persona ${s(p.persona_template)}` : null,
        p.declared_monthly_income !== null && p.declared_monthly_income !== undefined ? `declared income ${rupees(n(p.declared_monthly_income))}/month` : null,
        p.declared_annual_turnover !== null && p.declared_annual_turnover !== undefined ? `declared turnover ${rupees(n(p.declared_annual_turnover))}/year` : null,
      );
    case "verbatim_text_stored":
      return `Kept off the chain; sha256 ${short(p.verbatim_sha256)}`;
    case "verbatim_text_deleted":
      return `Erased on request; the chain keeps sha256 ${short(p.verbatim_sha256)}`;
    case "need_line_recorded":
      return join(
        `Line ${n(p.line_no) ?? "?"}: ${words(p.purpose)}, ${rupees(n(p.amount))}`,
        p.tenure_months ? `${n(p.tenure_months)} months` : null,
        p.named_product_id ? `customer named ${product(p.named_product_id)}` : null,
      );
    case "ai_intake_proposed":
      return join(
        `${n(p.line_count) ?? "?"} need line${n(p.line_count) === 1 ? "" : "s"} proposed`,
        p.model ? `model ${s(p.model)}` : null,
        p.prompt_version ? `prompt ${s(p.prompt_version)}` : null,
        p.latency_ms !== undefined ? `${n(p.latency_ms)} ms` : null,
      );
    case "ai_intake_fallback":
      return join("Guided form used instead", p.reason ? `reason: ${words(p.reason)}` : null, p.model ? `model ${s(p.model)}` : null);
    case "kyc_checked":
      return join(p.passed ? "Passed" : "Failed", p.method ? `method: ${words(p.method)}` : null, "simulated");
    case "consent_carried_forward":
      return join("Consent carried to the new need version", lineRef(ctx, p));
    case "data_fetched":
      return join(source(p.source), lineRef(ctx, p), p.consent_id ? "under consent" : "bank's own records, no consent needed");
    case "order_violation_refused":
      return join(source(p.source), lineRef(ctx, p), s(p.message), p.stage ? words(p.stage) : null);
    case "policy_what_if_created":
      return join(`Policy ${s(p.version) ?? "—"}`, p.based_on_version ? `based on ${s(p.based_on_version)}` : null, `content sha256 ${short(p.content_hash)}`);
    case "insights_computed": {
      const fetches = Array.isArray(p.fetch_ids) ? p.fetch_ids.length : null;
      return join(lineRef(ctx, p), `policy ${s(p.policy_version) ?? "—"}`, fetches !== null ? `from ${fetches} fetch${fetches === 1 ? "" : "es"}` : null, p.engine_version ? `engine ${s(p.engine_version)}` : null);
    }
    case "decision_recorded": {
      const outcome = OUTCOME_LABEL[s(p.outcome) as keyof typeof OUTCOME_LABEL] ?? words(p.outcome);
      return join(
        p.policy_kind === "what_if" ? "What-if re-run" : "Baseline",
        lineRef(ctx, p),
        outcome,
        p.offered_product ? `${product(p.offered_product)} ${rupees(n(p.offered_amount))}` : null,
        `policy ${s(p.policy_version) ?? "—"}`,
      );
    }
    case "override_applied":
    case "override_requested":
      return join(
        p.kind === "raise_risk" ? "Raise risk" : "Choose another product",
        lineRef(ctx, p),
        `${product(p.product_id)} ${rupees(n(p.amount))}`,
        OVERRIDE_REASONS[s(p.reason_code) as keyof typeof OVERRIDE_REASONS] ?? words(p.reason_code),
        `note sha256 ${short(p.note_sha256)}`,
      );
    case "override_approved":
    case "override_rejected":
      return join(`Override ${words(p.status)}`, p.requested_by ? `requested by ${s(p.requested_by)}` : null, `note sha256 ${short(p.resolution_note_sha256)}`);
    case "product_consent_yes":
    case "product_consent_no":
      return join(
        `${p.answer === "yes" ? "Yes" : "No"} to ${product(p.product_id)} ${rupees(n(p.amount))}`,
        lineRef(ctx, p),
        p.otp_verified_at ? "OTP verified" : null,
        p.override_id ? "offer from an override" : null,
        `Key Fact Statement sha256 ${short(p.key_facts_sha256)}`,
      );
    case "thirty_day_check_scheduled":
      return `Due ${istDate(s(p.due_at))} on the demo clock`;
    case "thirty_day_check_done":
      return join(
        `Understood: ${p.understood ? "yes" : "no"}`,
        `still serves the need: ${p.matches_need ? "yes" : "no"}`,
        p.done_on_demo_clock ? `recorded ${istDate(s(p.done_on_demo_clock))} (demo clock)` : null,
        p.note_sha256 ? `note sha256 ${short(p.note_sha256)}` : null,
      );
  }
  if (type.startsWith("case_")) return `Status: ${words(p.status)}`;
  if (type.startsWith("requirement_")) {
    return join(
      `Version ${n(p.version) ?? "?"} ${words(p.status)}`,
      p.channel ? `channel: ${words(p.channel)}` : null,
      p.ai_model ? `AI ${s(p.ai_model)}${p.ai_prompt_version ? ` (${s(p.ai_prompt_version)})` : ""}` : null,
      p.supersedes_version ? `replaces v${n(p.supersedes_version)}` : null,
      p.change_reason ? "change reason recorded" : null,
      p.verbatim_sha256 ? `customer's words sha256 ${short(p.verbatim_sha256)}` : null,
    );
  }
  if (type.startsWith("consent_")) {
    return join(
      `${source(p.source)}: ${words(p.status)}`,
      lineRef(ctx, p),
      p.expires_at && p.status === "active" ? `expires ${istDate(s(p.expires_at))}` : null,
      p.withdrawn_at ? `withdrawn ${istDate(s(p.withdrawn_at))}` : null,
    );
  }
  const keys = Object.keys(p).sort();
  return keys.length ? `Fields: ${keys.join(", ")}` : "No details";
}

/** Turn verify_audit_chain's text into a status and the first broken position. */
export function parseChainCheck(result: string, chainLength: number): ChainCheck {
  if (result === "ok") return { status: "ok", chainLength, message: "ok" };
  const at = /broken at chain_pos (\d+)/.exec(result);
  if (at) return { status: "broken", chainLength, position: Number(at[1]), message: result };
  const head = /chain ends at (\d+)/.exec(result);
  if (head) return { status: "broken", chainLength, position: Number(head[1]) + 1, message: result };
  return { status: "broken", chainLength, position: null, message: result };
}

/** The audit record of one case in the current demo run, or null. */
export async function loadAuditView(db: SqlClient, caseId: string): Promise<AuditView | null> {
  if (!isUuid(caseId)) return null;
  const session = await currentSession(db);
  if (!session) return null;
  const [c] = await db.query<{ id: string; persona_template: string | null; customer_type: string; status: string; demo_session_id: string }>(
    "select id, persona_template, customer_type, status, demo_session_id from public.cases where id = $1",
    [caseId],
  );
  if (!c || c.demo_session_id !== session.id) return null;
  const persona = c.persona_template && isPersonaId(c.persona_template) ? buildPersonas(session.started_at)[c.persona_template] : null;
  const title = persona?.title ?? c.customer_type.replace(/_/g, " ");

  const lines = await db.query<{ id: string; line_no: number }>("select id, line_no from public.need_lines where case_id = $1", [caseId]);
  const lineNos = new Map(lines.map((l) => [l.id, Number(l.line_no)]));
  const ctx: Ctx = { lineNo: (id) => (typeof id === "string" ? (lineNos.get(id) ?? null) : null) };

  const rows = await db.query<{
    chain_pos: string | number;
    case_id: string | null;
    event_type: string;
    payload: Payload;
    actor_user_id: string | null;
    acting_role: string | null;
    created_at: Date | string;
    row_hash: string;
  }>(
    `select chain_pos, case_id, event_type, payload, actor_user_id, acting_role, created_at, row_hash
       from public.audit_events
      where demo_session_id = $1 and (case_id = $2 or case_id is null)
      order by chain_pos`,
    [session.id, caseId],
  );
  const events: AuditEvent[] = rows.map((r) => ({
    chainPos: Number(r.chain_pos),
    scope: r.case_id === null ? "run" : "case",
    eventType: r.event_type,
    label: EVENT_LABEL[r.event_type] ?? r.event_type.replace(/_/g, " "),
    actor: r.actor_user_id,
    role: r.acting_role,
    roleLabel: r.acting_role ? (ACTING_ROLE_LABEL[r.acting_role] ?? r.acting_role) : "—",
    createdAt: iso(r.created_at),
    summary: summarizePayload(r.event_type, r.payload ?? {}, ctx),
    hashPrefix: r.row_hash.slice(0, HASH_PREFIX),
  }));

  const [head] = await db.query<{ chain_head_pos: string | number }>("select chain_head_pos from public.demo_sessions where id = $1", [session.id]);
  const verdict = await callRpc<string>(db, "verify_audit_chain", { p_session: session.id });

  const policies = (
    await db.query<{
      version: string;
      policy_kind: "baseline" | "what_if";
      label: string;
      based_on_version: string | null;
      content_hash: string;
      created_at: Date | string;
      decisions: number;
      line_nos: number[];
      first_used_at: Date | string;
      changes: { id: string; from: number | null; to: number | null }[];
    }>(
      `select p.version, d.policy_kind, p.label, p.based_on_version, p.content_hash, p.created_at,
              count(*)::int as decisions,
              array_agg(distinct nl.line_no order by nl.line_no) as line_nos,
              min(d.created_at) as first_used_at,
              coalesce((
                select jsonb_agg(jsonb_build_object('id', k, 'from', b.document -> 'thresholds' -> k -> 'value',
                                                    'to', p.document -> 'thresholds' -> k -> 'value') order by k)
                  from public.policies b, jsonb_object_keys(p.document -> 'thresholds') k
                 where b.version = p.based_on_version
                   and (p.document -> 'thresholds' -> k -> 'value') is distinct from (b.document -> 'thresholds' -> k -> 'value')
              ), '[]'::jsonb) as changes
         from public.decisions d
         join public.policies p on p.version = d.policy_version
         join public.need_lines nl on nl.id = d.need_line_id
        where d.case_id = $1
        group by p.id, d.policy_kind
        order by (d.policy_kind = 'what_if'), min(d.created_at)`,
      [caseId],
    )
  ).map((p) => ({
    version: p.version,
    policyKind: p.policy_kind,
    label: p.label,
    basedOn: p.based_on_version,
    contentHashPrefix: p.content_hash.slice(0, HASH_PREFIX),
    createdAt: iso(p.created_at),
    decisions: Number(p.decisions),
    lineNos: p.line_nos.map(Number),
    firstUsedAt: iso(p.first_used_at),
    changes: p.changes.map((x) => ({ id: x.id, from: x.from === null ? null : Number(x.from), to: x.to === null ? null : Number(x.to) })),
  }));

  return {
    caseId: c.id,
    title,
    caseStatus: c.status,
    session: { id: session.id, label: session.label, startedAt: session.started_at },
    events,
    caseEventCount: events.filter((e) => e.scope === "case").length,
    check: parseChainCheck(verdict, Number(head?.chain_head_pos ?? 0)),
    policies,
  };
}
