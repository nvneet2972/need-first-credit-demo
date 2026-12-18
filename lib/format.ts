import type { Decision, ProductEvaluation } from "@/engine";

const inr = new Intl.NumberFormat("en-IN");

/** ₹6,00,000 */
export function rupees(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return `₹${inr.format(n)}`;
}

/** ₹6.0L, ₹2.40Cr: for dense tables. */
export function short(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n >= 1_00_00_000) return `₹${(n / 1_00_00_000).toFixed(2)}Cr`;
  if (n >= 1_00_000) return `₹${(n / 1_00_000).toFixed(n % 1_00_000 === 0 ? 1 : 2)}L`;
  return rupees(n);
}

export function pct(x: number | null | undefined, digits = 0): string {
  if (x === null || x === undefined) return "—";
  return `${(x * 100).toFixed(digits)}%`;
}

/** 11:02 from an ISO time with an IST offset. */
export function hhmm(iso: string | null | undefined): string {
  if (!iso) return "—";
  return iso.slice(11, 16);
}

export function humanize(id: string): string {
  return id.replace(/_/g, " ");
}

export const OUTCOME_LABEL: Record<Decision["outcome"], string> = {
  offer: "Offer (in-principle)",
  refer: "Refer to credit officer",
  need_more_data: "Need more data",
  decline: "Decline",
};

export function productStatusLine(p: ProductEvaluation, offeredId: string | null): string {
  switch (p.status) {
    case "eligible":
      return p.product_id === offeredId ? `Offer ${short(p.amount)}` : `Eligible ${short(p.amount)} (rank ${p.rank})`;
    case "refer":
      return "Refer";
    case "declined":
      return "Decline";
    case "need_data":
      return "Need more data";
  }
}
