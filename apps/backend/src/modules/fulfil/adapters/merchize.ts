// Merchize fulfilment adapter.
//
// Official documentation verified: 2026-12-22
//   - https://seller.merchize.com/a/api-documents (Seller Dashboard -> Integrations -> API -> Merchize API documentation)
//   - Live read-only verification performed against https://bo-group-1-2.merchize.com/duzok6s/bo-api
//
// All verified endpoints and field mappings live in `./merchize-map.ts`.
// Base URL and API key come strictly from environment variables (`MERCHIZE_API_BASE_URL` and
// `MERCHIZE_API_KEY`); this adapter refuses to construct or run when either is missing.

import {
  mapMerchizeCancelPayload,
  mapMerchizeCancelResponse,
  mapMerchizeStatusCode,
  mapMerchizeStatusResponse,
  mapMerchizeSubmitResponse,
  mapRequestToMerchizePayload,
  MERCHIZE_ENDPOINTS,
  MERCHIZE_UNVERIFIED_COUNT,
} from "./merchize-map"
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

export interface MerchizeAdapterConfig {
  baseUrl?: string
  apiKey?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  allowUnverified?: boolean
  unverifiedCountForTest?: number
}

export const MERCHIZE_REQUIRED_ENV_VARS = [
  "MERCHIZE_API_BASE_URL",
  "MERCHIZE_API_KEY",
] as const

export class MerchizeUnverifiedLiveError extends Error {
  readonly code = "merchize_unverified_mapping"
  constructor(count: number) {
    super(
      `Merchize adapter refused live mode: merchize-map.ts contains ${count} UNVERIFIED entries. Verify against Merchize API docs or set MERCHIZE_ALLOW_UNVERIFIED=1 explicitly.`
    )
    this.name = "MerchizeUnverifiedLiveError"
  }
}

export class MerchizeApiError extends Error {
  readonly statusCode: number
  readonly retryable: boolean
  readonly method: string
  readonly path: string
  readonly responseBody: Record<string, unknown>

  constructor(
    statusCode: number,
    method: string,
    path: string,
    responseBody: Record<string, unknown> = {}
  ) {
    const detail =
      typeof responseBody.message === "string" && responseBody.message.trim()
        ? `: ${responseBody.message.trim()}`
        : ""
    super(`Merchize API returned HTTP ${statusCode} for ${method} ${path}${detail}`)
    this.name = "MerchizeApiError"
    this.statusCode = statusCode
    this.retryable = statusCode === 429 || statusCode >= 500
    this.method = method
    this.path = path
    this.responseBody = responseBody
  }
}

export function isMerchizeConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(env.MERCHIZE_API_BASE_URL?.trim() && env.MERCHIZE_API_KEY?.trim())
}

export class MerchizeFulfilAdapter implements FulfilAdapter {
  readonly key = "merchize"
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(
    config: MerchizeAdapterConfig = {},
    env: Record<string, string | undefined> = process.env
  ) {
    const baseUrl = (config.baseUrl ?? env.MERCHIZE_API_BASE_URL ?? "").trim().replace(/\/+$/, "")
    const apiKey = (config.apiKey ?? env.MERCHIZE_API_KEY ?? "").trim()

    if (!baseUrl) {
      throw new Error(
        "Merchize adapter refused to start: missing required MERCHIZE_API_BASE_URL environment variable."
      )
    }
    if (!apiKey) {
      throw new Error(
        "Merchize adapter refused to start: missing required MERCHIZE_API_KEY environment variable."
      )
    }
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new Error(
        "Merchize adapter refused to start: MERCHIZE_API_BASE_URL must start with http:// or https://."
      )
    }

    const unverifiedCount = config.unverifiedCountForTest ?? MERCHIZE_UNVERIFIED_COUNT
    const allowUnverified =
      config.allowUnverified === true || env.MERCHIZE_ALLOW_UNVERIFIED === "1"
    if (unverifiedCount > 0 && !allowUnverified) {
      throw new MerchizeUnverifiedLiveError(unverifiedCount)
    }

