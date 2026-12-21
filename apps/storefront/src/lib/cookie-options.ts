export const UPLOAD_OWNER_COOKIE = "pod_upload_owner"
export const UPLOAD_OWNER_HEADER = "x-pod-upload-owner"
export const CART_COOKIE_NAME = "pod_cart_id"
export const CART_CHECKOUT_SECRET_HEADER = "x-cart-checkout-secret"
export const COUNTRY_COOKIE_NAME = "pod_country"
export const REGION_COOKIE_NAME = "pod_region_id"
export const CURRENCY_COOKIE_NAME = "pod_currency"
export const CUSTOMER_TOKEN_COOKIE = "pod_customer_token"

const SAFE_CART_ID_RE = /^cart_[a-zA-Z0-9]{10,64}$/
const CHECKOUT_SECRET_RE = /^[a-f0-9]{32,128}$/i

export interface CartCookieRecord {
  cartId: string
  checkoutSecret: string | null
}

export function encodeCartCookieRecord(cartId: string, checkoutSecret: string): string {
  return `${cartId.trim()}.${checkoutSecret.trim()}`
}

export function parseCartCookieRecord(raw: string | undefined | null): CartCookieRecord | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const dotIdx = trimmed.indexOf(".")
  if (dotIdx === -1) {
    return SAFE_CART_ID_RE.test(trimmed) ? { cartId: trimmed, checkoutSecret: null } : null
  }
  const cartId = trimmed.slice(0, dotIdx).trim()
  const secret = trimmed.slice(dotIdx + 1).trim()
  if (!SAFE_CART_ID_RE.test(cartId)) return null
  return {
    cartId,
    checkoutSecret: CHECKOUT_SECRET_RE.test(secret) ? secret : null,
  }
}

/**
 * Backend customer JWT lifetime defaults to 1d (86,400 seconds) in medusa-config.ts (`http.jwtExpiresIn`).
 * The storefront session cookie lifetime MUST NEVER exceed the backend JWT lifetime.
 */
export const BACKEND_JWT_LIFETIME_SECONDS = 60 * 60 * 24 // 24 hours ("1d")
export const SESSION_COOKIE_MAX_AGE_SECONDS = BACKEND_JWT_LIFETIME_SECONDS

const OWNER_TOKEN_RE = /^[a-f0-9]{32,128}$/

export function isValidOwnerToken(raw: unknown): raw is string {
  return typeof raw === "string" && OWNER_TOKEN_RE.test(raw.trim())
}

export function isLocalHost(host: string): boolean {
  const lower = host.trim().toLowerCase()
  return (
    lower === "localhost" ||
    lower.startsWith("localhost:") ||
    lower === "127.0.0.1" ||
    lower.startsWith("127.0.0.1:") ||
    lower === "[::1]" ||
    lower.startsWith("[::1]:")
  )
}

export function isSecureCookieRequest(request?: Request): boolean {
  if (!request) {
    return process.env.NODE_ENV === "production"
  }
  const forwardedProto = request.headers.get("x-forwarded-proto")?.toLowerCase()
  const host =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    (() => {
      try {
        return new URL(request.url).host
      } catch {
        return ""
      }
    })()

  if (forwardedProto === "https") {
    return true
  }
  try {
    if (new URL(request.url).protocol === "https:") return true
  } catch {
    // ignore invalid URL
  }
  if (host && isLocalHost(host)) {
    return false
  }
  return process.env.NODE_ENV === "production" || Boolean(host && !isLocalHost(host))
}

export function buildSessionCookieOptions(request?: Request) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureCookieRequest(request),
    path: "/",
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
  }
}
