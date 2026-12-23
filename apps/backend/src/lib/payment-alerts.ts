import type { MedusaContainer } from "@medusajs/framework/types"
import { FULFIL_MODULE } from "../modules/fulfil"
import type FulfilModuleService from "../modules/fulfil/service"
import type { FulfilOrderStatus, FulfilRequestStatus } from "../modules/fulfil/adapters/types"
import { ALLOWED_ORDER_TRANSITIONS } from "../modules/fulfil/state-machine"
import { recordAuditLog, transitionRequestStatus } from "../modules/fulfil/workflow"
import { getErrorReporter } from "./error-reporter"
import { createStructuredLogger } from "./logger"
import { resolvePgConnectionOptional } from "./upload-attachments"

export type PaymentAlertKind = "dispute" | "refund" | "payment_canceled"

export interface PaymentAlertInput {
  provider: "stripe" | "paypal"
  kind: PaymentAlertKind
  eventId: string
  eventType: string
  orderId?: string | null
  paymentRef?: string | null
  reason: string
  /** For a refund: everything refunded on this payment so far, in dollars, as the provider sees it. */
  refundedTotal?: number | null
}

export interface PaymentAlertOutcome {
  order_id: string | null
  held_requests: number
  flagged: boolean
  /** Our own refund coming back to us: nothing was raised. */
  suppressed?: boolean
}

const HOLDABLE_REQUEST_STATUSES = new Set<FulfilRequestStatus>(["pending", "scheduled"])

async function resolveOrderIdFromPaymentRef(
  container: Pick<MedusaContainer, "resolve">,
  paymentRef: string
): Promise<string | null> {
  const pg = resolvePgConnectionOptional(container)
  if (!pg) return null
  try {
    const res = await pg.raw(
      `select opc."order_id"
         from "payment" p
         join "order_payment_collection" opc
           on opc."payment_collection_id" = p."payment_collection_id" and opc."deleted_at" is null
        where p."deleted_at" is null
          and (p."data"->>'id' = ? or p."data"->>'capture_id' = ?)
        order by p."created_at" desc
        limit 1`,
      [paymentRef, paymentRef]
    )
    const row = res.rows?.[0] as { order_id?: unknown } | undefined
    return typeof row?.order_id === "string" && row.order_id.trim() ? row.order_id.trim() : null
  } catch {
    return null
  }
}

/**
 * True when our own refunds already cover what the provider reports. Medusa writes the refund row
 * before it calls the provider, so the row is there even when the webhook arrives first.
 */
async function isRefundOurs(
  container: Pick<MedusaContainer, "resolve">,
  paymentRef: string,
  refundedTotal: number
): Promise<boolean> {
  const pg = resolvePgConnectionOptional(container)
  if (!pg) return false
  const res = await pg.raw(
    `select coalesce(sum(r."amount"), 0) as total
       from "refund" r join "payment" p on p."id" = r."payment_id"
      where r."deleted_at" is null and p."deleted_at" is null
        and (p."data"->>'id' = ? or p."data"->>'capture_id' = ?)
        and (r."status" = 'succeeded'
          or (r."status" = 'pending' and r."updated_at" > now() - interval '15 minutes'))`,
    [paymentRef, paymentRef]
  )
  return Number(res.rows?.[0]?.total ?? 0) >= refundedTotal - 0.005
}

/**
 * Records a payment dispute, out-of-band refund, or authorization cancellation:
 * emits a structured alert, holds any unsent fulfilment requests, and flags the order
 * as `needs_attention` so operators see it immediately in Admin > Problems / Fulfilment.
 */
export async function recordPaymentAlert(
  container: Pick<MedusaContainer, "resolve">,
  params: PaymentAlertInput
): Promise<PaymentAlertOutcome> {
  if (
    params.kind === "refund" &&
    params.paymentRef &&
    typeof params.refundedTotal === "number" &&
    params.refundedTotal > 0 &&
    (await isRefundOurs(container, params.paymentRef, params.refundedTotal))
  ) {
    return { order_id: params.orderId?.trim() || null, held_requests: 0, flagged: false, suppressed: true }
  }

  let orderId = params.orderId?.trim() || null
  if (!orderId && params.paymentRef?.trim()) {
    orderId = await resolveOrderIdFromPaymentRef(container, params.paymentRef.trim())
  }

  getErrorReporter().captureMessage(
    `[${params.provider}] ${params.kind}: ${params.reason}`,
    "warn",
    {
      scope: "payment-alert",
      tags: {
        provider: params.provider,
        kind: params.kind,
        eventType: params.eventType,
        ...(orderId ? { orderId } : {}),
      },
      extra: {
        eventId: params.eventId,
        paymentRef: params.paymentRef ?? null,
      },
    }
  )

  if (!orderId) {
    // The error reporter is off by default, and nothing on screen can show an alert without an order.
    createStructuredLogger("payment-alert").error("Payment alert matched no order", {
      event: "payment_alert_unmatched",
      provider: params.provider,
      kind: params.kind,
      eventId: params.eventId,
      eventType: params.eventType,
      paymentRef: params.paymentRef ?? null,
    })
    return { order_id: null, held_requests: 0, flagged: false }
  }

  let fulfilService: FulfilModuleService
  try {
    fulfilService = container.resolve(FULFIL_MODULE) as FulfilModuleService
  } catch {
    return { order_id: orderId, held_requests: 0, flagged: false }
  }

  const requests = await fulfilService.listFulfilRequests({ order_id: orderId })
  let heldRequests = 0
  for (const req of requests) {
    const status = req.status as FulfilRequestStatus
    if (HOLDABLE_REQUEST_STATUSES.has(status)) {
      await transitionRequestStatus(
        fulfilService,
        {
          id: req.id,
          order_id: orderId,
          status,
          claim_token: req.claim_token ?? null,
          supplier_reference: req.supplier_reference ?? null,
          generation: req.generation ?? 1,
        },
        "held_for_review",
        { error_message: `[${params.kind}] ${params.reason}`.slice(0, 400) },
        {
          actor: `webhook:${params.provider}`,
          reason: `Payment alert (${params.provider}:${params.eventType})`,
        }
      )
      heldRequests += 1
    }
  }

  const states = await fulfilService.listFulfilOrderStates({ order_id: orderId })
  const state = states[0]
  let flagged = false
  if (state) {
    const currentStatus = (state.status || "new") as FulfilOrderStatus
    const attentionReason = `[${params.kind}] ${params.reason}`.slice(0, 400)
    const canFlag = ALLOWED_ORDER_TRANSITIONS[currentStatus]?.has("needs_attention") ?? false
    const existingReasons = Array.isArray(state.manual_review_reasons)
      ? state.manual_review_reasons.map((r) => String(r))
      : []
    if (!existingReasons.includes(attentionReason)) {
      existingReasons.push(attentionReason)
    }
    await fulfilService.updateFulfilOrderStates({
      id: state.id,
      attention_reason: attentionReason,
      manual_review: true,
      manual_review_reasons: existingReasons as unknown as Record<string, unknown>,
      review_approved_by: null,
      review_approved_at: null,
      ...(canFlag ? { status: "needs_attention" } : {}),
    })
    flagged = true
  }

  await recordAuditLog(fulfilService, {
    orderId,
    actor: `webhook:${params.provider}`,
    action: `payment_alert_${params.kind}`,
    reason: params.reason,
    metadata: {
      event_id: params.eventId,
      event_type: params.eventType,
      payment_ref: params.paymentRef ?? null,
      held_requests: heldRequests,
    },
  })

  return { order_id: orderId, held_requests: heldRequests, flagged }
}
