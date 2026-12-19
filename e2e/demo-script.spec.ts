import { expect, test } from "@playwright/test";
import { caseHrefs, complianceTile, completeOtp, isLocalUrl, openStep6, PERSONA, personaRow } from "./helpers";

/**
 * The 20-minute demo script, minutes 0–19, on a fresh demo run (design "Demo
 * script", eng-review test plan "Browser E2E"). It writes to the database it
 * runs against: it starts a new demo run (the previous one is archived, never
 * deleted) and drives persona 1 to a closed case. Local only.
 *
 * Step 1 uses the guided form, never "Propose need lines (AI)": the AI intake
 * is a billed API call and its quality is covered by `npm run eval:intake`.
 */

test.beforeEach(async ({ baseURL, context }) => {
  test.skip(!baseURL || !isLocalUrl(baseURL), `The demo-script E2E writes demo runs; it only runs against a local URL, not ${baseURL}`);
  // Act as the relationship manager, as the demo does.
  await context.addCookies([{ name: "demo_role", value: "rm", url: baseURL! }]);
});

test("the 20-minute demo script runs end to end on a fresh demo run", async ({ page }) => {
  // Belt and braces: the AI intake must never be called from this test. Its
  // server action carries the customer's words as a bare argument; the
  // guided form's save carries them under a "verbatim" key.
  let aiIntakeCalls = 0;
  await page.route("**/cases/*", async (route) => {
    const req = route.request();
    const body = req.method() === "POST" ? (req.postData() ?? "") : "";
    if (body.includes("6 lakh to buy a car") && !body.includes('"verbatim"')) {
      aiIntakeCalls++;
      return route.abort();
    }
    return route.fallback();
  });

  let p1Url = "";

  await test.step("0–1 · start a new demo run", async () => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Cases" })).toBeVisible();
    const before = await caseHrefs(page);
    await page.getByRole("button", { name: /^Start (a new|the) demo run$/ }).click();
    await expect(page.getByRole("button", { name: "Seeding the six personas…" })).toBeHidden({ timeout: 120_000 });
    await expect.poll(async () => (await caseHrefs(page)).join() !== before.join(), { timeout: 60_000 }).toBe(true);

    await expect(personaRow(page, PERSONA.p1)).toContainText("Step 1 · need intake");
    for (const p of [PERSONA.p2, PERSONA.p3, PERSONA.p4, PERSONA.p5, PERSONA.p6]) {
      await expect(personaRow(page, p)).toContainText("Decided");
    }
  });

  await test.step("1–8 · persona 1, Step 1: guided-form intake (no AI call)", async () => {
    await personaRow(page, PERSONA.p1).getByRole("link", { name: PERSONA.p1, exact: true }).click();
    await expect(page).toHaveURL(/\/cases\/[0-9a-f-]{36}$/);
    p1Url = page.url();

    const intake = page.getByRole("region", { name: /Need intake/ });
    await intake.getByRole("button", { name: "Use it" }).click();
    await expect(intake.getByLabel("What the customer said, in their words")).toHaveValue(/personal loan of about 6 lakh to buy a car/);
    await intake.getByRole("button", { name: "Use the guided form" }).click();
    await expect(intake.getByText("Guided form.")).toBeVisible();

    await intake.getByLabel("Purpose (the need)").selectOption("car_purchase");
    await intake.getByLabel("Amount to borrow").fill("600000");
    await intake.getByLabel("Tenure (months)").fill("60");
    await intake.getByLabel("Product the customer named (their words)").fill("personal loan");
    await intake.getByLabel("…which is our").selectOption("personal_loan");
    await intake.getByLabel("Price of what is being bought").fill("800000");
    await intake.getByLabel("Customer's own money towards it").fill("200000");
    await intake.getByRole("button", { name: "Save as draft" }).click();

    await expect(intake.getByRole("button", { name: "Lock the need" })).toBeVisible();
    await expect(intake).toContainText("car purchase · ₹6,00,000");
    await expect(intake).toContainText("Entered by the RM in the guided form.");
  });

  await test.step("8–9 · database refusal: fetch bureau data on the unlocked intake", async () => {
    const intake = page.getByRole("region", { name: /Need intake/ });
    await intake.getByRole("button", { name: "Try it: fetch bureau data now" }).click();
    const refusal = intake.getByRole("alert");
    await expect(refusal).toContainText("Refused by the database.");
    await expect(refusal).toContainText("data cannot be fetched before the need is locked");
    await expect(refusal).toContainText("The source was never called.");
    await expect(page.getByRole("complementary")).toContainText("data cannot be fetched before the need is locked");
  });

  await test.step("1–8 · persona 1: lock → KYC → consents + OTP → fetch → insights", async () => {
    const intake = page.getByRole("region", { name: /Need intake/ });
    await intake.getByRole("button", { name: "Lock the need" }).click();
    await expect(intake).toContainText(/Candidates fixed at lock: (Personal loan, Car loan|Car loan, Personal loan) · sources:/);

    const kyc = page.getByRole("region", { name: /Who \+ KYC/ });
    await completeOtp(kyc, "Send Aadhaar OTP (simulated)", "Verify and record KYC");
    await expect(kyc).toContainText("Aadhaar OTP e-KYC passed");

    const cards = page.locator(".consent-card");
    await expect(cards.first()).toBeVisible();
    const n = await cards.count();
    expect(n).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < n; i++) {
      const card = cards.nth(i);
      const send = card.getByRole("button", { name: /^Send consent OTP to/ });
      if (await send.isVisible()) {
        await completeOtp(card, /^Send consent OTP to/, "Verify OTP and record consent");
        await expect(card.getByText(/^Granted /)).toBeVisible();
      }
      await card.getByRole("button", { name: "Fetch data" }).click();
      await expect(card.getByText(/✓ Fetched/)).toBeVisible();
    }

    const insights = page.getByRole("region", { name: /Insights/ });
    await insights.getByRole("button", { name: "Compute insights" }).click();
    await expect(insights.getByRole("table")).toBeVisible();
    await expect(insights).toContainText("Engine outcome recorded: Offer (in-principle)");
  });

  await test.step("1–8 · persona 1, Step 6: the product-first redirect", async () => {
    await page.getByRole("link", { name: "Go to step 6: match + decide →" }).click();
    await expect(page).toHaveURL(/\/decide/);
    const redirect = page.locator("p.redirect");
    await expect(redirect).toContainText("Customer named: Personal loan");
    await expect(redirect).toContainText("Need decides: Car loan");
    await expect(redirect).toContainText("product-first redirect");
    await expect(page.getByRole("heading", { level: 2, name: /^Decision:/ })).toHaveText(
      "Decision: Offer (in-principle) · Car loan ₹6,00,000 · 60 months · EMI ₹12,456",
    );
  });

  await test.step("1–8 · persona 1, Step 7: summary, Key Fact Statement, print, Yes by OTP, close", async () => {
    await page.getByRole("link", { name: "Explain + offer (step 7) →" }).click();
    await expect(page).toHaveURL(/\/offer/);
    await expect(page.getByRole("heading", { level: 1, name: "Explain, offer and record" })).toBeVisible();
    const carLoan = page.getByRole("article", { name: "Car loan" });
    await expect(carLoan.getByRole("heading", { level: 3 })).toContainText("Recommended: Car loan · ₹6,00,000 · 60 months · EMI ₹12,456");
    await expect(carLoan.getByRole("table")).toContainText("Key Fact Statement (simplified)");
    await expect(carLoan.getByRole("group", { name: "Consent for Car loan" })).toContainText("No (the default)");

    // The customer copy: print hides the chrome and keeps the summary and KFS.
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("header.topbar")).toBeHidden();
    await expect(page.getByRole("navigation", { name: "SOP steps" })).toBeHidden();
    await expect(page.getByRole("heading", { name: "RM override" })).toBeHidden();
    await expect(page.locator("button:visible")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /^Customer summary/ })).toBeVisible();
    await expect(carLoan.getByRole("table")).toBeVisible();
    await expect(carLoan.getByRole("table")).toContainText("Monthly instalment (EMI)");
    await page.emulateMedia({ media: "screen" });
    await expect(page.locator("header.topbar")).toBeVisible();

    await completeOtp(carLoan.getByRole("group", { name: "Consent for Car loan" }), "Customer says Yes: send OTP", "Verify OTP and record Yes for Car loan");
    await expect(carLoan).toContainText("Customer's answer: Yes");
    await expect(carLoan).toContainText("confirmed by OTP");

    await page.getByRole("button", { name: "Close the case (audit record becomes final)" }).click();
    await expect(page.getByRole("region", { name: "Close the record" })).toContainText("Closed.");
  });

  await test.step("9–12 · what-if on persona 1: T-FOIR-B2 50% → 35%", async () => {
    await page.goto(`${p1Url}/decide`);
    const decision = page.getByRole("heading", { level: 2, name: /^Decision:/ });
    await expect(decision).toHaveText("Decision: Offer (in-principle) · Car loan ₹6,00,000 · 60 months · EMI ₹12,456");

    const panel = page.getByRole("region", { name: "Policy panel (demo)" });
    const foir = panel.getByRole("spinbutton", { name: /\(T-FOIR-B2\)/ });
    await expect(foir).toHaveValue("50");
    await foir.fill("35");
    await panel.getByRole("button", { name: "Re-run as what-if" }).click();

    const diff = panel.locator("details.diff").first();
    await expect(diff).toContainText("T-FOIR-B2: 50% → 35%");
    await expect(diff).toContainText("Car loan: Offer ₹6.0L → Offer ₹5.22L");
    await expect(diff).toContainText("FOIR limit now binds");
    await expect(diff.locator("summary")).toContainText("Offer (in-principle) → Offer (in-principle)");

    // The baseline decision is unchanged.
    await page.reload();
    await expect(decision).toHaveText("Decision: Offer (in-principle) · Car loan ₹6,00,000 · 60 months · EMI ₹12,456");
    await expect(page.getByText(/under policy v1, decision/)).toBeVisible();
  });

  await test.step("12–17 · personas 2–6 at Step 6", async () => {
    await openStep6(page, PERSONA.p2, "Decision: Offer (in-principle) · Home loan ₹20,36,000");
    await openStep6(page, PERSONA.p3, "Decision: Refer to credit officer");
    await openStep6(page, PERSONA.p4, "Decision: Refer to credit officer");
    await openStep6(page, PERSONA.p5, "Decision: Offer (in-principle) · Term loan (machinery) ₹13,50,000");
    await openStep6(page, PERSONA.p6, "Decision: Decline");
  });

  await test.step("17–19 · audit viewer and compliance dashboard", async () => {
    await page.goto(`${p1Url}/audit`);
    await expect(page.getByRole("heading", { level: 1, name: "Audit record" })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Chain verified ✓");
    await expect(page.getByText("Case status:")).toContainText("closed");
    const timeline = page.getByRole("region", { name: "Event timeline" });
    for (const event of ["Out-of-order step refused", "Need locked", "Decision recorded", "What-if policy created", "Customer said yes", "Case closed"]) {
      await expect(timeline.getByText(event, { exact: true }).first()).toBeVisible();
    }

    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Compliance metrics" }).click();
    await expect(page.getByRole("heading", { level: 1, name: /^Compliance metrics/ })).toBeVisible();
    await expect(complianceTile(page, "Audit chain")).toContainText("Verified ✓");
    await expect(complianceTile(page, "Bureau pulls without a borrowing need")).toContainText("0 ✓");

    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Referral queue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Referral queue" })).toBeVisible();
    const referred = page.getByRole("region", { name: "Referred, no override requested" });
    await expect(referred.getByRole("row")).toHaveCount(3); // header + 2 referrals
    await expect(referred.getByRole("link", { name: PERSONA.p3 })).toBeVisible();
    await expect(referred.getByRole("link", { name: PERSONA.p4 })).toBeVisible();
  });

  expect(aiIntakeCalls, "the AI intake was never called").toBe(0);
});

/**
 * Leaves the local database the way the meeting needs it: a fresh demo run,
 * persona 1 open at intake. Runs after the script above.
 */
test("reset: a fresh demo run with persona 1 at intake", async ({ page }) => {
  await page.goto("/");
  const before = await caseHrefs(page);
  await page.getByRole("button", { name: /^Start (a new|the) demo run$/ }).click();
  await expect(page.getByRole("button", { name: "Seeding the six personas…" })).toBeHidden({ timeout: 120_000 });
  await expect.poll(async () => (await caseHrefs(page)).join() !== before.join(), { timeout: 60_000 }).toBe(true);
  await expect(personaRow(page, PERSONA.p1)).toContainText("Step 1 · need intake");
});
