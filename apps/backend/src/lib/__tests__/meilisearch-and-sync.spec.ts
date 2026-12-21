import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { POD_MODULE } from "../../modules/pod"
import type { SupplySourceCandidate } from "../../modules/pod/supply-selection"
import productSearchSyncHandler from "../../subscribers/product-search-sync"
import {
  ensureSearchIndexSettingsOnce,
  EXPECTED_INDEX_SETTINGS,
  getMeiliConfig,
  POD_PRODUCTS_INDEX,
  type ProductSearchDocument,
  rebuildAndSwapSearchIndex,
  resetSearchSettingsVersionCache,
  searchProductsIndex,
} from "../meilisearch"
import {
  buildSearchDocument,
  type ProductGraphRow,
  reconcileSearchIndex,
  syncProductsInSearch,
} from "../search-index"

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("Meilisearch client, sync, reconcile, and subscriber (T02-20..24, 28, 29)", () => {
  const originalKey = process.env.MEILI_MASTER_KEY
  const originalHost = process.env.MEILI_HOST

  beforeEach(() => {
    process.env.MEILI_MASTER_KEY = "test_meili_key_only_for_unit"
    process.env.MEILI_HOST = "http://127.0.0.1:57700"
    resetSearchSettingsVersionCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalKey === undefined) delete process.env.MEILI_MASTER_KEY
    else process.env.MEILI_MASTER_KEY = originalKey
    if (originalHost === undefined) delete process.env.MEILI_HOST
    else process.env.MEILI_HOST = originalHost
    resetSearchSettingsVersionCache()
  })

  it("T02-29: fails fast with clear error when MEILI_MASTER_KEY is missing", () => {
    delete process.env.MEILI_MASTER_KEY
    expect(() => getMeiliConfig()).toThrow(/MEILI_MASTER_KEY environment variable is required/)
  })

  it("T02-28: attaches AbortSignal timeout to read and indexing Meilisearch requests", async () => {
    const signals: Array<AbortSignal | null | undefined> = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      signals.push(init?.signal)
      return jsonResp({ hits: [], totalHits: 0 })
    })

    await searchProductsIndex({ q: "mug" })
    expect(signals).toHaveLength(1)
    expect(signals[0]).toBeInstanceOf(AbortSignal)
  })

  it("T02-20: applies settings only when settings differ and skips PATCH on subsequent syncs", async () => {
    const calls: Array<{ method: string; url: string }> = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method || "GET"
      calls.push({ method, url })
      if (url.endsWith(`/indexes/${POD_PRODUCTS_INDEX}`) && method === "GET") {
        return jsonResp({ uid: POD_PRODUCTS_INDEX })
      }
      if (url.endsWith(`/indexes/${POD_PRODUCTS_INDEX}/settings`) && method === "GET") {
        return jsonResp(EXPECTED_INDEX_SETTINGS)
      }
      return jsonResp({ status: "succeeded" })
    })

    const first = await ensureSearchIndexSettingsOnce()
    expect(first.applied).toBe(false)
    expect(calls.some((c) => c.method === "PATCH")).toBe(false)

    // Second call uses in-memory version cache (zero HTTP calls)
    const beforeSecond = calls.length
    const second = await ensureSearchIndexSettingsOnce()
    expect(second.applied).toBe(false)
    expect(calls.length).toBe(beforeSecond)
  })

  it("T02-21: rebuildAndSwapSearchIndex fills temp index in batches of 1000, checks count, swaps, and leaves live index untouched on failure", async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = []
    let taskCounter = 1
    const sampleDocs: ProductSearchDocument[] = Array.from({ length: 1200 }, (_, i) => ({
      id: `prod_${i}`,
      handle: `h-${i}`,
      title: `Prod ${i}`,
      pitch: "Pitch",
      product_type: "mug",
      category_path: "Personalized gifts/Mugs",
      recipient: [],
      occasion: [],
      interest: [],
      style: [],
      colours: [],
      price_min: 19.95,
      compare_at_price: null,
      ship_from: ["US"],
      production_days_min: 2,
      production_days_max: 4,
      thumbnail: null,
      created_at: 0,
      sales_channel_ids: ["sc_1"],
      placeholder: false,
    }))

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      const method = init?.method || "GET"
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path: url.pathname, body })

      if (url.pathname.startsWith("/tasks/")) {
        return jsonResp({ uid: 1, status: "succeeded" })
      }
      if (url.pathname.endsWith("/stats")) {
        return jsonResp({ numberOfDocuments: sampleDocs.length, isIndexing: false })
      }
      if (url.pathname === `/indexes/${POD_PRODUCTS_INDEX}` && method === "GET") {
        return jsonResp({ uid: POD_PRODUCTS_INDEX })
      }
      return jsonResp({ taskUid: taskCounter++ })
    })

    const res = await rebuildAndSwapSearchIndex(sampleDocs, 1000)
    expect(res.documentCount).toBe(1200)

    const docPosts = calls.filter(
      (c) => c.method === "POST" && c.path.includes("_build_") && c.path.endsWith("/documents")
    )
    expect(docPosts).toHaveLength(2) // 1000 + 200
    expect((docPosts[0].body as unknown[]).length).toBe(1000)
    expect((docPosts[1].body as unknown[]).length).toBe(200)
    expect(calls.some((c) => c.method === "POST" && c.path === "/swap-indexes")).toBe(true)
    // Live index was NEVER cleared with DELETE /documents
    expect(
      calls.some((c) => c.method === "DELETE" && c.path === `/indexes/${POD_PRODUCTS_INDEX}/documents`)
    ).toBe(false)

    // Failure during count check must abort BEFORE swap and clean up temp index
    calls.length = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      const method = init?.method || "GET"
      calls.push({ method, path: url.pathname })
      if (url.pathname.startsWith("/tasks/")) return jsonResp({ uid: 1, status: "succeeded" })
      if (url.pathname.endsWith("/stats")) return jsonResp({ numberOfDocuments: 1, isIndexing: false })
      return jsonResp({ taskUid: taskCounter++ })
    })

    await expect(rebuildAndSwapSearchIndex(sampleDocs.slice(0, 5), 1000)).rejects.toThrow(
      /count mismatch/
    )
    expect(calls.some((c) => c.path === "/swap-indexes")).toBe(false)
    expect(calls.some((c) => c.method === "DELETE" && c.path.includes("_build_"))).toBe(true)
  })

  it("T02-22: changing design tags or supplier row changes the built search document", () => {
    const baseSource: SupplySourceCandidate = {
      template_handle: "mug",
      variant_key: "Size=11 oz",
      supplier_code: "sample-us",
      supplier_sku: "S1",
      cost_minor: 600,
      currency: "USD",
      production_days_min: 2,
      production_days_max: 4,
      ship_from_country: "US",
      destination_countries: ["US"],
      priority: 1,
      active: true,
      supplier_active: true,
      placeholder: true,
    }
    const baseRow: ProductGraphRow = {
      id: "prod_mug_1",
      handle: "garden-mug",
      title: "Garden Mug",
      status: "published",
      created_at: new Date("2026-01-01T00:00:00Z"),
      sales_channels: [{ id: "sc_1" }],
      variants: [
        {
          id: "v1",
          options: [{ value: "11 oz", option: { title: "Size" } }],
          prices: [{ amount: 19.95, currency_code: "usd" }],
        },
      ],
      pod_template: {
        id: "tpl_mug",
        handle: "mug",
        product_type: "mug",
        category_path: "Personalized gifts/Mugs",
      },
      pod_design: {
        id: "des_garden",
        uid: "garden",
        title: "Garden Mug",
        pitch: "Pitch",
        status: "ready",
        tags: { recipient: ["mom"], occasion: ["mothers"], interest: ["gardeners"], style: ["botanical"] },
      },
    }

    const docBefore = buildSearchDocument(baseRow, new Map([["mug", [baseSource]]]))!
    // Change design tags
    const tagRow: ProductGraphRow = {
      ...baseRow,
      pod_design: {
        ...baseRow.pod_design!,
        tags: { ...baseRow.pod_design!.tags, occasion: ["mothers", "birthday"] },
      },
    }
    const docAfterTags = buildSearchDocument(tagRow, new Map([["mug", [baseSource]]]))!
    expect(docAfterTags.occasion).toEqual(["mothers", "birthday"])
    expect(docAfterTags.occasion).not.toEqual(docBefore.occasion)

    // Change supplier row (ship_from US -> VN, production 2-4 -> 3-6, placeholder false)
    const updatedSource: SupplySourceCandidate = {
      ...baseSource,
      ship_from_country: "VN",
      production_days_min: 3,
      production_days_max: 6,
      placeholder: false,
    }
    const docAfterSupplier = buildSearchDocument(baseRow, new Map([["mug", [updatedSource]]]))!
    expect(docAfterSupplier.ship_from).toEqual(["VN"])
    expect(docAfterSupplier.production_days_max).toBe(6)
    expect(docAfterSupplier.placeholder).toBe(false)
  })

  it("T02-24: syncProductsInSearch loads supply sources ONLY for the templates involved", async () => {
    const requestedTemplates: Array<string[] | undefined> = []

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname === `/indexes/${POD_PRODUCTS_INDEX}` && (init?.method || "GET") === "GET") {
        return jsonResp({ uid: POD_PRODUCTS_INDEX })
      }
      if (url.pathname.endsWith("/settings")) return jsonResp(EXPECTED_INDEX_SETTINGS)
      if (url.pathname.startsWith("/tasks/")) return jsonResp({ uid: 1, status: "succeeded" })
      return jsonResp({ taskUid: 1 })
    })

    const container = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph() {
              return {
                data: [
                  {
                    id: "prod_1",
                    handle: "garden-mug",
                    title: "Garden Mug",
                    status: "published",
                    created_at: new Date("2026-01-01T00:00:00Z"),
                    sales_channels: [{ id: "sc_1" }],
                    variants: [
                      {
                        id: "v1",
                        options: [{ value: "11 oz", option: { title: "Size" } }],
                        prices: [{ amount: 19.95, currency_code: "usd" }],
                      },
                    ],
                    pod_template: {
                      id: "tpl_mug",
                      handle: "mug",
                      product_type: "mug",
                      category_path: "Personalized gifts/Mugs",
                    },
                    pod_design: {
                      id: "des_1",
                      uid: "garden",
                      title: "Garden Mug",
                      pitch: "Pitch",
                      status: "ready",
                      tags: { recipient: ["mom"], occasion: [], interest: [], style: [] },
                    },
                  },
                ],
              }
            },
          }
        }
        if (key === POD_MODULE) {
          return {
            async listAllSupplySourcesForTemplates(handles?: string[]) {
              requestedTemplates.push(handles)
              return [
                {
                  template_handle: "mug",
                  variant_key: "Size=11 oz",
                  supplier_code: "sample-us",
                  supplier_sku: "M11",
                  cost_minor: 600,
                  currency: "USD",
                  production_days_min: 2,
                  production_days_max: 4,
                  ship_from_country: "US",
                  destination_countries: ["US"],
                  priority: 1,
                  active: true,
                  supplier_active: true,
                  placeholder: true,
                },
              ]
            },
          }
        }
        throw new Error(`Unexpected resolve ${key}`)
      },
    } as unknown as MedusaContainer

    const res = await syncProductsInSearch(container, ["prod_1"])
    expect(res).toEqual({ indexed: 1, removed: 0 })
    expect(requestedTemplates).toEqual([["mug"]])
  })

  it("T02-23: reconcileSearchIndex repairs missing, stale, and orphaned docs, and subscriber rethrows errors", async () => {
    const upserted: ProductSearchDocument[] = []
    const deleted: string[] = []

    const existingInMeili: ProductSearchDocument[] = [
      // Stale doc (title outdated)
      {
        id: "prod_stale",
        handle: "stale-mug",
        title: "OLD TITLE",
        pitch: "Pitch",
        product_type: "mug",
        category_path: "Personalized gifts/Mugs",
        recipient: [],
        occasion: [],
        interest: [],
        style: [],
        colours: [],
        price_min: 19.95,
        compare_at_price: null,
        ship_from: ["US"],
        production_days_min: 2,
        production_days_max: 4,
        thumbnail: null,
        created_at: 0,
        sales_channel_ids: ["sc_1"],
        placeholder: false,
      },
      // Orphaned doc (not in DB)
      {
        id: "prod_orphan",
        handle: "orphan-mug",
        title: "Orphan",
        pitch: "Pitch",
        product_type: "mug",
        category_path: "Personalized gifts/Mugs",
        recipient: [],
        occasion: [],
        interest: [],
        style: [],
        colours: [],
        price_min: 19.95,
        compare_at_price: null,
        ship_from: ["US"],
        production_days_min: 2,
        production_days_max: 4,
        thumbnail: null,
        created_at: 0,
        sales_channel_ids: ["sc_1"],
        placeholder: false,
      },
    ]

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      const method = init?.method || "GET"
      if (url.pathname === `/indexes/${POD_PRODUCTS_INDEX}` && method === "GET") {
        return jsonResp({ uid: POD_PRODUCTS_INDEX })
      }
      if (url.pathname.endsWith("/settings")) return jsonResp(EXPECTED_INDEX_SETTINGS)
      if (url.pathname.endsWith("/documents") && method === "GET") {
        return jsonResp({ results: existingInMeili })
      }
      if (url.pathname.endsWith("/documents") && method === "POST") {
        upserted.push(...(JSON.parse(String(init?.body)) as ProductSearchDocument[]))
        return jsonResp({ taskUid: 1 })
      }
      if (url.pathname.endsWith("/documents/delete-batch") && method === "POST") {
        deleted.push(...(JSON.parse(String(init?.body)) as string[]))
        return jsonResp({ taskUid: 2 })
      }
      return jsonResp({ uid: 1, status: "succeeded" })
    })

    const makeRow = (id: string, handle: string, title: string): ProductGraphRow => ({
      id,
      handle,
      title,
      status: "published",
      created_at: null,
      sales_channels: [{ id: "sc_1" }],
      variants: [
        {
          id: `v_${id}`,
          options: [{ value: "11 oz", option: { title: "Size" } }],
          prices: [{ amount: 19.95, currency_code: "usd" }],
        },
      ],
      pod_template: {
        id: "tpl_mug",
        handle: "mug",
        product_type: "mug",
        category_path: "Personalized gifts/Mugs",
      },
      pod_design: {
        id: `des_${id}`,
        uid: handle,
        title,
        pitch: "Pitch",
        status: "ready",
        tags: { recipient: [], occasion: [], interest: [], style: [] },
      },
    })

    const container = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph() {
              return {
                data: [
                  makeRow("prod_stale", "stale-mug", "NEW TITLE"),
                  makeRow("prod_missing", "missing-mug", "Missing Mug"),
                ],
              }
            },
          }
        }
        if (key === POD_MODULE) {
          return {
            async listAllSupplySourcesForTemplates() {
              return [
                {
                  template_handle: "mug",
                  variant_key: "Size=11 oz",
                  supplier_code: "sample-us",
                  supplier_sku: "M11",
                  cost_minor: 600,
                  currency: "USD",
                  production_days_min: 2,
                  production_days_max: 4,
                  ship_from_country: "US",
                  destination_countries: ["US"],
                  priority: 1,
                  active: true,
                  supplier_active: true,
                  placeholder: false,
                },
              ]
            },
          }
        }
        throw new Error(`Unexpected resolve ${key}`)
      },
    } as unknown as MedusaContainer

    const counts = await reconcileSearchIndex(container)
    expect(counts).toEqual({ missing: 1, stale: 1, orphaned: 1 })
    expect(upserted.map((d) => d.id).sort()).toEqual(["prod_missing", "prod_stale"])
    expect(deleted).toEqual(["prod_orphan"])

    // Subscriber must rethrow failures so event bus retries (not swallowed!)
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Meilisearch down"))
    const failingContainer = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.LOGGER) {
          return { info: vi.fn(), error: vi.fn() }
        }
        throw new Error(`Unexpected resolve ${key}`)
      },
    } as unknown as MedusaContainer

    await expect(
      productSearchSyncHandler({
        event: { name: "product.deleted", data: { id: "prod_1" } },
        container: failingContainer,
        pluginOptions: {},
      } as never)
    ).rejects.toThrow("Meilisearch down")
  })
})
