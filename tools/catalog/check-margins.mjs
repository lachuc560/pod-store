#!/usr/bin/env node
/**
 * Audits gross margin across every template, variant, and quantity-break tier
 * under worst-case discount stacking (quantity break + promo code), payment
 * processing fees (Stripe & PayPal), supplier unit cost, and free-shipping subsidy.
 *
 * Usage:
 *   node tools/catalog/check-margins.mjs [--data-dir <dir>] [--promo-pct 10] [--shipping-map <file>] [--strict]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildVariantKey,
  computeVariantPrice,
  expandTemplateVariants,
  parseCsvFile,
  parseOptionValuesString,
  parseStrictDecimalToMinor,
  selectSupplySourceFromList,
} from "./lib.mjs"

const DEFAULT_PROMO_PCT = 10 // WELCOME10
const STRIPE_FEE_RATE = 0.029
const STRIPE_FEE_FIXED_MINOR = 30
const PAYPAL_FEE_RATE = 0.0349
const PAYPAL_FEE_FIXED_MINOR = 49

function roundMinor(val) {
  return Math.round(val)
}

function loadJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"))
}

export function auditCatalogMargins(dataDir, options = {}) {
  const promoPct = Number.isFinite(options.promoPct) ? Number(options.promoPct) : DEFAULT_PROMO_PCT
  const shippingMap = options.shippingMap || null
  const templatesDir = join(dataDir, "templates")
  const pricingPath = join(dataDir, "pricing.json")
  const shippingPath = join(dataDir, "shipping.json")
  const suppliersPath = join(dataDir, "suppliers", "suppliers.json")
  const sourcesDir = join(dataDir, "suppliers", "sources")

  const pricing = existsSync(pricingPath) ? loadJson(pricingPath) : { quantityBreaks: {} }
  const shipping = existsSync(shippingPath)
    ? loadJson(shippingPath)
    : { free_shipping_threshold: { amount: 75 }, rates: { US: { standard: 5.95 } } }
  const suppliers = existsSync(suppliersPath) ? loadJson(suppliersPath) : []
  const activeSuppliers = new Set(suppliers.filter((s) => s.active !== false).map((s) => s.code))

  const freeShipThresholdMinor = Math.round(
    Number(shipping.free_shipping_threshold?.amount ?? 75) * 100
  )
  const usStandardShipMinor = Math.round(Number(shipping.rates?.US?.standard ?? 5.95) * 100)

  const supplySources = []
  if (existsSync(sourcesDir)) {
    for (const file of readdirSync(sourcesDir).sort()) {
      if (!file.endsWith(".csv")) continue
      const defaultSupplierCode = file.replace(/\.csv$/i, "")
      const parsed = parseCsvFile(join(sourcesDir, file))
      for (const entry of parsed.rows) {
        const row = entry.record || entry
        const supplierCode = String(row.supplier_code || defaultSupplierCode).trim()
        const variantRaw = row.variant_key ?? row.option_values ?? ""
        const optParsed = parseOptionValuesString(variantRaw)
        const variantKey = optParsed.ok
          ? buildVariantKey(optParsed.value)
          : String(variantRaw).trim()
        const costParsed = parseStrictDecimalToMinor(row.cost)
        if (!costParsed.ok) continue
        supplySources.push({
          template_handle: String(row.template_handle ?? row.template ?? "").trim(),
          variant_key: variantKey,
          supplier_code: supplierCode,
          supplier_sku: row.supplier_sku,
          cost_minor: costParsed.value,
          currency: String(row.currency || "USD").toUpperCase(),
          production_days_min: Number(row.production_days_min ?? row.production_min ?? 1),
          production_days_max: Number(row.production_days_max ?? row.production_max ?? 3),
          ship_from_country: String(row.ship_from_country ?? row.ship_from ?? "US").toUpperCase(),
          destination_countries: String(
            row.destination_countries ?? row.destinations ?? "US"
          )
            .split(/[|,]/)
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
          priority: Number(row.priority || 100),
          active: String(row.active || "true").toLowerCase() !== "false",
          supplier_active: activeSuppliers.has(supplierCode),
        })
      }
    }
  }

  const scenarios = []
  const missingSupply = []

  if (existsSync(templatesDir)) {
    for (const file of readdirSync(templatesDir).sort()) {
      if (!file.endsWith(".json")) continue
      const tpl = loadJson(join(templatesDir, file))
      const combos = expandTemplateVariants(tpl.option_axes || [])
      const qBreaks = pricing.quantityBreaks?.[tpl.handle]?.tiers || []
      const tiers = [{ minQty: 1, percentOff: 0 }, ...qBreaks]

      for (const combo of combos) {
        const variantKey = buildVariantKey(combo)
        const supply = selectSupplySourceFromList(supplySources, {
          templateHandle: tpl.handle,
          variantKey,
          destinationCountry: "US",
        })
        if (!supply) {
          missingSupply.push({ template: tpl.handle, variantKey })
          continue
        }

        const { amount } = computeVariantPrice(
          tpl,
          { price: null, compare_at_price: null },
          combo
        )
        const listPriceMinor = Math.round(Number(amount) * 100)

        for (const tier of tiers) {
          const qty = Math.max(1, Number(tier.minQty || 1))
          const breakPct = Number(tier.percentOff || 0)

          const grossMinor = listPriceMinor * qty
          const afterBreakMinor = roundMinor(grossMinor * (1 - breakPct / 100))
          const netRevenueMinor = roundMinor(afterBreakMinor * (1 - promoPct / 100))

          const stripeFeeMinor = roundMinor(netRevenueMinor * STRIPE_FEE_RATE) + STRIPE_FEE_FIXED_MINOR
          const paypalFeeMinor = roundMinor(netRevenueMinor * PAYPAL_FEE_RATE) + PAYPAL_FEE_FIXED_MINOR
          const worstFeeMinor = Math.max(stripeFeeMinor, paypalFeeMinor)

          const supplierCostMinor = supply.cost_minor * qty
          const shipSpec = shippingMap ? shippingMap[supply.supplier_sku] : null
          const shipSubsidyMinor = shipSpec
            ? Math.round(Number(shipSpec.us_first_item_usd || 0) * 100) +
              Math.round(Number(shipSpec.us_additional_item_usd || 0) * 100) * Math.max(0, qty - 1) -
              (netRevenueMinor >= freeShipThresholdMinor ? 0 : usStandardShipMinor)
            : netRevenueMinor >= freeShipThresholdMinor
              ? usStandardShipMinor
              : 0

          const marginMinor =
            netRevenueMinor - worstFeeMinor - supplierCostMinor - shipSubsidyMinor
          const marginPct =
            netRevenueMinor > 0 ? Number(((marginMinor / netRevenueMinor) * 100).toFixed(2)) : 0

          scenarios.push({
            template: tpl.handle,
            variantKey,
            qty,
            breakPct,
            promoPct,
            supplier: supply.supplier_code,
            listPriceUsd: Number((listPriceMinor / 100).toFixed(2)),
            netRevenueUsd: Number((netRevenueMinor / 100).toFixed(2)),
            supplierCostUsd: Number((supplierCostMinor / 100).toFixed(2)),
            worstFeeUsd: Number((worstFeeMinor / 100).toFixed(2)),
            shipSubsidyUsd: Number((shipSubsidyMinor / 100).toFixed(2)),
            marginUsd: Number((marginMinor / 100).toFixed(2)),
            marginPct,
          })
        }
      }
    }
  }

  scenarios.sort((a, b) => a.marginUsd - b.marginUsd)
  const negative = scenarios.filter((s) => s.marginUsd <= 0)
  return {
    totalScenarios: scenarios.length,
    negativeCount: negative.length,
    missingSupplyCount: missingSupply.length,
    worstScenario: scenarios[0] ?? null,
    negativeScenarios: negative,
    lowestFive: scenarios.slice(0, 5),
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const strict = process.argv.includes("--strict")
  const dirArgIdx = process.argv.indexOf("--data-dir")
  const dataDir =
    dirArgIdx !== -1 && process.argv[dirArgIdx + 1]
      ? resolve(process.argv[dirArgIdx + 1])
      : resolve(fileURLToPath(new URL("../../data", import.meta.url)))
  const promoIdx = process.argv.indexOf("--promo-pct")
  const promoPct =
    promoIdx !== -1 && process.argv[promoIdx + 1] ? Number(process.argv[promoIdx + 1]) : 10
  const shipMapIdx = process.argv.indexOf("--shipping-map")
  const shippingMap =
    shipMapIdx !== -1 && process.argv[shipMapIdx + 1] && existsSync(resolve(process.argv[shipMapIdx + 1]))
      ? loadJson(resolve(process.argv[shipMapIdx + 1]))
      : null

  const report = auditCatalogMargins(dataDir, { promoPct, shippingMap })
  console.log(
    `MARGIN_AUDIT: scenarios=${report.totalScenarios} negative=${report.negativeCount} missing_supply=${report.missingSupplyCount} promo_pct=${promoPct}%${shippingMap ? " shipping_map=true" : ""}`
  )
  for (const row of report.lowestFive) {
    console.log(
      `  ${row.template} | ${row.variantKey} | qty=${row.qty} (-${row.breakPct}%) | net=$${row.netRevenueUsd} cost=$${row.supplierCostUsd} fee=$${row.worstFeeUsd} ship_sub=$${row.shipSubsidyUsd} => margin=$${row.marginUsd} (${row.marginPct}%)`
    )
  }

  if (strict && (report.negativeCount > 0 || report.missingSupplyCount > 0)) {
    console.error("MARGIN_AUDIT FAILED (--strict): negative margin or missing US supply detected.")
    process.exit(1)
  }
}
