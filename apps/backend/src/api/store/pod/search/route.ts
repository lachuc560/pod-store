import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { MedusaRequest, MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http"
import {
  type CategoriesData,
  resolveRepoDataDir,
  type SupplierData,
  type TemplateData,
} from "../../../../lib/catalog-data"
import { computeDeliveryEstimate, type DeliveryEstimate } from "../../../../lib/delivery-estimate"
import {
  MAX_TOTAL_HITS,
  type MeiliSearchRequest,
  multiSearchProductsIndex,
  type ProductSearchDocument,
} from "../../../../lib/meilisearch"

const SEARCH_FACETS = [
  "product_type",
  "category_path",
  "recipient",
  "occasion",
  "interest",
  "style",
  "colours",
  "ship_from",
] as const

const MAX_QUERY_LENGTH = 200
const MAX_FACET_VALUES = 20
const MAX_FACET_VALUE_LENGTH = 60

export class SearchInputError extends Error {
  readonly status = 400
  constructor(message: string) {
    super(message)
    this.name = "SearchInputError"
  }
}

export interface KnownFacetValues {
  product_type: Set<string>
  category_path: Set<string>
  recipient: Set<string>
  occasion: Set<string>
  interest: Set<string>
  style: Set<string>
  colours: Set<string>
  ship_from: Set<string>
}

let cachedKnownFacets: { dataDir: string; values: KnownFacetValues } | null = null

export function resetKnownFacetsCache(): void {
  cachedKnownFacets = null
}

export function getKnownFacetValues(dataDir = resolveRepoDataDir()): KnownFacetValues {
  if (cachedKnownFacets && cachedKnownFacets.dataDir === dataDir) {
    return cachedKnownFacets.values
  }

  const facets = JSON.parse(readFileSync(join(dataDir, "facets.json"), "utf8")) as {
    recipient: string[]
    occasion: string[]
    interest: string[]
    style: string[]
  }
  const categories = JSON.parse(
    readFileSync(join(dataDir, "categories.json"), "utf8")
  ) as CategoriesData
  const site = JSON.parse(readFileSync(join(dataDir, "site.json"), "utf8")) as {
    countries?: string[]
  }
  const suppliers = JSON.parse(
    readFileSync(join(dataDir, "suppliers/suppliers.json"), "utf8")
  ) as SupplierData[]

  const productTypes = new Set<string>()
  const categoryPaths = new Set<string>()
  for (const group of categories.groups) {
    for (const t of group.types) {
      productTypes.add(t.type)
      categoryPaths.add(`${group.name}/${t.name}`)
    }
  }

  const colours = new Set<string>()
  const tplDir = join(dataDir, "templates")
  for (const file of readdirSync(tplDir).filter((f) => f.endsWith(".json"))) {
    const tpl = JSON.parse(readFileSync(join(tplDir, file), "utf8")) as TemplateData
    for (const axis of tpl.option_axes || []) {
      const lower = axis.name.toLowerCase()
      if (lower === "colour" || lower === "color") {
        for (const val of axis.values || []) colours.add(val)
      }
    }
  }

  const shipFrom = new Set<string>()
  for (const c of site.countries || []) shipFrom.add(c)
  for (const s of suppliers) {
    for (const c of s.ship_from_countries || []) shipFrom.add(c)
  }

  const values: KnownFacetValues = {
    product_type: productTypes,
    category_path: categoryPaths,
    recipient: new Set(facets.recipient || []),
    occasion: new Set(facets.occasion || []),
    interest: new Set(facets.interest || []),
    style: new Set(facets.style || []),
    colours,
    ship_from: shipFrom,
  }

  cachedKnownFacets = { dataDir, values }
  return values
}

function readParam(val: unknown): string {
  if (Array.isArray(val)) return String(val[0] ?? "").trim()
  if (typeof val === "string") return val.trim()
  return ""
}

function readListParam(val: unknown): string[] {
  const raw = Array.isArray(val) ? val.map(String) : typeof val === "string" ? [val] : []
  const items: string[] = []
  for (const part of raw) {
    for (const token of part.split(",")) {
      const trimmed = token.trim()
      if (trimmed) items.push(trimmed)
    }
  }
  return [...new Set(items)]
}

function escapeMeiliValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

function buildOrFilter(field: string, values: string[]): string | null {
  if (values.length === 0) return null
  if (values.length === 1) {
    return `${field} = "${escapeMeiliValue(values[0])}"`
  }
  const parts = values.map((v) => `${field} = "${escapeMeiliValue(v)}"`)
  return `(${parts.join(" OR ")})`
}

function parseNonNegativeNumber(raw: string): number | null {
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return null
  const num = Number(raw)
  return Number.isFinite(num) && num >= 0 ? num : null
}

function buildPriceFilters(priceParam: string): string[] {
  if (!priceParam) return []
  const normalized = priceParam.trim().toLowerCase()

  if (normalized.startsWith("under-")) {
    const rest = normalized.slice("under-".length)
    const max = parseNonNegativeNumber(rest)
    if (max === null) {
      throw new SearchInputError(`Invalid price filter "${priceParam}"`)
    }
    return [`price_min <= ${max}`]
  }

  if (normalized.endsWith("+")) {
    const rest = normalized.slice(0, -1)
    const min = parseNonNegativeNumber(rest)
    if (min === null) {
      throw new SearchInputError(`Invalid price filter "${priceParam}"`)
    }
    return [`price_min >= ${min}`]
  }

  const dashIdx = normalized.indexOf("-")
  if (dashIdx !== -1) {
    const minRaw = normalized.slice(0, dashIdx).trim()
    const maxRaw = normalized.slice(dashIdx + 1).trim()
    if (!minRaw && !maxRaw) {
      throw new SearchInputError(`Invalid price filter "${priceParam}"`)
    }
    const filters: string[] = []
    let minVal: number | null = null
    let maxVal: number | null = null
    if (minRaw !== "") {
      minVal = parseNonNegativeNumber(minRaw)
      if (minVal === null) {
        throw new SearchInputError(`Invalid price filter "${priceParam}"`)
      }
      filters.push(`price_min >= ${minVal}`)
    }
    if (maxRaw !== "") {
      maxVal = parseNonNegativeNumber(maxRaw)
      if (maxVal === null) {
        throw new SearchInputError(`Invalid price filter "${priceParam}"`)
      }
      filters.push(`price_min <= ${maxVal}`)
    }
    if (minVal !== null && maxVal !== null && minVal > maxVal) {
      throw new SearchInputError(`Invalid price range "${priceParam}": min exceeds max`)
    }
    return filters
  }

  const exactMax = parseNonNegativeNumber(normalized)
  if (exactMax === null) {
    throw new SearchInputError(`Invalid price filter "${priceParam}"`)
  }
  return [`price_min <= ${exactMax}`]
}

function buildSort(sortParam: string, q: string): string[] | undefined {
  const normalized = sortParam.toLowerCase()
  switch (normalized) {
    case "":
    case "featured":
      return q ? undefined : ["id:asc"]
    case "price_asc":
    case "price-asc":
    case "price:asc":
      return ["price_min:asc", "id:asc"]
    case "price_desc":
    case "price-desc":
    case "price:desc":
      return ["price_min:desc", "id:asc"]
    case "newest":
    case "created_desc":
    case "created_at:desc":
      return ["created_at:desc", "id:asc"]
    case "oldest":
    case "created_asc":
    case "created_at:asc":
      return ["created_at:asc", "id:asc"]
    case "best_selling":
    case "best-selling":
      return ["orders_30d:desc", "id:asc"]
    case "top_discount":
    case "top-discount":
      return ["discount_pct:desc", "id:asc"]
    case "most_viewed":
    case "most-viewed":
      return ["views_30d:desc", "id:asc"]
    default:
      throw new SearchInputError(`Unknown sort value "${sortParam}"`)
  }
}

export interface BuiltSearchPlan {
  request: MeiliSearchRequest
  facetQueries: Array<{ facetField: string; request: MeiliSearchRequest }>
  sortAvailabilityQueries: Array<{ sortKey: "best_selling" | "top_discount" | "most_viewed"; request: MeiliSearchRequest }>
  page: number
  limit: number
  selectedFacets: Record<string, string[]>
}

export function buildSearchRequestFromQuery(
  query: Record<string, unknown>,
  options: { salesChannelIds?: string[]; dataDir?: string; includeDemo?: boolean } = {}
): BuiltSearchPlan {
  const knownFacets = getKnownFacetValues(options.dataDir)

  const q = readParam(query.q)
  if (q.length > MAX_QUERY_LENGTH) {
    throw new SearchInputError(`Search query q must be at most ${MAX_QUERY_LENGTH} characters`)
  }

  const rawFacetGroups: Array<[string, keyof KnownFacetValues, string[]]> = [
    ["type", "product_type", readListParam(query.type)],
    ["category", "category_path", readListParam(query.category)],
    ["recipient", "recipient", readListParam(query.recipient)],
    ["occasion", "occasion", readListParam(query.occasion)],
    ["interest", "interest", readListParam(query.interest)],
    ["style", "style", readListParam(query.style)],
    [
      "colour",
      "colours",
      [...new Set([...readListParam(query.colour), ...readListParam(query.color)])],
    ],
    ["ship_from", "ship_from", readListParam(query.ship_from)],
  ]

  const selectedFacets: Record<string, string[]> = {}
  const facetFilterExprs = new Map<string, string>()

  for (const [paramKey, fieldName, values] of rawFacetGroups) {
    if (values.length === 0) continue
    if (values.length > MAX_FACET_VALUES) {
      throw new SearchInputError(
        `Facet "${paramKey}" accepts at most ${MAX_FACET_VALUES} values`
      )
    }
    const allowedSet = knownFacets[fieldName]
    for (const val of values) {
      if (val.length > MAX_FACET_VALUE_LENGTH) {
        throw new SearchInputError(
          `Facet "${paramKey}" value exceeds ${MAX_FACET_VALUE_LENGTH} characters`
        )
      }
      if (!allowedSet.has(val)) {
        throw new SearchInputError(`Unknown value "${val}" for facet "${paramKey}"`)
      }
    }
    selectedFacets[fieldName] = values
    const expr = buildOrFilter(fieldName, values)
    if (expr) {
      facetFilterExprs.set(fieldName, expr)
    }
  }

  const baseFilters: string[] = []
  if (options.salesChannelIds && options.salesChannelIds.length > 0) {
    const scExpr = buildOrFilter("sales_channel_ids", options.salesChannelIds)
    if (scExpr) baseFilters.push(scExpr)
  }
  const allowDemo =
    options.includeDemo !== undefined
      ? options.includeDemo
      : process.env.DEMO_CATALOG === "1"
  if (!allowDemo) {
    baseFilters.push("demo = false")
  }

  const priceFilters = buildPriceFilters(readParam(query.price))
  baseFilters.push(...priceFilters)

  const requestedIds = readListParam(query.ids)
  if (requestedIds.length > 0) {
    if (requestedIds.length > MAX_FACET_VALUES) {
      throw new SearchInputError(`ids accepts at most ${MAX_FACET_VALUES} values`)
    }
    for (const id of requestedIds) {
      if (!/^[a-zA-Z0-9_-]{4,80}$/.test(id)) {
        throw new SearchInputError(`Invalid product id "${id}"`)
      }
    }
    const idExpr = buildOrFilter("id", requestedIds)
    if (idExpr) baseFilters.push(idExpr)
  }

  const pageRaw = readParam(query.page)
  let requestedPage = 1
  if (pageRaw !== "") {
    if (!/^\d+$/.test(pageRaw)) {
      throw new SearchInputError(`Invalid page "${pageRaw}"`)
    }
    requestedPage = Number.parseInt(pageRaw, 10)
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) {
      throw new SearchInputError(`Invalid page "${pageRaw}"`)
    }
  }

  const limitRaw = readParam(query.limit)
  let limit = 24
  if (limitRaw !== "") {
    if (!/^\d+$/.test(limitRaw)) {
      throw new SearchInputError(`Invalid limit "${limitRaw}"`)
    }
    const parsedLimit = Number.parseInt(limitRaw, 10)
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
      throw new SearchInputError(`Invalid limit "${limitRaw}"`)
    }
    limit = Math.min(parsedLimit, 100)
  }

  // Cap page so offset never exceeds MAX_TOTAL_HITS window
  const maxPage = Math.max(1, Math.ceil(MAX_TOTAL_HITS / limit))
  const page = Math.min(requestedPage, maxPage)
  const offset = (page - 1) * limit

  const sort = buildSort(readParam(query.sort), q)

  const allFilters: string[] = [...baseFilters]
  for (const [, expr] of facetFilterExprs.entries()) {
    allFilters.push(expr)
  }

  const mainRequest: MeiliSearchRequest = {
    q,
    filter: allFilters,
    facets: [...SEARCH_FACETS],
    sort,
    limit,
    offset,
    hitsPerPage: limit,
    page,
  }

  // Disjunctive facet queries: for each facet with selected values, re-query ignoring its own filter
  const facetQueries: Array<{ facetField: string; request: MeiliSearchRequest }> = []
  for (const [facetField] of facetFilterExprs.entries()) {
    const otherFilters: string[] = [...baseFilters]
    for (const [otherField, expr] of facetFilterExprs.entries()) {
      if (otherField !== facetField) {
        otherFilters.push(expr)
      }
    }
    facetQueries.push({
      facetField,
      request: {
        q,
        filter: otherFilters,
        facets: [facetField],
        limit: 0,
        offset: 0,
      },
    })
  }

  const sortAvailabilityQueries: BuiltSearchPlan["sortAvailabilityQueries"] = [
    {
      sortKey: "best_selling",
      request: {
        q,
        filter: [...allFilters, "orders_30d > 0"],
        limit: 0,
        offset: 0,
      },
    },
    {
      sortKey: "top_discount",
      request: {
        q,
        filter: [...allFilters, "discount_pct > 0"],
        limit: 0,
        offset: 0,
      },
    },
    {
      sortKey: "most_viewed",
      request: {
        q,
        filter: [...allFilters, "views_30d > 0"],
        limit: 0,
        offset: 0,
      },
    },
  ]

  return {
    page,
    limit,
    request: mainRequest,
    facetQueries,
    sortAvailabilityQueries,
    selectedFacets,
  }
}

