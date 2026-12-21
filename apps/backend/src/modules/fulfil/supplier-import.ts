import { errorMessage } from "../../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { parse as parseCsvSync } from "csv-parse/sync"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { buildVariantKey } from "../../lib/catalog-data"
import { POD_MODULE } from "../pod"
import type PodModuleService from "../pod/service"
import { listRegisteredAdapterKeys } from "./adapters/registry"
import { resolveRepoDataDir } from "./print-builder"

interface SupplierFileRow {
  code: string
  name: string
  adapter_key: string
  mode: "dry-run" | "manual" | "live"
  active: boolean
  ship_from_countries: string[]
}

const ALLOWED_MODES = new Set(["dry-run", "manual", "live"])

interface ParsedSupplySourceRow {
  identity_key: string
  supplier_code: string
  template_handle: string
  variant_option_values: Record<string, string>
  variant_key: string
  supplier_sku: string
  cost_minor: number
  currency: string
  production_days_min: number
  production_days_max: number
  ship_from_country: string
  destination_countries: string[]
  priority: number
  active: boolean
  placeholder: boolean
}

export interface SupplierImportDiff {
  ok: boolean
  applied: boolean
  errors: string[]
  summary: {
    suppliers_created: number
    suppliers_updated: number
    suppliers_unchanged: number
    sources_created: number
    sources_updated: number
    sources_unchanged: number
    sources_deactivated: number
  }
  changes: Array<{
    entity: "supplier" | "supply_source"
    action: "create" | "update" | "deactivate"
    identity: string
    detail: string
  }>
}

const ALLOWED_CURRENCIES = new Set(["USD", "GBP", "CAD", "AUD", "EUR", "VND"])
const ISO_COUNTRY_RE = /^[A-Z]{2}$/
const CODE_RE = /^[a-z0-9-]+$/

function parseOptionValues(raw: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  const parts = raw
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length === 0) return null
  for (const part of parts) {
    const idx = part.indexOf("=")
    if (idx <= 0 || idx === part.length - 1) return null
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    if (!k || !v) return null
    out[k] = v
  }
  return out
}

function parseCostMinor(raw: string): number | null {
  const clean = String(raw || "").trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(clean)) return null
  const [w, f = ""] = clean.split(".")
  const minor = Number.parseInt(w, 10) * 100 + Number.parseInt(f.padEnd(2, "0"), 10)
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null
}

function sourceIdentity(
  supplierCode: string,
  templateHandle: string,
  variantKey: string,
  shipFrom: string
): string {
  return `${supplierCode}::${templateHandle}::${variantKey}::${shipFrom}`
}

