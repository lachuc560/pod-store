import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import {
  buildLiveTopicTiles,
  buildMegaMenuData,
  buildPersonalisedCreateTypes,
} from "../mega-menu"
import type { SearchProductHit } from "../search"
import type { CategoryGroup, TopicTile } from "../site-data"

function makeHit(overrides: Partial<SearchProductHit>): SearchProductHit {
  return {
    id: overrides.id ?? "prod_1",
    handle: overrides.handle ?? "wreath-ornament",
    title: overrides.title ?? "Family Name Wreath Ornament",
    pitch: "Custom ornament",
    product_type: overrides.product_type ?? "ornament",
    category_path: "personalized-gifts/ornament",
    recipient: overrides.recipient ?? ["family", "mom"],
    occasion: overrides.occasion ?? ["christmas"],
    interest: overrides.interest ?? [],
    style: overrides.style ?? [],
    colours: [],
    price_min: overrides.price_min ?? 14.95,
    compare_at_price: null,
    ship_from: ["US"],
    production_days_min: 2,
    production_days_max: 4,
    thumbnail: overrides.thumbnail !== undefined ? overrides.thumbnail : "/img/ornament-wreath.jpg",
    is_personalised: overrides.is_personalised ?? true,
    demo: overrides.demo ?? false,
    badge: overrides.badge ?? null,
    rating_count: overrides.rating_count ?? 0,
    rating_avg: overrides.rating_avg ?? null,
    ...overrides,
  }
}

const GROUPS: CategoryGroup[] = [
  {
    name: "Personalized gifts",
    slug: "personalized-gifts",
    description: "Custom keepsakes.",
    menu: {
      secondaryFacet: "recipient",
      secondaryHeading: "By recipient",
      featuredHandles: ["wreath-ornament", "demo-mug", "bookmug-mug", "third-mug"],
    },
    types: [
      { type: "ornament", name: "Ornaments", slug: "ornaments" },
      { type: "mug", name: "Mugs", slug: "mugs" },
      { type: "keychain", name: "Keychains", slug: "keychains" },
    ],
  },
  {
    name: "Empty group",
    slug: "empty-group",
    description: "No published products yet.",
    types: [{ type: "poster", name: "Posters", slug: "posters" }],
  },
]

