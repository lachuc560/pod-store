import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  formatCardDeliveryLine,
  formatReviewerShortName,
  formatReviewVerificationLabel,
} from "@/lib/filters"
import { ProductCard, type ProductCardItem } from "../ProductCard"
import { computeStarFillSteps, Rating } from "../Rating"

const BASE_PRODUCT: ProductCardItem = {
  id: "prod_01ABC",
  handle: "wreath-ornament",
  title: "Family Name Wreath Ceramic Ornament",
  price_min: 12.95,
  compare_at_price: 16.95,
  ship_from: ["US"],
  thumbnail: "/img/ornament-wreath.jpg",
  hover_image: "/img/ornament-wreath-blank.jpg",
}

describe("ProductCard and card helpers", () => {
  it("renders compare-at price, savings percent, dollar amount, and ship-from fallback when no delivery estimate exists", () => {
    const html = renderToStaticMarkup(
      <ProductCard product={BASE_PRODUCT} isPersonalised={true} />
    )

    expect(html).toContain('data-testid="product-card"')
    expect(html).toContain('href="/wreath-ornament-pprod_01ABC"')
    expect(html).toContain("$12.95")
    expect(html).toContain("$16.95")
    expect(html).toContain("-24%")
    expect(html).toContain("Save $4.00")
    expect(html).toContain("Ships from US")
    expect(html).toContain('href="/wreath-ornament-pprod_01ABC#personalise"')
    expect(html).toContain('data-testid="card-hover-image"')
    expect(html).toContain('width="480"')
    expect(html).toContain('height="480"')
    expect(html).toContain('alt="Family Name Wreath Ceramic Ornament"')
  })

  it("renders delivery promise line with Before Christmas wording when arrival is before holiday", () => {
    const withEstimate: ProductCardItem = {
      ...BASE_PRODUCT,
      delivery_estimate: {
        arrival_dates: { start: "2026-12-10", end: "2026-12-15" },
        next_holiday: {
          name: "Christmas",
          holiday_date: "2026-12-25",
          order_by_date: "2026-12-10",
          can_make_it: true,
        },
      },
    }
    const html = renderToStaticMarkup(<ProductCard product={withEstimate} isPersonalised />)
    expect(html).toContain("Arrives by Dec 15")
    expect(html).toContain("Before Christmas")
    expect(html).not.toContain("Ships from US")

    const afterHoliday = formatCardDeliveryLine(
      {
        arrival_dates: { start: "2026-12-23", end: "2026-12-26" },
        next_holiday: {
          name: "Christmas",
          holiday_date: "2026-12-25",
          order_by_date: "2026-12-10",
          can_make_it: false,
        },
      },
      ["US"]
    )
    expect(afterHoliday).toEqual({
      kind: "estimate",
      text: "Arrives by Dec 26",
      holidayNote: null,
    })
  })

  it("formats multi-country ship_from list and omits delivery line when both estimate and ship_from are absent", () => {
    const multiShip: ProductCardItem = {
      ...BASE_PRODUCT,
      ship_from: ["US", "VN"],
    }
    const htmlMulti = renderToStaticMarkup(
      <ProductCard product={multiShip} isPersonalised={false} />
    )
    expect(htmlMulti).toContain("Ships from US, Vietnam")

    const noShip: ProductCardItem = {
      ...BASE_PRODUCT,
      ship_from: [],
    }
    const htmlEmpty = renderToStaticMarkup(
      <ProductCard product={noShip} isPersonalised={false} />
    )
    expect(htmlEmpty).not.toContain("Ships from")
    expect(htmlEmpty).not.toContain("Arrives by")
  })

  it("shows Free shipping chip only when product price alone reaches the threshold", () => {
    const qualifying = renderToStaticMarkup(
      <ProductCard
        product={{ ...BASE_PRODUCT, price_min: 75.0, compare_at_price: null }}
        freeShippingThreshold={75}
      />
    )
    expect(qualifying).toContain("Free shipping")
    expect(qualifying).not.toContain("Save $")

    const below = renderToStaticMarkup(
      <ProductCard
        product={{ ...BASE_PRODUCT, price_min: 74.99, compare_at_price: null }}
        freeShippingThreshold={75}
      />
    )
    expect(below).not.toContain("Free shipping")
  })

  it("renders rating stars in 0.5 steps, exact aria-label, and aligns rows only when reserveRatingSlot is true", () => {
    expect(computeStarFillSteps(4.8)).toEqual(["full", "full", "full", "full", "full"])
    expect(computeStarFillSteps(4.5)).toEqual(["full", "full", "full", "full", "half"])
    expect(computeStarFillSteps(3.2)).toEqual(["full", "full", "full", "empty", "empty"])

    const ratedHtml = renderToStaticMarkup(<Rating rating={4.8} count={23} />)
    expect(ratedHtml).toContain('aria-label="4.8 out of 5 from 23 reviews"')
    expect(ratedHtml).toContain("(23)")

    const singleHtml = renderToStaticMarkup(<Rating rating={4.5} count={1} />)
    expect(singleHtml).toContain('aria-label="4.5 out of 5 from 1 review"')
    expect(singleHtml).toContain('data-star="half"')

    const emptyRating = renderToStaticMarkup(<Rating rating={0} count={0} />)
    expect(emptyRating).toBe("")

    const unratedNoReserve = renderToStaticMarkup(
      <ProductCard product={{ ...BASE_PRODUCT, rating_avg: null, rating_count: 0 }} />
    )
    expect(unratedNoReserve).not.toContain('data-testid="product-rating"')
    expect(unratedNoReserve).not.toContain('data-testid="rating-spacer"')

    const unratedWithReserve = renderToStaticMarkup(
      <ProductCard
        product={{ ...BASE_PRODUCT, rating_avg: null, rating_count: 0 }}
        reserveRatingSlot
      />
    )
    expect(unratedWithReserve).not.toContain('data-testid="product-rating"')
    expect(unratedWithReserve).toContain('data-testid="rating-spacer"')
  })

  it("renders color dots capped at 5 with +N overflow, accessible text alternative, and short option hint", () => {
    const eightSwatches = [
      { label: "Black", color: "#1f2328" },
      { label: "White", color: "#ffffff" },
      { label: "Gray", color: "#b5b9c0" },
      { label: "Navy", color: "#1e3150" },
      { label: "Green", color: "#234d3a" },
      { label: "Sand", color: "#d6c8b2" },
      { label: "Berry", color: "#8c2f39" },
      { label: "Gold", color: "#c9a64b" },
    ]
    const html = renderToStaticMarkup(
      <ProductCard
        product={{
          ...BASE_PRODUCT,
          colour_swatches: eightSwatches,
          option_hint: "6 sizes",
        }}
      />
    )
    expect(html).toContain("+3")
    expect(html).toContain("8 colors: Black, White, Gray, Navy, Green, Sand, Berry, Gold")
    expect(html).toContain("6 sizes")
  })

  it("renders backend-provided badge with solid styling and keeps wishlist button outside any anchor", () => {
    const html = renderToStaticMarkup(
      <ProductCard
        product={{ ...BASE_PRODUCT, badge: { kind: "bestseller", label: "Bestseller" } }}
        isPersonalised
      />
    )
    expect(html).toContain("Bestseller")
    expect(html).toContain('data-badge-kind="bestseller"')

    const linkStart = html.indexOf("<a ")
    const linkEnd = html.indexOf("</a>")
    const linkChunk = html.slice(linkStart, linkEnd)
    expect(linkStart).toBeGreaterThan(-1)
    expect(linkChunk).not.toContain("<button")
    expect(html).toContain('aria-label="Save Family Name Wreath Ceramic Ornament"')
  })

  it("formats reviewer short names and provenance verification labels cleanly", () => {
    expect(formatReviewerShortName("Sarah Jenkins")).toBe("Sarah J.")
    expect(formatReviewerShortName("Alex")).toBe("Alex")
    expect(formatReviewVerificationLabel(true, null, "verified_order")).toBe("Verified purchase")
    expect(formatReviewVerificationLabel(true, "store", "verified_order")).toBe("Verified purchase")
    expect(formatReviewVerificationLabel(false, "Etsy", "imported")).toBe("Imported review (Etsy)")
    expect(formatReviewVerificationLabel(true, "Etsy", "imported")).toBe("Imported review (Etsy)")
    expect(formatReviewVerificationLabel(false, null, "demo")).toBeNull()
    expect(formatReviewVerificationLabel(true, null, "demo")).toBeNull()
  })
})
