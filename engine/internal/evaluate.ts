/*
 * Five gates per product, in SOP §8 order:
 *
 *   1 hard stops ──fail──► declined (gates 2–5 not reached)
 *   2 foundation  ──flag only, never blocks
 *   3 eligibility ──lowest of {FOIR | DSCR, collateral, product cap, requested}
 *                   ├─ below product minimum / unsecured score < refer ──► declined
 *                   ├─ conflict / refer band / delinquency / age 75+ ──► refer
 *                   └─ required source missing or stale ──► need_data
 *   4 business rules ── block ► declined · restrict ► conditions · tag ► tags
 *   5 rank eligible: fit, then total cost, then flexibility (never commission)
 *
 * Need-line outcome: offer the top-ranked eligible product; else refer if any
 * product is referred; else need more data; else decline.
 */
import { SOURCES, type Source } from "../sources";
import type { ProductId } from "../products";
import { th, thRef, type Policy, type ProductSpec } from "../policy";
import type {
  CustomerProfile,
  Decision,
  GateReason,
  GateResult,
  Limits,
  LockedNeedLine,
  NeedLineDraft,
  ProductEvaluation,
} from "../types";
import { monthsUntil } from "./dates";
import { fresh, type Derived, type FetchIndex } from "./insights";
import { emiFor, floorTo1000, loanFromEmi, ratio, totalCost } from "./money";

const GATE_NAMES = {
  1: "Hard stops",
  2: "Foundation checks",
  3: "Eligibility",
  4: "Business rules",
  5: "Fit and ranking",
} as const;

const rs = (n: number) => `₹${n.toLocaleString("en-IN")}`;

const BINDING_TEXT: Record<Limits["binding"], string> = {
  foir: "the FOIR limit",
  dscr: "the DSCR limit",
  collateral: "the collateral limit",
  product_cap: "the product cap",
  requested: "the requested amount",
};

const COLLATERAL_TEXT: Record<string, string> = {
  property: "property",
  vehicle: "vehicle",
  fd: "FD",
  stock_debtors: "stock and debtors",
  machinery: "machinery",
};

// ---------------------------------------------------------------------------
// Candidates and required sources (fixed at lock)
// ---------------------------------------------------------------------------

export type CandidateResult = {
  candidates: ProductId[];
  requiredSources: Source[];
  excluded: { product_id: ProductId; reason: string }[];
};

export function sourcesFor(product: ProductSpec, customerType: CustomerProfile["customer_type"], policy: Policy): Source[] {
  const s = new Set<Source>(["bureau", ...product.required_sources]);
  if (product.needs_income_proof) s.add(policy.income_proof_by_customer_type[customerType]);
  return SOURCES.filter((x) => s.has(x));
}

export function deriveCandidatesImpl(
  needLine: NeedLineDraft,
  customerType: CustomerProfile["customer_type"],
  policy: Policy,
): CandidateResult {
  const candidates: ProductId[] = [];
  const excluded: CandidateResult["excluded"] = [];
  for (const p of policy.products) {
    const named = needLine.named_product_id === p.id;
    if (!p.eligible_customer_types.includes(customerType)) {
      excluded.push({ product_id: p.id, reason: `Not offered to ${customerType.replace("_", "-")} customers` });
      continue;
    }
    if (!p.purposes.includes(needLine.purpose) && !named) {
      excluded.push({ product_id: p.id, reason: `Does not serve the purpose "${needLine.purpose}"` });
      continue;
    }
    if (p.collateral_source === "purchase" && needLine.asset_price === null && !named) {
      excluded.push({ product_id: p.id, reason: "No asset price captured for the purchase" });
      continue;
    }
    if (p.collateral_source === "declared" && needLine.collateral?.type !== p.collateral_type && !named) {
      excluded.push({ product_id: p.id, reason: `Needs declared ${COLLATERAL_TEXT[p.collateral_type ?? ""] ?? p.collateral_type} collateral` });
      continue;
    }
    candidates.push(p.id);
  }
  const s = new Set<Source>(["bureau"]);
  for (const id of candidates) {
    const p = policy.products.find((x) => x.id === id);
    if (p) for (const src of sourcesFor(p, customerType, policy)) s.add(src);
  }
  return { candidates, requiredSources: SOURCES.filter((x) => s.has(x)), excluded };
}

// ---------------------------------------------------------------------------
// Per-product evaluation
// ---------------------------------------------------------------------------

