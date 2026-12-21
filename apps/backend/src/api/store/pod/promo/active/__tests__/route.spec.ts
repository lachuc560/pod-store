import { describe, expect, it } from "vitest"
import { computeDiscountPct } from "../../../../../../lib/search-index"
import { buildPasswordResetEmailHtml } from "../../../../../../subscribers/customer-password-reset"
import { buildSearchRequestFromQuery } from "../../../search/route"
import { isMedusaPromotionActive, isPromoWithinWindow } from "../route"

describe("T12 backend helpers: promo, extra sorts, and password reset email", () => {
  it("evaluates promo date windows and active Medusa promotions strictly", () => {
    const now = new Date("2026-12-03T12:00:00Z")
    expect(
      isPromoWithinWindow(
        { start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" },
        now
      )
    ).toBe(true)
    expect(
      isPromoWithinWindow(
        { start: "2026-12-10T00:00:00Z", end: "2026-12-31T23:59:59Z" },
        now
      )
    ).toBe(false)
    expect(
      isPromoWithinWindow(
        { start: "2026-01-01T00:00:00Z", end: "2026-12-01T00:00:00Z" },
        now
      )
    ).toBe(false)

    expect(
      isMedusaPromotionActive({ code: "WELCOME10", status: "active", deleted_at: null }, "WELCOME10")
    ).toBe(true)
    expect(
      isMedusaPromotionActive({ code: "WELCOME10", status: "inactive", deleted_at: null }, "WELCOME10")
    ).toBe(false)
    expect(
      isMedusaPromotionActive({ code: "WELCOME10", status: "active", deleted_at: new Date() }, "WELCOME10")
    ).toBe(false)
    expect(
      isMedusaPromotionActive({ code: "OTHER", status: "active", deleted_at: null }, "WELCOME10")
    ).toBe(false)
  })

  it("supports best_selling, top_discount, and most_viewed search sorts", () => {
    expect(buildSearchRequestFromQuery({ sort: "best_selling" }).request.sort).toEqual([
      "orders_30d:desc",
      "id:asc",
    ])
    expect(buildSearchRequestFromQuery({ sort: "top_discount" }).request.sort).toEqual([
      "discount_pct:desc",
      "id:asc",
    ])
    expect(buildSearchRequestFromQuery({ sort: "most_viewed" }).request.sort).toEqual([
      "views_30d:desc",
      "id:asc",
    ])
  })

  it("computes real discount percentage only when compare_at_price exceeds price_min", () => {
    expect(computeDiscountPct(15, 20)).toBe(25)
    expect(computeDiscountPct(20, 20)).toBe(0)
    expect(computeDiscountPct(20, 15)).toBe(0)
    expect(computeDiscountPct(20, null)).toBe(0)
  })

  it("escapes and formats password reset email html cleanly", () => {
    const html = buildPasswordResetEmailHtml({
      storeName: "POD Store",
      resetUrl: "http://localhost:58000/account/reset-password?token=abc&email=test%40example.com",
      email: "test@example.com",
    })
    expect(html).toContain("Reset your password")
    expect(html).toContain("test@example.com")
    expect(html).toContain("/account/reset-password?token=abc&amp;email=test%40example.com")
  })
})
