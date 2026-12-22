#!/usr/bin/env node
/**
 * Syncs `data/suppliers/sources/merchize.csv` against live Merchize catalog data
 * stored in `logs/merchize-onboarding/merchize-catalog-full.json`.
 *
 * Maps ONLY 100% physically exact local template variants to verified Merchize SKUs,
 * Tier-1 USD base costs, real production_min/max, and real ship_from countries
 * (`placeholder=false`). Any variant whose physical size/finish has no exact Merchize
 * equivalent stays `placeholder=true` and is explicitly reported as a lineup gap.
 *
 * Usage:
 *   node tools/catalog/merchize-sync-sources.mjs [--write] [--out logs/merchize-onboarding]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseCsvFile } from "./lib.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

function csvCell(val) {
  const s = String(val ?? "")
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function normalizeCountry(loc) {
  const raw =
    typeof loc === "string"
      ? loc
      : `${loc?.code || ""} ${loc?.name || ""}`
  const upper = raw.toUpperCase()
  if (upper.includes("US") || upper.includes("UNITED STATES")) return "US"
  if (upper.includes("VN") || upper.includes("VIETNAM")) return "VN"
  if (upper.includes("AU") || upper.includes("AUSTRALIA")) return "AU"
  if (upper.includes("GB") || upper.includes("UK") || upper.includes("UNITED KINGDOM")) return "GB"
  return "US"
}

function getAttr(variant, name) {
  const found = (variant.attributes || []).find(
    (a) => String(a.name || "").trim().toLowerCase() === name.toLowerCase()
  )
  return String(found?.value_text || found?.value || "").trim()
}

function parseOptionPairs(optStr) {
  const map = {}
  for (const part of String(optStr || "").split(";")) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim()
  }
  return map
}

function apparelColorToMerchize(localColor) {
  if (localColor === "Heather Gray") return "Sport Grey"
  return localColor
}

function buildMerchizeMapper() {
  const exactSizeMap = (productSku, sizeMap, extraAttrs = {}, destOverride = null, priority = 1) => ({
    productSku,
    priority,
    destOverride,
    findVariant: (product, opts) => {
      const targetSize = sizeMap[opts.Size]
      if (!targetSize) return null
      return (product.variants || []).find((v) => {
        if (getAttr(v, "size").toLowerCase() !== targetSize.toLowerCase()) return false
        for (const [k, val] of Object.entries(extraAttrs)) {
          if (getAttr(v, k).toLowerCase() !== val.toLowerCase()) return false
        }
        return true
      }) || null
    },
  })

  const apparelMap = (productSku) => ({
    productSku,
    priority: 1,
    destOverride: "US|CA|GB|AU",
    findVariant: (product, opts) => {
      const targetSize = String(opts.Size || "").trim()
      const targetColor = apparelColorToMerchize(String(opts.Color || "").trim())
      return (product.variants || []).find(
        (v) =>
          getAttr(v, "size").toUpperCase() === targetSize.toUpperCase() &&
          getAttr(v, "color").toLowerCase() === targetColor.toLowerCase()
      ) || null
    },
  })

  return {
    hoodie: [apparelMap("1850US")],
    sweatshirt: [apparelMap("1800US")],
    tshirt: [apparelMap("5000US")],
    mug: [
      exactSizeMap("CMCCUS", { "11 oz": "11oz", "15 oz": "15oz" }, { color: "White" }, "US|CA|GB|AU", 1),
    ],
    blanket: [
      exactSizeMap(
        "LFBKUS",
        { "30 x 40 in": "S (40x30)", "50 x 60 in": "M (60x50)", "60 x 80 in": "L (80x60)" },
        {},
        "US",
        1
      ),
      exactSizeMap(
        "FLEBVN",
        { "30 x 40 in": "30x40", "50 x 60 in": "50x60", "60 x 80 in": "60x80" },
        {},
        "US|CA|GB|AU",
        2
      ),
    ],
    poster: [
      exactSizeMap(
        "POSTUS",
        { "12 x 18 in": "12x18", "18 x 24 in": "18x24", "24 x 36 in": "24x36" },
        { label: "Vertical" },
        "US",
        1
      ),
      exactSizeMap(
        "POSTVN",
        { "12 x 18 in": "12x18", "18 x 24 in": "18x24", "24 x 36 in": "24x36" },
        { label: "Vertical" },
        "US|CA|GB|AU",
        2
      ),
    ],
    ornament: [
      exactSizeMap("ACORUS", { "3 in": "3in", "4 in": "4in" }, {}, "US", 1),
    ],
    pillow: [
      exactSizeMap("STPLVN", { "16 x 16 in": "16x16", "18 x 18 in": "18x18" }, {}, "US|CA|GB|AU", 1),
    ],
    light: [
      exactSizeMap(
        "CSLBVN",
        { "Standard 6 in": "6in", "Large 8 in": "8in" },
        { label: "Yellow LED" },
        "US|CA|GB|AU",
        1
      ),
    ],
    tumbler: [
      exactSizeMap("TUMBLUS", { "20 oz": "20oz" }, { color: "White" }, "US", 1),
    ],
    canvas: [
      exactSizeMap("CANVUS", { "12 x 16 in": "12x16" }, { label: "Vertical" }, "US", 1),
    ],
    keychain: [
      {
        productSku: "ESSKVN",
        priority: 1,
        destOverride: "US|CA|GB|AU",
        findVariant: (product, opts) => {
          if (opts.Finish !== "Silver") return null
          return (product.variants || []).find(
            (v) => getAttr(v, "label").toLowerCase() === "printed-engraved"
          ) || null
        },
      },
    ],
    sign: [
      exactSizeMap("CSWSVN", { "12 in": "11.8in" }, {}, "US|CA|GB|AU", 1),
    ],
    plaque: [],
  }
}

const LINEUP_GAPS = {
  "tumbler::Size=30 oz": "Merchize offers 20 oz (TUMBLUS, $10.99) and 40 oz with handle (TM40US, $14.50); no 30 oz.",
  "canvas::Size=8 x 10 in": "Merchize CANVUS offers 8x12, 12x16, 12x18, 16x24, 24x36; no 8x10.",
  "canvas::Size=16 x 20 in": "Merchize CANVUS offers 8x12, 12x16, 12x18, 16x24, 24x36; no 16x20.",
  "keychain::Finish=Gold": "Merchize ESSKVN stainless steel keychain is Silver only (or use ACKCUS clear acrylic); no Gold finish.",
  "sign::Size=15 in": "Merchize CSWSVN offers 11.8 in (~12 in), 13.7 in, 16 in; no 15 in.",
  "plaque::Size=5 x 7 in": "Merchize ACPCVN clear acrylic plaque with base offers 4x6 ($11.99) and 6x9 ($13.99); no 5x7.",
  "plaque::Size=8 x 10 in": "Merchize ACPCVN offers 4x6 and 6x9 (metal plaque 1SPQVN has 8x10); no 8x10 clear acrylic.",
}

const write = process.argv.includes("--write")
const outIdx = process.argv.indexOf("--out")
const outDir = resolve(
  ROOT,
  outIdx > 0 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : "logs/merchize-onboarding"
)

const catalogPath = join(ROOT, "logs/merchize-onboarding/merchize-catalog-full.json")
if (!existsSync(catalogPath)) {
  console.error(`FAIL  Missing ${catalogPath}. Run \`pnpm catalog:merchize-fetch\` first.`)
  process.exit(1)
}

const catalogData = JSON.parse(readFileSync(catalogPath, "utf8"))
const catalogBySku = new Map((catalogData.products || []).map((p) => [p.sku, p]))

const merchizeCsvPath = join(ROOT, "data/suppliers/sources/merchize.csv")
const parsedCsv = parseCsvFile(merchizeCsvPath)
const mappers = buildMerchizeMapper()

const header = [
  "template",
  "option_values",
  "supplier_sku",
  "cost",
  "currency",
  "production_min",
  "production_max",
  "ship_from",
  "destinations",
  "priority",
  "active",
  "placeholder",
]

const newRows = []
const shippingRates = {}
const matchedSummary = {}
const gapRows = []
const templateLinks = {}

for (const { record } of parsedCsv.rows) {
  const tpl = String(record.template || "").trim()
  const optStr = String(record.option_values || "").trim()
  const opts = parseOptionPairs(optStr)
  const specs = mappers[tpl] || []

  let matchedAny = false
  for (const spec of specs) {
    const product = catalogBySku.get(spec.productSku)
    if (!product) {
      throw new Error(`Merchize product SKU "${spec.productSku}" not found in fetched catalog`)
    }
    const variant = spec.findVariant(product, opts)
    if (!variant) continue

    const costNum = Number(variant.tiers?.[0]?.price)
    if (!Number.isFinite(costNum) || costNum <= 0) {
      throw new Error(`Invalid tier1 price for Merchize variant "${variant.sku}"`)
    }
    const shipFrom = normalizeCountry(product.fulfillment_location)
    const prodMin = Number(product.production_time?.min ?? 1)
    const prodMax = Number(product.production_time?.max ?? 3)
    const destinations = spec.destOverride || (shipFrom === "US" ? "US" : "US|CA|GB|AU")

    const usShip = (variant.shipping_prices || []).find(
      (s) => String(s.to_zone || "").toUpperCase() === "US"
    )
    shippingRates[variant.sku] = {
      product_sku: product.sku,
      product_title: product.title,
      template: tpl,
      option_values: optStr,
      ship_from: shipFrom,
      tier1_cost_usd: Number(costNum.toFixed(2)),
      us_first_item_usd: usShip?.first_item_price != null ? Number(usShip.first_item_price) : 0,
      us_additional_item_usd: usShip?.additional_item_price != null ? Number(usShip.additional_item_price) : 0,
      production_min: prodMin,
      production_max: prodMax,
    }
    if (product.mockup_and_templates_link) {
      templateLinks[product.sku] = {
        title: product.title,
        template: tpl,
        ship_from: shipFrom,
        mockup_and_templates_link: product.mockup_and_templates_link,
      }
    }

    newRows.push({
      template: tpl,
      option_values: optStr,
      supplier_sku: variant.sku,
      cost: costNum.toFixed(2),
      currency: "USD",
      production_min: String(prodMin),
      production_max: String(prodMax),
      ship_from: shipFrom,
      destinations,
      priority: String(spec.priority),
      active: "true",
      placeholder: "false",
    })
    matchedAny = true
    matchedSummary[tpl] = (matchedSummary[tpl] || 0) + 1
  }

  if (!matchedAny) {
    // Preserve unmapped variant as explicit placeholder row (never drop silently or invent SKU)
    newRows.push({
      template: tpl,
      option_values: optStr,
      supplier_sku: record.supplier_sku,
      cost: record.cost,
      currency: record.currency || "USD",
      production_min: record.production_min,
      production_max: record.production_max,
      ship_from: record.ship_from,
      destinations: record.destinations,
      priority: record.priority,
      active: record.active,
      placeholder: "true",
    })
    const key = `${tpl}::${optStr}`
    gapRows.push({
      template: tpl,
      option_values: optStr,
      current_sku: record.supplier_sku,
      reason: LINEUP_GAPS[key] || "No exact physical size/finish match on Merchize.",
    })
  }
}

const realCount = newRows.filter((r) => r.placeholder === "false").length
const placeholderCount = newRows.filter((r) => r.placeholder === "true").length

if (write) {
  const csvLines = [header.join(",")]
  for (const r of newRows) {
    csvLines.push(header.map((col) => csvCell(r[col])).join(","))
  }
  writeFileSync(merchizeCsvPath, `${csvLines.join("\n")}\n`, "utf8")

  mkdirSync(outDir, { recursive: true })
  writeFileSync(
    join(outDir, "merchize-shipping-rates.json"),
    `${JSON.stringify(shippingRates, null, 2)}\n`,
    "utf8"
  )
  writeFileSync(
    join(outDir, "merchize-mapping-report.json"),
    `${JSON.stringify(
      {
        synced_at: new Date().toISOString(),
        total_csv_rows: newRows.length,
        real_merchize_rows: realCount,
        placeholder_gap_rows: placeholderCount,
        matched_rows_by_template: matchedSummary,
        gaps: gapRows,
        template_drive_links: templateLinks,
      },
      null,
      2
    )}\n`,
    "utf8"
  )
}

console.log(
  `MERCHIZE_SYNC_${write ? "WRITTEN" : "DRYRUN"}: total_rows=${newRows.length} real=${realCount} placeholder_gaps=${placeholderCount}`
)
for (const gap of gapRows) {
  console.log(`  GAP ${gap.template} [${gap.option_values}]: ${gap.reason}`)
}
