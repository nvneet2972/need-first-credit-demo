import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests for the demo (design D23, eng-review test plan).
 *
 * - `npm run e2e`: the 20-minute demo script on a fresh demo run. It writes
 *   (starts a new run, drives persona 1), so it refuses any non-local URL.
 * - `npm run smoke`: the read-only pre-meeting check. Safe against the
 *   deployed URL: `E2E_BASE_URL=https://… npm run smoke`.
 *
 * There is no webServer block: the app must already be running (`npm run dev`
 * locally, or the deployed URL).
 *
 * Sign-in (D22): e2e/global-setup.ts signs in once and every test reuses the
 * session. Against the deployed URL set E2E_EMAIL and E2E_PASSWORD to an
 * invited account; locally a throwaway test account is used.
 */
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  outputDir: "./e2e/.results/artifacts",
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // Server actions on a cold dev server can take several seconds each.
  timeout: 5 * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { outputFolder: "./e2e/.results/report", open: "never" }]],
  use: {
    baseURL,
    storageState: "e2e/.auth/state.json",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
});
