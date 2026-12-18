import { th, thRef, type Policy } from "../policy";
import type { Source } from "../sources";
import {
  payloadSchemas,
  type CustomerProfile,
  type FetchInput,
  type Insight,
  type InsightSheet,
  type LockedNeedLine,
  type Payloads,
} from "../types";
import { ageOn, daysBetween, monthOf } from "./dates";
import { ratio } from "./money";

/** A usable fetch for one source: latest at or before asOf, payload validated. */
export type UsableFetch<S extends Source> = {
  id: string;
  fetched_at: string;
  stale: boolean;
  payload: Payloads[S];
};

export type FetchIndex = { [S in Source]?: UsableFetch<S> };

/** Pick the latest fetch per source at or before asOf; mark stale ones. */
export function indexFetches(fetches: FetchInput[], policy: Policy, asOf: string): FetchIndex {
  const maxAge = th(policy, "T-FETCH-MAX-AGE-DAYS");
  const index: FetchIndex = {};
  const sorted = [...fetches].sort((a, b) => Date.parse(a.fetched_at) - Date.parse(b.fetched_at));
  for (const f of sorted) {
    if (Date.parse(f.fetched_at) > Date.parse(asOf)) continue; // not yet fetched at asOf
    const payload = payloadSchemas[f.source].parse(f.payload);
    const stale = daysBetween(f.fetched_at, asOf) > maxAge;
    (index as Record<Source, UsableFetch<Source>>)[f.source] = {
      id: f.id,
      fetched_at: f.fetched_at,
      stale,
      payload: payload as Payloads[Source],
    };
  }
  return index;
}

/** A fresh (non-stale) fetch, or undefined. */
export function fresh<S extends Source>(idx: FetchIndex, s: S): UsableFetch<S> | undefined {
  const f = idx[s] as UsableFetch<S> | undefined;
  return f && !f.stale ? f : undefined;
}

/** Numbers the gates use, derived alongside the insight sheet. */
export type Derived = {
  age: number;
  declaredIncome: number | null;
  verifiedIncome: number | null;
  /** The lower of declared and verified (SOP §7a). */
  incomeUsed: number | null;
  incomeConflict: boolean;
  existingEmis: number;
  unstableIncome: boolean;
  score: number | null;
  delinquencyRefer: boolean;
  avgMonthlyCredits12: number | null;
  turnoverGap: number | null;
  turnoverConflict: boolean;
  /** PAT + depreciation + interest, a year (DSCR numerator). */
  cashAccrual: number | null;
  /** Interest paid a year on existing business debt (part of DSCR denominator). */
  existingInterestAnnual: number;
  bufferMonths: number | null;
  bufferGap: boolean;
  cardUtil: number | null;
  cardUtilHigh: boolean;
  undisclosedCharges: boolean;
  propertyValueVerified: number | null;
  fdAmount: number | null;
  fdMaturity: string | null;
};

const avg = (xs: number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);

/** AA months strictly before the asOf month, newest first. */
function windowMonths(idx: FetchIndex, asOf: string, n: number) {
  const aa = fresh(idx, "aa_statements");
  if (!aa) return [];
  const cutoff = monthOf(asOf);
  return aa.payload.months
    .filter((m) => m.month < cutoff)
    .sort((a, b) => (a.month < b.month ? 1 : -1))
    .slice(0, n);
}

function insight(i: Partial<Insight> & Pick<Insight, "key" | "title" | "value" | "unit" | "label">): Insight {
  return {
    sources: [],
    fetch_ids: [],
    data_as_of: null,
    flag: null,
    rule: null,
    detail: null,
    ...i,
  };
}

