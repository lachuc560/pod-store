import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  buildOrderConfirmationViewModel,
  buildPreviewSvgString,
  escapeHtml,
  formatAnswersSummary,
  renderOrderConfirmationEmailHtml,
  type AnswerSummaryItem,
  type OrderConfirmationData,
  type OrderConfirmationItem,
  type PersonaliserConfig,
  type PersonaliserData,
} from "@pod-store/personalizer"
import { createHmac, timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { renderLinePreviewImages } from "./emails/preview-image"
import type { QueryGraphLike } from "./pagination"
import { resolveStoreName, resolveStoreUrl } from "./store-url"
import { FULFIL_MODULE } from "../modules/fulfil"
import type FulfilModuleService from "../modules/fulfil/service"
import { deriveOrderStatus, loadCancellationWindowMinutes } from "../modules/fulfil/workflow"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"

export interface OrderGraphLineItem {
  id: string
  title: string
  variant_title?: string | null
  variant_id?: string | null
  product_id?: string | null
  thumbnail?: string | null
  quantity: number
  unit_price: number
  subtotal?: number
  total?: number
  metadata?: Record<string, unknown> | null
}

interface OrderGraphFulfillment {
  id: string
  created_at?: string | null
  packed_at?: string | null
  shipped_at?: string | null
  delivered_at?: string | null
  canceled_at?: string | null
  labels?: Array<{
    tracking_number?: string | null
    tracking_url?: string | null
    label_url?: string | null
  }> | null
  metadata?: Record<string, unknown> | null
}

export interface OrderGraphRow {
  id: string
  customer_id?: string | null
  display_id?: number | null
  email?: string | null
  currency_code?: string | null
  status?: string | null
  payment_status?: string | null
  fulfillment_status?: string | null
  canceled_at?: string | Date | null
  created_at?: string | Date | null
  subtotal?: number | null
  item_subtotal?: number | null
  discount_subtotal?: number | null
  discount_total?: number | null
  shipping_subtotal?: number | null
  shipping_total?: number | null
  tax_total?: number | null
  total?: number | null
  metadata?: Record<string, unknown> | null
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    address_1?: string | null
    address_2?: string | null
    city?: string | null
    province?: string | null
    postal_code?: string | null
    country_code?: string | null
    phone?: string | null
  } | null
  shipping_methods?: Array<{
    name?: string | null
    amount?: number | null
    data?: Record<string, unknown> | null
  }> | null
  payment_collections?: Array<{
    status?: string | null
    currency_code?: string | null
    captured_amount?: number | string | { value?: unknown; numeric?: unknown } | null
    authorized_amount?: number | string | { value?: unknown; numeric?: unknown } | null
    refunded_amount?: number | string | { value?: unknown; numeric?: unknown } | null
    payment_sessions?: Array<{
      provider_id?: string | null
      status?: string | null
    }> | null
    payments?: Array<{
      provider_id?: string | null
      amount?: number | string | { value?: unknown; numeric?: unknown } | null
      captured_at?: string | Date | null
      canceled_at?: string | Date | null
    }> | null
  }> | null
  fulfillments?: OrderGraphFulfillment[] | null
  items?: OrderGraphLineItem[] | null
}

export interface OrderTrackingStep {
  id: "placed" | "in_production" | "shipped" | "delivered"
  label: string
  completed: boolean
  current: boolean
  timestamp: string | null
}

export interface OrderTrackingShipment {
  parcel_index: number
  total_parcels: number
  status: string
  ship_from_country: string
  carrier: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string | null
  delivered_at: string | null
}

export interface OrderCancellationInfo {
  eligible: boolean
  cancelled: boolean
  window_minutes: number
  expires_at: string
  reason: string | null
}

