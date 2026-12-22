import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  buildProductHandle,
  buildVariantKey,
  computeVariantPrice,
  expandTemplateVariants,
  loadCatalogFromDir,
} from "../../../../../lib/catalog-data"
import * as meili from "../../../../../lib/meilisearch"
import { buildSearchDocument, type ProductGraphRow } from "../../../../../lib/search-index"
import {
  selectSupplySourceFromList,
  type SupplySourceCandidate,
} from "../../../../../modules/pod/supply-selection"
import { buildSearchRequestFromQuery, GET, SearchInputError } from "../route"

function buildSeededSearchDocs(scId = "sc_default"): meili.ProductSearchDocument[] {
  const catalog = loadCatalogFromDir()
  const tplByHandle = new Map(catalog.templates.map((t) => [t.handle, t]))
  const sourcesByTemplate = new Map<string, SupplySourceCandidate[]>()
  for (const s of catalog.supplySources) {
    const arr = sourcesByTemplate.get(s.template_handle) || []
    arr.push(s)
    sourcesByTemplate.set(s.template_handle, arr)
  }

  const docs: meili.ProductSearchDocument[] = []
  for (const d of catalog.designs) {
    if (d.status !== "ready" || d.art_image_paths.length === 0) continue
    for (const tplHandle of d.templates) {
      const tpl = tplByHandle.get(tplHandle)
      if (!tpl) continue
      const combos = expandTemplateVariants(tpl.option_axes)
      const row: ProductGraphRow = {
        id: `prod_${d.uid}_${tpl.handle}`,
        handle: buildProductHandle(d.uid, tpl.handle),
        title: d.title,
        description: d.pitch,
        status: "published",
        thumbnail: d.art_image_paths[0] ? `/${d.art_image_paths[0]}` : null,
        created_at: new Date(1733150000000),
        sales_channels: [{ id: scId }],
        variants: combos.map((combo, idx) => {
          const { amount, compareAt } = computeVariantPrice(tpl, d, combo)
          return {
            id: `var_${idx}`,
            metadata: compareAt !== null ? { compare_at_price: compareAt } : null,
            options: Object.entries(combo).map(([title, value]) => ({
              value,
              option: { title },
            })),
            prices: [{ amount, currency_code: "usd" }],
          }
        }),
        pod_template: {
          id: `podtpl_${tpl.handle}`,
          handle: tpl.handle,
          product_type: tpl.product_type,
          category_path: tpl.category_path,
          option_axes: tpl.option_axes,
        },
        pod_design: {
          id: `poddes_${d.uid}`,
          uid: d.uid,
          title: d.title,
          pitch: d.pitch,
          status: d.status,
          tags: d.tags,
        },
      }
      const doc = buildSearchDocument(row, sourcesByTemplate)
      if (doc) docs.push(doc)
    }
  }
  return docs
}

function mockResponse() {
  const state: { statusCode: number; body: unknown } = { statusCode: 0, body: null }
  const res = {
    status(code: number) {
      state.statusCode = code
      return res
    },
    json(payload: unknown) {
      state.body = payload
      return res
    },
  } as unknown as MedusaResponse
  return { res, state }
}

function evalMeiliFilter(doc: meili.ProductSearchDocument, expr: string): boolean {
  const trimmed = expr.trim()
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    const inner = trimmed.slice(1, -1)
    return inner.split(" OR ").some((part) => evalMeiliFilter(doc, part))
  }
  const eqMatch = trimmed.match(/^([a-z_]+) = "(.+)"$/)
  if (eqMatch) {
    const [, field, val] = eqMatch
    const v = doc[field as keyof meili.ProductSearchDocument]
    return Array.isArray(v) ? (v as ReadonlyArray<unknown>).includes(val) : v === val
  }
  const gteMatch = trimmed.match(/^price_min >= ([0-9.]+)$/)
  if (gteMatch) return doc.price_min >= Number(gteMatch[1])
  const lteMatch = trimmed.match(/^price_min <= ([0-9.]+)$/)
  if (lteMatch) return doc.price_min <= Number(lteMatch[1])
  const gtMatch = trimmed.match(/^([a-z0-9_]+) > ([0-9.]+)$/)
  if (gtMatch) {
    const [, field, num] = gtMatch
    const val = Number(doc[field as keyof meili.ProductSearchDocument] ?? 0)
    return Number.isFinite(val) && val > Number(num)
  }
  return true
}

