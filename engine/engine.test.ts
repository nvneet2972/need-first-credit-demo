import { describe, expect, test } from "vitest";
import policyDoc from "@/policy/policy.v1.json";
import { deriveCandidates, evaluateCase, parsePolicy, type FetchInput, type Policy } from "@/engine";
import { buildPersonas, type Persona, type PersonaId } from "@/sim/personas";
import { annuityFactor, emiFor, loanFromEmi } from "./internal/money";

const SESSION_START = "2027-01-20T09:00:00+05:30";
const AS_OF = "2027-01-20T11:00:00+05:30";
const personas = buildPersonas(SESSION_START);

function run(p: Persona, opts: { policy?: unknown; asOf?: string; fetches?: FetchInput[] } = {}) {
  const policy = opts.policy ?? policyDoc;
  const c = deriveCandidates(p.needLine, p.profile.customer_type, policy);
  return evaluateCase({
    needLine: { ...p.needLine, candidate_products: c.candidates, required_sources: c.requiredSources },
    customerProfile: p.profile,
    fetches: opts.fetches ?? p.fetches,
    policy,
    asOf: opts.asOf ?? AS_OF,
  });
}

function whatIf(change: (p: Policy) => void): Policy {
  const p = structuredClone(parsePolicy(policyDoc));
  p.version = "v1-wi1";
  p.kind = "what_if";
  p.based_on_version = "v1";
  change(p);
  return p;
}

const product = (r: ReturnType<typeof run>, id: string) => {
  const p = r.decision.products.find((x) => x.product_id === id);
  if (!p) throw new Error(`no ${id}`);
  return p;
};

describe("SOP formulas", () => {
  test("worked example: ₹80,000 income, ₹10,000 EMIs, 50% FOIR, 9% over 240 months → about ₹33.3L", () => {
    // ₹30,000 × annuity factor 111.145 = ₹33,34,357, floored to ₹1,000 (SOP rounds this to "≈ ₹33.3L")
    const limit = loanFromEmi(0.5 * 80_000 - 10_000, 0.09, 240);
    expect(limit).toBe(3_334_000);
  });

  test("annuity factor for persona 1 (9%, 60 months) is about 48.17", () => {
    expect(annuityFactor(0.09, 60)).toBeCloseTo(48.17, 2);
  });

  test("EMI rounds up to the rupee and limits round down to ₹1,000 (D11)", () => {
    expect(emiFor(600_000, 0.09, 60)).toBe(12_456);
    expect(loanFromEmi(23_200, 0.09, 60) % 1000).toBe(0);
  });
});

describe("candidates and required sources (fixed at lock)", () => {
  test("persona 1: the named personal loan and the car loan; three consents", () => {
    const p = personas.p1_salaried_car;
    const c = deriveCandidates(p.needLine, p.profile.customer_type, policyDoc);
    expect(c.candidates).toEqual(["personal_loan", "car_loan"]);
    expect(c.requiredSources).toEqual(["bureau", "aa_statements", "epfo_salary"]);
  });

  test("persona 6: personal loan and loan against FD; the FD is the bank's own record (D18)", () => {
    const p = personas.p6_fd_defaulter;
    const c = deriveCandidates(p.needLine, p.profile.customer_type, policyDoc);
    expect(c.candidates).toEqual(["personal_loan", "lafd"]);
    expect(c.requiredSources).toEqual(["bureau", "aa_statements", "epfo_salary", "bank_internal"]);
  });

  test("every Borrow need pulls the bureau, even a fully secured FD loan", () => {
    const p = personas.p6_fd_defaulter;
    const c = deriveCandidates({ ...p.needLine, purpose: "working_capital" }, p.profile.customer_type, policyDoc);
    expect(c.candidates).toEqual(["lafd"]);
    expect(c.requiredSources).toEqual(["bureau", "bank_internal"]);
  });

  test("a product named outside the catalog is recorded as said and decides nothing (D21)", () => {
    const p = personas.p1_salaried_car;
    const c = deriveCandidates({ ...p.needLine, named_product: "gold loan", named_product_id: null }, "salaried", policyDoc);
    expect(c.candidates).toEqual(["personal_loan", "car_loan"]);
  });
});

