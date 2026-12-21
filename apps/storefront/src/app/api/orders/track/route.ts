import { NextResponse } from "next/server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { ORDERS_TRACK_SCHEMA } from "@/lib/api-schemas"
import { buildBackendCheckoutHeaders } from "@/lib/checkout-server"
import { getBackendUrl } from "@/lib/search"
import { collectOrderAccessTokens } from "../order-access"

/**
 * Email is optional when the shopper arrived from the emailed link: the signed `access_token`
 * proves possession on its own. The backend still answers 404 when neither matches.
 */
export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ORDERS_TRACK_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const res = await fetch(`${getBackendUrl()}/store/pod/orders/track`, {
    method: "POST",
    headers: buildBackendCheckoutHeaders(forwardShopperIpHeaders(req)),
    body: JSON.stringify({
      order_number: body.order_number,
      email: typeof body.email === "string" ? body.email : "",
      access_tokens: await collectOrderAccessTokens(body.access_token),
    }),
    cache: "no-store",
  })

  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
  const headers: Record<string, string> = { "Cache-Control": "no-store" }
  const retryAfter = res.headers.get("retry-after")
  if (retryAfter) headers["Retry-After"] = retryAfter

  return NextResponse.json(payload, {
    status: res.status,
    headers,
  })
}
