import { z } from "zod";
import { SOURCES, type Source } from "./sources";
import { COLLATERAL_TYPES, CUSTOMER_TYPES, PRODUCT_IDS, PURPOSES, type ProductId } from "./products";
import type { ThresholdId } from "./policy";

/**
 * Engine inputs. Every schema is strict: an unknown key (for example a
 * commission field) is rejected, so commission can never reach the engine.
 * All money is integer rupees (eng review D11).
 */

const rupees = z.number().int().nonnegative();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
const isoDateTime = z.string().datetime({ offset: true });
const yearMonth = z.string().regex(/^\d{4}-\d{2}$/, "expected YYYY-MM");

export const collateralSchema = z.strictObject({
  type: z.enum(COLLATERAL_TYPES),
  /** Declared value of the asset (property, FD). */
  value: rupees.nullable(),
  /** Cash credit only. */
  stock: rupees.nullable(),
  debtors_under_90d: rupees.nullable(),
});

/** A need line as captured at intake, before lock. */
export const needLineDraftSchema = z.strictObject({
  id: z.string().min(1),
  need_type: z.literal("borrow"),
  purpose: z.enum(PURPOSES),
  /** The customer's words for the product, recorded as said (eng review D21). */
  named_product: z.string().nullable(),
  /** The catalog product the named product maps to, if any. */
  named_product_id: z.enum(PRODUCT_IDS).nullable(),
  amount: rupees.positive(),
  tenure_months: z.number().int().positive().nullable(),
  /** Price of the asset being bought (purchase-secured products). */
  asset_price: rupees.nullable(),
  /** The customer's own money towards the purchase. */
  own_contribution: rupees.nullable(),
  collateral: collateralSchema.nullable(),
});

/** A need line after lock: candidates and required sources are fixed. */
export const lockedNeedLineSchema = needLineDraftSchema.extend({
  candidate_products: z.array(z.enum(PRODUCT_IDS)),
  required_sources: z.array(z.enum(SOURCES)),
});

export const customerProfileSchema = z.strictObject({
  customer_type: z.enum(CUSTOMER_TYPES),
  date_of_birth: isoDate,
  kyc_passed: z.boolean(),
  declared: z.strictObject({
    monthly_income: rupees.nullable(),
    annual_turnover: rupees.nullable(),
  }),
});

// ---- Fetch payloads, one schema per source -------------------------------

export const bureauPayload = z.strictObject({
  score: z.number().int().min(300).max(900).nullable(),
  wilful_defaulter: z.boolean(),
  fraud_flag: z.boolean(),
  sanctions_match: z.boolean(),
  dpd30_last_12m: z.number().int().nonnegative(),
  dpd90_last_36m: z.boolean(),
  writeoff_or_settlement: z.boolean(),
  enquiries_last_6m: z.number().int().nonnegative(),
  card_balance: rupees,
  card_limit: rupees,
  active_emis: z.array(z.strictObject({ lender_type: z.string(), emi: rupees })),
});

export const commercialBureauPayload = z.strictObject({
  cmr_rank: z.number().int().min(1).max(10).nullable(),
  undisclosed_charges: z.boolean(),
});

export const aaStatementsPayload = z.strictObject({
  months: z
    .array(
      z.strictObject({
        month: yearMonth,
        credits: rupees,
        debits: rupees,
        salary_credit: rupees.nullable(),
        emi_debits: rupees,
        closing_balance: z.number().int(),
        bounces: z.number().int().nonnegative(),
      }),
    )
    .min(1),
});

export const epfoSalaryPayload = z.strictObject({
  employer: z.string(),
  monthly_net_salary: rupees,
});

export const itrPayload = z.strictObject({
  assessment_year: z.string(),
  total_income: rupees,
  business_turnover: rupees.nullable(),
  profit_after_tax: z.number().int().nullable(),
  depreciation: rupees.nullable(),
  interest_paid: rupees.nullable(),
});

export const gstPayload = z.strictObject({
  periods: z
    .array(z.strictObject({ month: yearMonth, taxable_value: rupees, filed_on_time: z.boolean() }))
    .min(1),
  top3_buyer_share: z.number().min(0).max(1),
});

export const landRecordsPayload = z.strictObject({
  property_value: rupees,
  encumbrance_free: z.boolean(),
  owner_matches: z.boolean(),
});

