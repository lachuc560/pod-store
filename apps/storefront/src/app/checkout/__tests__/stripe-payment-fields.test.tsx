import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { destroyStripePaymentElement } from "../StripePaymentFields"

describe("StripePaymentFields teardown", () => {
  it("ignores errors thrown by payment.destroy() when unmounting mid-init or switching to PayPal", () => {
    const destroy = vi.fn(() => {
      throw new Error("IntegrationError: Element already destroyed")
    })

    expect(() => destroyStripePaymentElement({ destroy })).not.toThrow()
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(() => destroyStripePaymentElement(null)).not.toThrow()
  })

  it("uses destroyStripePaymentElement in StripePaymentFields cleanup", () => {
    const src = readFileSync(
      join(process.cwd(), "src/app/checkout/StripePaymentFields.tsx"),
      "utf8"
    )
    expect(src).toContain("destroy = () => destroyStripePaymentElement(payment)")
  })
})
