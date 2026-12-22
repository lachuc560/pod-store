import { describe, expect, it } from "vitest"
import { getAvailableSortOptions, parseListingFilters } from "../filters"
import { loadAllGiftGuides, parseGiftGuideMarkdown } from "../guides"
import {
  buildProductTypeTiles,
  buildSeasonalShortcuts,
  computeCountdownParts,
  resolveThemedGiftBlocks,
  shouldShowPromoBanner,
} from "../home-visibility"
import { normalizeRegionsResponse, resolveActiveRegion } from "../regions"
import type { SearchProductHit } from "../search"
import type { CategoriesData, HomeConfig } from "../site-data"
import { mergeWishlistIds, normalizeWishlistIds } from "../wishlist"

function makeHit(overrides: Partial<SearchProductHit>): SearchProductHit {
  return {
    id: "prod_1",
    handle: "sample-mug",
    title: "Sample Mug",
    product_type: "mug",
    price_min: 19.95,
    compare_at_price: null,
    thumbnail: "/img/garden-sales.jpg",
    recipient: [],
    occasion: [],
    interest: [],
    style: [],
    ...overrides,
  }
}

describe("T12 home section visibility rules", () => {
  const categories: CategoriesData = {
    groups: [
      {
        name: "Personalized gifts",
        slug: "personalized-gifts",
        description: "Gifts",
        types: [
          { type: "mug", name: "Mugs", slug: "mugs" },
          { type: "ornament", name: "Ornaments", slug: "ornaments" },
          { type: "keychain", name: "Keychains", slug: "keychains" },
        ],
      },
    ],
  }

  it("includes only product types with published products and thumbnails", () => {
    const hits = [
      makeHit({ id: "p1", product_type: "mug", thumbnail: "/img/garden-sales.jpg" }),
      makeHit({ id: "p2", product_type: "mug", thumbnail: "/img/dadmug-sales.jpg" }),
      makeHit({ id: "p3", product_type: "ornament", thumbnail: null }),
    ]
    const tiles = buildProductTypeTiles(categories, hits)
    expect(tiles).toHaveLength(1)
    expect(tiles[0]?.type).toBe("mug")
    expect(tiles[0]?.count).toBe(2)
  })

  it("computes seasonal countdown parts before end date and hides after end date", () => {
    const end = "2026-12-20T23:59:59Z"
    const before = computeCountdownParts(end, Date.parse("2026-12-18T21:29:59Z"))
    expect(before.active).toBe(true)
    expect(before.days).toBe(2)
    expect(before.hours).toBe(2)
    expect(before.minutes).toBe(30)

    const after = computeCountdownParts(end, Date.parse("2026-12-21T00:00:00Z"))
    expect(after.active).toBe(false)
  })

  it("shows themed gift blocks only when at least 2 matching products exist", () => {
    const homeConfig: HomeConfig = {
      seasonalShortcuts: [
        { productType: "ornament", label: "Ornaments", href: "/shop/ornament" },
        { productType: "mug", label: "Mugs", href: "/shop/mug" },
      ],
      themedBlocks: [
        {
          id: "couples",
          title: "Gifts for couples",
          subtitle: "Couples gifts",
          linkLabel: "Shop couples",
          href: "/explore/couples",
          leadProductHandle: "plaque-plaque",
          tags: { recipient: ["couples"] },
        },
        {
          id: "pets",
          title: "Gifts for pet people",
          subtitle: "Pet gifts",
          linkLabel: "Shop pets",
          href: "/explore/pets",
          leadProductHandle: "pillow-pillow",
          tags: { recipient: ["pets"] },
        },
      ],
    }

    const hits = [
      makeHit({
        id: "p_plaque",
        handle: "plaque-plaque",
        title: "Couple Plaque",
        product_type: "plaque",
        thumbnail: "/img/plaque-sales.jpg",
        recipient: ["couples"],
      }),
      makeHit({
        id: "p_light",
        handle: "couplelight-light",
        title: "Couple Night Light",
        product_type: "light",
        thumbnail: "/img/couplelight-sales.jpg",
        recipient: ["couples"],
      }),
      makeHit({
        id: "p_canvas",
        handle: "anniv-canvas",
        title: "Anniversary Canvas",
        product_type: "canvas",
        thumbnail: "/img/anniv-sales.jpg",
        recipient: ["couples"],
      }),
      // Only 1 pet product -> pets block must be hidden!
      makeHit({
        id: "p_pet1",
        handle: "pillow-pillow",
        title: "Pet Pillow",
        product_type: "pillow",
        thumbnail: "/img/pillow-sales.jpg",
        recipient: ["pets"],
      }),
    ]

    const resolved = resolveThemedGiftBlocks(homeConfig, hits)
    expect(resolved).toHaveLength(1)
    expect(resolved[0]?.id).toBe("couples")
    expect(resolved[0]?.leadImage).toBe("/img/plaque-sales.jpg")
    expect(resolved[0]?.products).toHaveLength(2)

    const shortcuts = buildSeasonalShortcuts(homeConfig, [
      makeHit({ id: "p_mug", product_type: "mug", thumbnail: "/img/garden-sales.jpg" }),
    ])
    expect(shortcuts).toHaveLength(1)
    expect(shortcuts[0]?.productType).toBe("mug")
  })
})

