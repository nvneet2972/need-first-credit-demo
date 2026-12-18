/**
 * The only place money is rounded (eng review D11).
 * Amounts are integer rupees. EMIs round up to the rupee; eligibility limits
 * round down to the nearest ₹1,000.
 */

const EPS = 1e-6;

/** Present-value annuity factor for a monthly-reducing loan. */
export function annuityFactor(rateAnnual: number, months: number): number {
  const r = rateAnnual / 12;
  return (1 - (1 + r) ** -months) / r;
}

export function floorTo1000(x: number): number {
  if (x <= 0) return 0;
  return Math.floor(x / 1000 + EPS) * 1000;
}

/** EMI for an amount, rounded up to the next rupee. */
export function emiFor(amount: number, rateAnnual: number, months: number): number {
  return Math.ceil(amount / annuityFactor(rateAnnual, months) - EPS);
}

/** Largest loan an EMI budget supports, floored to ₹1,000. */
export function loanFromEmi(emiMax: number, rateAnnual: number, months: number): number {
  if (emiMax <= 0) return 0;
  return floorTo1000(emiMax * annuityFactor(rateAnnual, months));
}

export function processingFee(amount: number, feePct: number): number {
  return Math.round(amount * feePct);
}

/**
 * Total cost to the customer (eng review C5): EMI × tenure + processing fee.
 * Revolving limits: one year's interest on the full limit + fee.
 */
export function totalCost(args: {
  amount: number;
  rateAnnual: number;
  tenureMonths: number;
  emi: number | null;
  feePct: number;
  revolving: boolean;
}): number {
  const fee = processingFee(args.amount, args.feePct);
  if (args.revolving || args.emi === null) return Math.round(args.amount * args.rateAnnual) + fee;
  return args.emi * args.tenureMonths + fee;
}

/** Ratio kept to 4 decimal places for traces (avoids float noise in diffs). */
export function ratio(x: number): number {
  return Math.round(x * 10000) / 10000;
}
