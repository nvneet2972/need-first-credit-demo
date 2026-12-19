import { describe, expect, test } from "vitest";
import { personalIdKinds, verbatimProblem, VERBATIM_MAX } from "./intake-guard";
import { buildPersonas, PERSONA_IDS } from "@/sim/personas";

// All identifiers below are made-up test values in the right shape, not anyone's.
describe("the verbatim guard", () => {
  test("lets every persona's words through", () => {
    const personas = buildPersonas("2026-12-19T00:00:00Z");
    for (const id of PERSONA_IDS) expect(verbatimProblem(personas[id].says), id).toBeNull();
  });

  test("lets ordinary amounts through, with or without commas", () => {
    for (const t of ["I need 600000 for a car", "loan of ₹6,00,000", "about 38,00,000 for a flat", "1.5 crore for the factory", "18 lakh machine"]) {
      expect(personalIdKinds(t), t).toEqual([]);
    }
  });

  test.each([
    ["my PAN is ABCDE1234F", "PAN"],
    ["pan abcde1234f", "PAN"],
    ["aadhaar 1234 5678 9012", "Aadhaar number"],
    ["aadhaar 1234-5678-9012", "Aadhaar number"],
    ["aadhaar 123456789012", "Aadhaar number"],
    ["call me on 9876543210", "mobile number"],
    ["call +91 98765 43210", "mobile number"],
    ["call 09876543210", "mobile number"],
  ])("blocks %s", (text, kind) => {
    const p = verbatimProblem(text);
    expect(p?.kind).toBe("personal_id");
    expect(p && p.kind === "personal_id" ? p.ids : []).toContain(kind);
  });

  test("blocks empty and over-long text", () => {
    expect(verbatimProblem("   ")).toEqual({ kind: "empty" });
    expect(verbatimProblem("a".repeat(VERBATIM_MAX + 1))).toEqual({ kind: "too_long", length: VERBATIM_MAX + 1 });
    expect(verbatimProblem("a".repeat(VERBATIM_MAX))).toBeNull();
  });
});