describe("T12 sort availability", () => {
  it("offers extra sorts only when backed by data", () => {
    const baseOnly = getAvailableSortOptions([])
    expect(baseOnly.map((o) => o.value)).toEqual([
      "featured",
      "newest",
      "price_asc",
      "price_desc",
    ])

    const withDiscountAndBest = getAvailableSortOptions(["best_selling", "top_discount"])
    expect(withDiscountAndBest.map((o) => o.value)).toEqual([
      "featured",
      "newest",
      "price_asc",
      "price_desc",
      "best_selling",
      "top_discount",
    ])
    expect(withDiscountAndBest.some((o) => o.value === "most_viewed")).toBe(false)

    const parsed = parseListingFilters({ sort: "top_discount" })
    expect(parsed.sort).toBe("top_discount")
  })
})

describe("T12 wishlist merge", () => {
  it("merges remote and guest wishlist ids without duplicates and preserves order", () => {
    const merged = mergeWishlistIds(
      ["prod_a111", "prod_b222"],
      ["prod_b222", "prod_c333", "prod_a111", "prod_d444"]
    )
    expect(merged).toEqual(["prod_a111", "prod_b222", "prod_c333", "prod_d444"])
  })

  it("drops invalid ids and handles empty lists", () => {
    expect(normalizeWishlistIds(["", "bad", "prod_valid_123", 42, "prod_valid_123"])).toEqual([
      "prod_valid_123",
    ])
    expect(mergeWishlistIds([], ["prod_guest_1"])).toEqual(["prod_guest_1"])
  })
})

describe("T12 promo banner visibility", () => {
  const promo = {
    code: "WELCOME10",
    text: "Save 10% with WELCOME10.",
    start: "2026-01-01T00:00:00Z",
    end: "2026-12-31T23:59:59Z",
    placeholder: true,
  }

  it("shows banner only when active in Medusa and within the start/end window", () => {
    expect(
      shouldShowPromoBanner({
        promo,
        activeInMedusa: true,
        now: new Date("2026-12-03T12:00:00Z"),
      })
    ).toBe(true)

    expect(
      shouldShowPromoBanner({
        promo,
        activeInMedusa: false,
        now: new Date("2026-12-03T12:00:00Z"),
      })
    ).toBe(false)

    expect(
      shouldShowPromoBanner({
        promo,
        activeInMedusa: true,
        now: new Date("2027-01-02T00:00:00Z"),
      })
    ).toBe(false)

    expect(
      shouldShowPromoBanner({
        promo,
        activeInMedusa: true,
        now: new Date("2025-12-31T00:00:00Z"),
      })
    ).toBe(false)

    expect(shouldShowPromoBanner({ promo: null, activeInMedusa: true })).toBe(false)
  })
})

describe("T12 gift guides and regions", () => {
  it("loads the three finalized gift guides with 150-250 words each and parses DRAFT headers", () => {
    const sampleDraft = parseGiftGuideMarkdown(
      "draft-sample",
      "---\ntitle: Sample\n---\n\nDRAFT: needs owner review\n\n# Sample\n\nBody text.\n"
    )
    expect(sampleDraft.isDraft).toBe(true)
    expect(sampleDraft.draftNotice).toBe("DRAFT: needs owner review")

    const guides = loadAllGiftGuides()
    expect(guides).toHaveLength(3)
    for (const g of guides) {
      expect(g.isDraft).toBe(false)
      expect(g.cover.startsWith("/img/")).toBe(true)
      expect(g.tags.length).toBeGreaterThan(0)
      expect(g.wordCount).toBeGreaterThanOrEqual(150)
      expect(g.wordCount).toBeLessThanOrEqual(250)
    }
  })

  it("normalizes regions and resolves default US selection", () => {
    const regions = normalizeRegionsResponse({
      regions: [
        {
          id: "reg_us",
          name: "United States",
          currency_code: "usd",
          countries: [{ iso_2: "us", display_name: "United States" }],
        },
      ],
    })
    expect(regions).toHaveLength(1)
    const active = resolveActiveRegion(regions)
    expect(active.label).toBe("United States (USD)")
    expect(active.countryCode).toBe("US")
  })
})
