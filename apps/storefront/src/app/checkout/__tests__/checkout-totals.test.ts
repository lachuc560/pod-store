import { describe, expect, it } from "vitest"
import { computeCheckoutDisplayTotals, findStandardShippingAmount } from "../checkout-totals"

const baseTotals = {
  subtotal: 34.95,
  discount_total: 0,
  shipping_total: 0,
  tax_total: 2.88,
  total: 37.83,
}

describe("checkout display totals", () => {
  it("adds the cart's standard shipping estimate before a method is chosen", () => {
    const out = computeCheckoutDisplayTotals({
      totals: baseTotals,
      shippingSelected: false,
      cartShippingEstimate: 5.95,
      standardOptionAmount: 5.95,
    })
    expect(out.shipping).toEqual({ kind: "estimate", amount: 5.95 })
    expect(out.total).toBe(43.78)
    expect(out.totalIsEstimate).toBe(true)
  })

  it("never shows a total below the cart's estimated total when nothing changed", () => {
    const cartSubtotal = 34.95
    const cartShipping = 5.95
    const cartTotal = Math.round((cartSubtotal + cartShipping) * 100) / 100
    for (const tax of [0, 0.01, 2.88, 5.94]) {
      const out = computeCheckoutDisplayTotals({
        totals: { ...baseTotals, tax_total: tax, total: Math.round((cartSubtotal + tax) * 100) / 100 },
        shippingSelected: false,
        cartShippingEstimate: cartShipping,
        standardOptionAmount: null,
      })
      expect(out.total).toBeGreaterThanOrEqual(cartTotal)
    }
  })

  it("shows Free when the cart met the threshold and the standard option is free", () => {
    // Backend prices the standard option with the cart's own rule, so both read 0.
    const out = computeCheckoutDisplayTotals({
      totals: baseTotals,
      shippingSelected: false,
      cartShippingEstimate: 0,
      standardOptionAmount: 0,
    })
    expect(out.shipping).toEqual({ kind: "estimate", amount: 0 })
    expect(out.total).toBe(37.83)
  })

  it("uses the session's standard price when a checkout change moved it", () => {
    // Cart qualified, then a discount code at checkout took it under the threshold.
    const out = computeCheckoutDisplayTotals({
      totals: baseTotals,
      shippingSelected: false,
      cartShippingEstimate: 0,
      standardOptionAmount: 5.95,
    })
    expect(out.shipping).toEqual({ kind: "estimate", amount: 5.95 })
    expect(out.total).toBe(43.78)
  })

  it("falls back to the cart estimate, then to unknown", () => {
    const fromCart = computeCheckoutDisplayTotals({
      totals: baseTotals,
      shippingSelected: false,
      cartShippingEstimate: 5.95,
      standardOptionAmount: null,
    })
    expect(fromCart.shipping).toEqual({ kind: "estimate", amount: 5.95 })
    const unknown = computeCheckoutDisplayTotals({
      totals: baseTotals,
      shippingSelected: false,
      cartShippingEstimate: null,
      standardOptionAmount: null,
    })
    expect(unknown.shipping).toEqual({ kind: "unknown" })
    expect(unknown.total).toBe(37.83)
  })

  it("shows the real shipping and total once a method is chosen", () => {
    const out = computeCheckoutDisplayTotals({
      totals: { ...baseTotals, shipping_total: 12.95, total: 50.78 },
      shippingSelected: true,
      cartShippingEstimate: 5.95,
      standardOptionAmount: 5.95,
    })
    expect(out.shipping).toEqual({ kind: "selected", amount: 12.95 })
    expect(out.total).toBe(50.78)
    expect(out.totalIsEstimate).toBe(false)
  })

  it("finds the standard option by code, then by name", () => {
    expect(
      findStandardShippingAmount([
        { code: "premium", name: "Premium Shipping", amount: 12.95 },
        { code: "standard", name: "Standard Shipping", amount: 5.95 },
      ])
    ).toBe(5.95)
    expect(
      findStandardShippingAmount([
        { name: "Express", amount: 12.95 },
        { name: "Tracked delivery", amount: 4.5 },
      ])
    ).toBe(4.5)
    expect(findStandardShippingAmount([])).toBeNull()
  })
})
