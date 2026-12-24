import type { ColourSwatch, ProductBadge } from "./product-badges"

export const POD_PRODUCTS_INDEX = "pod_products"
export const SEARCH_SETTINGS_VERSION = 5
export const MAX_TOTAL_HITS = 5000
export const READ_TIMEOUT_MS = 5_000
export const INDEXING_TIMEOUT_MS = 30_000

export interface ProductSearchDocument {
  id: string
  handle: string
  title: string
  pitch: string
  product_type: string
  category_path: string
  recipient: string[]
  occasion: string[]
  interest: string[]
  style: string[]
  colours: string[]
  price_min: number
  compare_at_price: number | null
  ship_from: string[]
  production_days_min: number | null
  production_days_max: number | null
  thumbnail: string | null
  hover_image?: string | null
  is_personalised?: boolean
  accepts_photo?: boolean
  colour_swatches?: ColourSwatch[]
  option_hint?: string | null
  badge?: ProductBadge | null
  published_at?: number
  orders_30d?: number
  carts_7d?: number
  views_30d?: number
  discount_pct?: number
  rating_avg?: number | null
  rating_count?: number
  created_at: number
  sales_channel_ids: string[]
  placeholder: boolean
  demo?: boolean
}

export interface MeiliSearchRequest {
  q?: string
  filter?: string[]
  facets?: string[]
  sort?: string[]
  limit?: number
  offset?: number
  hitsPerPage?: number
  page?: number
}

export interface MeiliSearchResponse {
  hits: ProductSearchDocument[]
  estimatedTotalHits?: number
  totalHits?: number
  totalPages?: number
  hitsPerPage?: number
  page?: number
  facetDistribution?: Record<string, Record<string, number>>
  limit?: number
  offset?: number
}

export interface MeiliMultiSearchResponse {
  results: MeiliSearchResponse[]
}

interface MeiliTaskRef {
  taskUid: number
}

interface MeiliTaskStatus {
  uid: number
  status: "enqueued" | "processing" | "succeeded" | "failed" | "canceled"
  error?: { message?: string; code?: string }
}

interface MeiliIndexStats {
  numberOfDocuments: number
  isIndexing: boolean
}

interface MeiliIndexSettings {
  searchableAttributes?: string[]
  filterableAttributes?: string[]
  sortableAttributes?: string[]
  pagination?: {
    maxTotalHits?: number
  }
}

export const EXPECTED_INDEX_SETTINGS: Required<MeiliIndexSettings> = {
  searchableAttributes: [
    "title",
    "pitch",
    "product_type",
    "category_path",
    "recipient",
    "occasion",
    "interest",
    "style",
    "colours",
  ],
  filterableAttributes: [
    "id",
    "product_type",
    "category_path",
    "recipient",
    "occasion",
    "interest",
    "style",
    "colours",
    "price_min",
    "orders_30d",
    "discount_pct",
    "views_30d",
    "ship_from",
    "sales_channel_ids",
    "placeholder",
    "demo",
  ],
  sortableAttributes: [
    "price_min",
    "created_at",
    "orders_30d",
    "discount_pct",
    "views_30d",
    "id",
  ],
  pagination: {
    maxTotalHits: MAX_TOTAL_HITS,
  },
}

let verifiedSettingsVersion: number | null = null

export function resetSearchSettingsVersionCache(): void {
  verifiedSettingsVersion = null
}

export type MeiliKeyRole = "index" | "search"

export function getMeiliConfig(
  role: MeiliKeyRole = "index",
  env: Record<string, string | undefined> = process.env
): { host: string; apiKey: string } {
  const host = (env.MEILI_HOST || "http://127.0.0.1:57700").replace(/\/+$/, "")
  const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production"

  if (role === "search") {
    const searchKey = env.MEILI_SEARCH_KEY?.trim()
    if (searchKey) {
      return { host, apiKey: searchKey }
    }
    if (isProd) {
      throw new Error("MEILI_SEARCH_KEY environment variable is required in production")
    }
    const fallback = env.MEILI_MASTER_KEY?.trim()
    if (!fallback) {
      throw new Error("MEILI_MASTER_KEY environment variable is required")
    }
    return { host, apiKey: fallback }
  }

  const indexKey = env.MEILI_INDEX_KEY?.trim() || env.MEILI_MASTER_KEY?.trim()
  if (!indexKey) {
    throw new Error("MEILI_MASTER_KEY environment variable is required")
  }
  return { host, apiKey: indexKey }
}

