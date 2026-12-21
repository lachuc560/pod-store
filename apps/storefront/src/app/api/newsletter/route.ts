import { isPlainObject } from "@pod-store/personalizer"
import { type NextRequest, NextResponse } from "next/server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { NEWSLETTER_SCHEMA } from "@/lib/api-schemas"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

export async function POST(req: NextRequest) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<unknown>(req, { schema: NEWSLETTER_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: parsed.status }
    )
  }
  const rawBody = parsed.data

  if (!isPlainObject(rawBody)) {
    return NextResponse.json(
      { ok: false, error: "Request body must be a JSON object." },
      { status: 400 }
    )
  }

  const email = typeof rawBody.email === "string" ? rawBody.email.trim() : ""
  if (!email || email.length > 254) {
    return NextResponse.json(
      { ok: false, error: "Please enter a valid email address." },
      { status: 400 }
    )
  }
  const source =
    typeof rawBody.source === "string" && rawBody.source.trim().length <= 64
      ? rawBody.source.trim()
      : "storefront-footer"

  const headers: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    "Content-Type": "application/json",
    Accept: "application/json",
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const res = await fetch(`${getBackendUrl()}/store/pod/newsletter`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email, source }),
      cache: "no-store",
    })
    const data = await res.json().catch(() => ({
      ok: false,
      error: "Unexpected response from newsletter service.",
    }))
    return NextResponse.json(data, { status: res.status })
  } catch {
    return NextResponse.json(
      { ok: false, error: "Newsletter service is temporarily unavailable. Please try again." },
      { status: 503 }
    )
  }
}
