// Merchize Back-Office API (bo-api) field mapping table.
//
// Official documentation verified: 2026-12-22
//   - https://seller.merchize.com/a/api-documents (Seller Dashboard -> Integrations -> API -> Merchize API documentation)
//   - Verified against official Merchize Developers endpoints:
//       * POST /order/external/orders/catalog (IMPORT_ORDER_FROM_MERCHIZE_CATALOG)
//       * GET  /order/external/orders/order-detail (GET_ORDER_DETAIL)
//       * GET  /order/external/orders/tracking (GET_ORDER_TRACKING)
//       * POST /order/external/orders/cancel (CANCEL_ORDER)
//       * GET  /product/catalog (GET_MERCHIZE_PRODUCT_CATALOG)
//   - Live read-only connectivity verified against https://bo-group-1-2.merchize.com/duzok6s/bo-api

import type {
  FulfilCancelResult,
  FulfilRequestStatus,
  FulfilShipment,
  FulfilStatusContext,
  FulfilStatusResult,
  FulfilSubmitRequest,
} from "./types"

export interface UnverifiedFieldRecord {
  area: "endpoint" | "request" | "response" | "status"
  field: string
  assumed: string
  status: "UNVERIFIED"
  note: string
}

/**
 * All Merchize bo-api endpoints, request payloads, and response envelopes have been verified
 * against the official Merchize Developers documentation (2026-12-22).
 */
export const MERCHIZE_UNVERIFIED_FIELDS: readonly UnverifiedFieldRecord[] = [] as const

export const MERCHIZE_UNVERIFIED_COUNT: number = MERCHIZE_UNVERIFIED_FIELDS.filter(
  (f) => f.status === "UNVERIFIED"
).length

export const MERCHIZE_ENDPOINTS = {
  createOrder: "/order/external/orders/catalog",
  orderDetailByCode: (code: string) =>
    `/order/external/orders/order-detail?code=${encodeURIComponent(code)}`,
  orderDetailByExternal: (externalNumber: string, identifier?: string) =>
    `/order/external/orders/order-detail?external_number=${encodeURIComponent(externalNumber)}${
      identifier ? `&identifier=${encodeURIComponent(identifier)}` : ""
    }`,
  orderTrackingByCode: (code: string) =>
    `/order/external/orders/tracking?code=${encodeURIComponent(code)}`,
  orderTrackingByExternal: (externalNumber: string, identifier?: string) =>
    `/order/external/orders/tracking?external_number=${encodeURIComponent(externalNumber)}${
      identifier ? `&identifier=${encodeURIComponent(identifier)}` : ""
    }`,
  cancelOrder: "/order/external/orders/cancel",
  productCatalog: (page = 1, limit = 100) =>
    `/product/catalog?page=${Math.max(1, page)}&limit=${Math.max(1, Math.min(100, limit))}`,
} as const

export interface MerchizeCreateOrderItemPayload {
  sku: string
  merchize_sku: string
  quantity: number
  price: number
  currency: string
  image: string
  design_front?: string
  attributes?: Array<{ name: string; option: string }>
}

export interface MerchizeCreateOrderPayload {
  order_id: string
  identifier: string
  shipping_info: {
    full_name: string
    address_1: string
    address_2: string
    city: string
    state: string
    postcode: string
    country: string
    email: string
    phone: string
  }
  tags: string[]
  items: MerchizeCreateOrderItemPayload[]
}

export interface MerchizeCancelOrderPayload {
  order: {
    code?: string
    external_number?: string
    identifier?: string
  }
}

export const MERCHIZE_PRINT_POSITION_BY_TEMPLATE: Readonly<Record<string, string>> = {
  mug: "wrap",
  tumbler: "wrap",
  hoodie: "front",
  sweatshirt: "front",
  tshirt: "front",
  blanket: "all_over",
  canvas: "all_over",
  poster: "all_over",
  pillow: "all_over",
  ornament: "front",
  plaque: "front",
  sign: "front",
  light: "front",
  keychain: "front",
}

export function resolveMerchizePrintPosition(templateHandle: string): string {
  const key = String(templateHandle || "").trim().toLowerCase()
  return MERCHIZE_PRINT_POSITION_BY_TEMPLATE[key] ?? "front"
}

