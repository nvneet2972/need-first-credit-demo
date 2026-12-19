/**
 * Public entry point of the decision engine (eng review D7, D17).
 * Pure and deterministic: no I/O, no clock. Everything else in engine/internal
 * is private; lint blocks imports of it from outside engine/.
 */
import { parsePolicy, type Policy } from "./policy";
import {
  customerProfileSchema,
  evaluateCaseInputSchema,
  needLineDraftSchema,
  type CustomerProfile,
  type Decision,
  type EvaluateCaseInput,
  type InsightSheet,
  type NeedLineDraft,
} from "./types";
import { computeInsights, fresh, indexFetches } from "./internal/insights";
import { decide, deriveCandidatesImpl, evaluateProduct, type CandidateResult } from "./internal/evaluate";

export type { CandidateResult };
export * from "./types";
export { SOURCES, CONSENTED_SOURCES, SOURCE_LABELS, type Source } from "./sources";
export { PRODUCT_IDS, PURPOSES, CUSTOMER_TYPES, COLLATERAL_TYPES, type ProductId, type Purpose, type CustomerType } from "./products";
export { parsePolicy, THRESHOLD_IDS, type Policy, type ProductSpec, type ThresholdId } from "./policy";
/** Reason codes the engine stores as working notes, not as reasons for a status. */
export { NOTE_CODES } from "./internal/evaluate";

/**
 * At lock: the candidate products and the data sources they need.
 * Candidates come from the policy's purposes[] mapping, filtered by customer
 * type and collateral; the product the customer named is added if allowed.
 */
export function deriveCandidates(
  needLine: NeedLineDraft,
  customerType: CustomerProfile["customer_type"],
  policy: Policy | unknown,
): CandidateResult {
  const nl = needLineDraftSchema.parse(needLine);
  const ct = customerProfileSchema.shape.customer_type.parse(customerType);
  return deriveCandidatesImpl(nl, ct, parsePolicy(policy));
}

/**
 * Evaluate a locked need line: compute the insight sheet from the fetched
 * data, run the five gates for every candidate product, and decide.
 * Inputs are strictly validated; unknown keys (e.g. commission) throw.
 */
export function evaluateCase(input: EvaluateCaseInput): { insightSheet: InsightSheet; decision: Decision } {
  const parsed = evaluateCaseInputSchema.parse(input);
  const policy = parsePolicy(parsed.policy);
  const { needLine, customerProfile: profile, asOf } = parsed;

  const idx = indexFetches(parsed.fetches, policy, asOf);
  const missingSources = needLine.required_sources.filter((s) => !fresh(idx, s));
  const { sheet, derived } = computeInsights({ needLine, profile, idx, policy, asOf });

  const products = needLine.candidate_products.map((id) => {
    const p = policy.products.find((x) => x.id === id);
    if (!p) throw new Error(`Candidate ${id} is not in policy ${policy.version}`);
    return evaluateProduct({ p, needLine, profile, d: derived, idx, policy, asOf });
  });

  const decision = decide({ needLine, products, policy, asOf, missingSources });
  return { insightSheet: sheet, decision };
}
