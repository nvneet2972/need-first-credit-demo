/**
 * The one owner of product, purpose and customer-type identifiers (eng review D8).
 * Product parameters (rates, limits, sources) live in the versioned policy JSON,
 * not here; this file only fixes the identifiers they must use.
 */
export const PRODUCT_IDS = [
  "home_loan",
  "lap",
  "personal_loan",
  "car_loan",
  "lafd",
  "business_od",
  "cash_credit",
  "term_loan_machinery",
] as const;

export type ProductId = (typeof PRODUCT_IDS)[number];

export const PURPOSES = [
  "home_purchase",
  "car_purchase",
  "machinery_purchase",
  "working_capital",
  "business_expansion",
  "personal_expense",
  "short_term_personal",
] as const;

export type Purpose = (typeof PURPOSES)[number];

export const CUSTOMER_TYPES = ["salaried", "self_employed", "proprietor"] as const;

export type CustomerType = (typeof CUSTOMER_TYPES)[number];

export const COLLATERAL_TYPES = ["property", "vehicle", "fd", "stock_debtors", "machinery"] as const;

export type CollateralType = (typeof COLLATERAL_TYPES)[number];
