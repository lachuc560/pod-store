import { createHash, timingSafeEqual } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { processClaimedWebhookEvent } from "../../api/webhooks/webhook-claim"
import { FULFIL_MODULE } from "./index"
import type FulfilModuleService from "./service"
import { mapMerchizeStatusCode } from "./adapters/merchize-map"
import type { FulfilRequestStatus, FulfilShipment } from "./adapters/types"
import { canTransitionRequest } from "./state-machine"
import {
  enqueueShippedEmailOutbox,
  processShippedEmailOutbox,
  recomputeFulfilOrderStatus,
  recordAuditLog,
  transitionRequestStatus,
} from "./workflow"

export interface MerchizeWebhookPayload {
  event_type: string
  event_id: string
  event_time: string | null
  payload_hash: string
  resource: Record<string, unknown>
}

export interface MerchizeWebhookOutcome {
  status: number
  body: Record<string, unknown>
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

/**
 * Constant-time verification of Merchize's `merchize-webhook-key` header.
 * Fails closed when either the configured secret or the incoming header is missing.
 */
export function verifyMerchizeWebhookKey(
  providedKey: string | undefined,
  expectedKey: string | undefined
): boolean {
  const provided = asNonEmptyString(providedKey)
  const expected = asNonEmptyString(expectedKey)
  if (!provided || !expected) return false

  const a = createHash("sha256").update(provided, "utf8").digest()
  const b = createHash("sha256").update(expected, "utf8").digest()
  return timingSafeEqual(a, b)
}

export function parseMerchizeWebhookPayload(
  rawBody: Buffer | string
): { ok: true; data: MerchizeWebhookPayload } | { ok: false; error: string } {
  const rawBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8")
  const payloadHash = createHash("sha256").update(rawBuf).digest("hex")

  let parsed: unknown
  try {
    parsed = JSON.parse(rawBuf.toString("utf8"))
  } catch {
    return { ok: false, error: "Invalid JSON webhook payload." }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Webhook payload must be a JSON object." }
  }

  const obj = parsed as Record<string, unknown>
  const eventType = asNonEmptyString(obj.event_type)
  if (!eventType) {
    return { ok: false, error: "Merchize webhook event is missing event_type." }
  }

  const resource =
    obj.resource && typeof obj.resource === "object" && !Array.isArray(obj.resource)
      ? (obj.resource as Record<string, unknown>)
      : {}

  // Merchize omits `event_id` on some webhook examples (e.g. ORDER.CHANGED.STATUS);
  // fall back to deterministic payload hash so replays remain idempotent.
  const eventId = asNonEmptyString(obj.event_id) || `${eventType}:${payloadHash.slice(0, 24)}`
  const eventTime = asNonEmptyString(obj.event_time)

  return {
    ok: true,
    data: {
      event_type: eventType,
      event_id: eventId,
      event_time: eventTime,
      payload_hash: payloadHash,
      resource,
    },
  }
}

async function locateMerchizeRequest(
  fulfilService: FulfilModuleService,
  resource: Record<string, unknown>
) {
  const orderCode = asNonEmptyString(resource.order_code) || asNonEmptyString(resource.code)
  const identifier = asNonEmptyString(resource.identifier)
  const externalNumber = asNonEmptyString(resource.external_number)

  if (orderCode) {
    const byCode = await fulfilService.listFulfilRequests(
      { supplier_code: "merchize", supplier_reference: orderCode },
      { take: 1 }
    )
    if (byCode[0]) return byCode[0]
  }

  if (identifier) {
    const byIdem = await fulfilService.listFulfilRequests(
      { supplier_code: "merchize", idempotency_key: identifier },
      { take: 1 }
    )
    if (byIdem[0]) return byIdem[0]
  }

  if (externalNumber) {
    const states = await fulfilService.listFulfilOrderStates(
      { order_number: externalNumber },
      { take: 1 }
    )
    if (states[0]) {
      const byOrder = await fulfilService.listAllRequests({
        order_id: states[0].order_id,
        supplier_code: "merchize",
      })
      if (byOrder.length === 1) return byOrder[0]
    }
  }

  return null
}

function mergeShipmentsList(
  existingRaw: unknown,
  incoming: FulfilShipment
): FulfilShipment[] {
  const list: FulfilShipment[] = Array.isArray(existingRaw)
    ? existingRaw
        .filter((x): x is FulfilShipment => Boolean(x && typeof x === "object"))
        .map((x) => ({ ...x }))
    : []
  const idx = list.findIndex((s) => s.tracking_number === incoming.tracking_number)
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...incoming }
  } else {
    list.push(incoming)
  }
  return list
}