export interface OrderTrackingPayload {
  order_number: string
  placed_at: string
  currency: string
  total: number
  status_step: "placed" | "in_production" | "shipped" | "delivered" | "cancelled"
  status_label: string
  timeline: OrderTrackingStep[]
  tracking: {
    carrier: string | null
    tracking_number: string
    tracking_url: string | null
  } | null
  shipments: OrderTrackingShipment[]
  cancellation: OrderCancellationInfo
  delivery_estimate: string | null
  /**
   * True only when the caller proved possession (signed order access token or signed-in owner).
   * A lookup by order number and email alone is `false`: it may read status but not cancel.
   */
  verified_access: boolean
  items: Array<{
    id: string
    title: string
    variant_title: string | null
    quantity: number
    is_personalised: boolean
    /** Present only when `verified_access` is true. */
    answers?: AnswerSummaryItem[]
    /** Present only when `verified_access` is true. */
    preview_svg?: string | null
    thumbnail: string | null
  }>
}

function resolveDataDir(): string {
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) return resolve(cwd, "../../data")
  return resolve(cwd, "data")
}

function loadReturnsStatement(): { text: string; placeholder?: boolean } | null {
  try {
    const raw = JSON.parse(readFileSync(join(resolveDataDir(), "site.json"), "utf8")) as {
      returnsStatement?: { text?: string; placeholder?: boolean }
    }
    if (raw.returnsStatement?.text) {
      return {
        text: raw.returnsStatement.text,
        placeholder: Boolean(raw.returnsStatement.placeholder),
      }
    }
  } catch {
    // ignore missing file
  }
  return null
}

function loadStoreTimezone(): string {
  try {
    const raw = JSON.parse(readFileSync(join(resolveDataDir(), "site.json"), "utf8")) as {
      timezone?: string | { value?: string; iana?: string }
    }
    if (typeof raw.timezone === "string" && raw.timezone.trim()) {
      return raw.timezone.trim()
    }
    if (raw.timezone && typeof raw.timezone === "object") {
      const tz = raw.timezone.value || raw.timezone.iana
      if (typeof tz === "string" && tz.trim()) return tz.trim()
    }
  } catch {
    // fallback below
  }
  return "America/Chicago"
}

function loadTaxPlaceholderFlag(): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(resolveDataDir(), "tax.json"), "utf8")) as {
      placeholder?: boolean
    }
    return Boolean(raw.placeholder)
  } catch {
    return true
  }
}

function humanizePaymentProvider(providerId: string | null | undefined): string {
  if (!providerId) return "Test payment"
  if (providerId.includes("manual-test")) return "Test payment (manual-test)"
  if (providerId.includes("stripe")) return "Card / Wallet (Stripe)"
  if (providerId.includes("paypal")) return "PayPal"
  return providerId
}

/** Order access tokens (confirmation page cookie, emailed track link) live for 180 days. */
export const ORDER_ACCESS_TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000

const ORDER_ACCESS_TOKEN_V2_RE = /^v2\.(\d{9,12})\.([a-f0-9]{64})$/
const LEGACY_ORDER_ACCESS_TOKEN_RE = /^[a-f0-9]{64}$/

function orderAccessSecret(): string {
  const secret = process.env.COOKIE_SECRET || process.env.JWT_SECRET
  if (!secret) {
    throw new Error("Missing COOKIE_SECRET or JWT_SECRET for order access token.")
  }
  return secret
}

function hmacHex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex")
}

function safeHexEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex")
  const bb = Buffer.from(b.toLowerCase(), "hex")
  return ab.length === bb.length && ab.length > 0 && timingSafeEqual(ab, bb)
}

/**
 * Signed, expiring proof of possession for one order: `v2.<exp seconds>.<hmac>`.
 * The expiry is part of the signed value, so it cannot be extended by the holder.
 */
export function createOrderAccessToken(
  orderId: string,
  email: string,
  options?: { nowMs?: number; ttlMs?: number }
): string {
  const secret = orderAccessSecret()
  const nowMs = options?.nowMs ?? Date.now()
  const ttlMs = options?.ttlMs ?? ORDER_ACCESS_TOKEN_TTL_MS
  const expSec = Math.floor((nowMs + ttlMs) / 1000)
  const sig = hmacHex(secret, `v2|${orderId.trim()}|${email.trim().toLowerCase()}|${expSec}`)
  return `v2.${expSec}.${sig}`
}