function foirCap(policy: Policy, income: number, unstable: boolean): { cap: number; ruleId: "T-FOIR-B1" | "T-FOIR-B2" | "T-FOIR-B3" } {
  const ruleId =
    income < th(policy, "T-FOIR-BAND-LOW") ? "T-FOIR-B1" : income > th(policy, "T-FOIR-BAND-HIGH") ? "T-FOIR-B3" : "T-FOIR-B2";
  const cut = unstable ? th(policy, "T-FOIR-UNSTABLE-CUT") : 0;
  return { cap: Math.max(0, th(policy, ruleId) - cut), ruleId };
}

function resolveTenure(p: ProductSpec, needLine: LockedNeedLine, d: Derived, asOf: string): { months: number; note: string | null } {
  let max = p.tenure_months_max;
  if (p.collateral_type === "fd" && d.fdMaturity) max = Math.min(max, Math.max(p.tenure_months_min, monthsUntil(asOf, d.fdMaturity)));
  const asked = needLine.tenure_months;
  if (asked === null) return { months: Math.min(p.default_tenure_months, max), note: `No tenure stated; product default ${p.default_tenure_months} months used` };
  if (asked < p.tenure_months_min) return { months: p.tenure_months_min, note: `Asked ${asked} months; product minimum is ${p.tenure_months_min}` };
  if (asked > max) return { months: max, note: `Asked ${asked} months; product maximum is ${max}` };
  return { months: asked, note: null };
}

/** Collateral limit. Home-loan bands: the best of min(band ceiling, band LTV × value) (eng review D25). */
function collateralLimit(p: ProductSpec, needLine: LockedNeedLine, d: Derived, policy: Policy): { limit: number | null; basis: string } {
  switch (p.limit_basis) {
    case "none":
      return { limit: null, basis: "Unsecured: no collateral limit" };
    case "ltv": {
      let value: number | null = null;
      let what = "";
      if (p.collateral_source === "purchase") {
        value = needLine.asset_price;
        what = "asset price";
      } else if (p.collateral_type === "property") {
        value = d.propertyValueVerified ?? null;
        what = "verified property value";
      } else if (p.collateral_type === "fd") {
        value = d.fdAmount;
        what = "FD value";
      }
      if (value === null || p.ltv === null) return { limit: null, basis: `No ${what || "collateral value"} available` };
      return { limit: floorTo1000(value * p.ltv), basis: `${Math.round(p.ltv * 100)}% of ${what} ${rs(value)}` };
    }
    case "ltv_tiers": {
      const value = needLine.asset_price;
      if (value === null) return { limit: null, basis: "No asset price captured" };
      let best = 0;
      for (const t of p.ltv_tiers) best = Math.max(best, Math.min(t.upto ?? p.amount_max, value * t.ltv));
      return { limit: floorTo1000(best), basis: `RBI LTV bands on ${rs(value)} (best band applied)` };
    }
    case "od_credits": {
      if (d.avgMonthlyCredits12 === null) return { limit: null, basis: "No bank credits available" };
      const m = th(policy, "T-OD-CREDITS-MULT");
      return { limit: floorTo1000(d.avgMonthlyCredits12 * m), basis: `${m} × average monthly credits ${rs(d.avgMonthlyCredits12)}` };
    }
    case "drawing_power": {
      const c = needLine.collateral;
      if (!c || c.type !== "stock_debtors") return { limit: null, basis: "No stock or debtors declared" };
      const s = th(policy, "T-CC-STOCK-PCT");
      const dp = th(policy, "T-CC-DEBTORS-PCT");
      const v = (c.stock ?? 0) * s + (c.debtors_under_90d ?? 0) * dp;
      return { limit: floorTo1000(v), basis: `${s * 100}% of stock + ${dp * 100}% of debtors under 90 days` };
    }
  }
}

