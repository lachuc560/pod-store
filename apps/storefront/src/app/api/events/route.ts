import { randomUUID } from "node:crypto"
import { cookies } from "next/headers"
import { type NextRequest, NextResponse } from "next/server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { EVENTS_SCHEMA } from "@/lib/api-schemas"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

const SESSION_COOKIE = "pod_sid"

export async function POST(req: NextRequest) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: EVENTS_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const payload = parsed.data

  const store = await cookies()
  let sessionId = store.get(SESSION_COOKIE)?.value?.trim() || ""
  let isNewSession = false
  if (!sessionId || sessionId.length < 8) {
    sessionId = randomUUID()
    isNewSession = true
  }

  const headers: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    "Content-Type": "application/json",
    Accept: "application/json",
    "x-pod-session": sessionId,
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  const ua = req.headers.get("user-agent")
  if (ua) headers["user-agent"] = ua

  try {
    const upstream = await fetch(`${getBackendUrl()}/store/pod/events`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      cache: "no-store",
    })
    const json = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
    const res = NextResponse.json(json, { status: upstream.status })
    if (isNewSession) {
      res.cookies.set(SESSION_COOKIE, sessionId, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      })
    }
    return res
  } catch {
    return NextResponse.json({ error: "Event service unavailable." }, { status: 503 })
  }
}
