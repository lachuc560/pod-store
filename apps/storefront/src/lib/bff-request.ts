import { headers } from "next/headers"
import { unstable_cache } from "next/cache"
import { buildBffAuthHeaders } from "./api-guard"

/**
 * Signed BFF headers for the shopper behind the current request.
 *
 * Server code that has no `Request` object (server components, library helpers called
 * from route handlers) used to sign a fixed loopback address, which put every shopper in
 * one rate-limit bucket on the backend: one client could exhaust the cart, checkout and
 * review budgets for the whole store. This reads the incoming request headers instead.
 *
 * Only call it from request-time code (route handlers, dynamic pages). Outside a request
 * scope it falls back to the loopback signature used by internal jobs.
 */
export async function currentRequestBffHeaders(): Promise<Record<string, string>> {
  let incoming: Headers | null = null
  try {
    incoming = new Headers(await headers())
  } catch (err) {
    // Next.js signals dynamic rendering by throwing errors that carry a `digest`; those
    // must propagate. Anything else means there is no request scope (scripts, tests).
    if (err && typeof err === "object" && "digest" in err) throw err
    incoming = null
  }
  if (!incoming) return buildBffAuthHeaders()
  return buildBffAuthHeaders(new Request("http://storefront.internal/", { headers: incoming }))
}

export class BackendHttpError extends Error {
  constructor(public readonly status: number) {
    super(`Backend responded with HTTP ${status}.`)
    this.name = "BackendHttpError"
  }
}

/**
 * GET a public, cacheable backend resource (catalogue, product detail, review summaries,
 * promo banner, sitemap data).
 *
 * The request carries a time-stamped signature, and Next.js includes request headers in
 * its fetch cache key, so `fetch(..., { next: { revalidate } })` never hit the cache.
 * The cache entry is keyed by URL only; the signed fetch runs on a miss. Failed
 * responses are thrown and therefore not cached. Every storefront page is dynamic (the
 * root layout reads cookies), so this always runs inside a request scope.
 */
export async function cachedBackendGetJson<T>(
  url: string,
  options: { revalidate: number; tags: string[]; headers: Record<string, string> }
): Promise<T> {
  // Signed for the shopper whose request caused the miss, so a client that forces misses
  // (random filters, unknown handles) spends its own rate-limit budget, not the store's.
  const signed = await currentRequestBffHeaders()
  const fetchOnce = async (): Promise<T> => {
    const res = await fetch(url, {
      headers: { ...options.headers, ...signed },
      cache: "no-store",
    })
    if (!res.ok) throw new BackendHttpError(res.status)
    return (await res.json()) as T
  }
  // Outside the Next.js server runtime (unit tests, scripts) there is no incremental
  // cache to read from, so fetch directly.
  if (!process.env.NEXT_RUNTIME) return fetchOnce()
  const load = unstable_cache(
    fetchOnce,
    ["backend-get", url],
    { revalidate: options.revalidate, tags: options.tags }
  )
  return load()
}
