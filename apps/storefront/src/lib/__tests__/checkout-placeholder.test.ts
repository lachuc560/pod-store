import { describe, expect, it } from "vitest"
import { stripPlaceholderMetadata, type CheckoutSession } from "../checkout-server"

describe("Item 13: production checkout strips all placeholder metadata", () => {
  it("recursively removes placeholder, tax_placeholder, and shipping_placeholder from checkout session data", () => {
    const raw: CheckoutSession = {
      cart_id: "cart_01",
      region_id: "reg_us",
      currency: "usd",
      email: "buyer@example.com",
      shipping_address: null,
      selected_shipping_option_id: "so_std",
      shipping_options: [
        {
          id: "so_std",
          name: "Standard Shipping",
          amount: 5.99,
          currency: "usd",
          estimate_label: "5-8 business days",
          arrival_start: "2026-12-10",
          arrival_end: "2026-12-14",
          placeholder: true,
        },
      ],
      payment_providers: [],
      payment_collection_id: null,
      active_payment_session: null,
      promo_codes: [],
      totals: {
        subtotal: 24.99,
        discount_total: 0,
        shipping_total: 5.99,
        tax_total: 1.75,
        total: 32.73,
        tax_placeholder: true,
        shipping_placeholder: true,
      },
      site_statements: {
        returns: { text: "30-day reprint or refund.", placeholder: true },
        delivery_note: { text: "Printed to order.", placeholder: true },
        free_shipping_threshold: { amount: 75, currency: "USD", placeholder: true },
      },
      item_count: 1,
    }

    const sanitized = stripPlaceholderMetadata(raw)
    const serialized = JSON.stringify(sanitized)
    expect(serialized.toLowerCase()).not.toContain("placeholder")
    expect(sanitized.totals.total).toBe(32.73)
    expect(sanitized.shipping_options[0].name).toBe("Standard Shipping")
    expect(sanitized.site_statements.returns?.text).toBe("30-day reprint or refund.")
  })
})
