import type {
  FulfilOrderStatus,
  FulfilRequestStatus,
  FulfilShippingAddress,
} from "./adapters/types"

/**
 * Item 17 (R20): Single canonical allowed state transition table for supplier requests.
 * Any transition not listed here is rejected and logged.
 */
export const ALLOWED_REQUEST_TRANSITIONS: Record<
  FulfilRequestStatus,
  ReadonlySet<FulfilRequestStatus>
> = {
  scheduled: new Set(["pending", "held_for_review", "cancelled", "failed"]),
  held_for_review: new Set(["pending", "scheduled", "cancelled", "failed"]),
  pending: new Set(["submitting", "scheduled", "held_for_review", "cancelled", "failed"]),
  submitting: new Set(["submitted", "exported", "submit_unknown", "failed"]),
  // Note: submit_unknown -> pending is ONLY allowed after adapter.findByIdempotencyKey confirms "not_found"
  submit_unknown: new Set(["submitted", "in_production", "shipped", "delivered", "pending", "cancelled", "failed"]),
  submitted: new Set(["in_production", "shipped", "delivered", "cancelled", "failed"]),
  exported: new Set(["in_production", "shipped", "delivered", "cancelled"]),
  in_production: new Set(["shipped", "delivered", "cancelled", "failed"]),
  shipped: new Set(["delivered"]),
  delivered: new Set([]),
  failed: new Set(["pending", "cancelled"]),
  cancelled: new Set([]),
}

export const ALLOWED_ORDER_TRANSITIONS: Record<
  FulfilOrderStatus,
  ReadonlySet<FulfilOrderStatus>
> = {
  new: new Set([
    "scheduled",
    "held_for_review",
    "in_production",
    "partially_shipped",
    "shipped",
    "partially_delivered",
    "delivered",
    "needs_attention",
    "cancel_requested",
    "cancelled",
  ]),
  scheduled: new Set([
    "new",
    "held_for_review",
    "in_production",
    "partially_shipped",
    "shipped",
    "needs_attention",
    "cancel_requested",
    "cancelled",
  ]),
  held_for_review: new Set([
    "scheduled",
    "new",
    "in_production",
    "needs_attention",
    "cancel_requested",
    "cancelled",
  ]),
  in_production: new Set([
    "partially_shipped",
    "shipped",
    "partially_delivered",
    "delivered",
    "needs_attention",
    "held_for_review",
    "cancel_requested",
    "cancellation_needs_attention",
    "cancelled",
  ]),
  partially_shipped: new Set([
    "shipped",
    "partially_delivered",
    "delivered",
    "needs_attention",
    "cancellation_needs_attention",
  ]),
  shipped: new Set(["partially_delivered", "delivered", "needs_attention"]),
  partially_delivered: new Set(["delivered", "needs_attention"]),
  delivered: new Set([]),
  needs_attention: new Set([
    "scheduled",
    "held_for_review",
    "in_production",
    "partially_shipped",
    "shipped",
    "partially_delivered",
    "delivered",
    "cancel_requested",
    "cancellation_needs_attention",
    "cancelled",
  ]),
  cancel_requested: new Set(["cancelled", "cancellation_needs_attention", "needs_attention"]),
  cancellation_needs_attention: new Set(["cancelled", "needs_attention"]),
  cancelled: new Set([]),
}

export class InvalidStateTransitionError extends Error {
  readonly code = "invalid_state_transition"
  readonly from: string
  readonly to: string
  constructor(entity: "request" | "order", from: string, to: string, detail?: string) {
    super(
      `Rejected invalid ${entity} state transition "${from}" -> "${to}"${detail ? `: ${detail}` : ""}`
    )
    this.name = "InvalidStateTransitionError"
    this.from = from
    this.to = to
  }
}

export class StaleStateTransitionError extends Error {
  readonly code = "stale_state_transition"
  readonly requestId: string
  readonly expectedFrom: string[]
  readonly actualFrom: string | null
  readonly to: string
  constructor(
    requestId: string,
    expectedFrom: string[],
    actualFrom: string | null,
    to: string,
    reason?: string
  ) {
    super(
      `Stale CAS transition on request "${requestId}": expected [${expectedFrom.join(", ")}] -> "${to}", actual="${actualFrom ?? "missing"}"${reason ? ` (${reason})` : ""}`
    )
    this.name = "StaleStateTransitionError"
    this.requestId = requestId
    this.expectedFrom = expectedFrom
    this.actualFrom = actualFrom
    this.to = to
  }
}

