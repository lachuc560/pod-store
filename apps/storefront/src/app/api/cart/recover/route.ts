import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { CART_RECOVER_SCHEMA } from "@/lib/api-schemas"
import { CART_COOKIE_NAME, retrieveBackendCart } from "@/lib/cart-server"
import {
  buildSessionCookieOptions,
  encodeCartCookieRecord,
  parseCartCookieRecord,
} from "@/lib/cookie-options"
import { requestCartRecovery } from "@/lib/email-links-server"

const STATUS = { invalid: 400, expired: 410, unavailable: 410, error: 503 } as const

/**
 * Opens the cart from a reminder email. The backend hands over a new cart with the same
 * lines and a new checkout secret, which go straight into the httpOnly cart cookie; the
 * browser never sees either. A cart already in use on this device is only swapped out
 * after the shopper agrees (`replace`).
 */
export async function POST(request: Request) {
  const blocked = guardMutatingRequest(request, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<{ token: string; replace?: boolean }>(request, {
    schema: CART_RECOVER_SCHEMA,
  })
  const noStore = { "Cache-Control": "no-store" }
  if (!parsed.ok) {
    // A cut-off link fails the schema: tell the page, so it does not blame the shop.
    return NextResponse.json(
      { error: parsed.error, ...(parsed.status === 400 ? { status: "invalid" } : {}) },
      { status: parsed.status, headers: noStore }
    )
  }

  const bff = forwardShopperIpHeaders(request)
  const store = await cookies()
  const currentCartId = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)?.cartId ?? null
  const token = parsed.data.token

  if (currentCartId && parsed.data.replace !== true) {
    const check = await requestCartRecovery({ token, mode: "check", currentCartId }, bff)
    if (check.status === "current") {
      return NextResponse.json({ status: "current" }, { headers: noStore })
    }
    if (check.status !== "ready") {
      const status = check.status === "restored" ? "error" : check.status
      return NextResponse.json({ status }, { status: STATUS[status], headers: noStore })
    }
    const current = await retrieveBackendCart(currentCartId)
    if (current.status === "error") {
      return NextResponse.json({ status: "error" }, { status: 503, headers: noStore })
    }
    if (current.status === "ok" && current.data.totals.count > 0) {
      return NextResponse.json(
        { status: "confirm", current_count: current.data.totals.count },
        { headers: noStore }
      )
    }
  }

  const result = await requestCartRecovery({ token, mode: "restore", currentCartId }, bff)
  if (result.status === "current") {
    return NextResponse.json({ status: "current" }, { headers: noStore })
  }
  if (result.status !== "restored") {
    const status = result.status === "ready" ? "error" : result.status
    return NextResponse.json({ status }, { status: STATUS[status], headers: noStore })
  }

  const response = NextResponse.json(
    { status: "restored", skipped: result.skipped },
    { headers: noStore }
  )
  response.cookies.set(
    CART_COOKIE_NAME,
    encodeCartCookieRecord(result.cart_id, result.checkout_secret),
    buildSessionCookieOptions(request)
  )
  return response
}
