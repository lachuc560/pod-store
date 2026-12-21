import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { sanitizePayloadForStorage } from "../state-machine"
import type {
  FulfilAdapter,
  FulfilAdapterCapabilities,
  FulfilCancelResult,
  FulfilIdempotencyLookupResult,
  FulfilQuoteLine,
  FulfilQuoteResult,
  FulfilRequestStatus,
  FulfilStatusContext,
  FulfilStatusResult,
  FulfilSubmitRequest,
  FulfilSubmitResult,
} from "./types"

export interface DryRunAdapterOptions {
  logDir?: string
  stepIntervalMs?: number
  env?: Record<string, string | undefined>
}

export class DryRunRefusedInProductionError extends Error {
  readonly code = "dry_run_refused_in_production"
  constructor() {
    super(
      "Dry-run fulfillment adapter refuses real orders when NODE_ENV=production unless ALLOW_DRY_FULFIL=1."
    )
    this.name = "DryRunRefusedInProductionError"
  }
}

function safeSlug(input: string): string {
  return (
    String(input || "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "item"
  )
}

export function resolveFulfilLogDir(customDir?: string): string {
  if (customDir && customDir.trim()) return resolve(customDir.trim())
  if (process.env.FULFIL_LOG_DIR && process.env.FULFIL_LOG_DIR.trim()) {
    return resolve(process.env.FULFIL_LOG_DIR.trim())
  }
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) {
    return resolve(cwd, "../../logs/fulfil")
  }
  return resolve(cwd, "logs/fulfil")
}

/**
 * F8/F17: Durable private data root (`/app/data/private` in production container).
 * When PRIVATE_DATA_ROOT is set, print files, private assets, and manual bundles live under
 * that single durable named volume rather than under disposable `logs/`.
 */
export function resolvePrivateDataRoot(
  env: Record<string, string | undefined> = process.env
): string | null {
  const raw = env.PRIVATE_DATA_ROOT?.trim()
  return raw ? resolve(raw) : null
}

export function resolvePrivatePrintDir(
  customDir?: string,
  env: Record<string, string | undefined> = process.env
): string {
  if (customDir && customDir.trim()) return resolve(customDir.trim())
  const root = resolvePrivateDataRoot(env)
  if (root) return join(root, "print")
  return join(resolveFulfilLogDir(), "print")
}

export function resolvePrivateFulfilAssetsDir(
  env: Record<string, string | undefined> = process.env
): string {
  const root = resolvePrivateDataRoot(env)
  if (root) return join(root, "private")
  return join(resolveFulfilLogDir(), "private")
}

export function resolveManualBundlesDir(
  customDir?: string,
  env: Record<string, string | undefined> = process.env
): string {
  if (customDir && customDir.trim()) return join(resolve(customDir.trim()), "manual")
  const root = resolvePrivateDataRoot(env)
  if (root) return join(root, "manual")
  return join(resolveFulfilLogDir(), "manual")
}

function getStepIntervalMs(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 0) {
    return explicit
  }
  const fromEnv = Number.parseInt(process.env.FULFIL_DRY_RUN_STEP_MS || "", 10)
  if (Number.isFinite(fromEnv) && fromEnv >= 0) return fromEnv
  return 30_000
}

export function deterministicDryTrackingNumber(reference: string): string {
  const hash = createHash("sha256").update(reference, "utf8").digest("hex").slice(0, 12).toUpperCase()
  return `DRYTRK${hash}`
}

export class DryRunFulfilAdapter implements FulfilAdapter {
  readonly key = "dry-run"
  private readonly options: DryRunAdapterOptions
  private readonly cancelledRefs = new Set<string>()
  private readonly submittedTimes = new Map<string, number>()
  private readonly byIdempotencyKey = new Map<
    string,
    { reference: string; status: FulfilRequestStatus }
  >()

  constructor(options: DryRunAdapterOptions = {}) {
    this.options = options
  }