/**
 * Verifies an order access token.
 * - v2 tokens carry a signed expiry.
 * - Legacy tokens (bare 64-hex HMAC, issued before expiry existed) are accepted only for
 *   180 days from the order date, so the caller must pass `orderCreatedAt`.
 */
export function verifyOrderAccessToken(
  orderId: string,
  email: string,
  token: string,
  options?: { orderCreatedAt?: string | Date | null; nowMs?: number }
): boolean {
  if (!token || typeof token !== "string") return false
  const nowMs = options?.nowMs ?? Date.now()
  try {
    const secret = orderAccessSecret()
    const v2 = ORDER_ACCESS_TOKEN_V2_RE.exec(token.trim())
    if (v2) {
      const expSec = Number.parseInt(v2[1], 10)
      if (!Number.isSafeInteger(expSec) || expSec * 1000 < nowMs) return false
      const expected = hmacHex(
        secret,
        `v2|${orderId.trim()}|${email.trim().toLowerCase()}|${expSec}`
      )
      return safeHexEqual(expected, v2[2])
    }
    if (LEGACY_ORDER_ACCESS_TOKEN_RE.test(token.trim())) {
      const created = options?.orderCreatedAt
      const createdMs =
        created instanceof Date ? created.getTime() : created ? Date.parse(created) : NaN
      if (!Number.isFinite(createdMs)) return false
      if (nowMs > createdMs + ORDER_ACCESS_TOKEN_TTL_MS) return false
      const expected = hmacHex(secret, `${orderId.trim()}|${email.trim().toLowerCase()}`)
      return safeHexEqual(expected, token.trim())
    }
    return false
  } catch {
    return false
  }
}

/** True when any of the supplied tokens proves possession of this order. */
export function hasOrderAccess(
  order: Pick<OrderGraphRow, "id" | "email" | "created_at">,
  tokens: ReadonlyArray<string>,
  nowMs?: number
): boolean {
  if (!order.email) return false
  return tokens.some((t) =>
    verifyOrderAccessToken(order.id, order.email as string, t, {
      orderCreatedAt: order.created_at ?? null,
      nowMs,
    })
  )
}

/** Reads order access tokens from a request body/header, capped so a caller cannot make us loop. */
export function collectOrderAccessTokens(sources: {
  header?: unknown
  single?: unknown
  list?: unknown
}): string[] {
  const out: string[] = []
  const push = (v: unknown) => {
    if (typeof v === "string") {
      const t = v.trim()
      if (t && t.length <= 200 && !out.includes(t)) out.push(t)
    }
  }
  push(sources.header)
  push(sources.single)
  if (Array.isArray(sources.list)) {
    for (const v of sources.list.slice(0, 10)) push(v)
  }
  return out.slice(0, 10)
}

const ORDER_GRAPH_DETAIL_FIELDS = [
  "id",
  "customer_id",
  "display_id",
  "email",
  "currency_code",
  "status",
  "payment_status",
  "fulfillment_status",
  "canceled_at",
  "created_at",
  "subtotal",
  "item_subtotal",
  "discount_subtotal",
  "discount_total",
  "shipping_subtotal",
  "shipping_total",
  "tax_total",
  "total",
  "metadata",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.address_1",
  "shipping_address.address_2",
  "shipping_address.city",
  "shipping_address.province",
  "shipping_address.postal_code",
  "shipping_address.country_code",
  "shipping_address.phone",
  "shipping_methods.name",
  "shipping_methods.amount",
  "shipping_methods.data",
  "payment_collections.status",
  "payment_collections.currency_code",
  "payment_collections.captured_amount",
  "payment_collections.authorized_amount",
  "payment_collections.refunded_amount",
  "payment_collections.payment_sessions.provider_id",
  "payment_collections.payment_sessions.status",
  "payment_collections.payments.provider_id",
  "payment_collections.payments.amount",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.canceled_at",
  "fulfillments.id",
  "fulfillments.created_at",
  "fulfillments.packed_at",
  "fulfillments.shipped_at",
  "fulfillments.delivered_at",
  "fulfillments.canceled_at",
  "fulfillments.labels.tracking_number",
  "fulfillments.labels.tracking_url",
  "fulfillments.metadata",
  "items.id",
  "items.title",
  "items.variant_title",
  "items.variant_id",
  "items.product_id",
  "items.thumbnail",
  "items.quantity",
  "items.unit_price",
  "items.subtotal",
  "items.total",
  "items.metadata",
]

