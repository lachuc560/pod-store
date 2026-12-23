import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}))

vi.mock("@/lib/account-server", () => ({
  getCustomerTokenFromCookies: async () => null,
}))

import { CartSummary } from "@/components/CartSummary"
import { CheckoutSummary } from "@/app/checkout/CheckoutSummary"
import { deleteMedusaCartLineItem, type EnrichedCart } from "@/lib/cart-server"
import { buildCheckoutPrefill, type CheckoutSession } from "@/lib/checkout-server"
import { computeFreeShippingProgress, formatFreeShippingBannerMessage } from "@/lib/free-shipping"

function cart(overrides: Partial<EnrichedCart> = {}): EnrichedCart {
  return {
    id: "cart_01TESTCARTMONEY01",
    country: "US",
    currency: "USD",
    count: 1,
    subtotal: 44.95,
    discount_total: 4.5,
    promo_codes: ["WELCOME10"],
    shipping_estimate: 5.95,
    free_shipping_threshold: { amount: 75, currency: "USD", remaining: 34.55, qualified: false },
    total_estimate: 46.4,
    items: [],
    ...overrides,
  }
}

describe("bug 5: cart summary shows the applied code and discount", () => {
  it("renders the discount line with the code and the discounted estimate", () => {
    const html = renderToStaticMarkup(<CartSummary cart={cart()} />)
    expect(html).toContain("Discount (WELCOME10)")
    expect(html).toContain('data-testid="cart-discount"')
    expect(html).toContain("-$4.50")
    expect(html).toContain("$46.40")
    expect(html).toContain("after discounts")
  })

  it("shows no discount line without a code, and Free once the threshold is met after discounts", () => {
    const html = renderToStaticMarkup(
      <CartSummary
        cart={cart({
          count: 2,
          subtotal: 85.4,
          discount_total: 8.54,
          shipping_estimate: 0,
          free_shipping_threshold: { amount: 75, currency: "USD", remaining: 0, qualified: true },
          total_estimate: 76.86,
        })}
      />
    )
    expect(html).toContain("qualifies for free standard shipping ($75.00 or more after discounts)")
    expect(html).toContain(">Free<")
    const plain = renderToStaticMarkup(
      <CartSummary cart={cart({ discount_total: 0, promo_codes: [], total_estimate: 50.9 })} />
    )
    expect(plain).not.toContain("cart-discount")
  })

  it("measures free-shipping progress on the discounted amount", () => {
    const html = renderToStaticMarkup(<CartSummary cart={cart()} />)
    // 40.45 of 75 is 54%, not 60% from the undiscounted subtotal.
    expect(html).toContain('aria-valuenow="54"')
  })

  it("keeps banner, cart summary, and checkout summary identical when subtotal is $80.00 before WELCOME10 and $72.00 after", () => {
    const progress = computeFreeShippingProgress({
      subtotal: 80,
      discountTotal: 8,
      thresholdAmount: 75,
      currency: "USD",
    })
    expect(progress).toEqual({
      amount: 75,
      currency: "USD",
      itemsAfterDiscount: 72,
      remaining: 3,
      qualified: false,
      percent: 96,
    })
    const expectedBanner = formatFreeShippingBannerMessage(progress!)
    expect(expectedBanner).toBe(
      "Add $3.00 more for free standard shipping ($75.00 or more after discounts)."
    )

    const cartOverBeforePromo = cart({
      count: 2,
      subtotal: 80,
      discount_total: 8,
      promo_codes: ["WELCOME10"],
      shipping_estimate: 6.95,
      free_shipping_threshold: { amount: 75, currency: "USD", remaining: 3, qualified: false },
      total_estimate: 78.95,
    })
    const cartHtml = renderToStaticMarkup(<CartSummary cart={cartOverBeforePromo} />)
    expect(cartHtml).toContain(expectedBanner)
    expect(cartHtml).toContain("$6.95")
    expect(cartHtml).toContain("$78.95")

    const session: CheckoutSession = {
      cart_id: cartOverBeforePromo.id!,
      region_id: "reg_us",
      currency: "USD",
      email: "buyer@example.com",
      shipping_address: null,
      selected_shipping_option_id: null,
      shipping_options: [
        {
          id: "so_std",
          code: "standard",
          name: "Standard Shipping",
          amount: 6.95,
          currency: "USD",
          estimate_label: null,
          arrival_start: null,
          arrival_end: null,
        },
      ],
      payment_providers: [],
      payment_collection_id: null,
      active_payment_session: null,
      promo_codes: ["WELCOME10"],
      totals: {
        subtotal: 80,
        discount_total: 8,
        shipping_total: 0,
        tax_total: 0,
        total: 72,
      },
      site_statements: {
        returns: null,
        delivery_note: null,
        free_shipping_threshold: { amount: 75, currency: "USD" },
      },
      item_count: 2,
    }
    const checkoutHtml = renderToStaticMarkup(
      <CheckoutSummary
        cart={cartOverBeforePromo}
        session={session}
        onSessionUpdate={() => {}}
        mode="desktop"
      />
    )
    expect(checkoutHtml).toContain(expectedBanner)
    expect(checkoutHtml).toContain("$6.95")
    expect(checkoutHtml).toContain("$78.95")
  })
})

