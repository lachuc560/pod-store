import { isPlainObject, MAX_LINE_QUANTITY } from "@pod-store/personalizer"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import {
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { CART_PATCH_LINE_SCHEMA } from "@/lib/api-schemas"
import {
  buildEmptyCart,
  CART_COOKIE_NAME,
  deleteMedusaCartLineItem,
  enrichCart,
  retrieveBackendCart,
  updateBackendCartLineItem,
} from "@/lib/cart-server"
import {
  COUNTRY_COOKIE_NAME,
  isValidOwnerToken,
  parseCartCookieRecord,
  UPLOAD_OWNER_COOKIE,
} from "@/lib/cookie-options"

export function validatePatchLinePayload(
  raw: unknown
):
  | { ok: true; quantity?: number; metadata?: Record<string, unknown> }
  | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Request body must be a JSON object." }
  }

  let quantity: number | undefined
  if (raw.quantity !== undefined) {
    if (
      typeof raw.quantity !== "number" ||
      !Number.isInteger(raw.quantity) ||
      raw.quantity < 0 ||
      raw.quantity > MAX_LINE_QUANTITY
    ) {
      return {
        ok: false,
        error: `Quantity must be a whole number between 0 and ${MAX_LINE_QUANTITY}.`,
      }
    }
    quantity = raw.quantity
  }

  let metadata: Record<string, unknown> | undefined
  if (raw.metadata !== undefined) {
    if (!isPlainObject(raw.metadata)) {
      return { ok: false, error: "metadata must be an object." }
    }
    metadata = raw.metadata
  }

  if (quantity === undefined && metadata === undefined) {
    return { ok: false, error: "Provide quantity or metadata to update." }
  }

  return { ok: true, quantity, metadata }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ lineId: string }> }
) {
  const blocked = guardMutatingRequest(request, { expectedContentType: "json" })
  if (blocked) return blocked

  const { lineId } = await context.params
  const safeLineId = lineId?.trim()
  if (!safeLineId || !/^[a-zA-Z0-9_-]{6,80}$/.test(safeLineId)) {
    return NextResponse.json({ error: "Invalid line item id." }, { status: 400 })
  }

  const store = await cookies()
  const cartId = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)?.cartId || ""
  if (!cartId) {
    return NextResponse.json({ error: "No active cart found." }, { status: 404 })
  }

  const parsed = await readBoundedJsonBody<unknown>(request, { schema: CART_PATCH_LINE_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const rawBody = parsed.data

  const validated = validatePatchLinePayload(rawBody)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }

  const preferredCountry = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || undefined
  const rawOwner = store.get(UPLOAD_OWNER_COOKIE)?.value?.trim() || ""
  const ownerToken = isValidOwnerToken(rawOwner) ? rawOwner : null

  const result = await updateBackendCartLineItem(
    cartId,
    safeLineId,
    {
      ...(validated.quantity !== undefined ? { quantity: validated.quantity } : {}),
      ...(validated.metadata !== undefined ? { metadata: validated.metadata } : {}),
      ...(preferredCountry ? { country: preferredCountry } : {}),
    },
    ownerToken
  )

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status >= 400 && result.status < 500 ? result.status : 502,
        headers: { "Cache-Control": "no-store" },
      }
    )
  }

  const enriched = await enrichCart(result.data)
  return NextResponse.json(
    { cart: enriched },
    { headers: { "Cache-Control": "no-store" } }
  )
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ lineId: string }> }
) {
  const blocked = guardMutatingRequest(request, { expectedContentType: "none" })
  if (blocked) return blocked

  const { lineId } = await context.params
  const safeLineId = lineId?.trim()
  if (!safeLineId || !/^[a-zA-Z0-9_-]{6,80}$/.test(safeLineId)) {
    return NextResponse.json({ error: "Invalid line item id." }, { status: 400 })
  }

  const store = await cookies()
  const cartId = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)?.cartId || ""
  if (!cartId) {
    return NextResponse.json({ error: "No active cart found." }, { status: 404 })
  }
  const preferredCountry = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || null

  const before = await retrieveBackendCart(cartId, preferredCountry)
  if (before.status === "error") {
    return NextResponse.json(
      { error: "Cart service is temporarily unavailable. Please try again." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    )
  }

  const target =
    before.status === "ok"
      ? before.data.cart.items?.find((i) => i.id === safeLineId) ?? null
      : null

  // For Undo, keep only client-allowed personalisation keys (_template, _config, _data)
  let undoMetadata: Record<string, unknown> | undefined
  if (target?.metadata && isPlainObject(target.metadata)) {
    const clean: Record<string, unknown> = {}
    if (typeof target.metadata._template === "string") clean._template = target.metadata._template
    if (typeof target.metadata._config === "string") clean._config = target.metadata._config
    if (isPlainObject(target.metadata._data)) clean._data = target.metadata._data
    if (Object.keys(clean).length > 0) undoMetadata = clean
  }

  const removedSnapshot = target
    ? {
        variant_id: target.variant_id || "",
        quantity: target.quantity,
        title: target.title,
        ...(undoMetadata ? { metadata: undoMetadata } : {}),
      }
    : null

  const result = await deleteMedusaCartLineItem(cartId, safeLineId)
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status >= 400 && result.status < 500 ? result.status : 502,
        headers: { "Cache-Control": "no-store" },
      }
    )
  }

  const refreshed = await retrieveBackendCart(cartId, preferredCountry)
  if (refreshed.status === "error") {
    return NextResponse.json(
      { error: "Item removed, but could not refresh cart totals. Please retry." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    )
  }

  const enriched =
    refreshed.status === "ok"
      ? await enrichCart(refreshed.data)
      : buildEmptyCart(preferredCountry || "US")

  return NextResponse.json(
    { cart: enriched, removedItem: removedSnapshot },
    { headers: { "Cache-Control": "no-store" } }
  )
}