export async function applyMerchizeWebhookEvent(
  container: Pick<MedusaContainer, "resolve">,
  payload: MerchizeWebhookPayload,
  options?: {
    env?: Record<string, string | undefined>
    nowMs?: number
    sendEmailImpl?: NonNullable<Parameters<typeof processShippedEmailOutbox>[1]>["sendEmailImpl"]
  }
): Promise<Record<string, unknown>> {
  const fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  const nowMs = options?.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const resource = payload.resource
  const orderCode = asNonEmptyString(resource.order_code) || asNonEmptyString(resource.code)

  const req = await locateMerchizeRequest(fulfilService, resource)
  if (!req) {
    return { matched: false, ignored: true }
  }

  const fromStatus = req.status as FulfilRequestStatus
  const extraUpdates: Record<string, unknown> = { last_polled_at: nowDate }
  if (orderCode && orderCode !== req.supplier_reference) {
    extraUpdates.supplier_reference = orderCode
  }

  const eventType = payload.event_type.toUpperCase()

  if (eventType === "ORDER.CHANGED.TRACKING" || eventType === "ORDER.CHANGED.SHIPMENT") {
    const trackingNumber = asNonEmptyString(resource.tracking_number)
    const carrier =
      asNonEmptyString(resource.tracking_company) ||
      asNonEmptyString(resource.carrier) ||
      asNonEmptyString(resource.service)
    const trackingUrl = asNonEmptyString(resource.tracking_url)
    const targetStatus: FulfilRequestStatus =
      mapMerchizeStatusCode(resource.status || resource.order_status) === "delivered"
        ? "delivered"
        : "shipped"

    if (trackingNumber) {
      const shipment: FulfilShipment = {
        carrier,
        tracking_number: trackingNumber,
        tracking_url: trackingUrl,
        status: targetStatus,
        shipped_at: targetStatus === "shipped" ? nowDate.toISOString() : null,
        delivered_at: targetStatus === "delivered" ? nowDate.toISOString() : null,
      }
      const mergedShipments = mergeShipmentsList(
        (req as { shipments_json?: unknown }).shipments_json,
        shipment
      )
      extraUpdates.shipments_json = mergedShipments
      extraUpdates.tracking_number = req.tracking_number || trackingNumber
      extraUpdates.tracking_carrier = req.tracking_carrier || carrier
      extraUpdates.tracking_url = req.tracking_url || trackingUrl
      if (targetStatus === "shipped" && !req.shipped_at) {
        extraUpdates.shipped_at = nowDate
      }
      if (targetStatus === "delivered" && !req.delivered_at) {
        extraUpdates.delivered_at = nowDate
      }
    }

    if (targetStatus !== fromStatus) {
      if (!canTransitionRequest(fromStatus, targetStatus)) {
        await recordAuditLog(fulfilService, {
          orderId: req.order_id,
          requestId: req.id,
          action: "rejected_transition",
          actor: "merchize_webhook",
          fromState: fromStatus,
          toState: targetStatus,
          reason: `Merchize ${eventType} reported disallowed transition ${fromStatus} -> ${targetStatus}`,
          supplierReference: orderCode || req.supplier_reference,
          generation: Number(req.generation || 1),
        })
        await fulfilService.updateFulfilRequests({ id: req.id, ...extraUpdates })
      } else {
        await transitionRequestStatus(
          fulfilService,
          req,
          targetStatus,
          extraUpdates,
          {
            actor: "merchize_webhook",
            action: "webhook_tracking",
            reason: `Merchize ${eventType}${trackingNumber ? ` (${trackingNumber})` : ""}`,
          },
          { now: nowDate }
        )
      }
    } else {
      await fulfilService.updateFulfilRequests({ id: req.id, ...extraUpdates })
      await recordAuditLog(fulfilService, {
        orderId: req.order_id,
        requestId: req.id,
        action: "webhook_tracking",
        actor: "merchize_webhook",
        fromState: fromStatus,
        toState: fromStatus,
        reason: `Merchize ${eventType} updated tracking${trackingNumber ? ` (${trackingNumber})` : ""}`,
        supplierReference: orderCode || req.supplier_reference,
        generation: Number(req.generation || 1),
      })
    }

    let emailSent = false
    if (trackingNumber && !req.shipped_email_sent_at) {
      await enqueueShippedEmailOutbox(container, req.id, {
        env: options?.env,
        nowMs,
      })
      const outboxRes = await processShippedEmailOutbox(container, {
        nowMs,
        env: options?.env,
        sendEmailImpl: options?.sendEmailImpl,
      })
      emailSent = outboxRes.sent > 0
    }

    await recomputeFulfilOrderStatus(container, req.order_id, "merchize_webhook")
    return {
      matched: true,
      request_id: req.id,
      status: targetStatus,
      tracking_number: trackingNumber,
      shipped_email_sent: emailSent,
    }
  }

  if (
    eventType === "ORDER.CHANGED.STATUS" ||
    eventType === "ORDER.CHANGED.PROGRESS" ||
    eventType === "ORDER.CHANGED.PROGRESS_STATUS"
  ) {
    const rawStatus = resource.order_status ?? resource.status ?? resource.progress_status
    const nextStatus = mapMerchizeStatusCode(rawStatus)

    if (nextStatus !== fromStatus) {
      if (!canTransitionRequest(fromStatus, nextStatus)) {
        await recordAuditLog(fulfilService, {
          orderId: req.order_id,
          requestId: req.id,
          action: "rejected_transition",
          actor: "merchize_webhook",
          fromState: fromStatus,
          toState: nextStatus,
          reason: `Merchize ${eventType} reported disallowed transition ${fromStatus} -> ${nextStatus}`,
          supplierReference: orderCode || req.supplier_reference,
          generation: Number(req.generation || 1),
        })
        await fulfilService.updateFulfilRequests({ id: req.id, ...extraUpdates })
        return {
          matched: true,
          request_id: req.id,
          status: fromStatus,
          rejected_transition: true,
        }
      }
      if (nextStatus === "delivered" && !req.delivered_at) {
        extraUpdates.delivered_at = nowDate
      }
      if (nextStatus === "shipped" && !req.shipped_at) {
        extraUpdates.shipped_at = nowDate
      }
      await transitionRequestStatus(
        fulfilService,
        req,
        nextStatus,
        extraUpdates,
        {
          actor: "merchize_webhook",
          action: "webhook_status",
          reason: `Merchize ${eventType} reported ${String(rawStatus || nextStatus)}`,
        },
        { now: nowDate }
      )
      await recomputeFulfilOrderStatus(container, req.order_id, "merchize_webhook")
    } else if (Object.keys(extraUpdates).length > 1) {
      await fulfilService.updateFulfilRequests({ id: req.id, ...extraUpdates })
    }

    return {
      matched: true,
      request_id: req.id,
      status: canTransitionRequest(fromStatus, nextStatus) ? nextStatus : fromStatus,
    }
  }

  if (
    eventType === "ORDER.INVALID.ADDRESS" ||
    eventType === "ORDER.IMPORTER.ERROR" ||
    eventType === "ORDER.ISSUE.UPDATED"
  ) {
    const detail =
      asNonEmptyString(resource.error) ||
      asNonEmptyString(resource.message) ||
      (Array.isArray(resource.category) ? resource.category.join(", ") : null) ||
      eventType
    const reason = `Merchize ${eventType}: ${detail}`

    const states = await fulfilService.listFulfilOrderStates(
      { order_id: req.order_id },
      { take: 1 }
    )
    const state = states[0]
    if (state) {
      await fulfilService.updateFulfilOrderStates({
        id: state.id,
        status: "needs_attention",
        attention_reason: reason,
        last_synced_at: nowDate,
      })
    }
    await recordAuditLog(fulfilService, {
      orderId: req.order_id,
      requestId: req.id,
      action: "merchize_issue",
      actor: "merchize_webhook",
      fromState: state?.status ?? req.status,
      toState: "needs_attention",
      reason,
      supplierReference: orderCode || req.supplier_reference,
      generation: Number(req.generation || 1),
    })

    return {
      matched: true,
      request_id: req.id,
      needs_attention: true,
      reason,
    }
  }

  // Informational events (ORDER.CREATED, ORDER.PAYMENT.*, etc.): record audit trail cleanly
  await recordAuditLog(fulfilService, {
    orderId: req.order_id,
    requestId: req.id,
    action: "merchize_webhook",
    actor: "merchize_webhook",
    fromState: req.status,
    toState: req.status,
    reason: `Merchize ${eventType}`,
    supplierReference: orderCode || req.supplier_reference,
    generation: Number(req.generation || 1),
  })
  return { matched: true, request_id: req.id, status: req.status }
}

