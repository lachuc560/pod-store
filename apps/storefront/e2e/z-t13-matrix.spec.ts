import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test"
import {
  isConfigPersonalised,
  validatePersonaliserData,
  type PersonaliserConfig,
} from "@pod-store/personalizer"

const REPO_ROOT = resolve(process.cwd(), "../..")
const DATA_DIR = resolve(REPO_ROOT, "data")
const BASE_URL = process.env.STOREFRONT_URL || "http://localhost:58000"

interface CategoriesFile {
  groups: Array<{
    name: string
    slug: string
    types: Array<{ type: string; name: string; slug: string }>
  }>
}

interface SearchHit {
  id: string
  handle: string
  title: string
  product_type: string
}

function loadCategories(): CategoriesFile {
  return JSON.parse(readFileSync(resolve(DATA_DIR, "categories.json"), "utf8")) as CategoriesFile
}

async function fetchWithRateLimitRetry(
  fn: () => Promise<APIResponse>
): Promise<APIResponse> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fn()
    if (res.status() !== 429 && res.status() !== 503) return res
    const body = (await res.json().catch(() => ({}))) as { retry_after_seconds?: number }
    const retryAfterSec =
      typeof body.retry_after_seconds === "number" && body.retry_after_seconds > 0
        ? body.retry_after_seconds
        : Number.parseInt(res.headers()["retry-after"] || "15", 10) || 15
    const waitMs = Math.min(65_000, Math.max(2000, (retryAfterSec + 1) * 1000))
    await new Promise((r) => setTimeout(r, waitMs))
  }
  return fn()
}

async function fetchTemplateSampleData(
  request: APIRequestContext,
  handle: string
): Promise<{
  variantId: string
  metadata?: Record<string, unknown>
  productType: string
}> {
  const backendUrl = process.env.MEDUSA_BACKEND_URL || "http://localhost:59000"
  const envPath = resolve(process.cwd(), ".env.local")
  let pubKey = process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY || ""
  if (!pubKey && existsSync(envPath)) {
    const line = readFileSync(envPath, "utf8")
      .split("\n")
      .find((l) => l.startsWith("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY="))
    if (line) {
      pubKey = line.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "")
    }
  }

  const res = await request.get(
    `${backendUrl}/store/pod/products/${encodeURIComponent(handle)}`,
    { headers: { "x-publishable-api-key": pubKey } }
  )
  expect(res.ok(), `Backend lookup failed for handle ${handle}: HTTP ${res.status()}`).toBe(true)
  const json = (await res.json()) as {
    product?: { variants?: Array<{ id: string }> }
    template?: {
      handle: string
      version: number
      product_type: string
      personaliser_config?: PersonaliserConfig
      personaliser_fingerprint?: string
    }
    design?: { sample_values?: Record<string, unknown> | null }
  }
  const variantId = json.product?.variants?.[0]?.id
  expect(variantId, `Product ${handle} has no sellable variant`).toBeTruthy()
  const tpl = json.template
  expect(tpl, `Product ${handle} missing template`).toBeTruthy()
  const cfg = tpl!.personaliser_config
  if (!cfg || !isConfigPersonalised(cfg)) {
    return { variantId: variantId!, productType: tpl!.product_type }
  }

  const sampleVals = (json.design?.sample_values || {}) as Record<string, unknown>
  const rawAnswers: Record<string, unknown> = {}
  for (const field of cfg.fields || []) {
    if (field.type === "photo") continue
    if (field.type === "choice") {
      const first = field.options?.[0]
      if (first !== undefined) {
        const declared = typeof first === "string" ? first : (first.value ?? first.label)
        rawAnswers[field.id] = [0, declared]
      }
      continue
    }
    if (field.type === "count") {
      rawAnswers[field.id] = field.default ?? field.min ?? 1
      continue
    }
    if (field.type === "list") {
      const first = field.options?.[0]
      if (first !== undefined) {
        const declared = typeof first === "string" ? first : (first.value ?? first.label)
        rawAnswers[field.id] = [0, declared]
      }
      continue
    }
    if (
      sampleVals[field.id] !== undefined &&
      sampleVals[field.id] !== null &&
      String(sampleVals[field.id]).trim() !== ""
    ) {
      rawAnswers[field.id] = String(sampleVals[field.id]).trim()
      continue
    }
    const maxLen = typeof field.max === "number" ? field.max : 16
    rawAnswers[field.id] = (field.default || "Rivera Family").slice(0, maxLen)
  }

  const validated = validatePersonaliserData(cfg, rawAnswers as Record<string, never>)
  expect(
    validated.valid,
    `Sample personalization failed validation for ${handle}: ${JSON.stringify(validated.errors)}`
  ).toBe(true)

  return {
    variantId: variantId!,
    productType: tpl!.product_type,
    metadata: {
      _template: `${tpl!.handle}@${tpl!.version ?? 1}`,
      _data: validated.normalizedData,
      ...(tpl!.personaliser_fingerprint ? { _config: tpl!.personaliser_fingerprint } : {}),
    },
  }
}

