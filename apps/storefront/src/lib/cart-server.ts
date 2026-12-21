import {
  buildPreviewSvgString,
  formatAnswersSummary,
  isConfigPersonalised,
  MAX_CART_BATCH_LINES,
  type AnswerSummaryItem,
  type PersonaliserConfig,
  type PersonaliserData,
  type PrintArea,
} from "@pod-store/personalizer"
import { currentRequestBffHeaders } from "./bff-request"
import { cookies } from "next/headers"
import {
  CART_COOKIE_NAME,
  COUNTRY_COOKIE_NAME,
  parseCartCookieRecord,
  UPLOAD_OWNER_HEADER,
} from "./cookie-options"
import { productHref } from "./filters"
import { fetchStoreRegions } from "./medusa"
import { fetchProductDetail, type ProductDetailPayload } from "./product"
import { getBackendUrl, getPublishableKey } from "./search"
import { getCatalogSiteData } from "./site-data"

export { CART_COOKIE_NAME }

export interface MedusaCartLineItem {
  id: string
  title: string
  subtitle?: string | null
  variant_id?: string | null
  variant_title?: string | null
  product_id?: string | null
  product_handle?: string | null
  thumbnail?: string | null
  quantity: number
  unit_price: number
  subtotal?: number
  total?: number
  metadata?: Record<string, unknown> | null
}

export interface MedusaCart {
  id: string
  region_id?: string | null
  currency_code: string
  subtotal?: number
  total?: number
  item_subtotal?: number
  shipping_total?: number
  items?: MedusaCartLineItem[]
}

export interface AuthoritativeBackendTotals {
  country: string
  currency: string
  count: number
  subtotal: number
  /** Pre-tax discount from applied promotion codes. Absent from older backends. */
  discount_total?: number
  promo_codes?: string[]
  /** subtotal - discount_total; the free-shipping threshold is measured on this. */
  items_after_discount?: number
  shipping_estimate: number | null
  shipping_placeholder?: boolean
  free_shipping_threshold: {
    amount: number
    currency: string
    remaining: number
    qualified: boolean
    placeholder?: boolean
  } | null
  total_estimate: number
}

export interface BackendCartPayload {
  cart: MedusaCart
  totals: AuthoritativeBackendTotals
}

export interface EnrichedCartItem {
  id: string
  variant_id: string
  product_id: string
  product_handle: string
  product_href: string
  title: string
  variant_title: string
  quantity: number
  unit_price: number
  line_total: number
  thumbnail: string | null
  is_personalised: boolean
  low_resolution: boolean
  metadata: Record<string, unknown> | null
  answers: AnswerSummaryItem[]
  preview_svg: string | null
  personaliser_config: PersonaliserConfig | null
  print_area: PrintArea | null
  template_ref: string | null
  personaliser_fingerprint: string | null
  base_image: string | null
}

export interface EnrichedCart {
  id: string | null
  country: string
  currency: string
  count: number
  subtotal: number
  /** Pre-tax discount from applied promotion codes, from the backend cart totals. */
  discount_total: number
  promo_codes: string[]
  shipping_estimate: number | null
  shipping_placeholder?: boolean
  free_shipping_threshold: {
    amount: number
    currency: string
    remaining: number
    qualified: boolean
    placeholder?: boolean
  } | null
  total_estimate: number
  items: EnrichedCartItem[]
}

async function backendHeaders(ownerToken?: string | null): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(await currentRequestBffHeaders()),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  if (ownerToken) headers[UPLOAD_OWNER_HEADER] = ownerToken
  return headers
}

