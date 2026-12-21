import { type NextRequest, NextResponse } from "next/server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { SUPPORT_TICKET_SCHEMA } from "@/lib/api-schemas"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

export async function POST(req: NextRequest) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: SUPPORT_TICKET_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const idemKey = req.headers.get("idempotency-key")
  const headers: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(idemKey ? { "Idempotency-Key": idemKey } : {}),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const upstream = await fetch(`${getBackendUrl()}/store/pod/support/tickets`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
    })
    const json = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
    return NextResponse.json(json, { status: upstream.status })
  } catch {
    return NextResponse.json({ error: "Support service unavailable." }, { status: 503 })
  }
}
