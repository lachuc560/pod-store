import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ANALYTICS_MODULE } from "../modules/analytics"
import type AnalyticsModuleService from "../modules/analytics/service"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import {
  selectSupplySourceFromList,
  type SupplySourceCandidate,
} from "../modules/pod/supply-selection"
import { REVIEWS_MODULE } from "../modules/reviews"
import type ReviewsModuleService from "../modules/reviews/service"
import type { ReviewSummaryStats } from "../modules/reviews/topics"
import { buildVariantKey } from "./catalog-data"
import {
  deleteSearchDocuments,
  ensureSearchIndexSettingsOnce,
  listAllSearchDocuments,
  type ProductSearchDocument,
  rebuildAndSwapSearchIndex,
  upsertSearchDocuments,
} from "./meilisearch"
import { graphAllPaged, graphByIdsBatched, type QueryGraphLike } from "./pagination"
import {
  type PersonaliserConfig,
  type PersonaliserOverrides,
  resolvePersonaliserConfig,
} from "./personalizer-config"
import {
  computeBadgesForCatalog,
  extractColourSwatches,
  extractOptionHint,
  loadBadgesConfig,
  type ProductBadge,
} from "./product-badges"

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000
const SEVEN_DAYS_HOURS = 24 * 7

export interface ProductGraphRow {
  id: string
  handle: string
  title: string
  description?: string | null
  status: string
  thumbnail?: string | null
  images?: Array<{ url?: string | null }> | null
  created_at?: string | Date | null
  sales_channels?: Array<{ id: string }>
  options?: Array<{ title: string; values?: Array<{ value: string }> }>
  variants?: Array<{
    id: string
    metadata?: Record<string, unknown> | null
    options?: Array<{ value: string; option?: { title: string } }>
    prices?: Array<{ amount: number; currency_code: string }>
  }>
  pod_template?: {
    id: string
    handle: string
    version?: number
    product_type: string
    category_path: string
    option_axes?: Array<{ name: string; values: string[] }>
    personaliser_config?: PersonaliserConfig | null
  } | null
  pod_design?: {
    id: string
    uid: string
    title: string
    pitch: string
    status: string
    demo?: boolean
    art_image_paths?: string[] | null
    overrides?: PersonaliserOverrides | null
    tags?: {
      recipient?: string[]
      occasion?: string[]
      interest?: string[]
      style?: string[]
    }
  } | null
}

export interface SearchDocumentEnrichment {
  badge?: ProductBadge | null
  orders_30d?: number
  carts_7d?: number
  rating_avg?: number | null
  rating_count?: number
}