describe("persona decisions under policy v1 (exact rupees)", () => {
  test("persona 1: car loan ₹6,00,000 over 60 months ranks first; personal loan second", () => {
    const r = run(personas.p1_salaried_car);
    expect(r.decision.outcome).toBe("offer");
    expect(r.decision.offered).toEqual({ product_id: "car_loan", amount: 600_000, tenure_months: 60, emi: 12_456, total_cost: 750_360 });
    const car = product(r, "car_loan");
    const pl = product(r, "personal_loan");
    expect(car.limits).toMatchObject({ foir: 1_117_000, collateral: 640_000, requested: 600_000, binding: "requested" });
    expect(car.rank).toBe(1);
    expect(pl.rank).toBe(2);
    expect(pl.emi).toBe(13_806);
    // the lower of declared (₹90,000) and verified (₹82,400) income is used
    const income = r.insightSheet.insights.find((i) => i.key === "monthly_income");
    expect(income).toMatchObject({ value: 82_400, label: "verified", flag: "income_lower_used" });
    // the foundation flag is explained, never blocks
    expect(car.gates[1]).toMatchObject({ gate: 2, status: "flag" });
  });

  test("persona 1 what-if: T-FOIR-B2 at 35% → ₹5,22,000 (FOIR binds)", () => {
    const policy = whatIf((p) => {
      p.thresholds["T-FOIR-B2"] = { ...p.thresholds["T-FOIR-B2"], value: 0.35, version: 2 };
    });
    const r = run(personas.p1_salaried_car, { policy });
    expect(r.decision.outcome).toBe("offer");
    expect(r.decision.policy_version).toBe("v1-wi1");
    expect(r.decision.offered).toMatchObject({ product_id: "car_loan", amount: 522_000 });
    expect(product(r, "car_loan").limits?.binding).toBe("foir");
    const foirReason = product(r, "car_loan").gates[2]?.reasons.find((x) => x.code === "FOIR_LIMIT");
    expect(foirReason?.rule).toEqual({ rule_id: "T-FOIR-B2", rule_version: 2 });
  });

  test("persona 2: FOIR 40% below ₹50k binds; offer ₹20,36,000 with alternatives", () => {
    const r = run(personas.p2_salaried_home);
    expect(r.decision.outcome).toBe("offer");
    expect(r.decision.offered).toMatchObject({ product_id: "home_loan", amount: 2_036_000, tenure_months: 240 });
    const hl = product(r, "home_loan");
    expect(hl.limits).toMatchObject({ foir: 2_036_000, collateral: 4_000_000, binding: "foir" });
    expect(hl.gates[2]?.reasons.find((x) => x.code === "FOIR_LIMIT")?.rule?.rule_id).toBe("T-FOIR-B1");
    expect(r.decision.tags).toContain("purpose_not_fully_funded");
    expect(r.decision.alternatives).toHaveLength(2);
  });

  test("persona 3: declared vs ITR income conflict → refer, both values shown", () => {
    const r = run(personas.p3_professional_lap);
    expect(r.decision.outcome).toBe("refer");
    expect(r.decision.reasons.map((x) => x.code)).toEqual(["INCOME_CONFLICT"]);
    const income = r.insightSheet.insights.find((i) => i.key === "monthly_income");
    expect(income?.label).toBe("conflicting");
    expect(income?.detail).toContain("₹1,50,000");
    expect(income?.detail).toContain("₹95,000");
  });

  test("persona 4: turnover gap 27.1% across GST, ITR and bank credits → refer", () => {
    const r = run(personas.p4_trader_wc);
    expect(r.decision.outcome).toBe("refer");
    expect(r.decision.reasons.map((x) => x.code)).toEqual(["TURNOVER_GAP"]);
    const t = r.insightSheet.insights.find((i) => i.key === "turnover_three_ways");
    expect(t).toMatchObject({ value: 0.2708, label: "conflicting" });
  });

  test("persona 5: no credit history is not bad history; term loan ₹13,50,000 at DSCR 1.40", () => {
    const r = run(personas.p5_maker_machine);
    expect(r.decision.outcome).toBe("offer");
    expect(r.decision.offered).toMatchObject({ product_id: "term_loan_machinery", amount: 1_350_000, tenure_months: 60, emi: 29_185 });
    const tl = product(r, "term_loan_machinery");
    expect(tl.limits).toMatchObject({ dscr: 1_511_000, collateral: 1_350_000, binding: "collateral" });
    const msgs = tl.gates.flatMap((g) => g.reasons.map((x) => x.message));
    expect(msgs).toContain("DSCR at ₹13,50,000: 1.40");
    expect(msgs.some((m) => m.startsWith("No credit history"))).toBe(true);
    expect(r.decision.tags).toEqual(["margin_from_own_funds"]);
    expect(tl.tags).toContain("priority-sector eligible");
  });

  test("persona 6: wilful-defaulter hard stop at gate 1 declines both products", () => {
    const r = run(personas.p6_fd_defaulter);
    expect(r.decision.outcome).toBe("decline");
    expect(r.decision.reasons.map((x) => x.code)).toEqual(["WILFUL_DEFAULTER"]);
    for (const pe of r.decision.products) {
      expect(pe.gates.map((g) => g.status)).toEqual(["fail", "not_reached", "not_reached", "not_reached", "not_reached"]);
    }
  });
});

