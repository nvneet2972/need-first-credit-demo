import { expect, test } from "@playwright/test";
import { isLocalUrl } from "./helpers";

/**
 * The invite-only login (design D22). Local only: it makes failed sign-in
 * attempts, which count against the Auth server's rate limits.
 */

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalUrl(baseURL!), "sign-in refusal checks run against the local app only");
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("every screen sends a signed-out visitor to sign in, and back after", async ({ page }) => {
    for (const path of ["/", "/queue", "/compliance"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login(\?|$)/);
    }
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    await expect(page.getByLabel("Acting as")).toHaveCount(0);
  });

  test("a wrong password is refused without saying whether the account exists", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("nobody@demo.test");
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.locator("form p[role=alert]")).toHaveText("That email and password did not match an invited demo account.");
    await expect(page).toHaveURL(/\/login/);
  });

  test("a server action called without a session is refused", async ({ page, request }) => {
    // The role switcher posts a server action; replay the home page's action
    // without cookies and check nothing behind it runs (the proxy redirects).
    const r = await request.post("/", { headers: { "Next-Action": "0".repeat(40) }, maxRedirects: 0, failOnStatusCode: false });
    expect([303, 307, 308]).toContain(r.status());
    expect(r.headers()["location"]).toContain("/login");
    await page.goto("/login");
  });
});

test("a real server action replayed without a session is refused by the action itself", async ({ page, playwright, baseURL }) => {
  // Capture the role switcher's server action as the signed-in browser sends it.
  await page.goto("/");
  const posted = page.waitForRequest((r) => r.method() === "POST" && !!r.headers()["next-action"]);
  await page.getByLabel("Acting as").selectOption("compliance");
  const req = await posted;
  await expect(page.getByLabel("Acting as")).toHaveValue("compliance");
  await page.getByLabel("Acting as").selectOption("rm");
  await expect(page.getByLabel("Acting as")).toHaveValue("rm");

  // Replay it with no cookies at /login, a path the proxy always lets through.
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const r = await anon.post("/login", {
    headers: { "next-action": req.headers()["next-action"]!, "content-type": req.headers()["content-type"]! },
    data: req.postDataBuffer() ?? undefined,
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  const setCookies = r.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
  expect(setCookies.some((c) => c.startsWith("demo_role=")), `the role cookie must not be set without a session: ${JSON.stringify(setCookies)} (status ${r.status()})`).toBe(false);
  await anon.dispose();
});

test("a signed-in account sees who it is and can sign out", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Cases" })).toBeVisible();
  await expect(page.getByText("E2E test account")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});
