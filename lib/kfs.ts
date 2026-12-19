/**
 * A simplified Key Fact Statement (SOP §9), built only from the stored
 * decision's product evaluation and the stored policy it was made under:
 * nothing about eligibility is recomputed. The product consent stores these
 * facts and their hash, so a "Yes" binds to exactly what the customer saw.
 *
 * Every rate and fee is a demo value from policy v1, not any bank's pricing.
 */
import type { ProductEvaluation, ProductId, ProductSpec } from "@/engine";

export type KeyFacts = {
  kfs_version: 1;
  decision_id: string;
  policy_version: string;
  product_id: ProductId;
  product_name: string;
  secured: boolean;
  revolving: boolean;
  /** Sanctioned amount (loans) or limit (revolving), whole rupees. */
  amount: number;
  /** Fixed annual rate, as a fraction. */
  rate_annual: number;
  tenure_months: number;
  /** Equal monthly instalments; null for a revolving limit. */
  emi: number | null;
  instalments: number | null;
  processing_fee: number;
  /** What reaches the customer after the fee is taken. */
  net_disbursed: number;
  /** Loans: all interest over the tenure. Revolving: one year's interest on the full limit. */
  total_interest: number;
  /** Loans: every instalment plus the fee. Revolving: limit + one year's interest + fee. */
  total_payable: number;
  /** Annual percentage rate including the processing fee, as a fraction (4 dp). */
  apr: number;
  part_prepayment: boolean;
};

/** Present value of 1 a month for n months at monthly rate r. */
function annuity(r: number, n: number) {
  return r === 0 ? n : (1 - (1 + r) ** -n) / r;
}

/** The monthly rate at which the instalments repay what was actually received. */
function aprFor(net: number, emi: number, n: number): number {
  let lo = 0;
  let hi = 1; // 100% a month: far above any real rate
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (emi * annuity(mid, n) > net) lo = mid;
    else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * 12 * 10000) / 10000;
}

export function keyFacts(args: {
  decisionId: string;
  policyVersion: string;
  evaluation: ProductEvaluation;
  spec: ProductSpec;
}): KeyFacts {
  const { evaluation: ev, spec } = args;
  const amount = ev.amount;
  if (amount === null || ev.tenure_months === null) {
    throw new Error(`INPUT: ${ev.product_name} has no sized amount, so it has no Key Fact Statement`);
  }
  const fee = Math.round(amount * spec.processing_fee_pct);
  const base = {
    kfs_version: 1 as const,
    decision_id: args.decisionId,
    policy_version: args.policyVersion,
    product_id: ev.product_id,
    product_name: ev.product_name,
    secured: spec.secured,
    revolving: spec.revolving,
    amount,
    rate_annual: ev.rate_annual,
    tenure_months: ev.tenure_months,
    processing_fee: fee,
    net_disbursed: amount - fee,
    part_prepayment: spec.part_prepayment,
  };
  if (spec.revolving || ev.emi === null) {
    const interest = Math.round(amount * ev.rate_annual);
    return {
      ...base,
      emi: null,
      instalments: null,
      total_interest: interest,
      total_payable: amount + interest + fee,
      apr: Math.round((ev.rate_annual + fee / amount) * 10000) / 10000,
    };
  }
  const n = ev.tenure_months;
  return {
    ...base,
    emi: ev.emi,
    instalments: n,
    total_interest: ev.emi * n - amount,
    total_payable: ev.emi * n + fee,
    apr: aprFor(amount - fee, ev.emi, n),
  };
}