describe("bug 3: line delete goes through the repricing pod route", () => {
  const originalFetch = globalThis.fetch
  beforeEach(() => {
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = "http://127.0.0.1:59000"
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it("calls DELETE /store/pod/carts/:id/items/:lineId", async () => {
    const calls: Array<{ url: string; method: string }> = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: (init?.method || "GET").toUpperCase() })
      return new Response(JSON.stringify({ cart: {}, totals: {} }), { status: 200 })
    }) as typeof globalThis.fetch
    const out = await deleteMedusaCartLineItem("cart_01TESTCARTMONEY01", "cali_01LINE")
    expect(out.ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("DELETE")
    expect(calls[0].url).toBe(
      "http://127.0.0.1:59000/store/pod/carts/cart_01TESTCARTMONEY01/items/cali_01LINE"
    )
  })
})

describe("bug 6: checkout prefill for a signed-in customer", () => {
  const customer = {
    email: "saved@example.com",
    phone: "5125550100",
    addresses: [
      {
        first_name: "Other",
        last_name: "Place",
        address_1: "9 Side St",
        address_2: "",
        city: "Dallas",
        province: "TX",
        postal_code: "75201",
        country_code: "us",
        phone: "",
        is_default_shipping: false,
      },
      {
        first_name: "Sam",
        last_name: "Rivera",
        address_1: "1 Main St",
        address_2: "Apt 2",
        city: "Austin",
        province: "us-tx",
        postal_code: "78701",
        country_code: "us",
        phone: "",
        is_default_shipping: true,
      },
    ],
  }

  it("fills email and the default shipping address when the cart has none", () => {
    const out = buildCheckoutPrefill({ email: null, shipping_address: null }, customer)
    expect(out.email).toBe("saved@example.com")
    expect(out.shipping_address).toEqual({
      first_name: "Sam",
      last_name: "Rivera",
      address_1: "1 Main St",
      address_2: "Apt 2",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      phone: "5125550100",
    })
  })

  it("keeps what the cart already holds", () => {
    const out = buildCheckoutPrefill(
      {
        email: "cart@example.com",
        shipping_address: {
          first_name: "Cart",
          last_name: "Holder",
          address_1: "5 Cart Rd",
          address_2: "",
          city: "Reno",
          province: "NV",
          postal_code: "89501",
          country_code: "US",
          phone: "",
        },
      },
      customer
    )
    expect(out.email).toBe("cart@example.com")
    expect(out.shipping_address?.address_1).toBe("5 Cart Rd")
  })

  it("leaves the address empty for guests, no default, or a non-US default", () => {
    expect(buildCheckoutPrefill({ email: null, shipping_address: null }, null)).toEqual({
      email: "",
      shipping_address: null,
    })
    const noDefault = { ...customer, addresses: [customer.addresses[0]] }
    expect(buildCheckoutPrefill({ email: null, shipping_address: null }, noDefault).shipping_address).toBeNull()
    const abroad = {
      ...customer,
      addresses: [{ ...customer.addresses[1], country_code: "ca" }],
    }
    expect(buildCheckoutPrefill({ email: null, shipping_address: null }, abroad).shipping_address).toBeNull()
  })
})