async function meiliFetch<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = READ_TIMEOUT_MS,
  role: MeiliKeyRole = "index"
): Promise<T> {
  const { host, apiKey } = getMeiliConfig(role)
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
    ...(init.headers as Record<string, string> | undefined),
  }
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs)
  const res = await fetch(`${host}${path}`, { ...init, headers, signal })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`Meilisearch ${init.method || "GET"} ${path} failed (${res.status}): ${body}`)
  }
  return (await res.json()) as T
}

export async function checkMeilisearchHealth(
  timeoutMs = 3_000,
  env: Record<string, string | undefined> = process.env
): Promise<{ ok: boolean; status?: string; error?: string }> {
  const host = (env.MEILI_HOST || "http://127.0.0.1:57700").replace(/\/+$/, "")
  try {
    const res = await fetch(`${host}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` }
    }
    const data = (await res.json()) as { status?: string }
    return { ok: data.status === "available", status: data.status }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "unreachable" }
  }
}

export async function waitForMeiliTask(
  taskUid: number,
  timeoutMs = INDEXING_TIMEOUT_MS
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const task = await meiliFetch<MeiliTaskStatus>(`/tasks/${taskUid}`, {}, READ_TIMEOUT_MS)
    if (task.status === "succeeded") {
      return
    }
    if (task.status === "failed" || task.status === "canceled") {
      throw new Error(
        `Meilisearch task ${taskUid} ${task.status}: ${task.error?.message || "unknown error"}`
      )
    }
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error(`Meilisearch task ${taskUid} timed out after ${timeoutMs}ms`)
}