export async function queryOrderById(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<OrderGraphRow | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_GRAPH_DETAIL_FIELDS,
    filters: { id: orderId },
  })
  return (data as OrderGraphRow[])[0] ?? null
}

export async function queryOrdersByIds(
  container: Pick<MedusaContainer, "resolve">,
  orderIds: string[]
): Promise<OrderGraphRow[]> {
  const uniqueIds = [...new Set(orderIds.filter(Boolean))]
  if (uniqueIds.length === 0) return []
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_GRAPH_DETAIL_FIELDS,
    filters: { id: uniqueIds },
  })
  return data as OrderGraphRow[]
}

export async function queryOrderByDisplayIdOrId(
  container: Pick<MedusaContainer, "resolve">,
  orderNumber: string
): Promise<OrderGraphRow | null> {
  const trimmed = orderNumber.trim().replace(/^#/, "")
  if (!trimmed) return null

  if (/^order_[a-zA-Z0-9]+$/.test(trimmed)) {
    return queryOrderById(container, trimmed)
  }

  if (!/^\d+$/.test(trimmed)) return null
  const displayId = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(displayId) || displayId <= 0) return null

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "order",
    fields: ["id"],
    filters: { display_id: displayId },
  })
  const hit = (data as Array<{ id: string }>)[0]
  if (!hit?.id) return null
  return queryOrderById(container, hit.id)
}

export async function enrichOrderItems(
  container: Pick<MedusaContainer, "resolve">,
  items: OrderGraphLineItem[]
): Promise<OrderConfirmationItem[]> {
  let podService: PodModuleService | null = null
  try {
    podService = container.resolve(POD_MODULE) as PodModuleService
  } catch {
    podService = null
  }

  const snapshotIds = items
    .map((li) => (typeof li.metadata?._snapshot === "string" ? li.metadata._snapshot : null))
    .filter((id): id is string => Boolean(id))

  const snapshotById = new Map<
    string,
    {
      resolved_config: PersonaliserConfig
      canonical_answers: PersonaliserData
    }
  >()

  if (podService && snapshotIds.length > 0) {
    const snaps = await podService.listPersonalisationSnapshots({ id: snapshotIds })
    for (const s of snaps) {
      snapshotById.set(s.id, {
        resolved_config: s.resolved_config as unknown as PersonaliserConfig,
        canonical_answers: s.canonical_answers as unknown as PersonaliserData,
      })
    }
  }

  const storefrontUrl = resolveStoreUrl()

  return items.map((li) => {
    const meta = li.metadata || null
    const snapshotId = typeof meta?._snapshot === "string" ? meta._snapshot : null
    const snap = snapshotId ? snapshotById.get(snapshotId) : undefined
    const isPersonalised = Boolean(meta?._template || snapshotId)

    let answers: AnswerSummaryItem[] = []
    let previewSvg: string | null = null

    if (snap?.resolved_config && snap?.canonical_answers) {
      answers = formatAnswersSummary(snap.resolved_config, snap.canonical_answers)
      try {
        previewSvg = buildPreviewSvgString(snap.resolved_config, snap.canonical_answers, {
          baseImage: li.thumbnail || undefined,
          title: li.title,
          photoUrlResolver: (id) => `${storefrontUrl}/api/uploads/${encodeURIComponent(id)}`,
        })
      } catch {
        previewSvg = null
      }
    } else if (meta?._data && typeof meta._data === "object" && !Array.isArray(meta._data)) {
      answers = Object.entries(meta._data as Record<string, unknown>).map(([k, v]) => ({
        fieldId: k,
        label: k,
        value: typeof v === "string" ? v : JSON.stringify(v),
      }))
    }

    const qty = Number(li.quantity || 1)
    const unitPrice = Number(li.unit_price || 0)
    const lineTotal =
      typeof li.subtotal === "number" && Number.isFinite(li.subtotal)
        ? Number(li.subtotal)
        : Number((unitPrice * qty).toFixed(2))

    return {
      id: li.id,
      title: li.title,
      variant_title: li.variant_title || null,
      quantity: qty,
      unit_price: Number(unitPrice.toFixed(2)),
      line_total: Number(lineTotal.toFixed(2)),
      is_personalised: isPersonalised,
      answers,
      preview_svg: previewSvg,
      thumbnail: li.thumbnail || null,
      snapshot_id: snapshotId,
    }
  })
}

