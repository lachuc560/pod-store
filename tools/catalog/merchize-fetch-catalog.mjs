#!/usr/bin/env node
/**
 * Fetches live product catalog entries from Merchize bo-api (`GET /product/catalog`),
 * matches candidate blanks for each of the 14 local templates, tests read-only order-detail
 * connectivity, and writes `logs/merchize-onboarding/merchize-live-catalog-matches.json`.
 *
 * Usage:
 *   node tools/catalog/merchize-fetch-catalog.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

function loadEnvMap(filePath) {
  const map = new Map()
  if (!existsSync(filePath)) return map
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const idx = trimmed.indexOf("=")
    if (idx <= 0) continue
    map.set(
      trimmed.slice(0, idx).trim(),
      trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, "")
    )
  }
  return map
}

const envMap = loadEnvMap(join(ROOT, "apps/backend/.env"))
const baseUrl = (process.env.MERCHIZE_API_BASE_URL || envMap.get("MERCHIZE_API_BASE_URL") || "")
  .trim()
  .replace(/\/+$/, "")
const apiKey = (process.env.MERCHIZE_API_KEY || envMap.get("MERCHIZE_API_KEY") || "").trim()

if (!baseUrl || !apiKey) {
  console.error("FAIL  MERCHIZE_API_BASE_URL and MERCHIZE_API_KEY are required in env or apps/backend/.env")
  process.exit(1)
}

const TEMPLATE_KEYWORDS = {
  mug: ["mug", "ceramic mug", "coffee mug"],
  tumbler: ["tumbler", "skinny tumbler"],
  ornament: ["ornament", "ceramic ornament", "acrylic ornament"],
  hoodie: ["hoodie", "heavy blend", "gildan 18500"],
  sweatshirt: ["sweatshirt", "crewneck", "gildan 18000"],
  tshirt: ["t-shirt", "tshirt", "tee", "gildan 5000", "bella canvas 3001", "gildan 64000"],
  blanket: ["blanket", "fleece blanket", "sherpa blanket"],
  canvas: ["canvas", "gallery wrap"],
  poster: ["poster", "matte poster"],
  pillow: ["pillow", "throw pillow", "cushion"],
  plaque: ["plaque", "acrylic plaque"],
  sign: ["sign", "wood sign", "wooden sign", "metal sign"],
  light: ["night light", "led light", "lamp"],
  keychain: ["keychain", "key chain", "keyring"],
}

async function fetchJson(path) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${path}: ${JSON.stringify(data).slice(0, 200)}`)
  }
  return data
}

const ping = await fetchJson(
  "/order/external/orders/order-detail?external_number=PING_CHECK_000&identifier=pod-store"
)

const allProducts = []
let page = 1
let total = 0
while (page <= 60) {
  const res = await fetchJson(`/product/catalog?page=${page}&limit=25`)
  const products = res.data?.products || []
  total = Number(res.data?.total || products.length)
  if (products.length === 0) break
  allProducts.push(...products)
  if (allProducts.length >= total || products.length < 25) break
  page += 1
}

const matches = {}
for (const [handle, words] of Object.entries(TEMPLATE_KEYWORDS)) {
  const found = allProducts
    .filter((p) => {
      const hay = `${p.title || ""} ${p.slug || ""} ${p.sku || ""}`.toLowerCase()
      return words.some((w) => hay.includes(w))
    })
    .slice(0, 8)
    .map((p) => {
      const variants = (p.variants || []).slice(0, 6).map((v) => {
        const usShip = (v.shipping_prices || []).find(
          (s) => String(s.to_zone || "").toUpperCase() === "US"
        )
        return {
          sku: v.sku,
          attributes: (v.attributes || []).map((a) => `${a.name}=${a.value_text}`),
          tier1_cost: v.tiers?.[0]?.price ?? null,
          us_first_ship: usShip?.first_item_price ?? null,
          us_add_ship: usShip?.additional_item_price ?? null,
          warehouses: v.warehouse?.seller_shipping || [],
          artwork_positions: v.artwork_positions || [],
        }
      })
      return {
        _id: p._id,
        title: p.title,
        sku: p.sku,
        slug: p.slug,
        production_time: p.production_time || null,
        fulfillment_location: p.fulfillment_location || null,
        printing_methods: p.printing_methods || null,
        mockup_and_templates_link: p.mockup_and_templates_link || null,
        total_variants: (p.variants || []).length,
        sample_variants: variants,
      }
    })
  matches[handle] = found
}

const outDir = join(ROOT, "logs/merchize-onboarding")
mkdirSync(outDir, { recursive: true })
const outFile = join(outDir, "merchize-live-catalog-matches.json")
writeFileSync(
  outFile,
  `${JSON.stringify(
    {
      fetched_at: new Date().toISOString(),
      order_detail_ping: ping,
      total_catalog_products: allProducts.length,
      matches,
    },
    null,
    2
  )}\n`,
  "utf8"
)

console.log(
  `MERCHIZE_FETCH_OK: products=${allProducts.length} ping_message=${JSON.stringify(ping.message || "")}`
)
for (const [handle, list] of Object.entries(matches)) {
  const top = list[0]
  console.log(
    `  ${handle.padEnd(11)} -> matches=${String(list.length).padEnd(2)} top=${
      top ? `${top.title} (${top.sku}, variants=${top.total_variants}, loc=${JSON.stringify(top.fulfillment_location)})` : "NONE"
    }`
  )
}
