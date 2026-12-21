import { cookies } from "next/headers"
import { ORDER_ACCESS_COOKIE_PREFIX } from "@/lib/checkout-server"
import { CUSTOMER_TOKEN_COOKIE } from "@/lib/cookie-options"

/** Upper bound on tokens forwarded per request; the backend caps at the same number. */
const MAX_FORWARDED_TOKENS = 10

/**
 * Order access tokens this browser holds: the one from the emailed link (sent in the body)
 * plus the httpOnly per-order cookies set by the confirmation page. Each token is bound to one
 * order id by its signature, so forwarding several is safe; the backend accepts only the one
 * that matches the order being asked about.
 */
export async function collectOrderAccessTokens(bodyToken: unknown): Promise<string[]> {
  const out: string[] = []
  if (typeof bodyToken === "string" && bodyToken.trim()) out.push(bodyToken.trim())
  const store = await cookies()
  for (const c of store.getAll()) {
    if (out.length >= MAX_FORWARDED_TOKENS) break
    if (!c.name.startsWith(ORDER_ACCESS_COOKIE_PREFIX)) continue
    const value = c.value?.trim()
    if (value && !out.includes(value)) out.push(value)
  }
  return out.slice(0, MAX_FORWARDED_TOKENS)
}

/** Signed-in customer bearer token, forwarded so the backend can check ownership by id. */
export async function customerAuthHeader(): Promise<Record<string, string>> {
  const store = await cookies()
  const token = store.get(CUSTOMER_TOKEN_COOKIE)?.value?.trim() || ""
  return token ? { Authorization: `Bearer ${token}` } : {}
}
