import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { hasPriceRange, ProductCard, type ProductCardItem } from "../ProductCard"

const PRODUCT: ProductCardItem = {
  id: "prod_01MUG",
  handle: "garden-name-mug",
  title: "Grandma's Garden Name Mug",
  price_min: 19.95,
  compare_at_price: null,
  ship_from: ["US"],
  thumbnail: "/img/mug.jpg",
}

describe("hasPriceRange", () => {
  it("is true only when a real max price is above the min price", () => {
    expect(hasPriceRange(19.95, 22.95)).toBe(true)
    expect(hasPriceRange(19.95, 19.95)).toBe(false)
    expect(hasPriceRange(19.95, 19.949999)).toBe(false)
    expect(hasPriceRange(19.95, null)).toBe(false)
    expect(hasPriceRange(19.95, undefined)).toBe(false)
    expect(hasPriceRange(19.95, Number.NaN)).toBe(false)
    expect(hasPriceRange(22.95, 19.95)).toBe(false)
  })
})

describe("ProductCard price label", () => {
  it('shows "From" before the cheapest price when the product has more than one price', () => {
    const html = renderToStaticMarkup(
      <ProductCard product={{ ...PRODUCT, price_max: 22.95 }} />
    )
    expect(html).toContain('data-testid="card-price-from"')
    expect(html).toMatch(/>From<\/span>/)
    expect(html).toContain("$19.95")
    expect(html).not.toContain("$22.95")
  })

  it("shows the plain price when only one price is known", () => {
    const single = renderToStaticMarkup(<ProductCard product={PRODUCT} />)
    expect(single).not.toContain('data-testid="card-price-from"')
    expect(single).not.toMatch(/>From<\/span>/)
    expect(single).toContain("$19.95")

    const same = renderToStaticMarkup(
      <ProductCard product={{ ...PRODUCT, price_max: 19.95 }} />
    )
    expect(same).not.toContain('data-testid="card-price-from"')
  })
})
