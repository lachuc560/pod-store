import { describe, expect, it } from "vitest"
import { getCatalogSiteData, isSeasonalActive } from "../site-data"

describe("site.json contract (T03-1)", () => {
  it("reflects owner-approved US-only, evergreen hero, $75 threshold, WELCOME10, no payLater, and keeps unapproved placeholders", () => {
    const { site } = getCatalogSiteData()

    expect(site.countries).toEqual(["US"])

    const shipStatement = site.trustStatements.find((s) => /workshops|printed to order/i.test(s.text))
    const guaranteeStatement = site.trustStatements.find((s) => /30-day reprint/i.test(s.text))
    expect(shipStatement?.placeholder).toBeUndefined()
    expect(guaranteeStatement?.placeholder).toBeUndefined()

    // Evergreen year-round hero (expired Christmas cut-off replaced)
    expect(site.seasonal.evergreen).toBe(true)
    expect(site.seasonal.placeholder).toBeUndefined()
    expect(isSeasonalActive(site.seasonal, new Date("2027-06-01T00:00:00Z"))).toBe(true)

    // Owner-approved thresholds and promo; payLater removed
    expect(site.freeShippingThreshold).toEqual({ amount: 75, currency: "USD" })
    expect(site.promo?.code).toBe("WELCOME10")
    expect(site.promo?.placeholder).toBeUndefined()
    expect(site.payLater).toBeUndefined()
    expect(site.delivery?.premiumBenefit).toBeNull()

    // Owner-approved timezone, cartReminder, and holidays no longer have placeholder
    const tz = site.timezone
    if (tz && typeof tz === "object") {
      expect(tz.placeholder).toBeUndefined()
    }
    const rawSite = site as typeof site & {
      cartReminder?: { placeholder?: boolean }
      marketingEmail?: { postalAddress?: { placeholder?: boolean } }
    }
    expect(rawSite.cartReminder?.placeholder).toBeUndefined()
    expect(site.holidays?.every((h) => h.placeholder === undefined)).toBe(true)

    // Unapproved postalAddress still keeps placeholder: true
    expect(rawSite.marketingEmail?.postalAddress?.placeholder).toBe(true)

    // Payment marks contain ONLY Visa, Mastercard, American Express, PayPal
    expect(site.paymentMarks.placeholder).toBeUndefined()
    expect(site.paymentMarks.items).toEqual([
      "Visa",
      "Mastercard",
      "American Express",
      "PayPal",
    ])
    expect(site.paymentMarks.items).not.toContain("Discover")
    expect(site.paymentMarks.items).not.toContain("Apple Pay")
  })
})
