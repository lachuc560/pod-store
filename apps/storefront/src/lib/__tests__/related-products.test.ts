import { describe, expect, it } from "vitest"
import { formatMeasurementCell } from "@/components/product/SizeChartDialog"
import { buildRelatedSearchTiles, rankRelatedProducts } from "@/lib/related-products"
import type { SearchProductHit } from "@/lib/search"
import type { CategoriesData } from "@/lib/site-data"

function makeHit(overrides: Partial<SearchProductHit> & { id: string }): SearchProductHit {
  return {
    handle: overrides.id,
    title: `Product ${overrides.id}`,
    product_type: "mug",
    price_min: 19.95,
    compare_at_price: null,
    thumbnail: "/img/garden-sales.jpg",
    recipient: [],
    occasion: [],
    interest: [],
    style: [],
    demo: false,
    ...overrides,
  }
}

describe("rankRelatedProducts", () => {
  it("excludes current product and demo items, ranking by shared design tags then same product_type", () => {
    const candidates: SearchProductHit[] = [
      makeHit({ id: "prod_current", product_type: "mug", recipient: ["mom"], occasion: ["christmas"] }),
      makeHit({ id: "prod_demo", product_type: "mug", recipient: ["mom"], occasion: ["christmas"], demo: true }),
      makeHit({ id: "prod_same_type_no_tags", product_type: "mug" }),
      makeHit({ id: "prod_1_tag_other_type", product_type: "ornament", occasion: ["christmas"] }),
      makeHit({ id: "prod_2_tags_other_type", product_type: "blanket", recipient: ["mom"], occasion: ["christmas"] }),
      makeHit({ id: "prod_2_tags_same_type", product_type: "mug", recipient: ["mom"], occasion: ["christmas"] }),
      makeHit({ id: "prod_unrelated", product_type: "poster", recipient: ["dad"] }),
    ]

    const ranked = rankRelatedProducts({
      currentId: "prod_current",
      currentProductType: "mug",
      currentTags: { recipient: ["mom"], occasion: ["christmas"] },
      candidates,
      limit: 8,
    })

    expect(ranked.map((r) => r.id)).toEqual([
      "prod_2_tags_same_type",
      "prod_2_tags_other_type",
      "prod_1_tag_other_type",
      "prod_same_type_no_tags",
      "prod_unrelated",
    ])
  })

  it("respects the limit and deduplicates candidate ids", () => {
    const candidates = [
      makeHit({ id: "p1", recipient: ["mom"] }),
      makeHit({ id: "p1", recipient: ["mom"] }),
      makeHit({ id: "p2", recipient: ["mom"] }),
      makeHit({ id: "p3", recipient: ["mom"] }),
    ]
    const ranked = rankRelatedProducts({
      currentId: "p0",
      currentProductType: "mug",
      currentTags: { recipient: ["mom"] },
      candidates,
      limit: 2,
    })
    expect(ranked).toHaveLength(2)
    expect(ranked.map((r) => r.id)).toEqual(["p1", "p2"])
  })
})

describe("buildRelatedSearchTiles", () => {
  const categories: CategoriesData = {
    groups: [
      {
        name: "Personalized gifts",
        slug: "personalized-gifts",
        description: "Gifts",
        types: [
          { type: "mug", name: "Custom Mugs", slug: "mug" },
          { type: "ornament", name: "Ornaments", slug: "ornament" },
        ],
      },
    ],
  }

  it("includes only destinations with at least 3 published products", () => {
    const catalogHits: SearchProductHit[] = [
      makeHit({ id: "m1", product_type: "mug", occasion: ["christmas"], recipient: ["mom"] }),
      makeHit({ id: "m2", product_type: "mug", occasion: ["christmas"], recipient: ["mom"] }),
      makeHit({ id: "m3", product_type: "mug", occasion: ["christmas"], recipient: ["dad"] }),
      makeHit({ id: "o1", product_type: "ornament", occasion: ["anniversary"] }),
      makeHit({ id: "o2", product_type: "ornament", occasion: ["anniversary"] }),
    ]

    const tiles = buildRelatedSearchTiles({
      currentTags: { occasion: ["christmas", "anniversary"], recipient: ["mom"] },
      currentProductType: "mug",
      catalogHits,
      categories,
      minProducts: 3,
      limit: 12,
    })

    const hrefs = tiles.map((t) => t.href)
    expect(hrefs).toContain("/explore/christmas")
    expect(hrefs).toContain("/shop/mug")
    // Under 3 products -> MUST be excluded
    expect(hrefs).not.toContain("/explore/anniversary")
    expect(hrefs).not.toContain("/explore/mom")
    expect(hrefs).not.toContain("/shop/ornament")
  })
})

describe("formatMeasurementCell", () => {
  it("converts inches to centimetres and preserves size label column", () => {
    expect(formatMeasurementCell("M", "in", "cm", true)).toBe("M")
    expect(formatMeasurementCell(20, "in", "in", false)).toBe("20")
    expect(formatMeasurementCell(20, "in", "cm", false)).toBe("50.8")
    expect(formatMeasurementCell(50.8, "cm", "in", false)).toBe("20.0")
  })
})