function sameStringList(a: unknown, b: string[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false
  for (let i = 0; i < b.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function sameStringSet(a: unknown, b: string[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false
  const sortedA = [...a].map(String).sort()
  const sortedB = [...b].sort()
  for (let i = 0; i < sortedB.length; i += 1) {
    if (sortedA[i] !== sortedB[i]) return false
  }
  return true
}

function settingsMatchExpected(current: MeiliIndexSettings): boolean {
  return (
    sameStringList(current.searchableAttributes, EXPECTED_INDEX_SETTINGS.searchableAttributes) &&
    sameStringSet(current.filterableAttributes, EXPECTED_INDEX_SETTINGS.filterableAttributes) &&
    sameStringSet(current.sortableAttributes, EXPECTED_INDEX_SETTINGS.sortableAttributes) &&
    current.pagination?.maxTotalHits === EXPECTED_INDEX_SETTINGS.pagination.maxTotalHits
  )
}

async function applySettingsToIndex(indexUid: string): Promise<void> {
  const settingsTask = await meiliFetch<MeiliTaskRef>(
    `/indexes/${indexUid}/settings`,
    {
      method: "PATCH",
      body: JSON.stringify(EXPECTED_INDEX_SETTINGS),
    },
    INDEXING_TIMEOUT_MS
  )
  await waitForMeiliTask(settingsTask.taskUid, INDEXING_TIMEOUT_MS)
}

export async function ensureSearchIndexSettingsOnce(): Promise<{ applied: boolean }> {
  if (verifiedSettingsVersion === SEARCH_SETTINGS_VERSION) {
    return { applied: false }
  }

  const { host, apiKey } = getMeiliConfig()
  const check = await fetch(`${host}/indexes/${POD_PRODUCTS_INDEX}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  })

  if (check.status === 404) {
    const created = await meiliFetch<MeiliTaskRef>(
      "/indexes",
      {
        method: "POST",
        body: JSON.stringify({ uid: POD_PRODUCTS_INDEX, primaryKey: "id" }),
      },
      INDEXING_TIMEOUT_MS
    )
    await waitForMeiliTask(created.taskUid, INDEXING_TIMEOUT_MS)
    await applySettingsToIndex(POD_PRODUCTS_INDEX)
    verifiedSettingsVersion = SEARCH_SETTINGS_VERSION
    return { applied: true }
  }

  if (!check.ok) {
    const body = await check.text().catch(() => "")
    throw new Error(`Meilisearch index check failed (${check.status}): ${body}`)
  }

  const currentSettings = await meiliFetch<MeiliIndexSettings>(
    `/indexes/${POD_PRODUCTS_INDEX}/settings`,
    {},
    READ_TIMEOUT_MS
  )
  if (!settingsMatchExpected(currentSettings)) {
    await applySettingsToIndex(POD_PRODUCTS_INDEX)
    verifiedSettingsVersion = SEARCH_SETTINGS_VERSION
    return { applied: true }
  }

  verifiedSettingsVersion = SEARCH_SETTINGS_VERSION
  return { applied: false }
}

export async function upsertSearchDocuments(
  docs: ProductSearchDocument[],
  indexUid = POD_PRODUCTS_INDEX
): Promise<void> {
  if (docs.length === 0) return
  for (let i = 0; i < docs.length; i += 1000) {
    const batch = docs.slice(i, i + 1000)
    const task = await meiliFetch<MeiliTaskRef>(
      `/indexes/${indexUid}/documents`,
      {
        method: "POST",
        body: JSON.stringify(batch),
      },
      INDEXING_TIMEOUT_MS
    )
    await waitForMeiliTask(task.taskUid, INDEXING_TIMEOUT_MS)
  }
}

export async function deleteSearchDocuments(
  ids: string[],
  indexUid = POD_PRODUCTS_INDEX
): Promise<void> {
  if (ids.length === 0) return
  for (let i = 0; i < ids.length; i += 1000) {
    const batch = ids.slice(i, i + 1000)
    const task = await meiliFetch<MeiliTaskRef>(
      `/indexes/${indexUid}/documents/delete-batch`,
      {
        method: "POST",
        body: JSON.stringify(batch),
      },
      INDEXING_TIMEOUT_MS
    )
    await waitForMeiliTask(task.taskUid, INDEXING_TIMEOUT_MS)
  }
}

/**
 * Rebuild-then-swap reindex: creates a temporary index, applies settings,
 * fills documents in batches of 1,000, verifies document count, then swaps
 * atomically with the live index. Any failure leaves the live index untouched.
 */
export async function rebuildAndSwapSearchIndex(
  docs: ProductSearchDocument[],
  batchSize = 1000
): Promise<{ tempIndexUid: string; documentCount: number }> {
  const tempIndexUid = `${POD_PRODUCTS_INDEX}_build_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 8)}`
  let tempCreated = false

  try {
    const createTask = await meiliFetch<MeiliTaskRef>(
      "/indexes",
      {
        method: "POST",
        body: JSON.stringify({ uid: tempIndexUid, primaryKey: "id" }),
      },
      INDEXING_TIMEOUT_MS
    )
    await waitForMeiliTask(createTask.taskUid, INDEXING_TIMEOUT_MS)
    tempCreated = true

    await applySettingsToIndex(tempIndexUid)

    for (let i = 0; i < docs.length; i += batchSize) {
      const batch = docs.slice(i, i + batchSize)
      const addTask = await meiliFetch<MeiliTaskRef>(
        `/indexes/${tempIndexUid}/documents`,
        {
          method: "POST",
          body: JSON.stringify(batch),
        },
        INDEXING_TIMEOUT_MS
      )
      await waitForMeiliTask(addTask.taskUid, INDEXING_TIMEOUT_MS)
    }

    const stats = await meiliFetch<MeiliIndexStats>(
      `/indexes/${tempIndexUid}/stats`,
      {},
      READ_TIMEOUT_MS
    )
    if (stats.numberOfDocuments !== docs.length) {
      throw new Error(
        `Rebuild index ${tempIndexUid} count mismatch: expected ${docs.length}, got ${stats.numberOfDocuments}`
      )
    }

    // Ensure live index exists before swap
    const { host, apiKey } = getMeiliConfig()
    const liveCheck = await fetch(`${host}/indexes/${POD_PRODUCTS_INDEX}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    if (liveCheck.status === 404) {
      const createLive = await meiliFetch<MeiliTaskRef>(
        "/indexes",
        {
          method: "POST",
          body: JSON.stringify({ uid: POD_PRODUCTS_INDEX, primaryKey: "id" }),
        },
        INDEXING_TIMEOUT_MS
      )
      await waitForMeiliTask(createLive.taskUid, INDEXING_TIMEOUT_MS)
    } else if (!liveCheck.ok) {
      const body = await liveCheck.text().catch(() => "")
      throw new Error(`Meilisearch live index check failed (${liveCheck.status}): ${body}`)
    }

    const swapTask = await meiliFetch<MeiliTaskRef>(
      "/swap-indexes",
      {
        method: "POST",
        body: JSON.stringify([{ indexes: [POD_PRODUCTS_INDEX, tempIndexUid] }]),
      },
      INDEXING_TIMEOUT_MS
    )
    await waitForMeiliTask(swapTask.taskUid, INDEXING_TIMEOUT_MS)
    verifiedSettingsVersion = SEARCH_SETTINGS_VERSION

    // Remove the previous index (now named tempIndexUid)
    const delTask = await meiliFetch<MeiliTaskRef>(
      `/indexes/${tempIndexUid}`,
      { method: "DELETE" },
      INDEXING_TIMEOUT_MS
    )
    await waitForMeiliTask(delTask.taskUid, INDEXING_TIMEOUT_MS)
    tempCreated = false

    return { tempIndexUid, documentCount: stats.numberOfDocuments }
  } catch (err) {
    if (tempCreated) {
      try {
        const delTask = await meiliFetch<MeiliTaskRef>(
          `/indexes/${tempIndexUid}`,
          { method: "DELETE" },
          INDEXING_TIMEOUT_MS
        )
        await waitForMeiliTask(delTask.taskUid, INDEXING_TIMEOUT_MS)
      } catch {
        // Best-effort cleanup of failed temp index
      }
    }
    throw err
  }
}

export async function listAllSearchDocuments(
  batchSize = 1000
): Promise<ProductSearchDocument[]> {
  const out: ProductSearchDocument[] = []
  let offset = 0
  while (true) {
    const page = await meiliFetch<{ results?: ProductSearchDocument[] }>(
      `/indexes/${POD_PRODUCTS_INDEX}/documents?limit=${batchSize}&offset=${offset}`,
      {},
      READ_TIMEOUT_MS
    )
    const batch = Array.isArray(page.results) ? page.results : []
    out.push(...batch)
    if (batch.length < batchSize) break
    offset += batchSize
  }
  return out
}

export async function searchProductsIndex(
  params: MeiliSearchRequest
): Promise<MeiliSearchResponse> {
  return meiliFetch<MeiliSearchResponse>(
    `/indexes/${POD_PRODUCTS_INDEX}/search`,
    {
      method: "POST",
      body: JSON.stringify({
        q: params.q ?? "",
        filter: params.filter && params.filter.length > 0 ? params.filter : undefined,
        facets: params.facets,
        sort: params.sort && params.sort.length > 0 ? params.sort : undefined,
        ...(params.hitsPerPage !== undefined && params.page !== undefined
          ? { hitsPerPage: params.hitsPerPage, page: params.page }
          : { limit: params.limit ?? 24, offset: params.offset ?? 0 }),
      }),
    },
    READ_TIMEOUT_MS,
    "search"
  )
}

export async function multiSearchProductsIndex(
  queries: MeiliSearchRequest[]
): Promise<MeiliMultiSearchResponse> {
  return meiliFetch<MeiliMultiSearchResponse>(
    "/multi-search",
    {
      method: "POST",
      body: JSON.stringify({
        queries: queries.map((params) => ({
          indexUid: POD_PRODUCTS_INDEX,
          q: params.q ?? "",
          filter: params.filter && params.filter.length > 0 ? params.filter : undefined,
          facets: params.facets,
          sort: params.sort && params.sort.length > 0 ? params.sort : undefined,
          ...(params.hitsPerPage !== undefined && params.page !== undefined
            ? { hitsPerPage: params.hitsPerPage, page: params.page }
            : { limit: params.limit ?? 24, offset: params.offset ?? 0 }),
        })),
      }),
    },
    READ_TIMEOUT_MS,
    "search"
  )
}
