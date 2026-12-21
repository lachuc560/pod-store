import { NextResponse } from "next/server"
import { medusaCustomerFetch } from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { ACCOUNT_FORGOT_PASSWORD_SCHEMA } from "@/lib/api-schemas"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ACCOUNT_FORGOT_PASSWORD_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 })
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const res = await medusaCustomerFetch("/auth/customer/emailpass/reset-password", {
    method: "POST",
    body: { identifier: email },
    forwardedFor: ipHeaders["x-forwarded-for"] || null,
  })

  if (res.status === 429) {
    return NextResponse.json(
      { error: "Too many reset requests. Please wait a minute and try again." },
      { status: 429 }
    )
  }

  // Always return a uniform response to avoid leaking whether an email is registered
  return NextResponse.json(
    {
      ok: true,
      message:
        "If an account exists for that email address, we have sent instructions to reset your password.",
    },
    { status: 200 }
  )
}
