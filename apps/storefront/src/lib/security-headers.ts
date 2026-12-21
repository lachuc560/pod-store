export interface StorefrontCspOptions {
  isDev?: boolean
  isHttps?: boolean
  mediaOrigin?: string | null
}

/**
 * Builds the Content-Security-Policy header for storefront HTML pages.
 * Never includes `'unsafe-inline'` in `script-src`: Next.js attaches the per-request
 * cryptographic nonce automatically to its runtime and hydration scripts during SSR.
 */
export function buildStorefrontCsp(
  nonce: string,
  options: StorefrontCspOptions = {}
): string {
  const isDev = options.isDev ?? process.env.NODE_ENV === "development"
  const isHttps = options.isHttps ?? false
  const mediaOrigin = options.mediaOrigin?.trim()

  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    ...(isDev ? ["'unsafe-eval'"] : []),
  ].join(" ")

  const imgSrc = [
    "'self'",
    "blob:",
    "data:",
    "https://*.stripe.com",
    "https://www.gstatic.com",
    ...(mediaOrigin ? [mediaOrigin] : []),
  ].join(" ")
  // Stripe's card form & wallets: its script, iframes, telemetry, and Google Pay. Listed on every
  // page because a client-side navigation to /checkout keeps the policy of the page the visit started on.
  const connectSrc = [
    "'self'",
    "https://api.stripe.com",
    "https://r.stripe.com",
    "https://m.stripe.com",
    "https://q.stripe.com",
    "https://pay.google.com",
    ...(isDev ? ["ws:", "wss:"] : []),
  ].join(" ")

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrc}`,
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://m.stripe.network https://pay.google.com",
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isHttps ? ["upgrade-insecure-requests"] : []),
  ]

  return directives.join("; ")
}

export function buildStorefrontSecurityHeaders(
  nonce: string,
  options: StorefrontCspOptions = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": buildStorefrontCsp(nonce, options),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy":
      'camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com" "https://pay.google.com")',
  }

  if (options.isHttps) {
    headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains; preload"
  }

  return headers
}
