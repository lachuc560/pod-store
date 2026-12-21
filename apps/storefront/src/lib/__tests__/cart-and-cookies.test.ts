import { describe, expect, it } from "vitest"
import { validateAddItemsPayload } from "@/app/api/cart/items/route"
import { validatePatchLinePayload } from "@/app/api/cart/items/[lineId]/route"
import { createCartMutationSerializer } from "@/components/CartContext"
import { enrichCart } from "@/lib/cart-server"
import {
  buildSessionCookieOptions,
  encodeCartCookieRecord,
  isSecureCookieRequest,
  parseCartCookieRecord,
} from "@/lib/cookie-options"

describe("storefront cookie security, schema validation, and cart mutation serializer", () => {
  it("sets httpOnly, SameSite=Lax, and Secure when not on localhost (A19)", () => {
    const localReq = new Request("http://localhost:58000/api/cart/items", {
      headers: { host: "localhost:58000" },
    })
    const localOpts = buildSessionCookieOptions(localReq)
    expect(localOpts.httpOnly).toBe(true)
    expect(localOpts.sameSite).toBe("lax")
    expect(localOpts.secure).toBe(false)

    const prodReq = new Request("https://shop.example.com/api/cart/items", {
      headers: { host: "shop.example.com", "x-forwarded-proto": "https" },
    })
    const prodOpts = buildSessionCookieOptions(prodReq)
    expect(prodOpts.httpOnly).toBe(true)
    expect(prodOpts.sameSite).toBe("lax")
    expect(prodOpts.secure).toBe(true)
    expect(isSecureCookieRequest(prodReq)).toBe(true)
  })

  it("validates cart item batch and patch payloads strictly (max 12 lines, max qty 50) (A25, A26)", () => {
    expect(validateAddItemsPayload(null).ok).toBe(false)
    expect(validateAddItemsPayload({ items: [] }).ok).toBe(false)

    const thirteen = Array.from({ length: 13 }, (_, i) => ({
      variant_id: `variant_${i}`,
      quantity: 1,
    }))
    expect(validateAddItemsPayload({ items: thirteen }).ok).toBe(false)

    expect(
      validateAddItemsPayload({
        items: [{ variant_id: "variant_1", quantity: 51 }],
      }).ok
    ).toBe(false)

    expect(
      validateAddItemsPayload({
        items: [{ variant_id: "variant_1", quantity: 50 }],
      }).ok
    ).toBe(true)

    expect(validatePatchLinePayload({ quantity: 51 }).ok).toBe(false)
    expect(validatePatchLinePayload({ quantity: "2" }).ok).toBe(false)
    expect(validatePatchLinePayload({ quantity: 50 }).ok).toBe(true)
  })

  it("serialises concurrent first-time cart mutations so parallel adds end in one cart (A22)", async () => {
    const enqueue = createCartMutationSerializer()
    const order: string[] = []
    let activeCartId: string | null = null
    const seenCartIds: string[] = []

    const addOne = (label: string) =>
      enqueue(async () => {
        order.push(`start:${label}`)
        await new Promise((r) => setTimeout(r, 20))
        if (!activeCartId) {
          activeCartId = "cart_single_shared"
        }
        seenCartIds.push(activeCartId)
        order.push(`end:${label}`)
        return activeCartId
      })

    const [c1, c2] = await Promise.all([addOne("first"), addOne("second")])
    expect(c1).toBe("cart_single_shared")
    expect(c2).toBe("cart_single_shared")
    expect(order).toEqual(["start:first", "end:first", "start:second", "end:second"])
    expect(seenCartIds).toEqual(["cart_single_shared", "cart_single_shared"])
  })

  it("uses pre-tax item.subtotal for line_total so cart lines add up to subtotal (T13 item 1)", async () => {
    const enriched = await enrichCart({
      cart: {
        id: "cart_01TESTLINE",
        currency_code: "usd",
        items: [
          {
            id: "li_mug_1",
            title: "Wildflower Name Mug",
            variant_id: "variant_mug_1",
            variant_title: "11oz White",
            product_id: "prod_mug_1",
            quantity: 2,
            unit_price: 18.95,
            subtotal: 37.9,
            total: 40.36, // tax-inclusive total that previously caused $40.36 vs $37.90 mismatch
          },
        ],
      },
      totals: {
        country: "US",
        currency: "USD",
        count: 2,
        subtotal: 37.9,
        shipping_estimate: 5.95,
        free_shipping_threshold: null,
        total_estimate: 43.85,
      },
    })

    expect(enriched.items).toHaveLength(1)
    expect(enriched.items[0].line_total).toBe(37.9)
    const sumOfLines = enriched.items.reduce((sum, li) => sum + li.line_total, 0)
    expect(Number(sumOfLines.toFixed(2))).toBe(enriched.subtotal)
  })

  it("encodes and parses the httpOnly cart cookie record carrying cart id and checkout secret (N23)", () => {
    const cartId = "cart_01M8Z4YQZMBY1QCTV2N84MFE54"
    const secret = "a".repeat(64)
    const encoded = encodeCartCookieRecord(cartId, secret)
    expect(encoded).toBe(`${cartId}.${secret}`)

    const parsed = parseCartCookieRecord(encoded)
    expect(parsed).toEqual({ cartId, checkoutSecret: secret })

    // Legacy cart id without secret parses cartId with null secret (never invents a secret)
    expect(parseCartCookieRecord(cartId)).toEqual({ cartId, checkoutSecret: null })
    // Invalid secret or invalid cart id fails safely
    expect(parseCartCookieRecord(`${cartId}.not-hex`)).toEqual({ cartId, checkoutSecret: null })
    expect(parseCartCookieRecord("bad_id")).toBeNull()
  })
})
