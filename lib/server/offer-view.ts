/**
 * Step 7 read model and writes (SOP §9): the customer summary, a Key Fact
 * Statement per option, product consent, RM overrides and the 30-day check.
 *
 * It starts from Step 6's view of the stored baseline decision (D26: a
 * what-if is never offered) and adds what Step 7 stored. Key facts are built
 * on the server from stored data, both for display and for the consent, so
 * the hash the database keeps is of exactly what the page showed.
 */
import type { ProductEvaluation, ProductId } from "@/engine";
import type { DecideCase } from "@/lib/decide-case";
import { keyFacts, type KeyFacts } from "@/lib/kfs";
import { callRpc, type Actor, type SqlClient } from "./db";
import { loadDecideView } from "./decide-view";

export const OVERRIDE_REASONS = {
  customer_preference: "Customer prefers this product",
  existing_relationship: "Existing relationship with the bank",
  additional_security_offered: "Customer offers additional security",
  income_not_captured: "Documented income the sources did not capture",
  other: "Other (explain in the note)",
} as const;
export type OverrideReason = keyof typeof OVERRIDE_REASONS;

export type OverrideRow = {
  id: string;
  kind: "choose_product" | "raise_risk";
  product_id: ProductId;
  amount: number;
  reason_code: OverrideReason;
  note: string;
  status: "effective" | "pending" | "approved" | "rejected";
  requested_by: string;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
};

export type ConsentRow = {
  id: string;
  product_id: ProductId;
  amount: number;
  answer: "yes" | "no";
  otp_verified_at: string | null;
  key_facts_sha256: string;
  created_at: string;
};

export type CheckRow = {
  id: string;
  product_id: ProductId;
  due_at: string;
  done_at: string | null;
  done_on_demo_clock: string | null;
  understood: boolean | null;
  matches_need: boolean | null;
  note: string | null;
};

export type OfferOption = {
  evaluation: ProductEvaluation;
  facts: KeyFacts;
  /** The product the customer is offered (engine's offer, or an override in force). */
  isOffer: boolean;
  /** Why this option fits the stated need, from the stored gate reasons. */
  why: string[];
  answer: ConsentRow | null;
};

export type OfferLine = {
  dc: DecideCase;
  effective: { productId: ProductId; amount: number; overrideId: string | null } | null;
  options: OfferOption[];
  overrides: OverrideRow[];
  pending: OverrideRow | null;
  /** Products an RM may pick without approval (passed every gate, not the offer). */
  choosable: ProductEvaluation[];
  /** Products the engine referred (never a gate-1 stop): offering one needs a credit officer. */
  raisable: ProductEvaluation[];
  checks: CheckRow[];
  yesGiven: boolean;
};

export type OfferView =
  | {
      kind: "ok";
      caseStatus: "open" | "decided" | "closed";
      sessionId: string;
      clockOffsetDays: number;
      demoNow: string;
      line: OfferLine;
      lines: { lineNo: number; purpose: string }[];
    }
  | { kind: "not_decided"; caseId: string; title: string }
  | null;

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

function specOf(dc: DecideCase, pid: ProductId) {
  const s = dc.policy.products.find((p) => p.id === pid);
  if (!s) throw new Error(`POLICY: ${pid} is not in policy ${dc.policy.version}`);
  return s;
}

export function factsFor(dc: DecideCase, ev: ProductEvaluation): KeyFacts {
  return keyFacts({ decisionId: dc.decisionId, policyVersion: dc.policy.version, evaluation: ev, spec: specOf(dc, ev.product_id) });
}

function whyFits(dc: DecideCase, ev: ProductEvaluation): string[] {
  const spec = specOf(dc, ev.product_id);
  const out: string[] = [];
  out.push(
    spec.purposes.includes(dc.needLine.purpose as never)
      ? `Made for ${dc.needLine.purpose.replace(/_/g, " ")}, the need you stated`
      : `Serves ${dc.needLine.purpose.replace(/_/g, " ")}`,
  );
  if (spec.secured) out.push(`Secured on the ${spec.collateral_type ?? "asset"}, so it costs less than an unsecured loan`);
  if (ev.limits) {
    const binds = { foir: "your income after existing EMIs", dscr: "your business's cash flow", collateral: "the value of the security", product_cap: "the product's maximum", requested: "the amount you asked for" }[ev.limits.binding];
    out.push(`Amount set by ${binds}`);
  }
  for (const g of ev.gates) for (const r of g.reasons) if (r.code === "FOIR_AFTER" || r.code === "DSCR_AT_OFFER") out.push(r.message);
  if (ev.rank !== null) out.push(`Ranked ${ev.rank} on fit to your need, then total cost`);
  return out;
}

