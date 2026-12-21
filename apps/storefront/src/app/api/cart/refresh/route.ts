import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import { guardMutatingRequest, readBoundedJsonBody } from "@/lib/api-guard"
import { CART_REFRESH_SCHEMA } from "@/lib/api-schemas"
import {
  CART_COOKIE_NAME,
  enrichCart,
  recreateCartWithSameLines,
} from "@/lib/cart-server"
import {
  buildSessionCookieOptions,
  COUNTRY_COOKIE_NAME,
  encodeCartCookieRecord,
  isValidOwnerToken,
  parseCartCookieRecord,
  UPLOAD_OWNER_COOKIE,
} from "@/lib/cookie-options"

/**
 * N23b: Recreates the shopper's cart with a fresh server-issued checkout secret
 * while preserving all current cart line items.
 */
export async function POST(request: Request) {
  const blocked = guardMutatingRequest(request, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(request, {
    schema: CART_REFRESH_SCHEMA,
  })
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: parsed.status, headers: { "Cache-Control": "no-store" } }
    )
  }

  const store = await cookies()
  const existingCookie = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)
  const oldCartId = existingCookie?.cartId || ""
  if (!oldCartId) {
    return NextResponse.json(
      { error: "Your cart is empty." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    )
  }

  const preferredCountry = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || undefined
  const rawOwner = store.get(UPLOAD_OWNER_COOKIE)?.value?.trim() || ""
  const ownerToken = isValidOwnerToken(rawOwner) ? rawOwner : null

  const recreated = await recreateCartWithSameLines({
    oldCartId,
    preferredCountry,
    ownerToken,
  })
  if (!recreated.ok) {
    return NextResponse.json(
      { error: recreated.error },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    )
  }

  const enriched = await enrichCart(recreated.data)
  const response = NextResponse.json(
    { cart: enriched, refreshed: true },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  )
  response.cookies.set(
    CART_COOKIE_NAME,
    encodeCartCookieRecord(recreated.id, recreated.checkoutSecret),
    buildSessionCookieOptions(request)
  )
  return response
}