export function readAndValidateSupplierDataFiles(dataDir?: string): {
  suppliers: SupplierFileRow[]
  sources: ParsedSupplySourceRow[]
  errors: string[]
} {
  const root = resolveRepoDataDir(dataDir)
  const errors: string[] = []
  const suppliers: SupplierFileRow[] = []
  const sources: ParsedSupplySourceRow[] = []
  const allowedAdapters = new Set(listRegisteredAdapterKeys())

  const suppliersPath = join(root, "suppliers/suppliers.json")
  if (!existsSync(suppliersPath)) {
    return { suppliers, sources, errors: [`Missing ${suppliersPath}`] }
  }

  let rawSuppliers: unknown
  try {
    rawSuppliers = JSON.parse(readFileSync(suppliersPath, "utf8"))
  } catch (err) {
    return {
      suppliers,
      sources,
      errors: [`Invalid JSON in suppliers.json: ${errorMessage(err)}`],
    }
  }

  if (!Array.isArray(rawSuppliers) || rawSuppliers.length === 0) {
    return { suppliers, sources, errors: ["suppliers.json must be a non-empty array"] }
  }

  const suppliersByCode = new Map<string, SupplierFileRow>()
  for (let i = 0; i < rawSuppliers.length; i += 1) {
    const row = rawSuppliers[i] as Record<string, unknown>
    const code = typeof row?.code === "string" ? row.code.trim() : ""
    const name = typeof row?.name === "string" ? row.name.trim() : ""
    const adapterKey = typeof row?.adapter_key === "string" ? row.adapter_key.trim() : ""
    const modeRaw = typeof row?.mode === "string" ? row.mode.trim() : ""
    const active = typeof row?.active === "boolean" ? row.active : null
    const shipFrom = Array.isArray(row?.ship_from_countries)
      ? row.ship_from_countries.map((c) => String(c).trim().toUpperCase())
      : []

    if (!CODE_RE.test(code)) errors.push(`suppliers.json[${i}]: invalid code "${code}"`)
    if (suppliersByCode.has(code)) errors.push(`suppliers.json[${i}]: duplicate code "${code}"`)
    if (!name) errors.push(`suppliers.json[${i}]: missing name`)
    if (!allowedAdapters.has(adapterKey)) {
      errors.push(`suppliers.json[${i}]: unknown adapter_key "${adapterKey}"`)
    }
    if (!ALLOWED_MODES.has(modeRaw)) {
      errors.push(`suppliers.json[${i}]: mode must be dry-run, manual, or live (got "${modeRaw}")`)
    }
    if (active === null) errors.push(`suppliers.json[${i}]: active must be boolean`)
    if (shipFrom.length === 0 || shipFrom.some((c) => !ISO_COUNTRY_RE.test(c))) {
      errors.push(`suppliers.json[${i}]: invalid ship_from_countries`)
    }

    if (code && name && active !== null && ALLOWED_MODES.has(modeRaw)) {
      const parsed: SupplierFileRow = {
        code,
        name,
        adapter_key: adapterKey,
        mode: modeRaw as "dry-run" | "manual" | "live",
        active,
        ship_from_countries: [...new Set(shipFrom)],
      }
      suppliersByCode.set(code, parsed)
      suppliers.push(parsed)
    }
  }

  const sourcesDir = join(root, "suppliers/sources")
  if (!existsSync(sourcesDir)) {
    errors.push(`Missing directory ${sourcesDir}`)
    return { suppliers, sources, errors }
  }

  const csvFiles = readdirSync(sourcesDir)
    .filter((f) => f.endsWith(".csv"))
    .sort()
  const seenIdentities = new Set<string>()

  for (const file of csvFiles) {
    const supplierCode = file.replace(/\.csv$/, "")
    const supplier = suppliersByCode.get(supplierCode)
    if (!supplier) {
      errors.push(`sources/${file}: references unknown supplier "${supplierCode}"`)
      continue
    }

    let records: Array<Record<string, string>>
    try {
      records = parseCsvSync(readFileSync(resolve(sourcesDir, file), "utf8"), {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        bom: true,
      }) as Array<Record<string, string>>
    } catch (err) {
      errors.push(`sources/${file}: CSV parse failed: ${errorMessage(err)}`)
      continue
    }

    for (let idx = 0; idx < records.length; idx += 1) {
      const r = records[idx]
      const rowNum = idx + 2
      const templateHandle = (r.template || "").trim()
      const optMap = parseOptionValues(r.option_values || "")
      const supplierSku = (r.supplier_sku || "").trim()
      const costMinor = parseCostMinor(r.cost || "")
      const currency = (r.currency || "").trim().toUpperCase()
      const prodMin = Number.parseInt(r.production_min || "", 10)
      const prodMax = Number.parseInt(r.production_max || "", 10)
      const shipFrom = (r.ship_from || "").trim().toUpperCase()
      const dests = (r.destinations || "")
        .split("|")
        .map((d) => d.trim().toUpperCase())
        .filter(Boolean)
      const priority = Number.parseInt(r.priority || "", 10)
      const active = r.active === "true" ? true : r.active === "false" ? false : null
      const placeholder = r.placeholder === "true" ? true : r.placeholder === "false" ? false : null

      if (!templateHandle) errors.push(`sources/${file} row ${rowNum}: missing template`)
      if (!optMap) errors.push(`sources/${file} row ${rowNum}: invalid option_values`)
      if (!supplierSku) errors.push(`sources/${file} row ${rowNum}: missing supplier_sku`)
      if (costMinor === null) errors.push(`sources/${file} row ${rowNum}: invalid cost "${r.cost}"`)
      if (!ALLOWED_CURRENCIES.has(currency)) errors.push(`sources/${file} row ${rowNum}: invalid currency "${currency}"`)
      if (!Number.isInteger(prodMin) || prodMin < 0 || prodMin > 60) {
        errors.push(`sources/${file} row ${rowNum}: invalid production_min`)
      }
      if (!Number.isInteger(prodMax) || prodMax < prodMin || prodMax > 60) {
        errors.push(`sources/${file} row ${rowNum}: invalid production_max`)
      }
      if (!ISO_COUNTRY_RE.test(shipFrom) || !supplier.ship_from_countries.includes(shipFrom)) {
        errors.push(`sources/${file} row ${rowNum}: ship_from "${shipFrom}" not in supplier ship_from_countries`)
      }
      if (dests.length === 0 || dests.some((d) => !ISO_COUNTRY_RE.test(d))) {
        errors.push(`sources/${file} row ${rowNum}: invalid destinations`)
      }
      if (!Number.isInteger(priority) || priority < 1 || priority > 99) {
        errors.push(`sources/${file} row ${rowNum}: invalid priority`)
      }
      if (active === null) errors.push(`sources/${file} row ${rowNum}: active must be true or false`)
      if (placeholder === null) errors.push(`sources/${file} row ${rowNum}: placeholder must be true or false`)

      if (optMap && costMinor !== null && active !== null && placeholder !== null) {
        const variantKey = buildVariantKey(optMap)
        const idKey = sourceIdentity(supplierCode, templateHandle, variantKey, shipFrom)
        if (seenIdentities.has(idKey)) {
          errors.push(`sources/${file} row ${rowNum}: duplicate supply source identity ${idKey}`)
        } else {
          seenIdentities.add(idKey)
          sources.push({
            identity_key: idKey,
            supplier_code: supplierCode,
            template_handle: templateHandle,
            variant_option_values: optMap,
            variant_key: variantKey,
            supplier_sku: supplierSku,
            cost_minor: costMinor,
            currency,
            production_days_min: prodMin,
            production_days_max: prodMax,
            ship_from_country: shipFrom,
            destination_countries: dests,
            priority,
            active,
            placeholder,
          })
        }
      }
    }
  }

  return { suppliers, sources, errors }
}

