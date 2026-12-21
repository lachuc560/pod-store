import { describe, expect, it } from "vitest"
import { getCatalogSiteData } from "../site-data"

describe("site.json contract (T03-1)", () => {
  it("marks unconfirmed promises with placeholder: true and lists only supported payment marks", () => {
    const { site } = getCatalogSiteData()

    // Ship-from wording and 30-day reprint/refund statements marked placeholder: true
    const shipStatement = site.trustStatements.find((s) => /workshops|printed to order/i.test(s.text))
    const guaranteeStatement = site.trustStatements.find((s) => /30-day reprint/i.test(s.text))
    expect(shipStatement?.placeholder).toBe(true)
    expect(guaranteeStatement?.placeholder).toBe(true)

    // Holiday order-by date marked placeholder: true
    expect(site.seasonal.placeholder).toBe(true)

    // Payment marks marked placeholder: true and contain ONLY Visa, Mastercard, American Express, PayPal
    expect(site.paymentMarks.placeholder).toBe(true)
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
