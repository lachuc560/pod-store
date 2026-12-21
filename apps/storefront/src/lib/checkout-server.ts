import type { OrderConfirmationData } from "@pod-store/personalizer"
import { cookies } from "next/headers"
import { buildBffAuthHeaders } from "./api-guard"
import { currentRequestBffHeaders } from "./bff-request"
import {
  buildSessionCookieOptions,
  CART_COOKIE_NAME,
  type CartCookieRecord,
  CUSTOMER_TOKEN_COOKIE,
  parseCartCookieRecord,
} from "./cookie-options"
import { getBackendUrl, getPublishableKey } from "./search"

export const ORDER_ACCESS_COOKIE_PREFIX = "pod_order_tok_"

export interface CheckoutShippingOption {
  id: string
  code?: "standard" | "premium"
  name: string
  amount: number
  currency: string
  estimate_label: string | null
  arrival_start: string | null
  arrival_end: string | null
  placeholder?: boolean
}

export interface CheckoutPaymentProvider {
  id: string
  code: "manual-test" | "stripe" | "paypal"
  label: string
  description: string
  test_mode: boolean
}

/** Returned by the payment-session route only. */
export type ClientPayment =
  | { provider: "stripe"; client_secret: string; publishable_key: string }
  | { provider: "paypal"; approve_url: string }

export interface CheckoutSession {
  cart_id: string
  region_id: string | null
  currency: string
  email: string | null
  preferred_shipping_code?: "standard" | "premium" | null
  shipping_address: {
    first_name: string
    last_name: string
    address_1: string
    address_2: string
    city: string
    province: string
    postal_code: string
    country_code: string
    phone: string
  } | null
  selected_shipping_option_id: string | null
  shipping_options: CheckoutShippingOption[]
  payment_providers: CheckoutPaymentProvider[]
  payment_collection_id: string | null
  active_payment_session: {
    id: string
    provider_id: string
    status: string
    amount: number
  } | null
  promo_codes: string[]
  totals: {
    subtotal: number
    discount_total: number
    shipping_total: number
    tax_total: number
    total: number
    tax_placeholder?: boolean
    shipping_placeholder?: boolean
  }
  site_statements: {
    returns: { text: string; placeholder?: boolean } | null
    delivery_note: { text: string; placeholder?: boolean } | null
    free_shipping_threshold: { amount: number; currency: string; placeholder?: boolean } | null
  }
  item_count: number
}

export function buildBackendCheckoutHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...buildBffAuthHeaders(),
    ...(extra || {}),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  return headers
}

export function forwardClientIpHeaders(req: Request): Record<string, string> {
  const out: Record<string, string> = {}
  const xff = req.headers.get("x-forwarded-for")
  if (xff) out["x-forwarded-for"] = xff
  const realIp = req.headers.get("x-real-ip")
  if (realIp) out["x-real-ip"] = realIp
  return out
}

export function getOrderAccessCookieName(orderId: string): string {
  const safe = orderId.replace(/[^a-zA-Z0-9_]/g, "")
  return `${ORDER_ACCESS_COOKIE_PREFIX}${safe}`
}

export function getOrderAccessCookieOptions(request?: Request) {
  return {
    ...buildSessionCookieOptions(request),
    maxAge: 60 * 60 * 24 * 7, // 7 days
  }
}

export async function getActiveCartRecordFromCookie(): Promise<CartCookieRecord | null> {
  const store = await cookies()
  return parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)
}

export async function getActiveCartIdFromCookie(): Promise<string | null> {
  const record = await getActiveCartRecordFromCookie()
  return record?.cartId || null
}

export function stripPlaceholderMetadata<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripPlaceholderMetadata(item)) as unknown as T
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.toLowerCase().includes("placeholder")) continue
      out[k] = stripPlaceholderMetadata(v)
    }
    return out as T
  }
  return value
}

