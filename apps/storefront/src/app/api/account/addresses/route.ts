import { NextResponse } from "next/server"
import {
  getCustomerTokenFromCookies,
  medusaCustomerFetch,
  normalizeCustomerRecord,
} from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { ACCOUNT_ADDRESS_SCHEMA } from "@/lib/api-schemas"
import {
  friendlyAddressSchemaError,
  parseAccountAddressInput,
  toMedusaCreatePayload,
} from "./address-input"

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ error: "Sign in to manage saved addresses." }, { status: 401 })
  }

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ACCOUNT_ADDRESS_SCHEMA })
  if (!parsed.ok) {
    const friendly =
      parsed.status === 400
        ? friendlyAddressSchemaError(parsed.error)
        : { error: "That request was too large.", field: null }
    return NextResponse.json(friendly, { status: parsed.status })
  }

  const input = parseAccountAddressInput(parsed.data)
  if (!input.ok) {
    return NextResponse.json({ error: input.error, field: input.field }, { status: 400 })
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const res = await medusaCustomerFetch("/store/customers/me/addresses", {
    method: "POST",
    token,
    body: toMedusaCreatePayload(input.address),
    forwardedFor: ipHeaders["x-forwarded-for"] || null,
  })

  if (!res.ok) {
    return NextResponse.json({ error: "Could not save this address." }, { status: 400 })
  }

  const data = (await res.json().catch(() => ({}))) as { customer?: unknown }
  const customer = normalizeCustomerRecord(data.customer)
  return NextResponse.json({ customer }, { status: 201 })
}