    this.baseUrl = baseUrl
    this.apiKey = apiKey
    this.fetchImpl = config.fetchImpl ?? fetch
    this.timeoutMs = Math.min(Math.max(1, config.timeoutMs ?? 15_000), 30_000)
  }

  capabilities(): FulfilAdapterCapabilities {
    return {
      key: this.key,
      label: "Merchize API",
      supports_api: true,
      supports_quote: true,
      supports_status_poll: true,
      supports_cancel: true,
      supports_manual_export: false,
      supports_idempotency_lookup: true,
      lookupIsAuthoritative: false,
      is_dry_run: false,
      required_env_vars: [...MERCHIZE_REQUIRED_ENV_VARS],
    }
  }

  private async requestJson(
    method: "GET" | "POST",
    path: string,
    body?: unknown
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })

      const text = await res.text()
      let parsed: Record<string, unknown> = {}
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>
        } catch {
          parsed = { raw_text: text }
        }
      }

      if (!res.ok) {
        throw new MerchizeApiError(res.status, method, path, parsed)
      }
      return parsed
    } finally {
      clearTimeout(timer)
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
      supplier_code: "merchize",
      currency,
      total_cost_minor: total,
      estimated_production_days_min: minDays,
      estimated_production_days_max: maxDays,
      lines: quoted,
    }
  }

  async submit(request: FulfilSubmitRequest): Promise<FulfilSubmitResult> {
    const payload = mapRequestToMerchizePayload(request)
    const raw = await this.requestJson("POST", MERCHIZE_ENDPOINTS.createOrder, payload)
    const mapped = mapMerchizeSubmitResponse(raw)
    return {
      reference: mapped.reference,
      status: mapped.status,
      dry_run: false,
      payload: payload as unknown as Record<string, unknown>,
      submitted_at: new Date().toISOString(),
    }
  }

  async findByIdempotencyKey(
    idempotencyKey: string,
    context?: FulfilStatusContext
  ): Promise<FulfilIdempotencyLookupResult> {
    const externalNumber = String(context?.order_number || context?.order_id || "").trim()
    if (!externalNumber) {
      return {
        outcome: "unsupported",
        reason: "Order number is required for Merchize external_number lookup.",
      }
    }

    const raw = await this.requestJson(
      "GET",
      MERCHIZE_ENDPOINTS.orderDetailByExternal(externalNumber, idempotencyKey)
    )
    if (raw.success === false || !raw.data || typeof raw.data !== "object") {
      return { outcome: "not_found" }
    }
    const data = raw.data as Record<string, unknown>
    const reference = String(data.code || data._id || "").trim()
    if (!reference) {
      return { outcome: "not_found" }
    }
    return {
      outcome: "found",
      reference,
      status: mapMerchizeStatusCode(data.order_status || data.fulfillment_status || data.status),
      raw,
    }
  }

  async status(reference: string, context?: FulfilStatusContext): Promise<FulfilStatusResult> {
    const trimmed = String(reference || "").trim()
    const looksLikeMongoId = /^[a-f0-9]{24}$/i.test(trimmed)
    const useExternal = looksLikeMongoId && Boolean(context?.order_number)

    const detailPath = useExternal
      ? MERCHIZE_ENDPOINTS.orderDetailByExternal(
          context!.order_number!,
          context?.idempotency_key || undefined
        )
      : MERCHIZE_ENDPOINTS.orderDetailByCode(trimmed)

    const detailRaw = await this.requestJson("GET", detailPath)
    const detailData =
      detailRaw.data && typeof detailRaw.data === "object" && !Array.isArray(detailRaw.data)
        ? (detailRaw.data as Record<string, unknown>)
        : detailRaw
    const resolvedCode = String(detailData.code || (!looksLikeMongoId ? trimmed : "")).trim()

    let trackingRaw: Record<string, unknown> | null = null
    const trackingPath = resolvedCode
      ? MERCHIZE_ENDPOINTS.orderTrackingByCode(resolvedCode)
      : context?.order_number
        ? MERCHIZE_ENDPOINTS.orderTrackingByExternal(
            context.order_number,
            context?.idempotency_key || undefined
          )
        : null

    if (trackingPath) {
      try {
        trackingRaw = await this.requestJson("GET", trackingPath)
      } catch {
        // Orders not yet shipped may return 404 or success=false on /tracking; keep order-detail status.
        trackingRaw = null
      }
    }

    return mapMerchizeStatusResponse(resolvedCode || trimmed, detailRaw, trackingRaw)
  }

  async cancel(reference: string, context?: FulfilStatusContext): Promise<FulfilCancelResult> {
    const payload = mapMerchizeCancelPayload(reference, context)
    const raw = await this.requestJson("POST", MERCHIZE_ENDPOINTS.cancelOrder, payload)
    return mapMerchizeCancelResponse(reference, raw)
  }
}