export async function fetchCheckoutSession(
  cartId: string
): Promise<{ status: "ok"; data: CheckoutSession } | { status: "not_found" } | { status: "error" }> {
  try {
    const res = await fetch(
      `${getBackendUrl()}/store/pod/checkout/session?cart_id=${encodeURIComponent(cartId)}`,
      {
        method: "GET",
        headers: buildBackendCheckoutHeaders(await currentRequestBffHeaders()),
        cache: "no-store",
      }
    )
    if (res.status === 404) return { status: "not_found" }
    if (!res.ok) return { status: "error" }
    const json = (await res.json()) as { checkout?: CheckoutSession }
    if (!json.checkout) return { status: "error" }
    const data =
      process.env.NODE_ENV === "production"
        ? stripPlaceholderMetadata(json.checkout)
        : json.checkout
    return { status: "ok", data }
  } catch {
    return { status: "error" }
  }
}

export async function fetchOrderConfirmationServer(
  orderId: string
): Promise<OrderConfirmationData | null> {
  const store = await cookies()
  const token = store.get(getOrderAccessCookieName(orderId))?.value?.trim() || ""
  const customerToken = store.get(CUSTOMER_TOKEN_COOKIE)?.value?.trim() || ""
  if (!token && !customerToken) return null

  const extraHeaders: Record<string, string> = {}
  if (token) extraHeaders["x-order-access-token"] = token
  if (customerToken) extraHeaders.Authorization = `Bearer ${customerToken}`

  try {
    const res = await fetch(
      `${getBackendUrl()}/store/pod/orders/${encodeURIComponent(orderId)}`,
      {
        method: "GET",
        headers: buildBackendCheckoutHeaders({ ...(await currentRequestBffHeaders()), ...extraHeaders }),
        cache: "no-store",
      }
    )
    if (!res.ok) return null
    const json = (await res.json()) as { order?: OrderConfirmationData }
    return json.order ?? null
  } catch {
    return null
  }
}

export interface CheckoutPrefill {
  email: string
  shipping_address: {
    first_name: string
    last_name: string
    address_1: string
    address_2: string
    city: string
    province: string
    postal_code: string
    phone: string
  } | null
}

interface PrefillCustomer {
  email: string
  phone?: string
  addresses: Array<{
    first_name: string
    last_name: string
    address_1: string
    address_2: string
    city: string
    province: string
    postal_code: string
    country_code: string
    phone: string
    is_default_shipping: boolean
  }>
}

/**
 * What the checkout contact and address form starts with. What the cart already holds wins;
 * for a signed-in customer an empty email falls back to the account email, and an empty
 * address to the account's default shipping address (US only, since checkout ships to the
 * US). The shopper can still edit every field before continuing.
 */
export function buildCheckoutPrefill(
  session: Pick<CheckoutSession, "email" | "shipping_address">,
  customer: PrefillCustomer | null
): CheckoutPrefill {
  const email = session.email?.trim() || customer?.email?.trim() || ""

  if (session.shipping_address?.address_1) {
    const a = session.shipping_address
    return {
      email,
      shipping_address: {
        first_name: a.first_name,
        last_name: a.last_name,
        address_1: a.address_1,
        address_2: a.address_2,
        city: a.city,
        province: a.province,
        postal_code: a.postal_code,
        phone: a.phone,
      },
    }
  }

  const saved = customer?.addresses.find((a) => a.is_default_shipping) ?? null
  const savedCountry = (saved?.country_code || "").trim().toUpperCase()
  if (!saved || !saved.address_1.trim() || (savedCountry && savedCountry !== "US")) {
    return { email, shipping_address: null }
  }
  const rawProvince = saved.province.trim().toUpperCase()
  return {
    email,
    shipping_address: {
      first_name: saved.first_name,
      last_name: saved.last_name,
      address_1: saved.address_1,
      address_2: saved.address_2,
      city: saved.city,
      province: rawProvince.startsWith("US-") ? rawProvince.slice(3) : rawProvince,
      postal_code: saved.postal_code,
      phone: saved.phone || customer?.phone || "",
    },
  }
}
