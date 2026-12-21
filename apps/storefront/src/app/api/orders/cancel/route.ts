import { NextResponse } from "next/server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { ORDERS_CANCEL_SCHEMA } from "@/lib/api-schemas"
import { buildBackendCheckoutHeaders } from "@/lib/checkout-server"
import { getBackendUrl } from "@/lib/search"
import { collectOrderAccessTokens, customerAuthHeader } from "../order-access"

/**
 * Cancelling needs proof of possession: the signed order access token (emailed link or the
 * confirmation page cookie) or a signed-in owner. The email field is accepted for older
 * clients but proves nothing and is not forwarded.
 */
export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ORDERS_CANCEL_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const res = await fetch(`${getBackendUrl()}/store/pod/orders/cancel`, {
    method: "POST",
    headers: buildBackendCheckoutHeaders({
      ...forwardShopperIpHeaders(req),
      ...(await customerAuthHeader()),
    }),
    body: JSON.stringify({
      order_number: typeof body.order_number === "string" ? body.order_number : "",
      reason: typeof body.reason === "string" ? body.reason : undefined,
      access_tokens: await collectOrderAccessTokens(body.access_token),
    }),
    cache: "no-store",
  })

  const payload = (await res.json().catch(() => ({ error: "Could not cancel order right now." }))) as Record<
    string,
    unknown
  >
  const headers: Record<string, string> = { "Cache-Control": "no-store" }
  const retryAfter = res.headers.get("retry-after")
  if (retryAfter) headers["Retry-After"] = retryAfter

  return NextResponse.json(payload, {
    status: res.status,
    headers,
  })
}
