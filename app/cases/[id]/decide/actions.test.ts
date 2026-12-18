import { describe, expect, test } from "vitest";
import { rerunWhatIf } from "./actions";

const sessionStart = "2027-01-20T09:00:00+05:30";

describe("policy panel what-if re-run (fixtures)", () => {
  test("persona 1: T-FOIR-B2 50% → 35% turns ₹6.0L into ₹5.22L, FOIR now binds", async () => {
    const r = await rerunWhatIf({ personaId: "p1_salaried_car", sessionStart, overrides: { "T-FOIR-B2": 0.35 } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.policyVersion).toBe("v1-wi");
    expect(r.changed).toEqual([expect.objectContaining({ id: "T-FOIR-B2", from: 0.5, to: 0.35, version: 2 })]);
    expect(r.rows).toContainEqual({ product: "Car loan", before: "Offer ₹6.0L", after: "Offer ₹5.22L", note: "FOIR limit now binds" });
    expect(r.outcome).toEqual({ before: "Offer (in-principle)", after: "Offer (in-principle)" });
  });

  test("persona 3: raising the income-conflict threshold to 40% turns the refer into an offer", async () => {
    const r = await rerunWhatIf({ personaId: "p3_professional_lap", sessionStart, overrides: { "T-INC-CONFLICT": 0.4 } });
    expect(r.ok && r.outcome).toEqual({ before: "Refer to credit officer", after: "Offer (in-principle)" });
  });

  test("out-of-range values, unknown thresholds and unknown personas are refused", async () => {
    expect((await rerunWhatIf({ personaId: "p1_salaried_car", sessionStart, overrides: { "T-FOIR-B2": 5 } })).ok).toBe(false);
    expect((await rerunWhatIf({ personaId: "p1_salaried_car", sessionStart, overrides: { "T-AGE-MIN": 18 } })).ok).toBe(false);
    expect((await rerunWhatIf({ personaId: "nobody", sessionStart, overrides: {} })).ok).toBe(false);
    expect((await rerunWhatIf({ personaId: "p1_salaried_car", sessionStart, overrides: {}, commission: 1 })).ok).toBe(false);
  });
});
