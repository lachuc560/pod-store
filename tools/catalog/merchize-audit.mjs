#!/usr/bin/env node
/**
 * Merchize Step 4a onboarding audit CLI (items 2.1 - 2.6).
 *
 * Inspects:
 * - Unverified API entries in apps/backend/src/modules/fulfil/adapters/merchize-map.ts (2.1)
 * - Launch template coverage & placeholder SKU/cost rows in data/suppliers/sources/merchize.csv (2.2, 2.3)
 * - Templates missing per-size print_area.sizes specs (2.4)
 * - Canvas designs whose square preview/stage mismatches rectangular canvas.json sizes (2.6)
 *
 * Usage:
 *   node tools/catalog/merchize-audit.mjs [--write] [--strict] [--out logs/merchize-onboarding]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expandTemplateVariants, parseCsvFile } from "./lib.mjs"

const ROOT_DEFAULT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

function csvCell(val) {
  const s = String(val ?? "")
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function auditMerchizeReadiness(rootDir = ROOT_DEFAULT) {
  const dataDir = join(rootDir, "data")
  const templatesDir = join(dataDir, "templates")
  const designsDir = join(dataDir, "designs")
  const merchizeCsvPath = join(dataDir, "suppliers/sources/merchize.csv")
  const suppliersJsonPath = join(dataDir, "suppliers/suppliers.json")
  const merchizeMapPath = join(
    rootDir,
    "apps/backend/src/modules/fulfil/adapters/merchize-map.ts"
  )

  const mapSource = existsSync(merchizeMapPath) ? readFileSync(merchizeMapPath, "utf8") : ""
  const unverifiedMatches = mapSource.match(/status:\s*"UNVERIFIED",\s*\r?\n\s*note:/g)
  const unverifiedApiFields = unverifiedMatches ? unverifiedMatches.length : 0

  const suppliers = existsSync(suppliersJsonPath)
    ? JSON.parse(readFileSync(suppliersJsonPath, "utf8"))
    : []
  const merchizeSupplier = Array.isArray(suppliers)
    ? suppliers.find((s) => s.code === "merchize") || null
    : null

  const csvRows = existsSync(merchizeCsvPath) ? parseCsvFile(merchizeCsvPath).rows : []
  const csvByTemplate = new Map()
  let placeholderRows = 0
  for (const row of csvRows) {
    const tpl = String(row.record.template || "").trim()
    if (!csvByTemplate.has(tpl)) csvByTemplate.set(tpl, [])
    csvByTemplate.get(tpl).push(row.record)
    if (String(row.record.placeholder || "").toLowerCase() === "true") {
      placeholderRows += 1
    }
  }

  const templateFiles = existsSync(templatesDir)
    ? readdirSync(templatesDir).filter((f) => f.endsWith(".json")).sort()
    : []

  const templates = []
  const templatesMissingPerSizePrintArea = []
  for (const file of templateFiles) {
    const tpl = JSON.parse(readFileSync(join(templatesDir, file), "utf8"))
    const variants = expandTemplateVariants(tpl.option_axes || [])
  const hasSizeAxis = Array.isArray(tpl.option_axes) && tpl.option_axes.some((a) => a?.name === "Size")
    const hasPerSize = Boolean(
      tpl.print_area &&
        typeof tpl.print_area === "object" &&
        tpl.print_area.sizes &&
        Object.keys(tpl.print_area.sizes).length > 0
    )
    const rowsForTpl = csvByTemplate.get(tpl.handle) || []
    const placeholderForTpl = rowsForTpl.filter(
      (r) => String(r.placeholder || "").toLowerCase() === "true"
    ).length
    if (hasSizeAxis && !hasPerSize) {
      templatesMissingPerSizePrintArea.push(tpl.handle)
    }
    templates.push({
      handle: tpl.handle,
      name: tpl.name,
      variant_count: variants.length,
      has_per_size_print_area: hasPerSize,
      merchize_rows: rowsForTpl.length,
      merchize_placeholder_rows: placeholderForTpl,
    })
  }

  const designFiles = existsSync(designsDir)
    ? readdirSync(designsDir).filter((f) => f.endsWith(".json")).sort()
    : []
  const canvasRatioMismatches = []
  for (const file of designFiles) {
    const parsed = JSON.parse(readFileSync(join(designsDir, file), "utf8"))
    const list = Array.isArray(parsed) ? parsed : parsed.designs || []
    for (const d of list) {
      if (d.status !== "ready" || !Array.isArray(d.templates) || !d.templates.includes("canvas")) {
        continue
      }
      const ratio = Number(d.overrides?.stage?.ratio ?? 1)
      if (ratio === 1) {
        canvasRatioMismatches.push({
          uid: d.uid,
          title: d.title,
          file: `data/designs/${file}`,
          stage_ratio: ratio,
          issue: "Published canvas design uses 1:1 square stage vs rectangular canvas.json sizes (8x10, 12x16, 16x20).",
        })
      }
    }
  }

  return {
    unverified_api_fields: unverifiedApiFields,
    merchize_supplier_mode: merchizeSupplier?.mode ?? "missing",
    total_templates: templates.length,
    templates_missing_per_size_print_area: templatesMissingPerSizePrintArea,
    merchize_csv_rows: csvRows.length,
    merchize_placeholder_rows: placeholderRows,
    canvas_ratio_mismatches: canvasRatioMismatches,
    templates,
    onboarding_csv_rows: csvRows.map((r) => r.record),
  }
}

export function formatOnboardingSkuTemplateCsv(records) {
  const header = [
    "template",
    "option_values",
    "current_placeholder_sku",
    "real_merchize_sku",
    "real_cost_usd",
    "real_prod_min_days",
    "real_prod_max_days",
    "real_ship_from",
    "active_for_launch",
  ]
  const lines = [header.join(",")]
  for (const r of records) {
    lines.push(
      [
        r.template,
        r.option_values,
        r.supplier_sku,
        "",
        r.cost,
        r.production_min,
        r.production_max,
        r.ship_from,
        r.active,
      ]
        .map(csvCell)
        .join(",")
    )
  }
  return `${lines.join("\n")}\n`
}

const isCli =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isCli) {
  const write = process.argv.includes("--write")
  const strict = process.argv.includes("--strict")
  const outIdx = process.argv.indexOf("--out")
  const outDir = resolve(
    ROOT_DEFAULT,
    outIdx > 0 && process.argv[outIdx + 1]
      ? process.argv[outIdx + 1]
      : "logs/merchize-onboarding"
  )

  const report = auditMerchizeReadiness(ROOT_DEFAULT)

  if (write) {
    mkdirSync(outDir, { recursive: true })
    const { onboarding_csv_rows: csvRecords, ...jsonReport } = report
    writeFileSync(
      join(outDir, "audit-report.json"),
      `${JSON.stringify(jsonReport, null, 2)}\n`,
      "utf8"
    )
    writeFileSync(
      join(outDir, "merchize-sku-template.csv"),
      formatOnboardingSkuTemplateCsv(csvRecords),
      "utf8"
    )
  }

  console.log(
    `MERCHIZE_AUDIT: templates=${report.total_templates} missing_per_size=${report.templates_missing_per_size_print_area.length} (${report.templates_missing_per_size_print_area.join(", ")}) merchize_rows=${report.merchize_csv_rows} placeholder_rows=${report.merchize_placeholder_rows} unverified_api=${report.unverified_api_fields} canvas_mismatches=${report.canvas_ratio_mismatches.length}`
  )
  if (write) {
    console.log(`MERCHIZE_AUDIT_WRITTEN: ${outDir}`)
  }

  if (
    strict &&
    (report.unverified_api_fields > 0 || report.merchize_placeholder_rows > 0)
  ) {
    process.exit(1)
  }
}
