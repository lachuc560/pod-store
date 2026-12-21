import { describe, expect, it } from "vitest"
import {
  buildFilterUrl,
  calculateSavingsPercent,
  clearAllFilters,
  countActiveFilters,
  formatShipFrom,
  hasActiveFiltersOrSort,
  parseListingFilters,
  productHref,
  toggleMultiFilter,
} from "../filters"

describe("listing filter URL logic", () => {
  it("parses multi-value params, defaults, and clamps invalid values", () => {
    const state = parseListingFilters({
      q: "  mom ",
      recipient: "mom,grandparents",
      occasion: ["mothers", "birthday"],
      price: "20-35",
      sort: "price_asc",
      page: "3",
      limit: "40",
    })

    expect(state).toEqual({
      q: "mom",
      type: [],
      recipient: ["mom", "grandparents"],
      occasion: ["mothers", "birthday"],
      interest: [],
      style: [],
      colour: [],
      ship_from: [],
      price: "20-35",
      sort: "price_asc",
      page: 3,
      limit: 40,
    })

    const fallback = parseListingFilters({ page: "-2", limit: "999", sort: "bogus" })
    expect(fallback.page).toBe(1)
    expect(fallback.limit).toBe(20)
    expect(fallback.sort).toBe("featured")
  })

  it("toggles multi-value filters and resets page to 1", () => {
    const start = parseListingFilters({ recipient: "mom", page: "3" })
    const added = toggleMultiFilter(start, "recipient", "dad")
    expect(added).toEqual({ recipient: ["mom", "dad"], page: 1 })

    const urlAdded = buildFilterUrl("/shop/mug", start, added)
    expect(urlAdded).toBe("/shop/mug?recipient=mom%2Cdad")

    const afterAdd = parseListingFilters({ recipient: "mom,dad" })
    const removed = toggleMultiFilter(afterAdd, "recipient", "mom")
    expect(buildFilterUrl("/shop/mug", afterAdd, removed)).toBe("/shop/mug?recipient=dad")
  })

  it("preserves q and limit while clearing filters", () => {
    const current = parseListingFilters({
      q: "garden",
      recipient: "mom",
      ship_from: "US",
      price: "under-20",
      sort: "newest",
      page: "2",
      limit: "60",
    })

    expect(countActiveFilters(current)).toBe(3)
    const cleared = clearAllFilters(current)
    expect(countActiveFilters(cleared)).toBe(0)
    expect(buildFilterUrl("/search", cleared)).toBe("/search?q=garden&sort=newest&limit=60")
  })

  it("detects when noindex should apply for any filter or sort", () => {
    expect(hasActiveFiltersOrSort(parseListingFilters({}))).toBe(false)
    expect(hasActiveFiltersOrSort(parseListingFilters({ sort: "price_desc" }))).toBe(true)
    expect(hasActiveFiltersOrSort(parseListingFilters({ ship_from: "US" }))).toBe(true)
    expect(hasActiveFiltersOrSort(parseListingFilters({ price: "under-20" }))).toBe(true)
  })

  it("formats product href, savings percent, and ship-from labels", () => {
    expect(productHref({ id: "prod_123", handle: "garden-mug" })).toBe("/garden-mug-pprod_123")
    expect(calculateSavingsPercent(19.95, 24.95)).toBe(20)
    expect(calculateSavingsPercent(19.95, 19.95)).toBeNull()
    expect(calculateSavingsPercent(19.95, null)).toBeNull()
    expect(formatShipFrom("US")).toBe("Ships from US")
    expect(formatShipFrom("VN")).toBe("Ships from Vietnam")
  })
})
