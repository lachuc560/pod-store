import { describe, expect, it } from "vitest"
import {
  buildOrderConfirmationViewModel,
  DEFAULT_STORE_TIMEZONE,
  formatOrderDate,
  renderOrderConfirmationEmailHtml,
  type OrderConfirmationData,
} from "./order-confirmation.js"

const BASE_ORDER: OrderConfirmationData = {
  order_id: "order_01TESTDATE",
  order_number: "1042",
  // 2026-12-04T02:30:00Z is December 3, 2026 at 20:30 in America/Chicago (UTC-6),
  // and 2026-12-04T06:30:00Z is December 4, 2026 at 00:30 in America/Chicago (UTC-6).
  placed_at: "2026-12-04T06:30:00Z",
  email: "shopper@example.com",
  store_name: "POD Store",
  store_url: "http://localhost:58000",
  currency: "USD",
  subtotal: 37.9,
  discount_total: 0,
  discount_codes: [],
  shipping_total: 5.95,
  tax_total: 2.46,
  tax_placeholder: true,
  store_timezone: "America/Chicago",
  total: 46.31,
  shipping_address: {
    first_name: "Jamie",
    last_name: "Rivera",
    address_1: "742 Evergreen Terrace",
    city: "Austin",
    province: "TX",
    postal_code: "78701",
    country_code: "US",
  },
  delivery: {
    method_name: "Standard US Shipping",
    estimate_label: "Estimated arrival Dec 10 to Dec 14",
    placeholder: true,
  },
  payment_method_label: "Test Payment",
  items: [
    {
      id: "li_1",
      title: "Wildflower Name Mug",
      variant_title: "11oz White",
      quantity: 2,
      unit_price: 18.95,
      line_total: 37.9,
      is_personalised: true,
      answers: [{ fieldId: "headline", label: "Name", value: "Maya" }],
    },
  ],
  returns_statement: {
    text: "30-day reprint or refund if anything arrives damaged or misprinted.",
    placeholder: true,
  },
}

describe("order confirmation formatting, timezone, and placeholder copy (T13 items 8 & 9)", () => {
  it("formats dates in the configured store timezone rather than UTC", () => {
    expect(DEFAULT_STORE_TIMEZONE).toBe("America/Chicago")

    // 2026-12-04T03:00:00Z is Dec 3 in America/Chicago (UTC-6) and Dec 4 in UTC and Asia/Bangkok (UTC+7)
    expect(formatOrderDate("2026-12-04T03:00:00Z", "America/Chicago")).toBe("December 3, 2026")
    expect(formatOrderDate("2026-12-04T03:00:00Z", "Asia/Bangkok")).toBe("December 4, 2026")

    // 2026-12-04T06:30:00Z is Dec 4 in America/Chicago
    expect(formatOrderDate("2026-12-04T06:30:00Z", "America/Chicago")).toBe("December 4, 2026")
    // Default timezone is America/Chicago
    expect(formatOrderDate("2026-12-04T03:00:00Z")).toBe("December 3, 2026")

    const vmChicago = buildOrderConfirmationViewModel({
      ...BASE_ORDER,
      placed_at: "2026-12-04T03:00:00Z",
      store_timezone: "America/Chicago",
    })
    expect(vmChicago.placed_date_label).toBe("December 3, 2026")

    const vmTokyo = buildOrderConfirmationViewModel({
      ...BASE_ORDER,
      placed_at: "2026-12-04T03:00:00Z",
      store_timezone: "Asia/Tokyo",
    })
    expect(vmTokyo.placed_date_label).toBe("December 4, 2026")
  })

  it("never renders the word placeholder in view model or rendered confirmation email HTML", () => {
    const vm = buildOrderConfirmationViewModel(BASE_ORDER)
    const taxRow = vm.total_rows.find((r) => r.id === "tax")
    expect(taxRow).toBeDefined()
    expect(taxRow?.label).toBe("Estimated tax")
    expect(taxRow?.note).toBeUndefined()

    const html = renderOrderConfirmationEmailHtml(BASE_ORDER)
    expect(html.toLowerCase()).not.toContain("placeholder")
    expect(html).toContain("Estimated tax")
    expect(html).not.toContain("Placeholder rate table")
  })
})