export function buildEmptyCart(country = "US"): EnrichedCart {
  const { site } = getCatalogSiteData()
  const threshold = site.freeShippingThreshold
  const isProd = process.env.NODE_ENV === "production"
  return {
    id: null,
    country,
    currency: "USD",
    count: 0,
    subtotal: 0,
    discount_total: 0,
    promo_codes: [],
    shipping_estimate: null,
    ...(isProd ? {} : { shipping_placeholder: true }),
    free_shipping_threshold:
      threshold && typeof threshold.amount === "number" && threshold.amount > 0
        ? {
            amount: threshold.amount,
            currency: threshold.currency || "USD",
            remaining: threshold.amount,
            qualified: false,
            ...(isProd ? {} : { placeholder: Boolean(threshold.placeholder) }),
          }
        : null,
    total_estimate: 0,
    items: [],
  }
}

/**
 * Resolves the shopper's region and destination country from the region's country list
 * and the shopper's explicit choice — NEVER inferred from currency (A45).
 */
export async function resolveDefaultRegion(preferredCountry?: string | null): Promise<{
  regionId: string
  country: string
  currency: string
}> {
  const res = await fetchStoreRegions()
  if (!res.ok || res.regions.length === 0) {
    throw new Error("No store regions configured in backend.")
  }

  const wanted = preferredCountry?.trim().toUpperCase()
  if (wanted && /^[A-Z]{2}$/.test(wanted)) {
    const matched = res.regions.find((r) =>
      (r.countries || []).some((c) => c.iso_2?.toUpperCase() === wanted)
    )
    if (matched) {
      return {
        regionId: matched.id,
        country: wanted,
        currency: matched.currency_code.toUpperCase(),
      }
    }
  }

  // Pick region that contains US in its country list, or the first region's first country
  const usRegion = res.regions.find((r) =>
    (r.countries || []).some((c) => c.iso_2?.toUpperCase() === "US")
  )
  const chosen = usRegion || res.regions[0]
  const firstIso =
    (usRegion ? "US" : chosen.countries?.[0]?.iso_2?.trim().toUpperCase()) || "US"

  return {
    regionId: chosen.id,
    country: firstIso,
    currency: chosen.currency_code.toUpperCase(),
  }
}

export async function createMedusaCart(preferredCountry?: string | null): Promise<{
  id: string
  country: string
  checkoutSecret: string
}> {
  const region = await resolveDefaultRegion(preferredCountry)
  const res = await fetch(`${getBackendUrl()}/store/pod/carts`, {
    method: "POST",
    headers: await backendHeaders(),
    body: JSON.stringify({
      region_id: region.regionId,
    }),
    cache: "no-store",
  })
  if (!res.ok) {
    throw new Error(`Could not create cart (HTTP ${res.status}).`)
  }
  const json = (await res.json()) as {
    cart?: { id?: string }
    checkout_secret?: string
  }
  if (!json.cart?.id || typeof json.checkout_secret !== "string" || !json.checkout_secret.trim()) {
    throw new Error("Backend returned an invalid cart response.")
  }
  return {
    id: json.cart.id,
    country: region.country,
    checkoutSecret: json.checkout_secret.trim(),
  }
}

const CLIENT_COPYABLE_META_KEYS = ["_template", "_data", "_config"] as const