function runInMemoryMeili(
  docs: meili.ProductSearchDocument[],
  params: meili.MeiliSearchRequest
): meili.MeiliSearchResponse {
  let filtered = [...docs]
  if (params.q) {
    const needle = params.q.toLowerCase()
    filtered = filtered.filter(
      (d) =>
        d.title.toLowerCase().includes(needle) || d.pitch.toLowerCase().includes(needle)
    )
  }
  for (const f of params.filter || []) {
    filtered = filtered.filter((doc) => evalMeiliFilter(doc, f))
  }
  const facetDistribution: Record<string, Record<string, number>> = {}
  for (const facet of params.facets || []) {
    const counts: Record<string, number> = {}
    for (const doc of filtered) {
      const val = doc[facet as keyof meili.ProductSearchDocument]
      if (Array.isArray(val)) {
        for (const item of val) counts[String(item)] = (counts[String(item)] || 0) + 1
      } else if (typeof val === "string" && val) {
        counts[val] = (counts[val] || 0) + 1
      }
    }
    facetDistribution[facet] = counts
  }
  const limit = params.hitsPerPage ?? params.limit ?? 24
  const offset =
    params.page !== undefined && params.hitsPerPage !== undefined
      ? (params.page - 1) * params.hitsPerPage
      : params.offset ?? 0
  return {
    hits: limit === 0 ? [] : filtered.slice(offset, offset + limit),
    totalHits: filtered.length,
    facetDistribution,
  }
}