/**
 * F10: A line needing manual review is approved ONLY if review_approved_at is set AND
 * the recorded approval matches the current print_file_key and print_spec_hash.
 */
export function isLineReviewApprovedForCurrentPrint(line: {
  manual_review?: boolean | null
  review_approved_at?: Date | string | null
  print_file_key?: string | null
  print_spec_hash?: string | null
  review_approved_print_file_key?: string | null
  review_approved_print_spec_hash?: string | null
}): boolean {
  if (!line.manual_review) return true
  if (!line.review_approved_at) return false
  if (line.print_file_key && line.review_approved_print_file_key !== line.print_file_key) {
    return false
  }
  if (line.print_spec_hash && line.review_approved_print_spec_hash !== line.print_spec_hash) {
    return false
  }
  return true
}

/**
 * F13: Only requests in these pre-claim statuses may ever receive lines.
 * Any status beyond `pending` has immutable line membership.
 */
export const MUTABLE_REQUEST_LINE_STATUSES: ReadonlySet<string> = new Set([
  "scheduled",
  "held_for_review",
  "pending",
])

export function isRequestMembershipMutable(status: string): boolean {
  return MUTABLE_REQUEST_LINE_STATUSES.has(status)
}

export function canTransitionRequest(
  from: FulfilRequestStatus,
  to: FulfilRequestStatus
): boolean {
  if (from === to) return true
  const allowed = ALLOWED_REQUEST_TRANSITIONS[from]
  return Boolean(allowed && allowed.has(to))
}

export function assertRequestTransition(
  from: FulfilRequestStatus,
  to: FulfilRequestStatus,
  detail?: string
): void {
  if (!canTransitionRequest(from, to)) {
    throw new InvalidStateTransitionError("request", from, to, detail)
  }
}

export function canTransitionOrder(from: FulfilOrderStatus, to: FulfilOrderStatus): boolean {
  if (from === to) return true
  const allowed = ALLOWED_ORDER_TRANSITIONS[from]
  return Boolean(allowed && allowed.has(to))
}

/**
 * Item 28 (R46): Plain human-readable submission state label for admin order view.
 */
export function formatRequestSubmissionLabel(req: {
  status: string
  mode?: string | null
  effective_adapter_key?: string | null
  is_dry_run?: boolean | null
  supplier_reference?: string | null
}): "not sent" | "sent to supplier" | "sent (dry run)" | "exported by hand" {
  const status = req.status
  if (
    status === "pending" ||
    status === "scheduled" ||
    status === "held_for_review" ||
    status === "submitting" ||
    status === "submit_unknown"
  ) {
    return "not sent"
  }
  if (status === "failed" || (status === "cancelled" && !req.supplier_reference)) {
    return "not sent"
  }
  if (status === "exported" || req.mode === "manual" || req.effective_adapter_key === "manual") {
    return "exported by hand"
  }
  if (req.is_dry_run || req.mode === "dry-run" || req.effective_adapter_key === "dry-run") {
    return "sent (dry run)"
  }
  return "sent to supplier"
}

/**
 * Item 10 (R38): Strict shipping address validation — no invented defaults ever.
 */
export function validateShippingAddressStrict(
  raw: Record<string, unknown> | null | undefined
):
  | { ok: true; address: FulfilShippingAddress }
  | { ok: false; missingFields: string[]; error: string } {
  const missing: string[] = []
  const firstName = typeof raw?.first_name === "string" ? raw.first_name.trim() : ""
  const lastName = typeof raw?.last_name === "string" ? raw.last_name.trim() : ""
  const fullName = `${firstName} ${lastName}`.trim()
  const address1 = typeof raw?.address_1 === "string" ? raw.address_1.trim() : ""
  const address2 = typeof raw?.address_2 === "string" ? raw.address_2.trim() : null
  const city = typeof raw?.city === "string" ? raw.city.trim() : ""
  const province = typeof raw?.province === "string" ? raw.province.trim() : ""
  const postalCode = typeof raw?.postal_code === "string" ? raw.postal_code.trim() : ""
  const countryCode = typeof raw?.country_code === "string" ? raw.country_code.trim().toUpperCase() : ""
  const phone = typeof raw?.phone === "string" ? raw.phone.trim() : null

  if (!fullName) missing.push("name")
  if (!address1) missing.push("address_1")
  if (!city) missing.push("city")
  if (!province) missing.push("region")
  if (!postalCode) missing.push("postal_code")
  if (!countryCode || !/^[A-Z]{2}$/.test(countryCode)) missing.push("country")

  if (missing.length > 0) {
    return {
      ok: false,
      missingFields: missing,
      error: `shipping_address_incomplete: missing required shipping field(s): ${missing.join(", ")}`,
    }
  }

  return {
    ok: true,
    address: {
      first_name: firstName,
      last_name: lastName,
      address_1: address1,
      address_2: address2 || null,
      city,
      province,
      postal_code: postalCode,
      country_code: countryCode,
      phone: phone || null,
    },
  }
}

