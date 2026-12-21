import { parse as parseCsvSync } from "csv-parse/sync"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { sanitizePayloadForStorage } from "../state-machine"
import { resolveFulfilLogDir, resolveManualBundlesDir } from "./dry-run"
import type {
  FulfilAdapter,
  FulfilAdapterCapabilities,
  FulfilCancelResult,
  FulfilIdempotencyLookupResult,
  FulfilQuoteLine,
  FulfilQuoteResult,
  FulfilStatusContext,
  FulfilStatusResult,
  FulfilSubmitRequest,
  FulfilSubmitResult,
} from "./types"

export interface ManualAdapterOptions {
  logDir?: string
  env?: Record<string, string | undefined>
}

export interface ManualTrackingImportRow {
  reference?: string
  request_id?: string
  order_number?: string
  supplier_code?: string
  carrier: string
  tracking_number: string
  tracking_url?: string | null
}

function safeSlug(input: string): string {
  return (
    String(input || "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "item"
  )
}

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/

/**
 * Item 25 (R32): Prefix every CSV cell starting with =, +, -, @, tab, or CR with a single quote
 * to neutralize spreadsheet formula injection, then quote per RFC 4180 when needed.
 */
export function csvCell(value: unknown): string {
  let str = String(value ?? "")
  if (FORMULA_TRIGGER_RE.test(str)) {
    str = `'${str}`
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export const MANUAL_EXPORT_HEADERS = [
  "request_reference",
  "order_number",
  "order_id",
  "supplier_code",
  "ship_from_country",
  "line_item_id",
  "supplier_sku",
  "product_title",
  "variant_title",
  "quantity",
  "recipient_name",
  "address_1",
  "address_2",
  "city",
  "province",
  "postal_code",
  "country_code",
  "phone",
  "customer_email",
  "print_file_filename",
  "print_file_url",
  "personalisation_summary",
] as const

export function buildManualExportCsv(
  reference: string,
  request: FulfilSubmitRequest,
  printFileNames: Record<string, string>
): string {
  const addr = request.shipping_address
  const recipient = `${addr.first_name || ""} ${addr.last_name || ""}`.trim()
  const lines: string[] = [MANUAL_EXPORT_HEADERS.join(",")]

  for (const line of request.lines) {
    const summary = line.personalisation_answers.map((a) => `${a.label}: ${a.value}`).join(" | ")
    const row = [
      reference,
      request.order_number,
      request.order_id,
      request.supplier_code,
      request.ship_from_country,
      line.line_item_id,
      line.supplier_sku,
      line.title,
      line.variant_title || "",
      line.quantity,
      recipient,
      addr.address_1,
      addr.address_2 || "",
      addr.city,
      addr.province || "",
      addr.postal_code,
      addr.country_code,
      addr.phone || "",
      request.customer_email,
      printFileNames[line.line_item_id] || "",
      line.print_file_url || "",
      summary,
    ]
    lines.push(row.map(csvCell).join(","))
  }

  return `${lines.join("\n")}\n`
}

export function parseManualTrackingImportCsv(csvText: string): ManualTrackingImportRow[] {
  const records = parseCsvSync(csvText, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Array<Record<string, string>>

  const rows: ManualTrackingImportRow[] = []
  for (const rec of records) {
    const trackingNumber = (rec.tracking_number || rec.tracking || "").trim()
    if (!trackingNumber) continue
    const carrier = (rec.carrier || rec.tracking_carrier || "Manual Carrier").trim()
    rows.push({
      reference:
        (rec.reference || rec.request_reference || rec.supplier_reference || "").trim() || undefined,
      request_id: (rec.request_id || "").trim() || undefined,
      order_number: (rec.order_number || "").trim() || undefined,
      supplier_code: (rec.supplier_code || "").trim() || undefined,
      carrier,
      tracking_number: trackingNumber,
      tracking_url: (rec.tracking_url || "").trim() || null,
    })
  }
  return rows
}

export class ManualFulfilAdapter implements FulfilAdapter {
  readonly key = "manual"
  private readonly options: ManualAdapterOptions
  private readonly exportedByIdempotency = new Map<string, string>()

  constructor(options: ManualAdapterOptions = {}) {
    this.options = options
  }

  capabilities(): FulfilAdapterCapabilities {
    return {
      key: this.key,
      label: "Manual CSV & Print Bundle",
      supports_api: false,
      supports_quote: true,
      supports_status_poll: true,
      supports_cancel: true,
      supports_manual_export: true,
      supports_idempotency_lookup: true,
      lookupIsAuthoritative: false,
      is_dry_run: false,
      required_env_vars: [],
    }
  }

  async quote(lines: FulfilQuoteLine[]): Promise<FulfilQuoteResult> {
    const currency = lines[0]?.currency || "USD"
    let total = 0
    let minDays = 0
    let maxDays = 0
    const quoted = lines.map((l) => {
      const lineCost = l.unit_cost_minor * l.quantity
      total += lineCost
      minDays = Math.max(minDays, l.production_days_min)
      maxDays = Math.max(maxDays, l.production_days_max)
      return {
        line_item_id: l.line_item_id,
        supplier_sku: l.supplier_sku,
        unit_cost_minor: l.unit_cost_minor,
        line_cost_minor: lineCost,
      }
    })
    return {
      supplier_code: "manual",
      currency,
      total_cost_minor: total,
      estimated_production_days_min: minDays,
      estimated_production_days_max: maxDays,
      lines: quoted,
    }
  }

  async submit(request: FulfilSubmitRequest): Promise<FulfilSubmitResult> {
    const env = this.options.env ?? process.env
    const gen = request.generation || 1
    const shortHash = createHash("sha256")
      .update(request.idempotency_key, "utf8")
      .digest("hex")
      .slice(0, 8)
    const reference = `man_${safeSlug(request.supplier_code)}_${safeSlug(request.order_number || request.order_id)}_g${gen}_${shortHash}`
    const submittedAt = new Date().toISOString()

    const manualDir = resolveManualBundlesDir(this.options.logDir, env)
    const rootDir = resolveFulfilLogDir(this.options.logDir)
    const orderSlug = safeSlug(request.order_number || request.order_id)
    const supplierSlug = safeSlug(request.supplier_code)
    const reqSlug = safeSlug(request.request_id)
    // Item 21 (R41): name manual bundle, CSV, and payload log with request id & generation
    const baseName = `${orderSlug}-${supplierSlug}-${reqSlug}-g${gen}`
    const bundleDir = join(manualDir, `${baseName}-bundle`)
    mkdirSync(bundleDir, { recursive: true })

    const printFileNames: Record<string, string> = {}
    const bundledFiles: Array<{ line_item_id: string; filename: string; key: string | null }> = []
    for (const line of request.lines) {
      if (line.print_file_local_path && existsSync(line.print_file_local_path)) {
        const destName = `${safeSlug(line.line_item_id)}-${basename(line.print_file_local_path)}`
        copyFileSync(line.print_file_local_path, join(bundleDir, destName))
        printFileNames[line.line_item_id] = destName
        bundledFiles.push({
          line_item_id: line.line_item_id,
          filename: destName,
          key: line.print_file_key || null,
        })
      }
    }

    const csv = buildManualExportCsv(reference, request, printFileNames)
    const csvPath = join(manualDir, `${baseName}.csv`)
    writeFileSync(csvPath, csv, "utf8")
    writeFileSync(join(bundleDir, "order.csv"), csv, "utf8")

    const manifest = {
      reference,
      request_id: request.request_id,
      generation: gen,
      idempotency_key: request.idempotency_key,
      order_id: request.order_id,
      order_number: request.order_number,
      supplier_code: request.supplier_code,
      ship_from_country: request.ship_from_country,
      created_at: submittedAt,
      csv_file: "order.csv",
      print_files: bundledFiles,
    }
    writeFileSync(join(bundleDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8")

    const payloadPath = join(rootDir, `${baseName}.json`)
    const rawPayload: Record<string, unknown> = {
      adapter: "manual",
      reference,
      request_id: request.request_id,
      generation: gen,
      idempotency_key: request.idempotency_key,
      order_id: request.order_id,
      order_number: request.order_number,
      supplier_code: request.supplier_code,
      ship_from_country: request.ship_from_country,
      csv_path: csvPath,
      bundle_dir: bundleDir,
      lines: request.lines,
      exported_at: submittedAt,
    }
    const sanitizedPayload = sanitizePayloadForStorage(rawPayload, {
      isFixtureOrder: request.is_fixture_order,
      env,
    })
    writeFileSync(payloadPath, `${JSON.stringify(sanitizedPayload, null, 2)}\n`, "utf8")

    this.exportedByIdempotency.set(request.idempotency_key, reference)

    // Item 18 (R25): manual export moves request to "exported", NOT "submitted"
    return {
      reference,
      status: "exported",
      dry_run: false,
      payload: sanitizedPayload,
      payload_log_path: payloadPath,
      manual_export_csv_path: csvPath,
      manual_bundle_dir: bundleDir,
      submitted_at: submittedAt,
    }
  }

  async findByIdempotencyKey(
    idempotencyKey: string
  ): Promise<FulfilIdempotencyLookupResult> {
    const cached = this.exportedByIdempotency.get(idempotencyKey)
    if (cached) {
      return { outcome: "found", reference: cached, status: "exported" }
    }
    const rootDir = resolveFulfilLogDir(this.options.logDir)
    if (existsSync(rootDir)) {
      for (const file of readdirSync(rootDir)) {
        if (!file.endsWith(".json")) continue
        try {
          const parsed = JSON.parse(readFileSync(join(rootDir, file), "utf8")) as Record<string, unknown>
          if (
            parsed.adapter === "manual" &&
            parsed.idempotency_key === idempotencyKey &&
            typeof parsed.reference === "string"
          ) {
            return { outcome: "found", reference: parsed.reference, status: "exported", raw: parsed }
          }
        } catch {
          // ignore
        }
      }
    }
    return { outcome: "not_found" }
  }

  async status(reference: string, context: FulfilStatusContext = {}): Promise<FulfilStatusResult> {
    return {
      reference,
      status: context.current_status || "exported",
      tracking_carrier: context.tracking_carrier ?? null,
      tracking_number: context.tracking_number ?? null,
      tracking_url: context.tracking_url ?? null,
      raw: {
        adapter: "manual",
        note: "Manual requests advance when upload is confirmed or tracking is imported in admin.",
      },
    }
  }

  async cancel(reference: string, context: FulfilStatusContext = {}): Promise<FulfilCancelResult> {
    if (context.current_status === "shipped" || context.current_status === "delivered") {
      return {
        reference,
        cancelled: false,
        reason: "Manual shipment has already shipped.",
      }
    }
    return {
      reference,
      cancelled: true,
      reason: "Marked canceled locally; ensure the manual export is not uploaded to the supplier.",
    }
  }
}
