import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { proposalProblems, proposalSchema, type ProposedLine } from "@/lib/server/intake-ai";
import { grade, type Case } from "./grade";

const { cases } = JSON.parse(readFileSync(new URL("./intake.cases.json", import.meta.url), "utf8")) as { cases: Case[] };

const BLANK: ProposedLine = {
  purpose: null,
  named_product: null,
  named_product_id: null,
  amount: null,
  tenure_months: null,
  asset_price: null,
  own_contribution: null,
  collateral_type: null,
  collateral_value: null,
} as ProposedLine;

/** The answer a perfect model would give: each expected field, first acceptable value. */
function perfect(c: Case): ProposedLine[] {
  return c.lines.map((want) => {
    const line = { ...BLANK } as Record<string, unknown>;
    if (!want.purpose) line.purpose = "personal_expense";
    for (const [k, v] of Object.entries(want)) line[k] = Array.isArray(v) ? v[0] : v;
    return line as ProposedLine;
  });
}

describe("the intake eval's grader", () => {
  test("has 12 cases: 6 persona, 6 edge", () => {
    expect(cases).toHaveLength(12);
    expect(cases.filter((c) => c.group === "persona")).toHaveLength(6);
  });

  test.each(cases.map((c) => [c.id, c] as const))("a perfect answer to %s passes and is schema-valid", (_id, c) => {
    const answer = perfect(c);
    expect(grade(c, answer)).toEqual([]);
    const proposal = { need_lines: answer, note: null };
    expect(proposalSchema.safeParse(proposal).success).toBe(true);
    expect(proposalProblems(proposal)).toEqual([]);
  });

  test("two needs pass in either order", () => {
    const c = cases.find((x) => x.id === "two_needs")!;
    expect(grade(c, perfect(c).reverse())).toEqual([]);
  });

  test("an invented figure fails", () => {
    const c = cases.find((x) => x.id === "p4_trader_wc")!;
    const [line] = perfect(c);
    expect(grade(c, [{ ...line!, amount: 3000000 }])).toEqual(["amount: expected null, got 3000000"]);
  });

  test("the product the customer named is not taken as the need", () => {
    const c = cases.find((x) => x.id === "p1_salaried_car")!;
    const [line] = perfect(c);
    expect(grade(c, [{ ...line!, purpose: "personal_expense" }])[0]).toMatch(/no line with purpose car_purchase/);
  });

  test("a line for an investment fails", () => {
    const c = cases.find((x) => x.id === "investment_only")!;
    expect(grade(c, [{ ...BLANK, purpose: "personal_expense", amount: 1000000 } as ProposedLine])).toEqual(["expected 0 line(s), got 1"]);
  });

  test("lakh/crore slips fail", () => {
    const c = cases.find((x) => x.id === "crores")!;
    const [line] = perfect(c);
    expect(grade(c, [{ ...line!, amount: 1200000 }])).toHaveLength(1);
  });
});
