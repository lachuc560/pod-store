import type { PersonaliserConfig, PrintArea } from "@pod-store/personalizer"
import { buildBffAuthHeaders } from "./api-guard"
import { BackendHttpError, cachedBackendGetJson } from "./bff-request"
import { getBackendUrl, getPublishableKey, type ProductBadge } from "./search"

export interface DeliveryDateWindow {
  start: string
  end: string
}

export interface DeliveryMethodEstimate {
  code: string
  name: string
  description: string
  price: number
  currency: string
  transit_days: { min: number; max: number }
  production_dates: DeliveryDateWindow
  shipped_dates: DeliveryDateWindow
  arrival_dates: DeliveryDateWindow
  placeholder: boolean
}

export interface ProductDeliveryEstimate {
  country: string
  ship_from: string
  production_days: { min: number; max: number }
  transit_days: { min: number; max: number }
  production_dates: DeliveryDateWindow
  shipped_dates: DeliveryDateWindow
  arrival_dates: DeliveryDateWindow
  shipping_rate?: {
    standard: number
    premium?: number
    currency: string
    placeholder: boolean
  } | null
  options?: DeliveryMethodEstimate[]
  next_holiday: {
    name: string
    holiday_date: string
    order_by_date: string
    can_make_it: boolean
    placeholder: boolean
  } | null
  placeholder: boolean
}

export interface TemplateGalleryItem {
  url: string
  alt: string
  kind: string
}

export interface ProductQuantityBreaks {
  tiers: Array<{
    min_qty: number
    percent_off: number
  }>
  placeholder: boolean
}

export interface ProductPaymentOptions {
  express_stripe: boolean
  express_paypal: boolean
  enabled_methods: Array<{
    id: string
    code: string
    label: string
    description: string
    test_mode: boolean
  }>
  pay_later: {
    installments: number
    min_amount: number
    max_amount: number
    currency: string
    provider: string
    placeholder: boolean
  } | null
}

export interface ProductSizeChart {
  unit: string
  columns: string[]
  rows: Array<Record<string, string | number>>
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
  delivery_estimate: ProductDeliveryEstimate | null
}

export interface ProductSibling {
  id: string
  handle: string
  title: string
  product_type: string | null
  template_name: string | null
  thumbnail: string | null
  price_min: number | null
}

export interface ProductCartCounter {
  in_carts_24h: number
  threshold: number
  visible: boolean
}

export interface ProductReviewItem {
  id: string
  author_name: string
  rating: number
  title: string
  body: string
  photos: string[]
  verified: boolean
  provenance?: "verified_order" | "imported" | "demo"
  helpful_count?: number
  source?: string | null
  source_url?: string | null
  created_at: string
}

export interface ProductReviewPhoto {
  url: string
  review_id: string
  author_name: string
  title: string
}

export interface ProductReviewsPayload {
  summary: {
    average: number | null
    count: number
    breakdown: Record<1 | 2 | 3 | 4 | 5, number>
  }
  topics: Array<{ slug: string; label: string; count: number }>
  active_topic: string | null
  all_photos?: ProductReviewPhoto[]
  reviews: ProductReviewItem[]
  page: number
  limit: number
  total: number
  has_more: boolean
}

export interface ProductDetailPayload {
  product: {
    id: string
    handle: string
    title: string
    pitch: string
    thumbnail: string | null
    images: string[]
    categories: Array<{ id: string; name: string; handle: string }>
    options: Array<{ id: string; title: string; values: string[] }>
    variants: ProductDetailVariant[]
    rating?: number | null
    review_count?: number | null
    real_rating?: number | null
    real_review_count?: number | null
    badge?: ProductBadge | null
  }
  template: {
    id: string
    handle: string
    version: number
    name: string
    product_type: string
    category_path: string
    print_area: PrintArea
    option_axes: Array<{ name: string; values: string[] }>
    size_chart: ProductSizeChart | null
    gallery?: TemplateGalleryItem[]
    personaliser_config: PersonaliserConfig | null
    personaliser_fingerprint: string | null
  }
  design: {
    id: string
    uid: string
    title: string
    pitch: string
    tags: {
      recipient: string[]
      occasion: string[]
      interest: string[]
      style: string[]
    }
    sample_values: Record<string, unknown> | null
    demo?: boolean
  }
  quantity_breaks?: ProductQuantityBreaks | null
  payment_options?: ProductPaymentOptions | null
  shipping: {
    country: string
    ship_from: string[]
    production_days_min: number | null
    production_days_max: number | null
    placeholder: boolean
  } | null
  counters?: ProductCartCounter
  delivery_estimate: ProductDeliveryEstimate | null
  placeholder: boolean
  siblings: ProductSibling[]
}

