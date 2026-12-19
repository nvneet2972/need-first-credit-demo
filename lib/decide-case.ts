/**
 * What the Step 6 screen shows for one need line, read from the stored
 * baseline decision and the records it points at (consents, fetches, the
 * insight sheet). Nothing here is recomputed for display.
 */
import type { Decision, InsightSheet, Policy, ProductId, Source } from "@/engine";

export type ChainConsent = {
  source: Source;
  label: string;
  /** The consent the fetch was made under; null for the bank's own records. */
  consentId: string | null;
  grantedAt: string | null;
  fetchId: string;
  fetchedAt: string;
};

export type DecideCase = {
  caseId: string;
  title: string;
  proves: string | null;
  verbatim: string | null;
  needLineId: string;
  lineNo: number;
  lineCount: number;
  needLine: {
    purpose: string;
    amount: number;
    tenure_months: number | null;
    asset_price: number | null;
    own_contribution: number | null;
    named_product: string | null;
    named_product_id: string | null;
  };
  /** The policy the baseline decision was made under. */
  policy: Policy;
  needVersion: number;
  lockedAt: string;
  kycAt: string | null;
  consents: ChainConsent[];
  candidates: ProductId[];
  excluded: { product_id: ProductId; product_name: string; reason: string }[];
  decisionId: string;
  asOf: string;
  insightSheet: InsightSheet;
  decision: Decision;
};

/** A saved what-if re-run, shown against the baseline decision it re-ran. */
export type WhatIfDiff = {
  decisionId: string;
  policyVersion: string;
  createdAt: string;
  changed: { id: string; label: string; from: number; to: number; version: number }[];
  outcome: { before: string; after: string };
  rows: { product: string; before: string; after: string; note: string | null }[];
};