/**
 * Item 11 (R35): Strict minor-unit money validation. Never silently coerces invalid values to 0.
 */
export function parseStrictMinorUnits(value: unknown, fieldName: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new Error(
      `Invalid money value for "${fieldName}": expected finite non-negative integer in minor units (got ${String(value)}).`
    )
  }
  return value
}

export function parseMajorToMinorStrict(value: unknown, fieldName: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(
        `Invalid money value for "${fieldName}": expected finite non-negative amount (got ${String(value)}).`
      )
    }
    return Math.round(value * 100)
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!/^\d+(\.\d{1,4})?$/.test(trimmed)) {
      throw new Error(`Invalid money string for "${fieldName}": "${value}".`)
    }
    const n = Number(trimmed)
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`Invalid money value for "${fieldName}": "${value}".`)
    }
    return Math.round(n * 100)
  }
  if (value !== null && typeof value === "object") {
    const obj = value as {
      numeric?: unknown
      numeric_?: unknown
      value?: unknown
      raw_?: { value?: unknown }
    }
    if (obj.numeric !== undefined) return parseMajorToMinorStrict(obj.numeric, fieldName)
    if (obj.numeric_ !== undefined) return parseMajorToMinorStrict(obj.numeric_, fieldName)
    if (obj.value !== undefined) return parseMajorToMinorStrict(obj.value, fieldName)
    if (obj.raw_ && typeof obj.raw_ === "object" && obj.raw_.value !== undefined) {
      return parseMajorToMinorStrict(obj.raw_.value, fieldName)
    }
  }
  throw new Error(
    `Missing or invalid money value for "${fieldName}": got ${typeof value}.`
  )
}

/**
 * Item 11 (R33): Currency-safe margin calculation.
 * Returns `marginMinor: null` + reason whenever revenue and cost currencies differ or costs are missing.
 */
export function computeSafeOrderMargin(
  orderCurrency: string,
  revenueMinor: number,
  activeLines: Array<{
    quantity: number
    cost_minor: number | null
    cost_currency: string | null
  }>
): {
  totalCostMinor: number | null
  costCurrency: string | null
  marginMinor: number | null
  marginUnavailableReason: string | null
} {
  const normOrderCur = (orderCurrency || "").trim().toUpperCase()
  if (!normOrderCur) {
    return {
      totalCostMinor: null,
      costCurrency: null,
      marginMinor: null,
      marginUnavailableReason: "Order currency is missing.",
    }
  }
  if (activeLines.length === 0) {
    return {
      totalCostMinor: 0,
      costCurrency: normOrderCur,
      marginMinor: revenueMinor,
      marginUnavailableReason: null,
    }
  }

  let totalCost = 0
  const seenCostCurrencies = new Set<string>()
  for (const line of activeLines) {
    if (
      line.cost_minor === null ||
      line.cost_minor === undefined ||
      !Number.isInteger(line.cost_minor) ||
      line.cost_minor < 0
    ) {
      return {
        totalCostMinor: null,
        costCurrency: null,
        marginMinor: null,
        marginUnavailableReason: "One or more order lines have no valid supplier cost.",
      }
    }
    const lineCur = (line.cost_currency || "").trim().toUpperCase()
    if (!lineCur) {
      return {
        totalCostMinor: null,
        costCurrency: null,
        marginMinor: null,
        marginUnavailableReason: "One or more order lines are missing a cost currency.",
      }
    }
    seenCostCurrencies.add(lineCur)
    totalCost += line.cost_minor * Math.max(1, Number(line.quantity || 1))
  }

  if (seenCostCurrencies.size > 1) {
    return {
      totalCostMinor: null,
      costCurrency: null,
      marginMinor: null,
      marginUnavailableReason: `Mixed supplier cost currencies (${[...seenCostCurrencies].sort().join(", ")}); margin unavailable.`,
    }
  }

  const [onlyCostCur] = [...seenCostCurrencies]
  if (onlyCostCur !== normOrderCur) {
    return {
      totalCostMinor: totalCost,
      costCurrency: onlyCostCur,
      marginMinor: null,
      marginUnavailableReason: `Currency mismatch: order in ${normOrderCur}, supplier cost in ${onlyCostCur}.`,
    }
  }

  return {
    totalCostMinor: totalCost,
    costCurrency: onlyCostCur,
    marginMinor: revenueMinor - totalCost,
    marginUnavailableReason: null,
  }
}

