/**
 * Six synthetic personas, each proving one SOP rule. All data is fictional.
 * Every date is generated relative to the demo session's start, so windows,
 * ages and FD maturities never drift between a test run and a meeting (D17).
 */
import type { CustomerProfile, FetchInput, NeedLineDraft, Payloads, Source } from "@/engine";

export const PERSONA_IDS = ["p1_salaried_car", "p2_salaried_home", "p3_professional_lap", "p4_trader_wc", "p5_maker_machine", "p6_fd_defaulter"] as const;
export type PersonaId = (typeof PERSONA_IDS)[number];

export function isPersonaId(x: string): x is PersonaId {
  return (PERSONA_IDS as readonly string[]).includes(x);
}

export type Persona = {
  id: PersonaId;
  title: string;
  /** The customer's words, verbatim. */
  says: string;
  proves: string;
  profile: CustomerProfile;
  needLine: NeedLineDraft;
  fetches: FetchInput[];
};

// ---- date helpers (relative to session start) ------------------------------

function shiftMonths(iso: string, k: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + k;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, "0")}`;
}

/** The 12 months before the session's month, oldest first. */
function last12(sessionStart: string): string[] {
  return Array.from({ length: 12 }, (_, i) => shiftMonths(sessionStart, i - 12));
}

function yearsAgo(sessionStart: string, years: number, extraDays = 40): string {
  const d = new Date(sessionStart);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCDate(d.getUTCDate() - extraDays);
  return d.toISOString().slice(0, 10);
}

function monthsAhead(sessionStart: string, months: number): string {
  const d = new Date(sessionStart);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

function fetchOf<S extends Source>(persona: PersonaId, source: S, at: string, payload: Payloads[S]): FetchInput {
  return { id: `${persona}-${source}`, source, fetched_at: at, payload };
}

type Month = Payloads["aa_statements"]["months"][number];
const months = (start: string, f: (month: string, i: number) => Omit<Month, "month">): Month[] =>
  last12(start).map((month, i) => ({ month, ...f(month, i) }));

const cleanBureau = (over: Partial<Payloads["bureau"]>): Payloads["bureau"] => ({
  score: 760,
  wilful_defaulter: false,
  fraud_flag: false,
  sanctions_match: false,
  dpd30_last_12m: 0,
  dpd90_last_36m: false,
  writeoff_or_settlement: false,
  enquiries_last_6m: 1,
  card_balance: 20_000,
  card_limit: 200_000,
  active_emis: [],
  ...over,
});

// ---- personas ----------------------------------------------------------------

export function buildPersonas(sessionStart: string): Record<PersonaId, Persona> {
  const at = sessionStart;
  const ay = `${Number(sessionStart.slice(0, 4)) - 1}-${sessionStart.slice(2, 4)}`;

  const p1: Persona = {
    id: "p1_salaried_car",
    title: "Salaried employee buying a car",
    says: "I need a personal loan of about 6 lakh to buy a car, want to pay it off in 5 years.",
    proves: "Product-first redirect; the lower of declared and verified income; a foundation flag explained, never pushed",
    profile: {
      customer_type: "salaried",
      date_of_birth: yearsAgo(sessionStart, 34),
      kyc_passed: true,
      declared: { monthly_income: 90_000, annual_turnover: null },
    },
    needLine: {
      id: "p1-nl1",
      need_type: "borrow",
      purpose: "car_purchase",
      named_product: "personal loan",
      named_product_id: "personal_loan",
      amount: 600_000,
      tenure_months: 60,
      asset_price: 800_000,
      own_contribution: 200_000,
      collateral: null,
    },
    fetches: [
      fetchOf("p1_salaried_car", "bureau", at, cleanBureau({ score: 761, active_emis: [{ lender_type: "home improvement loan", emi: 18_000 }] })),
      fetchOf("p1_salaried_car", "aa_statements", at, {
        months: months(sessionStart, () => ({
          credits: 82_400,
          debits: 70_000,
          salary_credit: 82_400,
          emi_debits: 18_000,
          closing_balance: 140_000,
          bounces: 0,
        })),
      }),
      fetchOf("p1_salaried_car", "epfo_salary", at, { employer: "Fictional Systems Pvt Ltd", monthly_net_salary: 82_400 }),
    ],
  };

  const p2: Persona = {
    id: "p2_salaried_home",
    title: "Salaried couple buying a flat",
    says: "We want to buy a flat for 50 lakh, we have 12 lakh saved.",
    proves: "FOIR cap of 40% below ₹50k a month; LTV bands; the lowest of four limits",
    profile: {
      customer_type: "salaried",
      date_of_birth: yearsAgo(sessionStart, 29),
      kyc_passed: true,
      declared: { monthly_income: 45_000, annual_turnover: null },
    },
    needLine: {
      id: "p2-nl1",
      need_type: "borrow",
      purpose: "home_purchase",
      named_product: "home loan",
      named_product_id: "home_loan",
      amount: 3_800_000,
      tenure_months: null,
      asset_price: 5_000_000,
      own_contribution: 1_200_000,
      collateral: null,
    },
    fetches: [
      fetchOf("p2_salaried_home", "bureau", at, cleanBureau({ score: 742, card_balance: 15_000, card_limit: 100_000 })),
      fetchOf("p2_salaried_home", "aa_statements", at, {
        months: months(sessionStart, () => ({
          credits: 45_000,
          debits: 32_000,
          salary_credit: 45_000,
          emi_debits: 0,
          closing_balance: 1_200_000,
          bounces: 0,
        })),
      }),
      fetchOf("p2_salaried_home", "epfo_salary", at, { employer: "Fictional Retail Ltd", monthly_net_salary: 45_000 }),
      fetchOf("p2_salaried_home", "land_records", at, { property_value: 5_000_000, encumbrance_free: true, owner_matches: true }),
    ],
  };

  const p3: Persona = {
    id: "p3_professional_lap",
    title: "Self-employed doctor expanding a clinic",
    says: "I need 15 lakh against my office property to expand my clinic.",
    proves: "Declared vs ITR income conflict; conflicts are never averaged",
    profile: {
      customer_type: "self_employed",
      date_of_birth: yearsAgo(sessionStart, 41),
      kyc_passed: true,
      declared: { monthly_income: 150_000, annual_turnover: null },
    },
    needLine: {
      id: "p3-nl1",
      need_type: "borrow",
      purpose: "business_expansion",
      named_product: "loan against my office property",
      named_product_id: "lap",
      amount: 1_500_000,
      tenure_months: null,
      asset_price: null,
      own_contribution: null,
      collateral: { type: "property", value: 6_000_000, stock: null, debtors_under_90d: null },
    },
    fetches: [
      fetchOf("p3_professional_lap", "bureau", at, cleanBureau({ score: 728, active_emis: [{ lender_type: "car loan", emi: 20_000 }] })),
      fetchOf("p3_professional_lap", "aa_statements", at, {
        months: months(sessionStart, (_, i) => ({
          credits: 100_000 + (i % 3) * 10_000,
          debits: 85_000,
          salary_credit: null,
          emi_debits: 20_000,
          closing_balance: 300_000,
          bounces: 0,
        })),
      }),
      fetchOf("p3_professional_lap", "itr", at, {
        assessment_year: ay,
        total_income: 1_140_000,
        business_turnover: null,
        profit_after_tax: null,
        depreciation: null,
        interest_paid: null,
      }),
      fetchOf("p3_professional_lap", "land_records", at, { property_value: 6_000_000, encumbrance_free: true, owner_matches: true }),
    ],
  };

  const p4: Persona = {
    id: "p4_trader_wc",
    title: "Trader needing working capital",
    says: "I need working capital, my stock is always stuck.",
    proves: "Three-way turnover check (GST vs ITR vs bank credits); a gap above 20% is referred",
    profile: {
      customer_type: "proprietor",
      date_of_birth: yearsAgo(sessionStart, 46),
      kyc_passed: true,
      declared: { monthly_income: null, annual_turnover: 24_000_000 },
    },
    needLine: {
      id: "p4-nl1",
      need_type: "borrow",
      purpose: "working_capital",
      named_product: "working capital",
      named_product_id: null,
      amount: 3_000_000,
      tenure_months: null,
      asset_price: null,
      own_contribution: null,
      collateral: { type: "stock_debtors", value: null, stock: 6_000_000, debtors_under_90d: 4_000_000 },
    },
    fetches: [
      fetchOf("p4_trader_wc", "bureau", at, cleanBureau({ score: 735 })),
      fetchOf("p4_trader_wc", "commercial_bureau", at, { cmr_rank: 4, undisclosed_charges: false }),
      fetchOf("p4_trader_wc", "aa_statements", at, {
        months: months(sessionStart, () => ({
          credits: 1_750_000,
          debits: 1_700_000,
          salary_credit: null,
          emi_debits: 0,
          closing_balance: 800_000,
          bounces: 0,
        })),
      }),
      fetchOf("p4_trader_wc", "itr", at, {
        assessment_year: ay,
        total_income: 1_800_000,
        business_turnover: 17_500_000,
        profit_after_tax: 1_500_000,
        depreciation: 200_000,
        interest_paid: 300_000,
      }),
      fetchOf("p4_trader_wc", "gst", at, {
        periods: last12(sessionStart).map((month, i) => ({ month, taxable_value: 2_000_000, filed_on_time: i !== 4 })),
        top3_buyer_share: 0.45,
      }),
    ],
  };

  const p5: Persona = {
    id: "p5_maker_machine",
    title: "Manufacturer with no credit history buying a machine",
    says: "I want to buy a new machine worth 18 lakh.",
    proves: "No history is not bad history; bank-statement and GST data instead; DSCR",
    profile: {
      customer_type: "proprietor",
      date_of_birth: yearsAgo(sessionStart, 31),
      kyc_passed: true,
      declared: { monthly_income: null, annual_turnover: 6_000_000 },
    },
    needLine: {
      id: "p5-nl1",
      need_type: "borrow",
      purpose: "machinery_purchase",
      named_product: "loan for a machine",
      named_product_id: null,
      amount: 1_800_000,
      tenure_months: null,
      asset_price: 1_800_000,
      own_contribution: null,
      collateral: null,
    },
    fetches: [
      fetchOf("p5_maker_machine", "bureau", at, cleanBureau({ score: null, card_balance: 0, card_limit: 0, enquiries_last_6m: 0 })),
      fetchOf("p5_maker_machine", "aa_statements", at, {
        months: months(sessionStart, () => ({
          credits: 480_000,
          debits: 440_000,
          salary_credit: null,
          emi_debits: 0,
          closing_balance: 250_000,
          bounces: 0,
        })),
      }),
      fetchOf("p5_maker_machine", "itr", at, {
        assessment_year: ay,
        total_income: 400_000,
        business_turnover: 5_800_000,
        profit_after_tax: 400_000,
        depreciation: 90_000,
        interest_paid: 0,
      }),
      fetchOf("p5_maker_machine", "gst", at, {
        periods: last12(sessionStart).map((month) => ({ month, taxable_value: 500_000, filed_on_time: true })),
        top3_buyer_share: 0.35,
      }),
      fetchOf("p5_maker_machine", "udyam", at, { udyam_number: "UDYAM-XX-00-0000000", category: "micro", activity: "Manufacturing (fictional)" }),
    ],
  };

  const p6: Persona = {
    id: "p6_fd_defaulter",
    title: "Salaried customer with an FD and a wilful-defaulter flag",
    says: "I need 3 lakh for a few months.",
    proves: "Hard stop at gate 1 from the bureau pull every Borrow need gets; plain-language decline",
    profile: {
      customer_type: "salaried",
      date_of_birth: yearsAgo(sessionStart, 38),
      kyc_passed: true,
      declared: { monthly_income: 60_000, annual_turnover: null },
    },
    needLine: {
      id: "p6-nl1",
      need_type: "borrow",
      purpose: "short_term_personal",
      named_product: null,
      named_product_id: null,
      amount: 300_000,
      tenure_months: 6,
      asset_price: null,
      own_contribution: null,
      collateral: { type: "fd", value: 500_000, stock: null, debtors_under_90d: null },
    },
    fetches: [
      fetchOf("p6_fd_defaulter", "bureau", at, cleanBureau({ score: 690, wilful_defaulter: true })),
      fetchOf("p6_fd_defaulter", "aa_statements", at, {
        months: months(sessionStart, () => ({
          credits: 60_000,
          debits: 52_000,
          salary_credit: 60_000,
          emi_debits: 0,
          closing_balance: 90_000,
          bounces: 0,
        })),
      }),
      fetchOf("p6_fd_defaulter", "epfo_salary", at, { employer: "Fictional Logistics Ltd", monthly_net_salary: 60_000 }),
      fetchOf("p6_fd_defaulter", "bank_internal", at, { fd_amount: 500_000, fd_maturity_date: monthsAhead(sessionStart, 10) }),
    ],
  };

  return { p1_salaried_car: p1, p2_salaried_home: p2, p3_professional_lap: p3, p4_trader_wc: p4, p5_maker_machine: p5, p6_fd_defaulter: p6 };
}
