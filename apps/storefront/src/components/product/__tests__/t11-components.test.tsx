import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ReviewsHubClient, type ShopReviewsHubPayload } from "@/app/reviews/ReviewsHubClient"
import { buildOrganizationJsonLd } from "@/lib/jsonld"
import { DeliveryEstimateCard } from "../DeliveryEstimateCard"
import { PhotoGuidelinesDialog } from "../PhotoGuidelinesDialog"

const EMPTY_HUB: ShopReviewsHubPayload = {
  summary: { average: 5, count: 2, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 2 } },
  real_summary: { average: null, count: 0, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } },
  by_product_type: [],
  topics: [],
  reviews: [],
  page: 1,
  limit: 10,
  total: 0,
  total_pages: 1,
  has_more: false,
}

describe("T11 UI truthfulness & dialog rendering", () => {
  it("renders honest /reviews empty state when fewer than 3 approved reviews exist (never invents rating numbers)", () => {
    const html = renderToStaticMarkup(<ReviewsHubClient initialData={EMPTY_HUB} />)
    expect(html).toContain("Reviews appear after first deliveries")
    expect(html).toContain("Order delivered")
    expect(html).not.toContain("out of 5")
    expect(html).not.toContain("reviews-hub-summary")
  })

  it("renders PhotoGuidelinesDialog with minimum pixels and simple SVG diagrams (no stock photos)", () => {
    const html = renderToStaticMarkup(
      <PhotoGuidelinesDialog open={true} onClose={() => {}} minWidthPx={1500} minHeightPx={1500} />
    )
    expect(html).toContain("1500 x 1500 pixels")
    expect(html).toContain("Good photo")
    expect(html).toContain("Avoid")
    expect(html).toContain("<svg")
    expect(html).not.toContain("<img")
  })

  it("renders delivery reliability sentence ONLY when onTimeShare carries a measured value", () => {
    const baseEst = {
      country: "US",
      ship_from: "US",
      production_days: { min: 2, max: 4 },
      transit_days: { min: 3, max: 6 },
      production_dates: { start: "2026-12-04", end: "2026-12-09" },
      shipped_dates: { start: "2026-12-07", end: "2026-12-09" },
      arrival_dates: { start: "2026-12-10", end: "2026-12-17" },
      shipping_rate: { standard: 5.95, currency: "USD", placeholder: true },
      next_holiday: null,
      placeholder: true,
    }
    const withoutShare = renderToStaticMarkup(
      <DeliveryEstimateCard estimate={baseEst} onTimeShare={null} />
    )
    expect(withoutShare).not.toContain("delivery-reliability")

    const withShare = renderToStaticMarkup(
      <DeliveryEstimateCard estimate={baseEst} onTimeShare={96.4} />
    )
    expect(withShare).toContain("delivery-reliability")
    expect(withShare).toContain("96% of measured orders delivered within the estimated window.")
  })

  it("Organization JSON-LD includes AggregateRating ONLY when real non-demo reviews exist", () => {
    const noReal = buildOrganizationJsonLd({
      storeName: "POD Store",
      origin: "http://localhost:58000",
      realRating: null,
      realReviewCount: 0,
    })
    expect(noReal.aggregateRating).toBeUndefined()

    const withReal = buildOrganizationJsonLd({
      storeName: "POD Store",
      origin: "http://localhost:58000",
      realRating: 4.85,
      realReviewCount: 12,
    })
    expect(withReal.aggregateRating).toEqual({
      "@type": "AggregateRating",
      ratingValue: 4.85,
      reviewCount: 12,
      bestRating: 5,
      worstRating: 1,
    })
  })
})