test("Item 2: matrix test adds 1 then 2 units and completes manual-test order for every sellable product template family", async ({
  playwright,
}) => {
  test.setTimeout(240_000)
  const categories = loadCategories()
  const allTypes = categories.groups.flatMap((g) => g.types.map((t) => t.type))
  expect(allTypes.length).toBeGreaterThanOrEqual(14)

  const api = await playwright.request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Origin: BASE_URL },
  })

  try {
    const facetRes = await api.get("/api/search?limit=1")
    expect(facetRes.ok(), "Initial search facets lookup failed").toBe(true)
    const facetJson = (await facetRes.json()) as {
      facets?: { product_type?: Record<string, number> }
    }
    const liveTypeCounts = facetJson.facets?.product_type || {}
    const sellableTypes = allTypes.filter((t) => (liveTypeCounts[t] ?? 0) > 0)
    expect(
      sellableTypes.length,
      `Expected at least 13 sellable template families, found ${sellableTypes.length}: ${sellableTypes.join(", ")}`
    ).toBeGreaterThanOrEqual(13)

    for (const productType of sellableTypes) {
      const searchRes = await api.get(`/api/search?type=${encodeURIComponent(productType)}&limit=5`)
      expect(searchRes.ok(), `Search failed for product type "${productType}"`).toBe(true)
      const searchJson = (await searchRes.json()) as { hits?: SearchHit[] }
      const hit =
        (searchJson.hits || []).find((h) => h.product_type === productType) || searchJson.hits?.[0]
      expect(hit, `No sellable product found for template family "${productType}"`).toBeTruthy()
      expect(
        hit!.product_type,
        `Expected search for type="${productType}" to return matching product, got "${hit!.product_type}" (${hit!.handle})`
      ).toBe(productType)
      const handle = hit!.handle

      const sample = await fetchTemplateSampleData(api, handle)

      const shopperCtx = await playwright.request.newContext({
        baseURL: BASE_URL,
        extraHTTPHeaders: { Origin: BASE_URL },
      })
      try {
        // 1. Add 1 unit first and verify cart accepts it cleanly
        const add1Res = await fetchWithRateLimitRetry(() =>
          shopperCtx.post("/api/cart/items", {
            data: {
              variant_id: sample.variantId,
              quantity: 1,
              ...(sample.metadata ? { metadata: sample.metadata } : {}),
            },
          })
        )
        const add1Text = await add1Res.text()
        expect(
          add1Res.ok(),
          `Add qty=1 failed for product type="${productType}" handle="${handle}": HTTP ${add1Res.status()} ${add1Text}`
        ).toBe(true)
        const add1Json = JSON.parse(add1Text) as {
          cart?: { items?: Array<{ id: string; quantity: number }> }
        }
        const lineId = add1Json.cart?.items?.[0]?.id
        expect(
          lineId,
          `Cart line missing after qty=1 add for product type="${productType}" handle="${handle}"`
        ).toBeTruthy()

        // 2. Increase to 2 units (exercises quantity-break pricing + personalisation metadata rules)
        const patch2Res = await fetchWithRateLimitRetry(() =>
          shopperCtx.patch(`/api/cart/items/${encodeURIComponent(lineId!)}`, {
            data: { quantity: 2 },
          })
        )
        const patch2Text = await patch2Res.text()
        expect(
          patch2Res.ok(),
          `Update to qty=2 failed for product type="${productType}" handle="${handle}": HTTP ${patch2Res.status()} ${patch2Text}`
        ).toBe(true)

        // 3. Complete checkout with manual-test provider
        const addrRes = await fetchWithRateLimitRetry(() =>
          shopperCtx.post("/api/checkout/contact-address", {
            data: {
              email: `matrix-${productType}-${Date.now()}@example.com`,
              shipping_address: {
                first_name: "Casey",
                last_name: "Tester",
                address_1: "100 Main St",
                city: "Austin",
                province: "TX",
                postal_code: "78701",
                country_code: "us",
              },
              marketing_opt_in: false,
            },
          })
        )
        const addrText = await addrRes.text()
        expect(
          addrRes.ok(),
          `Contact/address failed for product type="${productType}" handle="${handle}": HTTP ${addrRes.status()} ${addrText}`
        ).toBe(true)
        const addrJson = JSON.parse(addrText) as {
          checkout?: { shipping_options?: Array<{ id: string }> } | null
        }
        const shippingOptionId = addrJson.checkout?.shipping_options?.[0]?.id
        expect(
          shippingOptionId,
          `No shipping option for product type="${productType}" handle="${handle}"`
        ).toBeTruthy()

        const shipRes = await fetchWithRateLimitRetry(() =>
          shopperCtx.post("/api/checkout/shipping", {
            data: { option_id: shippingOptionId! },
          })
        )
        expect(
          shipRes.ok(),
          `Shipping selection failed for product type="${productType}" handle="${handle}": ${await shipRes.text()}`
        ).toBe(true)

        const payRes = await fetchWithRateLimitRetry(() =>
          shopperCtx.post("/api/checkout/payment-session", {
            data: { provider_code: "manual-test" },
          })
        )
        expect(
          payRes.ok(),
          `Payment session failed for product type="${productType}" handle="${handle}": ${await payRes.text()}`
        ).toBe(true)

        const compRes = await fetchWithRateLimitRetry(() =>
          shopperCtx.post("/api/checkout/complete", { data: {} })
        )
        const compText = await compRes.text()
        expect(
          compRes.ok(),
          `Order completion failed for product type="${productType}" handle="${handle}": HTTP ${compRes.status()} ${compText}`
        ).toBe(true)
        const compJson = JSON.parse(compText) as {
          order?: { id?: string; order_id?: string }
        }
        const placedOrderId = compJson.order?.order_id || compJson.order?.id
        expect(
          placedOrderId,
          `No order id returned for product type="${productType}" handle="${handle}": ${compText}`
        ).toMatch(/^order_/)
      } finally {
        await shopperCtx.dispose()
      }
    }
  } finally {
    await api.dispose()
  }
})
