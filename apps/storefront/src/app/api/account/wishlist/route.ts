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
import { ACCOUNT_WISHLIST_SCHEMA } from "@/lib/api-schemas"
import { mergeWishlistIds, normalizeWishlistIds } from "@/lib/wishlist"

export async function GET(req: Request) {
  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ signed_in: false, wishlist_ids: [] }, { status: 200 })
  }
  const ipHeaders = forwardShopperIpHeaders(req)
  const customer = await fetchCustomerMe(token, ipHeaders["x-forwarded-for"] || null)
  if (!customer) {
    return NextResponse.json({ signed_in: false, wishlist_ids: [] }, { status: 200 })
  }
  return NextResponse.json(
    { signed_in: true, wishlist_ids: customer.wishlist_ids },
    { status: 200 }
  )
}

export async function PUT(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ error: "Sign in to sync your saved items." }, { status: 401 })
  }

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ACCOUNT_WISHLIST_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const ipHeaders = forwardShopperIpHeaders(req)
  const forwardedFor = ipHeaders["x-forwarded-for"] || null
  const incomingIds = normalizeWishlistIds(body.ids)
  const mode = body.mode === "merge" ? "merge" : "replace"

  const current = await fetchCustomerMe(token, forwardedFor)
  if (!current) {
    return NextResponse.json({ error: "Session expired. Please sign in again." }, { status: 401 })
  }

  const nextIds =
    mode === "merge" ? mergeWishlistIds(current.wishlist_ids, incomingIds) : incomingIds

  const res = await medusaCustomerFetch("/store/customers/me", {
    method: "POST",
    token,
    body: {
      metadata: {
        wishlist_ids: nextIds,
      },
    },
    forwardedFor,
  })

  if (!res.ok) {
    return NextResponse.json({ error: "Could not save your wishlist." }, { status: 502 })
  }

  const data = (await res.json().catch(() => ({}))) as { customer?: unknown }
  const updated = normalizeCustomerRecord(data.customer)
  return NextResponse.json(
    {
      signed_in: true,
      wishlist_ids: updated?.wishlist_ids ?? nextIds,
    },
    { status: 200 }
  )
}
