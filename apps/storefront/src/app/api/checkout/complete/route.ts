import { randomBytes } from "node:crypto"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import { getCustomerTokenFromCookies } from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { CHECKOUT_COMPLETE_SCHEMA } from "@/lib/api-schemas"
import { recreateCartWithSameLines } from "@/lib/cart-server"
import {
  buildBackendCheckoutHeaders,
  getActiveCartRecordFromCookie,
  getOrderAccessCookieName,
  getOrderAccessCookieOptions,
} from "@/lib/checkout-server"
import {
  buildSessionCookieOptions,
  CART_CHECKOUT_SECRET_HEADER,
  CART_COOKIE_NAME,
  COUNTRY_COOKIE_NAME,
  encodeCartCookieRecord,
  isValidOwnerToken,
  UPLOAD_OWNER_COOKIE,
} from "@/lib/cookie-options"
import { createStructuredLogger } from "@/lib/logger"
import { getBackendUrl } from "@/lib/search"

const logger = createStructuredLogger("checkout-complete")

const GENERIC_CHECKOUT_ERROR =
  "We could not finish your order. Try again: you will not be charged twice. If this keeps happening, contact support."

const INTERNAL_ERROR_TELL_RE =
  /unexpected metadata key|_[a-z]+_|template mismatch|link is missing|variant was not found|medusa|postgres|mikroorm|select |insert |update |constraint|econnrefused|etimedout/i

function makeFallbackReferenceId(): string {
  return `CHK-${randomBytes(4).toString("hex").toUpperCase()}`
}

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const cartRecord = await getActiveCartRecordFromCookie()
  const cartId = cartRecord?.cartId || null
  if (!cartId) {
    return NextResponse.json({ error: "Your cart is empty." }, { status: 400 })
  }

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: CHECKOUT_COMPLETE_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const customerToken = await getCustomerTokenFromCookies()
  const idemKey = req.headers.get("idempotency-key")
  const extraHeaders: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    ...(idemKey ? { "Idempotency-Key": idemKey } : {}),
    ...(customerToken ? { Authorization: `Bearer ${customerToken}` } : {}),
    ...(cartRecord?.checkoutSecret ? { [CART_CHECKOUT_SECRET_HEADER]: cartRecord.checkoutSecret } : {}),
  }

  let res: Response
  try {
    res = await fetch(`${getBackendUrl()}/store/pod/checkout/complete`, {
      method: "POST",
      headers: buildBackendCheckoutHeaders(extraHeaders),
      body: JSON.stringify({
        ...body,
        cart_id: cartId,
        ...(cartRecord?.checkoutSecret ? { checkout_secret: cartRecord.checkoutSecret } : {}),
      }),
      cache: "no-store",
    })
  } catch (err) {
    const referenceId = makeFallbackReferenceId()
    logger.error("checkout.complete.upstream_unreachable", {
      reference_id: referenceId,
      cart_id: cartId,
      error: err instanceof Error ? err.message : String(err),
    })
    return NextResponse.json(
      { error: GENERIC_CHECKOUT_ERROR, reference_id: referenceId },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    )
  }

  const payload = (await res.json().catch(() => ({}))) as {
    type?: string
    order_id?: string
    order?: { order_id?: string }
    access_token?: string
    post_order_pending?: boolean
    error?: string
    code?: string
    reference_id?: string
  }

  const resolvedOrderId =
    (typeof payload.order_id === "string" && payload.order_id.trim()) ||
    (typeof payload.order?.order_id === "string" && payload.order.order_id.trim()) ||
    ""

  // N23b: When a pre-T16 legacy guest cart lacks a checkout secret, backend refuses
  // completion with CART_REFRESH_REQUIRED. Create a new server-backed cart with the
  // same lines so the shopper can review and place their order cleanly.
  let refreshedCart: { id: string; checkoutSecret: string } | null = null
  if (!res.ok && payload.code === "CART_REFRESH_REQUIRED") {
    try {
      const store = await cookies()
      const preferredCountry = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || undefined
      const rawOwner = store.get(UPLOAD_OWNER_COOKIE)?.value?.trim() || ""
      const ownerToken = isValidOwnerToken(rawOwner) ? rawOwner : null
      const recreated = await recreateCartWithSameLines({
        oldCartId: cartId,
        preferredCountry,
        ownerToken,
      })
      if (recreated.ok) {
        refreshedCart = { id: recreated.id, checkoutSecret: recreated.checkoutSecret }
      }
    } catch (refreshErr) {
      logger.warn("checkout.complete.legacy_cart_refresh_failed", {
        cart_id: cartId,
        error: refreshErr instanceof Error ? refreshErr.message : String(refreshErr),
      })
    }
  }

  let safeResponse: Record<string, unknown>
  if (res.ok && payload.type === "order" && resolvedOrderId) {
    safeResponse = {
      type: "order",
      order_id: resolvedOrderId,
      order: payload.order ?? { order_id: resolvedOrderId },
      ...(payload.post_order_pending ? { post_order_pending: true } : {}),
    }
  } else {
    const rawError = typeof payload.error === "string" ? payload.error.trim() : ""
    const existingRef =
      typeof payload.reference_id === "string" && payload.reference_id.trim()
        ? payload.reference_id.trim()
        : undefined
    const isUnsafe = !rawError || res.status >= 500 || INTERNAL_ERROR_TELL_RE.test(rawError)
    if (isUnsafe) {
      const referenceId = existingRef || makeFallbackReferenceId()
      if (!existingRef) {
        logger.error("checkout.complete.sanitized_error", {
          reference_id: referenceId,
          cart_id: cartId,
          upstream_status: res.status,
          internal_error: rawError || "empty_upstream_error",
        })
      }
      safeResponse = {
        error: GENERIC_CHECKOUT_ERROR,
        reference_id: referenceId,
      }
    } else {
      safeResponse = {
        error: rawError,
        ...(payload.code === "CART_REFRESH_REQUIRED"
          ? {
              code: "CART_REFRESH_REQUIRED",
              cart_refreshed: Boolean(refreshedCart),
              ...(refreshedCart ? { new_cart_id: refreshedCart.id } : {}),
            }
          : payload.code === "TOTAL_CHANGED" ||
              payload.code === "PAYMENT_REQUIRED" ||
              payload.code === "PAYMENT_UNCLEAR"
            ? { code: payload.code }
            : {}),
        ...(existingRef ? { reference_id: existingRef } : {}),
      }
    }
  }

  const nextRes = NextResponse.json(safeResponse, {
    status: res.status,
    headers: { "Cache-Control": "no-store" },
  })

  if (refreshedCart) {
    nextRes.cookies.set(
      CART_COOKIE_NAME,
      encodeCartCookieRecord(refreshedCart.id, refreshedCart.checkoutSecret),
      buildSessionCookieOptions(req)
    )
  } else if (res.ok && payload.type === "order" && resolvedOrderId) {
    nextRes.cookies.delete(CART_COOKIE_NAME)
    if (payload.access_token) {
      nextRes.cookies.set(
        getOrderAccessCookieName(resolvedOrderId),
        payload.access_token,
        getOrderAccessCookieOptions(req)
      )
    }
  }

  return nextRes
}