export function mapRequestToMerchizePayload(
  request: FulfilSubmitRequest
): MerchizeCreateOrderPayload {
  const addr = request.shipping_address
  const fullName = `${addr.first_name || ""} ${addr.last_name || ""}`.trim()

  return {
    order_id: request.order_number || request.order_id,
    identifier: request.idempotency_key,
    shipping_info: {
      full_name: fullName,
      address_1: addr.address_1 || "",
      address_2: addr.address_2 || "",
      city: addr.city || "",
      state: addr.province || "",
      postcode: addr.postal_code || "",
      country: String(addr.country_code || "").toUpperCase(),
      email: request.customer_email,
      phone: addr.phone || "",
    },
    tags: ["pod-store", request.ship_from_country],
    items: request.lines.map((line) => {
      const printUrl = line.print_file_url || ""
      const attributes: Array<{ name: string; option: string }> = [
        { name: "print_position", option: resolveMerchizePrintPosition(line.template_handle) },
        ...line.personalisation_answers.map((a) => ({
          name: a.label,
          value: a.value,
          option: a.value,
        })),
      ].map(({ name, option }) => ({ name, option }))

      return {
        sku: line.variant_key ? `${line.template_handle}:${line.variant_key}` : line.supplier_sku,
        merchize_sku: line.supplier_sku,
        quantity: line.quantity,
        price: Number((line.unit_price_minor / 100).toFixed(2)),
        currency: line.currency || "USD",
        image: printUrl,
        ...(printUrl ? { design_front: printUrl } : {}),
        ...(attributes.length > 0 ? { attributes } : {}),
      }
    }),
  }
}

/**
 * Maps Merchize lifecycle status strings (`order_status` / `status` / `fulfillment_status`)
 * to canonical `FulfilRequestStatus`.
 */
export function mapMerchizeStatusCode(rawStatus: unknown): FulfilRequestStatus {
  const s = String(rawStatus || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")

  if (["delivered", "completed"].includes(s)) return "delivered"
  if (["shipped", "fulfilled", "in_transit", "dispatched"].includes(s)) return "shipped"
  if (["in_production", "processing", "printing", "production"].includes(s)) return "in_production"
  if (["cancelled", "canceled", "void", "refunded"].includes(s)) return "cancelled"
  if (["failed", "error", "rejected", "on_hold"].includes(s)) return "failed"
  if (["pending", "new", "received", "submitted", "unpaid", "paid", "unfulfilled"].includes(s)) {
    return "submitted"
  }
  return "submitted"
}

export function mapMerchizeSubmitResponse(raw: Record<string, unknown>): {
  reference: string
  status: FulfilRequestStatus
} {
  if (raw.success === false) {
    const msg =
      typeof raw.message === "string" && raw.message.trim()
        ? raw.message.trim()
        : "Merchize rejected external order import."
    throw new Error(msg)
  }

  const data =
    raw.data && typeof raw.data === "object"
      ? (raw.data as Record<string, unknown>)
      : raw

  const reference = String(
    data.code || data._id || data.order_id || data.id || ""
  ).trim()

  if (!reference) {
    throw new Error("Merchize submit response did not include an order reference.")
  }

  const status = mapMerchizeStatusCode(
    data.order_status || data.fulfillment_status || data.status || "pending"
  )
  return { reference, status }
}

function parseMerchizeShipmentEntry(
  entry: unknown,
  fallbackStatus: FulfilRequestStatus | null,
  fallbackShippedAt: string | null,
  fallbackDeliveredAt: string | null
): FulfilShipment | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null
  const obj = entry as Record<string, unknown>
  const trackingNumber = String(
    obj.tracking_number || obj.number || obj.tracking_code || ""
  ).trim()
  if (!trackingNumber) return null
  const carrier =
    String(obj.tracking_company || obj.carrier || obj.company || obj.shipping_provider || "").trim() ||
    null
  const trackingUrl = String(obj.tracking_url || obj.url || "").trim() || null
  const rawStatus = obj.status || obj.fulfillment_status
  const status = rawStatus ? mapMerchizeStatusCode(rawStatus) : fallbackStatus
  const shippedAt =
    typeof obj.shipped_at === "string"
      ? obj.shipped_at
      : typeof obj.created === "string"
        ? obj.created
        : fallbackShippedAt
  const deliveredAt = typeof obj.delivered_at === "string" ? obj.delivered_at : fallbackDeliveredAt
  return {
    carrier,
    tracking_number: trackingNumber,
    tracking_url: trackingUrl,
    status,
    shipped_at: shippedAt,
    delivered_at: deliveredAt,
  }
}

