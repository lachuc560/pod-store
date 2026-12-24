import { buildBffAuthHeaders } from "./api-guard"
import { BackendHttpError, cachedBackendGetJson, currentRequestBffHeaders } from "./bff-request"
import type { ListingLimit, SortValue } from "./filters"

export type ProductBadgeKind = "sample" | "bestseller" | "popular" | "new" | "seasonal"

export interface ProductBadge {
  kind: ProductBadgeKind
  label: string
}

export interface ProductColourSwatch {
  label: string
  color: string
}

export interface SearchHitDeliveryEstimate {
  country?: string
  ship_from?: string
  arrival_dates: { start?: string; end: string }
  next_holiday: {
    name: string
    holiday_date: string
    order_by_date: string
    can_make_it: boolean
  } | null
}

export interface SearchProductHit {
  id: string
  handle: string
  title: string
  pitch?: string
  product_type: string
  category_path?: string
  recipient?: string[]
  occasion?: string[]
  interest?: string[]
  style?: string[]
  colours?: string[]
  price_min: number
  /** Highest variant price; only present once the search index carries it. */
  price_max?: number | null
  compare_at_price: number | null
  ship_from?: string[]
  production_days_min?: number | null
  production_days_max?: number | null
  thumbnail: string | null
  hover_image?: string | null
  colour_swatches?: ProductColourSwatch[]
  option_hint?: string | null
  badge?: ProductBadge | null
  published_at?: number
  orders_30d?: number
  carts_7d?: number
  views_30d?: number
  discount_pct?: number
  rating_avg?: number | null
  rating_count?: number
  delivery_estimate?: SearchHitDeliveryEstimate | null
  created_at?: number
  placeholder?: boolean
  demo?: boolean
  is_personalised?: boolean
  /** The shopper can upload a photo for this design. */
  accepts_photo?: boolean
  rating?: number | null
  review_count?: number | null
}

export interface RecentHomeReview {
  id: string
  product_id: string
  product_handle: string
  product_title: string
  product_thumbnail: string | null
  author_name: string
  rating: number
  title: string
  body: string
  photos: string[]
  verified: boolean
  provenance?: "verified_order" | "imported" | "demo"
  source: string | null
  created_at: string
}

export interface RecentHomeReviewsPayload {
  total_approved: number
  reviews: RecentHomeReview[]
}

export interface ProductDetailVariant {
  id: string
  title: string
  sku: string | null
  options: Record<string, string>
  price: number | null
  currency: string
  compare_at_price?: number
  available: boolean
  ship_from: string | null
  production_days_min: number | null
  production_days_max: number | null
  placeholder: boolean
}

export interface ProductDetailShipping {
  country: string
  ship_from: string[]
  production_days_min: number | null
  production_days_max: number | null
  placeholder: boolean
}

export interface SearchResponsePayload {
  hits: SearchProductHit[]
  total: number
  page: number
  limit: number
  has_more: boolean
  total_is_exact: boolean
  placeholder?: boolean
  facets: Record<string, Record<string, number>>
  available_sorts?: string[]
}

export type SearchResult =
  | { ok: true; data: SearchResponsePayload }
  | { ok: false; error: string }

export interface SearchQueryInput {
  q?: string
  type?: string[]
  recipient?: string[]
  occasion?: string[]
  interest?: string[]
  style?: string[]
  colour?: string[]
  ship_from?: string[]
  price?: string
  sort?: SortValue
  page?: number
  limit?: ListingLimit | number
  country?: string
}

/** Drops the signed forwarding headers; `cachedBackendGetJson` signs at fetch time. */
function stripBffHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase()
    if (key === "x-forwarded-for" || key === "x-real-ip" || key === "x-bff-auth") continue
    out[k] = v
  }
  return out
}

export function getBackendUrl(): string {
  return (
    process.env.MEDUSA_BACKEND_URL ??
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ??
    "http://localhost:59000"
  ).replace(/\/+$/, "")
}

export function getPublishableKey(): string {
  return process.env.MEDUSA_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? ""
}

export function getStoreName(): string {
  return process.env.STORE_NAME || process.env.NEXT_PUBLIC_STORE_NAME || "POD Store"
}

