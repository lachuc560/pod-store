import { describe, expect, it } from "vitest"
import { shouldShowDemoDataPill } from "../demo-data"
import {
  buildBreadcrumbListJsonLd,
  buildOrganizationJsonLd,
  buildProductJsonLd,
  buildWebSiteJsonLd,
  serializeJsonLd,
} from "../jsonld"
import type { ProductDetailPayload } from "../product"
import { loadStaticPage, parseStaticPageMarkdown, STATIC_PAGE_SLUGS } from "../static-pages"

const baseProductDetail: ProductDetailPayload = {
  product: {
    id: "prod_01TEST",
    handle: "family-wreath-ornament",
    title: "Family Wreath Ceramic Ornament",
    pitch: "Personalized ceramic keepsake ornament with botanical wreath.",
    thumbnail: "/img/ornament-wreath.jpg",
    images: ["/img/ornament-wreath.jpg"],
    categories: [{ id: "cat_1", name: "Ornaments", handle: "ornament" }],
    options: [{ id: "opt_1", title: "Shape", values: ["Circle"] }],
    variants: [
      {
        id: "var_1",
        title: "Circle",
        sku: "ORN-WREATH-CIRCLE",
        options: { Shape: "Circle" },
        price: 19.99,
        currency: "USD",
        available: true,
        ship_from: "US",
        production_days_min: 2,
        production_days_max: 4,
        placeholder: true,
        delivery_estimate: null,
      },
    ],
    rating: null,
    review_count: 0,
  },
  template: {
    id: "tpl_1",
    handle: "ceramic-ornament",
    version: 1,
    name: "Ceramic Ornament",
    product_type: "ornament",
    category_path: "personalized-gifts/ornament",
    print_area: { x: 0, y: 0, w: 1200, h: 1200 },
    option_axes: [{ name: "Shape", values: ["Circle"] }],
    size_chart: null,
    personaliser_config: null,
    personaliser_fingerprint: null,
  },
  design: {
    id: "des_1",
    uid: "wreath-01",
    title: "Family Wreath",
    pitch: "Personalized ceramic keepsake ornament.",
    tags: { recipient: ["family"], occasion: ["christmas"], interest: [], style: [] },
    sample_values: null,
  },
  shipping: null,
  delivery_estimate: null,
  placeholder: false,
  siblings: [],
}

