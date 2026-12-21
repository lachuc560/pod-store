import {
  isPlainObject,
  MAX_CART_BATCH_LINES,
  MAX_LINE_QUANTITY,
} from "@pod-store/personalizer"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import {
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { CART_ADD_ITEMS_SCHEMA } from "@/lib/api-schemas"
import {
  addBackendCartItemsBatch,
  CART_COOKIE_NAME,
  createMedusaCart,
  enrichCart,
  retrieveBackendCart,
} from "@/lib/cart-server"
import {
  buildSessionCookieOptions,
  COUNTRY_COOKIE_NAME,
  encodeCartCookieRecord,
  isValidOwnerToken,
  parseCartCookieRecord,
  UPLOAD_OWNER_COOKIE,
} from "@/lib/cookie-options"

export interface ValidatedAddItem {
  variant_id: string
  quantity: number
  metadata?: Record<string, unknown>
}

export function validateAddItemsPayload(
  raw: unknown
):
  | {
      ok: true
      items: ValidatedAddItem[]
      preferred_shipping_code?: "standard" | "premium"
    }
  | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Request body must be a JSON object." }
  }

  let list: unknown[]
  if (raw.items !== undefined) {
    if (!Array.isArray(raw.items)) {
      return { ok: false, error: "items must be an array." }
    }
    list = raw.items
  } else if (raw.variant_id !== undefined) {
    list = [
      {
        variant_id: raw.variant_id,
        quantity: raw.quantity === undefined ? 1 : raw.quantity,
        metadata: raw.metadata,
      },
    ]
  } else {
    return { ok: false, error: "At least one cart item is required." }
  }

  if (list.length === 0) {
    return { ok: false, error: "At least one cart item is required." }
  }
  if (list.length > MAX_CART_BATCH_LINES) {
    return {
      ok: false,
      error: `You can add at most ${MAX_CART_BATCH_LINES} lines at once.`,
    }
  }

  const parsed: ValidatedAddItem[] = []
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i]
    if (!isPlainObject(entry)) {
      return { ok: false, error: `items[${i}] must be an object.` }
    }
    if (typeof entry.variant_id !== "string" || !entry.variant_id.trim()) {
      return { ok: false, error: "Each item requires a variant_id." }
    }
    if (
      typeof entry.quantity !== "number" ||
      !Number.isInteger(entry.quantity) ||
      entry.quantity < 1 ||
      entry.quantity > MAX_LINE_QUANTITY
    ) {
      return {
        ok: false,
        error: `Quantity must be a whole number between 1 and ${MAX_LINE_QUANTITY}.`,
      }
    }
    let metadata: Record<string, unknown> | undefined
    if (entry.metadata !== undefined && entry.metadata !== null) {
      if (!isPlainObject(entry.metadata)) {
        return { ok: false, error: "Item metadata must be an object." }
      }
      metadata = entry.metadata
    }
    parsed.push({
      variant_id: entry.variant_id.trim(),
      quantity: entry.quantity,
      ...(metadata ? { metadata } : {}),
    })
  }

  const rawPref =
    typeof raw.preferred_shipping_code === "string"
      ? raw.preferred_shipping_code.trim().toLowerCase()
      : ""
  const preferredShippingCode =
    rawPref === "standard" || rawPref === "premium" ? rawPref : undefined

  return {
    ok: true,
    items: parsed,
    ...(preferredShippingCode ? { preferred_shipping_code: preferredShippingCode } : {}),
  }
}

export async function POST(request: Request) {
  const blocked = guardMutatingRequest(request, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<unknown>(request, { schema: CART_ADD_ITEMS_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const rawBody = parsed.data

  const validated = validateAddItemsPayload(rawBody)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }

  const store = await cookies()
  const existingCookie = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)
  let cartId = existingCookie?.cartId || ""
  let cartSecret = existingCookie?.checkoutSecret || null
  const preferredCountry = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || undefined
  const rawOwner = store.get(UPLOAD_OWNER_COOKIE)?.value?.trim() || ""
  const ownerToken = isValidOwnerToken(rawOwner) ? rawOwner : null

  let needsNewCart = !cartId
  if (cartId) {
    const check = await retrieveBackendCart(cartId, preferredCountry)
    if (check.status === "error") {
      // Item 13 (A23): NEVER replace or clear cart cookie on backend outage
      return NextResponse.json(
        { error: "Cart service is temporarily unavailable. Please try again." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      )
    }
    if (check.status === "not_found") {
      needsNewCart = true
    }
  }

  let createdNew = false
  if (needsNewCart) {
    try {
      const created = await createMedusaCart(preferredCountry)
      cartId = created.id
      cartSecret = created.checkoutSecret
      createdNew = true
    } catch {
      return NextResponse.json(
        { error: "Could not start shopping cart. Please try again." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      )
    }
  }

  const cartCookieValue = cartSecret ? encodeCartCookieRecord(cartId, cartSecret) : cartId

  // Item 14 (A21): All-or-nothing batch add in ONE backend call
  const result = await addBackendCartItemsBatch(
    cartId,
    {
      items: validated.items,
      ...(preferredCountry ? { country: preferredCountry } : {}),
      ...(validated.preferred_shipping_code
        ? { preferred_shipping_code: validated.preferred_shipping_code }
        : {}),
    },
    ownerToken
  )

  const cookieOpts = buildSessionCookieOptions(request)

  if (!result.ok) {
    const errRes = NextResponse.json(
      { error: result.error },
      {
        status: result.status >= 400 && result.status < 500 ? result.status : 502,
        headers: { "Cache-Control": "no-store" },
      }
    )
    if (createdNew) {
      errRes.cookies.set(CART_COOKIE_NAME, cartCookieValue, cookieOpts)
    }
    return errRes
  }

  const enriched = await enrichCart(result.data)
  const res = NextResponse.json(
    { cart: enriched },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  )
  res.cookies.set(CART_COOKIE_NAME, cartCookieValue, cookieOpts)
  return res
}