/**
 * Item 24 (R31): Extracts the bare asset key or upload id from a signed URL so logs & stored
 * payloads never leak expiring HMAC signatures or tokens.
 */
export function stripSignedUrlToAssetKey(urlOrKey: string | null | undefined): string | null {
  if (!urlOrKey || typeof urlOrKey !== "string") return null
  const trimmed = urlOrKey.trim()
  if (!trimmed) return null
  if (!/^https?:\/\//i.test(trimmed)) return trimmed
  try {
    const parsed = new URL(trimmed)
    const keyParam = parsed.searchParams.get("key")
    if (keyParam) return keyParam
    const uploadMatch = parsed.pathname.match(/\/fulfil\/uploads\/([^/?#]+)/)
    if (uploadMatch?.[1]) return decodeURIComponent(uploadMatch[1])
    return parsed.pathname.split("/").filter(Boolean).pop() || "[redacted-asset]"
  } catch {
    return "[redacted-asset]"
  }
}

/**
 * Item 24 (R31): Sanitizes fulfilment payloads before persisting to `logs/fulfil` or `payload_json`.
 * - Drops email and phone everywhere.
 * - Replaces signed asset URLs (`print_file_url`, `photo_signed_urls`, `print_files[].url`) with bare asset keys.
 * - Drops recipient street address unless running in development (`NODE_ENV !== "production"`)
 *   for a fixture/demo order (`isFixtureOrder === true`).
 */
export function sanitizePayloadForStorage(
  payload: Record<string, unknown>,
  options?: { isFixtureOrder?: boolean; env?: Record<string, string | undefined> }
): Record<string, unknown> {
  const env = options?.env ?? process.env
  const keepAddress = env.NODE_ENV !== "production" && Boolean(options?.isFixtureOrder)

  const sanitizeAddress = (addr: unknown): Record<string, unknown> | undefined => {
    if (!addr || typeof addr !== "object" || Array.isArray(addr)) return undefined
    const a = addr as Record<string, unknown>
    if (keepAddress) {
      const copy: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(a)) {
        if (k === "phone" || k === "email") continue
        copy[k] = v
      }
      return copy
    }
    return {
      country_code: a.country_code ?? a.country ?? null,
      province: a.province ?? a.state ?? null,
      redacted: true,
    }
  }

  const walk = (node: unknown, keyName?: string): unknown => {
    if (node === null || node === undefined) return node
    if (typeof node === "string") {
      if (
        keyName === "print_file_url" ||
        keyName === "url" ||
        (node.includes("/fulfil/assets?") && node.includes("sig=")) ||
        (node.includes("/fulfil/uploads/") && node.includes("sig="))
      ) {
        return stripSignedUrlToAssetKey(node)
      }
      return node
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item))
    }
    if (typeof node === "object") {
      const obj = node as Record<string, unknown>
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(obj)) {
        if (k === "customer_email" || k === "email" || k === "phone") {
          continue
        }
        if (k === "shipping_address" || k === "shipping_info") {
          out[k] = sanitizeAddress(v)
          continue
        }
        if (k === "photo_signed_urls" && v && typeof v === "object" && !Array.isArray(v)) {
          const mapped: Record<string, string | null> = {}
          for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
            mapped[pk] = stripSignedUrlToAssetKey(typeof pv === "string" ? pv : null)
          }
          out[k] = mapped
          continue
        }
        out[k] = walk(v, k)
      }
      return out
    }
    return node
  }

  return walk(payload) as Record<string, unknown>
}