export type ProductDetailResult =
  | { ok: true; data: ProductDetailPayload }
  | { ok: false; status: number; error: string }

const PRODUCT_SLUG_RE = /^(.+)-p([a-z0-9_]+)$/i

export function parseProductSlugParam(raw: string): { handle: string; id: string } | null {
  const trimmed = decodeURIComponent(raw).trim()
  const match = PRODUCT_SLUG_RE.exec(trimmed)
  if (!match) return null
  const handle = match[1].trim()
  const id = match[2].trim()
  if (!handle || !id) return null
  return { handle, id }
}

export async function fetchProductDetail(
  handle: string,
  options: { country?: string; regionId?: string; fetchImpl?: typeof fetch } = {}
): Promise<ProductDetailResult> {
  const sp = new URLSearchParams()
  if (options.country) sp.set("country", options.country)
  if (options.regionId) sp.set("region_id", options.regionId)

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  const url = `${getBackendUrl()}/store/pod/products/${encodeURIComponent(handle)}${sp.toString() ? `?${sp.toString()}` : ""}`
  const tags = ["catalog", "products", `product:${handle}`]

  if (!options.fetchImpl) {
    try {
      const data = await cachedBackendGetJson<ProductDetailPayload>(url, {
        revalidate: 300,
        tags,
        headers: { Accept: "application/json", ...(pk ? { "x-publishable-api-key": pk } : {}) },
      })
      return { ok: true, data }
    } catch (err) {
      if (err instanceof BackendHttpError) {
        return {
          ok: false,
          status: err.status,
          error: err.status === 404 ? "Product not found." : `Backend responded with HTTP ${err.status}.`,
        }
      }
      return { ok: false, status: 503, error: "Could not reach product service." }
    }
  }
  const fetchFn = options.fetchImpl

  try {
    const res = await fetchFn(url, {
      headers,
      next: { revalidate: 300, tags },
    } as RequestInit)
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: res.status === 404 ? "Product not found." : `Backend responded with HTTP ${res.status}.`,
      }
    }
    const data = (await res.json()) as ProductDetailPayload
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: "Could not reach product service.",
    }
  }
}

const EMPTY_REVIEWS: ProductReviewsPayload = {
  summary: {
    average: null,
    count: 0,
    breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  },
  topics: [],
  active_topic: null,
  reviews: [],
  page: 1,
  limit: 5,
  total: 0,
  has_more: false,
}

export async function fetchProductReviews(
  handle: string,
  options: { page?: number; limit?: number; topic?: string; fetchImpl?: typeof fetch } = {}
): Promise<ProductReviewsPayload> {
  const sp = new URLSearchParams()
  if (options.page && options.page > 1) sp.set("page", String(options.page))
  if (options.limit) sp.set("limit", String(options.limit))
  if (options.topic) sp.set("topic", options.topic)

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  const url = `${getBackendUrl()}/store/pod/products/${encodeURIComponent(handle)}/reviews${sp.toString() ? `?${sp.toString()}` : ""}`

  if (!options.fetchImpl) {
    try {
      return await cachedBackendGetJson<ProductReviewsPayload>(url, {
        revalidate: 300,
        tags: ["reviews", `reviews:${handle}`],
        headers: { Accept: "application/json", ...(pk ? { "x-publishable-api-key": pk } : {}) },
      })
    } catch {
      return EMPTY_REVIEWS
    }
  }
  const fetchFn = options.fetchImpl

  try {
    const res = await fetchFn(url, {
      headers,
      next: { revalidate: 300, tags: ["reviews", `reviews:${handle}`] },
    } as RequestInit)
    if (!res.ok) return EMPTY_REVIEWS
    return (await res.json()) as ProductReviewsPayload
  } catch {
    return EMPTY_REVIEWS
  }
}

