import { describe, expect, it } from "vitest"
import { computeAuthoritativeCartTotals, resolveCartCountryFromRegion } from "../../../../../lib/cart-quote"
import { parseBatchAddBody } from "../[id]/items/route"
import { parseUpdateLineBody } from "../[id]/items/[lineId]/route"

describe("backend cart routes schema and authoritative totals (A21, A25, A26, A43, A45)", () => {
  it("caps batch add at 12 lines and quantity at 50 per line with strict schema validation", () => {
    expect(parseBatchAddBody(null).ok).toBe(false)
    expect(parseBatchAddBody({ items: [] }).ok).toBe(false)

    const thirteen = Array.from({ length: 13 }, (_, i) => ({
      variant_id: `variant_${i + 100000}`,
      quantity: 1,
    }))
    expect(parseBatchAddBody({ items: thirteen }).ok).toBe(false)

    expect(
      parseBatchAddBody({
        items: [{ variant_id: "variant_123456", quantity: 51 }],
      }).ok
    ).toBe(false)

    expect(
      parseBatchAddBody({
        items: [{ variant_id: "variant_123456", quantity: "2" }],
      }).ok
    ).toBe(false)

    const ok = parseBatchAddBody({
      items: [{ variant_id: "variant_123456", quantity: 50 }],
      country: "us",
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.country).toBe("US")
      expect(ok.items[0].quantity).toBe(50)
    }

    expect(parseUpdateLineBody({ quantity: 51 }).ok).toBe(false)
    expect(parseUpdateLineBody({}).ok).toBe(false)
    expect(parseUpdateLineBody({ quantity: 3 }).ok).toBe(true)
  })

  it("computes subtotal, shipping estimate, and totals from backend cart and region country list (never from currency)", () => {
    const cart = {
      id: "cart_01234567890",
      currency_code: "usd",
      item_subtotal: 39.9,
      region: {
        id: "reg_ca",
        currency_code: "usd",
        countries: [{ iso_2: "ca" }],
      },
      items: [{ id: "li_1", title: "Mug", quantity: 2, unit_price: 19.95, total: 39.9 }],
    }

    // Region has CA even though currency is USD -> destination country is CA, NOT US!
    // Since US-only shipping is enabled, CA returns null shipping_estimate instead of falling back to US.
    expect(resolveCartCountryFromRegion(cart)).toBe("CA")
    const totals = computeAuthoritativeCartTotals(cart)
    expect(totals.country).toBe("CA")
    expect(totals.subtotal).toBe(39.9)
    expect(totals.shipping_estimate).toBeNull()
    expect(totals.total_estimate).toBe(39.9)

    // Unsupported country gets null shipping estimate instead of falling back to US
    const jpCart = {
      ...cart,
      region: { id: "reg_jp", currency_code: "usd", countries: [{ iso_2: "jp" }] },
    }
    const jpTotals = computeAuthoritativeCartTotals(jpCart)
    expect(jpTotals.country).toBe("JP")
    expect(jpTotals.shipping_estimate).toBeNull()
    expect(jpTotals.total_estimate).toBe(39.9)
  })
})
