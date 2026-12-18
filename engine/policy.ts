import { z } from "zod";
import { SOURCES } from "./sources";
import { COLLATERAL_TYPES, CUSTOMER_TYPES, PRODUCT_IDS, PURPOSES } from "./products";

/**
 * Versioned policy: thresholds, product catalog and business rules.
 * Thresholds are the SOP §7 starting points, not any bank's policy.
 * Unknown keys, sources or products fail at load (eng review D8).
 */

export const THRESHOLD_IDS = [
  "T-FOIR-B1", // FOIR cap, verified income below T-FOIR-BAND-LOW
  "T-FOIR-B2", // FOIR cap, income between the bands
  "T-FOIR-B3", // FOIR cap, income above T-FOIR-BAND-HIGH
  "T-FOIR-BAND-LOW",
  "T-FOIR-BAND-HIGH",
  "T-FOIR-UNSTABLE-CUT", // FOIR cap reduction when income is unstable
  "T-INC-CONFLICT", // declared vs verified income gap that makes it "conflicting"
  "T-STABILITY-CV", // credits CV above this = unstable
  "T-SCORE-PRIME",
  "T-SCORE-STANDARD",
  "T-SCORE-REFER", // below this: decline unsecured, refer secured
  "T-ENQUIRIES-6M",
  "T-CARD-UTIL",
  "T-BOUNCES-6M",
  "T-BUFFER-MONTHS",
  "T-TURNOVER-GAP",
  "T-GST-ON-TIME",
  "T-CONCENTRATION",
  "T-DSCR-MIN",
  "T-AGE-MIN",
  "T-AGE-REFER",
  "T-OD-CREDITS-MULT",
  "T-CC-STOCK-PCT",
  "T-CC-DEBTORS-PCT",
  "T-FETCH-MAX-AGE-DAYS",
] as const;

export type ThresholdId = (typeof THRESHOLD_IDS)[number];

const thresholdSchema = z.strictObject({
  version: z.number().int().positive(),
  value: z.number(),
  label: z.string(),
  why: z.string(),
});

const ltvTierSchema = z.strictObject({
  /** Upper bound of the loan-amount band in rupees; null = no upper bound. */
  upto: z.number().int().positive().nullable(),
  ltv: z.number().gt(0).lte(1),
});

const productSchema = z.strictObject({
  id: z.enum(PRODUCT_IDS),
  name: z.string(),
  need_type: z.literal("borrow"),
  /** First entry is the product's primary purpose (best fit). */
  purposes: z.array(z.enum(PURPOSES)).min(1),
  eligible_customer_types: z.array(z.enum(CUSTOMER_TYPES)).min(1),
  secured: z.boolean(),
  /** none: unsecured; purchase: the asset being bought; declared: existing asset declared at intake. */
  collateral_source: z.enum(["none", "purchase", "declared"]),
  collateral_type: z.enum(COLLATERAL_TYPES).nullable(),
  rate_annual: z.number().gt(0).lt(1),
  revolving: z.boolean(),
  tenure_months_min: z.number().int().positive(),
  tenure_months_max: z.number().int().positive(),
  default_tenure_months: z.number().int().positive(),
  amount_min: z.number().int().positive(),
  amount_max: z.number().int().positive(),
  processing_fee_pct: z.number().min(0).lt(1),
  limit_basis: z.enum(["none", "ltv", "ltv_tiers", "od_credits", "drawing_power"]),
  ltv: z.number().gt(0).lte(1).nullable(),
  ltv_tiers: z.array(ltvTierSchema),
  income_test: z.enum(["foir", "dscr", "none"]),
  needs_income_proof: z.boolean(),
  required_sources: z.array(z.enum(SOURCES)),
  part_prepayment: z.boolean(),
});

const businessRuleSchema = z.strictObject({
  id: z.string().regex(/^R-[A-Z0-9-]+$/),
  version: z.number().int().positive(),
  description: z.string(),
  when: z.strictObject({
    product_ids: z.array(z.enum(PRODUCT_IDS)).optional(),
    customer_types: z.array(z.enum(CUSTOMER_TYPES)).optional(),
    amount_above: z.number().int().nonnegative().optional(),
  }),
  effect: z.enum(["allow", "tag", "restrict", "block"]),
  tag: z.string().optional(),
  condition: z.string().optional(),
  customer_message: z.string(),
});

export const policySchema = z
  .strictObject({
    version: z.string().min(1),
    kind: z.enum(["baseline", "what_if"]),
    based_on_version: z.string().nullable(),
    label: z.string(),
    thresholds: z.strictObject(
      Object.fromEntries(THRESHOLD_IDS.map((id) => [id, thresholdSchema])) as Record<
        ThresholdId,
        typeof thresholdSchema
      >,
    ),
    income_proof_by_customer_type: z.strictObject({
      salaried: z.enum(SOURCES),
      self_employed: z.enum(SOURCES),
      proprietor: z.enum(SOURCES),
    }),
    products: z.array(productSchema).min(1),
    business_rules: z.array(businessRuleSchema),
  })
  .superRefine((p, ctx) => {
    const ids = p.products.map((x) => x.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "duplicate product id in catalog" });
    }
    for (const prod of p.products) {
      if (prod.limit_basis === "ltv" && prod.ltv === null) {
        ctx.addIssue({ code: "custom", message: `${prod.id}: limit_basis ltv needs ltv` });
      }
      if (prod.limit_basis === "ltv_tiers" && prod.ltv_tiers.length === 0) {
        ctx.addIssue({ code: "custom", message: `${prod.id}: limit_basis ltv_tiers needs tiers` });
      }
      if (prod.collateral_source !== "none" && prod.collateral_type === null) {
        ctx.addIssue({ code: "custom", message: `${prod.id}: secured product needs collateral_type` });
      }
      const t = prod.default_tenure_months;
      if (t < prod.tenure_months_min || t > prod.tenure_months_max) {
        ctx.addIssue({ code: "custom", message: `${prod.id}: default tenure outside min/max` });
      }
    }
  });

export type Policy = z.infer<typeof policySchema>;
export type ProductSpec = Policy["products"][number];
export type BusinessRule = Policy["business_rules"][number];

/** Parse and validate a policy document. Throws on any unknown key, source or product. */
export function parsePolicy(doc: unknown): Policy {
  return policySchema.parse(doc);
}

/** Read a threshold value. */
export function th(policy: Policy, id: ThresholdId): number {
  return policy.thresholds[id].value;
}

/** Reference to a threshold for traces: "T-FOIR-B2@v1". */
export function thRef(policy: Policy, id: ThresholdId): { rule_id: ThresholdId; rule_version: number } {
  return { rule_id: id, rule_version: policy.thresholds[id].version };
}