function resolveSearchCountry(query: Record<string, unknown>): string {
  const raw = readParam(query.country).toUpperCase()
  return /^[A-Z]{2}$/.test(raw) ? raw : "US"
}

export interface SearchHitDeliverySummary {
  country: string
  ship_from: string
  arrival_dates: { start: string; end: string }
  next_holiday: {
    name: string
    holiday_date: string
    order_by_date: string
    can_make_it: boolean
  } | null
}

export function attachHitDeliveryEstimate(
  hit: ProductSearchDocument,
  destinationCountry: string
): ProductSearchDocument & { delivery_estimate: SearchHitDeliverySummary | null } {
  const prodMin = hit.production_days_min
  const prodMax = hit.production_days_max
  const shipFromList = Array.isArray(hit.ship_from) ? hit.ship_from : []

  if (
    typeof prodMin !== "number" ||
    typeof prodMax !== "number" ||
    !Number.isInteger(prodMin) ||
    !Number.isInteger(prodMax) ||
    prodMin < 1 ||
    prodMax < prodMin ||
    shipFromList.length === 0
  ) {
    return { ...hit, delivery_estimate: null }
  }

  // Prefer domestic ship_from when available for the requested destination country
  const orderedOrigins = [
    ...shipFromList.filter((c) => c.toUpperCase() === destinationCountry),
    ...shipFromList.filter((c) => c.toUpperCase() !== destinationCountry),
  ]

  let estimate: DeliveryEstimate | null = null
  for (const origin of orderedOrigins) {
    try {
      const candidate = computeDeliveryEstimate({
        shipFrom: origin,
        destinationCountry,
        productionDaysMin: prodMin,
        productionDaysMax: prodMax,
        sourcePlaceholder: Boolean(hit.placeholder),
      })
      if (candidate) {
        estimate = candidate
        break
      }
    } catch {
      // Ignore unconfigured or invalid route; never invent a date
    }
  }

  if (!estimate) {
    return { ...hit, delivery_estimate: null }
  }

  return {
    ...hit,
    delivery_estimate: {
      country: estimate.country,
      ship_from: estimate.ship_from,
      arrival_dates: estimate.arrival_dates,
      next_holiday: estimate.next_holiday
        ? {
            name: estimate.next_holiday.name,
            holiday_date: estimate.next_holiday.holiday_date,
            order_by_date: estimate.next_holiday.order_by_date,
            can_make_it: estimate.next_holiday.can_make_it,
          }
        : null,
    },
  }
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const storeReq = req as MedusaStoreRequest
  const salesChannelIds = storeReq.publishable_key_context?.sales_channel_ids
  const query = (req.query || {}) as Record<string, unknown>
  const destinationCountry = resolveSearchCountry(query)

  let plan: BuiltSearchPlan
  try {
    plan = buildSearchRequestFromQuery(query, { salesChannelIds })
  } catch (err) {
    if (err instanceof SearchInputError) {
      res.status(400).json({ error: err.message })
      return
    }
    res.status(400).json({ error: "Invalid search query parameters" })
    return
  }

  // Item 30: If publishable key has no linked sales channels, return empty set immediately
  if (salesChannelIds && salesChannelIds.length === 0) {
    res.status(200).json({
      hits: [],
      total: 0,
      page: plan.page,
      limit: plan.limit,
      has_more: false,
      total_is_exact: true,
      placeholder: false,
      facets: {},
      available_sorts: ["featured", "newest", "price_asc", "price_desc"],
    })
    return
  }

  try {
    const queries: MeiliSearchRequest[] = [
      plan.request,
      ...plan.facetQueries.map((fq) => fq.request),
      ...plan.sortAvailabilityQueries.map((sq) => sq.request),
    ]
    const multiResult = await multiSearchProductsIndex(queries)
    const mainResult = multiResult.results[0] || { hits: [], facetDistribution: {} }

    const total =
      typeof mainResult.totalHits === "number"
        ? mainResult.totalHits
        : typeof mainResult.estimatedTotalHits === "number"
          ? mainResult.estimatedTotalHits
          : mainResult.hits.length

    const mergedFacets: Record<string, Record<string, number>> = {
      ...(mainResult.facetDistribution || {}),
    }

    for (let i = 0; i < plan.facetQueries.length; i += 1) {
      const fq = plan.facetQueries[i]
      const disjResult = multiResult.results[i + 1]
      if (disjResult?.facetDistribution && disjResult.facetDistribution[fq.facetField]) {
        mergedFacets[fq.facetField] = disjResult.facetDistribution[fq.facetField]
      }
    }

    const availableSorts: string[] = ["featured", "newest", "price_asc", "price_desc"]
    const sortBaseOffset = 1 + plan.facetQueries.length
    for (let i = 0; i < plan.sortAvailabilityQueries.length; i += 1) {
      const sq = plan.sortAvailabilityQueries[i]
      const probeResult = multiResult.results[sortBaseOffset + i]
      const probeCount =
        typeof probeResult?.totalHits === "number"
          ? probeResult.totalHits
          : typeof probeResult?.estimatedTotalHits === "number"
            ? probeResult.estimatedTotalHits
            : 0
      if (probeCount > 0) {
        availableSorts.push(sq.sortKey)
      }
    }

    const offset = (plan.page - 1) * plan.limit
    const rawHits = mainResult.hits || []
    const hits = rawHits.map((hit) => attachHitDeliveryEstimate(hit, destinationCountry))
    const totalIsExact = total < MAX_TOTAL_HITS
    const hasMore = offset + hits.length < total
    const hasPlaceholder = hits.some((h) => Boolean(h.placeholder))

    res.status(200).json({
      hits,
      total,
      page: plan.page,
      limit: plan.limit,
      has_more: hasMore,
      total_is_exact: totalIsExact,
      placeholder: hasPlaceholder,
      facets: mergedFacets,
      available_sorts: availableSorts,
    })
  } catch {
    // Item 27: Never leak upstream Meilisearch error details in 503 response
    res.status(503).json({
      error: "Search service unavailable",
    })
  }
}