export async function buildOrderConfirmationData(
  container: Pick<MedusaContainer, "resolve">,
  order: OrderGraphRow
): Promise<OrderConfirmationData> {
  const items = await enrichOrderItems(container, order.items || [])
  const currency = (order.currency_code || "usd").toUpperCase()
  const storeName = resolveStoreName()
  const storeUrl = resolveStoreUrl()

  const computedSubtotal = items.reduce((sum, li) => sum + li.line_total, 0)
  const subtotal =
    typeof order.item_subtotal === "number" && Number.isFinite(order.item_subtotal)
      ? Number(order.item_subtotal)
      : typeof order.subtotal === "number" && Number.isFinite(order.subtotal)
        ? Number(order.subtotal)
        : Number(computedSubtotal.toFixed(2))

  const discountTotal = Number(order.discount_subtotal ?? order.discount_total ?? 0)
  const shippingTotal = Number(order.shipping_subtotal ?? order.shipping_total ?? 0)
  const taxTotal = Number(order.tax_total ?? 0)
  const total =
    typeof order.total === "number" && Number.isFinite(order.total)
      ? Number(order.total)
      : Number((subtotal - discountTotal + shippingTotal + taxTotal).toFixed(2))

  const firstMethod = order.shipping_methods?.[0]
  const metaEstimate =
    typeof order.metadata?.delivery_estimate === "string"
      ? order.metadata.delivery_estimate
      : null

  const paymentProviderId =
    order.payment_collections?.[0]?.payments?.[0]?.provider_id ||
    order.payment_collections?.[0]?.payment_sessions?.[0]?.provider_id ||
    null

  const discountCodes = Array.isArray(order.metadata?.promo_codes)
    ? (order.metadata.promo_codes as unknown[]).filter((c): c is string => typeof c === "string")
    : []

  const createdIso =
    order.created_at instanceof Date
      ? order.created_at.toISOString()
      : typeof order.created_at === "string"
        ? order.created_at
        : new Date().toISOString()

  return {
    order_id: order.id,
    order_number:
      order.display_id != null ? String(order.display_id) : order.id,
    placed_at: createdIso,
    email: order.email || "",
    store_name: storeName,
    store_url: storeUrl,
    currency,
    subtotal: Number(subtotal.toFixed(2)),
    discount_total: Number(discountTotal.toFixed(2)),
    discount_codes: discountCodes,
    shipping_total: Number(shippingTotal.toFixed(2)),
    tax_total: Number(taxTotal.toFixed(2)),
    tax_placeholder: loadTaxPlaceholderFlag(),
    store_timezone: loadStoreTimezone(),
    total: Number(total.toFixed(2)),
    shipping_address: order.shipping_address || null,
    delivery: firstMethod?.name
      ? {
          method_name: firstMethod.name,
          estimate_label: metaEstimate,
          placeholder: true,
        }
      : null,
    payment_method_label: humanizePaymentProvider(paymentProviderId),
    cancel_window_minutes: loadCancellationWindowMinutes().minutes,
    items,
    returns_statement: loadReturnsStatement(),
  }
}

