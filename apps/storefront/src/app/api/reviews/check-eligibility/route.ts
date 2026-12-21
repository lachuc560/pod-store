import { type NextRequest, NextResponse } from "next/server"
import { getCustomerTokenFromCookies } from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { REVIEWS_CHECK_ELIGIBILITY_SCHEMA } from "@/lib/api-schemas"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

export async function POST(req: NextRequest) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: REVIEWS_CHECK_ELIGIBILITY_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const customerToken = await getCustomerTokenFromCookies()
  const headers: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(customerToken ? { Authorization: `Bearer ${customerToken}` } : {}),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const upstream = await fetch(`${getBackendUrl()}/store/pod/reviews/check-eligibility`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
    })
    const json = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
    return NextResponse.json(json, { status: upstream.status })
  } catch {
    return NextResponse.json({ error: "Reviews service unavailable." }, { status: 503 })
  }
}