export function getStoreOrigin(): string {
  return (
    process.env.STOREFRONT_URL ||
    process.env.NEXT_PUBLIC_STORE_URL ||
    "http://localhost:58000"
  ).replace(/\/+$/, "")
}

export async function searchCatalog(
  input: SearchQueryInput = {},
  fetchImpl: typeof fetch = fetch
): Promise<SearchResult> {
  const sp = new URLSearchParams()
  if (input.q) sp.set("q", input.q)
  if (input.type?.length) sp.set("type", input.type.join(","))
  if (input.recipient?.length) sp.set("recipient", input.recipient.join(","))
  if (input.occasion?.length) sp.set("occasion", input.occasion.join(","))
  if (input.interest?.length) sp.set("interest", input.interest.join(","))
  if (input.style?.length) sp.set("style", input.style.join(","))
  if (input.colour?.length) sp.set("colour", input.colour.join(","))
  if (input.ship_from?.length) sp.set("ship_from", input.ship_from.join(","))
  if (input.price) sp.set("price", input.price)
  if (input.sort && input.sort !== "featured") sp.set("sort", input.sort)
  if (input.page && input.page > 1) sp.set("page", String(input.page))
  if (input.limit) sp.set("limit", String(input.limit))
  if (input.country) sp.set("country", input.country)

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  const url = `${getBackendUrl()}/store/pod/search${sp.toString() ? `?${sp.toString()}` : ""}`
  const isFreeTextSearch = Boolean(input.q && input.q.trim().length > 0)
  const tags = [
    "catalog",
    "listings",
    ...(input.type?.map((t) => `category:${t}`) || []),
  ]
  const fetchInit: RequestInit & { next?: { revalidate: number; tags: string[] } } = isFreeTextSearch
    ? { headers, cache: "no-store" }
    : { headers, next: { revalidate: 300, tags } }

  try {
    let payload: Partial<SearchResponsePayload>
    if (fetchImpl !== fetch) {
      // Test seam: an injected fetch keeps the plain request path.
      const res = await fetchImpl(url, fetchInit)
      if (!res.ok) {
        return { ok: false, error: `Search service responded with HTTP ${res.status}.` }
      }
      payload = (await res.json()) as Partial<SearchResponsePayload>
    } else if (isFreeTextSearch) {
      const res = await fetch(url, {
        headers: { ...headers, ...(await currentRequestBffHeaders()) },
        cache: "no-store",
      })
      if (!res.ok) {
        return { ok: false, error: `Search service responded with HTTP ${res.status}.` }
      }
      payload = (await res.json()) as Partial<SearchResponsePayload>
    } else {
      try {
        payload = await cachedBackendGetJson<Partial<SearchResponsePayload>>(url, {
          revalidate: 300,
          tags,
          headers: stripBffHeaders(headers),
        })
      } catch (err) {
        const status = err instanceof BackendHttpError ? err.status : 503
        return { ok: false, error: `Search service responded with HTTP ${status}.` }
      }
    }
    const hits = Array.isArray(payload.hits)
      ? payload.hits.map((h) => ({
          ...h,
          rating: typeof h.rating_avg === "number" ? h.rating_avg : (h.rating ?? null),
          review_count: typeof h.rating_count === "number" ? h.rating_count : (h.review_count ?? 0),
          ship_from: Array.isArray(h.ship_from)
            ? h.ship_from
            : typeof h.ship_from === "string" && h.ship_from
              ? [h.ship_from]
              : [],
        }))
      : []
    const total = typeof payload.total === "number" ? payload.total : 0
    const page = typeof payload.page === "number" ? payload.page : 1
    const limit = typeof payload.limit === "number" ? payload.limit : 20
    const hasMore =
      typeof payload.has_more === "boolean"
        ? payload.has_more
        : (page - 1) * limit + hits.length < total
    const totalIsExact =
      typeof payload.total_is_exact === "boolean" ? payload.total_is_exact : true
    return {
      ok: true,
      data: {
        hits,
        total,
        page,
        limit,
        has_more: hasMore,
        total_is_exact: totalIsExact,
        placeholder: Boolean(payload.placeholder),
        facets: payload.facets && typeof payload.facets === "object" ? payload.facets : {},
        available_sorts: Array.isArray(payload.available_sorts)
          ? payload.available_sorts.filter((s): s is string => typeof s === "string")
          : undefined,
      },
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error"
    return { ok: false, error: `Could not reach the search service (${message}).` }
  }
}

/**
 * Strips fields unused by ListingView / ProductCard before serializing hits
 * across the Server -> Client boundary, keeping initial HTML compact.
 */
export function slimSearchHitForCard(hit: SearchProductHit): SearchProductHit {
  return {
    id: hit.id,
    handle: hit.handle,
    title: hit.title,
    pitch: "",
    product_type: hit.product_type,
    category_path: "",
    recipient: [],
    occasion: [],
    interest: [],
    style: [],
    colours: [],
    price_min: hit.price_min,
    compare_at_price: hit.compare_at_price,
    ship_from: hit.ship_from,
    production_days_min: null,
    production_days_max: null,
    thumbnail: hit.thumbnail,
    hover_image: hit.hover_image ?? null,
    is_personalised: hit.is_personalised,
    colour_swatches: hit.colour_swatches,
    option_hint: hit.option_hint,
    badge: hit.badge ?? null,
    rating: hit.rating ?? null,
    review_count: hit.review_count ?? 0,
    rating_avg: hit.rating_avg ?? null,
    rating_count: hit.rating_count ?? 0,
    demo: hit.demo,
    delivery_estimate: hit.delivery_estimate ?? null,
  }
}

export async function fetchAllPublishedCatalogHits(
  fetchImpl: typeof fetch = fetch
): Promise<SearchProductHit[]> {
  const all: SearchProductHit[] = []
  let page = 1
  const maxPages = 10
  while (page <= maxPages) {
    const res = await searchCatalog({ page, limit: 100 }, fetchImpl)
    if (!res.ok) break
    all.push(...res.data.hits)
    if (!res.data.has_more || res.data.hits.length === 0) break
    page += 1
  }
  return all
}

export async function fetchRecentApprovedReviews(
  limit = 6,
  fetchImpl: typeof fetch = fetch
): Promise<RecentHomeReviewsPayload> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  const url = `${getBackendUrl()}/store/pod/reviews/recent?limit=${Math.max(1, Math.min(12, Math.floor(limit)))}`
  try {
    let data: Partial<RecentHomeReviewsPayload>
    if (fetchImpl === fetch) {
      data = await cachedBackendGetJson<Partial<RecentHomeReviewsPayload>>(url, {
        revalidate: 300,
        tags: ["reviews", "home"],
        headers: stripBffHeaders(headers),
      })
    } else {
      const res = await fetchImpl(url, {
        headers,
        next: { revalidate: 300, tags: ["reviews", "home"] },
      } as RequestInit)
      if (!res.ok) return { total_approved: 0, reviews: [] }
      data = (await res.json()) as Partial<RecentHomeReviewsPayload>
    }
    return {
      total_approved: typeof data.total_approved === "number" ? data.total_approved : 0,
      reviews: Array.isArray(data.reviews) ? data.reviews : [],
    }
  } catch {
    return { total_approved: 0, reviews: [] }
  }
}

export interface ActivePromoPayload {
  active: boolean
  promo: {
    code: string
    text: string
    start: string
    end: string
    placeholder?: boolean
  } | null
}

export async function fetchActivePromo(
  fetchImpl: typeof fetch = fetch
): Promise<ActivePromoPayload> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const promoUrl = `${getBackendUrl()}/store/pod/promo/active`
    let data: Partial<ActivePromoPayload>
    if (fetchImpl === fetch) {
      data = await cachedBackendGetJson<Partial<ActivePromoPayload>>(promoUrl, {
        revalidate: 60,
        tags: ["promo"],
        headers: stripBffHeaders(headers),
      })
    } else {
      const res = await fetchImpl(promoUrl, {
        headers,
        next: { revalidate: 60, tags: ["promo"] },
      } as RequestInit)
      if (!res.ok) return { active: false, promo: null }
      data = (await res.json()) as Partial<ActivePromoPayload>
    }
    if (data.active && data.promo && data.promo.code && data.promo.text) {
      return { active: true, promo: data.promo }
    }
    return { active: false, promo: null }
  } catch {
    return { active: false, promo: null }
  }
}
