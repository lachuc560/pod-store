import { describe, expect, it } from "vitest"
import type { SearchProductHit } from "@/lib/search"
import { buildRelatedThemeLinks, buildThemeIntro, pickThemeLeadImage } from "../theme-header"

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

describe("theme intro", () => {
  it("states only the count and the product types present", () => {
    expect(buildThemeIntro("Dad", 12, { mug: 7, ornament: 3, plaque: 2 })).toMatch(
      /^12 dad gift designs across .+, each printed to order\.$/
    )
    expect(buildThemeIntro("Dad", 1, { mug: 1 })).toMatch(/^1 dad gift design in .+, each printed to order\.$/)
    expect(buildThemeIntro("Golf", 5, {})).toBe("5 golf gift designs, each printed to order.")
  })

  it("summarises long type lists instead of listing all of them", () => {
    const text = buildThemeIntro("Mom", 20, { mug: 5, ornament: 5, plaque: 4, tee: 3, tote: 3 })
    expect(text).toContain("and 2 more types")
  })

  it("is empty when the theme has no products", () => {
    expect(buildThemeIntro("Dad", 0, { mug: 0 })).toBe("")
  })
})

describe("theme lead image", () => {
  it("uses the first product that has a picture", () => {
    expect(pickThemeLeadImage([hit(), hit({ id: "b", thumbnail: "/img/b.jpg" })])).toEqual({
      src: "/img/b.jpg",
      alt: "",
    })
    expect(pickThemeLeadImage([hit()])).toBeNull()
    expect(pickThemeLeadImage([])).toBeNull()
  })
})

describe("related theme links", () => {
  const allowed = { recipient: ["dad", "mom", "grandpa"], occasion: ["christmas", "birthday"] }

  it("links other recipients and occasions by product count, skipping the current theme", () => {
    const links = buildRelatedThemeLinks(
      {
        recipient: { dad: 10, grandpa: 3, mom: 0 },
        occasion: { christmas: 6, birthday: 4 },
      },
      "dad",
      allowed
    )
    expect(links.map((l) => l.href)).toEqual([
      "/explore/christmas",
      "/explore/birthday",
      "/explore/grandpa",
    ])
    expect(links[0].label).toMatch(/ gifts$/)
  })

  it("ignores values that are not configured themes and respects the limit", () => {
    const links = buildRelatedThemeLinks(
      { recipient: { "made-up": 9, mom: 2 }, occasion: { christmas: 1, birthday: 1 } },
      "golf",
      allowed,
      2
    )
    expect(links.map((l) => l.href)).toEqual(["/explore/mom", "/explore/birthday"])
  })
})