describe("rules", () => {
  test("home-loan LTV bands: a ₹34L property gives ₹30L, the best band (D25)", () => {
    const p = personas.p2_salaried_home;
    const r = run({ ...p, needLine: { ...p.needLine, asset_price: 3_400_000, amount: 3_000_000 } });
    expect(product(r, "home_loan").limits?.collateral).toBe(3_000_000);
  });

  test("no stated tenure uses the product default (D25)", () => {
    const r = run(personas.p2_salaried_home);
    const hl = product(r, "home_loan");
    expect(hl.tenure_months).toBe(240);
    expect(hl.gates[2]?.reasons.some((x) => x.code === "TENURE")).toBe(true);
  });

  test("loan against FD reads the bank's FD with no consent and is traced (D18)", () => {
    const p = personas.p6_fd_defaulter;
    const fetches = p.fetches.map((f) =>
      f.source === "bureau" ? { ...f, payload: { ...(f.payload as object), wilful_defaulter: false, score: 760 } } : f,
    );
    const r = run(p, { fetches });
    const lafd = product(r, "lafd");
    expect(lafd.limits?.collateral).toBe(450_000);
    expect(lafd.tenure_months).toBe(6);
    expect(r.insightSheet.insights.find((i) => i.key === "fd_value")?.fetch_ids).toEqual(["p6_fd_defaulter-bank_internal"]);
    expect(r.decision.outcome).toBe("offer");
    expect(r.decision.offered?.product_id).toBe("lafd");
  });

  test("a missing source means Need more data; an old consent is never stretched", () => {
    const p = personas.p1_salaried_car;
    const r = run(p, { fetches: p.fetches.filter((f) => f.source !== "epfo_salary") });
    expect(r.decision.outcome).toBe("need_more_data");
    expect(r.decision.missing_sources).toEqual(["epfo_salary"]);
  });

  test("data older than 30 days is stale → Need more data", () => {
    const r = run(personas.p1_salaried_car, { asOf: "2027-03-01T11:00:00+05:30" });
    expect(r.decision.outcome).toBe("need_more_data");
    expect(r.decision.missing_sources).toEqual(["bureau", "aa_statements", "epfo_salary"]);
  });

  test("a fetch made after asOf is not used", () => {
    const r = run(personas.p1_salaried_car, { asOf: "2027-01-20T08:00:00+05:30" });
    expect(r.decision.outcome).toBe("need_more_data");
  });
});

describe("determinism and inputs (D17)", () => {
  test("same inputs and asOf give an identical result", () => {
    const a = run(personas.p4_trader_wc);
    const b = run(buildPersonas(SESSION_START).p4_trader_wc);
    expect(b).toEqual(a);
  });

  test("the same persona built for a later session decides the same way", () => {
    const later = buildPersonas("2027-06-03T09:00:00+05:30");
    for (const id of Object.keys(personas) as PersonaId[]) {
      const now = run(personas[id]).decision;
      const then = run(later[id], { asOf: "2027-06-03T11:00:00+05:30" }).decision;
      expect(then.outcome).toBe(now.outcome);
      expect(then.offered).toEqual(now.offered);
    }
  });

  test("commission can never be an engine input", () => {
    const p = personas.p1_salaried_car;
    const c = deriveCandidates(p.needLine, "salaried", policyDoc);
    const needLine = { ...p.needLine, candidate_products: c.candidates, required_sources: c.requiredSources, commission: 0.02 };
    expect(() =>
      evaluateCase({ needLine, customerProfile: p.profile, fetches: p.fetches, policy: policyDoc, asOf: AS_OF } as never),
    ).toThrow();
    const policy = structuredClone(policyDoc) as { products: Record<string, unknown>[] };
    policy.products[0] = { ...policy.products[0], commission_pct: 0.01 };
    expect(() => parsePolicy(policy)).toThrow();
  });

  test("an unknown data source in the policy fails at load (D8)", () => {
    const policy = structuredClone(policyDoc) as { products: { required_sources: string[] }[] };
    policy.products[0]!.required_sources = ["cibil_magic"];
    expect(() => parsePolicy(policy)).toThrow();
  });
});
