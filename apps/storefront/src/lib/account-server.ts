import { currentRequestBffHeaders } from "./bff-request"
import { buildBffAuthHeaders, signBffAuthHeader } from "./api-guard"
import { cookies } from "next/headers"
import { CUSTOMER_TOKEN_COOKIE } from "./cookie-options"
import { getBackendUrl, getPublishableKey } from "./search"
import { normalizeWishlistIds } from "./wishlist"

export interface CustomerAddress {
  id: string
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
}

export interface CustomerProfile {
  id: string
  email: string
  first_name: string
  last_name: string
  phone: string
  addresses: CustomerAddress[]
  wishlist_ids: string[]
}

export interface AccountOrderLine {
  id: string
  product_id: string | null
  product_handle: string | null
  variant_id: string | null
  title: string
  variant_title: string | null
  quantity: number
  unit_price: number
  thumbnail: string | null
  is_personalised: boolean
  can_reorder: boolean
  personalisation_data?: Record<string, unknown> | null
}

export interface AccountOrderItem {
  id: string
  order_number: string
  placed_at: string
  currency: string
  total: number
  status_step: string
  status_label: string
  tracking: {
    carrier: string | null
    tracking_number: string
    tracking_url: string | null
  } | null
  shipments: Array<{
    parcel_index: number
    total_parcels: number
    status: string
    carrier: string | null
    tracking_number: string | null
    tracking_url: string | null
  }>
  items: AccountOrderLine[]
}

async function buildBackendHeaders(
  token?: string | null,
  forwardedFor?: string | null
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(forwardedFor ? buildBffAuthHeaders() : await currentRequestBffHeaders()),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  if (token) headers.Authorization = `Bearer ${token}`
  if (forwardedFor) {
    headers["x-forwarded-for"] = forwardedFor
    headers["x-real-ip"] = forwardedFor
    const sig = signBffAuthHeader(forwardedFor, process.env.BFF_AUTH_SECRET)
    if (sig) headers["x-bff-auth"] = sig
  }
  return headers
}

export function normalizeCustomerRecord(raw: unknown): CustomerProfile | null {
  if (!raw || typeof raw !== "object") return null
  const c = raw as Record<string, unknown>
  const id = typeof c.id === "string" ? c.id.trim() : ""
  const email = typeof c.email === "string" ? c.email.trim() : ""
  if (!id || !email) return null

  const meta = (c.metadata && typeof c.metadata === "object"
    ? (c.metadata as Record<string, unknown>)
    : {}) as Record<string, unknown>

  const rawAddresses = Array.isArray(c.addresses)
    ? (c.addresses as Array<Record<string, unknown>>)
    : []
  const addresses: CustomerAddress[] = rawAddresses
    .map((addr) => {
      const addrId = typeof addr.id === "string" ? addr.id.trim() : ""
      if (!addrId) return null
      return {
        id: addrId,
        first_name: typeof addr.first_name === "string" ? addr.first_name : "",
        last_name: typeof addr.last_name === "string" ? addr.last_name : "",
        address_1: typeof addr.address_1 === "string" ? addr.address_1 : "",
        address_2: typeof addr.address_2 === "string" ? addr.address_2 : "",
        city: typeof addr.city === "string" ? addr.city : "",
        province: typeof addr.province === "string" ? addr.province : "",
        postal_code: typeof addr.postal_code === "string" ? addr.postal_code : "",
        country_code: typeof addr.country_code === "string" ? addr.country_code.toUpperCase() : "US",
        phone: typeof addr.phone === "string" ? addr.phone : "",
        is_default_shipping: Boolean(addr.is_default_shipping),
      }
    })
    .filter((a): a is CustomerAddress => Boolean(a))

  return {
    id,
    email,
    first_name: typeof c.first_name === "string" ? c.first_name : "",
    last_name: typeof c.last_name === "string" ? c.last_name : "",
    phone: typeof c.phone === "string" ? c.phone : "",
    addresses,
    wishlist_ids: normalizeWishlistIds(meta.wishlist_ids),
  }
}

export async function getCustomerTokenFromCookies(): Promise<string | null> {
  const store = await cookies()
  const raw = store.get(CUSTOMER_TOKEN_COOKIE)?.value?.trim()
  return raw || null
}

export async function fetchCustomerMe(
  token: string,
  forwardedFor?: string | null
): Promise<CustomerProfile | null> {
  try {
    const res = await fetch(`${getBackendUrl()}/store/customers/me`, {
      method: "GET",
      headers: await buildBackendHeaders(token, forwardedFor),
      cache: "no-store",
    })
    if (!res.ok) return null
    const data = (await res.json()) as { customer?: unknown }
    return normalizeCustomerRecord(data.customer)
  } catch {
    return null
  }
}

export async function fetchCustomerOrders(
  token: string,
  forwardedFor?: string | null
): Promise<AccountOrderItem[]> {
  try {
    const res = await fetch(`${getBackendUrl()}/store/pod/account/orders`, {
      method: "GET",
      headers: await buildBackendHeaders(token, forwardedFor),
      cache: "no-store",
    })
    if (!res.ok) return []
    const data = (await res.json()) as { orders?: AccountOrderItem[] }
    return Array.isArray(data.orders) ? data.orders : []
  } catch {
    return []
  }
}

export async function getCurrentCustomerServer(): Promise<CustomerProfile | null> {
  const token = await getCustomerTokenFromCookies()
  if (!token) return null
  return fetchCustomerMe(token)
}

export async function medusaCustomerFetch(
  path: string,
  init: {
    method?: string
    token?: string | null
    body?: Record<string, unknown>
    forwardedFor?: string | null
  } = {}
): Promise<Response> {
  return fetch(`${getBackendUrl()}${path}`, {
    method: init.method || "GET",
    headers: await buildBackendHeaders(init.token, init.forwardedFor),
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    cache: "no-store",
  })
}
