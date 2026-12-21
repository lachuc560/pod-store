import { describe, expect, it } from "vitest"
import {
  selectSupplySourceFromList,
  type SupplySourceCandidate,
} from "../supply-selection"

function makeSource(overrides: Partial<SupplySourceCandidate>): SupplySourceCandidate {
  return {
    template_handle: "mug",
    variant_key: "Size=11 oz",
    supplier_code: "supplier-b",
    supplier_sku: "SKU-1",
    cost_minor: 700,
    currency: "USD",
    production_days_min: 2,
    production_days_max: 4,
    ship_from_country: "US",
    destination_countries: ["US", "CA"],
    priority: 1,
    active: true,
    supplier_active: true,
    placeholder: false,
    ...overrides,
  }
}

describe("selectSupplySourceFromList (T02-6)", () => {
  it("filters by active source, active supplier, and destination, then orders by priority, cost_minor, supplier_code", () => {
    const sources: SupplySourceCandidate[] = [
      // Inactive source with priority 1 (must be ignored)
      makeSource({ supplier_code: "inactive-src", priority: 1, cost_minor: 100, active: false }),
      // Inactive supplier with priority 1 (must be ignored)
      makeSource({
        supplier_code: "inactive-sup",
        priority: 1,
        cost_minor: 100,
        supplier_active: false,
      }),
      // Wrong destination (US only, not GB)
      makeSource({
        supplier_code: "us-only",
        priority: 1,
        cost_minor: 500,
        destination_countries: ["US"],
      }),
      // Eligible for GB, priority 2, higher cost
      makeSource({
        supplier_code: "sup-z",
        priority: 2,
        cost_minor: 900,
        destination_countries: ["US", "GB"],
      }),
      // Eligible for GB, priority 2, lower cost, supplier-b
      makeSource({
        supplier_code: "sup-b",
        priority: 2,
        cost_minor: 650,
        destination_countries: ["US", "GB"],
      }),
      // Eligible for GB, priority 2, same cost, supplier-a (wins tie-breaker!)
      makeSource({
        supplier_code: "sup-a",
        priority: 2,
        cost_minor: 650,
        destination_countries: ["US", "GB"],
      }),
    ]

    const forUs = selectSupplySourceFromList(sources, {
      templateHandle: "mug",
      variantKey: "Size=11 oz",
      destinationCountry: "US",
    })
    expect(forUs?.supplier_code).toBe("us-only")

    const forGb = selectSupplySourceFromList(sources, {
      templateHandle: "mug",
      variantKey: "Size=11 oz",
      destinationCountry: "GB",
    })
    expect(forGb?.supplier_code).toBe("sup-a")

    const forAu = selectSupplySourceFromList(sources, {
      templateHandle: "mug",
      variantKey: "Size=11 oz",
      destinationCountry: "AU",
    })
    expect(forAu).toBeNull()
  })
})
