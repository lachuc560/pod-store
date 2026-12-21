import { describe, expect, it } from "vitest"
import { parseListingFilters } from "@/lib/filters"
import type { SearchProductHit, SearchResult } from "@/lib/search"
import {
  buildListingFacts,
  buildQuickFilterChips,
  isZeroResults,
  popularRowHeading,
  resolveListingHeading,
} from "../listing-state"

function hit(overrides: Partial<SearchProductHit> = {}): SearchProductHit {
  return {
    id: "prod_1",
    handle: "mug",
    title: "Mug",
    product_type: "mug",
    price_min: 19.95,
    compare_at_price: null,
    thumbnail: null,
    ...overrides,
  }
}

function result(hits: SearchProductHit[]): SearchResult {
  return {
    ok: true,
    data: {
      hits,
      total: hits.length,
      page: 1,
      limit: 24,
      has_more: false,
      total_is_exact: true,
      facets: {},
    },
  }
}

describe("zero-results state", () => {
  it("is zero results only for a successful search with no hits", () => {
    expect(isZeroResults(result([]))).toBe(true)
    expect(isZeroResults(result([hit()]))).toBe(false)
    expect(isZeroResults({ ok: false, error: "down" })).toBe(false)
  })

  it("leads with the typed query when a search finds nothing", () => {
    expect(resolveListingHeading('Results for "zzq"', "zzq", true)).toBe('No results for "zzq"')
    expect(resolveListingHeading('Results for "mug"', "mug", false)).toBe('Results for "mug"')
    expect(resolveListingHeading("Mugs", "", true)).toBe("Mugs")
    expect(resolveListingHeading("Mugs", "   ", true)).toBe("Mugs")
  })

  it('claims "Bestsellers" only when the row has recorded orders', () => {
    expect(popularRowHeading([hit({ orders_30d: 3 }), hit({ id: "b" })])).toBe("Bestsellers")
    expect(popularRowHeading([hit(), hit({ id: "b", orders_30d: 0 })])).toBe("Popular gifts")
    expect(popularRowHeading([])).toBe("Popular gifts")
  })
})

describe("listing facts line", () => {
  it("does not repeat the design count and marks all-personalized listings", () => {
    const facts = buildListingFacts([hit({ is_personalised: true })], {})
    expect(facts.map((f) => f.id)).toEqual(["personalised"])
    expect(facts[0].text).toBe("Personalized free")
  })

  it("is empty when nothing is true for every product", () => {
    expect(buildListingFacts([hit(), hit({ id: "b", is_personalised: true })], {})).toEqual([])
    expect(buildListingFacts([], {})).toEqual([])
  })
})

describe("desktop quick filter chips", () => {
  const facets = { recipient: { mom: 9, dad: 7, grandma: 4, teacher: 2, nurse: 1 } }

  it("offers the top recipients by count and every price band", () => {
    const chips = buildQuickFilterChips(facets, parseListingFilters({}), [])
    expect(chips.filter((c) => c.key === "recipient").map((c) => c.value)).toEqual([
      "mom",
      "dad",
      "grandma",
      "teacher",
    ])
    expect(chips.filter((c) => c.key === "price").map((c) => c.value)).toEqual([
      "under-20",
      "20-35",
      "35+",
    ])
  })

  it("keeps a selected recipient visible even outside the top four, and marks selection", () => {
    const filters = parseListingFilters({ recipient: "nurse", price: "20-35" })
    const chips = buildQuickFilterChips(facets, filters, [])
    const nurse = chips.find((c) => c.value === "nurse")
    expect(nurse?.selected).toBe(true)
    expect(chips.find((c) => c.value === "20-35")?.selected).toBe(true)
    expect(chips.find((c) => c.value === "mom")?.selected).toBe(false)
  })

  it("leaves out recipients on a page locked to one recipient", () => {
    const chips = buildQuickFilterChips(facets, parseListingFilters({}), ["recipient"])
    expect(chips.some((c) => c.key === "recipient")).toBe(false)
  })
})
