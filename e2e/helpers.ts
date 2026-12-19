import { expect, type Locator, type Page } from "@playwright/test";

/** The six seeded personas, by the title the case list shows. */
export const PERSONA = {
  p1: "Salaried employee buying a car",
  p2: "Salaried couple buying a flat",
  p3: "Self-employed doctor expanding a clinic",
  p4: "Trader needing working capital",
  p5: "Manufacturer with no credit history buying a machine",
  p6: "Salaried customer with an FD and a wilful-defaulter flag",
} as const;

/** Simulated OTPs: any 6 digits verify. */
export const OTP = "123456";

/** True for a host the E2E test may write to (it starts demo runs). */
export function isLocalUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

/** The case list row for a persona. */
export function personaRow(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ has: page.getByRole("link", { name: title, exact: true }) });
}

/** A simulated OTP flow inside `scope`: Send → type 6 digits → Verify. */
export async function completeOtp(scope: Locator, send: string | RegExp, verify: string | RegExp) {
  await scope.getByRole("button", { name: send }).click();
  await scope.getByLabel("OTP from the customer").fill(OTP);
  await scope.getByRole("button", { name: verify }).click();
}

/** Every case link on the case list, as hrefs: changes when a new demo run starts. */
export async function caseHrefs(page: Page): Promise<string[]> {
  return page.locator('tbody a[href^="/cases/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
}

/** Opens a persona's Step 6 from the case list and checks the decision heading. */
export async function openStep6(page: Page, title: string, decision: string | RegExp) {
  await page.goto("/");
  await personaRow(page, title).getByRole("link", { name: "Step 6 →" }).first().click();
  await expect(page.getByRole("heading", { level: 2, name: /^Decision:/ })).toContainText(decision);
}

/** A headline tile on the compliance dashboard, by its label. */
export function complianceTile(page: Page, label: string): Locator {
  return page.getByRole("paragraph").filter({ hasText: new RegExp(`^${label}$`) }).locator("xpath=..");
}