/**
 * Computes a dry-run diff for `data/suppliers/` against the live database, and applies it
 * idempotently when `options.apply === true` and validation passes.
 */
export async function runSupplierDataImport(
  container: Pick<MedusaContainer, "resolve">,
  options: { apply?: boolean; dataDir?: string } = {}
): Promise<SupplierImportDiff> {
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const { suppliers, sources, errors } = readAndValidateSupplierDataFiles(options.dataDir)

  const summary = {
    suppliers_created: 0,
    suppliers_updated: 0,
    suppliers_unchanged: 0,
    sources_created: 0,
    sources_updated: 0,
    sources_unchanged: 0,
    sources_deactivated: 0,
  }
  const changes: SupplierImportDiff["changes"] = []

  if (errors.length > 0) {
    return { ok: false, applied: false, errors, summary, changes }
  }

  const existingSuppliers = await podService.listAllPodSuppliers()
  const existingSupByCode = new Map(existingSuppliers.map((s) => [s.code, s]))

  for (const sup of suppliers) {
    const prev = existingSupByCode.get(sup.code)
    if (!prev) {
      summary.suppliers_created += 1
      changes.push({
        entity: "supplier",
        action: "create",
        identity: sup.code,
        detail: `${sup.name} (${sup.adapter_key})`,
      })
      if (options.apply) {
        await podService.createPodSuppliers({
          code: sup.code,
          name: sup.name,
          adapter_key: sup.adapter_key,
          mode: sup.mode,
          active: sup.active,
          ship_from_countries: sup.ship_from_countries as unknown as Record<string, unknown>,
        })
      }
    } else {
      const prevShips = Array.isArray(prev.ship_from_countries)
        ? JSON.stringify([...(prev.ship_from_countries as string[])].sort())
        : "[]"
      const nextShips = JSON.stringify([...sup.ship_from_countries].sort())
      const changed =
        prev.name !== sup.name ||
        prev.adapter_key !== sup.adapter_key ||
        prev.mode !== sup.mode ||
        Boolean(prev.active) !== sup.active ||
        prevShips !== nextShips

      if (changed) {
        summary.suppliers_updated += 1
        changes.push({
          entity: "supplier",
          action: "update",
          identity: sup.code,
          detail: `adapter=${sup.adapter_key}, mode=${sup.mode}, active=${sup.active}`,
        })
        if (options.apply) {
          await podService.updatePodSuppliers({
            id: prev.id,
            code: sup.code,
            name: sup.name,
            adapter_key: sup.adapter_key,
            mode: sup.mode,
            active: sup.active,
            ship_from_countries: sup.ship_from_countries as unknown as Record<string, unknown>,
          })
        }
      } else {
        summary.suppliers_unchanged += 1
      }
    }
  }

  const existingSources = await podService.listAllSupplySourcesForTemplates()
  const existingByIdentity = new Map(
    existingSources.map((s) => [
      sourceIdentity(s.supplier_code, s.template_handle, s.variant_key, s.ship_from_country),
      s,
    ])
  )
  const incomingIdentities = new Set(sources.map((s) => s.identity_key))

  for (const src of sources) {
    const prev = existingByIdentity.get(src.identity_key)
    if (!prev) {
      summary.sources_created += 1
      if (changes.length < 150) {
        changes.push({
          entity: "supply_source",
          action: "create",
          identity: src.identity_key,
          detail: `SKU ${src.supplier_sku}, cost ${(src.cost_minor / 100).toFixed(2)} ${src.currency}`,
        })
      }
      if (options.apply) {
        await podService.createPodSupplySources({
          template_handle: src.template_handle,
          variant_option_values: src.variant_option_values,
          variant_key: src.variant_key,
          supplier_code: src.supplier_code,
          supplier_sku: src.supplier_sku,
          cost_minor: src.cost_minor,
          currency: src.currency,
          production_days_min: src.production_days_min,
          production_days_max: src.production_days_max,
          ship_from_country: src.ship_from_country,
          destination_countries: src.destination_countries as unknown as Record<string, unknown>,
          priority: src.priority,
          active: src.active,
          placeholder: src.placeholder,
        })
      }
    } else {
      const prevDests = JSON.stringify([...(prev.destination_countries || [])].sort())
      const nextDests = JSON.stringify([...src.destination_countries].sort())
      const changed =
        prev.supplier_sku !== src.supplier_sku ||
        Number(prev.cost_minor) !== src.cost_minor ||
        prev.currency !== src.currency ||
        prev.production_days_min !== src.production_days_min ||
        prev.production_days_max !== src.production_days_max ||
        prevDests !== nextDests ||
        prev.priority !== src.priority ||
        Boolean(prev.active) !== src.active ||
        Boolean(prev.placeholder) !== src.placeholder

      if (changed) {
        summary.sources_updated += 1
        if (changes.length < 150) {
          changes.push({
            entity: "supply_source",
            action: "update",
            identity: src.identity_key,
            detail: `cost ${(prev.cost_minor / 100).toFixed(2)} -> ${(src.cost_minor / 100).toFixed(2)} ${src.currency}, p${prev.priority} -> p${src.priority}`,
          })
        }
        if (options.apply && prev.id) {
          await podService.updatePodSupplySources({
            id: prev.id,
            supplier_sku: src.supplier_sku,
            cost_minor: src.cost_minor,
            currency: src.currency,
            production_days_min: src.production_days_min,
            production_days_max: src.production_days_max,
            destination_countries: src.destination_countries as unknown as Record<string, unknown>,
            priority: src.priority,
            active: src.active,
            placeholder: src.placeholder,
          })
        }
      } else {
        summary.sources_unchanged += 1
      }
    }
  }

  for (const [idKey, prev] of existingByIdentity.entries()) {
    if (!incomingIdentities.has(idKey) && prev.active) {
      summary.sources_deactivated += 1
      if (changes.length < 150) {
        changes.push({
          entity: "supply_source",
          action: "deactivate",
          identity: idKey,
          detail: "Removed from supplier CSV",
        })
      }
      if (options.apply && prev.id) {
        await podService.updatePodSupplySources({ id: prev.id, active: false })
      }
    }
  }

  return {
    ok: true,
    applied: Boolean(options.apply),
    errors: [],
    summary,
    changes,
  }
}
