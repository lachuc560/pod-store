import { NextResponse } from "next/server"
import { getCustomerTokenFromCookies } from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { CHECKOUT_CONTACT_ADDRESS_SCHEMA } from "@/lib/api-schemas"
import {
  buildBackendCheckoutHeaders,
  getActiveCartIdFromCookie,
} from "@/lib/checkout-server"
import { getBackendUrl } from "@/lib/search"

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const cartId = await getActiveCartIdFromCookie()
  if (!cartId) {
    return NextResponse.json({ error: "Your cart is empty." }, { status: 400 })
  }

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: CHECKOUT_CONTACT_ADDRESS_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const customerToken = await getCustomerTokenFromCookies()
  const extraHeaders: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    ...(customerToken ? { Authorization: `Bearer ${customerToken}` } : {}),
  }

  const res = await fetch(`${getBackendUrl()}/store/pod/checkout/contact-address`, {
    method: "POST",
    headers: buildBackendCheckoutHeaders(extraHeaders),
    body: JSON.stringify({ ...body, cart_id: cartId }),
    cache: "no-store",
  })

  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return NextResponse.json(payload, {
    status: res.status,
    headers: { "Cache-Control": "no-store" },
  })
}
