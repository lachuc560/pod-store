import { NextResponse } from "next/server"
import { forwardShopperIpHeaders, readBoundedRequestBytes } from "@/lib/api-guard"
import { sendEmailPreference } from "@/lib/email-links-server"

const STATUS = { ok: 200, invalid: 400, expired: 410, error: 503 } as const

/**
 * RFC 8058 one-click unsubscribe, called by the mailbox provider's servers.
 * It lives outside /api because those callers send no Origin header, which the shared /api
 * guard requires. That guard protects cookies; this route reads none. The signed token in
 * the address is the only authority, and it can only turn email off.
 */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("token")?.trim() || ""
  const type = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
  const headers = { "Cache-Control": "no-store" }
  if (type !== "application/x-www-form-urlencoded" && type !== "multipart/form-data") {
    return NextResponse.json({ error: "Unsupported Content-Type." }, { status: 415, headers })
  }
  const body = await readBoundedRequestBytes(req, 4096)
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status, headers })

  let confirmed = false
  try {
    const form = await new Response(new Uint8Array(body.bytes), {
      headers: { "content-type": req.headers.get("content-type") || "" },
    }).formData()
    confirmed = form.get("List-Unsubscribe") === "One-Click"
  } catch {
    confirmed = false
  }
  if (!token || !confirmed) {
    return NextResponse.json({ error: "Invalid unsubscribe request." }, { status: 400, headers })
  }

  const result = await sendEmailPreference(
    { token, action: "unsubscribe", source: "one-click" },
    forwardShopperIpHeaders(req)
  )
  return NextResponse.json({ result }, { status: STATUS[result], headers })
}

/** Some clients open the header link in a browser. That must never unsubscribe by itself. */
export function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token") || ""
  return new NextResponse(null, {
    status: 303,
    headers: {
      Location: `/unsubscribe?token=${encodeURIComponent(token)}`,
      "Cache-Control": "no-store",
    },
  })
}
