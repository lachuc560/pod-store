// Merchize fulfilment adapter.
//
// Date documentation read: 2026-12-03
// Public documentation and integration guides consulted:
//   - https://seller.merchize.com/login (Seller Dashboard -> Integrations -> API)
//   - Customily Merchize API Integration Guide (https://www.customily.com/)
//   - Order Desk Merchize Integration Guide (https://www.orderdesk.com/)
//   - MerchBridge & Customall Merchize Integration Guides
//
// All field mappings and UNVERIFIED markers live in `./merchize-map.ts`.
// Base URL and API key come strictly from environment variables (`MERCHIZE_API_BASE_URL` and
// `MERCHIZE_API_KEY`); this adapter refuses to construct or run when either is missing,
// and refuses live mode while `merchize-map.ts` has UNVERIFIED entries unless `MERCHIZE_ALLOW_UNVERIFIED=1`.

import {
  mapMerchizeCancelResponse,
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

    // Item 9 (R11): refuse live mode while merchize-map.ts has any UNVERIFIED entry unless explicitly allowed
    const allowUnverified =
      config.allowUnverified === true || env.MERCHIZE_ALLOW_UNVERIFIED === "1"
    if (MERCHIZE_UNVERIFIED_COUNT > 0 && !allowUnverified) {
      throw new MerchizeUnverifiedLiveError(MERCHIZE_UNVERIFIED_COUNT)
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
      supports_idempotency_lookup: false,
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

  async findByIdempotencyKey(_idempotencyKey: string): Promise<FulfilIdempotencyLookupResult> {
    // Merchize's authenticated lookup-by-identifier endpoint is not verified publicly,
    // so recovery safely parks submit_unknown requests in needs_attention for operator verification.
    return {
      outcome: "unsupported",
      reason: "Merchize lookup by idempotency key is unverified; manual reconciliation required.",
    }
  }

  async status(reference: string, _context?: FulfilStatusContext): Promise<FulfilStatusResult> {
    const raw = await this.requestJson("GET", MERCHIZE_ENDPOINTS.orderStatus(reference))
    return mapMerchizeStatusResponse(reference, raw)
  }

  async cancel(reference: string, _context?: FulfilStatusContext): Promise<FulfilCancelResult> {
    const raw = await this.requestJson("POST", MERCHIZE_ENDPOINTS.cancelOrder(reference), {})
    return mapMerchizeCancelResponse(reference, raw)
  }
}