export async function loadOfferView(db: SqlClient, caseId: string, lineNo = 1): Promise<OfferView> {
  const v = await loadDecideView(db, caseId, lineNo);
  if (!v) return null;
  if (v.kind === "not_decided") return v;
  const { dc } = v;

  // "Now" on the demo clock (D5), the same expression as the database's _demo_now().
  const [c] = await db.query<{ status: "open" | "decided" | "closed"; demo_session_id: string; clock_offset_days: number; demo_now: Date }>(
    `select c.status, c.demo_session_id, s.clock_offset_days,
            clock_timestamp() + make_interval(days => s.clock_offset_days) as demo_now
       from public.cases c join public.demo_sessions s on s.id = c.demo_session_id where c.id = $1`,
    [caseId],
  );

  const overrides = (
    await db.query<OverrideRow & { created_at: Date; resolved_at: Date | null }>(
      `select id, kind, product_id, amount, reason_code, note, status, requested_by, resolved_by, resolved_at,
              resolution_note, created_at
         from public.overrides where decision_id = $1 order by created_at desc, id desc`,
      [dc.decisionId],
    )
  ).map((o) => ({ ...o, amount: Number(o.amount), created_at: iso(o.created_at)!, resolved_at: iso(o.resolved_at) }));

  const consents = (
    await db.query<ConsentRow & { created_at: Date; otp_verified_at: Date | null }>(
      `select id, product_id, amount, answer, otp_verified_at, key_facts_sha256, created_at
         from public.product_consents where decision_id = $1 order by created_at`,
      [dc.decisionId],
    )
  ).map((r) => ({ ...r, amount: Number(r.amount), created_at: iso(r.created_at)!, otp_verified_at: iso(r.otp_verified_at) }));

  const checks = (
    await db.query<CheckRow & { due_at: Date; done_at: Date | null; done_on_demo_clock: Date | null }>(
      `select t.id, pc.product_id, t.due_at, t.done_at, t.done_on_demo_clock, t.understood, t.matches_need, t.note
         from public.thirty_day_checks t join public.product_consents pc on pc.id = t.product_consent_id
        where pc.decision_id = $1 order by t.created_at`,
      [dc.decisionId],
    )
  ).map((t) => ({ ...t, due_at: iso(t.due_at)!, done_at: iso(t.done_at), done_on_demo_clock: iso(t.done_on_demo_clock) }));

  // The offer in force: the newest effective or approved override, else the engine's offer.
  const inForce = overrides.find((o) => o.status === "effective" || o.status === "approved");
  const effective = inForce
    ? { productId: inForce.product_id, amount: inForce.amount, overrideId: inForce.id }
    : dc.decision.offered
      ? { productId: dc.decision.offered.product_id, amount: dc.decision.offered.amount, overrideId: null }
      : null;

  const byId = new Map(dc.decision.products.map((p) => [p.product_id, p]));
  const offerEv = effective ? byId.get(effective.productId) ?? null : null;
  const others = dc.decision.products
    .filter((p) => p.status === "eligible" && p.amount !== null && p.product_id !== effective?.productId)
    .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  const options: OfferOption[] = [...(offerEv ? [offerEv] : []), ...others].map((ev) => ({
    evaluation: ev,
    facts: factsFor(dc, ev),
    isOffer: ev.product_id === effective?.productId,
    why: whyFits(dc, ev),
    answer: consents.find((r) => r.product_id === ev.product_id) ?? null,
  }));

  const gate1Passed = (p: ProductEvaluation) => p.gates.find((g) => g.gate === 1)?.status === "pass";
  return {
    kind: "ok",
    caseStatus: c!.status,
    sessionId: c!.demo_session_id,
    clockOffsetDays: c!.clock_offset_days,
    demoNow: iso(c!.demo_now)!,
    lines: v.lines,
    line: {
      dc,
      effective,
      options,
      overrides,
      pending: overrides.find((o) => o.status === "pending") ?? null,
      choosable: others,
      raisable: dc.decision.products.filter((p) => p.status === "refer" && p.amount !== null && gate1Passed(p) && p.product_id !== effective?.productId),
      checks,
      yesGiven: consents.some((r) => r.answer === "yes"),
    },
  };
}

// ---- writes ----------------------------------------------------------------

/** The stored evaluation of one product on a decision, or an INPUT error. */
async function storedEvaluation(db: SqlClient, decisionId: string, caseId: string) {
  const [d] = await db.query<{ need_line_id: string; line_no: number }>(
    `select d.need_line_id, nl.line_no from public.decisions d join public.need_lines nl on nl.id = d.need_line_id
      where d.id = $1 and d.case_id = $2 and d.policy_kind = 'baseline'`,
    [decisionId, caseId],
  );
  if (!d) throw new Error("INPUT: that decision is not this case's baseline decision");
  const v = await loadOfferView(db, caseId, d.line_no);
  if (v?.kind !== "ok" || v.line.dc.decisionId !== decisionId) throw new Error("INPUT: a newer decision replaced this one; reload the page");
  return v.line;
}

export async function recordProductConsent(
  db: SqlClient,
  actor: Actor,
  caseId: string,
  decisionId: string,
  productId: ProductId,
  answer: "yes" | "no",
  otpVerified: boolean,
) {
  const line = await storedEvaluation(db, decisionId, caseId);
  const option = line.options.find((o) => o.evaluation.product_id === productId);
  if (!option) throw new Error(`INPUT: ${productId} is not an offer on this need line`);
  return callRpc(db, "record_product_consent", {
    ...actor,
    p_decision: decisionId,
    p_product: productId,
    p_answer: answer,
    p_otp_verified: otpVerified,
    p_key_facts: option.facts,
  });
}

export async function requestOverride(
  db: SqlClient,
  actor: Actor,
  caseId: string,
  decisionId: string,
  kind: "choose_product" | "raise_risk",
  productId: ProductId,
  reason: OverrideReason,
  note: string,
) {
  await storedEvaluation(db, decisionId, caseId);
  return callRpc(db, "request_override", {
    ...actor,
    p_decision: decisionId,
    p_kind: kind,
    p_product: productId,
    p_reason: reason,
    p_note: note,
  });
}
