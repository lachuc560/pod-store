import { cookies } from "next/headers"
import { type NextRequest, NextResponse } from "next/server"
import { getCustomerTokenFromCookies } from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
} from "@/lib/api-guard"
import { buildSessionCookieOptions } from "@/lib/cookie-options"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

const VOTER_COOKIE_NAME = "pod_voter"

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "none" })
  if (blocked) return blocked

  const { id } = await context.params
  const reviewId = decodeURIComponent(id || "").trim()
  if (!/^[a-zA-Z0-9_-]{4,80}$/.test(reviewId)) {
    return NextResponse.json({ error: "Invalid review id." }, { status: 400 })
  }

  const store = await cookies()
  const existingVoter = store.get(VOTER_COOKIE_NAME)?.value?.trim() || ""
  const customerToken = await getCustomerTokenFromCookies()

  const headers: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    Accept: "application/json",
    ...(customerToken ? { Authorization: `Bearer ${customerToken}` } : {}),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  if (existingVoter) {
    headers.cookie = `${VOTER_COOKIE_NAME}=${encodeURIComponent(existingVoter)}`
  }

  try {
    const upstream = await fetch(
      `${getBackendUrl()}/store/pod/reviews/${encodeURIComponent(reviewId)}/helpful`,
      {
        method: "POST",
        headers,
        cache: "no-store",
      }
    )
    const json = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
    const returnedSignedCookie =
      typeof json.voter_cookie === "string" ? json.voter_cookie : ""
    const { voter_cookie: _omitCookie, voter_token: _omitToken, ...publicPayload } = json
    const response = NextResponse.json(publicPayload, { status: upstream.status })
    if (upstream.ok && returnedSignedCookie && returnedSignedCookie !== existingVoter) {
      response.cookies.set(VOTER_COOKIE_NAME, returnedSignedCookie, {
        ...buildSessionCookieOptions(req),
        maxAge: 60 * 60 * 24 * 365,
      })
    }
    return response
  } catch {
    return NextResponse.json({ error: "Reviews service unavailable." }, { status: 503 })
  }
}