export function mapMerchizeStatusResponse(
  reference: string,
  detailRaw: Record<string, unknown>,
  trackingRaw?: Record<string, unknown> | null
): FulfilStatusResult {
  const data =
    detailRaw.data && typeof detailRaw.data === "object" && !Array.isArray(detailRaw.data)
      ? (detailRaw.data as Record<string, unknown>)
      : detailRaw

  const rawTopStatus = data.order_status || data.fulfillment_status || data.status
  let status = mapMerchizeStatusCode(rawTopStatus)
  const fallbackShippedAt = typeof data.shipped_at === "string" ? data.shipped_at : null
  const fallbackDeliveredAt = typeof data.delivered_at === "string" ? data.delivered_at : null

  const rawEntries: unknown[] = []
  if (trackingRaw && Array.isArray(trackingRaw.data)) {
    rawEntries.push(...trackingRaw.data)
  } else if (Array.isArray(detailRaw.data)) {
    rawEntries.push(...detailRaw.data)
  }
  for (const arr of [data.shipments, data.fulfillments, data.trackings]) {
    if (Array.isArray(arr)) {
      rawEntries.push(...arr)
    }
  }
  if (data.tracking && typeof data.tracking === "object") {
    rawEntries.push(data.tracking)
  }

  const shipments: FulfilShipment[] = []
  const seenTracking = new Set<string>()
  for (const entry of rawEntries) {
    const parsed = parseMerchizeShipmentEntry(
      entry,
      rawTopStatus ? status : null,
      fallbackShippedAt,
      fallbackDeliveredAt
    )
    if (!parsed || seenTracking.has(parsed.tracking_number)) continue
    seenTracking.add(parsed.tracking_number)
    shipments.push(parsed)
  }

  if (shipments.length > 0) {
    const statuses = shipments.map((s) => s.status).filter(Boolean) as FulfilRequestStatus[]
    if (statuses.length === shipments.length && statuses.every((s) => s === "delivered")) {
      status = "delivered"
    } else if (statuses.some((s) => s === "shipped" || s === "delivered")) {
      status = "shipped"
    }
  }

  const primary = shipments[0] ?? null

  return {
    reference: String(data.code || reference).trim() || reference,
    status,
    tracking_carrier: primary?.carrier ?? null,
    tracking_number: primary?.tracking_number ?? null,
    tracking_url: primary?.tracking_url ?? null,
    shipped_at: primary?.shipped_at ?? fallbackShippedAt,
    delivered_at: primary?.delivered_at ?? fallbackDeliveredAt,
    ...(shipments.length > 0 ? { shipments } : {}),
    raw: trackingRaw ? { detail: detailRaw, tracking: trackingRaw } : detailRaw,
  }
}

export function mapMerchizeCancelPayload(
  reference: string,
  context?: FulfilStatusContext
): MerchizeCancelOrderPayload {
  const trimmed = String(reference || "").trim()
  const looksLikeMongoId = /^[a-f0-9]{24}$/i.test(trimmed)
  if (trimmed && !looksLikeMongoId) {
    return { order: { code: trimmed } }
  }
  if (context?.order_number) {
    return {
      order: {
        external_number: context.order_number,
        ...(context.idempotency_key ? { identifier: context.idempotency_key } : {}),
      },
    }
  }
  return { order: { code: trimmed } }
}

export function mapMerchizeCancelResponse(
  reference: string,
  raw: Record<string, unknown>
): FulfilCancelResult {
  const data =
    raw.data && typeof raw.data === "object"
      ? (raw.data as Record<string, unknown>)
      : raw

  const cancelled =
    raw.success === true ||
    raw.data === true ||
    data.cancelled === true ||
    mapMerchizeStatusCode(data.order_status || data.status) === "cancelled"

  return {
    reference,
    cancelled,
    reason: typeof raw.message === "string" ? raw.message : undefined,
  }
}