  capabilities(): FulfilAdapterCapabilities {
    return {
      key: this.key,
      label: "Dry-Run Simulator",
      supports_api: false,
      supports_quote: true,
      supports_status_poll: true,
      supports_cancel: true,
      supports_manual_export: false,
      supports_idempotency_lookup: true,
      lookupIsAuthoritative: true,
      is_dry_run: true,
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
      supplier_code: "dry-run",
      currency,
      total_cost_minor: total,
      estimated_production_days_min: minDays,
      estimated_production_days_max: maxDays,
      lines: quoted,
    }
  }

  async submit(request: FulfilSubmitRequest): Promise<FulfilSubmitResult> {
    const env = this.options.env ?? process.env
    // Item 9 (R10): refuse real orders in production unless ALLOW_DRY_FULFIL=1
    if (env.NODE_ENV === "production" && env.ALLOW_DRY_FULFIL !== "1") {
      throw new DryRunRefusedInProductionError()
    }

    const shortHash = createHash("sha256")
      .update(request.idempotency_key, "utf8")
      .digest("hex")
      .slice(0, 8)
    const reference = `dry_${safeSlug(request.supplier_code)}_${safeSlug(request.order_number || request.order_id)}_g${request.generation || 1}_${shortHash}`
    const submittedAt = new Date().toISOString()

    const rawPayload: Record<string, unknown> = {
      dry_run: true,
      reference,
      request_id: request.request_id,
      generation: request.generation || 1,
      idempotency_key: request.idempotency_key,
      order_id: request.order_id,
      order_number: request.order_number,
      supplier_code: request.supplier_code,
      ship_from_country: request.ship_from_country,
      customer_email: request.customer_email,
      shipping_address: request.shipping_address,
      lines: request.lines.map((l) => ({
        line_item_id: l.line_item_id,
        title: l.title,
        variant_title: l.variant_title,
        template_handle: l.template_handle,
        variant_key: l.variant_key,
        supplier_sku: l.supplier_sku,
        quantity: l.quantity,
        unit_cost_minor: l.unit_cost_minor,
        currency: l.currency,
        print_file_url: l.print_file_url,
        print_dimensions_px:
          l.print_width_px && l.print_height_px
            ? { width: l.print_width_px, height: l.print_height_px }
            : null,
        photo_signed_urls: l.photo_signed_urls,
        personalisation_answers: l.personalisation_answers,
      })),
      submitted_at: submittedAt,
    }

    // Item 24 (R31): sanitize PII & replace signed links with bare asset keys before writing log
    const sanitizedPayload = sanitizePayloadForStorage(rawPayload, {
      isFixtureOrder: request.is_fixture_order,
      env,
    })

    const dir = resolveFulfilLogDir(this.options.logDir)
    mkdirSync(dir, { recursive: true })
    const orderSlug = safeSlug(request.order_number || request.order_id)
    const supplierSlug = safeSlug(request.supplier_code)
    const reqSlug = safeSlug(request.request_id)
    const gen = request.generation || 1
    // Item 21 (R41): name payload log with request id & generation so nothing is overwritten
    const filename = `${orderSlug}-${supplierSlug}-${reqSlug}-g${gen}.json`
    const payloadPath = join(dir, filename)
    writeFileSync(payloadPath, `${JSON.stringify(sanitizedPayload, null, 2)}\n`, "utf8")

    this.submittedTimes.set(reference, Date.now())
    this.byIdempotencyKey.set(request.idempotency_key, { reference, status: "submitted" })

    return {
      reference,
      status: "submitted",
      dry_run: true,
      payload: sanitizedPayload,
      payload_log_path: payloadPath,
      submitted_at: submittedAt,
    }
  }

  async findByIdempotencyKey(
    idempotencyKey: string
  ): Promise<FulfilIdempotencyLookupResult> {
    const cached = this.byIdempotencyKey.get(idempotencyKey)
    if (cached) {
      return {
        outcome: "found",
        reference: cached.reference,
        status: this.cancelledRefs.has(cached.reference) ? "cancelled" : cached.status,
      }
    }

    const dir = resolveFulfilLogDir(this.options.logDir)
    if (existsSync(dir)) {
      for (const file of readdirSync(dir)) {
        if (!file.endsWith(".json")) continue
        try {
          const parsed = JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>
          if (parsed.idempotency_key === idempotencyKey && typeof parsed.reference === "string") {
            return {
              outcome: "found",
              reference: parsed.reference,
              status: "submitted",
              raw: parsed,
            }
          }
        } catch {
          // ignore unreadable log files
        }
      }
    }

    return { outcome: "not_found" }
  }