describe("structured data (JSON-LD)", () => {
  const origin = "https://shop.example.com"

  it("builds valid Organization and WebSite JSON-LD with SearchAction for home page", () => {
    const org = buildOrganizationJsonLd({ storeName: "POD Store", origin })
    expect(org["@context"]).toBe("https://schema.org")
    expect(org["@type"]).toBe("Organization")
    expect(org.name).toBe("POD Store")
    expect(org.url).toBe(origin)

    const site = buildWebSiteJsonLd({ storeName: "POD Store", origin })
    expect(site["@type"]).toBe("WebSite")
    const action = site.potentialAction as Record<string, unknown>
    expect(action["@type"]).toBe("SearchAction")
    const target = action.target as Record<string, unknown>
    expect(target.urlTemplate).toBe(`${origin}/search?q={search_term_string}`)
    expect(action["query-input"]).toBe("required name=search_term_string")
  })

  it("builds valid BreadcrumbList JSON-LD for listing and product pages", () => {
    const crumbs = buildBreadcrumbListJsonLd(
      [
        { label: "Home", href: "/" },
        { label: "Personalized Gifts", href: "/shop/personalized-gifts" },
        { label: "Custom Mugs" },
      ],
      origin,
      "/shop/mug"
    )
    expect(crumbs["@type"]).toBe("BreadcrumbList")
    const list = crumbs.itemListElement as Array<Record<string, unknown>>
    expect(list).toHaveLength(3)
    expect(list[0]).toEqual({
      "@type": "ListItem",
      position: 1,
      name: "Home",
      item: `${origin}/`,
    })
    expect(list[2].position).toBe(3)
    expect(list[2].item).toBe(`${origin}/shop/mug`)
  })

  it("builds valid Product JSON-LD with Offer and omits AggregateRating when there are no reviews", () => {
    const ld = buildProductJsonLd({
      detail: baseProductDetail,
      origin,
      storeName: "POD Store",
    })
    expect(ld["@context"]).toBe("https://schema.org")
    expect(ld["@type"]).toBe("Product")
    expect(ld.name).toBe("Family Wreath Ceramic Ornament")
    expect(ld.sku).toBe("ORN-WREATH-CIRCLE")
    expect(ld.offers).toMatchObject({
      "@type": "Offer",
      priceCurrency: "USD",
      price: "19.99",
      availability: "https://schema.org/InStock",
    })
    expect(ld.aggregateRating).toBeUndefined()
    expect(serializeJsonLd(ld)).not.toContain("AggregateRating")
  })

  it("includes AggregateRating on Product JSON-LD only when explicit real_review_count and real_rating are present (Item 14)", () => {
    // Real only -> emits AggregateRating from real fields
    const realOnly: ProductDetailPayload = {
      ...baseProductDetail,
      product: {
        ...baseProductDetail.product,
        rating: 4.8,
        review_count: 12,
        real_rating: 4.8,
        real_review_count: 12,
      },
    }
    const ldReal = buildProductJsonLd({
      detail: realOnly,
      origin,
      storeName: "POD Store",
    })
    expect(ldReal.aggregateRating).toEqual({
      "@type": "AggregateRating",
      ratingValue: 4.8,
      reviewCount: 12,
      bestRating: 5,
      worstRating: 1,
    })

    // Mixed (demo + real) -> emits AggregateRating using ONLY real fields
    const mixed: ProductDetailPayload = {
      ...baseProductDetail,
      product: {
        ...baseProductDetail.product,
        rating: 4.9,
        review_count: 130,
        real_rating: 4.5,
        real_review_count: 3,
      },
    }
    const ldMixed = buildProductJsonLd({
      detail: mixed,
      origin,
      storeName: "POD Store",
    })
    expect(ldMixed.aggregateRating).toEqual({
      "@type": "AggregateRating",
      ratingValue: 4.5,
      reviewCount: 3,
      bestRating: 5,
      worstRating: 1,
    })

    // Legacy / cached payload without real_review_count / real_rating -> NO fallback, NO rating markup!
    const missingRealFields: ProductDetailPayload = {
      ...baseProductDetail,
      product: {
        ...baseProductDetail.product,
        rating: 4.9,
        review_count: 127,
      },
    }
    const ldMissing = buildProductJsonLd({
      detail: missingRealFields,
      origin,
      storeName: "POD Store",
    })
    expect(ldMissing.aggregateRating).toBeUndefined()
    expect(serializeJsonLd(ldMissing)).not.toContain("AggregateRating")
  })

  it("T09b: never emits AggregateRating or Review structured data from demo rows", () => {
    const withDemoOnly: ProductDetailPayload = {
      ...baseProductDetail,
      product: {
        ...baseProductDetail.product,
        rating: 4.9,
        review_count: 62,
        real_rating: null,
        real_review_count: 0,
      },
    }
    const ld = buildProductJsonLd({
      detail: withDemoOnly,
      origin,
      storeName: "POD Store",
    })
    expect(ld.aggregateRating).toBeUndefined()
    expect(ld.review).toBeUndefined()
    const raw = serializeJsonLd(ld)
    expect(raw).not.toContain("AggregateRating")
    expect(raw).not.toContain('"@type":"Review"')

    // When both demo and real reviews exist, only real_rating and real_review_count are emitted
    const withRealAndDemo: ProductDetailPayload = {
      ...baseProductDetail,
      product: {
        ...baseProductDetail.product,
        rating: 4.9,
        review_count: 65,
        real_rating: 4.5,
        real_review_count: 3,
      },
    }
    const ldReal = buildProductJsonLd({
      detail: withRealAndDemo,
      origin,
      storeName: "POD Store",
    })
    expect(ldReal.aggregateRating).toEqual({
      "@type": "AggregateRating",
      ratingValue: 4.5,
      reviewCount: 3,
      bestRating: 5,
      worstRating: 1,
    })
  })

  it("T09b: shows Demo data footer pill only when DEMO_DATA=1 in development", () => {
    expect(shouldShowDemoDataPill({ NODE_ENV: "development", DEMO_DATA: "1" })).toBe(true)
    expect(
      shouldShowDemoDataPill(
        { NODE_ENV: "production", DEMO_DATA: "1" },
        "http://localhost:58000"
      )
    ).toBe(true)
    expect(shouldShowDemoDataPill({ NODE_ENV: "development", DEMO_DATA: "0" })).toBe(false)
    expect(shouldShowDemoDataPill({ NODE_ENV: "development" })).toBe(false)
    expect(
      shouldShowDemoDataPill(
        { NODE_ENV: "production", DEMO_DATA: "1" },
        "https://shop.example.com"
      )
    ).toBe(false)
    expect(
      shouldShowDemoDataPill(
        { NODE_ENV: "production", DEMO_DATA: "0" },
        "http://localhost:58000"
      )
    ).toBe(false)
  })

  it("escapes script-breaking characters when serializing JSON-LD", () => {
    const out = serializeJsonLd({ name: "</script><img src=x>" })
    expect(out).not.toContain("<")
    expect(out).not.toContain(">")
  })
})

describe("static markdown pages", () => {
  it("parses DRAFT headers cleanly and loads all 6 static pages from data/pages/", () => {
    const parsedDraft = parseStaticPageMarkdown(
      "about",
      "DRAFT: needs owner review\n\n# Draft Heading\n\nFirst paragraph.\n\n## Section\n\n- Item one\n"
    )
    expect(parsedDraft.isDraft).toBe(true)
    expect(parsedDraft.draftNotice).toBe("DRAFT: needs owner review")

    const expectedFinalized = new Set(["about", "shipping", "returns"])
    for (const slug of STATIC_PAGE_SLUGS) {
      const page = loadStaticPage(slug)
      expect(page.isDraft).toBe(!expectedFinalized.has(slug))
      expect(page.title.length).toBeGreaterThan(2)
      expect(page.blocks.length).toBeGreaterThan(2)
    }
  })
})
