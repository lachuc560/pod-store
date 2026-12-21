import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { parse as parseCsvSync } from "csv-parse/sync"

export const MAX_CSV_BYTES = 5 * 1024 * 1024
export const MAX_CSV_ROWS = 50_000

export interface CategoryTypeDef {
  type: string
  name: string
  slug: string
}

export interface CategoryGroupDef {
  name: string
  slug: string
  description?: string
  types: CategoryTypeDef[]
}

export interface CategoriesData {
  groups: CategoryGroupDef[]
}

export interface OptionAxis {
  name: string
  values: string[]
}

export interface TemplatePricing {
  currency: string
  base_price: number
  option_deltas?: Record<string, Record<string, number>>
}

export interface TemplateGalleryItem {
  url: string
  alt: string
  kind?: string
}

export interface TemplateData {
  handle: string
  version: number
  name: string
  product_type: string
  category_path: string
  print_area: Record<string, unknown>
  option_axes: OptionAxis[]
  pricing: TemplatePricing
  size_chart: Record<string, unknown> | null
  gallery?: TemplateGalleryItem[] | null
  personaliser_config: Record<string, unknown>
}

export interface SupplierData {
  code: string
  name: string
  adapter_key: string
  mode?: "dry-run" | "manual" | "live"
  active: boolean
  ship_from_countries: string[]
}

export interface SupplySourceData {
  template_handle: string
  variant_option_values: Record<string, string>
  variant_key: string
  supplier_code: string
  supplier_sku: string
  cost_minor: number
  currency: string
  production_days_min: number
  production_days_max: number
  ship_from_country: string
  destination_countries: string[]
  priority: number
  active: boolean
  supplier_active: boolean
  placeholder: boolean
}

export interface DesignTags {
  recipient: string[]
  occasion: string[]
  interest: string[]
  style: string[]
}

export interface DesignData {
  uid: string
  title: string
  pitch: string
  templates: string[]
  price?: number | null
  compare_at_price?: number | null
  tags: DesignTags
  art_image_paths: string[]
  print_art?: Record<string, string> | null
  print_mode?: "art-and-text" | "text-only"
  sample_values: Record<string, unknown> | null
  overrides: Record<string, unknown> | null
  status: "draft" | "ready"
  demo?: boolean
}

export interface LoadedCatalog {
  categories: CategoriesData
  templates: TemplateData[]
  suppliers: SupplierData[]
  supplySources: SupplySourceData[]
  designs: DesignData[]
}

export function slugify(input: string): string {
  return String(input)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

export function buildProductHandle(designUid: string, templateHandle: string): string {
  return `${designUid}-${templateHandle}`
}

export function buildVariantSku(
  designUid: string,
  templateHandle: string,
  optionAxes: OptionAxis[],
  combo: Record<string, string>
): string {
  const parts = optionAxes.map((axis) => slugify(combo[axis.name] ?? "").toUpperCase())
  return `POD-${slugify(designUid).toUpperCase()}-${slugify(templateHandle).toUpperCase()}-${parts.join("-")}`
}

export function buildVariantKey(optionValues: Record<string, string>): string {
  return Object.entries(optionValues)
    .map(([k, v]) => [k.trim(), v.trim()] as const)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("|")
}

export function expandTemplateVariants(axes: OptionAxis[]): Record<string, string>[] {
  let combos: Record<string, string>[] = [{}]
  for (const axis of axes) {
    const next: Record<string, string>[] = []
    for (const combo of combos) {
      for (const value of axis.values) {
        next.push({ ...combo, [axis.name]: value })
      }
    }
    combos = next
  }
  return combos
}

export function parseStrictDecimalToMinor(raw: string): number {
  const text = String(raw ?? "").trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
    throw new Error(`Invalid decimal cost "${raw}"`)
  }
  const [wholePart, fracPart = ""] = text.split(".")
  const whole = Number.parseInt(wholePart, 10)
  const frac = Number.parseInt(fracPart.padEnd(2, "0"), 10)
  const minor = whole * 100 + frac
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new Error(`Cost must be positive (got "${raw}")`)
  }
  return minor
}

