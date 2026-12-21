import { describe, expect, it } from "vitest"
import { computeConfiguredTotal } from "../product-pricing"

const TIERS = [
  { min_qty: 2, percent_off: 5 },
  { min_qty: 3, percent_off: 10 },
  { min_qty: 5, percent_off: 15 },
]

describe("computeConfiguredTotal (sticky bar price reconciliation)", () => {
  it("equals unit price at qty 1 with no active price break", () => {
    const result = computeConfiguredTotal({
      unitPrice: 44.95,
      quantity: 1,
      quantityBreakTiers: TIERS,
    })
    expect(result.totalQuantity).toBe(1)
    expect(result.activeTier).toBeNull()
    expect(result.effectiveUnitPrice).toBe(44.95)
    expect(result.configuredTotal).toBe(44.95)
  })

  it("applies 5% price break at qty 2 and multiplies by quantity", () => {
    const result = computeConfiguredTotal({
      unitPrice: 44.95,
      quantity: 2,
      quantityBreakTiers: TIERS,
    })
    expect(result.totalQuantity).toBe(2)
    expect(result.activeTier?.percent_off).toBe(5)
    expect(result.effectiveUnitPrice).toBe(42.7)
    expect(result.configuredTotal).toBe(85.4)
  })

  it("applies 10% price break at qty 3 and includes group order rows", () => {
    const result = computeConfiguredTotal({
      unitPrice: 44.95,
      quantity: 2,
      groupItems: [{ unitPrice: 48.95, quantity: 1 }],
      quantityBreakTiers: TIERS,
    })
    expect(result.totalQuantity).toBe(3)
    expect(result.activeTier?.percent_off).toBe(10)
    expect(result.effectiveUnitPrice).toBe(40.46)
    expect(result.configuredTotal).toBe(124.98)
  })

  it("returns null totals when variant has no price", () => {
    const result = computeConfiguredTotal({
      unitPrice: null,
      quantity: 2,
      quantityBreakTiers: TIERS,
    })
    expect(result.effectiveUnitPrice).toBeNull()
    expect(result.configuredTotal).toBeNull()
  })
})
