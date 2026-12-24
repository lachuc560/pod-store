import { describe, expect, it } from "vitest"
import { buildCreateStudioTypes, createStudioHref, resolveCreateSelection } from "../create-studio"
import type { SearchProductHit } from "../search"
import type { CategoryGroup } from "../site-data"

const groups = [
  { slug: "gifts", name: "Gifts", types: [{ type: "mug", name: "Mugs" }, { type: "poster", name: "Posters" }] },
] as unknown as CategoryGroup[]

function hit(handle: string, extra: Partial<SearchProductHit> = {}): SearchProductHit {
  return {
    id: `prod_${handle}`,
    handle,
    title: handle,
    product_type: "mug",
    price_min: 19.95,
    compare_at_price: null,
    thumbnail: "/img/a.jpg",
    is_personalised: true,
    ...extra,
  }
}

describe("create studio", () => {
  const types = buildCreateStudioTypes(groups, [
    hit("a-popular", { badge: { kind: "bestseller", label: "Best seller" } }),
    hit("photo-mug", { accepts_photo: true }),
    hit("plain", { is_personalised: false }),
    hit("unknown", { is_personalised: undefined }),
    hit("no-image", { thumbnail: null }),
    hit("poster", { product_type: "poster", is_personalised: false }),
  ])

  it("keeps only designs that can be personalized and puts your own photo first", () => {
    expect(types.map((t) => t.type)).toEqual(["mug"])
    expect(types[0].hits.map((h) => h.handle)).toEqual(["photo-mug", "a-popular"])
  })

  it("opens the design in the address, and falls back when the address is wrong", () => {
    const pick = (p: Record<string, string | string[]>) => resolveCreateSelection(types, p)?.design.handle
    expect(pick({ type: "MUG", design: "a-popular" })).toBe("a-popular")
    expect(pick({ type: ["mug", "x"] })).toBe("photo-mug")
    expect(pick({ type: "mug", design: "gone" })).toBe("photo-mug")
    expect(resolveCreateSelection(types, { type: "poster" })).toBeNull()
    expect(resolveCreateSelection(types, {})).toBeNull()
  })

  it("escapes values in the address", () => {
    expect(createStudioHref("mug", "a&b")).toBe("/create?type=mug&design=a%26b")
  })
})
