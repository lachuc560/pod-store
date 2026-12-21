import { describe, expect, it } from "vitest"
import {
  type BadgeCandidateInput,
  type BadgesConfig,
  computeBadgesForCatalog,
  computeBestsellerProductIds,
  extractColourSwatches,
  extractOptionHint,
  isSeasonalBadgeActive,
} from "../product-badges"

const NOW = new Date("2026-12-03T12:00:00Z")
const OLD_PUBLISHED = new Date("2026-09-01T12:00:00Z").getTime()
const RECENT_PUBLISHED = new Date("2026-11-25T12:00:00Z").getTime()

const CONFIG: BadgesConfig = {
  bestsellerMinOrders: 5,
  popularMinCarts: 5,
  newDays: 21,
  seasonal: [
    {
      label: "Holiday pick",
      occasion: "christmas",
      startDate: "2026-11-01",
      endDate: "2026-12-25",
    },
  ],
}

describe("product-badges priority and thresholds", () => {
  it("enforces priority: Sample design > Bestseller > Popular now > New > Seasonal", () => {
    const items: BadgeCandidateInput[] = [
      {
        id: "prod_demo",
        product_type: "mug",
        demo: true,
        orders_30d: 99,
        carts_7d: 50,
        published_at: RECENT_PUBLISHED,
        occasion: ["christmas"],
      },
      {
        id: "prod_bestseller",
        product_type: "mug",
        demo: false,
        orders_30d: 12,
        carts_7d: 10,
        published_at: RECENT_PUBLISHED,
        occasion: ["christmas"],
      },
      {
        id: "prod_popular",
        product_type: "mug",
        demo: false,
        orders_30d: 4,
        carts_7d: 5,
        published_at: RECENT_PUBLISHED,
        occasion: ["christmas"],
      },
      {
        id: "prod_new",
        product_type: "mug",
        demo: false,
        orders_30d: 0,
        carts_7d: 4,
        published_at: RECENT_PUBLISHED,
        occasion: ["christmas"],
      },
      {
        id: "prod_seasonal",
        product_type: "mug",
        demo: false,
        orders_30d: 0,
        carts_7d: 0,
        published_at: OLD_PUBLISHED,
        occasion: ["christmas"],
      },
      {
        id: "prod_none",
        product_type: "mug",
        demo: false,
        orders_30d: 0,
        carts_7d: 0,
        published_at: OLD_PUBLISHED,
        occasion: ["birthday"],
      },
    ]

    // Note: prod_demo has highest orders_30d among 6 mugs (top 10% -> 1 slot).
    // Give prod_bestseller its own type with 1 item so it qualifies as top 10% for Bestseller.
    items[1] = { ...items[1], product_type: "ornament" }

    const badges = computeBadgesForCatalog(items, CONFIG, NOW)
    expect(badges.get("prod_demo")).toEqual({ kind: "sample", label: "Sample design" })
    expect(badges.get("prod_bestseller")).toEqual({ kind: "bestseller", label: "Bestseller" })
    expect(badges.get("prod_popular")).toEqual({ kind: "popular", label: "Popular now" })
    expect(badges.get("prod_new")).toEqual({ kind: "new", label: "New" })
    expect(badges.get("prod_seasonal")).toEqual({ kind: "seasonal", label: "Holiday pick" })
    expect(badges.get("prod_none")).toBeNull()
  })

  it("limits Bestseller to top 10 percent per product type and enforces minOrders", () => {
    // 12 mugs -> ceil(12 * 0.1) = 2 bestseller slots
    const mugs = Array.from({ length: 12 }, (_, idx) => ({
      id: `mug_${String(idx + 1).padStart(2, "0")}`,
      product_type: "mug",
      orders_30d: idx < 4 ? 20 - idx * 3 : 2, // 20, 17, 14, 11, then 2...
    }))

    const winners = computeBestsellerProductIds(mugs, 5)
    expect([...winners].sort()).toEqual(["mug_01", "mug_02"])

    // Below threshold -> none win even if highest in type
    const lowOrders = [
      { id: "plaque_01", product_type: "plaque", orders_30d: 4 },
      { id: "plaque_02", product_type: "plaque", orders_30d: 2 },
    ]
    expect(computeBestsellerProductIds(lowOrders, 5).size).toBe(0)
  })

  it("applies seasonal badge only inside startDate..endDate inclusive", () => {
    const seasonalEntry = CONFIG.seasonal[0]
    expect(isSeasonalBadgeActive(seasonalEntry, new Date("2026-10-31T23:59:59Z"))).toBe(false)
    expect(isSeasonalBadgeActive(seasonalEntry, new Date("2026-11-01T00:00:00Z"))).toBe(true)
    expect(isSeasonalBadgeActive(seasonalEntry, new Date("2026-12-25T23:59:59Z"))).toBe(true)
    expect(isSeasonalBadgeActive(seasonalEntry, new Date("2026-12-26T00:00:00Z"))).toBe(false)

    const items: BadgeCandidateInput[] = [
      {
        id: "orn_1",
        product_type: "ornament",
        orders_30d: 0,
        carts_7d: 0,
        published_at: OLD_PUBLISHED,
        occasion: ["christmas"],
      },
    ]
    const afterHoliday = computeBadgesForCatalog(items, CONFIG, new Date("2026-12-27T12:00:00Z"))
    expect(afterHoliday.get("orn_1")).toBeNull()
  })

  it("extracts color swatches and concise option hints from option axes and personalizer fields", () => {
    const apparelSwatches = extractColourSwatches({
      optionAxes: [
        { name: "Size", values: ["S", "M", "L", "XL", "2XL", "3XL"] },
        {
          name: "Color",
          values: ["Black", "White", "Heather Gray", "Navy", "Forest Green", "Sand"],
        },
      ],
    })
    expect(apparelSwatches).toHaveLength(6)
    expect(apparelSwatches[0]).toEqual({ label: "Black", color: "#1f2328" })

    const inkSwatches = extractColourSwatches({
      optionAxes: [{ name: "Size", values: ["11 oz", "15 oz"] }],
      personaliserFields: [
        {
          id: "ink",
          type: "choice",
          display: "swatch",
          label: "Ink color",
          options: [
            { label: "Ink black", value: "#2b2623" },
            { label: "Berry", value: "#8c2f39" },
            { label: "Forest", value: "#2f5d4a" },
          ],
        },
      ],
    })
    expect(inkSwatches).toEqual([
      { label: "Ink black", color: "#2b2623" },
      { label: "Berry", color: "#8c2f39" },
      { label: "Forest", color: "#2f5d4a" },
    ])

    const hint = extractOptionHint({
      optionAxes: [{ name: "Size", values: ["3 in", "4 in"] }],
      personaliserFields: [
        {
          id: "font",
          type: "list",
          label: "Lettering",
          options: [
            { label: "Script", value: "script" },
            { label: "Classic serif", value: "serif" },
            { label: "Handwritten", value: "hand" },
          ],
        },
      ],
    })
    expect(hint).toBe("2 sizes, 3 lettering styles")
  })
})
