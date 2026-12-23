import { errorMessage } from "../../lib/error-message"
import type { ILockingModule, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MathBN, Modules } from "@medusajs/framework/utils"
import {
  applyOverrides,
  formatAnswersSummary,
  isConfigPersonalised,
  resolvePrintArtPath,
  resolvePrintSpec,
  sizeFromVariantKey,
  type PersonaliserConfig,
  type PersonaliserData,
} from "@pod-store/personalizer"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { buildVariantKey } from "../../lib/catalog-data"
import {
  type OrderGraphRow,
  createOrderAccessToken,
  queryOrderById,
} from "../../lib/order-confirmation-builder"
import { resolveStoreName, resolveStoreUrl } from "../../lib/store-url"
import { graphAllPaged, type QueryGraphLike } from "../../lib/pagination"
import { issueReviewInvitesForDeliveredOrder } from "../reviews/invite-email"
import {
  processOneReviewInviteRequest,
  REVIEW_INVITE_REQUEST_KIND,
  type ReviewInviteRequestPayload,
} from "../reviews/invite-outbox"
import { POD_MODULE } from "../pod"
import type PodModuleService from "../pod/service"
import {
  loadRoutingConfig,
  routeSupplySource,
  type RoutingConfig,
  type SupplySourceCandidate,
} from "../pod/supply-selection"
import { FULFIL_MODULE } from "./index"
import {
  resolveSupplierRuntimeAdapter,
  SupplierNotConfiguredError,
} from "./adapters/registry"
import type {
  FulfilAdapter,
  FulfilOrderStatus,
  FulfilRequestStatus,
  FulfilShippingAddress,
  FulfilSubmitLine,
  SupplierMode,
} from "./adapters/types"
import {
  buildPrintFileFromSnapshot,
  computePrintSpecHash,
  extractPrintAreaFromSnapshot,
  extractSnapshotPhotoSignedUrls,
  PrintArtMissingError,
  resolveRepoDataDir,
  verifyStoredPrintPngBuffer,
  type SnapshotPrintSource,
} from "./print-builder"
import type FulfilModuleService from "./service"
import { isEnvFulfilSubmissionsPaused, type KnexLike } from "./service"
import { sendShipmentEmail, type ShipmentEmailData } from "./shipped-email"
import { buildSignedPrintAssetUrl } from "./signed-assets"
import {
  assertRequestTransition,
  canTransitionRequest,
  computeSafeOrderMargin,
  InvalidStateTransitionError,
  isLineReviewApprovedForCurrentPrint,
  isRequestMembershipMutable,
  parseMajorToMinorStrict,
  parseStrictMinorUnits,
  sanitizePayloadForStorage,
  StaleStateTransitionError,
  validateShippingAddressStrict,
} from "./state-machine"

export const STUCK_SUBMITTING_THRESHOLD_MS = 10 * 60 * 1000 // 10 minutes (Item 5)
export const ADAPTER_CALL_TIMEOUT_MS = 30 * 1000 // 30 seconds hard timeout < 10m stuck threshold (F5)
export const EMAIL_OUTBOX_STUCK_SENDING_THRESHOLD_MS = 15 * 60 * 1000 // 15 minutes (F26)
export const MISSING_FULFIL_STATE_MIN_AGE_MS = 15 * 60 * 1000 // 15 minutes before recovering paid order without state (T13 item 10)
export const RECOVERY_ORDER_LOOKBACK_DAYS = 30 // 30 days lookback for paid orders (F14)
export const MAX_SHIPPED_POLL_AGE_MS = 45 * 24 * 60 * 60 * 1000 // 45 days (Item 17)
export const SUPPLIER_UNREACHABLE_THRESHOLD = 3 // 3 consecutive failures (Item 20)
export const DEFAULT_HIGH_VALUE_ORDER_REVIEW_USD = 250

const HIGH_VALUE_REVIEW_PREFIX = "High-value order ("
const PAYMENT_ALERT_REASON_RE = /^\[(dispute|refund|payment_canceled)\]\s+/

export function isPaymentAlertReason(reason: unknown): boolean {
  return typeof reason === "string" && PAYMENT_ALERT_REASON_RE.test(reason.trim())
}

export function extractUnapprovedPaymentAlertReasons(
  state:
    | {
        attention_reason?: string | null
        manual_review_reasons?: unknown
        review_approved_by?: string | null
        review_approved_at?: Date | string | null
      }
    | null
    | undefined
): string[] {
  if (!state || (state.review_approved_by && state.review_approved_at)) return []
  const found: string[] = []
  if (isPaymentAlertReason(state.attention_reason)) {
    found.push(String(state.attention_reason).trim())
  }
  if (Array.isArray(state.manual_review_reasons)) {
    for (const r of state.manual_review_reasons) {
      if (isPaymentAlertReason(r)) {
        const s = String(r).trim()
        if (!found.includes(s)) found.push(s)
      }
    }
  }
  return found
}

/**
 * True while the order total itself or an unapproved payment alert still needs approval.
 * Every other review reason belongs to a line and is settled by approving that line.
 */
function hasUnapprovedOrderLevelReview(state: {
  manual_review_reasons?: unknown
  review_approved_by?: string | null
  review_approved_at?: Date | string | null
}): boolean {
  if (state.review_approved_by && state.review_approved_at) return false
  return (
    Array.isArray(state.manual_review_reasons) &&
    state.manual_review_reasons.some(
      (r) => String(r).startsWith(HIGH_VALUE_REVIEW_PREFIX) || isPaymentAlertReason(r)
    )
  )
}

export function resolveHighValueOrderReviewMinor(
  env: Record<string, string | undefined> = process.env
): number | null {
  const raw = env.HIGH_VALUE_ORDER_REVIEW_USD
  if (raw === undefined || raw === null) return DEFAULT_HIGH_VALUE_ORDER_REVIEW_USD * 100
  const trimmed = String(raw).trim().toLowerCase()
  if (!trimmed) return DEFAULT_HIGH_VALUE_ORDER_REVIEW_USD * 100
  if (trimmed === "0" || trimmed === "off" || trimmed === "false") return null
  const num = Number(trimmed)
  if (Number.isFinite(num) && num > 0) return Math.round(num * 100)
  return DEFAULT_HIGH_VALUE_ORDER_REVIEW_USD * 100
}