export async function buildOrderTrackingPayload(
  container: Pick<MedusaContainer, "resolve">,
  order: OrderGraphRow,
  options?: { verifiedAccess?: boolean }
): Promise<OrderTrackingPayload> {
  const verifiedAccess = options?.verifiedAccess === true
  const confirmation = await buildOrderConfirmationData(container, order)
  const activeFulfillments = (order.fulfillments || []).filter((f) => !f.canceled_at)

  let shippedAt: string | null = null
  let deliveredAt: string | null = null
  let inProdAt: string | null = null
  let tracking: OrderTrackingPayload["tracking"] = null

  for (const f of activeFulfillments) {
    if (f.delivered_at && (!deliveredAt || f.delivered_at > deliveredAt)) {
      deliveredAt = String(f.delivered_at)
    }
    if (f.shipped_at && (!shippedAt || f.shipped_at > shippedAt)) {
      shippedAt = String(f.shipped_at)
    }
    if (f.packed_at || f.created_at) {
      inProdAt = String(f.packed_at || f.created_at)
    }
    const label = f.labels?.[0]
    if (!tracking && label?.tracking_number) {
      tracking = {
        carrier:
          typeof f.metadata?.carrier === "string" ? f.metadata.carrier : null,
        tracking_number: label.tracking_number,
        tracking_url: label.tracking_url || null,
      }
    }
  }

  // Also honour structured production / tracking metadata if recorded by fulfilment workflows
  if (!tracking && typeof order.metadata?.tracking_number === "string") {
    tracking = {
      carrier:
        typeof order.metadata.tracking_carrier === "string"
          ? order.metadata.tracking_carrier
          : null,
      tracking_number: order.metadata.tracking_number,
      tracking_url:
        typeof order.metadata.tracking_url === "string"
          ? order.metadata.tracking_url
          : null,
    }
  }
  if (!inProdAt && typeof order.metadata?.in_production_at === "string") {
    inProdAt = order.metadata.in_production_at
  }

  // Overlay live fulfilment module state & per-parcel shipments when available
  const shipments: OrderTrackingShipment[] = []
  let fulfilState: { status?: string | null; cancelled_at?: string | Date | null } | null = null
  let hasSubmittedRequest = false

  try {
    const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
    const states = await fulfilService.listFulfilOrderStates({ order_id: order.id }, { take: 1 })
    fulfilState = states[0] || null
    const allRequests = await fulfilService.listAllRequests({ order_id: order.id })
    const reqs = allRequests
      .filter((r) => r.status !== "cancelled")
      .sort((a, b) => a.id.localeCompare(b.id))

    // A refund or dispute can hold the order in needs_attention until staff review it. That is
    // not the customer's concern: show how far the parcels got.
    if (
      fulfilState?.status === "needs_attention" &&
      reqs.some((r) => r.status === "shipped" || r.status === "delivered")
    ) {
      const lines = await fulfilService.listAllOrderLines({ order_id: order.id })
      fulfilState = { ...fulfilState, status: deriveOrderStatus(lines, allRequests).status }
    }

    const rawShipments: Array<Omit<OrderTrackingShipment, "parcel_index" | "total_parcels">> = []
    for (const req of reqs) {
      if (
        ["submitting", "submit_unknown", "submitted", "exported", "in_production", "shipped", "delivered"].includes(
          req.status
        )
      ) {
        hasSubmittedRequest = true
      }
      const reqShippedAt = req.shipped_at ? new Date(req.shipped_at).toISOString() : null
      const reqDeliveredAt = req.delivered_at ? new Date(req.delivered_at).toISOString() : null
      if (reqShippedAt && !shippedAt) shippedAt = reqShippedAt
      if (reqDeliveredAt && !deliveredAt) deliveredAt = reqDeliveredAt
      if (req.status === "in_production" && !inProdAt && req.submitted_at) {
        inProdAt = new Date(req.submitted_at).toISOString()
      }
      if (!tracking && req.tracking_number) {
        tracking = {
          carrier: req.tracking_carrier || null,
          tracking_number: req.tracking_number,
          tracking_url: req.tracking_url || null,
        }
      }

      const rawShipmentsField: unknown = req.shipments_json
      const storedShipments = Array.isArray(rawShipmentsField)
        ? (rawShipmentsField as Array<Record<string, unknown>>).filter(
            (s) => s && typeof s === "object" && typeof s.tracking_number === "string" && s.tracking_number.trim()
          )
        : []

      if (storedShipments.length > 0) {
        for (const s of storedShipments) {
          const tn = String(s.tracking_number).trim()
          const carrier = typeof s.carrier === "string" && s.carrier.trim() ? s.carrier.trim() : req.tracking_carrier || null
          const url = typeof s.tracking_url === "string" && s.tracking_url.trim() ? s.tracking_url.trim() : req.tracking_url || null
          if (!tracking) {
            tracking = { carrier, tracking_number: tn, tracking_url: url }
          }
          rawShipments.push({
            status: typeof s.status === "string" && s.status ? s.status : req.status,
            ship_from_country: req.ship_from_country,
            carrier,
            tracking_number: tn,
            tracking_url: url,
            shipped_at: typeof s.shipped_at === "string" ? s.shipped_at : reqShippedAt,
            delivered_at: typeof s.delivered_at === "string" ? s.delivered_at : reqDeliveredAt,
          })
        }
      } else {
        rawShipments.push({
          status: req.status,
          ship_from_country: req.ship_from_country,
          carrier: req.tracking_carrier || null,
          tracking_number: req.tracking_number || null,
          tracking_url: req.tracking_url || null,
          shipped_at: reqShippedAt,
          delivered_at: reqDeliveredAt,
        })
      }
    }

    const totalParcels = rawShipments.length
    rawShipments.forEach((entry, idx) => {
      shipments.push({
        parcel_index: idx + 1,
        total_parcels: totalParcels,
        ...entry,
      })
    })
  } catch {
    // Fulfil module optional in minimal unit tests
  }

  const fStatus = String(order.fulfillment_status || "").toLowerCase()
  const isCancelled =
    fulfilState?.status === "cancelled" || String(order.status || "").toLowerCase() === "canceled"

  let statusStep: OrderTrackingPayload["status_step"] = "placed"
  if (isCancelled) {
    statusStep = "cancelled"
  } else if (
    fulfilState?.status === "delivered" ||
    (!fulfilState && (deliveredAt || fStatus === "delivered"))
  ) {
    statusStep = "delivered"
  } else if (
    fulfilState?.status === "shipped" ||
    fulfilState?.status === "partially_shipped" ||
    fulfilState?.status === "partially_delivered" ||
    shippedAt ||
    fStatus === "shipped" ||
    fStatus === "partially_shipped"
  ) {
    statusStep = "shipped"
  } else if (
    fulfilState?.status === "in_production" ||
    inProdAt ||
    fStatus === "fulfilled" ||
    fStatus === "partially_fulfilled"
  ) {
    statusStep = "in_production"
  }

  const stepOrder: Array<OrderTrackingStep["id"]> = [
    "placed",
    "in_production",
    "shipped",
    "delivered",
  ]
  const activeIdx = statusStep === "cancelled" ? -1 : stepOrder.indexOf(statusStep)

  const labels: Record<OrderTrackingPayload["status_step"], string> = {
    placed: "Order placed",
    in_production: "In production",
    shipped: "Shipped",
    delivered: "Delivered",
    cancelled: "Canceled",
  }

  const timestamps: Record<OrderTrackingStep["id"], string | null> = {
    placed: confirmation.placed_at,
    in_production: inProdAt,
    shipped: shippedAt,
    delivered: deliveredAt,
  }

  const timeline: OrderTrackingStep[] = stepOrder.map((id, idx) => ({
    id,
    label: labels[id],
    completed: activeIdx >= 0 && idx <= activeIdx,
    current: activeIdx >= 0 && idx === activeIdx,
    timestamp: activeIdx >= 0 && idx <= activeIdx ? timestamps[id] : null,
  }))

  // Cancellation window calculation (from data/site.json)
  const { minutes: windowMinutes } = loadCancellationWindowMinutes()
  const placedMs = Date.parse(confirmation.placed_at)
  const expiresMs = (Number.isFinite(placedMs) ? placedMs : Date.now()) + windowMinutes * 60_000
  const insideWindow = Date.now() <= expiresMs
  let cancelReason: string | null = null
  if (isCancelled) {
    cancelReason = "This order has been canceled."
  } else if (hasSubmittedRequest) {
    cancelReason = "Already submitted to production."
  } else if (!insideWindow) {
    cancelReason = `The ${windowMinutes}-minute cancellation window has closed.`
  }

  return {
    order_number: confirmation.order_number,
    placed_at: confirmation.placed_at,
    currency: confirmation.currency,
    total: confirmation.total,
    status_step: statusStep,
    status_label: labels[statusStep],
    timeline,
    tracking,
    shipments,
    cancellation: {
      eligible: !isCancelled && !hasSubmittedRequest && insideWindow,
      cancelled: isCancelled,
      window_minutes: windowMinutes,
      expires_at: new Date(expiresMs).toISOString(),
      reason: cancelReason,
    },
    delivery_estimate: isCancelled ? null : confirmation.delivery?.estimate_label || null,
    verified_access: verifiedAccess,
    items: confirmation.items.map((item) => ({
      id: item.id,
      title: item.title,
      variant_title: item.variant_title || null,
      quantity: item.quantity,
      is_personalised: item.is_personalised,
      // Personalisation answers and previews are private: only for a caller who proved possession.
      ...(verifiedAccess
        ? { answers: item.answers, preview_svg: item.preview_svg || null }
        : {}),
      thumbnail: item.thumbnail || null,
    })),
  }
}

