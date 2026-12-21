import { describe, expect, it } from "vitest"
import { captureAuthorizedPayments } from "../capture-payments"
import { isPaymentNotApprovedError } from "../checkout-errors"
import { toClientPayment } from "../client-payment"
import { PAYPAL_PROVIDER_ID, STRIPE_PROVIDER_ID } from "../payment-config"
import { validateProductionStartupConfig } from "../startup-config"

const container = { resolve: () => undefined } as never

describe("capturing authorized payments", () => {
  it("keeps going after one failure and reports it", async () => {
    const rows = ["pay_1", "pay_2", "pay_3"].map((payment_id) => ({
      payment_id,
      order_id: `order_${payment_id}`,
      provider_id: STRIPE_PROVIDER_ID,
      authorized_at: new Date(),
    }))
    const errors: string[] = []
    const result = await captureAuthorizedPayments(container, {
      list: async () => rows,
      capture: async (id) => {
        if (id === "pay_2") throw new Error("card network down")
      },
      logger: { error: (m) => errors.push(m) },
    })
    expect(result).toMatchObject({ found: 3, captured: 2 })
    expect(result.failed).toEqual([
      { payment_id: "pay_2", order_id: "order_pay_2", error: "card network down" },
    ])
    expect(errors[0]).toContain("order_pay_2")
  })
})

describe("what the browser receives", () => {
  const env = { STRIPE_API_KEY: "stripe_fixture", STRIPE_PUBLISHABLE_KEY: "pk_fixture" }

  it("passes only the client secret and the public key for a card", () => {
    expect(
      toClientPayment(STRIPE_PROVIDER_ID, { client_secret: "pi_1_secret_2", customer: "cus_1" }, env)
    ).toEqual({ provider: "stripe", client_secret: "pi_1_secret_2", publishable_key: "pk_fixture" })
  })

  it("sends shoppers only to paypal.com", () => {
    const prod = { ...env, NODE_ENV: "production" }
    const to = (approve_url: string) => toClientPayment(PAYPAL_PROVIDER_ID, { approve_url }, prod)
    expect(to("https://www.paypal.com/checkoutnow?token=1")).not.toBeNull()
    expect(to("https://www.sandbox.paypal.com/checkoutnow?token=1")).not.toBeNull()
    expect(to("https://paypal.com.evil.example/x")).toBeNull()
    expect(to("http://localhost:59190/x")).toBeNull()
  })
})

describe("payment errors", () => {
  it("recognises Medusa's unapproved-session error and nothing else", () => {
    expect(
      isPaymentNotApprovedError(new Error("Session: payses_01 was not authorized with the provider."))
    ).toBe(true)
    expect(isPaymentNotApprovedError(new Error("Cart not found."))).toBe(false)
    // The Redis workflow engine returns plain objects, not Error instances.
    expect(
      isPaymentNotApprovedError({ message: "Session: payses_01 was not authorized with the provider." })
    ).toBe(true)
  })
})

describe("production refuses half a payment configuration", () => {
  const messages = (env: Record<string, string>) => {
    const result = validateProductionStartupConfig({ NODE_ENV: "production", ...env })
    return (result.ok ? [] : result.issues)
      .filter((i) => i.code === "incomplete_payment_config")
      .map((i) => i.message)
  }
  const stripe = { STRIPE_API_KEY: ["sk", "live", "x"].join("_") }

  it("names what is missing for Stripe", () => {
    expect(messages(stripe)[0]).toMatch(/STRIPE_PUBLISHABLE_KEY.*STRIPE_WEBHOOK_SECRET/)
    expect(
      messages({ ...stripe, STRIPE_PUBLISHABLE_KEY: "pk_live_x", STRIPE_WEBHOOK_SECRET: "w" })
    ).toEqual([])
  })

  it("rejects a live key paired with a test key", () => {
    expect(
      messages({ ...stripe, STRIPE_PUBLISHABLE_KEY: "pk_test_x", STRIPE_WEBHOOK_SECRET: "w" })[0]
    ).toMatch(/both be/)
  })

  it("needs the PayPal webhook id and the shop address", () => {
    expect(messages({ PAYPAL_CLIENT_ID: "a", PAYPAL_CLIENT_SECRET: "b" })[0]).toMatch(
      /PAYPAL_WEBHOOK_ID and STOREFRONT_URL/
    )
  })
})
