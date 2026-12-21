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
import { ACCOUNT_ADDRESS_UPDATE_SCHEMA } from "@/lib/api-schemas"
import {
  friendlyAddressSchemaError,
  isSetDefaultOnly,
  parseAccountAddressInput,
  toMedusaUpdatePayload,
} from "../address-input"

const SAFE_ADDR_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "none" })
  if (blocked) return blocked

  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ error: "Sign in to manage saved addresses." }, { status: 401 })
  }

  const { id } = await context.params
  if (!SAFE_ADDR_ID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid address identifier." }, { status: 400 })
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const forwardedFor = ipHeaders["x-forwarded-for"] || null

  // Explicit ownership check before forwarding deletion (defense in depth alongside Medusa's own guard)
  const current = await fetchCustomerMe(token, forwardedFor)
  if (!current) {
    return NextResponse.json({ error: "Session expired. Please sign in again." }, { status: 401 })
  }
  const ownsAddress = current.addresses.some((addr) => addr.id === id)
  if (!ownsAddress) {
    return NextResponse.json({ error: "Address not found." }, { status: 404 })
  }

  const res = await medusaCustomerFetch(`/store/customers/me/addresses/${encodeURIComponent(id)}`, {
    method: "DELETE",
    token,
    forwardedFor,
  })

  if (!res.ok) {
    return NextResponse.json({ error: "Could not remove this address." }, { status: 400 })
  }

  const data = (await res.json().catch(() => ({}))) as { parent?: unknown; customer?: unknown }
  const customer =
    normalizeCustomerRecord(data.parent || data.customer) ||
    (await fetchCustomerMe(token, forwardedFor))
  return NextResponse.json({ customer }, { status: 200 })
}

/**
 * Edit a saved address, or make it the default shipping address. A full edit is validated exactly
 * like a new address; ownership is checked here before Medusa (which checks it again).
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ error: "Sign in to manage saved addresses." }, { status: 401 })
  }

  const { id } = await context.params
  if (!SAFE_ADDR_ID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid address identifier." }, { status: 400 })
  }

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, {
    schema: ACCOUNT_ADDRESS_UPDATE_SCHEMA,
  })
  if (!parsed.ok) {
    const friendly =
      parsed.status === 400
        ? friendlyAddressSchemaError(parsed.error)
        : { error: "That request was too large.", field: null }
    return NextResponse.json(friendly, { status: parsed.status })
  }
  const body = parsed.data

  let update: Record<string, unknown>
  if (isSetDefaultOnly(body)) {
    update = { is_default_shipping: true }
  } else {
    const input = parseAccountAddressInput(body)
    if (!input.ok) {
      return NextResponse.json({ error: input.error, field: input.field }, { status: 400 })
    }
    update = toMedusaUpdatePayload(input.address, body)
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const forwardedFor = ipHeaders["x-forwarded-for"] || null

  const current = await fetchCustomerMe(token, forwardedFor)
  if (!current) {
    return NextResponse.json({ error: "Session expired. Please sign in again." }, { status: 401 })
  }
  if (!current.addresses.some((addr) => addr.id === id)) {
    return NextResponse.json({ error: "Address not found." }, { status: 404 })
  }

  const res = await medusaCustomerFetch(`/store/customers/me/addresses/${encodeURIComponent(id)}`, {
    method: "POST",
    token,
    body: update,
    forwardedFor,
  })

  if (!res.ok) {
    return NextResponse.json({ error: "Could not update this address." }, { status: 400 })
  }

  const data = (await res.json().catch(() => ({}))) as { customer?: unknown }
  const customer =
    normalizeCustomerRecord(data.customer) || (await fetchCustomerMe(token, forwardedFor))
  return NextResponse.json({ customer }, { status: 200 })
}
