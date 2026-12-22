import { resolve } from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { quoteStandardShipping } from "../cart-quote"
import {
  clearDeliveryCaches,
  computeDeliveryEstimate,
  loadShippingTable,
} from "../delivery-estimate"

const REPO_DATA_DIR = resolve(process.cwd(), "../../data")

describe("data/shipping.json Merchize US alignment (3.2)", () => {
  beforeEach(() => {
    clearDeliveryCaches()
  })

  it("keeps free_shipping_threshold placeholder:true while finalizing US standard rate and transit", () => {
    const table = loadShippingTable(REPO_DATA_DIR) as unknown as Record<string, unknown>
    expect(table.placeholder).not.toBe(true)

    expect(table.free_shipping_threshold).toEqual({
      amount: 75,
      currency: "USD",
      placeholder: true,
    })

    const typed = loadShippingTable(REPO_DATA_DIR)
    expect(typed.rates?.US).toEqual({
      standard: 6.95,
      premium: 14.95,
      currency: "USD",
    })
    expect(typed.rates?.US?.placeholder).not.toBe(true)

    for (const country of ["CA", "GB", "AU"] as const) {
      expect(typed.rates?.[country]?.placeholder).toBe(true)
    }

    const standardMethod = typed.methods?.find((m) => m.code === "standard")
    const premiumMethod = typed.methods?.find((m) => m.code === "premium")
    expect(standardMethod).toBeDefined()
    expect(standardMethod?.placeholder).not.toBe(true)
    expect(premiumMethod?.placeholder).toBe(true)

    expect(typed.transit_days.US?.US).toEqual({ min: 3, max: 6 })
    expect(typed.transit_days.VN?.US).toEqual({ min: 7, max: 12 })
  })

  it("computes non-placeholder US delivery estimates and standard quote from data/shipping.json", () => {
    const table = loadShippingTable(REPO_DATA_DIR)

    const usEstimate = computeDeliveryEstimate({
      shipFrom: "US",
      destinationCountry: "US",
      productionDaysMin: 1,
      productionDaysMax: 3,
      sourcePlaceholder: false,
      shippingTable: table,
      holidays: [],
      nonWorkingDays: [],
      now: new Date("2026-12-03T15:00:00Z"),
    })
    expect(usEstimate).not.toBeNull()
    expect(usEstimate!.placeholder).toBe(false)
    expect(usEstimate!.shipping_rate).toEqual({
      standard: 6.95,
      premium: 14.95,
      currency: "USD",
      placeholder: false,
    })
    expect(usEstimate!.options?.[0]).toMatchObject({
      code: "standard",
      price: 6.95,
      placeholder: false,
    })
    expect(usEstimate!.options?.[1]).toMatchObject({
      code: "premium",
      price: 14.95,
      placeholder: true,
    })

    const vnEstimate = computeDeliveryEstimate({
      shipFrom: "VN",
      destinationCountry: "US",
      productionDaysMin: 1,
      productionDaysMax: 3,
      sourcePlaceholder: false,
      shippingTable: table,
      holidays: [],
      nonWorkingDays: [],
      now: new Date("2026-12-03T15:00:00Z"),
    })
    expect(vnEstimate).not.toBeNull()
    expect(vnEstimate!.placeholder).toBe(false)
    expect(vnEstimate!.transit_days).toEqual({ min: 7, max: 12 })

    const under = quoteStandardShipping(
      { itemsAfterDiscount: 74.99, currency: "USD", country: "US", itemCount: 1 },
      REPO_DATA_DIR
    )
    expect(under.amount).toBe(6.95)
    expect(under.free).toBe(false)

    const atThreshold = quoteStandardShipping(
      { itemsAfterDiscount: 75, currency: "USD", country: "US", itemCount: 1 },
      REPO_DATA_DIR
    )
    expect(atThreshold.amount).toBe(0)
    expect(atThreshold.free).toBe(true)
  })
})