function extractCopyableLineMetadata(
  raw: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  if (!raw._data || typeof raw._data !== "object" || Array.isArray(raw._data)) {
    return undefined
  }
  const out: Record<string, unknown> = {}
  for (const key of CLIENT_COPYABLE_META_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null) {
      out[key] = raw[key]
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * N23b: Recreates a cart (such as a pre-T16 legacy cart lacking a checkout secret)
 * by creating a fresh server-backed cart and copying every line item across.
 */
export async function recreateCartWithSameLines(input: {
  oldCartId: string
  preferredCountry?: string | null
  ownerToken?: string | null
}): Promise<
  | {
      ok: true
      id: string
      checkoutSecret: string
      country: string
      data: BackendCartPayload
    }
  | { ok: false; error: string }
> {
  const existing = await retrieveBackendCart(input.oldCartId, input.preferredCountry)
  if (existing.status !== "ok") {
    return {
      ok: false,
      error: existing.status === "not_found" ? "Cart not found." : existing.error,
    }
  }

  const country = existing.data.totals.country || input.preferredCountry || "US"
  let created: { id: string; country: string; checkoutSecret: string }
  try {
    created = await createMedusaCart(country)
  } catch {
    return { ok: false, error: "Could not start a refreshed cart." }
  }

  const linesToCopy = (existing.data.cart.items || [])
    .filter(
      (item): item is MedusaCartLineItem & { variant_id: string } =>
        typeof item.variant_id === "string" &&
        item.variant_id.trim().length > 0 &&
        Number.isInteger(item.quantity) &&
        item.quantity > 0
    )
    .map((item) => {
      const metadata = extractCopyableLineMetadata(item.metadata)
      return {
        variant_id: item.variant_id.trim(),
        quantity: item.quantity,
        ...(metadata ? { metadata } : {}),
      }
    })

  let latestPayload: BackendCartPayload | null = null
  for (let i = 0; i < linesToCopy.length; i += MAX_CART_BATCH_LINES) {
    const batch = linesToCopy.slice(i, i + MAX_CART_BATCH_LINES)
    const addRes = await addBackendCartItemsBatch(
      created.id,
      { items: batch, country: created.country },
      input.ownerToken
    )
    if (!addRes.ok) {
      return { ok: false, error: addRes.error }
    }
    latestPayload = addRes.data
  }

  if (!latestPayload) {
    const loaded = await retrieveBackendCart(created.id, created.country)
    if (loaded.status !== "ok") {
      return { ok: false, error: "Could not load refreshed cart." }
    }
    latestPayload = loaded.data
  }

  return {
    ok: true,
    id: created.id,
    checkoutSecret: created.checkoutSecret,
    country: created.country,
    data: latestPayload,
  }
}

export type RetrieveCartResult =
  | { status: "ok"; data: BackendCartPayload }
  | { status: "not_found" }
  | { status: "error"; httpStatus: number; error: string }

/**
 * Fetches cart AND authoritative backend totals from /store/pod/carts/:id.
 * Distinguishes confirmed 404 from temporary backend failure (A23).
 */
export async function retrieveBackendCart(
  cartId: string,
  country?: string | null
): Promise<RetrieveCartResult> {
  const sp = new URLSearchParams()
  if (country && /^[A-Za-z]{2}$/.test(country.trim())) {
    sp.set("country", country.trim().toUpperCase())
  }
  const qs = sp.toString() ? `?${sp.toString()}` : ""
  try {
    const res = await fetch(
      `${getBackendUrl()}/store/pod/carts/${encodeURIComponent(cartId)}${qs}`,
      {
        method: "GET",
        headers: await backendHeaders(),
        cache: "no-store",
      }
    )
    if (res.status === 404) {
      return { status: "not_found" }
    }
    if (!res.ok) {
      return {
        status: "error",
        httpStatus: res.status,
        error: `Could not load cart (HTTP ${res.status}).`,
      }
    }
    const json = (await res.json()) as BackendCartPayload
    if (!json?.cart || !json?.totals) {
      return { status: "error", httpStatus: 502, error: "Invalid cart response from backend." }
    }
    return { status: "ok", data: json }
  } catch {
    return { status: "error", httpStatus: 503, error: "Cart service is temporarily unavailable." }
  }
}

export async function addBackendCartItemsBatch(
  cartId: string,
  payload: {
    items: Array<{ variant_id: string; quantity: number; metadata?: Record<string, unknown> }>
    country?: string
    preferred_shipping_code?: "standard" | "premium"
  },
  ownerToken?: string | null
): Promise<{ ok: true; data: BackendCartPayload } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(
      `${getBackendUrl()}/store/pod/carts/${encodeURIComponent(cartId)}/items`,
      {
        method: "POST",
        headers: await backendHeaders(ownerToken),
        body: JSON.stringify(payload),
        cache: "no-store",
      }
    )
    const json = (await res.json().catch(() => ({}))) as Partial<BackendCartPayload> & {
      message?: string
      error?: string
    }
    if (!res.ok || !json.cart || !json.totals) {
      return {
        ok: false,
        status: res.status,
        error: json.error || json.message || `Could not add items to cart (HTTP ${res.status}).`,
      }
    }
    return { ok: true, data: { cart: json.cart, totals: json.totals } }
  } catch {
    return { ok: false, status: 503, error: "Cart service is temporarily unavailable." }
  }
}

