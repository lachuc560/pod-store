import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import {
  buildPaymentProvidersConfig,
  isStripeWalletsEnabled,
  listEnabledPaymentProviderIds,
  listEnabledPaymentProviders,
  MANUAL_TEST_PROVIDER_ID,
  PAYPAL_PROVIDER_ID,
  STRIPE_PROVIDER_ID,
} from "../payment-config"
import ManualTestPaymentProviderService from "../../modules/payment-manual-test/service"

describe("payment provider configuration", () => {
  it("enables manual-test only when NODE_ENV is not production", () => {
    const devProviders = buildPaymentProvidersConfig({ NODE_ENV: "development" })
    expect(devProviders.some((p) => p.resolve.includes("payment-manual-test"))).toBe(true)
    expect(listEnabledPaymentProviderIds({ NODE_ENV: "development" })).toEqual([
      MANUAL_TEST_PROVIDER_ID,
    ])

    const prodProviders = buildPaymentProvidersConfig({ NODE_ENV: "production" })
    expect(prodProviders.some((p) => p.resolve.includes("payment-manual-test"))).toBe(false)
    expect(listEnabledPaymentProviderIds({ NODE_ENV: "production" })).toEqual([])
  })

  it("enables Stripe only when STRIPE_API_KEY is set", () => {
    const withoutKey = buildPaymentProvidersConfig({ NODE_ENV: "production" })
    expect(withoutKey.some((p) => p.id === "stripe")).toBe(false)

    const withKey = buildPaymentProvidersConfig({
      NODE_ENV: "production",
      STRIPE_API_KEY: "stripe_test_fixture_key",
      STRIPE_WEBHOOK_SECRET: "stripe_webhook_fixture_secret",
    })
    expect(withKey.some((p) => p.id === "stripe")).toBe(true)
    expect(withKey.some((p) => p.resolve.includes("payment-manual-test"))).toBe(false)
    expect(
      listEnabledPaymentProviderIds({
        NODE_ENV: "production",
        STRIPE_API_KEY: "stripe_test_fixture_key",
        STRIPE_PUBLISHABLE_KEY: "pk_fixture",
      })
    ).toEqual([STRIPE_PROVIDER_ID])
  })

  it("does not offer card payment without the publishable key, because no form could render", () => {
    expect(
      listEnabledPaymentProviderIds({ NODE_ENV: "production", STRIPE_API_KEY: "stripe_test_fixture_key" })
    ).toEqual([])
  })

  it("authorizes cards at checkout and leaves the capture to the order", () => {
    const stripe = buildPaymentProvidersConfig({
      NODE_ENV: "production",
      STRIPE_API_KEY: "stripe_test_fixture_key",
    }).find((p) => p.id === "stripe")
    expect(stripe?.options).toMatchObject({ capture: false, automaticPaymentMethods: true })
  })

  it("never lets a test double replace PayPal in production or off this machine", () => {
    const options = (env: Record<string, string>) =>
      buildPaymentProvidersConfig({
        PAYPAL_CLIENT_ID: "paypal_fixture_client",
        PAYPAL_CLIENT_SECRET: "paypal_fixture_secret",
        ...env,
      }).find((p) => p.id === "paypal")?.options
    const local = { PAYPAL_API_BASE_URL: "http://localhost:59190" }
    expect(options({ NODE_ENV: "production", ...local })).not.toHaveProperty("apiBaseUrl")
    expect(
      options({ NODE_ENV: "development", PAYPAL_API_BASE_URL: "https://paypal.evil.example" })
    ).not.toHaveProperty("apiBaseUrl")
    expect(options({ NODE_ENV: "development", ...local })).toHaveProperty("apiBaseUrl")
  })

  it("enables PayPal only when both PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET are set", () => {
    const onlyId = buildPaymentProvidersConfig({
      NODE_ENV: "production",
      PAYPAL_CLIENT_ID: "paypal_fixture_client",
    })
    expect(onlyId.some((p) => p.id === "paypal")).toBe(false)

    const both = buildPaymentProvidersConfig({
      NODE_ENV: "production",
      PAYPAL_CLIENT_ID: "paypal_fixture_client",
      PAYPAL_CLIENT_SECRET: "paypal_fixture_secret",
    })
    expect(both.some((p) => p.id === "paypal")).toBe(true)
    expect(
      listEnabledPaymentProviders({
        NODE_ENV: "production",
        PAYPAL_CLIENT_ID: "paypal_fixture_client",
        PAYPAL_CLIENT_SECRET: "paypal_fixture_secret",
      }).map((p) => p.id)
    ).toEqual([PAYPAL_PROVIDER_ID])
  })

  it("refuses manual-test provider instantiation in production and authorizes instantly in dev", async () => {
    const originalEnv = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = "production"
      expect(() => ManualTestPaymentProviderService.validateOptions({})).toThrow(/production/i)
      expect(() => new ManualTestPaymentProviderService({})).toThrow(/production/i)

      process.env.NODE_ENV = "test"
      const svc = new ManualTestPaymentProviderService({})
      const init = await svc.initiatePayment({ amount: 24.99, currency_code: "usd" })
      expect(init.id).toMatch(/^mt_pay_/)
      const auth = await svc.authorizePayment({ data: init.data })
      expect(auth.status).toBe("captured")
      expect(typeof auth.data?.captured_at).toBe("string")
    } finally {
      process.env.NODE_ENV = originalEnv
    }
  })

  it("hides Stripe digital wallet label by default and enables it only when STRIPE_WALLETS_ENABLED=1", () => {
    expect(isStripeWalletsEnabled({})).toBe(false)
    expect(isStripeWalletsEnabled({ STRIPE_WALLETS_ENABLED: "0" })).toBe(false)
    expect(isStripeWalletsEnabled({ STRIPE_WALLETS_ENABLED: "false" })).toBe(false)
    expect(isStripeWalletsEnabled({ STRIPE_WALLETS_ENABLED: "true" })).toBe(false)
    expect(isStripeWalletsEnabled({ STRIPE_WALLETS_ENABLED: "1" })).toBe(true)

    const baseEnv = {
      NODE_ENV: "production",
      STRIPE_API_KEY: "sk_test_fixture",
      STRIPE_PUBLISHABLE_KEY: "pk_test_fixture",
      PAYPAL_CLIENT_ID: "paypal_fixture_client",
      PAYPAL_CLIENT_SECRET: "paypal_fixture_secret",
    }

    const defaultProviders = listEnabledPaymentProviders(baseEnv)
    expect(defaultProviders.find((p) => p.code === "stripe")?.label).toBe("Credit or Debit Card")
    expect(defaultProviders.find((p) => p.code === "paypal")?.label).toBe("PayPal")

    const disabledProviders = listEnabledPaymentProviders({
      ...baseEnv,
      STRIPE_WALLETS_ENABLED: "0",
    })
    expect(disabledProviders.find((p) => p.code === "stripe")?.label).toBe("Credit or Debit Card")
    expect(disabledProviders.find((p) => p.code === "paypal")?.label).toBe("PayPal")

    const enabledProviders = listEnabledPaymentProviders({
      ...baseEnv,
      STRIPE_WALLETS_ENABLED: "1",
    })
    expect(enabledProviders.find((p) => p.code === "stripe")?.label).toBe(
      "Card, Apple Pay or Google Pay"
    )
    expect(enabledProviders.find((p) => p.code === "paypal")?.label).toBe("PayPal")
  })

  it("wires STRIPE_WALLETS_ENABLED defaulting to 0 into prod compose and env examples", () => {
    const repoRoot = resolve(__dirname, "../../../../..")
    const compose = readFileSync(resolve(repoRoot, "infra/docker-compose.prod.yml"), "utf8")
    expect(compose.match(/STRIPE_WALLETS_ENABLED: \$\{STRIPE_WALLETS_ENABLED:-0\}/g)).toHaveLength(2)

    const backendEnvExample = readFileSync(resolve(repoRoot, "apps/backend/.env.example"), "utf8")
    expect(backendEnvExample).toContain("STRIPE_WALLETS_ENABLED=0")

    const prodEnvExample = readFileSync(resolve(repoRoot, "infra/.env.prod.example"), "utf8")
    expect(prodEnvExample).toContain("STRIPE_WALLETS_ENABLED=0")
  })
})