export class AdapterTimeoutError extends Error {
  readonly code = "adapter_call_timeout"
  readonly timeoutMs: number
  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`)
    this.name = "AdapterTimeoutError"
    this.timeoutMs = timeoutMs
  }
}

export async function withHardTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  const effectiveMs = Math.max(1, Math.min(timeoutMs, ADAPTER_CALL_TIMEOUT_MS))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AdapterTimeoutError(label, effectiveMs)), effectiveMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export interface VariantDesignInfo {
  templateHandle: string | null
  variantKey: string | null
  designUid?: string | null
  printMode?: "art-and-text" | "text-only"
  printArt?: Record<string, string> | null
  /**
   * Live template config with `print_area`. Only used for designs the customer cannot
   * personalize: those orders carry no snapshot, yet the supplier still needs a print file.
   */
  printConfig?: Record<string, unknown> | null
  templateVersion?: number | null
}

export interface RunFulfilmentOptions {
  dataDir?: string
  devPrintDir?: string
  dryRunLogDir?: string
  maxPixelSide?: number
  maxPrintPixelSide?: number
  baseUrl?: string
  nowMs?: number
  actor?: string
  env?: Record<string, string | undefined>
  routingConfig?: RoutingConfig
  adapterOverrides?: Record<string, FulfilAdapter>
  loadOrder?: (orderId: string) => Promise<OrderGraphRow | null>
  loadVariantInfo?: (variantId: string) => Promise<VariantDesignInfo>
  loadPhotoBinary?: (
    uploadId: string
  ) => Promise<{ buffer: Buffer; contentType: string; width?: number; height?: number } | null>
  skipPrivateFileStore?: boolean
  forceFileModuleStore?: boolean
  /**
   * For tests & demo seeds that want immediate submission without waiting 60 minutes.
   * NEVER set true in production subscribers.
   */
  bypassCancellationWindow?: boolean
  /**
   * Marks this order as a dev fixture order (Item 24: only fixture orders keep address in dev logs).
   */
  isFixtureOrder?: boolean
  /**
   * When true, prepares lines and requests without submitting to adapters.
   */
  prepareOnly?: boolean
  /**
   * Optional test hook injected between workflow steps to simulate crashes or races.
   */
  onStepHook?: (step: string) => Promise<void> | void
  /**
   * Optional hard timeout override for adapter calls (capped at ADAPTER_CALL_TIMEOUT_MS = 30s).
   */
  adapterTimeoutMs?: number
}

export interface RunFulfilmentResult {
  orderId: string
  orderNumber: string
  status: FulfilOrderStatus
  attentionReason: string | null
  requestCount: number
  submittedCount: number
  exportedCount: number
  scheduledCount: number
  heldCount: number
  failedCount: number
  manualReview: boolean
  manualReviewReasons: string[]
  revenueMinor: number
  costMinor: number | null
  marginMinor: number | null
  marginUnavailableReason: string | null
  costIsEstimate: boolean
}

export function loadCancellationWindowMinutes(dataDir?: string): {
  minutes: number
  placeholder: boolean
} {
  try {
    const file = join(resolveRepoDataDir(dataDir), "site.json")
    if (!existsSync(file)) return { minutes: 60, placeholder: true }
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      cancellationWindow?: { minutes?: unknown; placeholder?: unknown }
    }
    const mins = Number(parsed?.cancellationWindow?.minutes)
    return {
      minutes: Number.isFinite(mins) && mins >= 0 ? mins : 60,
      placeholder: parsed?.cancellationWindow?.placeholder !== false,
    }
  } catch {
    return { minutes: 60, placeholder: true }
  }
}

export function loadFulfilOnPolicy(dataDir?: string): "captured" | "authorized" {
  try {
    const file = join(resolveRepoDataDir(dataDir), "site.json")
    if (!existsSync(file)) return "captured"
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { fulfilOn?: unknown }
    return parsed?.fulfilOn === "authorized" ? "authorized" : "captured"
  } catch {
    return "captured"
  }
}

function parseOptionalNumericAmount(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (typeof raw === "object") {
    const obj = raw as { value?: unknown; numeric?: unknown }
    if (obj.numeric !== undefined) return parseOptionalNumericAmount(obj.numeric)
    if (obj.value !== undefined) return parseOptionalNumericAmount(obj.value)
  }
  return null
}

function computeExpectedOrderTotal(order: OrderGraphRow): number | null {
  const direct = parseOptionalNumericAmount(order.total)
  if (direct !== null) return direct
  const items = Array.isArray(order.items) ? order.items : []
  if (items.length === 0) return null
  let sum = 0
  for (const item of items) {
    const lineTotal = parseOptionalNumericAmount(item.total)
    if (lineTotal !== null) {
      sum += lineTotal
    } else {
      const unit = parseOptionalNumericAmount(item.unit_price) ?? 0
      sum += unit * Number(item.quantity || 1)
    }
  }
  const shipping = parseOptionalNumericAmount(order.shipping_total ?? order.shipping_subtotal) ?? 0
  const tax = parseOptionalNumericAmount(order.tax_total) ?? 0
  const discount = parseOptionalNumericAmount(order.discount_total ?? order.discount_subtotal) ?? 0
  return Math.max(0, sum + shipping + tax - discount)
}

/**
 * Item 6 (R15) & F11: Verifies order is paid in full (per `data/site.json` `fulfilOn`),
 * comparing net captured/authorised amount against order total minus refunds.
 * A shortfall returns `{ eligible: false, reason: "payment_incomplete" }`.
 */
export function verifyOrderPaymentEligible(
  order: OrderGraphRow,
  fulfilOn: "captured" | "authorized" = "captured"
): { eligible: boolean; reason?: string } {
  const orderStatus = String(order.status || "").toLowerCase()
  if (orderStatus === "canceled" || orderStatus === "cancelled" || order.canceled_at) {
    return { eligible: false, reason: "order_cancelled" }
  }

  const payStatus = String(order.payment_status || "").toLowerCase()
  if (
    payStatus === "refunded" ||
    payStatus === "partially_refunded" ||
    payStatus === "canceled" ||
    payStatus === "cancelled"
  ) {
    return { eligible: false, reason: `order_payment_${payStatus}` }
  }

  const collections = Array.isArray(order.payment_collections) ? order.payment_collections : []
  const orderCurrency = String(order.currency_code || "").trim().toUpperCase()
  let totalCaptured = 0
  let totalAuthorized = 0
  let totalRefunded = 0
  let hasNumericCaptureData = false
  let hasNumericAuthData = false

  for (const col of collections) {
    const colStatus = String(col.status || "").toLowerCase()
    const colRefunded = parseOptionalNumericAmount(col.refunded_amount)
    if (colRefunded !== null && colRefunded > 0) {
      totalRefunded += colRefunded
    }
    if (colStatus === "canceled" || colStatus === "cancelled") {
      return { eligible: false, reason: "payment_collection_cancelled" }
    }
    const colCurrency = String(col.currency_code || "").trim().toUpperCase()
    if (orderCurrency && colCurrency && colCurrency !== orderCurrency) {
      return { eligible: false, reason: "payment_incomplete" }
    }

    const colCaptured = parseOptionalNumericAmount(col.captured_amount)
    if (colCaptured !== null) {
      hasNumericCaptureData = true
      totalCaptured += colCaptured
    } else if (Array.isArray(col.payments) && col.payments.length > 0) {
      let paymentSum = 0
      let sawPaymentAmt = false
      for (const p of col.payments) {
        if (p.captured_at && !p.canceled_at) {
          const pAmt = parseOptionalNumericAmount(p.amount)
          if (pAmt !== null) {
            sawPaymentAmt = true
            paymentSum += pAmt
          }
        }
      }
      if (sawPaymentAmt) {
        hasNumericCaptureData = true
        totalCaptured += paymentSum
      }
    }

    const colAuthorized = parseOptionalNumericAmount(col.authorized_amount)
    if (colAuthorized !== null) {
      hasNumericAuthData = true
      totalAuthorized += colAuthorized
    } else if (colCaptured !== null) {
      hasNumericAuthData = true
      totalAuthorized += colCaptured
    }
  }

  if (totalRefunded > 0) {
    const expectedTotal = computeExpectedOrderTotal(order)
    if (expectedTotal !== null && expectedTotal > 0 && totalRefunded >= expectedTotal - 0.005) {
      return { eligible: false, reason: "order_refunded" }
    }
    return { eligible: false, reason: "order_refunded" }
  }

  // Evaluate payment capture/authorization evidence
  const hasCaptured =
    payStatus === "captured" ||
    collections.some(
      (c) =>
        String(c.status || "").toLowerCase() === "completed" ||
        ((parseOptionalNumericAmount(c.captured_amount) ?? 0) > 0) ||
        (c.payments || []).some((p) => Boolean(p.captured_at) && !p.canceled_at)
    )

  const hasAuthorized =
    hasCaptured ||
    payStatus === "authorized" ||
    collections.some(
      (c) =>
        String(c.status || "").toLowerCase() === "authorized" ||
        ((parseOptionalNumericAmount(c.authorized_amount) ?? 0) > 0) ||
        (c.payment_sessions || []).some(
          (s) => String(s.status || "").toLowerCase() === "authorized"
        )
    )

  if (fulfilOn === "captured" && !hasCaptured) {
    return { eligible: false, reason: "payment_not_captured" }
  }
  if (fulfilOn === "authorized" && !hasAuthorized) {
    return { eligible: false, reason: "payment_not_authorized" }
  }

  // F11: Compare captured (or authorised, per fulfilOn) amount against payable order total minus refunds
  const expectedTotal = computeExpectedOrderTotal(order)
  if (expectedTotal !== null && expectedTotal > 0) {
    const netTarget = Math.max(0, expectedTotal - totalRefunded)
    if (fulfilOn === "captured" && (hasNumericCaptureData || collections.length > 0)) {
      const effectiveCaptured = hasNumericCaptureData ? totalCaptured : 0
      if (effectiveCaptured - totalRefunded + 0.005 < netTarget) {
        return { eligible: false, reason: "payment_incomplete" }
      }
    }
    if (fulfilOn === "authorized" && (hasNumericAuthData || hasNumericCaptureData || collections.length > 0)) {
      const effectiveAuth = Math.max(
        hasNumericCaptureData ? totalCaptured : 0,
        hasNumericAuthData ? totalAuthorized : 0
      )
      if (effectiveAuth - totalRefunded + 0.005 < netTarget) {
        return { eligible: false, reason: "payment_incomplete" }
      }
    }
  }

  return { eligible: true }
}

function resolveOptionalPgConnection(
  container: Pick<MedusaContainer, "resolve">
): KnexLike | null {
  try {
    const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as KnexLike
    return pg && typeof pg.raw === "function" ? pg : null
  } catch {
    return null
  }
}

export async function recordAuditLog(
  fulfilService: FulfilModuleService,
  entry: {
    orderId: string
    requestId?: string | null
    action: string
    actor: string
    fromState?: string | null
    toState?: string | null
    reason?: string | null
    supplierReference?: string | null
    generation?: number | null
    affectedLines?: string[] | null
    metadata?: Record<string, unknown> | null
  }
): Promise<void> {
  if (typeof fulfilService.createFulfilAuditLogs !== "function") return
  await fulfilService.createFulfilAuditLogs({
    order_id: entry.orderId,
    request_id: entry.requestId ?? null,
    action: entry.action,
    actor: entry.actor,
    from_state: entry.fromState ?? null,
    to_state: entry.toState ?? null,
    reason: entry.reason ?? null,
    supplier_reference: entry.supplierReference ?? null,
    generation: entry.generation ?? null,
    affected_lines: (entry.affectedLines ?? null) as unknown as Record<string, unknown> | null,
    metadata: entry.metadata ?? null,
  })
}

/**
 * Item 27 (Section 4.2): Global pause switch via `FULFIL_SUBMISSIONS=paused` env var
 * OR database `fulfil_setting` row (`submissions_paused = 'paused'`).
 */
export async function isFulfilmentPaused(
  container: Pick<MedusaContainer, "resolve">,
  env: Record<string, string | undefined> = process.env
): Promise<{
  paused: boolean
  envPaused: boolean
  dbPaused: boolean
  source: "env" | "db" | "none"
  reason: string | null
  updatedBy: string | null
}> {
  const envState = isEnvFulfilSubmissionsPaused(env)
  const envPaused = envState.paused
  let dbPaused = false
  let reason: string | null = null
  let updatedBy: string | null = null

  try {
    const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
    if (typeof fulfilService.listFulfilSettings === "function") {
      const rows = await fulfilService.listFulfilSettings(
        { key: "submissions_paused" },
        { take: 1 }
      )
      const row = rows[0]
      if (row && String(row.value || "").trim().toLowerCase() !== "active") {
        dbPaused = true
        reason = row.reason ?? "Paused via admin toggle"
        updatedBy = row.updated_by ?? null
      }
    }
  } catch {
    // Setting table optional in minimal mocks
  }

  if (envPaused) {
    return {
      paused: true,
      envPaused: true,
      dbPaused,
      source: "env",
      reason: envState.reason || "FULFIL_SUBMISSIONS=paused environment switch is active",
      updatedBy: "env",
    }
  }
  if (dbPaused) {
    return {
      paused: true,
      envPaused: false,
      dbPaused: true,
      source: "db",
      reason,
      updatedBy,
    }
  }
  return {
    paused: false,
    envPaused: false,
    dbPaused: false,
    source: "none",
    reason: null,
    updatedBy: null,
  }
}

export async function setFulfilmentPaused(
  container: Pick<MedusaContainer, "resolve">,
  input: { paused: boolean; actor: string; reason?: string }
): Promise<{ paused: boolean; value: "paused" | "active" }> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const nextVal: "paused" | "active" = input.paused ? "paused" : "active"
  const existing = await fulfilService.listFulfilSettings(
    { key: "submissions_paused" },
    { take: 1 }
  )
  const prevVal = existing[0]?.value || "active"

  if (existing[0]) {
    await fulfilService.updateFulfilSettings({
      id: existing[0].id,
      value: nextVal,
      updated_by: input.actor,
      reason: input.reason ?? null,
    })
  } else {
    await fulfilService.createFulfilSettings({
      key: "submissions_paused",
      value: nextVal,
      updated_by: input.actor,
      reason: input.reason ?? null,
    })
  }

  await recordAuditLog(fulfilService, {
    orderId: "_global",
    action: "pause_toggle",
    actor: input.actor,
    fromState: prevVal,
    toState: nextVal,
    reason: input.reason || (input.paused ? "Submissions paused" : "Submissions resumed"),
  })

  return { paused: input.paused, value: nextVal }
}

async function defaultLoadVariantInfo(
  container: Pick<MedusaContainer, "resolve">,
  variantId: string
): Promise<VariantDesignInfo> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "options.value",
      "options.option.title",
      "product.pod_template.handle",
      "product.pod_template.version",
      "product.pod_template.print_area",
      "product.pod_template.personaliser_config",
      "product.pod_design.uid",
      "product.pod_design.overrides",
      "product.pod_design.print_mode",
      "product.pod_design.print_art",
    ],
    filters: { id: variantId },
  })
  const row = (
    data as Array<{
      id: string
      options?: Array<{ value: string; option?: { title: string } }>
      product?: {
        pod_template?: {
          handle?: string
          version?: number
          print_area?: Record<string, unknown> | null
          personaliser_config?: Record<string, unknown> | null
        } | null
        pod_design?: {
          uid?: string
          overrides?: Record<string, unknown> | null
          print_mode?: "art-and-text" | "text-only"
          print_art?: Record<string, string> | null
        } | null
      } | null
    }>
  )[0]
  if (!row) return { templateHandle: null, variantKey: null }
  const optionMap: Record<string, string> = {}
  for (const ov of row.options || []) {
    if (ov.option?.title) optionMap[ov.option.title] = ov.value
  }
  const design = row.product?.pod_design
  const template = row.product?.pod_template
  const printConfig =
    template?.handle && template.personaliser_config && template.print_area
      ? {
          ...applyOverrides(
            template.personaliser_config as unknown as PersonaliserConfig,
            (design?.overrides ?? null) as unknown as Parameters<typeof applyOverrides>[1],
            template.handle,
            template.version ?? 1
          ),
          print_area: template.print_area,
        }
      : null
  return {
    templateHandle: row.product?.pod_template?.handle || null,
    variantKey: Object.keys(optionMap).length > 0 ? buildVariantKey(optionMap) : null,
    designUid: design?.uid || null,
    printMode: design?.print_mode === "text-only" ? "text-only" : "art-and-text",
    printArt: design?.print_art ?? null,
    printConfig: printConfig as Record<string, unknown> | null,
    templateVersion: template?.version ?? null,
  }
}

/**
 * Item 17 (R13): Aggregate order status considers ALL non-cancelled order lines.
 * The order is `delivered` ONLY when EVERY non-cancelled line belongs to a `delivered` request;
 * otherwise `partially_shipped` or `partially_delivered` as appropriate.
 */
export function deriveOrderStatus(
  lines: Array<{ id: string; cancelled?: boolean | null; request_id?: string | null }>,
  requests: Array<{ id: string; status: string; error_message?: string | null }>,
  existingStatus?: string | null,
  hasBlockingIssue = false
): { status: FulfilOrderStatus; attentionReason: string | null } {
  if (existingStatus === "cancelled") {
    return { status: "cancelled", attentionReason: null }
  }
  if (existingStatus === "cancellation_needs_attention") {
    return { status: "cancellation_needs_attention", attentionReason: "partial_cancellation" }
  }
  if (existingStatus === "cancel_requested") {
    return { status: "cancel_requested", attentionReason: null }
  }

  const activeLines = lines.filter((l) => !l.cancelled)
  const reqById = new Map(requests.map((r) => [r.id, r]))
  const activeRequests = requests.filter((r) => r.status !== "cancelled")

  if (activeLines.length === 0) {
    if (requests.length > 0 && requests.every((r) => r.status === "cancelled")) {
      return { status: "cancelled", attentionReason: null }
    }
    return { status: "new", attentionReason: null }
  }

  if (hasBlockingIssue) {
    return { status: "needs_attention", attentionReason: "blocking_fulfilment_issue" }
  }

  const failedReq = activeRequests.find(
    (r) => r.status === "failed" || r.status === "submit_unknown"
  )
  if (failedReq) {
    return {
      status: "needs_attention",
      attentionReason:
        failedReq.status === "submit_unknown"
          ? "submit_outcome_unknown"
          : failedReq.error_message || "supplier_request_failed",
    }
  }

  // Evaluate status of EVERY active line
  let deliveredLines = 0
  let shippedOrDeliveredLines = 0
  let inProdLines = 0
  let heldLines = 0
  let scheduledLines = 0
  let unattachedLines = 0

  for (const line of activeLines) {
    const req = line.request_id ? reqById.get(line.request_id) : undefined
    if (!req || req.status === "cancelled") {
      unattachedLines += 1
      continue
    }
    if (req.status === "delivered") {
      deliveredLines += 1
      shippedOrDeliveredLines += 1
    } else if (req.status === "shipped") {
      shippedOrDeliveredLines += 1
    } else if (
      req.status === "in_production" ||
      req.status === "submitted" ||
      req.status === "exported" ||
      req.status === "submitting"
    ) {
      inProdLines += 1
    } else if (req.status === "held_for_review") {
      heldLines += 1
    } else if (req.status === "scheduled") {
      scheduledLines += 1
    }
  }

  if (unattachedLines > 0 && deliveredLines === 0 && shippedOrDeliveredLines === 0) {
    return {
      status: "needs_attention",
      attentionReason: `${unattachedLines} line(s) have no active supplier request`,
    }
  }

  if (deliveredLines === activeLines.length) {
    return { status: "delivered", attentionReason: null }
  }
  if (deliveredLines > 0) {
    return { status: "partially_delivered", attentionReason: null }
  }
  if (shippedOrDeliveredLines === activeLines.length) {
    return { status: "shipped", attentionReason: null }
  }
  if (shippedOrDeliveredLines > 0) {
    return { status: "partially_shipped", attentionReason: null }
  }
  if (heldLines > 0 && inProdLines === 0) {
    return { status: "held_for_review", attentionReason: "manual_review_required" }
  }
  if (inProdLines > 0) {
    return { status: "in_production", attentionReason: null }
  }
  if (scheduledLines > 0) {
    return { status: "scheduled", attentionReason: null }
  }
  return { status: "new", attentionReason: null }
}

/**
 * F4: Transitions a request row strictly through the state machine via atomic CAS + same-transaction audit.
 * Every status change on `fulfil_request` goes through this single function (and `transitionRequestStatusAtomic`).
 */
export async function transitionRequestStatus(
  fulfilService: FulfilModuleService,
  req: {
    id: string
    order_id: string
    status: string
    claim_token?: string | null
    supplier_reference?: string | null
    generation?: number | null
  },
  toStatus: FulfilRequestStatus,
  updates: Record<string, unknown>,
  audit: { actor: string; reason: string; action?: string; affectedLines?: string[] },
  casOptions?: {
    pg?: KnexLike | null
    expectedClaimToken?: string | null
    now?: Date
  }
): Promise<void> {
  const fromStatus = req.status as FulfilRequestStatus
  if (!canTransitionRequest(fromStatus, toStatus)) {
    await recordAuditLog(fulfilService, {
      orderId: req.order_id,
      requestId: req.id,
      action: "rejected_transition",
      actor: audit.actor,
      fromState: fromStatus,
      toState: toStatus,
      reason: `Rejected invalid transition: ${audit.reason}`,
      supplierReference: req.supplier_reference ?? null,
      generation: req.generation ?? 1,
    })
    assertRequestTransition(fromStatus, toStatus, audit.reason)
  }

  const res = await fulfilService.transitionRequestStatusAtomic({
    requestId: req.id,
    orderId: req.order_id,
    expectedFromStatuses: [fromStatus],
    toStatus,
    expectedClaimToken: casOptions?.expectedClaimToken ?? null,
    updates,
    audit: {
      actor: audit.actor,
      action: audit.action || "state_change",
      reason: audit.reason,
      supplierReference:
        (updates.supplier_reference as string | null | undefined) ?? req.supplier_reference ?? null,
      generation: req.generation ?? 1,
      affectedLines: audit.affectedLines ?? null,
    },
    pg: casOptions?.pg ?? null,
    now: casOptions?.now,
  })

  if (!res.transitioned) {
    throw new StaleStateTransitionError(
      req.id,
      [fromStatus],
      res.fromStatus ?? null,
      toStatus,
      res.conflictReason
    )
  }
}

async function submitClaimedRequest(
  container: Pick<MedusaContainer, "resolve">,
  params: {
    orderId: string
    orderNumber: string
    order: OrderGraphRow
    shippingAddress: FulfilShippingAddress
    reqId: string
    lines: Array<{
      id: string
      order_line_item_id: string
      product_title: string
      variant_title: string | null
      template_handle: string | null
      variant_key: string | null
      supplier_sku: string | null
      quantity: number
      unit_price_minor: number
      cost_minor: number | null
      cost_currency: string | null
      snapshot_id: string | null
      print_file_key: string | null
      print_file_dev_path: string | null
      print_width_px: number | null
      print_height_px: number | null
    }>
    supplierRow: {
      code: string
      adapter_key: string
      mode: SupplierMode
      active: boolean
    }
    photoUrlsByLineId: Map<string, Record<string, string>>
    options: RunFulfilmentOptions
    actor: string
  }
): Promise<{ outcome: "submitted" | "exported" | "skipped_not_claimed" | "submit_unknown" | "failed"; error?: string }> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const pg = resolveOptionalPgConnection(container)
  const env = params.options.env ?? process.env
  const nowMs = params.options.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const fulfilOn = loadFulfilOnPolicy(params.options.dataDir)
  const adapterTimeoutMs = params.options.adapterTimeoutMs ?? ADAPTER_CALL_TIMEOUT_MS

  // Reload active lines strictly belonging to this request (F13: immutable request membership)
  const dbReqLines = await fulfilService.listAllOrderLines({
    order_id: params.orderId,
    request_id: params.reqId,
  })
  const activeReqLines = dbReqLines
    .filter((l) => !l.cancelled && l.request_id === params.reqId)
    .map((l) => ({
      id: l.id,
      order_line_item_id: l.order_line_item_id,
      product_title: l.product_title,
      variant_title: l.variant_title,
      template_handle: l.template_handle,
      variant_key: l.variant_key,
      supplier_sku: l.supplier_sku,
      quantity: Number(l.quantity || 1),
      unit_price_minor: Number(l.unit_price_minor || 0),
      cost_minor: l.cost_minor !== null ? Number(l.cost_minor) : null,
      cost_currency: l.cost_currency,
      snapshot_id: l.snapshot_id,
      print_file_key: l.print_file_key,
      print_file_dev_path: l.print_file_dev_path,
      print_width_px: l.print_width_px,
      print_height_px: l.print_height_px,
    }))
  const effectiveLines = activeReqLines.length > 0 ? activeReqLines : params.lines

  // Item 3, 12, F4, F10, F15: Atomic DB compare-and-set claim BEFORE any adapter call.
  // Checks global pause, per-supplier pause, cancellation state, and manual review approvals
  // for the current print file INSIDE the claim transaction and writes the audit row atomically.
  const claimToken = `clm_${randomBytes(12).toString("hex")}`
  const claimed = await fulfilService.claimRequestForSubmission(
    params.reqId,
    claimToken,
    nowDate,
    ["pending"],
    pg,
    {
      orderId: params.orderId,
      actor: params.actor,
      affectedLines: effectiveLines.map((l) => l.order_line_item_id),
      env,
      podService,
    }
  )
  if (!claimed) {
    // If blocked because global/supplier pause is active, move pending -> scheduled cleanly
    const pauseState = await isFulfilmentPaused(container, env)
    const freshSups = await podService.listAllPodSuppliers()
    const freshSup = freshSups.find((s) => s.code === params.supplierRow.code)
    if (pauseState.paused || freshSup?.submissions_paused) {
      const reqs = await fulfilService.listFulfilRequests({ id: params.reqId }, { take: 1 })
      if (reqs[0] && reqs[0].status === "pending") {
        try {
          await transitionRequestStatus(
            fulfilService,
            reqs[0],
            "scheduled",
            {},
            {
              actor: params.actor,
              reason: pauseState.paused
                ? pauseState.reason || "Submissions paused"
                : `Supplier "${params.supplierRow.code}" submissions paused`,
            },
            { pg, now: nowDate }
          )
        } catch (err) {
          if (!(err instanceof StaleStateTransitionError)) throw err
        }
      }
    }
    return { outcome: "skipped_not_claimed" }
  }

  const reqRows = await fulfilService.listFulfilRequests({ id: params.reqId }, { take: 1 })
  const reqRow = reqRows[0]
  if (!reqRow) return { outcome: "skipped_not_claimed" }

  if (params.options.onStepHook) {
    await params.options.onStepHook("after_claim")
  }

  // F15: Re-check global pause and fresh per-supplier pause immediately before adapter call
  const preCallPause = await isFulfilmentPaused(container, env)
  const freshSuppliers = await podService.listAllPodSuppliers()
  const freshSupplierRow = freshSuppliers.find((s) => s.code === reqRow.supplier_code)
  if (preCallPause.paused || !freshSupplierRow || !freshSupplierRow.active || freshSupplierRow.submissions_paused) {
    const pauseReason = preCallPause.paused
      ? preCallPause.reason || "Global submissions paused"
      : `Supplier "${reqRow.supplier_code}" is paused or inactive`
    await transitionRequestStatus(
      fulfilService,
      { ...reqRow, status: "submitting" },
      "failed",
      { error_message: `Aborted before adapter call: ${pauseReason}` },
      { actor: params.actor, reason: pauseReason },
      { pg, expectedClaimToken: claimToken, now: nowDate }
    )
    return { outcome: "failed", error: pauseReason }
  }

  // Item 6 (R15) & F11: Re-verify fresh order payment/cancellation/refund immediately before adapter call
  const freshOrder = params.options.loadOrder
    ? await params.options.loadOrder(params.orderId)
    : await queryOrderById(container, params.orderId)

  if (!freshOrder) {
    await transitionRequestStatus(
      fulfilService,
      { ...reqRow, status: "submitting" },
      "failed",
      { error_message: "Order disappeared before adapter submission." },
      { actor: params.actor, reason: "Order not found on pre-submit re-check" },
      { pg, expectedClaimToken: claimToken, now: nowDate }
    )
    return { outcome: "failed", error: "Order not found" }
  }

  const freshPayCheck = verifyOrderPaymentEligible(freshOrder, fulfilOn)
  if (!freshPayCheck.eligible) {
    await transitionRequestStatus(
      fulfilService,
      { ...reqRow, status: "submitting" },
      "failed",
      { error_message: `Pre-submit payment check failed: ${freshPayCheck.reason}` },
      { actor: params.actor, reason: `Payment check blocked submit: ${freshPayCheck.reason}` },
      { pg, expectedClaimToken: claimToken, now: nowDate }
    )
    return { outcome: "failed", error: freshPayCheck.reason }
  }

  // Re-check order state for cancel_requested right before adapter call
  const freshStates = await fulfilService.listFulfilOrderStates(
    { order_id: params.orderId },
    { take: 1 }
  )
  if (
    freshStates[0] &&
    (freshStates[0].status === "cancel_requested" || freshStates[0].status === "cancelled")
  ) {
    await transitionRequestStatus(
      fulfilService,
      { ...reqRow, status: "submitting" },
      "failed",
      { error_message: "Aborted submission because cancellation was requested." },
      { actor: params.actor, reason: "Cancellation requested prior to adapter call" },
      { pg, expectedClaimToken: claimToken, now: nowDate }
    )
    return { outcome: "failed", error: "cancel_requested" }
  }

  // Resolve adapter explicitly from fresh supplier.mode (Item 9)
  let resolvedAdapter
  try {
    resolvedAdapter = resolveSupplierRuntimeAdapter(freshSupplierRow.adapter_key, env, {
      mode: freshSupplierRow.mode,
      adapterOverrides: params.options.adapterOverrides,
      dryRunLogDir: params.options.dryRunLogDir,
    })
  } catch (err) {
    const code =
      err instanceof SupplierNotConfiguredError
        ? "supplier_not_configured"
        : errorMessage(err)
    await transitionRequestStatus(
      fulfilService,
      { ...reqRow, status: "submitting" },
      "failed",
      { error_message: code },
      { actor: params.actor, reason: `Adapter resolution failed: ${code}` },
      { pg, expectedClaimToken: claimToken, now: nowDate }
    )
    return { outcome: "failed", error: code }
  }

  // Build submit lines (Item 23 / R27: always include fresh photo links from snapshots!)
  const submitLines: FulfilSubmitLine[] = []
  for (const line of effectiveLines) {
    let answers: Array<{ label: string; value: string }> = []
    let photoUrls = params.photoUrlsByLineId.get(line.order_line_item_id) || {}

    if (line.snapshot_id) {
      const snaps = await podService.listPersonalisationSnapshots(
        { id: line.snapshot_id },
        { take: 1 }
      )
      const snap = snaps[0]
      if (snap) {
        answers = formatAnswersSummary(
          snap.resolved_config as unknown as PersonaliserConfig,
          (snap.canonical_answers || {}) as PersonaliserData
        )
        if (Object.keys(photoUrls).length === 0) {
          photoUrls = extractSnapshotPhotoSignedUrls(
            {
              id: snap.id,
              template_handle: snap.template_handle,
              template_version: snap.template_version,
              resolved_config: snap.resolved_config as Record<string, unknown>,
              canonical_answers: snap.canonical_answers as Record<string, unknown>,
            },
            { nowMs, baseUrl: params.options.baseUrl, env }
          )
        }
      }
    }

    let printSignedUrl: string | null = null
    if (line.print_file_key) {
      printSignedUrl = buildSignedPrintAssetUrl(line.print_file_key, {
        nowMs,
        baseUrl: params.options.baseUrl,
        env,
      }).url
    }

    submitLines.push({
      line_item_id: line.order_line_item_id,
      title: line.product_title,
      variant_title: line.variant_title,
      template_handle: line.template_handle || "",
      variant_key: line.variant_key || "",
      supplier_sku: line.supplier_sku || "",
      quantity: Number(line.quantity || 1),
      unit_price_minor: parseStrictMinorUnits(Number(line.unit_price_minor), "unit_price_minor"),
      unit_cost_minor: parseStrictMinorUnits(Number(line.cost_minor), "cost_minor"),
      currency: line.cost_currency || (params.order.currency_code || "USD").toUpperCase(),
      print_file_key: line.print_file_key,
      print_file_url: printSignedUrl,
      print_file_local_path: line.print_file_dev_path,
      print_width_px: line.print_width_px,
      print_height_px: line.print_height_px,
      photo_signed_urls: photoUrls,
      personalisation_answers: answers,
    })
  }

  await recordAuditLog(fulfilService, {
    orderId: params.orderId,
    requestId: reqRow.id,
    action: "adapter_call",
    actor: params.actor,
    fromState: "submitting",
    toState: "submitting",
    reason: `Calling ${resolvedAdapter.effectiveKey}.submit (mode=${resolvedAdapter.mode})`,
    generation: Number(reqRow.generation || 1),
    affectedLines: submitLines.map((l) => l.line_item_id),
  })

  try {
    const submitRes = await withHardTimeout(
      resolvedAdapter.adapter.submit({
        request_id: reqRow.id,
        generation: Number(reqRow.generation || 1),
        idempotency_key: reqRow.idempotency_key,
        order_id: params.orderId,
        order_number: params.orderNumber,
        supplier_code: reqRow.supplier_code,
        ship_from_country: reqRow.ship_from_country,
        customer_email: params.order.email || "",
        shipping_address: params.shippingAddress,
        lines: submitLines,
        created_at: nowDate.toISOString(),
        is_fixture_order: params.options.isFixtureOrder,
      }),
      adapterTimeoutMs,
      `${resolvedAdapter.effectiveKey}.submit`
    )

    // Item 24 (R31): sanitize stored payload_json copy
    const storedPayload = sanitizePayloadForStorage(submitRes.payload, {
      isFixtureOrder: params.options.isFixtureOrder,
      env,
    })

    const nextStatus: FulfilRequestStatus = submitRes.status
    await transitionRequestStatus(
      fulfilService,
      { ...reqRow, status: "submitting" },
      nextStatus,
      {
        effective_adapter_key: resolvedAdapter.effectiveKey,
        mode: resolvedAdapter.mode,
        is_dry_run: submitRes.dry_run,
        supplier_reference: submitRes.reference,
        payload_json: storedPayload,
        payload_log_path: submitRes.payload_log_path ?? null,
        manual_export_csv_path: submitRes.manual_export_csv_path ?? null,
        manual_bundle_dir: submitRes.manual_bundle_dir ?? null,
        submitted_at: nextStatus === "exported" ? null : new Date(submitRes.submitted_at),
        exported_at: nextStatus === "exported" ? new Date(submitRes.submitted_at) : null,
        error_message: null,
      },
      {
        actor: params.actor,
        reason:
          nextStatus === "exported"
            ? `Manual export created (${submitRes.reference})`
            : `Adapter accepted request (${submitRes.reference})`,
        affectedLines: submitLines.map((l) => l.line_item_id),
      },
      { pg, expectedClaimToken: claimToken, now: nowDate }
    )

    return { outcome: nextStatus === "exported" ? "exported" : "submitted" }
  } catch (err) {
    // Item 4 (R02): Adapter error/timeout AFTER claim moves request to `submit_unknown`, NEVER back to `pending`!
    // Exception: explicit local pre-flight refusals (DryRunRefusedInProductionError, MerchizeUnverifiedLiveError)
    // that definitely did not transmit to a supplier may fail cleanly as `failed`.
    const errCode = (err as { code?: string })?.code
    const errMsg = errorMessage(err)
    const isLocalPreSendRefusal =
      errCode === "dry_run_refused_in_production" ||
      errCode === "merchize_unverified_mapping" ||
      errCode === "supplier_not_configured"

    const targetStatus: FulfilRequestStatus = isLocalPreSendRefusal ? "failed" : "submit_unknown"
    try {
      await transitionRequestStatus(
        fulfilService,
        { ...reqRow, status: "submitting" },
        targetStatus,
        { error_message: errMsg },
        {
          actor: params.actor,
          reason: isLocalPreSendRefusal
            ? `Blocked before sending: ${errMsg}`
            : `Adapter threw after claim (outcome unknown): ${errMsg}`,
          affectedLines: submitLines.map((l) => l.line_item_id),
        },
        { pg, expectedClaimToken: claimToken, now: nowDate }
      )
    } catch (transitionErr) {
      if (!(transitionErr instanceof StaleStateTransitionError)) throw transitionErr
    }
    return { outcome: isLocalPreSendRefusal ? "failed" : "submit_unknown", error: errMsg }
  }
}

/**
 * Main fulfilment workflow entry point.
 * Enforces payment check, shipping address validation, print_art check, print build & readback
 * verification, manual_review hold, cancellation window scheduling, global pause switch, and
 * atomic DB CAS claim before calling any adapter.
 */
export async function runOrderFulfilment(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string,
  options: RunFulfilmentOptions = {}
): Promise<RunFulfilmentResult> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const env = options.env ?? process.env
  const nowMs = options.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const actor = options.actor || "system"

  // Item 16 (R45): Validate routing.json strictly (throws if missing or invalid)
  const routingConfig = options.routingConfig || loadRoutingConfig()

  const order = options.loadOrder
    ? await options.loadOrder(orderId)
    : await queryOrderById(container, orderId)

  if (!order) {
    throw new Error(`Order "${orderId}" not found for fulfilment.`)
  }

  const orderNumber = order.display_id ? String(order.display_id) : order.id
  const currency = (order.currency_code || "USD").toUpperCase()
  const fulfilOn = loadFulfilOnPolicy(options.dataDir)

  // Check existing state
  const existingStates = await fulfilService.listFulfilOrderStates({ order_id: order.id }, { take: 1 })
  let orderState = existingStates[0] || null

  if (
    orderState &&
    (orderState.status === "cancelled" ||
      orderState.status === "cancel_requested" ||
      orderState.status === "cancellation_needs_attention")
  ) {
    const existingLines = await fulfilService.listAllOrderLines({ order_id: order.id })
    const existingReqs = await fulfilService.listAllRequests({ order_id: order.id })
    return {
      orderId: order.id,
      orderNumber,
      status: orderState.status as FulfilOrderStatus,
      attentionReason: orderState.attention_reason ?? null,
      requestCount: existingReqs.filter((r) => r.status !== "cancelled").length,
      submittedCount: 0,
      exportedCount: 0,
      scheduledCount: 0,
      heldCount: 0,
      failedCount: 0,
      manualReview: Boolean(orderState.manual_review),
      manualReviewReasons: Array.isArray(orderState.manual_review_reasons)
        ? (orderState.manual_review_reasons as unknown as string[])
        : [],
      revenueMinor: Number(orderState.revenue_minor || 0),
      costMinor: orderState.cost_minor !== null ? Number(orderState.cost_minor) : null,
      marginMinor: orderState.margin_minor !== null ? Number(orderState.margin_minor) : null,
      marginUnavailableReason: orderState.margin_unavailable_reason ?? null,
      costIsEstimate: Boolean(orderState.cost_is_estimate),
    }
  }

  // Item 6 (R15) & F11: Check payment eligibility at workflow start
  const payCheck = verifyOrderPaymentEligible(order, fulfilOn)
  if (!payCheck.eligible) {
    const isPaymentIncomplete = payCheck.reason === "payment_incomplete"
    let parkedStatus: FulfilOrderStatus = (orderState?.status as FulfilOrderStatus) || "new"
    if (isPaymentIncomplete) {
      parkedStatus = "needs_attention"
      if (orderState) {
        await fulfilService.updateFulfilOrderStates({
          id: orderState.id,
          status: "needs_attention",
          attention_reason: "payment_incomplete",
        })
      } else {
        orderState = await fulfilService.createFulfilOrderStates({
          order_id: order.id,
          order_number: orderNumber,
          customer_email: order.email || null,
          destination_country: null,
          status: "needs_attention",
          attention_reason: "payment_incomplete",
          currency: (order.currency_code || "USD").toUpperCase(),
          revenue_minor: 0,
          cost_minor: 0,
          margin_minor: null,
        })
      }
    }
    await recordAuditLog(fulfilService, {
      orderId: order.id,
      action: "payment_gate_blocked",
      actor,
      fromState: orderState?.status ?? null,
      toState: parkedStatus,
      reason: `Payment eligibility check failed: ${payCheck.reason}`,
    })
    return {
      orderId: order.id,
      orderNumber,
      status: parkedStatus,
      attentionReason: payCheck.reason || "payment_not_eligible",
      requestCount: 0,
      submittedCount: 0,
      exportedCount: 0,
      scheduledCount: 0,
      heldCount: 0,
      failedCount: 0,
      manualReview: false,
      manualReviewReasons: [],
      revenueMinor: 0,
      costMinor: null,
      marginMinor: null,
      marginUnavailableReason: payCheck.reason || null,
      costIsEstimate: true,
    }
  }

  // Item 10 (R38): Strict shipping address validation — no invented defaults
  const addrCheck = validateShippingAddressStrict(
    order.shipping_address as Record<string, unknown> | null | undefined
  )
  const destCountry = addrCheck.ok ? addrCheck.address.country_code : null

  // Compute cancellation window expiry (Item 12 / R09)
  const windowInfo = loadCancellationWindowMinutes(options.dataDir)
  const orderCreatedMs = order.created_at ? new Date(order.created_at).getTime() : nowMs
  const submitAfterMs = Number.isFinite(orderCreatedMs)
    ? orderCreatedMs + windowInfo.minutes * 60 * 1000
    : nowMs
  const inCancellationWindow =
    !options.bypassCancellationWindow && windowInfo.minutes > 0 && nowMs < submitAfterMs

  if (!orderState) {
    try {
      orderState = await fulfilService.createFulfilOrderStates({
        order_id: order.id,
        order_number: orderNumber,
        customer_email: order.email || null,
        destination_country: destCountry,
        status: inCancellationWindow ? "scheduled" : "new",
        scheduled_submit_after: inCancellationWindow ? new Date(submitAfterMs) : null,
        currency,
        revenue_minor: 0,
        cost_minor: 0,
        margin_minor: null,
        cost_is_estimate: true,
      })
      await recordAuditLog(fulfilService, {
        orderId: order.id,
        action: "state_change",
        actor,
        fromState: null,
        toState: orderState.status,
        reason: inCancellationWindow
          ? `Order scheduled until cancellation window ends (${new Date(submitAfterMs).toISOString()})`
          : "Fulfillment state initialized",
      })
    } catch {
      const refetched = await fulfilService.listFulfilOrderStates({ order_id: order.id }, { take: 1 })
      orderState = refetched[0] || null
      if (!orderState) throw new Error(`Failed to initialize fulfillment state for order "${order.id}".`)
    }
  }

  if (options.onStepHook) {
    await options.onStepHook("after_state_created")
  }

  // If shipping address is incomplete, park order in needs_attention immediately and never submit
  if (!addrCheck.ok) {
    await fulfilService.updateFulfilOrderStates({
      id: orderState.id,
      status: "needs_attention",
      attention_reason: addrCheck.error,
    })
    await recordAuditLog(fulfilService, {
      orderId: order.id,
      action: "state_change",
      actor,
      fromState: orderState.status,
      toState: "needs_attention",
      reason: addrCheck.error,
    })
    return {
      orderId: order.id,
      orderNumber,
      status: "needs_attention",
      attentionReason: addrCheck.error,
      requestCount: 0,
      submittedCount: 0,
      exportedCount: 0,
      scheduledCount: 0,
      heldCount: 0,
      failedCount: 0,
      manualReview: false,
      manualReviewReasons: [],
      revenueMinor: 0,
      costMinor: null,
      marginMinor: null,
      marginUnavailableReason: addrCheck.error,
      costIsEstimate: true,
    }
  }

  const shippingAddress = addrCheck.address
  const [allSuppliers, allSources] = await Promise.all([
    podService.listAllPodSuppliers(),
    podService.listAllSupplySourcesForTemplates(),
  ])
  const supplierByCode = new Map(allSuppliers.map((s) => [s.code, s]))

  const existingLines = await fulfilService.listAllOrderLines({ order_id: order.id })
  const existingLineByItemId = new Map(existingLines.map((l) => [l.order_line_item_id, l]))

  const blockingReasons: string[] = []
  const orderReviewReasons: string[] = []
  const photoUrlsByLineId = new Map<string, Record<string, string>>()
  let totalRevenueMinor = 0
  let anyPlaceholderCost = false

  // Step 1: Route & build/verify print files for every order line
  const items = Array.isArray(order.items) ? order.items : []
  for (const item of items) {
    const qty = Math.max(1, Number(item.quantity || 1))
    // Item 11 (R35): Strict money parsing — never silently 0
    let unitPriceMinor: number
    let lineRevenueMinor: number
    try {
      unitPriceMinor = parseMajorToMinorStrict(item.unit_price, `item[${item.id}].unit_price`)
      lineRevenueMinor =
        item.subtotal !== undefined && item.subtotal !== null
          ? parseMajorToMinorStrict(item.subtotal, `item[${item.id}].subtotal`)
          : unitPriceMinor * qty
    } catch (err) {
      blockingReasons.push(errorMessage(err))
      continue
    }
    totalRevenueMinor += lineRevenueMinor

    const existingLine = existingLineByItemId.get(item.id)
    const meta = (item.metadata || {}) as Record<string, unknown>
    const rawTpl = typeof meta._template === "string" ? meta._template.split("@")[0] : null
    const snapshotId = typeof meta._snapshot === "string" ? meta._snapshot : null
    const isPersonalisedMeta = Boolean(meta._template || meta._data || meta._snapshot)

    let variantInfo: VariantDesignInfo = {
      templateHandle: existingLine?.template_handle || rawTpl,
      variantKey: existingLine?.variant_key || null,
      designUid: existingLine?.design_uid || null,
      printMode:
        existingLine?.print_mode === "text-only" ? "text-only" : "art-and-text",
      printArt: existingLine?.print_art_path && existingLine.template_handle
        ? { [existingLine.template_handle]: existingLine.print_art_path }
        : null,
    }

    let variantLoaded = false
    if (item.variant_id) {
      try {
        const loaded = options.loadVariantInfo
          ? await options.loadVariantInfo(item.variant_id)
          : await defaultLoadVariantInfo(container, item.variant_id)
        variantInfo = {
          templateHandle: loaded.templateHandle || variantInfo.templateHandle,
          variantKey: loaded.variantKey || variantInfo.variantKey,
          designUid: loaded.designUid ?? variantInfo.designUid,
          printMode: loaded.printMode ?? variantInfo.printMode ?? "art-and-text",
          printArt: loaded.printArt !== undefined ? loaded.printArt : variantInfo.printArt,
          printConfig: loaded.printConfig ?? null,
          templateVersion: loaded.templateVersion ?? null,
        }
        variantLoaded = true
      } catch {
        // Keep metadata-derived fields if variant lookup fails
      }
    }

    const templateHandle = variantInfo.templateHandle
    const variantKey = variantInfo.variantKey
    const printMode: "art-and-text" | "text-only" =
      variantInfo.printMode === "text-only" ? "text-only" : "art-and-text"

    // What gets printed: the customer's frozen snapshot, or the plain design when there is
    // nothing to personalize.
    const snap = snapshotId
      ? (await podService.listPersonalisationSnapshots({ id: snapshotId }, { take: 1 }))[0]
      : undefined
    let snapSource: SnapshotPrintSource | null = null
    if (snap) {
      snapSource = {
        id: snap.id,
        template_handle: snap.template_handle,
        template_version: snap.template_version,
        resolved_config: snap.resolved_config as Record<string, unknown>,
        canonical_answers: snap.canonical_answers as Record<string, unknown>,
        low_resolution: Boolean(snap.low_resolution),
      }
    } else if (
      !snapshotId &&
      templateHandle &&
      // "text-only" prints nothing but the customer's words, and here there are none.
      printMode === "art-and-text" &&
      variantInfo.printConfig &&
      !isConfigPersonalised(variantInfo.printConfig as unknown as PersonaliserConfig)
    ) {
      snapSource = {
        id: `plain-${item.id}`,
        template_handle: templateHandle,
        template_version: variantInfo.templateVersion ?? 1,
        resolved_config: variantInfo.printConfig,
        canonical_answers: {},
      }
    }
    const printArtPath =
      templateHandle && variantInfo.printArt
        ? snapSource
          ? resolvePrintArtPath(
              snapSource.resolved_config as unknown as PersonaliserConfig,
              snapSource.canonical_answers as PersonaliserData,
              variantInfo.printArt,
              templateHandle
            ) ?? (variantLoaded ? null : (existingLine?.print_art_path ?? null))
          : (variantInfo.printArt[templateHandle] ?? null)
        : null

    // Route supply source (Item 15: store source id, rules version, cost, decision time)
    let supplierCode = existingLine?.supplier_code || null
    let supplierSku = existingLine?.supplier_sku || null
    let shipFromCountry = existingLine?.ship_from_country || null
    let supplySourceId = existingLine?.supply_source_id || null
    let costMinor =
      existingLine?.cost_minor !== null && existingLine?.cost_minor !== undefined
        ? Number(existingLine.cost_minor)
        : null
    let costCurrency = existingLine?.cost_currency || null
    let costIsPlaceholder = existingLine ? Boolean(existingLine.cost_is_placeholder) : true
    let routingRuleMatched = existingLine?.routing_rule_matched || null
    let routingRulesVersion =
      existingLine?.routing_rules_version !== null && existingLine?.routing_rules_version !== undefined
        ? Number(existingLine.routing_rules_version)
        : null
    let routedAt = existingLine?.routed_at || null
    let routingReason = existingLine?.routing_reason || null

    if (!supplierCode && templateHandle && variantKey) {
      const decision = routeSupplySource(
        allSources,
        {
          templateHandle,
          variantKey,
          destinationCountry: shippingAddress.country_code,
        },
        routingConfig
      )
      routingRuleMatched = decision.matchedRuleId
      routingRulesVersion = decision.rulesVersion
      routedAt = new Date(decision.decidedAt)
      routingReason = decision.reason
      if (decision.source) {
        // Item 11 (R35): validate cost_minor is a finite non-negative integer
        parseStrictMinorUnits(decision.source.cost_minor, `source[${decision.source.supplier_sku}].cost_minor`)
        supplySourceId = decision.source.id || null
        supplierCode = decision.source.supplier_code
        supplierSku = decision.source.supplier_sku
        shipFromCountry = decision.source.ship_from_country
        costMinor = decision.source.cost_minor
        costCurrency = decision.source.currency
        costIsPlaceholder = decision.source.placeholder
      } else {
        blockingReasons.push(decision.reason)
      }
    } else if (!supplierCode) {
      blockingReasons.push(
        `Unable to resolve template/variant for line "${item.title}" (${item.id}).`
      )
    }

    if (costIsPlaceholder) anyPlaceholderCost = true

    // Print file check & build (Items 1, 2, 7, 8, 23, 26)
    let printFileKey = existingLine?.print_file_key || null
    let printFileDevPath = existingLine?.print_file_dev_path || null
    let printWidthPx = existingLine?.print_width_px ?? null
    let printHeightPx = existingLine?.print_height_px ?? null
    let printSpecHash = existingLine?.print_spec_hash || null
    let lineManualReview = existingLine ? Boolean(existingLine.manual_review) : false
    let lineReviewReasons: string[] = Array.isArray(existingLine?.manual_review_reasons)
      ? [...(existingLine!.manual_review_reasons as unknown as string[])]
      : []

    // Item 2: check print_art_missing BEFORE submitting even for non-personalised designs!
    if (printMode === "art-and-text" && !printArtPath) {
      blockingReasons.push("print_art_missing")
    } else if (isPersonalisedMeta && !snapshotId) {
      // Item 7 (R03): missing snapshot blocks submission
      blockingReasons.push(`Missing personalization snapshot for personalized line "${item.title}" (${item.id}).`)
    } else if (snapshotId && !snap) {
      blockingReasons.push(
        `Personalization snapshot "${snapshotId}" not found for line "${item.title}".`
      )
    } else if (!snapSource) {
      // Never let a supplier print from a line that has nothing to print.
      if (!printFileKey) blockingReasons.push("print_file_missing")
    } else {
      // Item 23 (R27): Always extract fresh photo signed URLs even if print file is reused
      photoUrlsByLineId.set(
        item.id,
        extractSnapshotPhotoSignedUrls(snapSource, {
          nowMs,
          baseUrl: options.baseUrl,
          env,
        })
      )

      if (!printFileKey) {
        try {
          const built = await buildPrintFileFromSnapshot(container, {
            orderId: order.id,
            orderNumber,
            lineItemId: item.id,
            generation: 1,
            snapshot: snapSource,
            variantKey,
            printMode,
            printArtPath,
            dataDir: options.dataDir,
            devPrintDir: options.devPrintDir,
            maxPixelSide: options.maxPixelSide ?? options.maxPrintPixelSide,
            loadPhotoBinary: options.loadPhotoBinary,
            skipPrivateFileStore: options.skipPrivateFileStore,
            forceFileModuleStore: options.forceFileModuleStore,
            baseUrl: options.baseUrl,
            env,
            nowMs,
          })
          printFileKey = built.storageKey
          printFileDevPath = built.devPath
          printWidthPx = built.widthPx
          printHeightPx = built.heightPx
          printSpecHash = computePrintSpecHash({
            supplierCode: supplierCode || "unknown",
            templateHandle: snapSource.template_handle,
            widthPx: built.widthPx,
            heightPx: built.heightPx,
            transparent: built.transparent,
            printMode,
            printArtPath,
          })
          photoUrlsByLineId.set(item.id, built.photoSignedUrls)
          if (built.manualReview) {
            lineManualReview = true
            for (const r of built.manualReviewReasons) {
              if (!lineReviewReasons.includes(r)) lineReviewReasons.push(r)
            }
          }
        } catch (err) {
          if (err instanceof PrintArtMissingError) {
            blockingReasons.push("print_art_missing")
          } else {
            blockingReasons.push(
              `Print file build failed for line "${item.title}": ${
                errorMessage(err)
              }`
            )
          }
        }
      } else if (printFileDevPath && existsSync(printFileDevPath) && printWidthPx && printHeightPx) {
        // Verify existing print file on disk before reusing
        try {
          await verifyStoredPrintPngBuffer(
            readFileSync(printFileDevPath),
            printWidthPx,
            printHeightPx
          )
        } catch (err) {
          blockingReasons.push(
            `Stored print file verification failed for line "${item.title}": ${
              errorMessage(err)
            }`
          )
        }
      }
    }

    if (
      lineManualReview &&
      !(existingLine && isLineReviewApprovedForCurrentPrint(existingLine))
    ) {
      for (const r of lineReviewReasons) {
        if (!orderReviewReasons.includes(r)) orderReviewReasons.push(r)
      }
    }

    const linePayload = {
      order_id: order.id,
      order_line_item_id: item.id,
      product_title: item.title,
      variant_id: item.variant_id || null,
      variant_title: item.variant_title || null,
      template_handle: templateHandle,
      design_uid: variantInfo.designUid || null,
      print_mode: printMode,
      print_art_path: printArtPath,
      variant_key: variantKey,
      quantity: qty,
      unit_price_minor: unitPriceMinor,
      line_revenue_minor: lineRevenueMinor,
      snapshot_id: snapshotId,
      supply_source_id: supplySourceId,
      supplier_code: supplierCode,
      supplier_sku: supplierSku,
      ship_from_country: shipFromCountry,
      cost_minor: costMinor,
      cost_currency: costCurrency,
      cost_is_placeholder: costIsPlaceholder,
      routing_rule_matched: routingRuleMatched,
      routing_rules_version: routingRulesVersion,
      routed_at: routedAt,
      routing_reason: routingReason,
      print_file_key: printFileKey,
      print_file_dev_path: printFileDevPath,
      print_width_px: printWidthPx,
      print_height_px: printHeightPx,
      print_spec_hash: printSpecHash,
      manual_review: lineManualReview,
      manual_review_reasons: lineReviewReasons as unknown as Record<string, unknown>,
    }

    if (existingLine) {
      await fulfilService.updateFulfilOrderLines({ id: existingLine.id, ...linePayload })
    } else {
      try {
        const createdLine = await fulfilService.createFulfilOrderLines(linePayload)
        existingLineByItemId.set(item.id, createdLine)
      } catch {
        const refetched = await fulfilService.listFulfilOrderLines(
          { order_line_item_id: item.id },
          { take: 1 }
        )
        if (refetched[0]) {
          existingLineByItemId.set(item.id, refetched[0])
        }
      }
    }
  }

  if (options.onStepHook) {
    await options.onStepHook("after_lines_prepared")
  }

  const allLines = await fulfilService.listAllOrderLines({ order_id: order.id })
  const activeLines = allLines.filter((l) => !l.cancelled)

  // Item 11 (R33): Currency-safe margin calculation
  const marginCalc = computeSafeOrderMargin(
    currency,
    totalRevenueMinor,
    activeLines.map((l) => ({
      quantity: Number(l.quantity || 1),
      cost_minor: l.cost_minor !== null ? Number(l.cost_minor) : null,
      cost_currency: l.cost_currency || null,
    }))
  )

  const expectedTotalMajor = computeExpectedOrderTotal(order)
  const orderTotalMinor =
    expectedTotalMajor !== null && expectedTotalMajor > 0
      ? Math.round(expectedTotalMajor * 100)
      : totalRevenueMinor
  const highValueThresholdMinor = resolveHighValueOrderReviewMinor(env)
  const orderLevelReviewApproved = Boolean(
    orderState.review_approved_by && orderState.review_approved_at
  )
  const needsHighValueHold =
    highValueThresholdMinor !== null &&
    orderTotalMinor >= highValueThresholdMinor &&
    !orderLevelReviewApproved
  if (needsHighValueHold) {
    const highValueReason = `${HIGH_VALUE_REVIEW_PREFIX}$${(orderTotalMinor / 100).toFixed(2)} >= $${(highValueThresholdMinor / 100).toFixed(2)} review threshold). Check payment and address before printing.`
    if (!orderReviewReasons.includes(highValueReason)) {
      orderReviewReasons.push(highValueReason)
    }
  }

  // If any hard blocking issue (print_art_missing, missing snapshot, failed print build/storage, invalid price/cost, unroutable)
  // park the order in needs_attention and do NOT submit any affected request
  if (blockingReasons.length > 0) {
    const uniqueReasons = [...new Set(blockingReasons)]
    const primaryReason = uniqueReasons.includes("print_art_missing")
      ? "print_art_missing"
      : uniqueReasons.join("; ")

    await fulfilService.updateFulfilOrderStates({
      id: orderState.id,
      status: "needs_attention",
      attention_reason: primaryReason,
      manual_review: orderReviewReasons.length > 0,
      manual_review_reasons: orderReviewReasons as unknown as Record<string, unknown>,
      revenue_minor: totalRevenueMinor,
      cost_minor: marginCalc.totalCostMinor ?? 0,
      cost_currency: marginCalc.costCurrency,
      margin_minor: marginCalc.marginMinor,
      margin_unavailable_reason: marginCalc.marginUnavailableReason,
      cost_is_estimate: anyPlaceholderCost,
    })

    await recordAuditLog(fulfilService, {
      orderId: order.id,
      action: "state_change",
      actor,
      fromState: orderState.status,
      toState: "needs_attention",
      reason: primaryReason,
    })

    return {
      orderId: order.id,
      orderNumber,
      status: "needs_attention",
      attentionReason: primaryReason,
      requestCount: 0,
      submittedCount: 0,
      exportedCount: 0,
      scheduledCount: 0,
      heldCount: 0,
      failedCount: uniqueReasons.length,
      manualReview: orderReviewReasons.length > 0,
      manualReviewReasons: orderReviewReasons,
      revenueMinor: totalRevenueMinor,
      costMinor: marginCalc.totalCostMinor,
      marginMinor: marginCalc.marginMinor,
      marginUnavailableReason: marginCalc.marginUnavailableReason,
      costIsEstimate: anyPlaceholderCost,
    }
  }

  // Step 2: Group active lines while preserving immutable membership of already-claimed/submitted requests (F13).
  // Lines attached to a non-cancelled request stay on that request; only unattached lines (or lines whose
  // previous request was cancelled) may be attached to a mutable (`pending`/`scheduled`/`held_for_review`)
  // request or trigger a new generation.
  const pauseState = await isFulfilmentPaused(container, env)
  const existingRequests = await fulfilService.listAllRequests({ order_id: order.id })
  const pg = resolveOptionalPgConnection(container)
  const reqById = new Map(existingRequests.map((r) => [r.id, r]))

  type WorkUnit = {
    supplierCode: string
    shipFromCountry: string
    existingReq: (typeof existingRequests)[number] | null
    groupLines: typeof activeLines
  }

  const workUnits: WorkUnit[] = []
  const byExistingReqId = new Map<string, typeof activeLines>()
  const unassignedGroups = new Map<string, typeof activeLines>()

  for (const line of activeLines) {
    if (!line.supplier_code || !line.ship_from_country) continue
    const attachedReq = line.request_id ? reqById.get(line.request_id) : undefined
    if (attachedReq && attachedReq.status !== "cancelled") {
      const arr = byExistingReqId.get(attachedReq.id) || []
      arr.push(line)
      byExistingReqId.set(attachedReq.id, arr)
    } else {
      const key = `${line.supplier_code}::${line.ship_from_country}`
      const arr = unassignedGroups.get(key) || []
      arr.push(line)
      unassignedGroups.set(key, arr)
    }
  }

  for (const [reqId, linesForReq] of byExistingReqId.entries()) {
    const req = reqById.get(reqId)!
    workUnits.push({
      supplierCode: req.supplier_code,
      shipFromCountry: req.ship_from_country,
      existingReq: req,
      groupLines: linesForReq,
    })
  }

  for (const [groupKey, groupLines] of unassignedGroups.entries()) {
    const [supplierCode, shipFromCountry] = groupKey.split("::")
    // F13: ONLY reuse an existing request if its status is mutable (scheduled / held_for_review / pending).
    // NEVER attach lines to a request whose status is beyond pending!
    const reusableMutable = existingRequests
      .filter(
        (r) =>
          r.supplier_code === supplierCode &&
          r.ship_from_country === shipFromCountry &&
          isRequestMembershipMutable(r.status)
      )
      .sort((a, b) => Number(b.generation || 1) - Number(a.generation || 1))[0]

    if (reusableMutable) {
      const existingUnit = workUnits.find((u) => u.existingReq?.id === reusableMutable.id)
      if (existingUnit) {
        existingUnit.groupLines.push(...groupLines)
      } else {
        workUnits.push({
          supplierCode,
          shipFromCountry,
          existingReq: reusableMutable,
          groupLines,
        })
      }
    } else {
      workUnits.push({
        supplierCode,
        shipFromCountry,
        existingReq: null,
        groupLines,
      })
    }
  }

  let submittedCount = 0
  let exportedCount = 0
  let scheduledCount = 0
  let heldCount = 0
  let failedCount = 0

  const preCreateStates = await fulfilService.listFulfilOrderStates({ order_id: order.id }, { take: 1 })
  const preCreateAlertReasons = extractUnapprovedPaymentAlertReasons(preCreateStates[0] || orderState)
  for (const reason of preCreateAlertReasons) {
    if (!orderReviewReasons.includes(reason)) orderReviewReasons.push(reason)
  }

  for (const unit of workUnits) {
    const { supplierCode, shipFromCountry, groupLines } = unit
    const supplierRow = supplierByCode.get(supplierCode)
    if (!supplierRow || !supplierRow.active) {
      failedCount += 1
      blockingReasons.push(`Supplier "${supplierCode}" is missing or inactive.`)
      continue
    }

    // F10: A group needs review hold if ANY line in it is not approved for its current print file,
    // if the order exceeds the high-value threshold, or if a payment alert arrived concurrently.
    const needsReviewHold =
      needsHighValueHold ||
      preCreateAlertReasons.length > 0 ||
      groupLines.some((l) => !isLineReviewApprovedForCurrentPrint(l))

    let reqRow = unit.existingReq

    if (!reqRow) {
      const maxGen = existingRequests
        .filter((r) => r.supplier_code === supplierCode && r.ship_from_country === shipFromCountry)
        .reduce((max, r) => Math.max(max, Number(r.generation || 1)), 0)
      const generation = maxGen + 1
      const idempotencyKey = `fulfil:${order.id}:${supplierCode}:${shipFromCountry}:g${generation}`
      const initialStatus: FulfilRequestStatus = needsReviewHold
        ? "held_for_review"
        : inCancellationWindow || pauseState.paused || supplierRow.submissions_paused
          ? "scheduled"
          : "pending"

      try {
        reqRow = await fulfilService.createFulfilRequests({
          order_id: order.id,
          supplier_code: supplierCode,
          adapter_key: supplierRow.adapter_key,
          effective_adapter_key:
            supplierRow.mode === "dry-run"
              ? "dry-run"
              : supplierRow.mode === "manual"
                ? "manual"
                : supplierRow.adapter_key,
          mode: supplierRow.mode || "dry-run",
          ship_from_country: shipFromCountry,
          generation,
          idempotency_key: idempotencyKey,
          status: initialStatus,
          is_dry_run: supplierRow.mode === "dry-run",
          attempt_count: 0,
        })
        existingRequests.push(reqRow)
        await recordAuditLog(fulfilService, {
          orderId: order.id,
          requestId: reqRow.id,
          action: "state_change",
          actor,
          fromState: null,
          toState: initialStatus,
          reason: needsReviewHold
            ? "Held for manual review approval"
            : initialStatus === "scheduled"
              ? pauseState.paused
                ? "Queued while submissions are paused"
                : "Queued until cancellation window expires"
              : "Created fulfillment request",
          generation,
          affectedLines: groupLines.map((l) => l.order_line_item_id),
        })
      } catch {
        // Concurrent worker hit unique (order, supplier, ship_from, generation) constraint: re-fetch!
        const refetched = await fulfilService.listAllRequests({
          order_id: order.id,
          supplier_code: supplierCode,
          ship_from_country: shipFromCountry,
        })
        reqRow = refetched.find((r) => Number(r.generation || 1) === generation) || refetched[0]
      }
    }

    if (!reqRow) continue

    // F13: NEVER attach lines to a request whose status is beyond `pending`!
    if (isRequestMembershipMutable(reqRow.status)) {
      for (const line of groupLines) {
        if (line.request_id !== reqRow.id) {
          const prevReq = line.request_id ? reqById.get(line.request_id) : undefined
          if (!prevReq || prevReq.status === "cancelled") {
            await fulfilService.updateFulfilOrderLines({ id: line.id, request_id: reqRow.id })
            line.request_id = reqRow.id
          }
        }
      }
    }

    if (options.onStepHook) {
      await options.onStepHook("after_request_created")
    }

    // If request is scheduled and window has passed AND not paused -> move scheduled -> pending via CAS
    if (
      reqRow.status === "scheduled" &&
      !inCancellationWindow &&
      !pauseState.paused &&
      !supplierRow.submissions_paused &&
      !needsReviewHold
    ) {
      try {
        await transitionRequestStatus(
          fulfilService,
          reqRow,
          "pending",
          {},
          { actor, reason: "Cancellation window elapsed and submissions active" },
          { pg, now: nowDate }
        )
        reqRow = { ...reqRow, status: "pending" }
      } catch (err) {
        if (err instanceof StaleStateTransitionError) {
          const refreshed = await fulfilService.listFulfilRequests({ id: reqRow.id }, { take: 1 })
          if (refreshed[0]) reqRow = refreshed[0]
        } else {
          throw err
        }
      }
    }

    if (options.prepareOnly) {
      continue
    }

    if (reqRow.status === "held_for_review") {
      heldCount += 1
      continue
    }
    if (reqRow.status === "scheduled") {
      scheduledCount += 1
      continue
    }
    if (reqRow.status === "failed") {
      // Move failed -> pending only if explicitly retrying (handled by retryOrderFulfilment)
      failedCount += 1
      continue
    }
    if (reqRow.status !== "pending") {
      // Already submitting, submit_unknown, submitted, exported, in_production, shipped, delivered
      if (reqRow.status === "exported") exportedCount += 1
      else if (["submitted", "in_production", "shipped", "delivered"].includes(reqRow.status)) {
        submittedCount += 1
      }
      continue
    }

    const submitOutcome = await submitClaimedRequest(container, {
      orderId: order.id,
      orderNumber,
      order,
      shippingAddress,
      reqId: reqRow.id,
      lines: groupLines.map((l) => ({
        id: l.id,
        order_line_item_id: l.order_line_item_id,
        product_title: l.product_title,
        variant_title: l.variant_title,
        template_handle: l.template_handle,
        variant_key: l.variant_key,
        supplier_sku: l.supplier_sku,
        quantity: Number(l.quantity || 1),
        unit_price_minor: Number(l.unit_price_minor || 0),
        cost_minor: l.cost_minor !== null ? Number(l.cost_minor) : null,
        cost_currency: l.cost_currency,
        snapshot_id: l.snapshot_id,
        print_file_key: l.print_file_key,
        print_file_dev_path: l.print_file_dev_path,
        print_width_px: l.print_width_px,
        print_height_px: l.print_height_px,
      })),
      supplierRow: {
        code: supplierRow.code,
        adapter_key: supplierRow.adapter_key,
        mode: supplierRow.mode || "dry-run",
        active: supplierRow.active,
      },
      photoUrlsByLineId,
      options,
      actor,
    })

    if (submitOutcome.outcome === "submitted") submittedCount += 1
    else if (submitOutcome.outcome === "exported") exportedCount += 1
    else if (submitOutcome.outcome === "failed" || submitOutcome.outcome === "submit_unknown") {
      failedCount += 1
    }
  }

  // Recompute order state from latest DB rows
  const [finalLines, finalRequests, latestStates] = await Promise.all([
    fulfilService.listAllOrderLines({ order_id: order.id }),
    fulfilService.listAllRequests({ order_id: order.id }),
    fulfilService.listFulfilOrderStates({ order_id: order.id }, { take: 1 }),
  ])
  const latestState = latestStates[0] || orderState
  const latestAlertReasons = extractUnapprovedPaymentAlertReasons(latestState)
  for (const reason of latestAlertReasons) {
    if (!orderReviewReasons.includes(reason)) orderReviewReasons.push(reason)
  }
  if (latestAlertReasons.length > 0) {
    for (const req of finalRequests) {
      const reqStatus = req.status as FulfilRequestStatus
      if (reqStatus === "pending" || reqStatus === "scheduled") {
        try {
          await transitionRequestStatus(
            fulfilService,
            {
              id: req.id,
              order_id: order.id,
              status: reqStatus,
              claim_token: req.claim_token ?? null,
              supplier_reference: req.supplier_reference ?? null,
              generation: req.generation ?? 1,
            },
            "held_for_review",
            { error_message: latestAlertReasons[0].slice(0, 400) },
            { actor: "system", reason: latestAlertReasons[0] },
            { pg, now: new Date(nowMs) }
          )
          req.status = "held_for_review"
          if (reqStatus === "scheduled" && scheduledCount > 0) scheduledCount -= 1
          heldCount += 1
        } catch (err) {
          if (!(err instanceof StaleStateTransitionError)) throw err
        }
      }
    }
  }

  const derived = deriveOrderStatus(
    finalLines,
    finalRequests,
    latestState.status,
    blockingReasons.length > 0
  )
  const hasActivePaymentAlert = latestAlertReasons.length > 0 && latestState.status !== "cancelled"
  const finalStatus: FulfilOrderStatus = hasActivePaymentAlert ? "needs_attention" : derived.status
  const finalAttentionReason = hasActivePaymentAlert
    ? latestAlertReasons[0]
    : blockingReasons.length > 0
      ? blockingReasons.join("; ")
      : derived.attentionReason

  await fulfilService.updateFulfilOrderStates({
    id: latestState.id,
    status: finalStatus,
    attention_reason: finalAttentionReason,
    manual_review: orderReviewReasons.length > 0,
    manual_review_reasons: orderReviewReasons as unknown as Record<string, unknown>,
    revenue_minor: totalRevenueMinor,
    cost_minor: marginCalc.totalCostMinor ?? 0,
    cost_currency: marginCalc.costCurrency,
    margin_minor: marginCalc.marginMinor,
    margin_unavailable_reason: marginCalc.marginUnavailableReason,
    cost_is_estimate: anyPlaceholderCost,
    scheduled_submit_after:
      finalStatus === "scheduled" && inCancellationWindow ? new Date(submitAfterMs) : null,
  })

  if (finalStatus !== latestState.status) {
    await recordAuditLog(fulfilService, {
      orderId: order.id,
      action: "state_change",
      actor,
      fromState: latestState.status,
      toState: finalStatus,
      reason: finalAttentionReason || "Order status recomputed",
    })
  }

  return {
    orderId: order.id,
    orderNumber,
    status: finalStatus,
    attentionReason: finalAttentionReason,
    requestCount: finalRequests.filter((r) => r.status !== "cancelled").length,
    submittedCount,
    exportedCount,
    scheduledCount,
    heldCount,
    failedCount,
    manualReview: orderReviewReasons.length > 0,
    manualReviewReasons: orderReviewReasons,
    revenueMinor: totalRevenueMinor,
    costMinor: marginCalc.totalCostMinor,
    marginMinor: marginCalc.marginMinor,
    marginUnavailableReason: marginCalc.marginUnavailableReason,
    costIsEstimate: anyPlaceholderCost,
  }
}

/**
 * Item 8 (R04): Admin approval for lines/requests held in `held_for_review`.
 * Records who approved and when, writes audit row, releases hold to `pending`/`scheduled`,
 * and triggers submission if eligible.
 */
export async function approveFulfilmentReview(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    orderId: string
    requestId?: string
    lineId?: string
    actor: string
    reason?: string
  },
  options: RunFulfilmentOptions = {}
): Promise<RunFulfilmentResult> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const pg = resolveOptionalPgConnection(container)
  const now = new Date(options.nowMs ?? Date.now())

  const [lines, requests, states] = await Promise.all([
    fulfilService.listAllOrderLines({ order_id: input.orderId }),
    fulfilService.listAllRequests({ order_id: input.orderId }),
    fulfilService.listFulfilOrderStates({ order_id: input.orderId }, { take: 1 }),
  ])
  const state = states[0]
  if (!state) throw new Error(`Fulfillment state not found for order "${input.orderId}".`)

  const targetLines = lines.filter((l) => {
    if (l.cancelled) return false
    if (input.lineId && l.id !== input.lineId && l.order_line_item_id !== input.lineId) return false
    if (input.requestId && l.request_id !== input.requestId) return false
    return Boolean(l.manual_review)
  })

  // F10: Bind approval to the exact current print_file_key and print_spec_hash of each approved line
  for (const l of targetLines) {
    await fulfilService.updateFulfilOrderLines({
      id: l.id,
      review_approved_by: input.actor,
      review_approved_at: now,
      review_approved_print_file_key: l.print_file_key ?? null,
      review_approved_print_spec_hash: l.print_spec_hash ?? null,
    })
  }

  // F10: Reload ALL lines for this order and release a held_for_review request ONLY when EVERY
  // active line in that request that needs approval is approved for its current print file.
  const reloadedLines = await fulfilService.listAllOrderLines({ order_id: input.orderId })
  // Approving one line says nothing about the order total.
  const blockedByOrderLevelReview = Boolean(input.lineId) && hasUnapprovedOrderLevelReview(state)

  const candidateReqs = requests.filter((r) => {
    if (r.status !== "held_for_review") return false
    if (input.requestId && r.id !== input.requestId) return false
    return true
  })

  for (const r of candidateReqs) {
    const reqActiveLines = reloadedLines.filter((l) => !l.cancelled && l.request_id === r.id)
    const allLinesApprovedForCurrentPrint =
      reqActiveLines.length > 0 && reqActiveLines.every((l) => isLineReviewApprovedForCurrentPrint(l))

    if (!allLinesApprovedForCurrentPrint || blockedByOrderLevelReview) {
      await recordAuditLog(fulfilService, {
        orderId: input.orderId,
        requestId: r.id,
        action: "review_partial_approval",
        actor: input.actor,
        fromState: "held_for_review",
        toState: "held_for_review",
        reason: blockedByOrderLevelReview
          ? "Request remains held_for_review: order-level review requires approval."
          : "Request remains held_for_review: one or more lines still require approval for their current print file.",
        generation: Number(r.generation || 1),
        affectedLines: targetLines
          .filter((l) => l.request_id === r.id)
          .map((l) => l.order_line_item_id),
      })
      continue
    }

    await transitionRequestStatus(
      fulfilService,
      r,
      "pending",
      {
        review_approved_by: input.actor,
        review_approved_at: now,
      },
      {
        actor: input.actor,
        action: "review_approve",
        reason: input.reason || "Manual review approved by admin",
        affectedLines: reqActiveLines.map((l) => l.order_line_item_id),
      },
      { pg, now }
    )
  }

  const allOrderLinesApproved = reloadedLines
    .filter((l) => !l.cancelled)
    .every((l) => isLineReviewApprovedForCurrentPrint(l))

  if (allOrderLinesApproved && !blockedByOrderLevelReview) {
    await fulfilService.updateFulfilOrderStates({
      id: state.id,
      review_approved_by: input.actor,
      review_approved_at: now,
    })
  }

  return runOrderFulfilment(container, input.orderId, {
    ...options,
    actor: input.actor,
  })
}

/**
 * Item 18 (R25): Admin confirms a manual CSV/bundle export has been uploaded to the supplier.
 * Moves request `exported -> in_production`.
 */
export async function confirmManualRequestUpload(
  container: Pick<MedusaContainer, "resolve">,
  input: { requestId: string; actor: string; reason?: string }
): Promise<{ requestId: string; status: FulfilRequestStatus; orderStatus: FulfilOrderStatus }> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const pg = resolveOptionalPgConnection(container)
  const reqs = await fulfilService.listFulfilRequests({ id: input.requestId }, { take: 1 })
  const req = reqs[0]
  if (!req) throw new Error(`Fulfillment request "${input.requestId}" not found.`)
  if (req.status !== "exported") {
    throw new InvalidStateTransitionError(
      "request",
      req.status,
      "in_production",
      "Only requests in 'exported' status can have manual upload confirmed."
    )
  }

  await transitionRequestStatus(
    fulfilService,
    req,
    "in_production",
    {
      upload_confirmed_by: input.actor,
      upload_confirmed_at: new Date(),
    },
    {
      actor: input.actor,
      action: "manual_confirm",
      reason: input.reason || "Admin confirmed manual export uploaded to supplier",
    },
    { pg }
  )

  const orderStatus = await recomputeFulfilOrderStatus(container, req.order_id, input.actor)
  return { requestId: req.id, status: "in_production", orderStatus }
}

/**
 * Item 23 (R26, R27): Admin action to re-issue fresh 7-day signed print & photo links for a request.
 */
export async function reissueRequestAssetLinks(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    requestId: string
    actor: string
    nowMs?: number
    baseUrl?: string
    env?: Record<string, string | undefined>
  }
): Promise<{
  requestId: string
  reissuedAt: string
  lines: Array<{
    line_item_id: string
    print_file_url: string | null
    print_file_expires_at: string | null
    photo_signed_urls: Record<string, string>
  }>
}> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const nowMs = input.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const env = input.env ?? process.env

  const reqs = await fulfilService.listFulfilRequests({ id: input.requestId }, { take: 1 })
  const req = reqs[0]
  if (!req) throw new Error(`Fulfillment request "${input.requestId}" not found.`)

  const lines = await fulfilService.listAllOrderLines({ request_id: req.id })
  const outLines: Array<{
    line_item_id: string
    print_file_url: string | null
    print_file_expires_at: string | null
    photo_signed_urls: Record<string, string>
  }> = []

  for (const line of lines) {
    const printSigned = line.print_file_key
      ? buildSignedPrintAssetUrl(line.print_file_key, { nowMs, baseUrl: input.baseUrl, env })
      : null
    let photoUrls: Record<string, string> = {}
    if (line.snapshot_id) {
      const snaps = await podService.listPersonalisationSnapshots(
        { id: line.snapshot_id },
        { take: 1 }
      )
      if (snaps[0]) {
        photoUrls = extractSnapshotPhotoSignedUrls(
          {
            id: snaps[0].id,
            template_handle: snaps[0].template_handle,
            template_version: snaps[0].template_version,
            resolved_config: snaps[0].resolved_config as Record<string, unknown>,
            canonical_answers: snaps[0].canonical_answers as Record<string, unknown>,
          },
          { nowMs, baseUrl: input.baseUrl, env }
        )
      }
    }
    outLines.push({
      line_item_id: line.order_line_item_id,
      print_file_url: printSigned?.url ?? null,
      print_file_expires_at: printSigned?.expiresAt ?? null,
      photo_signed_urls: photoUrls,
    })
  }

  await fulfilService.updateFulfilRequests({
    id: req.id,
    links_reissued_at: nowDate,
  })

  await recordAuditLog(fulfilService, {
    orderId: req.order_id,
    requestId: req.id,
    action: "reissue_links",
    actor: input.actor,
    fromState: req.status,
    toState: req.status,
    reason: "Admin re-issued 7-day signed supplier asset links",
    generation: Number(req.generation || 1),
    affectedLines: lines.map((l) => l.order_line_item_id),
  })

  return {
    requestId: req.id,
    reissuedAt: nowDate.toISOString(),
    lines: outLines,
  }
}

/**
 * Item 4 (R02): Recovery for a request in `submit_unknown`.
 * Asks `adapter.findByIdempotencyKey` first:
 * - `"found"` -> reconciles to supplier's state without resubmitting.
 * - `"not_found"` -> transitions `submit_unknown -> pending` and resubmits with SAME idempotency_key.
 * - `"unsupported"` or error -> parks in `submit_unknown` / order `needs_attention`.
 */
export async function recoverSubmitUnknownRequest(
  container: Pick<MedusaContainer, "resolve">,
  requestId: string,
  options: RunFulfilmentOptions = {}
): Promise<{
  requestId: string
  outcome: "reconciled_found" | "resubmitted" | "parked_needs_attention" | "not_applicable"
  status: FulfilRequestStatus
}> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const pg = resolveOptionalPgConnection(container)
  const env = options.env ?? process.env
  const actor = options.actor || "recovery_job"
  const adapterTimeoutMs = options.adapterTimeoutMs ?? ADAPTER_CALL_TIMEOUT_MS

  const reqs = await fulfilService.listFulfilRequests({ id: requestId }, { take: 1 })
  const req = reqs[0]
  if (!req || req.status !== "submit_unknown") {
    return {
      requestId,
      outcome: "not_applicable",
      status: (req?.status as FulfilRequestStatus) || "failed",
    }
  }

  const suppliers = await podService.listAllPodSuppliers()
  const sup = suppliers.find((s) => s.code === req.supplier_code)
  if (!sup) {
    return { requestId, outcome: "parked_needs_attention", status: "submit_unknown" }
  }

  let resolved
  try {
    resolved = resolveSupplierRuntimeAdapter(sup.adapter_key, env, {
      mode: sup.mode || "dry-run",
      adapterOverrides: options.adapterOverrides,
      dryRunLogDir: options.dryRunLogDir,
    })
  } catch {
    return { requestId, outcome: "parked_needs_attention", status: "submit_unknown" }
  }

  if (typeof resolved.adapter.findByIdempotencyKey !== "function") {
    await recordAuditLog(fulfilService, {
      orderId: req.order_id,
      requestId: req.id,
      action: "recovery_parked",
      actor,
      fromState: "submit_unknown",
      toState: "submit_unknown",
      reason: "Adapter does not support findByIdempotencyKey; manual reconciliation required.",
      generation: Number(req.generation || 1),
    })
    await recomputeFulfilOrderStatus(container, req.order_id, actor)
    return { requestId, outcome: "parked_needs_attention", status: "submit_unknown" }
  }

  let lookup
  try {
    const orderStates = await fulfilService.listFulfilOrderStates(
      { order_id: req.order_id },
      { take: 1 }
    )
    lookup = await withHardTimeout(
      resolved.adapter.findByIdempotencyKey(req.idempotency_key, {
        order_id: req.order_id,
        order_number: orderStates[0]?.order_number ?? null,
        idempotency_key: req.idempotency_key,
        supplier_code: req.supplier_code,
        env,
      }),
      adapterTimeoutMs,
      `${resolved.effectiveKey}.findByIdempotencyKey`
    )
  } catch (err) {
    await recordAuditLog(fulfilService, {
      orderId: req.order_id,
      requestId: req.id,
      action: "recovery_lookup_error",
      actor,
      fromState: "submit_unknown",
      toState: "submit_unknown",
      reason: `findByIdempotencyKey threw: ${errorMessage(err)}`,
      generation: Number(req.generation || 1),
    })
    await recomputeFulfilOrderStatus(container, req.order_id, actor)
    return { requestId, outcome: "parked_needs_attention", status: "submit_unknown" }
  }

  if (lookup.outcome === "found") {
    await transitionRequestStatus(
      fulfilService,
      req,
      lookup.status,
      {
        supplier_reference: lookup.reference,
        error_message: null,
        submitted_at: req.submitted_at || new Date(options.nowMs ?? Date.now()),
      },
      {
        actor,
        action: "recovery_reconciled",
        reason: `findByIdempotencyKey confirmed existing supplier order (${lookup.reference})`,
      },
      { pg }
    )
    await recomputeFulfilOrderStatus(container, req.order_id, actor)
    return { requestId, outcome: "reconciled_found", status: lookup.status }
  }

  if (lookup.outcome === "not_found") {
    // F5: A not_found answer allows resubmission ONLY when the adapter declares
    // capabilities().lookupIsAuthoritative === true; otherwise stay submit_unknown for an operator.
    const caps = resolved.adapter.capabilities()
    if (caps.lookupIsAuthoritative !== true) {
      await recordAuditLog(fulfilService, {
        orderId: req.order_id,
        requestId: req.id,
        action: "recovery_parked",
        actor,
        fromState: "submit_unknown",
        toState: "submit_unknown",
        reason:
          "findByIdempotencyKey returned not_found but adapter lookupIsAuthoritative is false; manual reconciliation required.",
        generation: Number(req.generation || 1),
      })
      const states = await fulfilService.listFulfilOrderStates({ order_id: req.order_id }, { take: 1 })
      if (states[0]) {
        await fulfilService.updateFulfilOrderStates({
          id: states[0].id,
          status: "needs_attention",
          attention_reason: "submit_unknown_manual_reconcile_required",
        })
      }
      return { requestId, outcome: "parked_needs_attention", status: "submit_unknown" }
    }

    // Authoritative "not found" -> safe to move back to pending and resubmit with SAME idempotency_key
    await transitionRequestStatus(
      fulfilService,
      req,
      "pending",
      { error_message: null },
      {
        actor,
        action: "recovery_resubmit_allowed",
        reason:
          "Authoritative findByIdempotencyKey returned not_found; resubmitting with same idempotency key",
      },
      { pg }
    )
    await runOrderFulfilment(container, req.order_id, { ...options, actor })
    const refreshed = await fulfilService.listFulfilRequests({ id: req.id }, { take: 1 })
    return {
      requestId,
      outcome: "resubmitted",
      status: (refreshed[0]?.status as FulfilRequestStatus) || "pending",
    }
  }

  // Unsupported
  await recordAuditLog(fulfilService, {
    orderId: req.order_id,
    requestId: req.id,
    action: "recovery_parked",
    actor,
    fromState: "submit_unknown",
    toState: "submit_unknown",
    reason: lookup.reason || "Adapter cannot verify idempotency key; manual reconciliation required.",
    generation: Number(req.generation || 1),
  })
  const states = await fulfilService.listFulfilOrderStates({ order_id: req.order_id }, { take: 1 })
  if (states[0]) {
    await fulfilService.updateFulfilOrderStates({
      id: states[0].id,
      status: "needs_attention",
      attention_reason: "submit_unknown_manual_reconcile_required",
    })
  }
  return { requestId, outcome: "parked_needs_attention", status: "submit_unknown" }
}

/**
 * Item 5 (R14): Recovery job run every 5 minutes.
 * 1. Finds requests stuck in `submitting` > 10 minutes -> moves to `submit_unknown` & recovers via `findByIdempotencyKey`.
 * 2. Finds `pending` requests (crash between create & claim) and `scheduled` requests past cancel window -> resumes through claim path.
 * 3. Finds orders with captured/eligible payment and NO `FulfilOrderState` row -> runs fulfilment on them.
 * 4. Processes pending shipped email outbox retries.
 */
export async function recoverStuckFulfilment(
  container: Pick<MedusaContainer, "resolve">,
  options: RunFulfilmentOptions & {
    stuckThresholdMs?: number
    lookbackDays?: number
    missingOrderMinAgeMs?: number
    orderPageSize?: number
    listPaidOrdersWithoutState?: () => Promise<OrderGraphRow[]>
  } = {}
): Promise<{
  stuckSubmittingRecovered: number
  scheduledResumed: number
  pendingResumed: number
  missingOrdersRecovered: number
  reroutesResumed: number
  emailsSent: number
  emailsStuckFlagged: number
}> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const pg = resolveOptionalPgConnection(container)
  const nowMs = options.nowMs ?? Date.now()
  const thresholdMs = options.stuckThresholdMs ?? STUCK_SUBMITTING_THRESHOLD_MS
  const lookbackDays = options.lookbackDays ?? RECOVERY_ORDER_LOOKBACK_DAYS
  const cutoffMs = nowMs - lookbackDays * 24 * 60 * 60 * 1000
  const cutoffIso = new Date(cutoffMs).toISOString()
  const actor = options.actor || "recovery_job"
  const env = options.env ?? process.env

  let stuckSubmittingRecovered = 0
  let scheduledResumed = 0
  let pendingResumed = 0
  let missingOrdersRecovered = 0
  let reroutesResumed = 0

  const [allRequests, allStates] = await Promise.all([
    fulfilService.listAllRequests({}),
    fulfilService.listAllOrderStates({}),
  ])
  const stateByOrderId = new Map(allStates.map((s) => [s.order_id, s]))

  // 1. Requests stuck in `submitting` for over 10 minutes
  for (const req of allRequests) {
    if (req.status !== "submitting") continue
    const claimedMs = req.claimed_at ? new Date(req.claimed_at).getTime() : 0
    if (nowMs - claimedMs < thresholdMs) continue

    try {
      await transitionRequestStatus(
        fulfilService,
        req,
        "submit_unknown",
        { error_message: "Stuck in submitting past threshold; checking supplier outcome." },
        { actor, action: "recovery_stuck_submitting", reason: "Claim expired (>10m)" },
        { pg }
      )
    } catch (err) {
      if (err instanceof StaleStateTransitionError) continue
      throw err
    }
    await recoverSubmitUnknownRequest(container, req.id, { ...options, actor })
    stuckSubmittingRecovered += 1
  }

  // 1b. Resume or park interrupted durable reroute sagas (F12)
  if (typeof fulfilService.listAllReroutes === "function") {
    const allReroutes = await fulfilService.listAllReroutes({})
    for (const rr of allReroutes) {
      if (!["planned", "cancelling_old", "creating_replacement"].includes(rr.status)) continue
      try {
        await resumeFulfilmentReroute(container, rr.id, { ...options, actor })
      } catch {
        // resumeFulfilmentReroute already parks/audits unrecoverable reroutes
      }
      reroutesResumed += 1
    }
  }

  // 2. Scheduled or pending requests ready to resume (if not paused)
  const pauseState = await isFulfilmentPaused(container, env)
  if (!pauseState.paused) {
    const ordersToResumeScheduled = new Set<string>()
    const ordersToResumePending = new Set<string>()

    for (const req of allRequests) {
      const st = stateByOrderId.get(req.order_id)
      if (st && (st.status === "cancelled" || st.status === "cancel_requested")) continue

      if (req.status === "scheduled") {
        const submitAfterMs = st?.scheduled_submit_after
          ? new Date(st.scheduled_submit_after).getTime()
          : 0
        if (submitAfterMs <= nowMs) {
          ordersToResumeScheduled.add(req.order_id)
        }
      } else if (req.status === "pending") {
        ordersToResumePending.add(req.order_id)
      }
    }

    // Also recover orders stuck in "new" with zero non-cancelled requests (crash during preparation)
    const activeReqOrderIds = new Set(
      allRequests.filter((r) => r.status !== "cancelled").map((r) => r.order_id)
    )
    for (const st of allStates) {
      if (st.status === "new" && !activeReqOrderIds.has(st.order_id)) {
        ordersToResumePending.add(st.order_id)
      }
    }

    for (const oid of ordersToResumeScheduled) {
      await runOrderFulfilment(container, oid, { ...options, actor })
      scheduledResumed += 1
    }
    for (const oid of ordersToResumePending) {
      if (ordersToResumeScheduled.has(oid)) continue
      await runOrderFulfilment(container, oid, { ...options, actor })
      pendingResumed += 1
    }
  }

  // 3. F14: Orders from the last 30 days with eligible payment and NO FulfilOrderState row (paged!)
  const missingOrders: OrderGraphRow[] = []
  if (options.listPaidOrdersWithoutState) {
    missingOrders.push(...(await options.listPaidOrdersWithoutState()))
  } else {
    let query: QueryGraphLike | null = null
    try {
      query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
    } catch {
      query = null
    }
    if (query && typeof query.graph === "function") {
      const fulfilOn = loadFulfilOnPolicy(options.dataDir)
      const orders = await graphAllPaged<OrderGraphRow>(
        query,
        "order",
        [
          "id",
          "status",
          "payment_status",
          "canceled_at",
          "created_at",
          "currency_code",
          "total",
          "payment_collections.status",
          "payment_collections.currency_code",
          "payment_collections.captured_amount",
          "payment_collections.authorized_amount",
          "payment_collections.refunded_amount",
          "payment_collections.payments.amount",
          "payment_collections.payments.captured_at",
          "payment_collections.payments.canceled_at",
        ],
        { created_at: { $gte: cutoffIso } },
        options.orderPageSize ?? 200
      )
      const minAgeMs = options.missingOrderMinAgeMs ?? MISSING_FULFIL_STATE_MIN_AGE_MS
      for (const ord of orders) {
        if (stateByOrderId.has(ord.id)) continue
        if (ord.created_at) {
          const createdMs = new Date(ord.created_at).getTime()
          if (Number.isFinite(createdMs) && createdMs < cutoffMs) continue
        }
        if (!verifyOrderPaymentEligible(ord, fulfilOn).eligible) continue
        // Only recover paid orders that have stayed without a FulfilOrderState row for >= 15 minutes
        const capturedTimes = (ord.payment_collections || [])
          .flatMap((c) => c.payments || [])
          .map((p) => (p.captured_at ? new Date(p.captured_at).getTime() : Number.NaN))
          .filter((ms) => Number.isFinite(ms))
        const paidAtMs =
          capturedTimes.length > 0
            ? Math.min(...capturedTimes)
            : ord.created_at
              ? new Date(ord.created_at).getTime()
              : Number.NaN
        if (Number.isFinite(paidAtMs) && nowMs - paidAtMs < minAgeMs) {
          continue
        }
        missingOrders.push(ord)
      }
    }
  }

  for (const ord of missingOrders) {
    if (stateByOrderId.has(ord.id)) continue
    const hasFullOrderData = Array.isArray(ord.items)
    await runOrderFulfilment(container, ord.id, {
      ...options,
      actor,
      loadOrder: options.loadOrder || (hasFullOrderData ? async () => ord : undefined),
    })
    missingOrdersRecovered += 1
  }

  // 4. Process pending shipped email outbox & flag rows stuck in sending > 15 minutes (F26)
  const emailRes = await processShippedEmailOutbox(container, { nowMs, env })

  return {
    stuckSubmittingRecovered,
    scheduledResumed,
    pendingResumed,
    missingOrdersRecovered,
    reroutesResumed,
    emailsSent: emailRes.sent,
    emailsStuckFlagged: emailRes.stuckFlagged,
  }
}

/**
 * Item 15 (R37): Retry checks that each line's stored supply source is still active & eligible.
 * If not, automatically re-routes through `rerouteOrderToSupplier` (Item 13)!
 */
export async function retryOrderFulfilment(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string,
  options: RunFulfilmentOptions = {}
): Promise<RunFulfilmentResult> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const actor = options.actor || "admin"

  const [lines, requests, allSources, suppliers, states] = await Promise.all([
    fulfilService.listAllOrderLines({ order_id: orderId }),
    fulfilService.listAllRequests({ order_id: orderId }),
    podService.listAllSupplySourcesForTemplates(),
    podService.listAllPodSuppliers(),
    fulfilService.listFulfilOrderStates({ order_id: orderId }, { take: 1 }),
  ])
  const state = states[0]
  const destCountry = (state?.destination_country || "US").toUpperCase()
  const activeSupplierCodes = new Set(suppliers.filter((s) => s.active).map((s) => s.code))
  const routingConfig = options.routingConfig || loadRoutingConfig()

  // Recover any submit_unknown requests first instead of blindly retrying
  for (const r of requests) {
    if (r.status === "submit_unknown") {
      await recoverSubmitUnknownRequest(container, r.id, { ...options, actor })
    }
  }

  // Check if any failed request's lines have an inactive/ineligible stored source
  const failedReqs = requests.filter((r) => r.status === "failed")
  const failedReqIds = new Set(failedReqs.map((r) => r.id))
  const linesToCheck = lines.filter(
    (l) => !l.cancelled && (!l.request_id || failedReqIds.has(l.request_id))
  )

  const staleLineIdsByNewSupplier = new Map<string, string[]>()
  for (const line of linesToCheck) {
    const stillValid = allSources.some(
      (s) =>
        s.active &&
        s.supplier_active !== false &&
        activeSupplierCodes.has(s.supplier_code) &&
        (line.supply_source_id
          ? s.id === line.supply_source_id
          : s.supplier_code === line.supplier_code &&
            s.supplier_sku === line.supplier_sku &&
            s.ship_from_country === line.ship_from_country) &&
        s.template_handle === line.template_handle &&
        s.variant_key === line.variant_key &&
        s.destination_countries.some((c) => c.toUpperCase() === destCountry)
    )

    if (!stillValid && line.template_handle && line.variant_key) {
      const decision = routeSupplySource(
        allSources,
        {
          templateHandle: line.template_handle,
          variantKey: line.variant_key,
          destinationCountry: destCountry,
        },
        routingConfig
      )
      if (!decision.source) {
        throw new Error(
          `Stored source for line "${line.product_title}" is no longer active/eligible and no alternative source exists.`
        )
      }
      const list = staleLineIdsByNewSupplier.get(decision.source.supplier_code) || []
      list.push(line.order_line_item_id)
      staleLineIdsByNewSupplier.set(decision.source.supplier_code, list)
    }
  }

  // Re-route any lines whose stored source became inactive/ineligible via Item 13!
  if (staleLineIdsByNewSupplier.size > 0) {
    let lastResult: RunFulfilmentResult | null = null
    for (const [newSupplierCode, lineItemIds] of staleLineIdsByNewSupplier.entries()) {
      lastResult = await rerouteOrderToSupplier(
        container,
        {
          orderId,
          targetSupplierCode: newSupplierCode,
          lineItemIds,
          reason: "Automatic re-route on retry: previous supply source is no longer active/eligible",
          actor,
        },
        options
      )
    }
    if (lastResult) return lastResult
  }

  // Move eligible failed requests `failed -> pending` and run submission via claim path
  const pg = resolveOptionalPgConnection(container)
  for (const r of failedReqs) {
    await transitionRequestStatus(
      fulfilService,
      r,
      "pending",
      { error_message: null },
      { actor, action: "admin_retry", reason: "Retrying failed fulfillment request" },
      { pg }
    )
  }

  return runOrderFulfilment(container, orderId, { ...options, actor })
}

export interface RerouteOrderInput {
  orderId: string
  targetSupplierCode: string
  lineItemIds?: string[]
  reason?: string
  actor?: string
  resumeRerouteId?: string
}

interface RerouteStepsRecord {
  cancel_old: {
    status: "pending" | "in_progress" | "done" | "failed"
    perRequest: Record<string, { status: "pending" | "cancelled" | "failed"; reason?: string }>
  }
  create_replacement: {
    status: "pending" | "in_progress" | "done" | "failed"
    createdByGroup: Record<string, string>
    updatedLineIds: string[]
  }
  submit: {
    status: "pending" | "done" | "failed"
  }
}

const ACTIVE_REROUTE_STATUSES = new Set(["planned", "cancelling_old", "creating_replacement"])

/**
 * Item 13 + F3 + F12 + F13:
 * - Refuses re-route if ANY affected old request is `submitting` or `submit_unknown` until reconciled.
 * - Records re-route intent in a durable `fulfil_reroute` row (`steps` + `status`) FIRST.
 * - Executes cancellation, replacement creation, print-file verification, and submission
 *   idempotently from that row so a crash resumes or parks cleanly in `parked_needs_attention`.
 * - Never attaches lines to a request whose status is beyond `pending`.
 */
export async function rerouteOrderToSupplier(
  container: Pick<MedusaContainer, "resolve">,
  input: RerouteOrderInput,
  options: RunFulfilmentOptions = {}
): Promise<RunFulfilmentResult> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const pg = resolveOptionalPgConnection(container)
  const actor = input.actor || options.actor || "admin"
  const env = options.env ?? process.env
  const nowMs = options.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const adapterTimeoutMs = options.adapterTimeoutMs ?? ADAPTER_CALL_TIMEOUT_MS
  const routingConfig = options.routingConfig || loadRoutingConfig()

  const states = await fulfilService.listFulfilOrderStates({ order_id: input.orderId }, { take: 1 })
  const state = states[0]
  if (!state) {
    throw new Error(`No fulfillment state found for order "${input.orderId}".`)
  }
  if (state.status === "cancelled" || state.status === "delivered") {
    throw new Error(`Cannot re-route order in status "${state.status}".`)
  }

  // F3 / F12: Check for concurrent in-progress reroute on the same order
  let rerouteRow:
    | {
        id: string
        order_id: string
        status: string
        target_supplier_code: string
        actor: string
        reason: string | null
        line_item_ids: unknown
        old_request_ids: unknown
        new_request_ids: unknown
        steps: unknown
      }
    | null = null

  if (typeof fulfilService.listAllReroutes === "function") {
    const existingReroutes = await fulfilService.listAllReroutes({ order_id: input.orderId })
    if (input.resumeRerouteId) {
      rerouteRow = existingReroutes.find((r) => r.id === input.resumeRerouteId) || null
      if (!rerouteRow) {
        throw new Error(`Reroute record "${input.resumeRerouteId}" not found.`)
      }
    } else {
      const inProgress = existingReroutes.find((r) => ACTIVE_REROUTE_STATUSES.has(r.status))
      if (inProgress) {
        throw new Error(
          `Re-route "${inProgress.id}" is already in progress for order "${input.orderId}" (status=${inProgress.status}).`
        )
      }
    }
  }

  const [lines, requests, allSources, suppliers] = await Promise.all([
    fulfilService.listAllOrderLines({ order_id: input.orderId }),
    fulfilService.listAllRequests({ order_id: input.orderId }),
    podService.listAllSupplySourcesForTemplates(),
    podService.listAllPodSuppliers(),
  ])
  const supplierByCode = new Map(suppliers.map((s) => [s.code, s]))
  const targetSupplier = supplierByCode.get(input.targetSupplierCode)
  if (!targetSupplier || !targetSupplier.active) {
    throw new Error(`Target supplier "${input.targetSupplierCode}" does not exist or is inactive.`)
  }

  const targetLineSet = input.lineItemIds?.length ? new Set(input.lineItemIds) : null
  const linesToMove = lines.filter(
    (l) => !l.cancelled && (!targetLineSet || targetLineSet.has(l.order_line_item_id))
  )
  if (linesToMove.length === 0) {
    throw new Error("No matching active order lines found to re-route.")
  }

  const destCountry = (state.destination_country || "US").toUpperCase()

  // Pre-validate every moved line has an eligible supply source at targetSupplier AND order/address exist BEFORE mutating anything!
  const plannedSources = new Map<
    string,
    { source: SupplySourceCandidate; reason: string; ruleId: string | null; rulesVersion: number; decidedAt: string }
  >()
  for (const line of linesToMove) {
    if (!line.template_handle || !line.variant_key) {
      throw new Error(`Line "${line.product_title}" is missing template/variant info for routing.`)
    }
    const decision = routeSupplySource(
      allSources,
      {
        templateHandle: line.template_handle,
        variantKey: line.variant_key,
        destinationCountry: destCountry,
        preferredSupplierCode: input.targetSupplierCode,
      },
      routingConfig
    )
    if (!decision.source || decision.source.supplier_code !== input.targetSupplierCode) {
      throw new Error(
        `Supplier "${input.targetSupplierCode}" has no active supply source for ${line.template_handle} (${line.variant_key}) to ${destCountry}.`
      )
    }
    plannedSources.set(line.id, {
      source: decision.source,
      reason: decision.reason,
      ruleId: decision.matchedRuleId,
      rulesVersion: decision.rulesVersion,
      decidedAt: decision.decidedAt,
    })
  }

  const order = options.loadOrder
    ? await options.loadOrder(input.orderId)
    : await queryOrderById(container, input.orderId)
  if (!order) throw new Error(`Order "${input.orderId}" not found.`)
  const orderNumber = order.display_id ? String(order.display_id) : order.id
  const addrCheck = validateShippingAddressStrict(
    order.shipping_address as Record<string, unknown> | null | undefined
  )
  if (!addrCheck.ok) throw new Error(addrCheck.error)

  // Inspect affected old requests BEFORE changing anything (or load from resumed reroute row)
  const movedLineIds = new Set(linesToMove.map((l) => l.id))
  let reqIdsToCancel: string[] = []
  if (rerouteRow && Array.isArray(rerouteRow.old_request_ids)) {
    reqIdsToCancel = (rerouteRow.old_request_ids as unknown[]).map(String)
  } else {
    const affectedOldReqIds = new Set(
      linesToMove.map((l) => l.request_id).filter((id): id is string => Boolean(id))
    )
    for (const oldReqId of affectedOldReqIds) {
      const oldReq = requests.find((r) => r.id === oldReqId)
      if (!oldReq || oldReq.status === "cancelled") continue
      if (oldReq.status === "shipped" || oldReq.status === "delivered") {
        throw new Error(
          `Cannot re-route line(s) from request "${oldReq.id}" because it is already "${oldReq.status}".`
        )
      }
      // F3: Refuse re-route when old request is `submitting` or `submit_unknown` until reconciled!
      if (oldReq.status === "submitting" || oldReq.status === "submit_unknown") {
        await recordAuditLog(fulfilService, {
          orderId: input.orderId,
          requestId: oldReq.id,
          action: "reroute_refused",
          actor,
          fromState: oldReq.status,
          toState: oldReq.status,
          reason: `Re-route refused: request "${oldReq.id}" is "${oldReq.status}" and must be reconciled first.`,
          generation: Number(oldReq.generation || 1),
          affectedLines: linesToMove.map((l) => l.order_line_item_id),
        })
        throw new Error(
          `Cannot re-route request "${oldReq.id}" while status is "${oldReq.status}". Reconcile the supplier outcome first.`
        )
      }

      const linesOnOldReq = lines.filter((l) => !l.cancelled && l.request_id === oldReq.id)
      const untouchedLinesOnOldReq = linesOnOldReq.filter((l) => !movedLineIds.has(l.id))
      const alreadySubmitted = ["submitted", "exported", "in_production"].includes(oldReq.status)

      if (alreadySubmitted && untouchedLinesOnOldReq.length > 0) {
        // R05: Never silently cancel unrelated items in the same submitted request!
        throw new Error(
          `Cannot partially re-route submitted request "${oldReq.id}" while ${untouchedLinesOnOldReq.length} unrelated line(s) remain on it. Move all lines of that request or cancel it explicitly.`
        )
      }

      if (untouchedLinesOnOldReq.length === 0) {
        reqIdsToCancel.push(oldReq.id)
      }
    }
  }

  // F12: Record re-route intent in a durable `fulfil_reroute` row FIRST
  const defaultSteps: RerouteStepsRecord = {
    cancel_old: {
      status: "pending",
      perRequest: Object.fromEntries(reqIdsToCancel.map((id) => [id, { status: "pending" as const }])),
    },
    create_replacement: {
      status: "pending",
      createdByGroup: {},
      updatedLineIds: [],
    },
    submit: {
      status: "pending",
    },
  }

  let steps: RerouteStepsRecord = rerouteRow?.steps
    ? (rerouteRow.steps as RerouteStepsRecord)
    : defaultSteps

  const persistReroute = async (
    nextStatus: string,
    extra: { newRequestIds?: string[]; errorMessage?: string | null; completedAt?: Date | null } = {}
  ) => {
    if (!rerouteRow || typeof fulfilService.updateFulfilReroutes !== "function") return
    await fulfilService.updateFulfilReroutes({
      id: rerouteRow.id,
      status: nextStatus,
      steps: steps as unknown as Record<string, unknown>,
      ...(extra.newRequestIds !== undefined
        ? { new_request_ids: extra.newRequestIds as unknown as Record<string, unknown> }
        : {}),
      ...(extra.errorMessage !== undefined ? { error_message: extra.errorMessage } : {}),
      ...(extra.completedAt !== undefined ? { completed_at: extra.completedAt } : {}),
    })
    rerouteRow.status = nextStatus
    rerouteRow.steps = steps
  }

  if (!rerouteRow && typeof fulfilService.createFulfilReroutes === "function") {
    rerouteRow = await fulfilService.createFulfilReroutes({
      order_id: input.orderId,
      status: "planned",
      target_supplier_code: input.targetSupplierCode,
      actor,
      reason: input.reason ?? null,
      line_item_ids: linesToMove.map((l) => l.order_line_item_id) as unknown as Record<string, unknown>,
      old_request_ids: reqIdsToCancel as unknown as Record<string, unknown>,
      new_request_ids: [] as unknown as Record<string, unknown>,
      steps: steps as unknown as Record<string, unknown>,
    })
  }

  if (options.onStepHook) {
    await options.onStepHook("after_reroute_planned")
  }

  // Step 1: Cancel old requests idempotently, persisting each cancellation immediately
  if (steps.cancel_old.status !== "done") {
    steps.cancel_old.status = "in_progress"
    await persistReroute("cancelling_old")

    let anyCancelledSoFar = Object.values(steps.cancel_old.perRequest).some(
      (r) => r.status === "cancelled"
    )

    for (const oldReqId of reqIdsToCancel) {
      if (steps.cancel_old.perRequest[oldReqId]?.status === "cancelled") {
        continue
      }

      const refreshed = await fulfilService.listFulfilRequests({ id: oldReqId }, { take: 1 })
      const oldReq = refreshed[0]
      if (!oldReq || oldReq.status === "cancelled") {
        steps.cancel_old.perRequest[oldReqId] = { status: "cancelled" }
        anyCancelledSoFar = true
        await persistReroute("cancelling_old")
        continue
      }

      if (oldReq.status === "submitting" || oldReq.status === "submit_unknown") {
        const msg = `Cannot re-route request "${oldReq.id}" while status is "${oldReq.status}". Reconcile the supplier outcome first.`
        steps.cancel_old.perRequest[oldReqId] = { status: "failed", reason: msg }
        steps.cancel_old.status = "failed"
        await persistReroute(anyCancelledSoFar ? "parked_needs_attention" : "aborted", {
          errorMessage: msg,
        })
        if (anyCancelledSoFar) {
          await fulfilService.updateFulfilOrderStates({
            id: state.id,
            status: "needs_attention",
            attention_reason: `reroute_parked: ${msg}`,
          })
        }
        throw new Error(msg)
      }

      const alreadySubmitted = ["submitted", "exported", "in_production"].includes(oldReq.status)
      if (alreadySubmitted) {
        if (!oldReq.supplier_reference) {
          const msg = `Request "${oldReq.id}" is "${oldReq.status}" without a supplier reference; cannot prove cancellation.`
          steps.cancel_old.perRequest[oldReqId] = { status: "failed", reason: msg }
          steps.cancel_old.status = "failed"
          await persistReroute(anyCancelledSoFar ? "parked_needs_attention" : "aborted", {
            errorMessage: msg,
          })
          throw new Error(msg)
        }
        const oldSup = supplierByCode.get(oldReq.supplier_code)
        const resolvedOld = resolveSupplierRuntimeAdapter(
          oldSup?.adapter_key || oldReq.adapter_key,
          env,
          {
            mode: oldSup?.mode || (oldReq.mode as SupplierMode) || "dry-run",
            adapterOverrides: options.adapterOverrides,
            dryRunLogDir: options.dryRunLogDir,
          }
        )
        const cancelRes = await withHardTimeout(
          resolvedOld.adapter.cancel(oldReq.supplier_reference, {
            order_id: input.orderId,
            supplier_code: oldReq.supplier_code,
            current_status: oldReq.status as FulfilRequestStatus,
            env,
          }),
          adapterTimeoutMs,
          `${resolvedOld.effectiveKey}.cancel`
        )
        if (!cancelRes.cancelled) {
          const refusal = cancelRes.reason || "Supplier refused cancellation."
          await recordAuditLog(fulfilService, {
            orderId: input.orderId,
            requestId: oldReq.id,
            action: "reroute_cancel_refused",
            actor,
            fromState: oldReq.status,
            toState: oldReq.status,
            reason: refusal,
            supplierReference: oldReq.supplier_reference,
            generation: Number(oldReq.generation || 1),
            affectedLines: linesToMove.map((l) => l.order_line_item_id),
          })
          steps.cancel_old.perRequest[oldReqId] = { status: "failed", reason: refusal }
          steps.cancel_old.status = "failed"
          await persistReroute(anyCancelledSoFar ? "parked_needs_attention" : "aborted", {
            errorMessage: refusal,
          })
          if (anyCancelledSoFar) {
            await fulfilService.updateFulfilOrderStates({
              id: state.id,
              status: "needs_attention",
              attention_reason: `reroute_partial_cancel_failed: ${refusal}`,
            })
          }
          throw new Error(`Re-route aborted: supplier refused cancellation (${refusal})`)
        }
      }

      // Immediately persist cancelled state via atomic CAS + audit before moving to the next request
      await transitionRequestStatus(
        fulfilService,
        oldReq,
        "cancelled",
        {
          error_message: `Re-routed to ${input.targetSupplierCode}${input.reason ? `: ${input.reason}` : ""}`,
        },
        {
          actor,
          action: "reroute",
          reason: `Canceled prior to re-route to ${input.targetSupplierCode}${input.reason ? ` (${input.reason})` : ""}`,
          affectedLines: linesToMove.map((l) => l.order_line_item_id),
        },
        { pg, now: nowDate }
      )
      steps.cancel_old.perRequest[oldReqId] = { status: "cancelled" }
      anyCancelledSoFar = true
      await persistReroute("cancelling_old")
    }

    steps.cancel_old.status = "done"
    await persistReroute("creating_replacement")
  }

  if (options.onStepHook) {
    await options.onStepHook("after_reroute_cancelled_old")
  }

  // Step 2: Group moved lines by (targetSupplierCode, ship_from_country) and create/resume replacement requests
  const replacementGroups = new Map<string, typeof linesToMove>()
  const photoUrlsByLineId = new Map<string, Record<string, string>>()

  for (const line of linesToMove) {
    const planned = plannedSources.get(line.id)!
    const newShipFrom = planned.source.ship_from_country
    const groupKey = `${planned.source.supplier_code}::${newShipFrom}`
    const arr = replacementGroups.get(groupKey) || []
    arr.push(line)
    replacementGroups.set(groupKey, arr)
  }

  const createdNewReqIds = new Set<string>(Object.values(steps.create_replacement.createdByGroup))

  try {
    steps.create_replacement.status = "in_progress"
    await persistReroute("creating_replacement", { newRequestIds: [...createdNewReqIds] })

    const allExistingReqsAfterCancel = await fulfilService.listAllRequests({
      order_id: input.orderId,
    })

    for (const [groupKey, groupLines] of replacementGroups.entries()) {
      const [supplierCode, shipFromCountry] = groupKey.split("::")
      const needsReviewHold =
        hasUnapprovedOrderLevelReview(state) || groupLines.some((l) => !isLineReviewApprovedForCurrentPrint(l))
      const pauseState = await isFulfilmentPaused(container, env)
      const initialStatus: FulfilRequestStatus = needsReviewHold
        ? "held_for_review"
        : pauseState.paused || targetSupplier.submissions_paused
          ? "scheduled"
          : "pending"

      // Idempotent resume: reuse the replacement request already recorded for this reroute group
      const recordedReqId = steps.create_replacement.createdByGroup[groupKey]
      let newReq = recordedReqId
        ? allExistingReqsAfterCancel.find((r) => r.id === recordedReqId)
        : undefined
      let nextGen = newReq ? Number(newReq.generation || 1) : 1

      if (!newReq) {
        const maxGen = allExistingReqsAfterCancel
          .filter((r) => r.supplier_code === supplierCode && r.ship_from_country === shipFromCountry)
          .reduce((max, r) => Math.max(max, Number(r.generation || 1)), 0)
        nextGen = maxGen + 1
        const idempotencyKey = `fulfil:${input.orderId}:${supplierCode}:${shipFromCountry}:g${nextGen}`

        newReq = await fulfilService.createFulfilRequests({
          order_id: input.orderId,
          supplier_code: supplierCode,
          adapter_key: targetSupplier.adapter_key,
          effective_adapter_key:
            targetSupplier.mode === "dry-run"
              ? "dry-run"
              : targetSupplier.mode === "manual"
                ? "manual"
                : targetSupplier.adapter_key,
          mode: targetSupplier.mode || "dry-run",
          ship_from_country: shipFromCountry,
          generation: nextGen,
          idempotency_key: idempotencyKey,
          status: initialStatus,
          is_dry_run: targetSupplier.mode === "dry-run",
          attempt_count: 0,
        })
        allExistingReqsAfterCancel.push(newReq)
        steps.create_replacement.createdByGroup[groupKey] = newReq.id
        createdNewReqIds.add(newReq.id)
        await persistReroute("creating_replacement", { newRequestIds: [...createdNewReqIds] })

        await recordAuditLog(fulfilService, {
          orderId: input.orderId,
          requestId: newReq.id,
          action: "reroute",
          actor,
          fromState: null,
          toState: initialStatus,
          reason: `Created generation ${nextGen} request for re-routed lines (${supplierCode}/${shipFromCountry})`,
          generation: nextGen,
          affectedLines: groupLines.map((l) => l.order_line_item_id),
        })
      }

      // F13: Never attach lines if the replacement request has already progressed beyond pending
      if (!isRequestMembershipMutable(newReq.status)) {
        continue
      }

      // Update each moved line & rebuild/re-validate print file against new supplier's print spec (R40)
      const updatedGroupLines: Array<{
        id: string
        order_line_item_id: string
        product_title: string
        variant_title: string | null
        template_handle: string | null
        variant_key: string | null
        supplier_sku: string | null
        quantity: number
        unit_price_minor: number
        cost_minor: number | null
        cost_currency: string | null
        snapshot_id: string | null
        print_file_key: string | null
        print_file_dev_path: string | null
        print_width_px: number | null
        print_height_px: number | null
      }> = []

      for (const line of groupLines) {
        const planned = plannedSources.get(line.id)!
        let printFileKey = line.print_file_key
        let printFileDevPath = line.print_file_dev_path
        let printWidthPx = line.print_width_px
        let printHeightPx = line.print_height_px
        let printSpecHash = line.print_spec_hash

        if (line.snapshot_id) {
          const snaps = await podService.listPersonalisationSnapshots(
            { id: line.snapshot_id },
            { take: 1 }
          )
          const snap = snaps[0]
          if (snap) {
            const snapSource: SnapshotPrintSource = {
              id: snap.id,
              template_handle: snap.template_handle,
              template_version: snap.template_version,
              resolved_config: snap.resolved_config as Record<string, unknown>,
              canonical_answers: snap.canonical_answers as Record<string, unknown>,
              low_resolution: Boolean(snap.low_resolution),
            }
            const printArea = extractPrintAreaFromSnapshot(snapSource)
            const printSpec = resolvePrintSpec(
              snap.resolved_config as unknown as PersonaliserConfig,
              printArea,
              sizeFromVariantKey(line.variant_key)
            )
            const expectedSpecHash = computePrintSpecHash({
              supplierCode,
              templateHandle: snap.template_handle,
              widthPx: printWidthPx || printSpec.widthPx,
              heightPx: printHeightPx || printSpec.heightPx,
              transparent: printArea.transparent !== false,
              printMode: line.print_mode || "art-and-text",
              printArtPath: line.print_art_path || null,
            })

            // R40: If spec hash differs for new supplier or file is missing, rebuild print file!
            const needRebuild =
              !printFileKey ||
              printSpecHash !== expectedSpecHash ||
              !printFileDevPath ||
              !existsSync(printFileDevPath)

            if (needRebuild) {
              const built = await buildPrintFileFromSnapshot(container, {
                orderId: input.orderId,
                orderNumber,
                lineItemId: line.order_line_item_id,
                generation: nextGen,
                requestId: newReq.id,
                snapshot: snapSource,
                variantKey: line.variant_key,
                printMode: line.print_mode === "text-only" ? "text-only" : "art-and-text",
                printArtPath: line.print_art_path || null,
                dataDir: options.dataDir,
                devPrintDir: options.devPrintDir,
                maxPixelSide: options.maxPixelSide ?? options.maxPrintPixelSide,
                loadPhotoBinary: options.loadPhotoBinary,
                skipPrivateFileStore: options.skipPrivateFileStore,
                forceFileModuleStore: options.forceFileModuleStore,
                baseUrl: options.baseUrl,
                env,
                nowMs,
              })
              printFileKey = built.storageKey
              printFileDevPath = built.devPath
              printWidthPx = built.widthPx
              printHeightPx = built.heightPx
              printSpecHash = computePrintSpecHash({
                supplierCode,
                templateHandle: snap.template_handle,
                widthPx: built.widthPx,
                heightPx: built.heightPx,
                transparent: built.transparent,
                printMode: line.print_mode || "art-and-text",
                printArtPath: line.print_art_path || null,
              })
              photoUrlsByLineId.set(line.order_line_item_id, built.photoSignedUrls)
            } else {
              await verifyStoredPrintPngBuffer(
                readFileSync(printFileDevPath!),
                printWidthPx!,
                printHeightPx!
              )
              photoUrlsByLineId.set(
                line.order_line_item_id,
                extractSnapshotPhotoSignedUrls(snapSource, { nowMs, baseUrl: options.baseUrl, env })
              )
            }
          }
        }

        await fulfilService.updateFulfilOrderLines({
          id: line.id,
          supply_source_id: planned.source.id || null,
          supplier_code: planned.source.supplier_code,
          supplier_sku: planned.source.supplier_sku,
          ship_from_country: planned.source.ship_from_country,
          cost_minor: planned.source.cost_minor,
          cost_currency: planned.source.currency,
          cost_is_placeholder: planned.source.placeholder,
          routing_rule_matched: planned.ruleId,
          routing_rules_version: planned.rulesVersion,
          routed_at: new Date(planned.decidedAt),
          routing_reason: `${planned.reason}${input.reason ? ` (${input.reason})` : ""}`,
          print_file_key: printFileKey,
          print_file_dev_path: printFileDevPath,
          print_width_px: printWidthPx,
          print_height_px: printHeightPx,
          print_spec_hash: printSpecHash,
          request_id: newReq.id,
        })
        if (!steps.create_replacement.updatedLineIds.includes(line.order_line_item_id)) {
          steps.create_replacement.updatedLineIds.push(line.order_line_item_id)
        }

        updatedGroupLines.push({
          id: line.id,
          order_line_item_id: line.order_line_item_id,
          product_title: line.product_title,
          variant_title: line.variant_title,
          template_handle: line.template_handle,
          variant_key: line.variant_key,
          supplier_sku: planned.source.supplier_sku,
          quantity: Number(line.quantity || 1),
          unit_price_minor: Number(line.unit_price_minor || 0),
          cost_minor: planned.source.cost_minor,
          cost_currency: planned.source.currency,
          snapshot_id: line.snapshot_id,
          print_file_key: printFileKey,
          print_file_dev_path: printFileDevPath,
          print_width_px: printWidthPx,
          print_height_px: printHeightPx,
        })
      }

      if (newReq.status === "pending") {
        await submitClaimedRequest(container, {
          orderId: input.orderId,
          orderNumber,
          order,
          shippingAddress: addrCheck.address,
          reqId: newReq.id,
          lines: updatedGroupLines,
          supplierRow: {
            code: targetSupplier.code,
            adapter_key: targetSupplier.adapter_key,
            mode: targetSupplier.mode || "dry-run",
            active: targetSupplier.active,
          },
          photoUrlsByLineId,
          options,
          actor,
        })
      }
    }

    steps.create_replacement.status = "done"
    steps.submit.status = "done"
    await persistReroute("completed", {
      newRequestIds: [...createdNewReqIds],
      errorMessage: null,
      completedAt: nowDate,
    })
  } catch (err) {
    // F12: Replacement creation/build failed after old requests were cancelled -> park for recovery/operator
    const errMsg = errorMessage(err)
    steps.create_replacement.status = "failed"
    await persistReroute("parked_needs_attention", {
      newRequestIds: [...createdNewReqIds],
      errorMessage: errMsg,
    })
    await fulfilService.updateFulfilOrderStates({
      id: state.id,
      status: "needs_attention",
      attention_reason: `reroute_parked: ${errMsg}`,
    })
    await recordAuditLog(fulfilService, {
      orderId: input.orderId,
      action: "reroute_parked",
      actor,
      fromState: "creating_replacement",
      toState: "parked_needs_attention",
      reason: errMsg,
      affectedLines: linesToMove.map((l) => l.order_line_item_id),
    })
    throw err
  }

  // Recompute order totals, currency-safe margin, and aggregate status
  const [finalLines, finalRequests] = await Promise.all([
    fulfilService.listAllOrderLines({ order_id: input.orderId }),
    fulfilService.listAllRequests({ order_id: input.orderId }),
  ])
  const activeFinalLines = finalLines.filter((l) => !l.cancelled)
  const revenueMinor = activeFinalLines.reduce(
    (sum, l) => sum + Number(l.line_revenue_minor || 0),
    0
  )
  const marginCalc = computeSafeOrderMargin(
    state.currency || "USD",
    revenueMinor,
    activeFinalLines.map((l) => ({
      quantity: Number(l.quantity || 1),
      cost_minor: l.cost_minor !== null ? Number(l.cost_minor) : null,
      cost_currency: l.cost_currency || null,
    }))
  )
  const derived = deriveOrderStatus(finalLines, finalRequests, undefined, false)

  await fulfilService.updateFulfilOrderStates({
    id: state.id,
    status: derived.status,
    attention_reason: derived.attentionReason,
    revenue_minor: revenueMinor,
    cost_minor: marginCalc.totalCostMinor ?? 0,
    cost_currency: marginCalc.costCurrency,
    margin_minor: marginCalc.marginMinor,
    margin_unavailable_reason: marginCalc.marginUnavailableReason,
    cost_is_estimate: activeFinalLines.some((l) => Boolean(l.cost_is_placeholder)),
  })

  const activeFinalReqs = finalRequests.filter((r) => r.status !== "cancelled")
  return {
    orderId: input.orderId,
    orderNumber,
    status: derived.status,
    attentionReason: derived.attentionReason,
    requestCount: activeFinalReqs.length,
    submittedCount: activeFinalReqs.filter((r) =>
      ["submitted", "in_production", "shipped", "delivered"].includes(r.status)
    ).length,
    exportedCount: activeFinalReqs.filter((r) => r.status === "exported").length,
    scheduledCount: activeFinalReqs.filter((r) => r.status === "scheduled").length,
    heldCount: activeFinalReqs.filter((r) => r.status === "held_for_review").length,
    failedCount: activeFinalReqs.filter(
      (r) => r.status === "failed" || r.status === "submit_unknown"
    ).length,
    manualReview: Boolean(state.manual_review),
    manualReviewReasons: Array.isArray(state.manual_review_reasons)
      ? (state.manual_review_reasons as unknown as string[])
      : [],
    revenueMinor,
    costMinor: marginCalc.totalCostMinor,
    marginMinor: marginCalc.marginMinor,
    marginUnavailableReason: marginCalc.marginUnavailableReason,
    costIsEstimate: activeFinalLines.some((l) => Boolean(l.cost_is_placeholder)),
  }
}

export async function resumeFulfilmentReroute(
  container: Pick<MedusaContainer, "resolve">,
  rerouteId: string,
  options: RunFulfilmentOptions = {}
): Promise<RunFulfilmentResult> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const rows = await fulfilService.listFulfilReroutes({ id: rerouteId }, { take: 1 })
  const rr = rows[0]
  if (!rr) {
    throw new Error(`Fulfillment reroute "${rerouteId}" not found.`)
  }
  const lineItemIds = Array.isArray(rr.line_item_ids)
    ? (rr.line_item_ids as unknown[]).map(String)
    : undefined
  return rerouteOrderToSupplier(
    container,
    {
      orderId: rr.order_id,
      targetSupplierCode: rr.target_supplier_code,
      lineItemIds,
      reason: rr.reason ?? undefined,
      actor: options.actor || rr.actor,
      resumeRerouteId: rr.id,
    },
    options
  )
}

export interface CancelFulfilmentInput {
  orderId: string
  actor: "customer" | "admin"
  actorId?: string
  reason?: string
  orderCreatedAt?: string | Date | null
  nowMs?: number
  dataDir?: string
  env?: Record<string, string | undefined>
  adapterOverrides?: Record<string, FulfilAdapter>
  adapterTimeoutMs?: number
  /**
   * Cancels the commerce order (payment void/refund through the provider, reservations,
   * `order.canceled` event). Defaults to Medusa's `cancelOrderWorkflow` for shopper
   * self-cancel; tests inject a stub.
   */
  cancelCommerceOrder?: (orderId: string, canceledBy: string) => Promise<void>
  /** Whether to cancel the commerce order too. Defaults to true for `actor: "customer"`. */
  cancelCommerceOrderEnabled?: boolean
}

/** Machine-readable reason so routes can map failures to fixed shopper messages. */
export type CancelFulfilmentCode =
  | "window_closed"
  | "claim_rejected"
  | "needs_attention"
  | "not_cancelled"
  | "payment_cancel_failed"
  | "in_progress"

interface CommercePaymentRow {
  id: string
  canceled_at?: unknown
  captures?: Array<{ amount?: unknown; raw_amount?: unknown }> | null
  refunds?: Array<{
    amount?: unknown
    raw_amount?: unknown
    status?: string | null
    idempotency_key?: string | null
  }> | null
}

export interface CommerceOrderSettlement {
  orderCancelled: boolean
  orderStatus: string
  currency: string
  /** Set when Medusa would refuse to cancel this order, so nothing is refunded first. */
  blockedReason: string | null
  captured: number
  refunded: number
  /** Captured payments with money still to give back. */
  refundsDue: Array<{ paymentId: string; amount: number }>
  /**
   * Refunds Medusa wrote down but the provider never confirmed (still running, or the server
   * stopped halfway). The buyer may not have this money, so it never counts as given back.
   */
  refundsPending: Array<{ paymentId: string; amount: number; key: string | null }>
  /** Authorised payments that were neither captured nor voided. */
  voidsDue: string[]
}

type MoneyInput = Parameters<typeof MathBN.add>[0]

function sumMoney(rows: Array<{ amount?: unknown; raw_amount?: unknown }> | null | undefined) {
  return (rows || []).reduce(
    (acc, row) => MathBN.add(acc, (row.raw_amount ?? row.amount ?? 0) as MoneyInput),
    MathBN.convert(0)
  )
}

/** Reads what the buyer has paid, what was given back, and what is still open. */
export async function readCommerceOrderSettlement(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<CommerceOrderSettlement | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "status",
      "canceled_at",
      "currency_code",
      "fulfillments.id",
      "fulfillments.canceled_at",
      "payment_collections.payments.id",
      "payment_collections.payments.canceled_at",
      "payment_collections.payments.captures.amount",
      "payment_collections.payments.captures.raw_amount",
      "payment_collections.payments.refunds.amount",
      "payment_collections.payments.refunds.raw_amount",
      "payment_collections.payments.refunds.status",
      "payment_collections.payments.refunds.idempotency_key",
      "payment_collections.payment_sessions.status",
    ],
    filters: { id: orderId },
  })
  const row = (
    data as Array<{
      id: string
      status?: string | null
      canceled_at?: unknown
      currency_code?: string | null
      fulfillments?: Array<{ canceled_at?: unknown } | null> | null
      payment_collections?: Array<{
        payments?: CommercePaymentRow[] | null
        payment_sessions?: Array<{ status?: string | null }> | null
      } | null> | null
    }>
  )[0]
  if (!row) return null

  const orderStatus = String(row.status || "").toLowerCase()
  const payments = (row.payment_collections || []).flatMap((c) => c?.payments || [])
  let captured = MathBN.convert(0)
  let refunded = MathBN.convert(0)
  const refundsDue: CommerceOrderSettlement["refundsDue"] = []
  const refundsPending: CommerceOrderSettlement["refundsPending"] = []
  const voidsDue: string[] = []
  // PayPal accepted the payment but the money is still on its way (eCheck, review).
  const awaitingMoney = (row.payment_collections || [])
    .flatMap((c) => c?.payment_sessions || [])
    .some((s) => s.status === "pending_authorization")
  for (const p of payments) {
    const cap = sumMoney(p.captures)
    const pending = (p.refunds || []).filter((r) => r.status === "pending")
    const ref = sumMoney((p.refunds || []).filter((r) => !r.status || r.status === "succeeded"))
    for (const r of pending) {
      refundsPending.push({
        paymentId: p.id,
        amount: sumMoney([r]).toNumber(),
        key: r.idempotency_key || null,
      })
    }
    captured = MathBN.add(captured, cap)
    refunded = MathBN.add(refunded, ref)
    const due = MathBN.sub(MathBN.sub(cap, ref), sumMoney(pending))
    if (MathBN.gt(due, 0)) refundsDue.push({ paymentId: p.id, amount: due.toNumber() })
    else if (!(p.captures || []).length && !p.canceled_at) voidsDue.push(p.id)
  }

  return {
    orderCancelled: orderStatus === "canceled" || Boolean(row.canceled_at),
    orderStatus,
    currency: String(row.currency_code || "usd").toUpperCase(),
    blockedReason:
      orderStatus === "completed"
        ? "This order is marked completed, so it cannot be canceled. Use a return or refund the payment on the order page."
        : (row.fulfillments || []).some((f) => f && !f.canceled_at)
          ? "This order has a Medusa fulfillment that is not canceled. Cancel that fulfillment on the order page first."
          : awaitingMoney
            ? "PayPal is still processing this payment, so it cannot be refunded yet. Cancel again once PayPal has cleared or declined it."
            : null,
    captured: captured.toNumber(),
    refunded: refunded.toNumber(),
    refundsDue,
    refundsPending,
    voidsDue,
  }
}

function describeMoney(amount: number, currency: string): string {
  return `${amount.toFixed(2)} ${currency}`
}

const ABANDONED_REFUND_MINUTES = 15

/**
 * The server stopped between writing the refund down and hearing back from the provider. Medusa
 * resumes a failed refund that carries the same key, and the provider recognizes that key, so
 * marking the row failed and asking again never pays the buyer twice.
 */
async function releaseAbandonedRefunds(
  container: Pick<MedusaContainer, "resolve">,
  settlement: CommerceOrderSettlement
): Promise<void> {
  const pg = resolveOptionalPgConnection(container)
  if (!pg) return
  for (const p of settlement.refundsPending) {
    const res = await pg.raw(
      `update "refund" set "status" = 'failed', "deleted_at" = now()
        where "payment_id" = ? and "idempotency_key" = ? and "status" = 'pending' and "deleted_at" is null
          and "updated_at" < now() - (? * interval '1 minute')
        returning "id"`,
      [p.paymentId, p.key, ABANDONED_REFUND_MINUTES]
    )
    if (!res.rows?.length) {
      throw new Error(
        `a refund of ${describeMoney(p.amount, settlement.currency)} is still being processed. Try again in ${ABANDONED_REFUND_MINUTES} minutes.`
      )
    }
  }
}

/**
 * Cancels the Medusa order and settles the payment: captured money is refunded and
 * uncaptured authorisations are voided. Safe to call again after a failure.
 *
 * Medusa's own refund and void steps catch provider errors and only log them, so
 * `cancelOrderWorkflow` can finish with the buyer never refunded. This function therefore:
 * 1. refunds first, with a stable idempotency key per payment so a retry after a timeout or a
 *    server crash resumes the same refund at the provider instead of starting a second one,
 * 2. reads the payments back and throws when money is still owed,
 * 3. cancels the order only once the refund is confirmed,
 * 4. checks that uncaptured payments were really voided.
 */
export async function cancelCommerceOrderWithMedusa(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string,
  canceledBy: string
): Promise<void> {
  const before = await readCommerceOrderSettlement(container, orderId)
  if (!before) throw new Error(`Order ${orderId} not found for commerce cancellation.`)
  const toRefund = [
    ...before.refundsPending,
    ...before.refundsDue.map((p) => ({ ...p, key: `order-cancel:${p.paymentId}:${p.amount}` })),
  ]
  if (before.orderCancelled && toRefund.length === 0 && before.voidsDue.length === 0) return
  if (!before.orderCancelled && before.blockedReason) throw new Error(before.blockedReason)
  // Nothing below runs while an earlier refund may still be on its way.
  const keyless = before.refundsPending.find((p) => !p.key)
  if (keyless) {
    throw new Error(
      `a refund of ${describeMoney(keyless.amount, before.currency)} was started earlier and never confirmed. Check it with the payment provider before refunding again.`
    )
  }

  if (before.refundsPending.length > 0) await releaseAbandonedRefunds(container, before)

  if (toRefund.length > 0) {
    const { refundPaymentsWorkflow } = await import("@medusajs/medusa/core-flows")
    const input = toRefund.map((p) => ({
      payment_id: p.paymentId,
      amount: p.amount,
      created_by: canceledBy,
      note: "Order canceled",
      // Passed through to the payment module, which resumes a refund that has the same key. It
      // is the provider's key too, so a repeated request never pays twice.
      idempotency_key: p.key as string,
    }))
    await refundPaymentsWorkflow(container as MedusaContainer).run({ input })

    const after = await readCommerceOrderSettlement(container, orderId)
    const open = after ? [...after.refundsDue, ...after.refundsPending] : toRefund
    const owed = open.reduce((sum, p) => sum + p.amount, 0)
    if (owed > 0) {
      throw new Error(
        `the payment provider did not refund ${describeMoney(owed, before.currency)}. The buyer has not been paid back.`
      )
    }
    if (!before.orderCancelled) {
      // Same bookkeeping `cancelOrderWorkflow` does when it makes the refund itself.
      const refundedNow = toRefund.reduce((sum, p) => sum + p.amount, 0)
      try {
        const { createOrderCreditLinesWorkflow } = await import("@medusajs/medusa/core-flows")
        await createOrderCreditLinesWorkflow(container as MedusaContainer).run({
          input: {
            id: orderId,
            credit_lines: [
              { reference: "payment", reference_id: toRefund[0].paymentId, amount: refundedNow },
            ],
          },
        })
      } catch (err) {
        logCancelWarning(
          container,
          `[fulfil] refund made but credit line failed order_id=${orderId}: ${
            errorMessage(err)
          }`
        )
      }
    }
  }

  if (!before.orderCancelled) {
    const { cancelOrderWorkflow } = await import("@medusajs/medusa/core-flows")
    await cancelOrderWorkflow(container as MedusaContainer).run({
      input: { order_id: orderId, canceled_by: canceledBy },
    })
  }

  if (before.voidsDue.length > 0) {
    if (before.orderCancelled) {
      const payments = container.resolve(Modules.PAYMENT) as {
        cancelPayment: (id: string) => Promise<unknown>
      }
      for (const id of before.voidsDue) await payments.cancelPayment(id)
    }
    const after = await readCommerceOrderSettlement(container, orderId)
    if (after && (after.voidsDue.length > 0 || after.refundsDue.length > 0)) {
      throw new Error(
        "the payment provider did not release the buyer's authorized payment. The hold may still be on their card."
      )
    }
  }
}

function logCancelWarning(container: Pick<MedusaContainer, "resolve">, message: string): void {
  try {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
      warn: (msg: string) => void
    }
    logger.warn(message)
  } catch {
    console.warn(message)
  }
}

export interface CancelRequestOutcome {
  requestId: string
  supplierCode: string
  cancelled: boolean
  unknownOutcome?: boolean
  reason: string
}

export interface CancelFulfilmentResult {
  ok: boolean
  statusCode: number
  status?: FulfilOrderStatus
  /** Internal detail for operators and logs. Never return it to a shopper as-is. */
  error?: string
  code?: CancelFulfilmentCode
  cancelledAt?: string
  outcomes?: CancelRequestOutcome[]
}

/**
 * Item 12 (R08, R09) & Item 14 (R16):
 * - Shopper cancellation uses atomic CAS (`claimOrderForCancel`) with `requirePreSubmit: true`,
 *   which fails if ANY request is beyond `pending`/`scheduled`/`held_for_review`.
 * - Admin cancellation records per-request outcome across split suppliers; mixed outcomes move
 *   the order to `cancellation_needs_attention` listing which parts were cancelled.
 */
export async function cancelFulfilmentOrder(
  container: Pick<MedusaContainer, "resolve">,
  input: CancelFulfilmentInput
): Promise<CancelFulfilmentResult> {
  // One cancellation per order at a time: a double click must not see the first request's
  // half-finished refund and report it as a failure.
  let locking: ILockingModule | null = null
  try {
    locking = container.resolve(Modules.LOCKING)
  } catch {
    // Unit tests run without the locking module.
  }
  if (!locking || typeof locking.acquire !== "function") {
    return cancelFulfilmentOrderLocked(container, input)
  }
  const key = `cancel-order:${input.orderId}`
  const ownerId = randomBytes(12).toString("hex")
  try {
    await locking.acquire(key, { ownerId, expire: CANCEL_LOCK_SECONDS })
  } catch {
    return {
      ok: false,
      statusCode: 409,
      code: "in_progress",
      error: "This order is already being canceled. Wait a moment, then reload.",
    }
  }
  try {
    return await cancelFulfilmentOrderLocked(container, input)
  } finally {
    await locking.release(key, { ownerId }).catch(() => false)
  }
}

const CANCEL_LOCK_SECONDS = 180

async function cancelFulfilmentOrderLocked(
  container: Pick<MedusaContainer, "resolve">,
  input: CancelFulfilmentInput
): Promise<CancelFulfilmentResult> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const pg = resolveOptionalPgConnection(container)
  const nowMs = input.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const env = input.env ?? process.env
  const actorLabel = input.actorId ? `${input.actor}:${input.actorId}` : input.actor
  const reason = input.reason || `Canceled by ${input.actor}`

  const [states, requests, suppliers] = await Promise.all([
    fulfilService.listFulfilOrderStates({ order_id: input.orderId }, { take: 1 }),
    fulfilService.listAllRequests({ order_id: input.orderId }),
    podService.listAllPodSuppliers(),
  ])
  const state = states[0]

  const cancelCommerce = input.cancelCommerceOrderEnabled ?? input.actor === "customer"
  const runCommerceCancel =
    input.cancelCommerceOrder ??
    ((orderId: string, canceledBy: string) =>
      cancelCommerceOrderWithMedusa(container, orderId, canceledBy))

  if (state?.status === "cancelled") {
    const alreadyCancelled: CancelFulfilmentResult = {
      ok: true,
      statusCode: 200,
      status: "cancelled",
      cancelledAt: state.cancelled_at ? new Date(state.cancelled_at).toISOString() : nowDate.toISOString(),
      outcomes: [],
    }
    // Production was stopped earlier but the payment was kept. An operator can still choose to
    // refund; a shopper cannot, because an operator already decided to keep this payment.
    if (!cancelCommerce || input.actor !== "admin") {
      if (input.actor === "customer") {
        const settlement = await readCommerceOrderSettlement(container, input.orderId)
        if (settlement && !settlement.orderCancelled) {
          return {
            ok: false,
            statusCode: 409,
            status: "cancelled",
            code: "claim_rejected",
            error: "Production was canceled by an operator who kept the payment.",
          }
        }
      }
      return alreadyCancelled
    }
    try {
      await runCommerceCancel(input.orderId, actorLabel)
    } catch (err) {
      const detail = `Production is canceled but the refund failed: ${
        errorMessage(err)
      }`
      await fulfilService.updateFulfilOrderStates({
        id: state.id,
        status: "cancellation_needs_attention",
        attention_reason: detail,
      })
      await recordAuditLog(fulfilService, {
        orderId: input.orderId,
        action: "state_change",
        actor: actorLabel,
        fromState: "cancelled",
        toState: "cancellation_needs_attention",
        reason: detail,
      })
      return {
        ok: false,
        statusCode: 502,
        status: "cancellation_needs_attention",
        code: "payment_cancel_failed",
        error: detail,
        outcomes: [],
      }
    }
    await recordAuditLog(fulfilService, {
      orderId: input.orderId,
      action: "commerce_cancel",
      actor: actorLabel,
      fromState: "cancelled",
      toState: "cancelled",
      reason,
    })
    return alreadyCancelled
  }

  // Enforce shopper cancellation window
  if (input.actor === "customer") {
    const windowInfo = loadCancellationWindowMinutes(input.dataDir)
    const createdMs = input.orderCreatedAt ? new Date(input.orderCreatedAt).getTime() : NaN
    if (Number.isFinite(createdMs) && nowMs - createdMs > windowInfo.minutes * 60 * 1000) {
      return {
        ok: false,
        statusCode: 409,
        code: "window_closed",
        error: `The ${windowInfo.minutes}-minute cancellation window has passed. Please contact support for help.`,
      }
    }
  }

  // Atomic CAS claim on FulfilOrderState: sets status = 'cancel_requested'
  if (state) {
    const claimRes = await fulfilService.claimOrderForCancel(
      input.orderId,
      actorLabel,
      reason,
      nowDate,
      {
        requirePreSubmit: input.actor === "customer",
        pg,
      }
    )
    if (!claimRes.claimed) {
      await recordAuditLog(fulfilService, {
        orderId: input.orderId,
        action: "cancel_rejected",
        actor: actorLabel,
        fromState: state.status,
        toState: state.status,
        reason: claimRes.reason || "Cancellation claim failed",
      })
      return {
        ok: false,
        statusCode: 409,
        code: "claim_rejected",
        error:
          claimRes.reason ||
          "This order has already been submitted to production and can no longer be canceled.",
      }
    }
    await recordAuditLog(fulfilService, {
      orderId: input.orderId,
      action: "cancel_request",
      actor: actorLabel,
      fromState: state.status,
      toState: "cancel_requested",
      reason,
    })
  }

  // Re-fetch requests AFTER claim so we never inspect a stale snapshot (F2)
  const freshRequests = await fulfilService.listAllRequests({ order_id: input.orderId })
  const activeReqs = freshRequests.filter((r) => r.status !== "cancelled")
  const supplierByCode = new Map(suppliers.map((s) => [s.code, s]))
  const outcomes: CancelRequestOutcome[] = []
  const adapterTimeoutMs = input.adapterTimeoutMs ?? ADAPTER_CALL_TIMEOUT_MS

  for (const req of activeReqs) {
    if (req.status === "shipped" || req.status === "delivered") {
      outcomes.push({
        requestId: req.id,
        supplierCode: req.supplier_code,
        cancelled: false,
        reason: `Request is already ${req.status}`,
      })
      continue
    }

    // F2: `submitting` and `submit_unknown` MAY already be at the supplier.
    // A missing supplier_reference is NEVER proof that nothing was sent!
    if (req.status === "submitting" || req.status === "submit_unknown") {
      const detail = `Request "${req.id}" is in "${req.status}" and may already be at the supplier; manual reconciliation required before cancellation can be confirmed.`
      await recordAuditLog(fulfilService, {
        orderId: input.orderId,
        requestId: req.id,
        action: "cancel_needs_attention",
        actor: actorLabel,
        fromState: req.status,
        toState: req.status,
        reason: detail,
        supplierReference: req.supplier_reference ?? null,
        generation: Number(req.generation || 1),
      })
      outcomes.push({
        requestId: req.id,
        supplierCode: req.supplier_code,
        cancelled: false,
        unknownOutcome: true,
        reason: detail,
      })
      continue
    }

    // Only pre-claim statuses (or confirmed local failures) may be cancelled locally without calling supplier
    if (["pending", "scheduled", "held_for_review", "failed"].includes(req.status)) {
      try {
        await transitionRequestStatus(
          fulfilService,
          req,
          "cancelled",
          { error_message: reason },
          { actor: actorLabel, action: "cancel_request", reason },
          { pg, now: nowDate }
        )
        outcomes.push({
          requestId: req.id,
          supplierCode: req.supplier_code,
          cancelled: true,
          reason: "Canceled before supplier submission",
        })
      } catch (err) {
        if (err instanceof StaleStateTransitionError) {
          outcomes.push({
            requestId: req.id,
            supplierCode: req.supplier_code,
            cancelled: false,
            unknownOutcome: true,
            reason: `Request state changed concurrently to "${err.actualFrom ?? "unknown"}" during cancellation; manual check required.`,
          })
        } else {
          throw err
        }
      }
      continue
    }

    // Already submitted/exported/in_production: missing reference is NOT proof nothing was sent!
    if (!req.supplier_reference) {
      const detail = `Request "${req.id}" is in "${req.status}" without a supplier reference; cannot prove cancellation at supplier.`
      outcomes.push({
        requestId: req.id,
        supplierCode: req.supplier_code,
        cancelled: false,
        unknownOutcome: true,
        reason: detail,
      })
      continue
    }

    // Already submitted/exported/in_production with reference: call supplier cancel API with hard timeout
    try {
      const sup = supplierByCode.get(req.supplier_code)
      const resolved = resolveSupplierRuntimeAdapter(
        sup?.adapter_key || req.adapter_key,
        env,
        {
          mode: sup?.mode || (req.mode as SupplierMode) || "dry-run",
          adapterOverrides: input.adapterOverrides,
        }
      )
      const cancelRes = await withHardTimeout(
        resolved.adapter.cancel(req.supplier_reference, {
          order_id: input.orderId,
          supplier_code: req.supplier_code,
          current_status: req.status as FulfilRequestStatus,
          env,
        }),
        adapterTimeoutMs,
        `${resolved.effectiveKey}.cancel`
      )
      if (cancelRes.cancelled) {
        await transitionRequestStatus(
          fulfilService,
          req,
          "cancelled",
          { error_message: reason },
          {
            actor: actorLabel,
            action: "cancel_request",
            reason: cancelRes.reason || reason,
          },
          { pg, now: nowDate }
        )
        outcomes.push({
          requestId: req.id,
          supplierCode: req.supplier_code,
          cancelled: true,
          reason: cancelRes.reason || "Canceled at supplier",
        })
      } else {
        outcomes.push({
          requestId: req.id,
          supplierCode: req.supplier_code,
          cancelled: false,
          reason: cancelRes.reason || "Supplier refused cancellation",
        })
      }
    } catch (err) {
      outcomes.push({
        requestId: req.id,
        supplierCode: req.supplier_code,
        cancelled: false,
        unknownOutcome: true,
        reason: errorMessage(err),
      })
    }
  }

  const cancelledParts = outcomes.filter((o) => o.cancelled)
  const failedParts = outcomes.filter((o) => !o.cancelled)
  const unknownParts = outcomes.filter((o) => o.unknownOutcome)

  // Item 14 (R16) & F2: Unknown supplier outcome (`submitting`/`submit_unknown`/timeout/missing ref)
  // OR mixed outcome across split suppliers -> `cancellation_needs_attention`, NEVER a confirmed cancellation!
  if (unknownParts.length > 0 || (cancelledParts.length > 0 && failedParts.length > 0)) {
    const detail =
      unknownParts.length > 0
        ? `Cancellation requires operator attention (may be at supplier): [${unknownParts
            .map((o) => `${o.supplierCode}:${o.requestId} (${o.reason})`)
            .join(", ")}]${
            cancelledParts.length > 0
              ? `; canceled [${cancelledParts.map((o) => `${o.supplierCode}:${o.requestId}`).join(", ")}]`
              : ""
          }`
        : `Partial cancellation: canceled [${cancelledParts
            .map((o) => `${o.supplierCode}:${o.requestId}`)
            .join(", ")}]; NOT canceled [${failedParts
            .map((o) => `${o.supplierCode}:${o.requestId} (${o.reason})`)
            .join(", ")}]`

    if (state) {
      await fulfilService.updateFulfilOrderStates({
        id: state.id,
        status: "cancellation_needs_attention",
        attention_reason: detail,
        cancel_reason: reason,
      })
    }
    await recordAuditLog(fulfilService, {
      orderId: input.orderId,
      action: "state_change",
      actor: actorLabel,
      fromState: "cancel_requested",
      toState: "cancellation_needs_attention",
      reason: detail,
      metadata: { outcomes },
    })

    return {
      ok: false,
      statusCode: 409,
      status: "cancellation_needs_attention",
      code: "needs_attention",
      error: detail,
      outcomes,
    }
  }

  if (failedParts.length > 0 && cancelledParts.length === 0) {
    // None cancelled -> restore previous state
    const restoredStatus = state?.status && state.status !== "cancel_requested" ? state.status : "in_production"
    if (state) {
      await fulfilService.updateFulfilOrderStates({
        id: state.id,
        status: restoredStatus,
      })
    }
    return {
      ok: false,
      statusCode: 409,
      code: "not_cancelled",
      error: failedParts.map((f) => `${f.supplierCode}: ${f.reason}`).join("; "),
      outcomes,
    }
  }

  // All requests cancelled (or no requests existed): cancel the commerce order so the payment
  // is voided or refunded through the provider. On failure the order needs an operator: the
  // supplier side is already stopped but the shopper has not been refunded.
  if (cancelCommerce) {
    try {
      await runCommerceCancel(input.orderId, actorLabel)
    } catch (err) {
      const detail = `Production is canceled but the refund failed: ${
        errorMessage(err)
      }`
      if (state) {
        await fulfilService.updateFulfilOrderStates({
          id: state.id,
          status: "cancellation_needs_attention",
          attention_reason: detail,
          cancel_reason: reason,
        })
      } else {
        await fulfilService.createFulfilOrderStates({
          order_id: input.orderId,
          order_number: null,
          status: "cancellation_needs_attention",
          attention_reason: detail,
          cancel_reason: reason,
          revenue_minor: 0,
          cost_minor: 0,
          margin_minor: null,
        })
      }
      await recordAuditLog(fulfilService, {
        orderId: input.orderId,
        action: "state_change",
        actor: actorLabel,
        fromState: state ? "cancel_requested" : null,
        toState: "cancellation_needs_attention",
        reason: detail,
        metadata: { outcomes },
      })
      return {
        ok: false,
        statusCode: 502,
        status: "cancellation_needs_attention",
        code: "payment_cancel_failed",
        error: detail,
        outcomes,
      }
    }
  }

  if (state) {
    await fulfilService.updateFulfilOrderStates({
      id: state.id,
      status: "cancelled",
      attention_reason: null,
      cancelled_at: nowDate,
      cancel_reason: reason,
    })
  } else {
    await fulfilService.createFulfilOrderStates({
      order_id: input.orderId,
      order_number: null,
      status: "cancelled",
      cancelled_at: nowDate,
      cancel_reason: reason,
      revenue_minor: 0,
      cost_minor: 0,
      margin_minor: null,
    })
  }

  await recordAuditLog(fulfilService, {
    orderId: input.orderId,
    action: "state_change",
    actor: actorLabel,
    fromState: state ? "cancel_requested" : null,
    toState: "cancelled",
    reason,
    metadata: { outcomes },
  })

  return {
    ok: true,
    statusCode: 200,
    status: "cancelled",
    cancelledAt: nowDate.toISOString(),
    outcomes,
  }
}

/**
 * Item 19 (R22): Enqueues a shipped email into the `fulfil_email_outbox` table
 * (unique on `request_id` + `tracking_number`). Never enqueues dry-run emails in production.
 */
export async function enqueueShippedEmailOutbox(
  container: Pick<MedusaContainer, "resolve">,
  requestId: string,
  options?: { env?: Record<string, string | undefined>; nowMs?: number }
): Promise<{ enqueued: boolean; outboxId?: string }> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const env = options?.env ?? process.env
  const nowDate = new Date(options?.nowMs ?? Date.now())

  const reqs = await fulfilService.listFulfilRequests({ id: requestId }, { take: 1 })
  const req = reqs[0]
  if (!req || !req.tracking_number) return { enqueued: false }

  // Item 9 (R10): Dry-run NEVER emails a shopper in production
  if (req.is_dry_run && env.NODE_ENV === "production") {
    return { enqueued: false }
  }

  const states = await fulfilService.listFulfilOrderStates({ order_id: req.order_id }, { take: 1 })
  const state = states[0]
  if (!state?.customer_email) return { enqueued: false }

  // Check uniqueness on (request_id, tracking_number)
  const existing = await fulfilService.listFulfilEmailOutboxes(
    { request_id: req.id, tracking_number: req.tracking_number },
    { take: 1 }
  )
  if (existing[0]) {
    return { enqueued: false, outboxId: existing[0].id }
  }

  const [allOrderReqs, orderLines] = await Promise.all([
    fulfilService.listAllRequests({ order_id: req.order_id }),
    fulfilService.listAllOrderLines({ order_id: req.order_id }),
  ])
  const activeReqs = allOrderReqs
    .filter((r) => r.status !== "cancelled")
    .sort((a, b) => a.id.localeCompare(b.id))
  const parcelIndex = Math.max(1, activeReqs.findIndex((r) => r.id === req.id) + 1)
  const totalParcels = Math.max(1, activeReqs.length)
  const reqLines = orderLines.filter((l) => l.request_id === req.id && !l.cancelled)

  const emailData: ShipmentEmailData = {
    storeName: resolveStoreName(env),
    storefrontUrl: resolveStoreUrl(env),
    orderNumber: state.order_number || req.order_id,
    customerEmail: state.customer_email,
    parcelIndex,
    totalParcels,
    carrier: req.tracking_carrier || null,
    trackingNumber: req.tracking_number,
    trackingUrl: req.tracking_url || null,
    shipFromCountry: req.ship_from_country,
    lines: reqLines.map((l) => ({
      title: l.product_title,
      variant_title: l.variant_title,
      quantity: Number(l.quantity || 1),
    })),
    trackAccessToken: (() => {
      try {
        return createOrderAccessToken(req.order_id, state.customer_email)
      } catch {
        // No signing secret: keep the plain lookup link.
        return null
      }
    })(),
  }

  try {
    const row = await fulfilService.createFulfilEmailOutboxes({
      request_id: req.id,
      order_id: req.order_id,
      tracking_number: req.tracking_number,
      customer_email: state.customer_email,
      payload_json: emailData as unknown as Record<string, unknown>,
      status: "pending",
      attempts: 0,
      max_attempts: 5,
      next_attempt_at: nowDate,
    })
    return { enqueued: true, outboxId: row.id }
  } catch {
    // Unique constraint hit concurrently
    return { enqueued: false }
  }
}

export interface ReviewInviteOutboxPayload {
  kind: "review_invite"
  invite_id: string
  order_id: string
  order_number: string
  to: string
  subject: string
  html: string
}

/**
 * Enqueues a review-invite email into the existing `fulfil_email_outbox` table so
 * unauthenticated eligibility responses return immediately without blocking on mail I/O (Item 13 / N11).
 */
export async function enqueueReviewInviteEmailOutbox(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    inviteId: string
    orderId: string
    orderNumber: string
    to: string
    subject: string
    html: string
    dedupKey?: string
    nowMs?: number
  }
): Promise<{ enqueued: boolean; outboxId?: string }> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const nowDate = new Date(input.nowMs ?? Date.now())
  const requestKey = `review-invite:${input.inviteId}`
  const trackingKey = input.dedupKey || `send-${randomBytes(8).toString("hex")}`

  const payload: ReviewInviteOutboxPayload = {
    kind: "review_invite",
    invite_id: input.inviteId,
    order_id: input.orderId,
    order_number: input.orderNumber,
    to: input.to,
    subject: input.subject,
    html: input.html,
  }

  try {
    const row = await fulfilService.createFulfilEmailOutboxes({
      request_id: requestKey,
      order_id: input.orderId,
      tracking_number: trackingKey,
      customer_email: input.to,
      payload_json: payload as unknown as Record<string, unknown>,
      status: "pending",
      attempts: 0,
      max_attempts: 5,
      next_attempt_at: nowDate,
      sent_at: null,
      last_error: null,
    })
    return { enqueued: true, outboxId: row.id }
  } catch (err) {
    const msg = errorMessage(err)
    if (/unique|duplicate/i.test(msg)) {
      return { enqueued: false }
    }
    throw err
  }
}

/**
 * Item 19 (R22): Processes pending `fulfil_email_outbox` rows with retries & backoff.
 * A failed send is retried and a successful send is never sent twice.
 * Also delivers queued `review_invite` outbox entries (T14 Item 13 / N11).
 */
export async function processShippedEmailOutbox(
  container: Pick<MedusaContainer, "resolve">,
  options?: {
    nowMs?: number
    stuckSendingThresholdMs?: number
    env?: Record<string, string | undefined>
    sendEmailImpl?: (data: ShipmentEmailData) => Promise<{ sent: boolean }>
  }
): Promise<{ processed: number; sent: number; failed: number; stuckFlagged: number }> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const pg = resolveOptionalPgConnection(container)
  const nowMs = options?.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const stuckThresholdMs =
    options?.stuckSendingThresholdMs ?? EMAIL_OUTBOX_STUCK_SENDING_THRESHOLD_MS

  // F26: Rows stuck in `sending` over 15 minutes are flagged for an operator, NOT resent automatically!
  const sendingRows = await fulfilService.listAllEmailOutbox({ status: "sending" })
  let stuckFlagged = 0
  for (const row of sendingRows) {
    const claimedAtVal =
      (row as { claimed_at?: Date | string | null; updated_at?: Date | string | null }).claimed_at ??
      (row as { updated_at?: Date | string | null }).updated_at
    const claimedMs = claimedAtVal ? new Date(claimedAtVal).getTime() : 0
    if (nowMs - claimedMs < stuckThresholdMs) continue

    const reason =
      "Email outbox row stuck in 'sending' over 15 minutes; delivery outcome unknown. Operator must verify before manual resend."
    await fulfilService.updateFulfilEmailOutboxes({
      id: row.id,
      status: "needs_attention",
      last_error: reason,
    })
    await recordAuditLog(fulfilService, {
      orderId: row.order_id,
      requestId: row.request_id,
      action: "email_outbox_stuck_sending",
      actor: "outbox_worker",
      fromState: "sending",
      toState: "needs_attention",
      reason,
      metadata: { outbox_id: row.id, tracking_number: row.tracking_number },
    })
    stuckFlagged += 1
  }

  const pendingRows = await fulfilService.listAllEmailOutbox({ status: "pending" })
  let processed = 0
  let sent = 0
  let failed = 0

  for (const row of pendingRows) {
    if (row.next_attempt_at && new Date(row.next_attempt_at).getTime() > nowMs) {
      continue
    }
    const claimToken = `mclm_${randomBytes(10).toString("hex")}`
    const claimed = await fulfilService.claimEmailOutboxRow(row.id, nowDate, pg, claimToken)
    if (!claimed) continue

    processed += 1
    const rawPayload = row.payload_json as Record<string, unknown>
    try {
      if (rawPayload && rawPayload.kind === REVIEW_INVITE_REQUEST_KIND) {
        const result = await processOneReviewInviteRequest(
          container,
          rawPayload as unknown as ReviewInviteRequestPayload,
          nowMs
        )
        if (result.action === "sent") {
          await fulfilService.updateFulfilEmailOutboxes({
            id: row.id,
            status: "sent",
            attempts: Number(row.attempts || 0) + 1,
            sent_at: nowDate,
            last_error: null,
          })
          sent += 1
        } else {
          await fulfilService.updateFulfilEmailOutboxes({
            id: row.id,
            status: "dropped",
            attempts: Number(row.attempts || 0) + 1,
            last_error: null,
          })
        }
        continue
      }

      if (rawPayload && rawPayload.kind === "review_invite") {
        const invitePayload = rawPayload as unknown as ReviewInviteOutboxPayload
        const notificationService = container.resolve(Modules.NOTIFICATION) as {
          createNotifications: (input: {
            to: string
            channel: string
            template: string
            data: Record<string, unknown>
          }) => Promise<unknown>
        }
        await notificationService.createNotifications({
          to: invitePayload.to,
          channel: "email",
          template: "review-invite",
          data: {
            order_number: `${invitePayload.order_number}-review-link`,
            subject: invitePayload.subject,
            html: invitePayload.html,
          },
        })
        await fulfilService.updateFulfilEmailOutboxes({
          id: row.id,
          status: "sent",
          attempts: Number(row.attempts || 0) + 1,
          sent_at: nowDate,
          last_error: null,
        })
        sent += 1
        continue
      }

      const payload = rawPayload as unknown as ShipmentEmailData
      const res = options?.sendEmailImpl
        ? await options.sendEmailImpl(payload)
        : await sendShipmentEmail(container, payload)

      if (!res.sent) {
        throw new Error("Notification provider reported email not sent.")
      }

      await fulfilService.updateFulfilEmailOutboxes({
        id: row.id,
        status: "sent",
        attempts: Number(row.attempts || 0) + 1,
        sent_at: nowDate,
        last_error: null,
      })
      await fulfilService.updateFulfilRequests({
        id: row.request_id,
        shipped_email_sent_at: nowDate,
      })
      sent += 1
    } catch (err) {
      const nextAttempts = Number(row.attempts || 0) + 1
      const maxAttempts = Number(row.max_attempts || 5)
      const backoffMs = Math.min(60 * 60 * 1000, 60_000 * Math.pow(2, nextAttempts - 1))
      await fulfilService.updateFulfilEmailOutboxes({
        id: row.id,
        status: nextAttempts >= maxAttempts ? "failed" : "pending",
        attempts: nextAttempts,
        next_attempt_at: new Date(nowMs + backoffMs),
        last_error: errorMessage(err),
      })
      failed += 1
    }
  }

  return { processed, sent, failed, stuckFlagged }
}

/**
 * Compatibility helper used by manual tracking import & tests: enqueues into outbox and attempts immediate delivery.
 */
export async function sendShippedEmailForRequest(
  container: Pick<MedusaContainer, "resolve">,
  requestId: string,
  options?: {
    env?: Record<string, string | undefined>
    nowMs?: number
    sendEmailImpl?: (data: ShipmentEmailData) => Promise<{ sent: boolean }>
  }
): Promise<boolean> {
  await enqueueShippedEmailOutbox(container, requestId, options)
  const res = await processShippedEmailOutbox(container, options)
  return res.sent > 0
}

/**
 * Item 17 (R19, R20), Item 19 (R22), Item 20 (R42):
 * Polls `submitted`, `in_production`, AND `shipped` requests (up to 45 days after shipped/submitted).
 * Rejects & logs disallowed state transitions.
 * Counts consecutive polling errors per supplier and sets `supplier_unreachable = true` at 3 failures.
 */
export async function syncOpenFulfilmentRequests(
  container: Pick<MedusaContainer, "resolve">,
  options?: {
    nowMs?: number
    env?: Record<string, string | undefined>
    adapterOverrides?: Record<string, FulfilAdapter>
    sendEmailImpl?: (data: ShipmentEmailData) => Promise<{ sent: boolean }>
  }
): Promise<{
  polled: number
  updated: number
  shippedEmailsSent: number
  errors: number
  rejectedTransitions: number
}> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const nowMs = options?.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const env = options?.env ?? process.env

  const [allRequests, suppliers] = await Promise.all([
    fulfilService.listAllRequests({}),
    podService.listAllPodSuppliers(),
  ])
  const supplierByCode = new Map(suppliers.map((s) => [s.code, s]))

  // Item 17 (R19): Poll submitted, in_production, AND shipped until delivered or 45 days!
  const openRequests = allRequests.filter((r) => {
    if (!r.supplier_reference) return false
    if (!["submitted", "in_production", "shipped"].includes(r.status)) return false
    const anchorMs = r.shipped_at
      ? new Date(r.shipped_at).getTime()
      : r.submitted_at
        ? new Date(r.submitted_at).getTime()
        : nowMs
    if (Number.isFinite(anchorMs) && nowMs - anchorMs > MAX_SHIPPED_POLL_AGE_MS) {
      return false
    }
    return true
  })

  let polled = 0
  let updated = 0
  let errors = 0
  let rejectedTransitions = 0
  const touchedOrders = new Set<string>()
  const supplierFailureCounts = new Map<string, number>(
    suppliers.map((s) => [s.code, Number(s.consecutive_poll_failures || 0)])
  )

  for (const req of openRequests) {
    const sup = supplierByCode.get(req.supplier_code)
    let resolved
    try {
      resolved = resolveSupplierRuntimeAdapter(
        sup?.adapter_key || req.adapter_key,
        env,
        {
          mode: sup?.mode || (req.mode as SupplierMode) || "dry-run",
          adapterOverrides: options?.adapterOverrides,
        }
      )
    } catch (err) {
      errors += 1
      if (sup) {
        const nextCount = (supplierFailureCounts.get(sup.code) || 0) + 1
        supplierFailureCounts.set(sup.code, nextCount)
        await podService.updatePodSuppliers({
          id: sup.id,
          consecutive_poll_failures: nextCount,
          supplier_unreachable: nextCount >= SUPPLIER_UNREACHABLE_THRESHOLD,
          last_poll_error: errorMessage(err),
          last_poll_error_at: nowDate,
        })
      }
      continue
    }

    polled += 1
    const pg = resolveOptionalPgConnection(container)
    let statusRes
    try {
      const orderStates = await fulfilService.listFulfilOrderStates(
        { order_id: req.order_id },
        { take: 1 }
      )
      statusRes = await withHardTimeout(
        resolved.adapter.status(req.supplier_reference!, {
          order_id: req.order_id,
          order_number: orderStates[0]?.order_number ?? null,
          idempotency_key: req.idempotency_key,
          supplier_code: req.supplier_code,
          submitted_at: req.submitted_at,
          current_status: req.status as FulfilRequestStatus,
          tracking_carrier: req.tracking_carrier,
          tracking_number: req.tracking_number,
          tracking_url: req.tracking_url,
          nowMs,
          env,
        }),
        ADAPTER_CALL_TIMEOUT_MS,
        `${resolved.effectiveKey}.status`
      )

      // Successful poll resets supplier consecutive failure counter (Item 20)
      if (sup && (supplierFailureCounts.get(sup.code) || 0) > 0) {
        supplierFailureCounts.set(sup.code, 0)
        await podService.updatePodSuppliers({
          id: sup.id,
          consecutive_poll_failures: 0,
          supplier_unreachable: false,
          last_poll_error: null,
        })
      }
    } catch (err) {
      // Item 20 (R42): Never swallow polling errors! Count consecutive failures per supplier.
      errors += 1
      const errMsg = errorMessage(err)
      if (sup) {
        const nextCount = (supplierFailureCounts.get(sup.code) || 0) + 1
        supplierFailureCounts.set(sup.code, nextCount)
        const unreachable = nextCount >= SUPPLIER_UNREACHABLE_THRESHOLD
        await podService.updatePodSuppliers({
          id: sup.id,
          consecutive_poll_failures: nextCount,
          supplier_unreachable: unreachable,
          last_poll_error: errMsg,
          last_poll_error_at: nowDate,
        })
        if (unreachable) {
          await recordAuditLog(fulfilService, {
            orderId: req.order_id,
            requestId: req.id,
            action: "supplier_unreachable",
            actor: "poll_job",
            fromState: req.status,
            toState: req.status,
            reason: `Supplier "${sup.code}" unreachable after ${nextCount} consecutive poll failures: ${errMsg}`,
          })
        }
      }
      continue
    }

    const fromStatus = req.status as FulfilRequestStatus
    const nextStatus = statusRes.status

    // Item 17 (R20): Enforce state transition table — reject and log invalid transitions!
    if (nextStatus !== fromStatus && !canTransitionRequest(fromStatus, nextStatus)) {
      rejectedTransitions += 1
      await recordAuditLog(fulfilService, {
        orderId: req.order_id,
        requestId: req.id,
        action: "rejected_transition",
        actor: "poll_job",
        fromState: fromStatus,
        toState: nextStatus,
        reason: `Supplier poll returned disallowed transition ${fromStatus} -> ${nextStatus}`,
        supplierReference: req.supplier_reference,
        generation: Number(req.generation || 1),
      })
      await fulfilService.updateFulfilRequests({ id: req.id, last_polled_at: nowDate })
      continue
    }

    const nextShipmentsJson =
      Array.isArray(statusRes.shipments) && statusRes.shipments.length > 0
        ? statusRes.shipments
        : null
    const existingShipmentsSerialized = JSON.stringify(
      Array.isArray((req as { shipments_json?: unknown }).shipments_json)
        ? (req as { shipments_json?: unknown }).shipments_json
        : null
    )
    const nextShipmentsSerialized = JSON.stringify(nextShipmentsJson)

    const changed =
      nextStatus !== fromStatus ||
      (statusRes.tracking_number && statusRes.tracking_number !== req.tracking_number) ||
      (statusRes.tracking_carrier && statusRes.tracking_carrier !== req.tracking_carrier) ||
      (nextShipmentsJson !== null && nextShipmentsSerialized !== existingShipmentsSerialized)

    if (changed) {
      await transitionRequestStatus(
        fulfilService,
        req,
        nextStatus,
        {
          tracking_carrier: statusRes.tracking_carrier ?? req.tracking_carrier,
          tracking_number: statusRes.tracking_number ?? req.tracking_number,
          tracking_url: statusRes.tracking_url ?? req.tracking_url,
          ...(nextShipmentsJson ? { shipments_json: nextShipmentsJson } : {}),
          shipped_at: statusRes.shipped_at ? new Date(statusRes.shipped_at) : req.shipped_at,
          delivered_at: statusRes.delivered_at ? new Date(statusRes.delivered_at) : req.delivered_at,
          last_polled_at: nowDate,
        },
        {
          actor: "poll_job",
          action: "state_change",
          reason: `Supplier poll reported ${nextStatus}`,
        },
        { pg, now: nowDate }
      )
      updated += 1
      touchedOrders.add(req.order_id)
    } else {
      await fulfilService.updateFulfilRequests({ id: req.id, last_polled_at: nowDate })
    }

    // Enqueue shipped email via outbox whenever tracking is present and status is shipped/delivered
    if (
      (nextStatus === "shipped" || nextStatus === "delivered") &&
      (statusRes.tracking_number || req.tracking_number) &&
      !req.shipped_email_sent_at
    ) {
      await enqueueShippedEmailOutbox(container, req.id, { env, nowMs })
    }

    // Issue signed post-delivery review links when a request reaches delivered
    if (nextStatus === "delivered" && fromStatus !== "delivered") {
      try {
        const [orderStates, reqLines] = await Promise.all([
          fulfilService.listFulfilOrderStates({ order_id: req.order_id }, { take: 1 }),
          fulfilService.listAllOrderLines({ request_id: req.id }),
        ])
        const orderState = orderStates[0]
        const activeLines = reqLines.filter((l) => !l.cancelled && l.variant_id)
        if (orderState?.customer_email && activeLines.length > 0) {
          const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
          const variantIds = [...new Set(activeLines.map((l) => l.variant_id!).filter(Boolean))]
          const variants = await graphAllPaged<{
            id: string
            product?: { id?: string; handle?: string; title?: string } | null
          }>(query, "product_variant", ["id", "product.id", "product.handle", "product.title"], {
            id: variantIds,
          })
          const byVariant = new Map(variants.map((v) => [v.id, v.product]))
          const inviteLines = activeLines
            .map((line) => {
              const prod = line.variant_id ? byVariant.get(line.variant_id) : null
              if (!prod?.id || !prod?.handle) return null
              return {
                order_line_id: line.order_line_item_id,
                product_id: prod.id,
                product_handle: prod.handle,
                product_title: line.product_title || prod.title || prod.handle,
              }
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)

          if (inviteLines.length > 0) {
            await issueReviewInvitesForDeliveredOrder(container, {
              orderId: req.order_id,
              orderNumber: orderState.order_number || req.order_id,
              customerEmail: orderState.customer_email,
              lines: inviteLines,
              isDryRun: Boolean(req.is_dry_run),
            })
          }
        }
      } catch {
        // Review invite issuance must never block fulfilment status polling
      }
    }
  }

  for (const orderId of touchedOrders) {
    await recomputeFulfilOrderStatus(container, orderId, "poll_job")
  }

  const outboxRes = await processShippedEmailOutbox(container, {
    nowMs,
    env,
    sendEmailImpl: options?.sendEmailImpl,
  })

  return {
    polled,
    updated,
    shippedEmailsSent: outboxRes.sent,
    errors,
    rejectedTransitions,
  }
}

export async function recomputeFulfilOrderStatus(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string,
  actor = "system"
): Promise<FulfilOrderStatus> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const [states, lines, requests] = await Promise.all([
    fulfilService.listFulfilOrderStates({ order_id: orderId }, { take: 1 }),
    fulfilService.listAllOrderLines({ order_id: orderId }),
    fulfilService.listAllRequests({ order_id: orderId }),
  ])
  const state = states[0]
  if (!state) return "new"
  const activeAlertReasons = extractUnapprovedPaymentAlertReasons(state)
  const derived = deriveOrderStatus(lines, requests, state.status, false)
  const hasActiveAlert = activeAlertReasons.length > 0 && state.status !== "cancelled"
  const nextStatus: FulfilOrderStatus = hasActiveAlert ? "needs_attention" : derived.status
  const nextReason = hasActiveAlert
    ? state.attention_reason || activeAlertReasons[0]
    : derived.attentionReason
  await fulfilService.updateFulfilOrderStates({
    id: state.id,
    status: nextStatus,
    attention_reason: nextReason,
    last_synced_at: new Date(),
  })
  if (nextStatus !== state.status) {
    await recordAuditLog(fulfilService, {
      orderId,
      action: "state_change",
      actor,
      fromState: state.status,
      toState: nextStatus,
      reason: nextReason || "Order status recomputed",
    })
  }
  return nextStatus
}