export async function processMerchizeWebhook(
  container: Pick<MedusaContainer, "resolve">,
  params: {
    rawBody: Buffer | string
    webhookKeyHeader: string | undefined
    expectedKey: string | undefined
    env?: Record<string, string | undefined>
    nowMs?: number
    sendEmailImpl?: NonNullable<Parameters<typeof processShippedEmailOutbox>[1]>["sendEmailImpl"]
    claimOptions?: { nowMs?: number; staleMs?: number }
  }
): Promise<MerchizeWebhookOutcome> {
  if (!verifyMerchizeWebhookKey(params.webhookKeyHeader, params.expectedKey)) {
    return {
      status: 401,
      body: { received: false, error: "Invalid Merchize webhook key." },
    }
  }

  const parsed = parseMerchizeWebhookPayload(params.rawBody)
  if (!parsed.ok) {
    return {
      status: 400,
      body: { received: false, error: parsed.error },
    }
  }

  return processClaimedWebhookEvent(
    container,
    {
      provider: "merchize",
      eventId: parsed.data.event_id,
      eventType: parsed.data.event_type,
      payloadHash: parsed.data.payload_hash,
    },
    () =>
      applyMerchizeWebhookEvent(container, parsed.data, {
        env: params.env,
        nowMs: params.nowMs,
        sendEmailImpl: params.sendEmailImpl,
      }),
    params.claimOptions
  )
}
