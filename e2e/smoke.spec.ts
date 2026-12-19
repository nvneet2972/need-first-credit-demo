import { expect, test } from "@playwright/test";
import { complianceTile } from "./helpers";

/**
 * The pre-meeting smoke test (design D23): the deployed app is up, the
 * database is awake and migrated, and the current demo run's audit chain
 * verifies. Run it in the hour before every meeting:
 *
 *   E2E_BASE_URL=https://<deployed-url> npm run smoke
 *
 * Read-only: apart from signing in (global-setup.ts, with E2E_EMAIL and
 * E2E_PASSWORD), it only opens pages. It never clicks a button, starts a demo
 * run, switches role or submits anything, so it is safe against production.
 */

test.describe.configure({ mode: "serial" });

let caseId = "";

test("a visitor who is not signed in only sees the sign-in page", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/compliance");
  await expect(page).toHaveURL(/\/login\?next=%2Fcompliance$/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Referral queue" })).toHaveCount(0);
  await context.close();
});

test("home loads with a current demo run", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Cases" })).toBeVisible();
  await expect(page.getByText("The database is not reachable")).toHaveCount(0);
  await expect(page.getByText("No demo run yet"), "start a demo run before the meeting").toHaveCount(0);
  await expect(page.getByText(/^Demo run .+ · started /)).toBeVisible();
  await expect(page.locator('tbody a[href^="/cases/"]').first()).toBeVisible();
});

test("a decided case opens at Step 6", async ({ page }) => {
  await page.goto("/");
  // Persona 1 if it has been decided already, otherwise the first decided case.
  const step6 = page.getByRole("link", { name: "Step 6 →" }).first();
  await expect(step6, "no decided case in the current demo run").toBeVisible();
  const href = (await step6.getAttribute("href")) ?? "";
  caseId = /\/cases\/([0-9a-f-]{36})\//.exec(href)?.[1] ?? "";
  expect(caseId).not.toBe("");

  await page.goto(href);
  await expect(page.getByRole("heading", { level: 2, name: /^Decision: / })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "SOP steps" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Policy panel (demo)" })).toBeVisible();
});

test("the audit viewer shows the chain verified", async ({ page }) => {
  expect(caseId, "needs the case from the previous test").not.toBe("");
  await page.goto(`/cases/${caseId}/audit`);
  await expect(page.getByRole("heading", { level: 1, name: "Audit record" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Chain verified ✓");
});

test("the compliance dashboard loads with the chain verified", async ({ page }) => {
  await page.goto("/compliance");
  await expect(page.getByRole("heading", { level: 1, name: /^Compliance metrics/ })).toBeVisible();
  await expect(complianceTile(page, "Audit chain")).toContainText("Verified ✓");
  await expect(complianceTile(page, "Bureau pulls without a borrowing need")).toContainText("0 ✓");
});
