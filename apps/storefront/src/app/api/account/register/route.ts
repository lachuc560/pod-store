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
import { ACCOUNT_REGISTER_SCHEMA } from "@/lib/api-schemas"
import { buildSessionCookieOptions, CUSTOMER_TOKEN_COOKIE } from "@/lib/cookie-options"
import { mergeWishlistIds, normalizeWishlistIds } from "@/lib/wishlist"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

async function completeCustomerProfileAndSession(input: {
  email: string
  password: string
  regToken: string
  firstName?: string
  lastName?: string
  guestWishlistIds: string[]
  forwardedFor: string | null
}): Promise<
  | { ok: true; sessionToken: string; customer: NonNullable<ReturnType<typeof normalizeCustomerRecord>> }
  | { ok: false; status: number; error: string }
> {
  const createRes = await medusaCustomerFetch("/store/customers", {
    method: "POST",
    token: input.regToken,
    body: {
      email: input.email,
      ...(input.firstName ? { first_name: input.firstName } : {}),
      ...(input.lastName ? { last_name: input.lastName } : {}),
      ...(input.guestWishlistIds.length > 0
        ? { metadata: { wishlist_ids: input.guestWishlistIds } }
        : {}),
    },
    forwardedFor: input.forwardedFor,
  })

  if (!createRes.ok) {
    return {
      ok: false,
      status: createRes.status === 400 ? 400 : 502,
      error: "Could not finish creating your profile. Try signing in or contact support.",
    }
  }

  const loginRes = await medusaCustomerFetch("/auth/customer/emailpass", {
    method: "POST",
    body: { email: input.email, password: input.password },
    forwardedFor: input.forwardedFor,
  })

  if (!loginRes.ok) {
    return {
      ok: false,
      status: 502,
      error: "Your account was created, but sign-in failed. Try signing in now.",
    }
  }

  const loginData = (await loginRes.json().catch(() => ({}))) as { token?: string }
  const sessionToken = typeof loginData.token === "string" ? loginData.token.trim() : ""
  if (!sessionToken) {
    return {
      ok: false,
      status: 502,
      error: "Your account was created, but session start failed.",
    }
  }

  let customer = await fetchCustomerMe(sessionToken, input.forwardedFor)
  if (customer && input.guestWishlistIds.length > 0) {
    const merged = mergeWishlistIds(customer.wishlist_ids, input.guestWishlistIds)
    const patchRes = await medusaCustomerFetch("/store/customers/me", {
      method: "POST",
      token: sessionToken,
      body: { metadata: { wishlist_ids: merged } },
      forwardedFor: input.forwardedFor,
    })
    if (patchRes.ok) {
      const updated = (await patchRes.json().catch(() => ({}))) as { customer?: unknown }
      customer = normalizeCustomerRecord(updated.customer) || { ...customer, wishlist_ids: merged }
    }
  }

  if (!customer) {
    return {
      ok: false,
      status: 502,
      error: "Your account was created, but your profile could not be loaded.",
    }
  }

  return { ok: true, sessionToken, customer }
}

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: ACCOUNT_REGISTER_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
  const password = typeof body.password === "string" ? body.password : ""
  const firstName = typeof body.first_name === "string" ? body.first_name.trim().slice(0, 80) : ""
  const lastName = typeof body.last_name === "string" ? body.last_name.trim().slice(0, 80) : ""
  const guestWishlistIds = normalizeWishlistIds(body.guest_wishlist_ids)

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 })
  }
  if (password.length < 8) {
    return NextResponse.json(
      { error: "Use at least 8 characters for your password." },
      { status: 400 }
    )
  }

  const ipHeaders = forwardShopperIpHeaders(req)
  const forwardedFor = ipHeaders["x-forwarded-for"] || null

  // 1. Register emailpass auth identity
  const regRes = await medusaCustomerFetch("/auth/customer/emailpass/register", {
    method: "POST",
    body: { email, password },
    forwardedFor,
  })

  if (regRes.status === 429) {
    return NextResponse.json(
      { error: "Too many sign-up attempts. Please wait a minute and try again." },
      { status: 429 }
    )
  }

  let regToken = ""
  if (!regRes.ok) {
    if (regRes.status === 401 || regRes.status === 400 || regRes.status === 409) {
      // Recovery path (Item 11): if a previous registration created the auth identity
      // but failed before creating the customer profile, complete it here when the password matches.
      const existingLoginRes = await medusaCustomerFetch("/auth/customer/emailpass", {
        method: "POST",
        body: { email, password },
        forwardedFor,
      })
      if (existingLoginRes.ok) {
        const existingLoginData = (await existingLoginRes.json().catch(() => ({}))) as {
          token?: string
        }
        const existingToken =
          typeof existingLoginData.token === "string" ? existingLoginData.token.trim() : ""
        if (existingToken) {
          const existingCustomer = await fetchCustomerMe(existingToken, forwardedFor)
          if (!existingCustomer) {
            regToken = existingToken
          }
        }
      }

      if (!regToken) {
        return NextResponse.json(
          { error: "An account with that email already exists. Try signing in instead." },
          { status: 409 }
        )
      }
    } else {
      return NextResponse.json(
        { error: "Could not create your account right now. Please try again." },
        { status: 502 }
      )
    }
  } else {
    const regData = (await regRes.json().catch(() => ({}))) as { token?: string }
    regToken = typeof regData.token === "string" ? regData.token.trim() : ""
    if (!regToken) {
      return NextResponse.json(
        { error: "Account registration did not return a session token." },
        { status: 502 }
      )
    }
  }

  const completed = await completeCustomerProfileAndSession({
    email,
    password,
    regToken,
    firstName,
    lastName,
    guestWishlistIds,
    forwardedFor,
  })

  if (!completed.ok) {
    return NextResponse.json({ error: completed.error }, { status: completed.status })
  }

  const response = NextResponse.json({ customer: completed.customer }, { status: 201 })
  response.cookies.set(CUSTOMER_TOKEN_COOKIE, completed.sessionToken, buildSessionCookieOptions(req))
  return response
}