describe("T10 mega menu data builder", () => {
  it("hides empty product types, empty facet items, and empty groups", () => {
    const hits: SearchProductHit[] = [
      makeHit({
        id: "p1",
        handle: "wreath-ornament",
        product_type: "ornament",
        recipient: ["family", "mom"],
      }),
      makeHit({
        id: "p2",
        handle: "bookmug-mug",
        title: "Book Lover Mug",
        product_type: "mug",
        thumbnail: "/img/bookmug-sales.jpg",
        recipient: ["mom"],
      }),
    ]

    const result = buildMegaMenuData(GROUPS, hits, { includeDemoCatalog: false })
    expect(result).toHaveLength(2)

    const gifts = result[0]
    expect(gifts.hasPanel).toBe(true)
    // Keychains has 0 products -> hidden
    expect(gifts.productTypes.map((t) => t.type)).toEqual(["ornament", "mug"])
    // Secondary items only include recipients with count > 0
    expect(gifts.secondaryItems.map((s) => s.slug)).toEqual(["mom", "family"])
    expect(gifts.secondaryItems.every((s) => s.count > 0)).toBe(true)

    const emptyGroup = result[1]
    expect(emptyGroup.hasPanel).toBe(false)
    expect(emptyGroup.productTypes).toEqual([])
    expect(emptyGroup.featured).toEqual([])
  })

  it("never picks demo products for featured tiles unless includeDemoCatalog is true, and caps at 2 tiles", () => {
    const hits: SearchProductHit[] = [
      makeHit({
        id: "p1",
        handle: "wreath-ornament",
        title: "Family Wreath",
        product_type: "ornament",
        demo: false,
      }),
      makeHit({
        id: "p2",
        handle: "demo-mug",
        title: "Demo Mug Sample",
        product_type: "mug",
        thumbnail: "/img/demo-mug.jpg",
        demo: true,
      }),
      makeHit({
        id: "p3",
        handle: "bookmug-mug",
        title: "Book Mug",
        product_type: "mug",
        thumbnail: "/img/bookmug-sales.jpg",
        demo: false,
      }),
      makeHit({
        id: "p4",
        handle: "third-mug",
        title: "Third Mug",
        product_type: "mug",
        thumbnail: "/img/garden-sales.jpg",
        demo: false,
      }),
    ]

    const withoutDemo = buildMegaMenuData(GROUPS, hits, { includeDemoCatalog: false })
    expect(withoutDemo[0].featured).toHaveLength(2)
    expect(withoutDemo[0].featured.map((f) => f.handle)).toEqual([
      "wreath-ornament",
      "bookmug-mug",
    ])
    expect(withoutDemo[0].featured.some((f) => f.handle === "demo-mug")).toBe(false)

    const withDemo = buildMegaMenuData(GROUPS, hits, { includeDemoCatalog: true })
    expect(withDemo[0].featured).toHaveLength(2)
    expect(withDemo[0].featured.map((f) => f.handle)).toEqual(["wreath-ornament", "demo-mug"])
  })

  it("builds home topic tiles only from topics with published products and real images", () => {
    const topics: TopicTile[] = [
      {
        slug: "christmas",
        label: "Christmas",
        href: "/explore/christmas",
        image: "/img/old-missing.jpg",
        imageAlt: "Christmas",
      },
      {
        slug: "empty-topic",
        label: "No Products",
        href: "/explore/empty-topic",
        image: "/img/nothing.jpg",
        imageAlt: "Empty",
      },
      {
        slug: "no-image-type",
        label: "No Image",
        href: "/shop/keychain",
        image: "/img/keychain.jpg",
        imageAlt: "No image",
      },
    ]

    const hits: SearchProductHit[] = [
      makeHit({
        id: "p1",
        handle: "wreath-ornament",
        occasion: ["christmas"],
        thumbnail: "/img/ornament-wreath.jpg",
      }),
      makeHit({
        id: "p2",
        handle: "keychain-1",
        product_type: "keychain",
        thumbnail: null,
      }),
    ]

    const liveTopics = buildLiveTopicTiles(topics, hits)
    expect(liveTopics).toHaveLength(1)
    expect(liveTopics[0].slug).toBe("christmas")
    expect(liveTopics[0].image).toBe("/img/ornament-wreath.jpg")
  })

  it("builds /create cards only for personalizable product types with real starting prices", () => {
    const hits: SearchProductHit[] = [
      makeHit({
        id: "p1",
        handle: "wreath-ornament",
        product_type: "ornament",
        price_min: 12.95,
        is_personalised: true,
      }),
      makeHit({
        id: "p2",
        handle: "other-ornament",
        product_type: "ornament",
        price_min: 16.95,
        is_personalised: true,
      }),
      makeHit({
        id: "p3",
        handle: "plain-mug",
        product_type: "mug",
        price_min: 18.0,
        is_personalised: false,
      }),
    ]

    const cards = buildPersonalisedCreateTypes(GROUPS, { ornament: true, mug: false }, hits)
    expect(cards).toHaveLength(1)
    expect(cards[0].type).toBe("ornament")
    expect(cards[0].startingPrice).toBe(12.95)
    expect(cards[0].count).toBe(2)
  })

  it("aggregates only real non-demo non-bot search events in tools/trending/suggest.mjs", async () => {
    const url = pathToFileURL(resolve(process.cwd(), "../../tools/trending/suggest.mjs")).href
    const mod = (await import(url)) as {
      aggregateSearchTerms: (
        rows: Array<Record<string, unknown>>,
        limit?: number
      ) => Array<{ term: string; count: number }>
    }

    const ranked = mod.aggregateSearchTerms([
      { event_name: "search", metadata: { query: "Mug for Mom" }, is_bot: false, is_demo: false },
      { event_name: "search", path: "/search?q=mug+for+mom", metadata: {}, is_bot: false, is_demo: false },
      { event_name: "search", metadata: { query: "family ornament" }, is_bot: false, is_demo: false },
      { event_name: "search", metadata: { query: "demo fake search" }, is_bot: false, is_demo: true },
      { event_name: "search", metadata: { query: "bot spam query" }, is_bot: true, is_demo: false },
      { event_name: "view_item", metadata: { query: "not a search" }, is_bot: false, is_demo: false },
    ])

    expect(ranked).toEqual([
      { term: "mug for mom", count: 2 },
      { term: "family ornament", count: 1 },
    ])
  })
})