  async status(reference: string, context: FulfilStatusContext = {}): Promise<FulfilStatusResult> {
    if (this.cancelledRefs.has(reference) || context.current_status === "cancelled") {
      return {
        reference,
        status: "cancelled",
        raw: { dry_run: true, state: "cancelled" },
      }
    }

    const env = context.env ?? this.options.env ?? process.env
    // Item 9 (R10): in production, dry-run timer NEVER emits shipped or delivered states
    if (env.NODE_ENV === "production") {
      return {
        reference,
        status:
          context.current_status === "in_production" ? "in_production" : "submitted",
        tracking_carrier: null,
        tracking_number: null,
        tracking_url: null,
        shipped_at: null,
        delivered_at: null,
        raw: {
          dry_run: true,
          production_timer_disabled: true,
        },
      }
    }

    const nowMs = context.nowMs ?? Date.now()
    const submittedMs =
      context.submitted_at instanceof Date
        ? context.submitted_at.getTime()
        : typeof context.submitted_at === "string"
          ? Date.parse(context.submitted_at)
          : this.submittedTimes.get(reference) ?? nowMs

    const stepMs = getStepIntervalMs(this.options.stepIntervalMs)
    const elapsed = Math.max(0, nowMs - (Number.isFinite(submittedMs) ? submittedMs : nowMs))

    let nextStatus: FulfilRequestStatus = "submitted"
    let trackingCarrier: string | null = context.tracking_carrier ?? null
    let trackingNumber: string | null = context.tracking_number ?? null
    let trackingUrl: string | null = context.tracking_url ?? null
    let shippedAt: string | null = null
    let deliveredAt: string | null = null

    if (stepMs > 0 && elapsed >= stepMs * 3) {
      nextStatus = "delivered"
      trackingCarrier = trackingCarrier || "USPS (Dry Run)"
      trackingNumber = trackingNumber || deterministicDryTrackingNumber(reference)
      trackingUrl = trackingUrl || `https://tracking.example.test/dry/${trackingNumber}`
      shippedAt = new Date(submittedMs + stepMs * 2).toISOString()
      deliveredAt = new Date(submittedMs + stepMs * 3).toISOString()
    } else if (stepMs > 0 && elapsed >= stepMs * 2) {
      nextStatus = "shipped"
      trackingCarrier = trackingCarrier || "USPS (Dry Run)"
      trackingNumber = trackingNumber || deterministicDryTrackingNumber(reference)
      trackingUrl = trackingUrl || `https://tracking.example.test/dry/${trackingNumber}`
      shippedAt = new Date(submittedMs + stepMs * 2).toISOString()
    } else if (stepMs > 0 && elapsed >= stepMs) {
      nextStatus = "in_production"
    }

    return {
      reference,
      status: nextStatus,
      tracking_carrier: trackingCarrier,
      tracking_number: trackingNumber,
      tracking_url: trackingUrl,
      shipped_at: shippedAt,
      delivered_at: deliveredAt,
      raw: {
        dry_run: true,
        elapsed_ms: elapsed,
        step_interval_ms: stepMs,
        computed_status: nextStatus,
      },
    }
  }

  async cancel(reference: string, context: FulfilStatusContext = {}): Promise<FulfilCancelResult> {
    if (context.current_status === "shipped" || context.current_status === "delivered") {
      return {
        reference,
        cancelled: false,
        reason: "Cannot cancel a shipment that has already shipped.",
      }
    }
    this.cancelledRefs.add(reference)
    return {
      reference,
      cancelled: true,
      reason: "Canceled in dry-run simulator.",
    }
  }
}