/**
 * The confirmation email's "Track your order" link carries a signed, expiring order access
 * token (`t`), so the inbox owner can cancel within the window. A lookup by number and email
 * alone can read status but not cancel.
 */
export function withSignedTrackingLink(
  html: string,
  trackingUrl: string,
  orderId: string,
  email: string,
  options?: { nowMs?: number }
): string {
  let token: string
  try {
    token = createOrderAccessToken(orderId, email, { nowMs: options?.nowMs })
  } catch {
    // No signing secret: keep the plain lookup link rather than block the confirmation email.
    return html
  }
  const signedUrl = `${trackingUrl}${trackingUrl.includes("?") ? "&" : "?"}t=${encodeURIComponent(token)}`
  const needle = `href="${escapeHtml(trackingUrl)}"`
  return html.split(needle).join(`href="${escapeHtml(signedUrl)}"`)
}

/**
 * Dispatches the order confirmation email through Medusa's Notification Module
 * exactly once per order (deduped via PodIdempotencyKey scope "order-placed-email").
 */
export async function sendOrderConfirmationEmailOnce(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<{ sent: boolean; skipped?: boolean }> {
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const compositeKey = `order-placed-email:${orderId}`

  const existing = await podService.listPodIdempotencyKeys(
    { composite_key: compositeKey },
    { take: 1 }
  )
  if (existing.length > 0) {
    return { sent: false, skipped: true }
  }

  const order = await queryOrderById(container, orderId)
  if (!order || !order.email) {
    return { sent: false }
  }

  // Reserve the key first to prevent duplicate sends when subscriber + completion race
  try {
    await podService.createPodIdempotencyKeys({
      scope: "order-placed-email",
      idempotency_key: orderId,
      composite_key: compositeKey,
      request_hash: orderId,
      status_code: 200,
      response_body: { order_id: orderId, queued_at: new Date().toISOString() },
    })
  } catch {
    return { sent: false, skipped: true }
  }

  const confirmation = await buildOrderConfirmationData(container, order)
  const vm = buildOrderConfirmationViewModel(confirmation)
  const previews = await renderLinePreviewImages(container, order.items || [])
  const html = withSignedTrackingLink(
    renderOrderConfirmationEmailHtml({
      ...confirmation,
      items: confirmation.items.map((item) => {
        const image = previews.get(item.id)
        return image ? { ...item, preview_image_src: `cid:${image.cid}` } : item
      }),
    }),
    vm.tracking_url,
    order.id,
    order.email
  )

  const notificationService = container.resolve(Modules.NOTIFICATION) as {
    createNotifications: (input: {
      to: string
      channel: string
      template: string
      data: Record<string, unknown>
    }) => Promise<unknown>
  }

  await notificationService.createNotifications({
    to: confirmation.email,
    channel: "email",
    template: "order-placed",
    data: {
      order_id: confirmation.order_id,
      order_number: confirmation.order_number,
      subject: vm.subject,
      html,
      ...(previews.size > 0 ? { inline_images: [...previews.values()] } : {}),
      order: confirmation,
    },
  })

  return { sent: true }
}