describe("GET /store/pod/search & search document builder", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("T02-9 & T02-31: excludes invalid price / unavailable products, builds colors & ship_from list from available variants only, and defaults missing created_at to 0", () => {
    const sources = new Map<string, SupplySourceCandidate[]>([
      [
        "tshirt",
        [
          {
            template_handle: "tshirt",
            variant_key: buildVariantKey({ Size: "S", Color: "Black" }),
            supplier_code: "sample-us",
            supplier_sku: "S1",
            cost_minor: 900,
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
          {
            template_handle: "tshirt",
            variant_key: buildVariantKey({ Size: "M", Color: "Navy" }),
            supplier_code: "merchize",
            supplier_sku: "S2",
            cost_minor: 850,
            currency: "USD",
            production_days_min: 3,
            production_days_max: 6,
            ship_from_country: "VN",
            destination_countries: ["US"],
            priority: 1,
            active: true,
            supplier_active: true,
            placeholder: false,
          },
          // Color=White has NO US source!
        ],
      ],
    ])

    const row: ProductGraphRow = {
      id: "prod_1",
      handle: "test-tshirt",
      title: "Test Tee",
      status: "published",
      created_at: null,
      sales_channels: [{ id: "sc_1" }],
      variants: [
        {
          id: "v1",
          options: [
            { value: "S", option: { title: "Size" } },
            { value: "Black", option: { title: "Color" } },
          ],
          prices: [{ amount: 24.95, currency_code: "usd" }],
        },
        {
          id: "v2",
          options: [
            { value: "M", option: { title: "Size" } },
            { value: "Navy", option: { title: "Color" } },
          ],
          prices: [{ amount: 26.95, currency_code: "usd" }],
        },
        {
          id: "v3",
          options: [
            { value: "L", option: { title: "Size" } },
            { value: "White", option: { title: "Color" } },
          ],
          prices: [{ amount: 24.95, currency_code: "usd" }],
        },
      ],
      pod_template: {
        id: "tpl_1",
        handle: "tshirt",
        product_type: "tshirt",
        category_path: "Apparel/T-Shirts",
      },
      pod_design: {
        id: "des_1",
        uid: "test",
        title: "Test Tee",
        pitch: "Soft cotton tee",
        status: "ready",
        tags: { recipient: ["dad"], occasion: ["birthday"], interest: [], style: ["minimalist"] },
      },
    }

    const doc = buildSearchDocument(row, sources)
    expect(doc).not.toBeNull()
    expect(doc!.colours).toEqual(["Black", "Navy"]) // White excluded because unavailable!
    expect(doc!.ship_from).toEqual(["US", "VN"])
    expect(doc!.production_days_min).toBe(2)
    expect(doc!.production_days_max).toBe(6)
    expect(doc!.placeholder).toBe(true)
    expect(doc!.created_at).toBe(0) // Missing created_at sorts as oldest (0)

    // Product with zero/missing price must not be indexed
    const zeroPriceRow: ProductGraphRow = {
      ...row,
      variants: [{ ...row.variants![0], prices: [{ amount: 0, currency_code: "usd" }] }],
    }
    expect(buildSearchDocument(zeroPriceRow, sources)).toBeNull()

    // Product with no available variant must not be indexed
    expect(buildSearchDocument(row, new Map())).toBeNull()
  })

  it("T02-25 & T02-30 & T02-31: builds disjunctive multi-search facet counts, sales channel filters, and id:asc tie-breaker", async () => {
    const docs = buildSeededSearchDocs("sc_default")
    expect(docs.length).toBeGreaterThanOrEqual(37)
    // Add a doc in another sales channel to verify channel scoping
    docs.push({
      ...docs[0],
      id: "prod_other_sc",
      handle: "other-sc-ornament",
      sales_channel_ids: ["sc_other"],
    })

    const spy = vi
      .spyOn(meili, "multiSearchProductsIndex")
      .mockImplementation(async (queries) => ({
        results: queries.map((q) => runInMemoryMeili(docs, q)),
      }))

    const r = mockResponse()
    await GET(
      {
        query: { type: "mug", recipient: "dad", sort: "price_asc" },
        publishable_key_context: { key: "pk_1", sales_channel_ids: ["sc_default"] },
      } as unknown as MedusaRequest,
      r.res
    )

    expect(r.state.statusCode).toBe(200)
    // 1 main query + 2 disjunctive facet queries + 3 sort-availability probes
    expect(spy).toHaveBeenCalledTimes(1)
    const sentQueries = spy.mock.calls[0][0]
    expect(sentQueries).toHaveLength(6)
    expect(sentQueries[0].sort).toEqual(["price_min:asc", "id:asc"])
    expect(sentQueries[0].filter).toContain('sales_channel_ids = "sc_default"')

    const body = r.state.body as {
      hits: meili.ProductSearchDocument[]
      total: number
      has_more: boolean
      total_is_exact: boolean
      placeholder: boolean
      facets: Record<string, Record<string, number>>
      available_sorts: string[]
    }
    expect(body.available_sorts).toEqual(
      expect.arrayContaining(["featured", "newest", "price_asc", "price_desc"])
    )
    expect(body.hits.every((h) => h.sales_channel_ids.includes("sc_default"))).toBe(true)
    expect(body.hits.every((h) => h.product_type === "mug" && h.recipient.includes("dad"))).toBe(
      true
    )
    expect(body.placeholder).toBe(false)
    expect(body.total_is_exact).toBe(true)
    // Disjunctive product_type facet includes OTHER product types that have recipient=dad (not just mug!)
    expect(Object.keys(body.facets.product_type).length).toBeGreaterThan(1)
    // Disjunctive recipient facet includes OTHER recipients on product_type=mug (not just dad!)
    expect(Object.keys(body.facets.recipient).length).toBeGreaterThan(1)
  })

  it("T02-26: caps page within maxTotalHits (5000) window and computes has_more and total_is_exact", async () => {
    const plan = buildSearchRequestFromQuery({ page: "9999", limit: "20" })
    expect(plan.page).toBe(250) // 5000 / 20
    expect(plan.request.offset).toBe(4980)

    vi.spyOn(meili, "multiSearchProductsIndex").mockResolvedValue({
      results: [
        {
          hits: Array.from({ length: 20 }, (_, i) => ({
            id: `p_${i}`,
            handle: `h_${i}`,
            title: `T ${i}`,
            pitch: "P",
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
            sales_channel_ids: ["sc_default"],
            placeholder: false,
          })),
          totalHits: 5000,
          facetDistribution: {},
        },
      ],
    })

    const r = mockResponse()
    await GET(
      {
        query: { page: "1", limit: "20" },
        publishable_key_context: { key: "pk_1", sales_channel_ids: ["sc_default"] },
      } as unknown as MedusaRequest,
      r.res
    )
    expect(r.state.statusCode).toBe(200)
    expect(r.state.body).toMatchObject({
      total: 5000,
      has_more: true,
      total_is_exact: false,
    })
  })

  it("T02-27: rejects malformed inputs with 400 (q>200, >20 values, >60 chars, unknown facet, under-) and returns 503 with no detail on outage", async () => {
    // q > 200
    expect(() => buildSearchRequestFromQuery({ q: "a".repeat(201) })).toThrow(SearchInputError)
    // >20 facet values
    expect(() =>
      buildSearchRequestFromQuery({
        recipient: Array.from({ length: 21 }, (_, i) => `v${i}`).join(","),
      })
    ).toThrow(SearchInputError)
    // facet value > 60 chars
    expect(() => buildSearchRequestFromQuery({ recipient: "x".repeat(61) })).toThrow(
      SearchInputError
    )
    // unknown facet value
    const badFacet = mockResponse()
    await GET({ query: { recipient: "not-a-valid-recipient" } } as unknown as MedusaRequest, badFacet.res)
    expect(badFacet.state.statusCode).toBe(400)

    // price=under- with no number -> 400
    const badPrice = mockResponse()
    await GET({ query: { price: "under-" } } as unknown as MedusaRequest, badPrice.res)
    expect(badPrice.state.statusCode).toBe(400)

    // Search outage -> 503 with NO detail field
    vi.spyOn(meili, "multiSearchProductsIndex").mockRejectedValue(
      new Error("ECONNREFUSED secret internal host 127.0.0.1:57700")
    )
    const outage = mockResponse()
    await GET(
      {
        query: { q: "mug" },
        publishable_key_context: { key: "pk_1", sales_channel_ids: ["sc_default"] },
      } as unknown as MedusaRequest,
      outage.res
    )
    expect(outage.state.statusCode).toBe(503)
    expect(outage.state.body).toEqual({ error: "Search service unavailable" })
    expect((outage.state.body as Record<string, unknown>).detail).toBeUndefined()
  })

  it("T02-30: returns empty results immediately when publishable key has zero linked sales channels", async () => {
    const spy = vi.spyOn(meili, "multiSearchProductsIndex")
    const r = mockResponse()
    await GET(
      {
        query: { q: "" },
        publishable_key_context: { key: "pk_empty", sales_channel_ids: [] },
      } as unknown as MedusaRequest,
      r.res
    )
    expect(r.state.statusCode).toBe(200)
    expect(spy).not.toHaveBeenCalled()
    expect(r.state.body).toMatchObject({ hits: [], total: 0, has_more: false })
  })
})
