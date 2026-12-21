import { NextResponse } from "next/server"
import { medusaCustomerFetch } from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { ACCOUNT_RESET_PASSWORD_SCHEMA } from "@/lib/api-schemas"

function extractTokenEntityId(token: string): string | null {
  const parts = token.split(".")
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { entity_id?: unknown }
    return typeof payload.entity_id === "string" ? payload.entity_id.trim().toLowerCase() : null
  } catch {
    return null
  }
}

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ACCOUNT_RESET_PASSWORD_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const token = typeof body.token === "string" ? body.token.trim() : ""
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
  const password = typeof body.password === "string" ? body.password : ""

  if (!token || !email) {
    return NextResponse.json(
      { error: "This reset link is incomplete. Request a new password reset email." },
      { status: 400 }
    )
  }
  if (password.length < 8) {
    return NextResponse.json(
      { error: "Use at least 8 characters for your new password." },
      { status: 400 }
    )
  }

  // Verify the email in the request matches the token's entity_id BEFORE calling backend
  // so a mismatched email cannot consume or misuse another customer's reset token.
  const tokenEntityId = extractTokenEntityId(token)
  if (tokenEntityId && tokenEntityId !== email) {
    return NextResponse.json(
      { error: "This reset link is invalid or has expired. Request a new password reset email." },
      { status: 400 }
    )
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const res = await medusaCustomerFetch("/auth/customer/emailpass/update", {
    method: "POST",
    token,
    body: { email, password },
    forwardedFor: ipHeaders["x-forwarded-for"] || null,
  })

  if (res.status === 429) {
    return NextResponse.json(
      { error: "Too many attempts. Please wait a minute and try again." },
      { status: 429 }
    )
  }

  if (!res.ok) {
    return NextResponse.json(
      { error: "This reset link is invalid or has expired. Request a new password reset email." },
      { status: 400 }
    )
  }

  return NextResponse.json({ ok: true }, { status: 200 })
}
