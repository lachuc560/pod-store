import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "./e2e-prod",
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: process.env.PROD_CSP_BASE_URL || "https://localhost:58443",
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
})