export function evaluateProduct(args: {
  p: ProductSpec;
  needLine: LockedNeedLine;
  profile: CustomerProfile;
  d: Derived;
  idx: FetchIndex;
  policy: Policy;
  asOf: string;
}): ProductEvaluation {
  const { p, needLine, profile, d, idx, policy, asOf } = args;
  const gates: GateResult[] = [];
  const ev: ProductEvaluation = {
    product_id: p.id,
    product_name: p.name,
    gates,
    status: "eligible",
    limits: null,
    amount: null,
    tenure_months: null,
    rate_annual: p.rate_annual,
    emi: null,
    total_cost: null,
    fit: null,
    rank: null,
    tags: [],
    conditions: [],
  };
  const notReached = (from: number) => {
    for (let g = from; g <= 5; g++) gates.push({ gate: g as 1 | 2 | 3 | 4 | 5, name: GATE_NAMES[g as 1], status: "not_reached", reasons: [] });
  };

  // Gate 1: hard stops
  const bureau = fresh(idx, "bureau");
  const g1: GateReason[] = [];
  if (!profile.kyc_passed) g1.push({ code: "KYC_FAILED", message: "KYC could not be completed", rule: null });
  if (d.age < th(policy, "T-AGE-MIN"))
    g1.push({ code: "AGE_BELOW_MIN", message: `Age ${d.age} is below the minimum ${th(policy, "T-AGE-MIN")}`, rule: thRef(policy, "T-AGE-MIN") });
  if (bureau?.payload.wilful_defaulter)
    g1.push({ code: "WILFUL_DEFAULTER", message: "The credit bureau reports a wilful-defaulter flag", rule: null });
  if (bureau?.payload.fraud_flag) g1.push({ code: "FRAUD_FLAG", message: "The credit bureau reports a fraud flag", rule: null });
  if (bureau?.payload.sanctions_match) g1.push({ code: "SANCTIONS", message: "Sanctions-list match", rule: null });
  if (g1.length > 0) {
    gates.push({ gate: 1, name: GATE_NAMES[1], status: "fail", reasons: g1 });
    notReached(2);
    ev.status = "declined";
    return ev;
  }
  if (!bureau) {
    gates.push({
      gate: 1,
      name: GATE_NAMES[1],
      status: "need_data",
      reasons: [{ code: "SOURCE_MISSING", message: "Credit bureau report missing or stale; hard stops cannot be checked", rule: null }],
    });
    notReached(2);
    ev.status = "need_data";
    return ev;
  }
  gates.push({ gate: 1, name: GATE_NAMES[1], status: "pass", reasons: [] });

  // Gate 2: foundation (flags only)
  const g2: GateReason[] = [];
  if (d.bufferGap)
    g2.push({
      code: "BUFFER_GAP",
      message: `Emergency buffer is ${d.bufferMonths} months, under ${th(policy, "T-BUFFER-MONTHS")}. Explained, never used to push a product.`,
      rule: thRef(policy, "T-BUFFER-MONTHS"),
    });
  if (d.cardUtilHigh)
    g2.push({
      code: "EXPENSIVE_DEBT",
      message: `Card utilisation ${Math.round((d.cardUtil ?? 0) * 100)}% suggests expensive revolving debt`,
      rule: thRef(policy, "T-CARD-UTIL"),
    });
  gates.push({ gate: 2, name: GATE_NAMES[2], status: g2.length > 0 ? "flag" : "pass", reasons: g2 });

  // Gate 3: eligibility
  const missing = sourcesFor(p, profile.customer_type, policy).filter((s) => !fresh(idx, s));
  if (missing.length > 0) {
    gates.push({
      gate: 3,
      name: GATE_NAMES[3],
      status: "need_data",
      reasons: missing.map((s) => ({ code: "SOURCE_MISSING", message: `${s} missing or stale: a fresh consent is needed`, rule: null })),
    });
    notReached(4);
    ev.status = "need_data";
    return ev;
  }

  const fails: GateReason[] = [];
  const refers: GateReason[] = [];
  const notes: GateReason[] = [];
  const tenure = resolveTenure(p, needLine, d, asOf);
  ev.tenure_months = tenure.months;
  if (tenure.note) notes.push({ code: "TENURE", message: tenure.note, rule: null });

  let foir: number | null = null;
  if (p.income_test === "foir") {
    if (d.incomeUsed === null) {
      fails.push({ code: "NO_INCOME", message: "No verified or declared income", rule: null });
    } else {
      const { cap, ruleId } = foirCap(policy, d.incomeUsed, d.unstableIncome);
      const emiMax = cap * d.incomeUsed - d.existingEmis;
      foir = loanFromEmi(emiMax, p.rate_annual, tenure.months);
      notes.push({
        code: "FOIR_LIMIT",
        message: `FOIR cap ${Math.round(cap * 100)}% × ${rs(d.incomeUsed)} − existing EMIs ${rs(d.existingEmis)} = max EMI ${rs(
          Math.max(0, Math.round(emiMax)),
        )} → limit ${rs(foir)} over ${tenure.months} months`,
        rule: thRef(policy, ruleId),
      });
    }
    if (d.incomeConflict)
      refers.push({
        code: "INCOME_CONFLICT",
        message: `Declared ${rs(d.declaredIncome ?? 0)} and verified ${rs(d.verifiedIncome ?? 0)} income conflict; a credit officer reviews both values`,
        rule: thRef(policy, "T-INC-CONFLICT"),
      });
  }

  let dscr: number | null = null;
  if (p.income_test === "dscr") {
    if (d.cashAccrual === null) {
      fails.push({ code: "NO_ACCRUAL", message: "No ITR profit figures to compute DSCR", rule: null });
    } else {
      const existingService = d.existingEmis * 12;
      const maxService = d.cashAccrual / th(policy, "T-DSCR-MIN") - existingService;
      dscr = loanFromEmi(maxService / 12, p.rate_annual, tenure.months);
      notes.push({
        code: "DSCR_LIMIT",
        message: `Cash accrual ${rs(d.cashAccrual)} ÷ DSCR ${th(policy, "T-DSCR-MIN")} − existing service ${rs(existingService)} → limit ${rs(dscr)}`,
        rule: thRef(policy, "T-DSCR-MIN"),
      });
    }
  }

  const coll = collateralLimit(p, needLine, d, policy);
  if (p.limit_basis !== "none") {
    if (coll.limit === null) fails.push({ code: "NO_COLLATERAL_VALUE", message: coll.basis, rule: null });
    else notes.push({ code: "COLLATERAL_LIMIT", message: `${coll.basis} → ${rs(coll.limit)}`, rule: null });
  }

  const candidatesForMin: [Limits["binding"], number | null][] = [
    ["requested", needLine.amount],
    ["collateral", p.limit_basis === "none" ? null : coll.limit],
    ["foir", foir],
    ["dscr", dscr],
    ["product_cap", p.amount_max],
  ];
  let binding: Limits["binding"] = "requested";
  let eligible = Number.POSITIVE_INFINITY;
  for (const [k, v] of candidatesForMin) {
    if (v !== null && v < eligible) {
      eligible = v;
      binding = k;
    }
  }
  eligible = floorTo1000(eligible);
  ev.limits = {
    foir,
    dscr,
    collateral: p.limit_basis === "none" ? null : coll.limit,
    product_cap: p.amount_max,
    requested: needLine.amount,
    eligible,
    binding,
  };

  if (fails.length === 0 && eligible < p.amount_min)
    fails.push({ code: "BELOW_MINIMUM", message: `Eligible amount ${rs(eligible)} is below the product minimum ${rs(p.amount_min)}`, rule: null });

  // Score bands (SOP §7a)
  if (d.score === null) {
    notes.push({ code: "NO_HISTORY", message: "No credit history: not bad history; bank-statement and GST data used instead", rule: null });
  } else if (d.score < th(policy, "T-SCORE-REFER")) {
    if (p.secured) refers.push({ code: "SCORE_LOW", message: `Score ${d.score} is below ${th(policy, "T-SCORE-REFER")}; secured, so referred`, rule: thRef(policy, "T-SCORE-REFER") });
    else fails.push({ code: "SCORE_LOW_UNSECURED", message: `Score ${d.score} is below ${th(policy, "T-SCORE-REFER")}; declined for unsecured credit`, rule: thRef(policy, "T-SCORE-REFER") });
  } else if (d.score < th(policy, "T-SCORE-STANDARD")) {
    refers.push({ code: "SCORE_REFER_BAND", message: `Score ${d.score} is in the refer band`, rule: thRef(policy, "T-SCORE-STANDARD") });
  }
  if (d.delinquencyRefer) refers.push({ code: "DELINQUENCY", message: "90+ days past due, write-off or settlement on record", rule: null });
  if (d.age >= th(policy, "T-AGE-REFER"))
    refers.push({ code: "AGE_REFER", message: `Customer aged ${d.age}: supervisor review`, rule: thRef(policy, "T-AGE-REFER") });
  if (d.turnoverConflict && p.required_sources.includes("gst"))
    refers.push({
      code: "TURNOVER_GAP",
      message: `Turnover sources differ by ${Math.round((d.turnoverGap ?? 0) * 1000) / 10}%; a credit officer reviews all three`,
      rule: thRef(policy, "T-TURNOVER-GAP"),
    });
  if (d.undisclosedCharges && p.required_sources.includes("commercial_bureau"))
    refers.push({ code: "UNDISCLOSED_CHARGE", message: "An undisclosed charge is registered on MCA", rule: null });

  if (fails.length === 0) {
    ev.amount = eligible;
    ev.emi = p.revolving ? null : emiFor(eligible, p.rate_annual, tenure.months);
    ev.total_cost = totalCost({
      amount: eligible,
      rateAnnual: p.rate_annual,
      tenureMonths: tenure.months,
      emi: ev.emi,
      feePct: p.processing_fee_pct,
      revolving: p.revolving,
    });
    if (p.income_test === "dscr" && d.cashAccrual !== null && ev.emi !== null) {
      const service = d.existingEmis * 12 + ev.emi * 12;
      notes.push({ code: "DSCR_AT_OFFER", message: `DSCR at ${rs(eligible)}: ${(d.cashAccrual / service).toFixed(2)}`, rule: thRef(policy, "T-DSCR-MIN") });
    }
    if (p.income_test === "foir" && d.incomeUsed && ev.emi !== null) {
      const after = ratio((d.existingEmis + ev.emi) / d.incomeUsed);
      notes.push({ code: "FOIR_AFTER", message: `FOIR after this loan: ${Math.round(after * 100)}%`, rule: null });
    }
  }

  if (fails.length > 0) {
    gates.push({ gate: 3, name: GATE_NAMES[3], status: "fail", reasons: [...fails, ...refers, ...notes] });
    notReached(4);
    ev.status = "declined";
    return ev;
  }
  const g3status = refers.length > 0 ? "refer" : "pass";
  gates.push({ gate: 3, name: GATE_NAMES[3], status: g3status, reasons: [...refers, ...notes] });

  // Gate 4: business rules. The strictest wins; rules only narrow.
  const fired = policy.business_rules.filter((r) => {
    if (r.when.product_ids && !r.when.product_ids.includes(p.id)) return false;
    if (r.when.customer_types && !r.when.customer_types.includes(profile.customer_type)) return false;
    if (r.when.amount_above !== undefined && eligible <= r.when.amount_above) return false;
    return true;
  });
  const g4: GateReason[] = fired.map((r) => ({
    code: r.effect.toUpperCase(),
    message: `${r.description}${r.condition ? `: ${r.condition}` : ""}`,
    rule: { rule_id: r.id, rule_version: r.version },
  }));
  const blocked = fired.some((r) => r.effect === "block");
  for (const r of fired) {
    if (r.effect === "tag" && r.tag) ev.tags.push(r.tag);
    if (r.effect === "restrict" && r.condition) ev.conditions.push(r.condition);
  }
  gates.push({ gate: 4, name: GATE_NAMES[4], status: blocked ? "fail" : "pass", reasons: g4 });
  if (blocked) {
    gates.push({ gate: 5, name: GATE_NAMES[5], status: "not_reached", reasons: [] });
    ev.status = "declined";
    return ev;
  }

  ev.fit = p.purposes[0] === needLine.purpose ? 2 : 1;
  ev.status = g3status === "refer" ? "refer" : "eligible";
  return ev;
}

