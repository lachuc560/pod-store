import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockCookies = new Map<string, string>()

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get(name: string) {
      const value = mockCookies.get(name)
      return value !== undefined ? { name, value } : undefined
    },
  }),
}))

vi.mock("@/lib/account-server", () => ({
  getCustomerTokenFromCookies: async () => null,
}))

vi.mock("@/lib/medusa", () => ({
  fetchStoreRegions: async () => ({
    ok: true,
    regions: [
      {
        id: "reg_01USDEFAULT",
        currency_code: "usd",
        countries: [{ iso_2: "us" }],
      },
    ],
  }),
}))

import { POST as checkoutCompletePost } from "@/app/api/checkout/complete/route"
import { CART_COOKIE_NAME, parseCartCookieRecord } from "@/lib/cookie-options"

describe("T17 Item 2 (N23b): storefront legacy guest cart refresh on CART_REFRESH_REQUIRED", () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    mockCookies.clear()
    process.env.BFF_AUTH_SECRET = "t17-storefront-bff-secret-0123456789abcdef0123456789"
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = "http://127.0.0.1:59000"
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it("refuses completion with refresh message and creates a new server-backed cart with the same lines", async () => {
    const legacyCartId = "cart_01LEGACYPRE16CART001"
    const newCartId = "cart_01REFRESHEDNEWCART01"
    const newSecret = "a".repeat(64)

    // Pre-T16 legacy cookie: cartId only, no checkout secret
    mockCookies.set(CART_COOKIE_NAME, legacyCartId)

    const fetchCalls: Array<{ url: string; method: string; body?: unknown }> = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method || "GET").toUpperCase()
      const parsedBody =
        typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined
      fetchCalls.push({ url, method, body: parsedBody })

      // 1. Backend refuses legacy guest cart completion with 409 + CART_REFRESH_REQUIRED
      if (url.endsWith("/store/pod/checkout/complete") && method === "POST") {
        return new Response(
          JSON.stringify({
            code: "CART_REFRESH_REQUIRED",
            error:
              "Your cart session needs to be refreshed before checkout. Please refresh your cart to continue.",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        )
      }

      // 2. Storefront retrieves old cart lines
      if (url.includes(`/store/pod/carts/${legacyCartId}`) && method === "GET") {
        return new Response(
          JSON.stringify({
            cart: {
              id: legacyCartId,
              currency_code: "usd",
              items: [
                {
                  id: "cali_1",
                  title: "Standard Mug",
                  variant_id: "variant_01MUG",
                  quantity: 2,
                  unit_price: 18,
                  metadata: { _qty_break: { pct: 10 } },
                },
                {
                  id: "cali_2",
                  title: "Custom Ornament",
                  variant_id: "variant_01ORN",
                  quantity: 1,
                  unit_price: 22,
                  metadata: {
                    _template: "ornament@1",
                    _data: { name: "Alex" },
                    _config: "cfg_hash_123",
                    _snapshot: "snap_old_1",
                    _low_resolution: false,
                  },
                },
              ],
            },
            totals: {
              country: "US",
              currency: "USD",
              count: 3,
              subtotal: 58,
              shipping_estimate: 5.99,
              free_shipping_threshold: null,
              total_estimate: 63.99,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }

      // 3. Storefront creates new cart via server-only POST /store/pod/carts
      if (url.endsWith("/store/pod/carts") && method === "POST") {
        return new Response(
          JSON.stringify({
            cart: { id: newCartId, region_id: "reg_01USDEFAULT", currency_code: "usd" },
            checkout_secret: newSecret,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }

      // 4. Storefront copies lines into the new cart
      if (url.endsWith(`/store/pod/carts/${newCartId}/items`) && method === "POST") {
        return new Response(
          JSON.stringify({
            cart: {
              id: newCartId,
              currency_code: "usd",
              items: [],
            },
            totals: {
              country: "US",
              currency: "USD",
              count: 3,
              subtotal: 58,
              shipping_estimate: 5.99,
              free_shipping_threshold: null,
              total_estimate: 63.99,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }

      throw new Error(`Unexpected fetch call: ${method} ${url}`)
    }) as typeof globalThis.fetch

    const req = new Request("http://localhost:58000/api/checkout/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:58000",
        Host: "localhost:58000",
      },
      body: JSON.stringify({ provider_id: "pp_manual-test_dev" }),
    })

    const res = await checkoutCompletePost(req)
    expect(res.status).toBe(409)
    const json = (await res.json()) as Record<string, unknown>
    expect(json.code).toBe("CART_REFRESH_REQUIRED")
    expect(String(json.error || "")).toMatch(/refresh/i)
    expect(json.cart_refreshed).toBe(true)
    expect(json.new_cart_id).toBe(newCartId)
    expect(json.order).toBeUndefined()
    expect(json.order_id).toBeUndefined()

    // Never called raw /store/carts directly; used server-only /store/pod/carts
    expect(fetchCalls.some((c) => c.url.endsWith("/store/carts"))).toBe(false)
    const createCall = fetchCalls.find((c) => c.url.endsWith("/store/pod/carts"))
    expect(createCall).toBeDefined()
    expect(createCall?.body).toEqual({ region_id: "reg_01USDEFAULT" })

    // Copied exact lines (stripping server-managed _snapshot/_low_resolution/_qty_break)
    const addCall = fetchCalls.find((c) => c.url.endsWith(`/store/pod/carts/${newCartId}/items`))
    expect(addCall).toBeDefined()
    expect(addCall?.body).toEqual({
      country: "US",
      items: [
        { variant_id: "variant_01MUG", quantity: 2 },
        {
          variant_id: "variant_01ORN",
          quantity: 1,
          metadata: {
            _template: "ornament@1",
            _data: { name: "Alex" },
            _config: "cfg_hash_123",
          },
        },
      ],
    })

    // Cookie updated to newCartId.newSecret
    const setCookie = res.headers.get("set-cookie") || ""
    const cookieMatch = setCookie.match(/pod_cart_id=([^;]+)/)
    expect(cookieMatch).toBeTruthy()
    const parsedCookie = parseCartCookieRecord(decodeURIComponent(cookieMatch![1]))
    expect(parsedCookie).toEqual({
      cartId: newCartId,
      checkoutSecret: newSecret,
    })
  })
})