export const udyamPayload = z.strictObject({
  udyam_number: z.string(),
  category: z.enum(["micro", "small", "medium"]),
  activity: z.string(),
});

export const bankInternalPayload = z.strictObject({
  fd_amount: rupees,
  fd_maturity_date: isoDate,
});

export const payloadSchemas = {
  bureau: bureauPayload,
  commercial_bureau: commercialBureauPayload,
  aa_statements: aaStatementsPayload,
  epfo_salary: epfoSalaryPayload,
  itr: itrPayload,
  gst: gstPayload,
  land_records: landRecordsPayload,
  udyam: udyamPayload,
  bank_internal: bankInternalPayload,
} satisfies Record<Source, z.ZodType>;

export type Payloads = { [S in Source]: z.infer<(typeof payloadSchemas)[S]> };

export const fetchSchema = z.strictObject({
  id: z.string().min(1),
  source: z.enum(SOURCES),
  fetched_at: isoDateTime,
  payload: z.unknown(),
});

export type CollateralInput = z.infer<typeof collateralSchema>;
export type NeedLineDraft = z.infer<typeof needLineDraftSchema>;
export type LockedNeedLine = z.infer<typeof lockedNeedLineSchema>;
export type CustomerProfile = z.infer<typeof customerProfileSchema>;
export type FetchInput = z.infer<typeof fetchSchema>;

export const evaluateCaseInputSchema = z.strictObject({
  needLine: lockedNeedLineSchema,
  customerProfile: customerProfileSchema,
  fetches: z.array(fetchSchema),
  policy: z.unknown(),
  asOf: isoDateTime,
});

export type EvaluateCaseInput = {
  needLine: LockedNeedLine;
  customerProfile: CustomerProfile;
  fetches: FetchInput[];
  policy: unknown;
  /** Decision time; every window and age is measured from here (eng review D17). */
  asOf: string;
};

// ---- Outputs --------------------------------------------------------------

export type RuleRef = { rule_id: ThresholdId | string; rule_version: number };

export type InsightLabel = "verified" | "declared" | "conflicting" | "not_assessed";

export type Insight = {
  key: string;
  title: string;
  value: number | string | boolean | null;
  unit: "rupees" | "ratio" | "months" | "count" | "score" | "text" | "flag";
  label: InsightLabel;
  sources: Source[];
  fetch_ids: string[];
  /** Date the underlying data is as of (latest month or fetch date). */
  data_as_of: string | null;
  /** Set when a threshold flags this insight. */
  flag: string | null;
  rule: RuleRef | null;
  detail: string | null;
};

export type InsightSheet = {
  as_of: string;
  policy_version: string;
  customer_type: CustomerProfile["customer_type"];
  insights: Insight[];
  fetch_ids: string[];
};

export type GateNo = 1 | 2 | 3 | 4 | 5;

export type GateStatus = "pass" | "flag" | "refer" | "fail" | "need_data" | "not_reached";

export type GateReason = {
  code: string;
  message: string;
  rule: RuleRef | null;
};

export type GateResult = {
  gate: GateNo;
  name: string;
  status: GateStatus;
  reasons: GateReason[];
};

export type Limits = {
  foir: number | null;
  dscr: number | null;
  collateral: number | null;
  product_cap: number;
  requested: number;
  /** The lowest of the applicable limits, floored to ₹1,000. */
  eligible: number;
  binding: "foir" | "dscr" | "collateral" | "product_cap" | "requested";
};

export type ProductEvaluation = {
  product_id: ProductId;
  product_name: string;
  gates: GateResult[];
  /** Overall status for this product. */
  status: "eligible" | "refer" | "declined" | "need_data";
  limits: Limits | null;
  amount: number | null;
  tenure_months: number | null;
  rate_annual: number;
  emi: number | null;
  total_cost: number | null;
  fit: number | null;
  rank: number | null;
  tags: string[];
  conditions: string[];
};

export type Outcome = "offer" | "refer" | "need_more_data" | "decline";

export type Decision = {
  need_line_id: string;
  as_of: string;
  policy_version: string;
  outcome: Outcome;
  offered: {
    product_id: ProductId;
    amount: number;
    tenure_months: number;
    emi: number | null;
    total_cost: number;
  } | null;
  products: ProductEvaluation[];
  missing_sources: Source[];
  /** Plain-language reasons for the outcome. */
  reasons: GateReason[];
  alternatives: string[];
  tags: string[];
};
