#!/usr/bin/env node
/**
 * Fetches live product catalog entries from Merchize bo-api (`GET /product/catalog`),
 * saves the full raw catalog to `logs/merchize-onboarding/merchize-catalog-full.json`,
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

const TEMPLATE_RULES = {
  mug: {
    inc: ["ceramic mug", "coffee mug", "white mug", "accent mug", "mug"],
    exc: ["travel", "enamel", "camp", "beer", "stein", "glass", "tumbler", "color changing", "magic", "heart", "edge-to-edge"],
  },
  tumbler: {
    inc: ["tumbler"],
    exc: ["glass", "can", "wine", "sippy", "kid"],
  },
  ornament: {
    inc: ["ornament"],
    exc: ["box", "stocking", "pillow"],
  },
  hoodie: {
    inc: ["hoodie"],
    exc: ["kid", "youth", "toddler", "pet", "dog", "blanket", "zip", "crop", "sleeveless", "all-over", "3d", "aop", "baby", "dress", "polo", "rugby", "jersey"],
  },
  sweatshirt: {
    inc: ["sweatshirt", "crewneck"],
    exc: ["kid", "youth", "toddler", "pet", "dog", "crop", "all-over", "3d", "aop", "hoodie", "baby", "dress", "zip"],
  },
  tshirt: {
    inc: ["t-shirt", "tee"],
    exc: ["kid", "youth", "toddler", "pet", "dog", "long sleeve", "v-neck", "crop", "tank", "polo", "all-over", "3d", "aop", "baby", "dress", "baseball", "raglan", "ringer", "tri-blend", "pocket", "muscle", "oversized", "tie-dye", "comfort color", "jersey"],
  },
  blanket: {
    inc: ["blanket"],
    exc: ["hoodie", "pet", "dog", "picnic", "baby", "swaddle"],
  },
  canvas: {
    inc: ["canvas"],
    exc: ["bella", "t-shirt", "tee", "hoodie", "sweatshirt", "tote", "bag", "shoe", "sneaker", "apron", "pillow", "flag", "banner", "tank", "polo", "long sleeve"],
  },
  poster: {
    inc: ["poster", "art print"],
    exc: ["framed", "metal", "wood", "canvas", "scroll", "hanger", "flag"],
  },
  pillow: {
    inc: ["pillow", "cushion"],
    exc: ["car", "neck", "pet", "dog", "body", "shaped", "sequin", "blanket"],
  },
  plaque: {
    inc: ["plaque", "acrylic block", "desk sign"],
    exc: ["keychain", "ornament", "night light", "led", "lamp", "hologram"],
  },
  sign: {
    inc: ["wood sign", "wooden sign", "door sign", "wall sign", "door hanger", "metal sign"],
    exc: ["keychain", "ornament", "night light", "led", "neon", "acrylic"],
  },
  light: {
    inc: ["night light", "led light", "lamp", "light box"],
    exc: ["keychain", "ornament", "lighter"],
  },
  keychain: {
    inc: ["keychain", "key chain", "keyring"],
    exc: ["car", "bottle", "airtag"],
  },
}

function scoreLocation(product) {
  const loc = typeof product.fulfillment_location === "string"
    ? product.fulfillment_location.toUpperCase()
    : `${product.fulfillment_location?.code || ""} ${product.fulfillment_location?.name || ""}`.toUpperCase()
  if (loc.includes("US") || loc.includes("UNITED STATES")) return 0
  if (loc.includes("VN") || loc.includes("VIETNAM")) return 1
  return 2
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
for (const [handle, rule] of Object.entries(TEMPLATE_RULES)) {
  const found = allProducts
    .filter((p) => {
      const hay = `${p.title || ""} ${p.slug || ""} ${p.sku || ""}`.toLowerCase()
      if (!rule.inc.some((w) => hay.includes(w))) return false
      if (rule.exc.some((w) => hay.includes(w))) return false
      return true
    })
    .sort((a, b) => scoreLocation(a) - scoreLocation(b) || (b.variants?.length || 0) - (a.variants?.length || 0))
    .slice(0, 8)
    .map((p) => {
      const variants = (p.variants || []).slice(0, 10).map((v) => {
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
writeFileSync(
  join(outDir, "merchize-catalog-full.json"),
  `${JSON.stringify(
    {
      fetched_at: new Date().toISOString(),
      total_catalog_products: allProducts.length,
      products: allProducts,
    },
    null,
    2
  )}\n`,
  "utf8"
)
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