export function isApparelProductType(productType: string): boolean {
  return ["tshirt", "hoodie", "sweatshirt"].includes(productType.toLowerCase())
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

export function formatIsoShortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (!m) return iso
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  return `${MONTHS[monthIdx] || m[2]} ${day}`
}

export function formatDateRange(startIso: string, endIso: string): string {
  const start = formatIsoShortDate(startIso)
  const end = formatIsoShortDate(endIso)
  if (start === end) return start
  return `${start} to ${end}`
}

export interface ProductDetailAccordionCopy {
  materials: string
  care: string
  production: string
}

const DETAILS_BY_TYPE: Record<string, ProductDetailAccordionCopy> = {
  ornament: {
    materials: "Glossy white ceramic keepsake with a ribbon hanging loop and crisp full-color sublimation print.",
    care: "Wipe gently with a soft dry cloth. Store wrapped in tissue paper between seasons.",
    production: "Printed to order from your live preview and inspected before dispatch.",
  },
  mug: {
    materials: "Lead-free glazed ceramic mug available in 11 oz and 15 oz sizes with durable wrap printing.",
    care: "Dishwasher and microwave safe. Hand washing helps preserve color vibrance over years of use.",
    production: "Each mug is pressed to order from your custom details and shipped in protective foam packaging.",
  },
  plaque: {
    materials: "Clear cast acrylic plaque with polished edges and UV-cured full-color back printing.",
    care: "Clean with a microfibre cloth and mild soapy water. Avoid abrasive cleaners or alcohol sprays.",
    production: "UV-printed to order with protective film applied prior to packing.",
  },
  light: {
    materials: "Laser-engraved clear acrylic panel paired with a warm LED wooden base and USB power cable.",
    care: "Dust lightly with a dry microfibre cloth. Handle the acrylic panel by the edges.",
    production: "Engraved to order and tested before packing.",
  },
  blanket: {
    materials: "Soft brushed polyester fleece throw with edge-to-edge full-color sublimation print.",
    care: "Machine wash cold on gentle cycle. Tumble dry low. Do not bleach or iron.",
    production: "Cut, printed, and hemmed to order for each customer.",
  },
  tshirt: {
    materials: "Midweight ring-spun cotton unisex tee with ribbed collar and side-seamed construction.",
    care: "Machine wash cold inside out with like colors. Tumble dry low. Do not iron directly over print.",
    production: "Direct-to-garment printed to order using water-based inks.",
  },
  hoodie: {
    materials: "Heavy-blend cotton and polyester fleece hoodie with lined hood, drawcord, and front pouch pocket.",
    care: "Machine wash cold inside out. Tumble dry low. Do not bleach or iron directly on the graphic.",
    production: "Printed to order and quality-checked before dispatch.",
  },
  sweatshirt: {
    materials: "Midweight cotton and polyester crewneck fleece sweatshirt with ribbed cuffs and waistband.",
    care: "Machine wash cold inside out. Tumble dry low. Do not iron directly over the graphic.",
    production: "Printed to order and quality-checked before dispatch.",
  },
}

export function getProductDetailsCopy(productType: string): ProductDetailAccordionCopy {
  return (
    DETAILS_BY_TYPE[productType.toLowerCase()] || {
      materials: "Crafted on durable blank stock selected for crisp full-color reproduction.",
      care: "Clean gently with a soft cloth and avoid harsh chemicals or abrasive scrubbing.",
      production: "Made to order from your submitted options and inspected before shipping.",
    }
  )
}