// ---------------------------------------------------------------------------
// Need-line decision
// ---------------------------------------------------------------------------

export function decide(args: {
  needLine: LockedNeedLine;
  products: ProductEvaluation[];
  policy: Policy;
  asOf: string;
  missingSources: Source[];
}): Decision {
  const { needLine, products, policy, asOf, missingSources } = args;
  const eligible = products.filter((p) => p.status === "eligible");
  const spec = (id: ProductId) => policy.products.find((x) => x.id === id);

  // Gate 5: rank. Fit, then total cost, then flexibility. Commission is not an input.
  const ranked = [...eligible].sort(
    (a, b) =>
      (b.fit ?? 0) - (a.fit ?? 0) ||
      (a.total_cost ?? 0) - (b.total_cost ?? 0) ||
      Number(spec(b.product_id)?.part_prepayment ?? false) - Number(spec(a.product_id)?.part_prepayment ?? false) ||
      a.product_id.localeCompare(b.product_id),
  );
  ranked.forEach((p, i) => {
    p.rank = i + 1;
  });
  for (const p of products) {
    if (p.status === "eligible") {
      const top = p.rank === 1;
      p.gates.push({
        gate: 5,
        name: GATE_NAMES[5],
        status: "pass",
        reasons: [
          {
            code: top ? "RANK_1" : "RANKED",
            message: `Rank ${p.rank}: fit ${p.fit === 2 ? "primary purpose" : "serves the purpose"}, total cost ${rs(p.total_cost ?? 0)}`,
            rule: null,
          },
        ],
      });
    } else if (p.status === "refer" && !p.gates.some((g) => g.gate === 5)) {
      p.gates.push({ gate: 5, name: GATE_NAMES[5], status: "not_reached", reasons: [] });
    }
  }

  const base: Omit<Decision, "outcome" | "offered" | "reasons" | "alternatives" | "tags"> = {
    need_line_id: needLine.id,
    as_of: asOf,
    policy_version: policy.version,
    products,
    missing_sources: missingSources,
  };

  const top = ranked[0];
  if (top && top.amount !== null && top.tenure_months !== null && top.total_cost !== null) {
    const tags: string[] = [];
    const alternatives: string[] = [];
    const reasons: GateReason[] = [
      {
        code: "OFFER",
        message:
          ranked.length === 1
            ? `${top.product_name} is the only eligible product`
            : `${top.product_name} ranks first of ${ranked.length} eligible products`,
        rule: null,
      },
    ];
    if (top.amount < needLine.amount) {
      const p = spec(top.product_id);
      if (top.limits?.binding === "collateral" && p?.collateral_source === "purchase") {
        tags.push("margin_from_own_funds");
        reasons.push({ code: "MARGIN", message: `The loan covers ${rs(top.amount)}; the rest of the price is the customer's margin`, rule: null });
      } else {
        tags.push("purpose_not_fully_funded");
        reasons.push({
          code: "REDUCED",
          message: `Offered ${rs(top.amount)} against ${rs(needLine.amount)} requested: ${top.limits ? BINDING_TEXT[top.limits.binding] : "a limit"} binds`,
          rule: null,
        });
        alternatives.push("Add a co-applicant's income to raise the FOIR limit");
        if (needLine.asset_price !== null) {
          const own = needLine.own_contribution ?? 0;
          alternatives.push(`Choose an asset up to about ${rs(floorTo1000(top.amount + own))} with the current savings`);
        } else {
          alternatives.push(`Borrow ${rs(top.amount)} now`);
        }
      }
    }
    return {
      ...base,
      outcome: "offer",
      offered: {
        product_id: top.product_id,
        amount: top.amount,
        tenure_months: top.tenure_months,
        emi: top.emi,
        total_cost: top.total_cost,
      },
      reasons,
      alternatives,
      tags,
    };
  }

  const referred = products.filter((p) => p.status === "refer");
  if (referred.length > 0) {
    const reasons = dedupe(referred.flatMap((p) => p.gates.find((g) => g.gate === 3)?.reasons.filter((r) => isReferCode(r.code)) ?? []));
    return { ...base, outcome: "refer", offered: null, reasons, alternatives: [], tags: [] };
  }

  const needData = products.filter((p) => p.status === "need_data");
  if (needData.length > 0) {
    return {
      ...base,
      outcome: "need_more_data",
      offered: null,
      reasons: missingSources.map((s) => ({ code: "SOURCE_MISSING", message: `${s} is missing or stale; a fresh consent is needed`, rule: null })),
      alternatives: [],
      tags: [],
    };
  }

  const reasons = dedupe(products.flatMap((p) => p.gates.filter((g) => g.status === "fail").flatMap((g) => g.reasons.filter((r) => !isNoteCode(r.code)))));
  return {
    ...base,
    outcome: "decline",
    offered: null,
    reasons,
    alternatives: [],
    tags: [],
  };
}

const REFER_CODES = new Set(["INCOME_CONFLICT", "SCORE_LOW", "SCORE_REFER_BAND", "DELINQUENCY", "AGE_REFER", "TURNOVER_GAP", "UNDISCLOSED_CHARGE"]);
export const NOTE_CODES: ReadonlySet<string> = new Set(["TENURE", "FOIR_LIMIT", "DSCR_LIMIT", "COLLATERAL_LIMIT", "NO_HISTORY", "DSCR_AT_OFFER", "FOIR_AFTER"]);
const isReferCode = (c: string) => REFER_CODES.has(c);
const isNoteCode = (c: string) => NOTE_CODES.has(c);

function dedupe(rs_: GateReason[]): GateReason[] {
  const seen = new Set<string>();
  return rs_.filter((r) => (seen.has(r.code) ? false : (seen.add(r.code), true)));
}

