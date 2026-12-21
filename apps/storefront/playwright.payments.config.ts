import { defineConfig } from "@playwright/test"

/** Run through scripts/test-payments.sh, which starts the isolated servers. */
export default defineConfig({
  testDir: "./e2e-payments",
  outputDir: "./test-results-payments",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    actionTimeout: 15_000,
    baseURL: process.env.STOREFRONT_URL || "http://localhost:58010",
    viewport: { width: 390, height: 844 },
    trace: "retain-on-failure",
  },
})