export async function updateBackendCartLineItem(
  cartId: string,
  lineId: string,
  payload: { quantity?: number; metadata?: Record<string, unknown>; country?: string },
  ownerToken?: string | null
): Promise<{ ok: true; data: BackendCartPayload } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(
      `${getBackendUrl()}/store/pod/carts/${encodeURIComponent(cartId)}/items/${encodeURIComponent(lineId)}`,
      {
        method: "POST",
        headers: await backendHeaders(ownerToken),
        body: JSON.stringify(payload),
        cache: "no-store",
      }
    )
    const json = (await res.json().catch(() => ({}))) as Partial<BackendCartPayload> & {
      message?: string
      error?: string
    }
    if (!res.ok || !json.cart || !json.totals) {
      return {
        ok: false,
        status: res.status,
        error: json.error || json.message || `Could not update cart item (HTTP ${res.status}).`,
      }
    }
    return { ok: true, data: { cart: json.cart, totals: json.totals } }
  } catch {
    return { ok: false, status: 503, error: "Cart service is temporarily unavailable." }
  }
}

/**
 * Removes a line through the pod cart route, which reprices quantity breaks for the lines
 * that remain and recomputes promotions and shipping. Medusa's own line-item DELETE does
 * not reprice, so remaining lines kept a bulk price they no longer earned.
 */
export async function deleteMedusaCartLineItem(
  cartId: string,
  lineId: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(
      `${getBackendUrl()}/store/pod/carts/${encodeURIComponent(cartId)}/items/${encodeURIComponent(lineId)}`,
      {
        method: "DELETE",
        headers: await backendHeaders(),
        cache: "no-store",
      }
    )
    const json = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: json.message || json.error || `Could not remove cart item (HTTP ${res.status}).`,
      }
    }
    return { ok: true }
  } catch {
    return { ok: false, status: 503, error: "Cart service is temporarily unavailable." }
  }
}

/**
 * Enriches backend cart line items with product previews and answers while keeping
 * subtotal, shipping_estimate, free_shipping_threshold, and total_estimate strictly
 * authoritative from the backend `totals` payload (A43).
 */
