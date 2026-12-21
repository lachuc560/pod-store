import { NextResponse } from "next/server"
import {
  fetchCustomerMe,
  getCustomerTokenFromCookies,
  medusaCustomerFetch,
  normalizeCustomerRecord,
} from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { ACCOUNT_ME_PATCH_SCHEMA } from "@/lib/api-schemas"

export async function GET(req: Request) {
  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ customer: null }, { status: 200 })
  }
  const ipHeaders = forwardShopperIpHeaders(req)
  const customer = await fetchCustomerMe(token, ipHeaders["x-forwarded-for"] || null)
  return NextResponse.json({ customer }, { status: 200 })
}

export async function PATCH(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ error: "Sign in to update your profile." }, { status: 401 })
  }

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ACCOUNT_ME_PATCH_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const updatePayload: Record<string, unknown> = {}
  if (typeof body.first_name === "string") {
    updatePayload.first_name = body.first_name.trim().slice(0, 80)
  }
  if (typeof body.last_name === "string") {
    updatePayload.last_name = body.last_name.trim().slice(0, 80)
  }
  if (typeof body.phone === "string") {
    updatePayload.phone = body.phone.trim().slice(0, 40)
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const res = await medusaCustomerFetch("/store/customers/me", {
    method: "POST",
    token,
    body: updatePayload,
    forwardedFor: ipHeaders["x-forwarded-for"] || null,
  })

  if (!res.ok) {
    return NextResponse.json({ error: "Could not save your profile changes." }, { status: 400 })
  }

  const data = (await res.json().catch(() => ({}))) as { customer?: unknown }
  const customer = normalizeCustomerRecord(data.customer)
  return NextResponse.json({ customer }, { status: 200 })
}
