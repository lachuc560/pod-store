import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import {
  buildEmptyCart,
  CART_COOKIE_NAME,
  enrichCart,
  retrieveBackendCart,
} from "@/lib/cart-server"
import { COUNTRY_COOKIE_NAME, parseCartCookieRecord } from "@/lib/cookie-options"

export async function GET() {
  const store = await cookies()
  const cartId = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)?.cartId || ""
  const country = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || null

  if (!cartId) {
    return NextResponse.json(
      { cart: buildEmptyCart(country || "US") },
      { headers: { "Cache-Control": "no-store" } }
    )
  }

  const result = await retrieveBackendCart(cartId, country)
  if (result.status === "not_found") {
    const res = NextResponse.json(
      { cart: buildEmptyCart(country || "US") },
      { headers: { "Cache-Control": "no-store" } }
    )
    res.cookies.delete(CART_COOKIE_NAME)
    return res
  }

  // Item 13 (A23): A backend error NEVER clears or replaces the cart cookie.
  if (result.status === "error") {
    return NextResponse.json(
      { error: "Could not load your cart right now. Please try again." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    )
  }

  const enriched = await enrichCart(result.data)
  return NextResponse.json(
    { cart: enriched },
    { headers: { "Cache-Control": "no-store" } }
  )
}