export function computeInsights(args: {
  needLine: LockedNeedLine;
  profile: CustomerProfile;
  idx: FetchIndex;
  policy: Policy;
  asOf: string;
}): { sheet: InsightSheet; derived: Derived } {
  const { profile, idx, policy, asOf, needLine } = args;
  const out: Insight[] = [];
  const bureau = fresh(idx, "bureau");
  const aa = fresh(idx, "aa_statements");
  const itr = fresh(idx, "itr");
  const gst = fresh(idx, "gst");
  const epfo = fresh(idx, "epfo_salary");
  const land = fresh(idx, "land_records");
  const internal = fresh(idx, "bank_internal");
  const cb = fresh(idx, "commercial_bureau");
  const m6 = windowMonths(idx, asOf, 6);
  const m12 = windowMonths(idx, asOf, 12);
  const aaAsOf = m12[0] ? `${m12[0].month}` : null;

  // --- Age
  const age = ageOn(profile.date_of_birth, asOf);
  out.push(insight({ key: "age", title: "Age", value: age, unit: "count", label: "verified", detail: "From KYC date of birth" }));

  // --- Verified monthly income (SOP §7a)
  let verifiedIncome: number | null = null;
  const incomeSources: Source[] = [];
  const incomeFetches: string[] = [];
  if (profile.customer_type === "salaried") {
    const sal = m6.map((m) => m.salary_credit).filter((x): x is number => x !== null);
    const a = avg(sal);
    if (a !== null && aa) {
      verifiedIncome = Math.round(a);
      incomeSources.push("aa_statements");
      incomeFetches.push(aa.id);
    } else if (epfo) {
      verifiedIncome = epfo.payload.monthly_net_salary;
    }
    if (epfo) {
      incomeSources.push("epfo_salary");
      incomeFetches.push(epfo.id);
    }
  } else if (itr) {
    verifiedIncome = Math.round(itr.payload.total_income / 12);
    incomeSources.push("itr");
    incomeFetches.push(itr.id);
  }
  const declaredIncome = profile.declared.monthly_income;
  let incomeConflict = false;
  let incomeUsed: number | null = verifiedIncome ?? declaredIncome;
  if (declaredIncome !== null && verifiedIncome !== null) {
    const gap = Math.abs(declaredIncome - verifiedIncome) / Math.max(declaredIncome, verifiedIncome);
    incomeConflict = gap > th(policy, "T-INC-CONFLICT");
    incomeUsed = Math.min(declaredIncome, verifiedIncome);
    out.push(
      insight({
        key: "monthly_income",
        title: "Monthly income used",
        value: incomeUsed,
        unit: "rupees",
        label: incomeConflict ? "conflicting" : "verified",
        sources: incomeSources,
        fetch_ids: incomeFetches,
        data_as_of: aaAsOf ?? itr?.payload.assessment_year ?? null,
        // Below the conflict threshold the lower figure is used and the gap is still shown (SOP §7a)
        flag: incomeConflict ? "income_conflict" : declaredIncome !== verifiedIncome ? "income_lower_used" : null,
        rule: thRef(policy, "T-INC-CONFLICT"),
        detail: `Declared ₹${declaredIncome.toLocaleString("en-IN")} vs verified ₹${verifiedIncome.toLocaleString(
          "en-IN",
        )} (gap ${(gap * 100).toFixed(1)}%). The lower figure is used; conflicts are never averaged.`,
      }),
    );
  } else {
    out.push(
      insight({
        key: "monthly_income",
        title: "Monthly income used",
        value: incomeUsed,
        unit: "rupees",
        label: verifiedIncome !== null ? "verified" : declaredIncome !== null ? "declared" : "not_assessed",
        sources: incomeSources,
        fetch_ids: incomeFetches,
      }),
    );
  }

  // --- Existing obligations: bureau EMIs vs recurring EMI debits, the higher
  const bureauEmis = bureau ? bureau.payload.active_emis.reduce((s, e) => s + e.emi, 0) : 0;
  const stmtEmis = Math.round(avg(m6.map((m) => m.emi_debits)) ?? 0);
  const existingEmis = Math.max(bureauEmis, stmtEmis);
  out.push(
    insight({
      key: "existing_emis",
      title: "Existing EMIs a month",
      value: existingEmis,
      unit: "rupees",
      label: bureau || aa ? "verified" : "not_assessed",
      sources: [...(bureau ? (["bureau"] as const) : []), ...(aa ? (["aa_statements"] as const) : [])],
      fetch_ids: [bureau?.id, aa?.id].filter((x): x is string => !!x),
      detail: `Bureau ₹${bureauEmis.toLocaleString("en-IN")}, statements ₹${stmtEmis.toLocaleString("en-IN")}; the higher is used`,
    }),
  );

  // --- Income stability (CV of monthly credits over 12 months)
  let unstableIncome = false;
  const credits12 = m12.map((m) => m.credits);
  const meanCredits = avg(credits12);
  if (meanCredits !== null && meanCredits > 0 && aa) {
    const sd = Math.sqrt(credits12.reduce((s, c) => s + (c - meanCredits) ** 2, 0) / credits12.length);
    const cv = ratio(sd / meanCredits);
    unstableIncome = cv > th(policy, "T-STABILITY-CV");
    out.push(
      insight({
        key: "income_stability_cv",
        title: "Income variation (12 months)",
        value: cv,
        unit: "ratio",
        label: "verified",
        sources: ["aa_statements"],
        fetch_ids: [aa.id],
        data_as_of: aaAsOf,
        flag: unstableIncome ? "unstable_income" : null,
        rule: thRef(policy, "T-STABILITY-CV"),
      }),
    );
  }

  // --- Credit score and conduct
  const score = bureau ? bureau.payload.score : null;
  let delinquencyRefer = false;
  let cardUtil: number | null = null;
  let cardUtilHigh = false;
  if (bureau) {
    const p = bureau.payload;
    const band =
      p.score === null
        ? "no history: bank-statement and GST data are used instead"
        : p.score >= th(policy, "T-SCORE-PRIME")
          ? "prime"
          : p.score >= th(policy, "T-SCORE-STANDARD")
            ? "standard"
            : p.score >= th(policy, "T-SCORE-REFER")
              ? "refer band"
              : "below refer band";
    out.push(
      insight({
        key: "credit_score",
        title: "Credit score",
        value: p.score,
        unit: "score",
        label: "verified",
        sources: ["bureau"],
        fetch_ids: [bureau.id],
        data_as_of: bureau.fetched_at.slice(0, 10),
        detail: band,
        rule: thRef(policy, "T-SCORE-REFER"),
      }),
    );
    delinquencyRefer = p.dpd90_last_36m || p.writeoff_or_settlement;
    out.push(
      insight({
        key: "delinquency",
        title: "Serious delinquency (90+ DPD in 36 months, write-off or settlement)",
        value: delinquencyRefer,
        unit: "flag",
        label: "verified",
        sources: ["bureau"],
        fetch_ids: [bureau.id],
        flag: delinquencyRefer ? "delinquency" : null,
        detail: `30+ DPD in the last 12 months: ${p.dpd30_last_12m}`,
      }),
    );
    out.push(
      insight({
        key: "enquiries_6m",
        title: "Hard enquiries (6 months)",
        value: p.enquiries_last_6m,
        unit: "count",
        label: "verified",
        sources: ["bureau"],
        fetch_ids: [bureau.id],
        flag: p.enquiries_last_6m > th(policy, "T-ENQUIRIES-6M") ? "credit_hunger" : null,
        rule: thRef(policy, "T-ENQUIRIES-6M"),
      }),
    );
    if (p.card_limit > 0) {
      cardUtil = ratio(p.card_balance / p.card_limit);
      cardUtilHigh = cardUtil > th(policy, "T-CARD-UTIL");
      out.push(
        insight({
          key: "card_utilisation",
          title: "Card utilisation",
          value: cardUtil,
          unit: "ratio",
          label: "verified",
          sources: ["bureau"],
          fetch_ids: [bureau.id],
          flag: cardUtilHigh ? "high_card_utilisation" : null,
          rule: thRef(policy, "T-CARD-UTIL"),
        }),
      );
    }
  }

  // --- Banking conduct, surplus, buffer
  let bufferMonths: number | null = null;
  let bufferGap = false;
  if (aa && m6.length > 0) {
    const bounces = m6.reduce((s, m) => s + m.bounces, 0);
    out.push(
      insight({
        key: "bounces_6m",
        title: "Cheque/ECS bounces (6 months)",
        value: bounces,
        unit: "count",
        label: "verified",
        sources: ["aa_statements"],
        fetch_ids: [aa.id],
        data_as_of: aaAsOf,
        flag: bounces >= th(policy, "T-BOUNCES-6M") ? "bounces" : null,
        rule: thRef(policy, "T-BOUNCES-6M"),
      }),
    );
    const avgCredits6 = avg(m6.map((m) => m.credits)) ?? 0;
    const avgDebits6 = avg(m6.map((m) => m.debits)) ?? 0;
    out.push(
      insight({
        key: "monthly_surplus",
        title: "Monthly surplus (6 months)",
        value: Math.round(avgCredits6 - avgDebits6),
        unit: "rupees",
        label: "verified",
        sources: ["aa_statements"],
        fetch_ids: [aa.id],
        data_as_of: aaAsOf,
      }),
    );
    const latest = m6[0];
    if (latest && avgDebits6 > 0) {
      bufferMonths = Math.round((Math.max(0, latest.closing_balance) / avgDebits6) * 10) / 10;
      bufferGap = bufferMonths < th(policy, "T-BUFFER-MONTHS");
      out.push(
        insight({
          key: "emergency_buffer",
          title: "Emergency buffer (months of expenses)",
          value: bufferMonths,
          unit: "months",
          label: "verified",
          sources: ["aa_statements"],
          fetch_ids: [aa.id],
          data_as_of: aaAsOf,
          flag: bufferGap ? "foundation_buffer_gap" : null,
          rule: thRef(policy, "T-BUFFER-MONTHS"),
          detail: "Explained to the customer, never used to push a product",
        }),
      );
    }
  }

  // --- Business insights (SOP §7b)
  const avgMonthlyCredits12 = meanCredits === null ? null : Math.round(meanCredits);
  let turnoverGap: number | null = null;
  let turnoverConflict = false;
  if (profile.customer_type === "proprietor" || gst) {
    const views: { name: string; value: number; source: Source; fetch: string }[] = [];
    if (gst) {
      const periods = [...gst.payload.periods].sort((a, b) => (a.month < b.month ? 1 : -1)).slice(0, 12);
      const annual = Math.round((periods.reduce((s, p) => s + p.taxable_value, 0) * 12) / periods.length);
      views.push({ name: "GST", value: annual, source: "gst", fetch: gst.id });
      const onTime = periods.filter((p) => p.filed_on_time).length;
      out.push(
        insight({
          key: "gst_on_time",
          title: "GST returns filed on time (last 12)",
          value: onTime,
          unit: "count",
          label: "verified",
          sources: ["gst"],
          fetch_ids: [gst.id],
          flag: onTime < th(policy, "T-GST-ON-TIME") ? "gst_late_filing" : null,
          rule: thRef(policy, "T-GST-ON-TIME"),
        }),
      );
      out.push(
        insight({
          key: "customer_concentration",
          title: "Top-3 buyer share of B2B sales",
          value: ratio(gst.payload.top3_buyer_share),
          unit: "ratio",
          label: "verified",
          sources: ["gst"],
          fetch_ids: [gst.id],
          flag: gst.payload.top3_buyer_share > th(policy, "T-CONCENTRATION") ? "concentration" : null,
          rule: thRef(policy, "T-CONCENTRATION"),
        }),
      );
    }
    if (itr && itr.payload.business_turnover !== null) {
      views.push({ name: "ITR", value: itr.payload.business_turnover, source: "itr", fetch: itr.id });
    }
    if (aa && m12.length > 0) {
      const annual = Math.round((m12.reduce((s, m) => s + m.credits, 0) * 12) / m12.length);
      views.push({ name: "Bank credits", value: annual, source: "aa_statements", fetch: aa.id });
    }
    if (views.length >= 2) {
      const vals = views.map((v) => v.value);
      const max = Math.max(...vals);
      const min = Math.min(...vals);
      turnoverGap = max > 0 ? ratio((max - min) / max) : 0;
      turnoverConflict = turnoverGap > th(policy, "T-TURNOVER-GAP");
      out.push(
        insight({
          key: "turnover_three_ways",
          title: "Annual turnover, three ways",
          value: turnoverGap,
          unit: "ratio",
          label: turnoverConflict ? "conflicting" : "verified",
          sources: views.map((v) => v.source),
          fetch_ids: views.map((v) => v.fetch),
          flag: turnoverConflict ? "turnover_gap" : null,
          rule: thRef(policy, "T-TURNOVER-GAP"),
          detail: views.map((v) => `${v.name} ₹${v.value.toLocaleString("en-IN")}`).join(" · ") +
            ` (largest gap ${(turnoverGap * 100).toFixed(1)}%). Never averaged.`,
        }),
      );
    }
  }

  let cashAccrual: number | null = null;
  let existingInterestAnnual = 0;
  if (itr && itr.payload.profit_after_tax !== null) {
    existingInterestAnnual = itr.payload.interest_paid ?? 0;
    cashAccrual = itr.payload.profit_after_tax + (itr.payload.depreciation ?? 0) + existingInterestAnnual;
    out.push(
      insight({
        key: "cash_accrual",
        title: "Cash accrual a year (PAT + depreciation + interest)",
        value: cashAccrual,
        unit: "rupees",
        label: "verified",
        sources: ["itr"],
        fetch_ids: [itr.id],
        data_as_of: itr.payload.assessment_year,
      }),
    );
  }

  let undisclosedCharges = false;
  if (cb) {
    undisclosedCharges = cb.payload.undisclosed_charges;
    out.push(
      insight({
        key: "commercial_rank",
        title: "Commercial credit rank (1 best)",
        value: cb.payload.cmr_rank,
        unit: "score",
        label: "verified",
        sources: ["commercial_bureau"],
        fetch_ids: [cb.id],
        flag: undisclosedCharges ? "undisclosed_charges" : null,
      }),
    );
  }

  let propertyValueVerified: number | null = null;
  if (land) {
    propertyValueVerified = land.payload.property_value;
    const declared = needLine.collateral?.type === "property" ? needLine.collateral.value : null;
    out.push(
      insight({
        key: "property_value",
        title: "Property value",
        value: propertyValueVerified,
        unit: "rupees",
        label: "verified",
        sources: ["land_records"],
        fetch_ids: [land.id],
        flag: land.payload.encumbrance_free && land.payload.owner_matches ? null : "property_title_issue",
        detail:
          declared !== null && declared !== undefined
            ? `Declared ₹${declared.toLocaleString("en-IN")}; the verified value is used`
            : null,
      }),
    );
  }

  let fdAmount: number | null = null;
  let fdMaturity: string | null = null;
  if (internal) {
    fdAmount = internal.payload.fd_amount;
    fdMaturity = internal.payload.fd_maturity_date;
    out.push(
      insight({
        key: "fd_value",
        title: "Fixed deposit held with the bank",
        value: fdAmount,
        unit: "rupees",
        label: "verified",
        sources: ["bank_internal"],
        fetch_ids: [internal.id],
        detail: `Matures ${fdMaturity}`,
      }),
    );
  }

  const fetchIds = Object.values(idx)
    .filter((f): f is NonNullable<typeof f> => !!f && !f.stale)
    .map((f) => f.id);

  return {
    sheet: {
      as_of: asOf,
      policy_version: policy.version,
      customer_type: profile.customer_type,
      insights: out,
      fetch_ids: fetchIds,
    },
    derived: {
      age,
      declaredIncome,
      verifiedIncome,
      incomeUsed,
      incomeConflict,
      existingEmis,
      unstableIncome,
      score,
      delinquencyRefer,
      avgMonthlyCredits12,
      turnoverGap,
      turnoverConflict,
      cashAccrual,
      existingInterestAnnual,
      bufferMonths,
      bufferGap,
      cardUtil,
      cardUtilHigh,
      undisclosedCharges,
      propertyValueVerified,
      fdAmount,
      fdMaturity,
    },
  };
}
