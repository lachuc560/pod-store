import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { describe, expect, it } from "vitest"
import {
  buildProductHandle,
  computeVariantPrice,
  expandTemplateVariants,
  loadCatalogFromDir,
} from "../../../../../../lib/catalog-data"
import { POD_MODULE } from "../../../../../../modules/pod"
import type { SupplySourceCandidate } from "../../../../../../modules/pod/supply-selection"
import { GET } from "../route"

function createSeededProductScope(options: {
  customSources?: SupplySourceCandidate[]
  mutateProduct?: (handle: string, prod: Record<string, unknown>) => void
  salesChannelId?: string
} = {}) {
  const catalog = loadCatalogFromDir()
  const tplByHandle = new Map(catalog.templates.map((t) => [t.handle, t]))
  const designByUid = new Map(catalog.designs.map((d) => [d.uid, d]))
  const scId = options.salesChannelId ?? "sc_default"

  const productsByHandle = new Map<string, Record<string, unknown>>()
  const productsByDesignId = new Map<string, Array<Record<string, unknown>>>()

  for (const d of catalog.designs) {
    const designId = `poddes_${d.uid}`
    const isPublishable = d.status === "ready" && d.art_image_paths.length > 0
    for (const tplHandle of d.templates) {
      const tpl = tplByHandle.get(tplHandle)
      if (!tpl) continue
      const handle = buildProductHandle(d.uid, tpl.handle)
      const combos = expandTemplateVariants(tpl.option_axes)
      const prodObj: Record<string, unknown> = {
        id: `prod_${handle}`,
        handle,
        title: d.title,
        description: d.pitch,
        status: isPublishable ? "published" : "draft",
        thumbnail: d.art_image_paths[0] ? `/${d.art_image_paths[0]}` : null,
        sales_channels: [{ id: scId }],
        images: d.art_image_paths.map((p, idx) => ({ id: `img_${idx}`, url: `/${p}` })),
        categories: [{ id: `cat_${tpl.product_type}`, name: tpl.name, handle: tpl.product_type }],
        options: tpl.option_axes.map((a, idx) => ({
          id: `opt_${idx}`,
          title: a.name,
          values: a.values.map((value) => ({ value })),
        })),
        variants: combos.map((combo, idx) => {
          const { amount, compareAt } = computeVariantPrice(tpl, d, combo)
          return {
            id: `var_${idx}`,
            title: Object.values(combo).join(" / "),
            sku: `SKU-${idx}`,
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
          ...tpl,
        },
        pod_design: {
          id: designId,
          ...d,
        },
      }
      options.mutateProduct?.(handle, prodObj)
      productsByHandle.set(handle, prodObj)
      const list = productsByDesignId.get(designId) || []
      list.push(prodObj)
      productsByDesignId.set(designId, list)
    }
  }

  // Add published & draft & wrong-channel siblings for "wreath"
  const wreathDesign = designByUid.get("wreath")!
  const signTpl = tplByHandle.get("sign")!
  productsByDesignId.get("poddes_wreath")!.push(
    {
      id: "prod_wreath-sign",
      handle: "wreath-sign",
      title: wreathDesign.title,
      status: "published",
      thumbnail: "/img/ornament-wreath.jpg",
      sales_channels: [{ id: scId }],
      pod_template: { id: "podtpl_sign", ...signTpl },
      variants: [{ prices: [{ amount: 32.95, currency_code: "usd" }] }],
    },
    {
      id: "prod_wreath-unlinked",
      handle: "wreath-unlinked",
      title: wreathDesign.title,
      status: "published",
      thumbnail: "/img/ornament-wreath.jpg",
      sales_channels: [{ id: scId }],
      pod_template: null,
      variants: [{ prices: [{ amount: 19.95, currency_code: "usd" }] }],
    },
    {
      id: "prod_wreath-other-sc",
      handle: "wreath-other-sc",
      title: wreathDesign.title,
      status: "published",
      thumbnail: "/img/ornament-wreath.jpg",
      sales_channels: [{ id: "sc_other" }],
      pod_template: { id: "podtpl_sign", ...signTpl },
      variants: [{ prices: [{ amount: 32.95, currency_code: "usd" }] }],
    }
  )

  const query = {
    async graph(args: { entity: string; filters?: Record<string, string> }) {
      if (args.entity === "product" && args.filters?.handle) {
        const hit = productsByHandle.get(args.filters.handle)
        return { data: hit ? [hit] : [] }
      }
      if (args.entity === "pod_design" && args.filters?.id) {
        return {
          data: [
            {
              id: args.filters.id,
              products: productsByDesignId.get(args.filters.id) || [],
            },
          ],
        }
      }
      return { data: [] }
    },
  }

  const allSources: SupplySourceCandidate[] =
    options.customSources ??
    catalog.supplySources.map((s) => ({
      ...s,
    }))

  const podService = {
    async listAllSupplySourcesForTemplates(handles?: string[]) {
      if (!handles) return allSources
      const set = new Set(handles)
      return allSources.filter((s) => set.has(s.template_handle))
    },
  }

  return {
    resolve(key: string) {
      if (key === ContainerRegistrationKeys.QUERY) return query
      if (key === POD_MODULE) return podService
      throw new Error(`Unexpected resolve key: ${key}`)
    },
  }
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

describe("GET /store/pod/products/:handle", () => {
  it("T02-7 & T02-10: returns per-variant available, ship_from, production days, placeholder flag, and filtered siblings", async () => {
    const scope = createSeededProductScope()
    const { res, state } = mockResponse()

    await GET(
      {
        params: { handle: "wreath-ornament" },
        query: {},
        publishable_key_context: { key: "pk_test", sales_channel_ids: ["sc_default"] },
        scope,
      } as unknown as MedusaRequest,
      res
    )

    expect(state.statusCode).toBe(200)
    const body = state.body as {
      product: {
        handle: string
        variants: Array<{
          available: boolean
          price: number
          compare_at_price?: number
          ship_from: string | null
          production_days_min: number | null
          production_days_max: number | null
          placeholder: boolean
        }>
      }
      shipping: {
        country: string
        ship_from: string[]
        production_days_min: number
        production_days_max: number
        placeholder: boolean
      }
      placeholder: boolean
      siblings: Array<{ handle: string; product_type: string; price_min: number }>
    }

    expect(body.product.handle).toBe("wreath-ornament")
    expect(body.product.variants[0]).toMatchObject({
      available: true,
      price: 14.95,
      ship_from: "US",
      production_days_min: 1,
      production_days_max: 3,
      placeholder: false,
    })
    // No "was" price: this shop has never charged a higher one.
    expect(body.product.variants[0].compare_at_price).toBeUndefined()
    expect(body.placeholder).toBe(false)
    expect(body.shipping).toEqual({
      country: "US",
      ship_from: ["US"],
      production_days_min: 1,
      production_days_max: 3,
      placeholder: false,
    })
    // Unlinked sibling and wrong-sales-channel sibling must be filtered out
    expect(body.siblings).toHaveLength(1)
    expect(body.siblings[0].handle).toBe("wreath-sign")
  })

  it("T02-7: marks unavailable variant as available:false with null shipping and never borrows from another variant", async () => {
    // Only Size=3 in has a US source; Size=4 in has NO source
    const only3InSource: SupplySourceCandidate[] = [
      {
        template_handle: "ornament",
        variant_key: "Size=3 in",
        supplier_code: "sample-us",
        supplier_sku: "SUS-ORN-3",
        cost_minor: 500,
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
    const scope = createSeededProductScope({ customSources: only3InSource })
    const { res, state } = mockResponse()

    await GET(
      {
        params: { handle: "wreath-ornament" },
        query: { country: "US" },
        publishable_key_context: { key: "pk_test", sales_channel_ids: ["sc_default"] },
        scope,
      } as unknown as MedusaRequest,
      res
    )

    expect(state.statusCode).toBe(200)
    const body = state.body as {
      product: {
        variants: Array<{
          options: Record<string, string>
          available: boolean
          ship_from: string | null
          production_days_min: number | null
          production_days_max: number | null
        }>
      }
      placeholder: boolean
    }
    const v3 = body.product.variants.find((v) => v.options.Size === "3 in")!
    const v4 = body.product.variants.find((v) => v.options.Size === "4 in")!
    expect(v3.available).toBe(true)
    expect(v3.ship_from).toBe("US")
    expect(v4.available).toBe(false)
    expect(v4.ship_from).toBeNull()
    expect(v4.production_days_min).toBeNull()
    expect(v4.production_days_max).toBeNull()
    expect(body.placeholder).toBe(false)
  })

  it("T02-8: returns 404 when linked design is not ready or pod_template link is missing", async () => {
    const scopeDraftDesign = createSeededProductScope({
      mutateProduct(handle, prod) {
        if (handle === "wreath-ornament") {
          prod.pod_design = { ...(prod.pod_design as Record<string, unknown>), status: "draft" }
        }
      },
    })
    const r1 = mockResponse()
    await GET(
      {
        params: { handle: "wreath-ornament" },
        query: {},
        publishable_key_context: { key: "pk_test", sales_channel_ids: ["sc_default"] },
        scope: scopeDraftDesign,
      } as unknown as MedusaRequest,
      r1.res
    )
    expect(r1.state.statusCode).toBe(404)

    const scopeMissingTpl = createSeededProductScope({
      mutateProduct(handle, prod) {
        if (handle === "wreath-ornament") {
          prod.pod_template = null
        }
      },
    })
    const r2 = mockResponse()
    await GET(
      {
        params: { handle: "wreath-ornament" },
        query: {},
        publishable_key_context: { key: "pk_test", sales_channel_ids: ["sc_default"] },
        scope: scopeMissingTpl,
      } as unknown as MedusaRequest,
      r2.res
    )
    expect(r2.state.statusCode).toBe(404)
  })

  it("T02-18: resolves design overrides.byTemplate.<handle> on top of shared overrides", async () => {
    const scope = createSeededProductScope({
      mutateProduct(handle, prod) {
        if (handle === "wreath-ornament") {
          const des = prod.pod_design as Record<string, unknown>
          des.overrides = {
            ...(des.overrides as Record<string, unknown>),
            title: "Shared Title",
            byTemplate: {
              ornament: {
                title: "Ornament Specific Title",
              },
            },
          }
        }
      },
    })
    const { res, state } = mockResponse()
    await GET(
      {
        params: { handle: "wreath-ornament" },
        query: {},
        publishable_key_context: { key: "pk_test", sales_channel_ids: ["sc_default"] },
        scope,
      } as unknown as MedusaRequest,
      res
    )
    expect(state.statusCode).toBe(200)
    const body = state.body as { template: { personaliser_config: { title: string } } }
    expect(body.template.personaliser_config.title).toBe("Ornament Specific Title")
  })

  it("T02-30: returns 404 when product is outside the publishable key sales channels", async () => {
    const scope = createSeededProductScope({ salesChannelId: "sc_store_a" })
    const { res, state } = mockResponse()

    await GET(
      {
        params: { handle: "wreath-ornament" },
        query: {},
        publishable_key_context: { key: "pk_b", sales_channel_ids: ["sc_store_b"] },
        scope,
      } as unknown as MedusaRequest,
      res
    )
    expect(state.statusCode).toBe(404)
  })

  it("gates express_stripe and Stripe card label behind STRIPE_WALLETS_ENABLED=1 while keeping PayPal express enabled", async () => {
    const keys = [
      "STRIPE_API_KEY",
      "STRIPE_PUBLISHABLE_KEY",
      "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
      "STRIPE_WALLETS_ENABLED",
      "PAYPAL_CLIENT_ID",
      "PAYPAL_CLIENT_SECRET",
    ] as const
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]))

    try {
      process.env.STRIPE_API_KEY = "sk_test_fixture"
      process.env.STRIPE_PUBLISHABLE_KEY = "pk_test_fixture"
      process.env.PAYPAL_CLIENT_ID = "paypal_fixture_client"
      process.env.PAYPAL_CLIENT_SECRET = "paypal_fixture_secret"
      delete process.env.STRIPE_WALLETS_ENABLED

      const run = async () => {
        const scope = createSeededProductScope()
        const { res, state } = mockResponse()
        await GET(
          {
            params: { handle: "wreath-ornament" },
            query: {},
            publishable_key_context: { key: "pk_test", sales_channel_ids: ["sc_default"] },
            scope,
          } as unknown as MedusaRequest,
          res
        )
        expect(state.statusCode).toBe(200)
        return state.body as {
          payment_options: {
            express_stripe: boolean
            express_paypal: boolean
            enabled_methods: Array<{ code: string; label: string }>
          }
        }
      }

      const unsetBody = await run()
      expect(unsetBody.payment_options.express_stripe).toBe(false)
      expect(unsetBody.payment_options.express_paypal).toBe(true)
      expect(
        unsetBody.payment_options.enabled_methods.find((m) => m.code === "stripe")?.label
      ).toBe("Credit or Debit Card")

      process.env.STRIPE_WALLETS_ENABLED = "0"
      const zeroBody = await run()
      expect(zeroBody.payment_options.express_stripe).toBe(false)
      expect(zeroBody.payment_options.express_paypal).toBe(true)
      expect(
        zeroBody.payment_options.enabled_methods.find((m) => m.code === "stripe")?.label
      ).toBe("Credit or Debit Card")

      process.env.STRIPE_WALLETS_ENABLED = "1"
      const enabledBody = await run()
      expect(enabledBody.payment_options.express_stripe).toBe(true)
      expect(enabledBody.payment_options.express_paypal).toBe(true)
      expect(
        enabledBody.payment_options.enabled_methods.find((m) => m.code === "stripe")?.label
      ).toBe("Card, Apple Pay or Google Pay")
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k]
        else process.env[k] = prev[k]
      }
    }
  })
})