interface PaidOrderGraphRow {
  id: string
  status?: string | null
  payment_status?: string | null
  canceled_at?: string | Date | null
  created_at?: string | Date | null
  payment_collections?: Array<{
    status?: string | null
    captured_amount?: number | string | null
  }> | null
  items?: Array<{
    product_id?: string | null
  }> | null
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`
}

function variantOptionMap(
  variant: NonNullable<ProductGraphRow["variants"]>[number]
): Record<string, string> {
  const map: Record<string, string> = {}
  for (const ov of variant.options || []) {
    if (ov.option?.title) {
      map[ov.option.title] = ov.value
    }
  }
  return map
}

function normalizeImageUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("/") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed
  }
  return `/${trimmed}`
}

function extractHoverImage(product: ProductGraphRow): string | null {
  const primary = normalizeImageUrl(product.thumbnail)
  const candidates: string[] = []
  for (const img of product.images || []) {
    const url = normalizeImageUrl(img?.url)
    if (url && !candidates.includes(url)) candidates.push(url)
  }
  for (const rawPath of product.pod_design?.art_image_paths || []) {
    const url = normalizeImageUrl(rawPath)
    if (url && !candidates.includes(url)) candidates.push(url)
  }
  const base = primary ?? candidates[0] ?? null
  for (const url of candidates) {
    if (url !== base) {
      return url
    }
  }
  return null
}

function isPaidOrder(order: PaidOrderGraphRow): boolean {
  if (order.canceled_at) return false
  const status = String(order.status || "").toLowerCase()
  if (status === "canceled" || status === "cancelled") return false

  const payStatus = String(order.payment_status || "").toLowerCase()
  if (payStatus === "captured" || payStatus === "partially_captured") {
    return true
  }

  for (const pc of order.payment_collections || []) {
    const pcStatus = String(pc?.status || "").toLowerCase()
    if (pcStatus === "completed" || Number(pc?.captured_amount ?? 0) > 0) {
      return true
    }
  }
  return false
}

export async function loadPaidOrderLines30dByProduct(
  container: MedusaContainer,
  now = new Date()
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  const cutoffMs = now.getTime() - THIRTY_DAYS_MS
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
    const orders = await graphAllPaged<PaidOrderGraphRow>(query, "order", [
      "id",
      "status",
      "payment_status",
      "canceled_at",
      "created_at",
      "payment_collections.status",
      "payment_collections.captured_amount",
      "items.product_id",
    ])
    for (const order of orders) {
      if (!isPaidOrder(order)) continue
      const createdMs = order.created_at ? new Date(order.created_at).getTime() : Number.NaN
      if (!Number.isFinite(createdMs) || createdMs < cutoffMs) continue
      for (const item of order.items || []) {
        const pid = typeof item?.product_id === "string" ? item.product_id.trim() : ""
        if (!pid) continue
        counts.set(pid, (counts.get(pid) ?? 0) + 1)
      }
    }
  } catch {
    // Gracefully return empty counts when order graph is unavailable in minimal unit mocks
  }
  try {
    const analyticsService = container.resolve<AnalyticsModuleService>(ANALYTICS_MODULE)
    if (typeof analyticsService?.getOrderCounterIncrements30dByProduct === "function") {
      const counterMap = await analyticsService.getOrderCounterIncrements30dByProduct({
        nowMs: now.getTime(),
      })
      for (const [pid, qty] of counterMap.entries()) {
        counts.set(pid, (counts.get(pid) ?? 0) + qty)
      }
    }
  } catch {
    // Gracefully ignore when analytics module is unavailable in unit mocks
  }
  return counts
}

export async function loadCarts7dByProduct(
  container: MedusaContainer,
  now = new Date()
): Promise<Map<string, number>> {
  try {
    const analyticsService = container.resolve<AnalyticsModuleService>(ANALYTICS_MODULE)
    if (typeof analyticsService?.countDistinctAddToCartSessionsByProduct === "function") {
      return await analyticsService.countDistinctAddToCartSessionsByProduct(
        SEVEN_DAYS_HOURS,
        now.getTime()
      )
    }
  } catch {
    // Gracefully return empty counts when analytics module is unavailable
  }
  return new Map<string, number>()
}

export async function loadViews30dByProduct(
  container: MedusaContainer,
  now = new Date()
): Promise<Map<string, number>> {
  try {
    const analyticsService = container.resolve<AnalyticsModuleService>(ANALYTICS_MODULE)
    if (typeof analyticsService?.countDistinctViewSessionsByProduct === "function") {
      return await analyticsService.countDistinctViewSessionsByProduct(
        30 * 24,
        now.getTime()
      )
    }
  } catch {
    // Gracefully return empty counts when analytics module is unavailable
  }
  return new Map<string, number>()
}

export function computeDiscountPct(priceMin: number, compareAtPrice: number | null): number {
  if (
    typeof compareAtPrice !== "number" ||
    !Number.isFinite(compareAtPrice) ||
    !Number.isFinite(priceMin) ||
    compareAtPrice <= priceMin ||
    compareAtPrice <= 0
  ) {
    return 0
  }
  return Math.round(((compareAtPrice - priceMin) / compareAtPrice) * 100)
}

export async function loadReviewSummariesByProduct(
  container: MedusaContainer,
  productIds: string[]
): Promise<Map<string, ReviewSummaryStats>> {
  if (productIds.length === 0) return new Map<string, ReviewSummaryStats>()
  try {
    const reviewsService = container.resolve<ReviewsModuleService>(REVIEWS_MODULE)
    if (typeof reviewsService?.getApprovedSummariesByProductIds === "function") {
      return await reviewsService.getApprovedSummariesByProductIds(productIds)
    }
  } catch {
    // Gracefully return empty summaries when reviews module is unavailable
  }
  return new Map<string, ReviewSummaryStats>()
}

export function buildSearchDocument(
  product: ProductGraphRow,
  sourcesByTemplate: Map<string, SupplySourceCandidate[]>,
  destinationCountry = "US",
  enrichment?: SearchDocumentEnrichment
): ProductSearchDocument | null {
  if (product.status !== "published") {
    return null
  }
  const tpl = product.pod_template
  const design = product.pod_design
  if (!tpl || !design || design.status !== "ready") {
    return null
  }

  const variants = product.variants || []
  if (variants.length === 0) {
    return null
  }

  const templateSources = sourcesByTemplate.get(tpl.handle) || []

  let minPrice = Number.POSITIVE_INFINITY
  let minCompare: number | null = null
  const colourSet = new Set<string>()
  const shipFromSet = new Set<string>()
  let prodDaysMin = Number.POSITIVE_INFINITY
  let prodDaysMax = Number.NEGATIVE_INFINITY
  let availableVariantCount = 0
  let anyPlaceholder = false

  for (const variant of variants) {
    const usd = (variant.prices || []).find(
      (p) => p.currency_code.toLowerCase() === "usd"
    )
    const amount = usd ? Number(usd.amount) : Number.NaN
    if (!Number.isFinite(amount) || amount <= 0) {
      // Every variant must have a positive price to be sellable
      return null
    }

    const optMap = variantOptionMap(variant)
    const vKey = buildVariantKey(optMap)
    const selected = selectSupplySourceFromList(templateSources, {
      templateHandle: tpl.handle,
      variantKey: vKey,
      destinationCountry,
    })

    if (!selected) {
      continue
    }

    availableVariantCount += 1
    shipFromSet.add(selected.ship_from_country)
    if (selected.production_days_min < prodDaysMin) {
      prodDaysMin = selected.production_days_min
    }
    if (selected.production_days_max > prodDaysMax) {
      prodDaysMax = selected.production_days_max
    }
    if (selected.placeholder) {
      anyPlaceholder = true
    }

    for (const [axisName, axisVal] of Object.entries(optMap)) {
      const lower = axisName.toLowerCase()
      if (lower === "colour" || lower === "color") {
        colourSet.add(axisVal)
      }
    }

    if (amount < minPrice) {
      minPrice = amount
      const cmp = variant.metadata?.compare_at_price
      minCompare = typeof cmp === "number" && cmp > amount ? cmp : null
    }
  }

  if (availableVariantCount === 0 || !Number.isFinite(minPrice) || minPrice <= 0) {
    return null
  }

  const tags = design.tags || {}
  const parsedCreated = product.created_at ? new Date(product.created_at).getTime() : Number.NaN
  const createdMs = Number.isFinite(parsedCreated) ? parsedCreated : 0
  const salesChannelIds = [
    ...new Set((product.sales_channels || []).map((sc) => sc.id).filter(Boolean)),
  ].sort()

  const resolvedPersonaliser = tpl.personaliser_config
    ? resolvePersonaliserConfig(
        tpl.personaliser_config,
        design.overrides ?? null,
        tpl.handle,
        tpl.version ?? 1
      )
    : null
  const personaliserFields = Array.isArray(resolvedPersonaliser?.fields)
    ? resolvedPersonaliser.fields
    : []
  const isPersonalised = personaliserFields.length > 0

  const optionAxes =
    Array.isArray(tpl.option_axes) && tpl.option_axes.length > 0
      ? tpl.option_axes
      : (product.options || []).map((o) => ({
          name: o.title,
          values: (o.values || []).map((v) => v.value),
        }))

  const colourSwatches = extractColourSwatches({
    optionAxes,
    personaliserFields: personaliserFields as Array<{
      id?: string
      type?: string
      display?: string
      label?: string
      options?: Array<{ label?: string; value?: string }>
    }>,
  })
  const optionHint = extractOptionHint({
    optionAxes,
    personaliserFields: personaliserFields as Array<{
      id?: string
      type?: string
      label?: string
      options?: Array<{ label?: string; value?: string }>
    }>,
  })
  const hoverImage = extractHoverImage(product)

  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    pitch: design.pitch || product.description || "",
    product_type: tpl.product_type,
    category_path: tpl.category_path,
    recipient: Array.isArray(tags.recipient) ? tags.recipient : [],
    occasion: Array.isArray(tags.occasion) ? tags.occasion : [],
    interest: Array.isArray(tags.interest) ? tags.interest : [],
    style: Array.isArray(tags.style) ? tags.style : [],
    colours: [...colourSet].sort(),
    price_min: Number(minPrice.toFixed(2)),
    compare_at_price: minCompare,
    discount_pct: computeDiscountPct(Number(minPrice.toFixed(2)), minCompare),
    ship_from: [...shipFromSet].sort(),
    production_days_min: Number.isFinite(prodDaysMin) ? prodDaysMin : null,
    production_days_max: Number.isFinite(prodDaysMax) ? prodDaysMax : null,
    thumbnail: normalizeImageUrl(product.thumbnail),
    hover_image: hoverImage,
    is_personalised: isPersonalised,
    accepts_photo: personaliserFields.some((f) => (f as { type?: string }).type === "photo"),
    colour_swatches: colourSwatches,
    option_hint: optionHint,
    badge: enrichment?.badge ?? null,
    published_at: createdMs,
    orders_30d: enrichment?.orders_30d ?? 0,
    carts_7d: enrichment?.carts_7d ?? 0,
    views_30d: 0,
    rating_avg:
      enrichment && typeof enrichment.rating_count === "number" && enrichment.rating_count > 0
        ? (enrichment.rating_avg ?? null)
        : null,
    rating_count: enrichment?.rating_count ?? 0,
    created_at: createdMs,
    sales_channel_ids: salesChannelIds,
    placeholder: anyPlaceholder,
    demo: Boolean(design.demo),
  }
}

export async function loadSourcesByTemplate(
  container: MedusaContainer,
  templateHandles?: string[]
): Promise<Map<string, SupplySourceCandidate[]>> {
  const podService = container.resolve<PodModuleService>(POD_MODULE)
  const sources = await podService.listAllSupplySourcesForTemplates(templateHandles)
  const byTemplate = new Map<string, SupplySourceCandidate[]>()
  for (const s of sources) {
    const list = byTemplate.get(s.template_handle) || []
    list.push(s)
    byTemplate.set(s.template_handle, list)
  }
  return byTemplate
}

export const PRODUCT_GRAPH_FIELDS = [
  "id",
  "handle",
  "title",
  "description",
  "status",
  "thumbnail",
  "images.url",
  "created_at",
  "sales_channels.id",
  "options.title",
  "options.values.value",
  "variants.id",
  "variants.metadata",
  "variants.options.value",
  "variants.options.option.title",
  "variants.prices.amount",
  "variants.prices.currency_code",
  "pod_template.id",
  "pod_template.handle",
  "pod_template.version",
  "pod_template.product_type",
  "pod_template.category_path",
  "pod_template.option_axes",
  "pod_template.personaliser_config",
  "pod_design.id",
  "pod_design.uid",
  "pod_design.title",
  "pod_design.pitch",
  "pod_design.status",
  "pod_design.demo",
  "pod_design.art_image_paths",
  "pod_design.overrides",
  "pod_design.tags",
]

async function buildEnrichedDocumentsForRows(
  container: MedusaContainer,
  rows: ProductGraphRow[],
  sourcesByTemplate: Map<string, SupplySourceCandidate[]>,
  now = new Date()
): Promise<{ docs: ProductSearchDocument[]; skippedIds: string[] }> {
  const baseDocs: ProductSearchDocument[] = []
  const skippedIds: string[] = []

  for (const row of rows) {
    const doc = buildSearchDocument(row, sourcesByTemplate)
    if (doc) {
      baseDocs.push(doc)
    } else {
      skippedIds.push(row.id)
    }
  }

  if (baseDocs.length === 0) {
    return { docs: [], skippedIds }
  }

  const productIds = baseDocs.map((d) => d.id)
  const [orders30dMap, carts7dMap, views30dMap, reviewsMap] = await Promise.all([
    loadPaidOrderLines30dByProduct(container, now),
    loadCarts7dByProduct(container, now),
    loadViews30dByProduct(container, now),
    loadReviewSummariesByProduct(container, productIds),
  ])

  const badgesConfig = loadBadgesConfig()
  const badgeInputs = baseDocs.map((doc) => ({
    id: doc.id,
    product_type: doc.product_type,
    demo: Boolean(doc.demo),
    orders_30d: orders30dMap.get(doc.id) ?? 0,
    carts_7d: carts7dMap.get(doc.id) ?? 0,
    published_at: doc.published_at ?? doc.created_at,
    occasion: doc.occasion,
  }))
  const badgesById = computeBadgesForCatalog(badgeInputs, badgesConfig, now)

  const enrichedDocs = baseDocs.map((doc) => {
    const reviewStats = reviewsMap.get(doc.id)
    const ratingCount = reviewStats?.count ?? 0
    const ratingAvg = ratingCount > 0 ? (reviewStats?.average ?? null) : null
    return {
      ...doc,
      badge: badgesById.get(doc.id) ?? null,
      orders_30d: orders30dMap.get(doc.id) ?? 0,
      carts_7d: carts7dMap.get(doc.id) ?? 0,
      views_30d: views30dMap.get(doc.id) ?? 0,
      rating_avg: ratingAvg,
      rating_count: ratingCount,
    }
  })

  return { docs: enrichedDocs, skippedIds }
}

/**
 * Computes the current badge for a single product on the product detail route
 * using the exact same backend rules and thresholds as the search index.
 */
export async function computeLiveBadgeForProduct(
  container: MedusaContainer,
  input: {
    id: string
    product_type: string
    demo?: boolean
    created_at?: string | Date | null
    occasion?: string[]
  },
  now = new Date()
): Promise<ProductBadge | null> {
  const badgesConfig = loadBadgesConfig()
  const parsedCreated = input.created_at ? new Date(input.created_at).getTime() : Number.NaN
  const publishedAt = Number.isFinite(parsedCreated) ? parsedCreated : 0

  if (input.demo) {
    return { kind: "sample", label: "Sample design" }
  }

  const [orders30dMap, carts7dMap] = await Promise.all([
    loadPaidOrderLines30dByProduct(container, now),
    loadCarts7dByProduct(container, now),
  ])

  // To evaluate top 10% within product_type, load product_type peers only if this product meets bestsellerMinOrders
  const selfOrders = orders30dMap.get(input.id) ?? 0
  let candidates = [
    {
      id: input.id,
      product_type: input.product_type,
      demo: Boolean(input.demo),
      orders_30d: selfOrders,
      carts_7d: carts7dMap.get(input.id) ?? 0,
      published_at: publishedAt,
      occasion: input.occasion ?? [],
    },
  ]

  if (selfOrders >= badgesConfig.bestsellerMinOrders) {
    try {
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
      const peerRows = await graphAllPaged<{
        id: string
        status?: string
        pod_template?: { product_type?: string } | null
      }>(query, "product", ["id", "status", "pod_template.product_type"])
      const peers = peerRows
        .filter(
          (p) =>
            p.status === "published" &&
            p.id !== input.id &&
            (p.pod_template?.product_type || "").toLowerCase() === input.product_type.toLowerCase()
        )
        .map((p) => ({
          id: p.id,
          product_type: input.product_type,
          demo: false,
          orders_30d: orders30dMap.get(p.id) ?? 0,
          carts_7d: 0,
          published_at: 0,
          occasion: [] as string[],
        }))
      candidates = [...candidates, ...peers]
    } catch {
      // Fallback to single candidate if peer query unavailable
    }
  }

  const badgeMap = computeBadgesForCatalog(candidates, badgesConfig, now)
  return badgeMap.get(input.id) ?? null
}

export async function syncProductsInSearch(
  container: MedusaContainer,
  productIds: string[]
): Promise<{ indexed: number; removed: number }> {
  const uniqueIds = [...new Set(productIds.filter(Boolean))]
  if (uniqueIds.length === 0) return { indexed: 0, removed: 0 }

  await ensureSearchIndexSettingsOnce()

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const rows = await graphByIdsBatched<ProductGraphRow>(
    query,
    "product",
    PRODUCT_GRAPH_FIELDS,
    "id",
    uniqueIds
  )

  const involvedTemplates = [
    ...new Set(rows.map((r) => r.pod_template?.handle).filter((h): h is string => Boolean(h))),
  ]
  const sourcesByTemplate =
    involvedTemplates.length > 0
      ? await loadSourcesByTemplate(container, involvedTemplates)
      : new Map<string, SupplySourceCandidate[]>()

  const foundIds = new Set(rows.map((r) => r.id))
  const toDelete: string[] = []

  for (const id of uniqueIds) {
    if (!foundIds.has(id)) {
      toDelete.push(id)
    }
  }

  const { docs: toUpsert, skippedIds } = await buildEnrichedDocumentsForRows(
    container,
    rows,
    sourcesByTemplate
  )
  toDelete.push(...skippedIds)

  if (toUpsert.length > 0) {
    await upsertSearchDocuments(toUpsert)
  }
  if (toDelete.length > 0) {
    await deleteSearchDocuments(toDelete)
  }
  return { indexed: toUpsert.length, removed: toDelete.length }
}

export async function reindexAllPublishedProducts(
  container: MedusaContainer
): Promise<{ indexed: number; skipped: number }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const rows = await graphAllPaged<ProductGraphRow>(query, "product", PRODUCT_GRAPH_FIELDS)
  const involvedTemplates = [
    ...new Set(rows.map((r) => r.pod_template?.handle).filter((h): h is string => Boolean(h))),
  ]
  const sourcesByTemplate =
    involvedTemplates.length > 0
      ? await loadSourcesByTemplate(container, involvedTemplates)
      : new Map<string, SupplySourceCandidate[]>()

  const { docs, skippedIds } = await buildEnrichedDocumentsForRows(
    container,
    rows,
    sourcesByTemplate
  )

  await rebuildAndSwapSearchIndex(docs, 1000)
  return { indexed: docs.length, skipped: skippedIds.length }
}

export async function reconcileSearchIndex(
  container: MedusaContainer
): Promise<{ missing: number; stale: number; orphaned: number }> {
  await ensureSearchIndexSettingsOnce()

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const rows = await graphAllPaged<ProductGraphRow>(query, "product", PRODUCT_GRAPH_FIELDS)
  const involvedTemplates = [
    ...new Set(rows.map((r) => r.pod_template?.handle).filter((h): h is string => Boolean(h))),
  ]
  const sourcesByTemplate =
    involvedTemplates.length > 0
      ? await loadSourcesByTemplate(container, involvedTemplates)
      : new Map<string, SupplySourceCandidate[]>()

  const { docs } = await buildEnrichedDocumentsForRows(container, rows, sourcesByTemplate)
  const expectedById = new Map<string, ProductSearchDocument>()
  for (const doc of docs) {
    expectedById.set(doc.id, doc)
  }

  const existingDocs = await listAllSearchDocuments(1000)
  const existingById = new Map<string, ProductSearchDocument>()
  for (const doc of existingDocs) {
    existingById.set(doc.id, doc)
  }

  const toUpsert: ProductSearchDocument[] = []
  const toDelete: string[] = []
  let missing = 0
  let stale = 0
  let orphaned = 0

  for (const [id, expectedDoc] of expectedById.entries()) {
    const existingDoc = existingById.get(id)
    if (!existingDoc) {
      missing += 1
      toUpsert.push(expectedDoc)
    } else if (stableStringify(existingDoc) !== stableStringify(expectedDoc)) {
      stale += 1
      toUpsert.push(expectedDoc)
    }
  }

  for (const id of existingById.keys()) {
    if (!expectedById.has(id)) {
      orphaned += 1
      toDelete.push(id)
    }
  }

  if (toUpsert.length > 0) {
    await upsertSearchDocuments(toUpsert)
  }
  if (toDelete.length > 0) {
    await deleteSearchDocuments(toDelete)
  }

  return { missing, stale, orphaned }
}
