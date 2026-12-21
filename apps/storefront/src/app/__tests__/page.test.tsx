import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import HomePage from "../page"

const SAMPLE_HITS = Array.from({ length: 12 }, (_, idx) => ({
  id: `prod_${String(idx + 1).padStart(2, "0")}`,
  handle: idx === 0 ? "wreath-ornament" : `gift-item-${idx + 1}-mug`,
  title:
    idx === 0
      ? "Family Name Wreath Ceramic Ornament"
      : idx === 1
        ? "Grandma's Garden Name Mug"
        : `Personalized Keepsake Gift ${idx + 1}`,
  pitch: "Personalized keepsake.",
  product_type: idx === 0 ? "ornament" : "mug",
  category_path: idx === 0 ? "Personalized gifts/Ornaments" : "Personalized gifts/Mugs",
  recipient: ["family"],
  occasion: ["christmas"],
  interest: ["gardeners"],
  style: ["botanical"],
  colours: [],
  price_min: 19.95,
  compare_at_price: idx === 0 ? 24.95 : null,
  ship_from: ["US"],
  production_days_min: 2,
  production_days_max: 4,
  thumbnail: "/img/ornament-wreath.jpg",
  created_at: 1796229853809 - idx * 1000,
  placeholder: true,
}))

describe("HomePage", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("renders a visible error alert when the backend is down", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"))

    const element = await HomePage()
    const html = renderToStaticMarkup(element)

    expect(html).toContain('role="alert"')
    expect(html).toContain("Store backend is unavailable")
    // Raw network errors are not shown to shoppers.
    expect(html).not.toContain("ECONNREFUSED")
  })

  it("T03-2 & T03-4: renders 6 cards per home row for even phone grids and omits stray region line above footer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      const isNewest = url.includes("sort=newest")
      const hits = isNewest ? SAMPLE_HITS.slice(0, 6) : SAMPLE_HITS
      return new Response(
        JSON.stringify({
          hits,
          total: SAMPLE_HITS.length,
          page: 1,
          limit: isNewest ? 6 : 20,
          has_more: false,
          total_is_exact: true,
          placeholder: true,
          facets: {
            occasion: { christmas: 22, mothers: 8 },
            interest: { gardeners: 3 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    })

    const element = await HomePage()
    const html = renderToStaticMarkup(element)

    expect(html).toContain("Bestsellers")
    expect(html).toContain("What are you shopping for?")
    expect(html).toContain("Browse all interests")
    expect(html).toContain("Latest gift guides")
    expect(html).toContain("Family Name Wreath Ceramic Ornament")
    expect(html).toContain("Grandma&#x27;s Garden Name Mug")
    // 6 cards in "New this week" (for even 2-column phone grids, 5 shown at 990px+)
    const cardMatches = html.match(/data-testid="product-card"/g) || []
    expect(cardMatches).toHaveLength(6)
    // T03-4: Stray region note above footer must be removed
    expect(html).not.toContain("Shopping POD Store in")
    expect(html).not.toContain('role="alert"')
    // With fewer than 3 approved reviews, "What customers say" must be absent
    expect(html).not.toContain("What customers say")
  })

  it("T09: renders What customers say on home only when at least 3 approved reviews exist", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes("/reviews/recent")) {
        return new Response(
          JSON.stringify({
            total_approved: 3,
            reviews: [
              {
                id: "rev_1",
                product_id: "prod_01",
                product_handle: "wreath-ornament",
                product_title: "Family Name Wreath Ceramic Ornament",
                product_thumbnail: "/img/ornament-wreath.jpg",
                author_name: "Sarah Jenkins",
                rating: 5,
                title: "Crisp ceramic print",
                body: "Loved the lettering and quick US shipping.",
                photos: ["/img/ornament-wreath.jpg"],
                verified: true,
                source: "Etsy",
                created_at: "2026-11-20T12:00:00Z",
              },
              {
                id: "rev_2",
                product_id: "prod_02",
                product_handle: "garden-mug",
                product_title: "Grandma's Garden Name Mug",
                product_thumbnail: "/img/garden-sales.jpg",
                author_name: "David Miller",
                rating: 5,
                title: "Mom loved it",
                body: "Exactly matched the live preview.",
                photos: [],
                verified: true,
                source: null,
                created_at: "2026-11-22T12:00:00Z",
              },
              {
                id: "rev_3",
                product_id: "prod_02",
                product_handle: "garden-mug",
                product_title: "Grandma's Garden Name Mug",
                product_thumbnail: "/img/garden-sales.jpg",
                author_name: "Claire Dawson",
                rating: 4,
                title: "Great quality mug",
                body: "Well packaged and vibrant colors.",
                photos: [],
                verified: true,
                source: null,
                created_at: "2026-11-24T12:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      const isNewest = url.includes("sort=newest")
      return new Response(
        JSON.stringify({
          hits: isNewest ? SAMPLE_HITS.slice(0, 6) : SAMPLE_HITS,
          total: SAMPLE_HITS.length,
          page: 1,
          limit: isNewest ? 6 : 20,
          has_more: false,
          total_is_exact: true,
          placeholder: true,
          facets: { occasion: { christmas: 12 }, interest: { gardeners: 3 } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    })

    const element = await HomePage()
    const html = renderToStaticMarkup(element)

    expect(html).toContain("What customers say")
    expect(html).toContain("Sarah J.")
    expect(html).toContain("David M.")
    expect(html).toContain("Claire D.")
    expect(html).toContain("Imported review (Etsy)")
    expect(html).toContain("Verified purchase")
  })
})
