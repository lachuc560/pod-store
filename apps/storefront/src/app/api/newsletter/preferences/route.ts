import { NextResponse } from "next/server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { EMAIL_PREFERENCES_SCHEMA } from "@/lib/api-schemas"
import { sendEmailPreference } from "@/lib/email-links-server"

const STATUS = { ok: 200, invalid: 400, expired: 410, error: 503 } as const

/** Unsubscribe and resubscribe from the /unsubscribe page. The signed token is the proof. */
export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<{
    token: string
    action: "unsubscribe" | "resubscribe"
  }>(req, { schema: EMAIL_PREFERENCES_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }

  const result = await sendEmailPreference(
    { token: parsed.data.token, action: parsed.data.action },
    forwardShopperIpHeaders(req)
  )
  return NextResponse.json(
    { result },
    { status: STATUS[result], headers: { "Cache-Control": "no-store" } }
  )
}
