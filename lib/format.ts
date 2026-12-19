import type { Decision, Insight, ProductEvaluation } from "@/engine";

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

const istClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
const istDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });

/** 14:05 IST from any ISO time. */
export function istTime(iso: string | null | undefined): string {
  return iso ? istClock.format(new Date(iso)) : "—";
}

/** 19 Dec 2026 from any ISO time. */
export function istDate(iso: string | null | undefined): string {
  return iso ? istDay.format(new Date(iso)) : "—";
}

/** Catalog product names, as in policy v1 (shared by server and client components). */
export const PRODUCT_NAMES: Record<string, string> = {
  home_loan: "Home loan",
  lap: "Loan against property",
  personal_loan: "Personal loan",
  car_loan: "Car loan",
  lafd: "Loan against FD",
  business_od: "Business overdraft",
  cash_credit: "Cash credit",
  term_loan_machinery: "Term loan (machinery)",
};


/** An insight's value as the screens show it. */
export function insightValue(i: Insight): string {
  if (i.value === null) return i.unit === "score" ? "no history" : "—";
  switch (i.unit) {
    case "rupees":
      return rupees(i.value as number);
    case "ratio":
      return pct(i.value as number, 1);
    case "months":
      return `${i.value} months`;
    case "flag":
      return i.value ? "yes" : "no";
    default:
      return String(i.value);
  }
}