export async function enrichCart(payload: BackendCartPayload | null): Promise<EnrichedCart> {
  if (!payload) return buildEmptyCart("US")
  const { cart, totals } = payload

  const rawItems = Array.isArray(cart.items) ? cart.items : []
  const uniqueHandles = [
    ...new Set(
      rawItems
        .map((i) => i.product_handle)
        .filter((h): h is string => typeof h === "string" && h.length > 0)
    ),
  ]

  const detailByHandle = new Map<string, ProductDetailPayload>()
  await Promise.all(
    uniqueHandles.map(async (handle) => {
      const res = await fetchProductDetail(handle, { country: totals.country })
      if (res.ok) {
        detailByHandle.set(handle, res.data)
      }
    })
  )

  const items: EnrichedCartItem[] = rawItems.map((item, index) => {
    const handle = item.product_handle || ""
    const detail = handle ? detailByHandle.get(handle) : undefined
    const productId = item.product_id || detail?.product.id || ""
    const href = handle && productId ? productHref({ handle, id: productId }) : "/"
    const meta = item.metadata && typeof item.metadata === "object" ? item.metadata : null
    const cfg = detail?.template.personaliser_config ?? null
    const isPers = Boolean(isConfigPersonalised(cfg) || meta?._data)
    const rawData =
      meta?._data && typeof meta._data === "object" && !Array.isArray(meta._data)
        ? (meta._data as PersonaliserData)
        : null

    const matchedVariant = detail?.product.variants.find((v) => v.id === item.variant_id)
    const answers = cfg && rawData ? formatAnswersSummary(cfg, rawData) : []
    const baseImage = detail?.product.thumbnail || item.thumbnail || null
    const previewSvg =
      cfg && rawData
        ? buildPreviewSvgString(cfg, rawData, {
            baseImage: baseImage || undefined,
            variantOptions: matchedVariant?.options ?? null,
            printArea: detail?.template.print_area ?? null,
            photoUrlResolver: (id) => `/api/uploads/${encodeURIComponent(id)}`,
            title: `${item.title} preview`,
            idPrefix: `cart-${index}`,
          })
        : null

    const unitPrice = Number(item.unit_price || 0)
    // The line shows the pre-tax amount so the lines add up to the cart subtotal.
    // item.total includes estimated tax, which made one line read higher than the subtotal.
    const backendLineTotal =
      typeof item.subtotal === "number" && Number.isFinite(item.subtotal)
        ? item.subtotal
        : Number((unitPrice * item.quantity).toFixed(2))

    return {
      id: item.id,
      variant_id: item.variant_id || "",
      product_id: productId,
      product_handle: handle,
      product_href: href,
      title: detail?.product.title || item.title,
      variant_title: item.variant_title || item.subtitle || "",
      quantity: item.quantity,
      unit_price: unitPrice,
      line_total: Number(backendLineTotal.toFixed(2)),
      thumbnail: baseImage,
      is_personalised: isPers,
      low_resolution: Boolean(meta?._low_resolution),
      metadata: meta,
      answers,
      preview_svg: previewSvg,
      personaliser_config: cfg,
      print_area: detail?.template.print_area ?? null,
      template_ref: detail ? `${detail.template.handle}@${detail.template.version}` : null,
      personaliser_fingerprint: detail?.template.personaliser_fingerprint ?? null,
      base_image: baseImage,
    }
  })

  const isProd = process.env.NODE_ENV === "production"
  const sanitizedThreshold =
    totals.free_shipping_threshold && isProd
      ? {
          amount: totals.free_shipping_threshold.amount,
          currency: totals.free_shipping_threshold.currency,
          remaining: totals.free_shipping_threshold.remaining,
          qualified: totals.free_shipping_threshold.qualified,
        }
      : totals.free_shipping_threshold

  return {
    id: cart.id,
    country: totals.country,
    currency: totals.currency,
    count: totals.count,
    subtotal: totals.subtotal,
    discount_total:
      typeof totals.discount_total === "number" && Number.isFinite(totals.discount_total)
        ? totals.discount_total
        : 0,
    promo_codes: Array.isArray(totals.promo_codes)
      ? totals.promo_codes.filter((c): c is string => typeof c === "string" && c.length > 0)
      : [],
    shipping_estimate: totals.shipping_estimate,
    ...(isProd ? {} : { shipping_placeholder: totals.shipping_placeholder }),
    free_shipping_threshold: sanitizedThreshold,
    total_estimate: totals.total_estimate,
    items,
  }
}

export async function getServerCart(): Promise<{ cart: EnrichedCart | null; error: string | null }> {
  const store = await cookies()
  const cartId = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)?.cartId || ""
  const preferredCountry = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || null
  if (!cartId) {
    return { cart: buildEmptyCart(preferredCountry || "US"), error: null }
  }
  const result = await retrieveBackendCart(cartId, preferredCountry)
  if (result.status === "not_found") {
    return { cart: buildEmptyCart(preferredCountry || "US"), error: null }
  }
  if (result.status === "error") {
    return { cart: null, error: result.error }
  }
  return { cart: await enrichCart(result.data), error: null }
}