export function computeVariantPrice(
  template: TemplateData,
  design: DesignData,
  combo: Record<string, string>
): { amount: number; compareAt: number | null } {
  const basePrice =
    typeof design.price === "number" && design.price > 0
      ? design.price
      : template.pricing.base_price
  const deltas = template.pricing.option_deltas || {}
  let delta = 0
  for (const [axis, val] of Object.entries(combo)) {
    const axisDeltas = deltas[axis]
    if (axisDeltas && typeof axisDeltas[val] === "number") {
      delta += axisDeltas[val]
    }
  }
  const amount = Number((basePrice + delta).toFixed(2))
  const compareAt =
    typeof design.compare_at_price === "number" && design.compare_at_price > basePrice
      ? Number((design.compare_at_price + delta).toFixed(2))
      : null
  return { amount, compareAt }
}

function parseOptionValues(raw: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const part of raw.split(";")) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const idx = trimmed.indexOf("=")
    if (idx > 0) {
      result[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim()
    }
  }
  return result
}

export function resolveRepoDataDir(): string {
  if (process.env.CATALOG_DATA_DIR) {
    return resolve(process.env.CATALOG_DATA_DIR)
  }
  return resolve(process.cwd(), "../../data")
}

export function loadCatalogFromDir(dataDir = resolveRepoDataDir()): LoadedCatalog {
  const categories = JSON.parse(
    readFileSync(join(dataDir, "categories.json"), "utf8")
  ) as CategoriesData

  const tplDir = join(dataDir, "templates")
  const templates = readdirSync(tplDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(tplDir, f), "utf8")) as TemplateData)

  const suppliers = JSON.parse(
    readFileSync(join(dataDir, "suppliers/suppliers.json"), "utf8")
  ) as SupplierData[]
  const supplierByCode = new Map(suppliers.map((s) => [s.code, s]))

  const sourcesDir = join(dataDir, "suppliers/sources")
  const supplySources: SupplySourceData[] = []
  for (const file of readdirSync(sourcesDir).filter((f) => f.endsWith(".csv")).sort()) {
    const fullPath = join(sourcesDir, file)
    const st = statSync(fullPath)
    if (st.size > MAX_CSV_BYTES) {
      throw new Error(`CSV file ${file} exceeds ${MAX_CSV_BYTES} byte limit`)
    }
    const supplierCode = file.replace(/\.csv$/, "")
    const supplier = supplierByCode.get(supplierCode)
    const raw = readFileSync(fullPath, "utf8")
    const parsedRows = parseCsvSync(raw, {
      columns: false,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: false,
      relax_quotes: false,
      bom: true,
    }) as string[][]
    if (parsedRows.length < 2) continue
    if (parsedRows.length - 1 > MAX_CSV_ROWS) {
      throw new Error(`CSV file ${file} exceeds ${MAX_CSV_ROWS} row limit`)
    }
    const headers = parsedRows[0].map((h) => h.trim())
    for (let i = 1; i < parsedRows.length; i += 1) {
      const cells = parsedRows[i]
      const row: Record<string, string> = {}
      for (let c = 0; c < headers.length; c += 1) {
        row[headers[c]] = cells[c] ?? ""
      }
      const optionValues = parseOptionValues(row.option_values || "")
      supplySources.push({
        template_handle: row.template,
        variant_option_values: optionValues,
        variant_key: buildVariantKey(optionValues),
        supplier_code: supplierCode,
        supplier_sku: row.supplier_sku,
        cost_minor: parseStrictDecimalToMinor(row.cost),
        currency: row.currency,
        production_days_min: Number.parseInt(row.production_min, 10),
        production_days_max: Number.parseInt(row.production_max, 10),
        ship_from_country: row.ship_from,
        destination_countries: (row.destinations || "")
          .split("|")
          .map((s) => s.trim())
          .filter(Boolean),
        priority: Number.parseInt(row.priority, 10),
        active: row.active === "true",
        supplier_active: Boolean(supplier?.active ?? false),
        placeholder: row.placeholder === "true",
      })
    }
  }

  const designsDir = join(dataDir, "designs")
  const designs: DesignData[] = []
  for (const file of readdirSync(designsDir).filter((f) => f.endsWith(".json")).sort()) {
    const entries = JSON.parse(readFileSync(join(designsDir, file), "utf8")) as DesignData[]
    designs.push(...entries)
  }

  return {
    categories,
    templates,
    suppliers,
    supplySources,
    designs,
  }
}
