import { NextResponse } from "next/server"
import {
  fetchCustomerMe,
  medusaCustomerFetch,
  normalizeCustomerRecord,
} from "@/lib/account-server"
import {
  forwardShopperIpHeaders,
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { ACCOUNT_LOGIN_SCHEMA } from "@/lib/api-schemas"
import { buildSessionCookieOptions, CUSTOMER_TOKEN_COOKIE } from "@/lib/cookie-options"
import { mergeWishlistIds, normalizeWishlistIds } from "@/lib/wishlist"

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ACCOUNT_LOGIN_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
  const password = typeof body.password === "string" ? body.password : ""
  const guestWishlistIds = normalizeWishlistIds(body.guest_wishlist_ids)

  if (!email || !password) {
    return NextResponse.json(
      { error: "Enter both your email address and password." },
      { status: 400 }
    )
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const forwardedFor = ipHeaders["x-forwarded-for"] || null
  const loginRes = await medusaCustomerFetch("/auth/customer/emailpass", {
    method: "POST",
    body: { email, password },
    forwardedFor,
  })

  if (loginRes.status === 429) {
    return NextResponse.json(
      { error: "Too many sign-in attempts. Please wait a minute and try again." },
      { status: 429 }
    )
  }

  if (!loginRes.ok) {
    return NextResponse.json(
      { error: "Incorrect email address or password." },
      { status: 401 }
    )
  }

  const loginData = (await loginRes.json().catch(() => ({}))) as { token?: string }
  let token = typeof loginData.token === "string" ? loginData.token.trim() : ""
  if (!token) {
    return NextResponse.json({ error: "Sign-in did not return a session token." }, { status: 502 })
  }

  let customer = await fetchCustomerMe(token, forwardedFor)

  // Recovery path (Item 11): auth identity exists from an interrupted registration
  // without a customer profile — finish creating the customer profile and re-issue JWT.
  if (!customer) {
    const repairRes = await medusaCustomerFetch("/store/customers", {
      method: "POST",
      token,
      body: {
        email,
        ...(guestWishlistIds.length > 0 ? { metadata: { wishlist_ids: guestWishlistIds } } : {}),
      },
      forwardedFor,
    })
    if (repairRes.ok) {
      const refreshLoginRes = await medusaCustomerFetch("/auth/customer/emailpass", {
        method: "POST",
        body: { email, password },
        forwardedFor,
      })
      if (refreshLoginRes.ok) {
        const refreshedData = (await refreshLoginRes.json().catch(() => ({}))) as {
          token?: string
        }
        const refreshedToken =
          typeof refreshedData.token === "string" ? refreshedData.token.trim() : ""
        if (refreshedToken) {
          token = refreshedToken
          customer = await fetchCustomerMe(token, forwardedFor)
        }
      }
    }
  }

  if (!customer) {
    return NextResponse.json({ error: "Could not load your customer profile." }, { status: 401 })
  }

  if (guestWishlistIds.length > 0) {
    const merged = mergeWishlistIds(customer.wishlist_ids, guestWishlistIds)
    const changed =
      merged.length !== customer.wishlist_ids.length ||
      merged.some((id, idx) => customer!.wishlist_ids[idx] !== id)
    if (changed) {
      const updateRes = await medusaCustomerFetch("/store/customers/me", {
        method: "POST",
        token,
        body: { metadata: { wishlist_ids: merged } },
        forwardedFor,
      })
      if (updateRes.ok) {
        const updated = (await updateRes.json().catch(() => ({}))) as { customer?: unknown }
        customer =
          normalizeCustomerRecord(updated.customer) || { ...customer, wishlist_ids: merged }
      }
    }
  }

  const response = NextResponse.json({ customer }, { status: 200 })
  response.cookies.set(CUSTOMER_TOKEN_COOKIE, token, buildSessionCookieOptions(req))
  return response
}
