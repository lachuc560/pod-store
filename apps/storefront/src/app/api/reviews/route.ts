import { cookies } from "next/headers"
import { type NextRequest, NextResponse } from "next/server"
import { getCustomerTokenFromCookies } from "@/lib/account-server"
import { forwardShopperIpHeaders } from "@/lib/api-guard"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

const VOTER_COOKIE_NAME = "pod_voter"

export async function GET(req: NextRequest) {
  const qs = req.nextUrl.searchParams.toString()
  const store = await cookies()
  const voterCookie = store.get(VOTER_COOKIE_NAME)?.value?.trim() || ""
  const customerToken = await getCustomerTokenFromCookies()

  const headers: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    Accept: "application/json",
    ...(customerToken ? { Authorization: `Bearer ${customerToken}` } : {}),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  if (voterCookie) {
    headers.cookie = `${VOTER_COOKIE_NAME}=${encodeURIComponent(voterCookie)}`
  }

  try {
    const res = await fetch(`${getBackendUrl()}/store/pod/reviews${qs ? `?${qs}` : ""}`, {
      headers,
      cache: "no-store",
    })
    const data = await res.json().catch(() => ({ error: "Invalid response from reviews service." }))
    return NextResponse.json(data, { status: res.status })
  } catch {
    return NextResponse.json({ error: "Reviews service unavailable." }, { status: 503 })
  }
}
