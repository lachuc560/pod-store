// Merchize Back-Office API (bo-api) field mapping table.
//
// Date documentation read: 2026-12-03
// Public documentation and integration guides consulted:
//   - https://seller.merchize.com/login (Seller Dashboard -> Integrations -> API; official OpenAPI/Swagger schema is behind seller login)
//   - Customily Merchize API Integration Guide (https://www.customily.com/) — documents Base URL ending in /bo-api, Bearer Access Token, and tracking webhooks
//   - Order Desk Merchize Integration Guide (https://www.orderdesk.com/) — documents order_id / external_order_id, shipping_address, SKU, quantity, print_files/artwork URLs
//   - MerchBridge & Customall Merchize Integration Guides — documents /bo-api base URL structure and order status lifecycle
//
// IMPORTANT:
// Merchize's official Back-Office API OpenAPI/Swagger specification is NOT published openly without
// an authenticated Merchize Seller account. Therefore this mapping file is built from the publicly
// documented integration contract and marks every field and endpoint path that could not be directly
// verified against an official public Merchize API spec as UNVERIFIED.
// Before enabling live Merchize fulfilment, compare each UNVERIFIED entry below against the
// Swagger/Postman documentation inside Seller Dashboard -> Integrations -> API.

import type {
  FulfilCancelResult,
  FulfilRequestStatus,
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
 * Exhaustive list of endpoints and fields in this mapping file that could not be confirmed
 * directly against a public Merchize OpenAPI/Swagger document. Listed verbatim in T06-report.md.
 */
export const MERCHIZE_UNVERIFIED_FIELDS: readonly UnverifiedFieldRecord[] = [
  {
    area: "endpoint",
    field: "MERCHIZE_ENDPOINTS.createOrder",
    assumed: "POST /order/external/orders",
    status: "UNVERIFIED",
    note: "Path relative to MERCHIZE_API_BASE_URL (bo-api root); confirm exact route in Seller Dashboard -> Integrations -> API.",
  },
  {
    area: "endpoint",
    field: "MERCHIZE_ENDPOINTS.orderStatus",
    assumed: "GET /order/external/orders/:reference",
    status: "UNVERIFIED",
    note: "Confirm whether status lookup uses order _id, code, or external_number query parameter.",
  },
  {
    area: "endpoint",
    field: "MERCHIZE_ENDPOINTS.cancelOrder",
    assumed: "POST /order/external/orders/:reference/cancel",
    status: "UNVERIFIED",
    note: "Confirm HTTP verb (POST vs DELETE) and cancel route path in authenticated Merchize API docs.",
  },
  {
    area: "request",
    field: "order_id",
    assumed: "Top-level external order identifier string",
    status: "UNVERIFIED",
    note: "Some Merchize integrations use external_number or identifier instead of order_id.",
  },
  {
    area: "request",
    field: "identifier",
    assumed: "Idempotency / external reference string",
    status: "UNVERIFIED",
    note: "Confirm exact idempotency field name used to prevent duplicate order creation.",
  },
  {
    area: "request",
    field: "shipping_info.full_name",
    assumed: "Recipient full name on shipping_info object",
    status: "UNVERIFIED",
    note: "Confirm whether shipping block is named shipping_info or shipping_address and whether full_name vs first_name/last_name is required.",
  },
  {
    area: "request",
    field: "shipping_info.address_1 / address_2 / city / state / postcode / country / phone",
    assumed: "Address sub-fields on shipping_info",
    status: "UNVERIFIED",
    note: "Confirm exact key spelling (address_1 vs address1, state vs province, postcode vs zip).",
  },
  {
    area: "request",
    field: "items[].sku",
    assumed: "Supplier variant SKU string",
    status: "UNVERIFIED",
    note: "Confirm whether Merchize expects sku, merchize_sku, or product_sku.",
  },
  {
    area: "request",
    field: "items[].price",
    assumed: "Decimal major-unit string or number",
    status: "UNVERIFIED",
    note: "Confirm whether unit price is major units (e.g. 19.95) or minor cents, and whether currency field is required per item.",
  },
  {
    area: "request",
    field: "items[].print_files[].url / position",
    assumed: "Array of { position, url } objects for signed print PNG URLs",
    status: "UNVERIFIED",
    note: "Confirm exact artwork attachment structure (print_files array vs image/artwork_front keys).",
  },
  {
    area: "request",
    field: "items[].attributes",
    assumed: "Array of { name, value } personalization metadata pairs",
    status: "UNVERIFIED",
    note: "Confirm whether custom attributes are accepted on external order lines.",
  },
  {
    area: "response",
    field: "data.order_id / data.code / data._id",
    assumed: "Supplier order reference returned in response.data",
    status: "UNVERIFIED",
    note: "Confirm exact response envelope shape ({ success, data } vs flat object).",
  },
  {
    area: "response",
    field: "data.fulfillment_status / data.status",
    assumed: "Order lifecycle status string",
    status: "UNVERIFIED",
    note: "Confirm exact Merchize enum strings for pending, in_production, shipped, delivered, canceled.",
  },
  {
    area: "response",
    field: "data.tracking.carrier / data.tracking.number / data.tracking.url",
    assumed: "Nested tracking object or shipments[] array",
    status: "UNVERIFIED",
    note: "Confirm exact tracking field names in status response.",
  },
] as const

export const MERCHIZE_UNVERIFIED_COUNT: number = MERCHIZE_UNVERIFIED_FIELDS.filter(
  (f) => f.status === "UNVERIFIED"
).length

export const MERCHIZE_ENDPOINTS = {
  // UNVERIFIED: verify exact path against authenticated Seller Dashboard -> Integrations -> API docs
  createOrder: "/order/external/orders",
  // UNVERIFIED: verify exact path against authenticated Seller Dashboard -> Integrations -> API docs
  orderStatus: (reference: string) => `/order/external/orders/${encodeURIComponent(reference)}`,
  // UNVERIFIED: verify exact path against authenticated Seller Dashboard -> Integrations -> API docs
  cancelOrder: (reference: string) =>
    `/order/external/orders/${encodeURIComponent(reference)}/cancel`,
} as const

export interface MerchizeCreateOrderItemPayload {
  /** UNVERIFIED */
  external_item_id: string
  /** UNVERIFIED */
  sku: string
  /** UNVERIFIED */
  name: string
  /** UNVERIFIED */
  quantity: number
  /** UNVERIFIED */
  price: number
  /** UNVERIFIED */
  currency: string
  /** UNVERIFIED */
  print_files: Array<{ position: string; url: string }>
  /** UNVERIFIED */
  attributes: Array<{ name: string; value: string }>
}

export interface MerchizeCreateOrderPayload {
  /** UNVERIFIED */
  order_id: string
  /** UNVERIFIED */
  identifier: string
  /** UNVERIFIED */
  email: string
  /** UNVERIFIED */
  ship_from_country: string
  /** UNVERIFIED */
  shipping_info: {
    /** UNVERIFIED */
    full_name: string
    /** UNVERIFIED */
    first_name: string
    /** UNVERIFIED */
    last_name: string
    /** UNVERIFIED */
    address_1: string
    /** UNVERIFIED */
    address_2: string
    /** UNVERIFIED */
    city: string
    /** UNVERIFIED */
    state: string
    /** UNVERIFIED */
    postcode: string
    /** UNVERIFIED */
    country: string
    /** UNVERIFIED */
    phone: string
  }
  /** UNVERIFIED */
  items: MerchizeCreateOrderItemPayload[]
}

export function mapRequestToMerchizePayload(
  request: FulfilSubmitRequest
): MerchizeCreateOrderPayload {
  const addr = request.shipping_address
  const fullName = `${addr.first_name || ""} ${addr.last_name || ""}`.trim()

  return {
    order_id: request.order_number || request.order_id, // UNVERIFIED
    identifier: request.idempotency_key, // UNVERIFIED
    email: request.customer_email, // UNVERIFIED
    ship_from_country: request.ship_from_country, // UNVERIFIED
    shipping_info: {
      full_name: fullName, // UNVERIFIED
      first_name: addr.first_name || "", // UNVERIFIED
      last_name: addr.last_name || "", // UNVERIFIED
      address_1: addr.address_1 || "", // UNVERIFIED
      address_2: addr.address_2 || "", // UNVERIFIED
      city: addr.city || "", // UNVERIFIED
      state: addr.province || "", // UNVERIFIED
      postcode: addr.postal_code || "", // UNVERIFIED
      country: String(addr.country_code || "").toUpperCase(), // UNVERIFIED
      phone: addr.phone || "", // UNVERIFIED
    },
    items: request.lines.map((line) => {
      const printFiles: Array<{ position: string; url: string }> = []
      if (line.print_file_url) {
        printFiles.push({ position: "front", url: line.print_file_url }) // UNVERIFIED
      }
      for (const [photoFieldId, signedUrl] of Object.entries(line.photo_signed_urls || {})) {
        printFiles.push({ position: `photo_${photoFieldId}`, url: signedUrl }) // UNVERIFIED
      }
      return {
        external_item_id: line.line_item_id, // UNVERIFIED
        sku: line.supplier_sku, // UNVERIFIED
        name: line.variant_title ? `${line.title} (${line.variant_title})` : line.title, // UNVERIFIED
        quantity: line.quantity, // UNVERIFIED
        price: Number((line.unit_price_minor / 100).toFixed(2)), // UNVERIFIED
        currency: line.currency || "USD", // UNVERIFIED
        print_files: printFiles, // UNVERIFIED
        attributes: line.personalisation_answers.map((a) => ({
          name: a.label,
          value: a.value,
        })), // UNVERIFIED
      }
    }),
  }
}

/**
 * UNVERIFIED: Maps assumed Merchize lifecycle status strings to canonical `FulfilRequestStatus`.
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
  if (["pending", "new", "received", "submitted", "unpaid", "paid"].includes(s)) return "submitted"
  return "submitted"
}

export function mapMerchizeSubmitResponse(raw: Record<string, unknown>): {
  reference: string
  status: FulfilRequestStatus
} {
  const data =
    raw.data && typeof raw.data === "object"
      ? (raw.data as Record<string, unknown>)
      : raw

  // UNVERIFIED: confirm exact primary reference field (code / order_id / _id / id)
  const reference = String(
    data.code || data.order_id || data._id || data.id || ""
  ).trim()

  if (!reference) {
    throw new Error("Merchize submit response did not include an order reference.")
  }

  // UNVERIFIED: confirm exact status field name
  const status = mapMerchizeStatusCode(data.fulfillment_status || data.status || "submitted")
  return { reference, status }
}

export function mapMerchizeStatusResponse(
  reference: string,
  raw: Record<string, unknown>
): FulfilStatusResult {
  const data =
    raw.data && typeof raw.data === "object"
      ? (raw.data as Record<string, unknown>)
      : raw

  // UNVERIFIED: confirm exact status and tracking envelope keys
  const status = mapMerchizeStatusCode(data.fulfillment_status || data.status)
  const trackingObj =
    data.tracking && typeof data.tracking === "object"
      ? (data.tracking as Record<string, unknown>)
      : Array.isArray(data.shipments) && data.shipments[0] && typeof data.shipments[0] === "object"
        ? (data.shipments[0] as Record<string, unknown>)
        : null

  const trackingCarrier = trackingObj
    ? String(trackingObj.carrier || trackingObj.company || "").trim() || null
    : null
  const trackingNumber = trackingObj
    ? String(trackingObj.number || trackingObj.tracking_number || "").trim() || null
    : null
  const trackingUrl = trackingObj
    ? String(trackingObj.url || trackingObj.tracking_url || "").trim() || null
    : null

  return {
    reference,
    status,
    tracking_carrier: trackingCarrier,
    tracking_number: trackingNumber,
    tracking_url: trackingUrl,
    shipped_at: typeof data.shipped_at === "string" ? data.shipped_at : null,
    delivered_at: typeof data.delivered_at === "string" ? data.delivered_at : null,
    raw,
  }
}

export function mapMerchizeCancelResponse(
  reference: string,
  raw: Record<string, unknown>
): FulfilCancelResult {
  const data =
    raw.data && typeof raw.data === "object"
      ? (raw.data as Record<string, unknown>)
      : raw

  // UNVERIFIED: confirm exact cancel confirmation flag
  const cancelled =
    raw.success === true ||
    data.cancelled === true ||
    mapMerchizeStatusCode(data.status) === "cancelled"

  return {
    reference,
    cancelled,
    reason: typeof raw.message === "string" ? raw.message : undefined,
  }
}
