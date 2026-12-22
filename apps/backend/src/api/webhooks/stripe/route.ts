import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { createHash } from "node:crypto"
import { recordPaymentAlert, type PaymentAlertInput } from "../../../lib/payment-alerts"
import { verifyStripeWebhookSignature } from "../../../lib/webhook-verify"
import { runOrderFulfilment, type RunFulfilmentOptions } from "../../../modules/fulfil/workflow"
import {
  enqueueFulfilmentForOrder,
  forwardToMedusaPayments,
  processClaimedWebhookEvent,
} from "../webhook-claim"

export interface StripeWebhookOutcome {
  status: number
  body: Record<string, unknown>
}

export async function processStripeWebhook(
  container: Pick<MedusaContainer, "resolve">,
  params: {
    rawBody: Buffer | string
    signatureHeader: string | undefined
    secret: string | undefined
    nowSeconds?: number
    fulfilOptions?: RunFulfilmentOptions
    onFulfilOrder?: (orderId: string) => Promise<void>
    onPaymentAlert?: (alert: Omit<PaymentAlertInput, "provider">) => Promise<Record<string, unknown>>
    forward?: () => Promise<void>
    claimOptions?: { nowMs?: number; staleMs?: number }
  }
): Promise<StripeWebhookOutcome> {
  const verified = verifyStripeWebhookSignature({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    secret: params.secret,
    nowSeconds: params.nowSeconds,
  })
  if (!verified.valid) {
    return {
      status: 400,
      body: { received: false, error: "Invalid Stripe webhook signature." },
    }
  }

  let event: { id?: string; type?: string; data?: Record<string, unknown> }
  try {
    const rawStr = Buffer.isBuffer(params.rawBody)
      ? params.rawBody.toString("utf8")
      : params.rawBody
    event = JSON.parse(rawStr) as { id?: string; type?: string; data?: Record<string, unknown> }
  } catch {
    return {
      status: 400,
      body: { received: false, error: "Invalid JSON webhook payload." },
    }
  }

  const eventId = typeof event.id === "string" ? event.id.trim() : ""
  const eventType = typeof event.type === "string" ? event.type.trim() : ""
  if (!eventId || !eventType) {
    return {
      status: 400,
      body: { received: false, error: "Webhook event is missing id or type." },
    }
  }

  const payloadHash = createHash("sha256")
    .update(Buffer.isBuffer(params.rawBody) ? params.rawBody : Buffer.from(params.rawBody, "utf8"))
    .digest("hex")

  // The event is recorded as processed only after handling succeeds (see webhook-claim.ts).
  return processClaimedWebhookEvent(
    container,
    { provider: "stripe", eventId, eventType, payloadHash },
    async () => {
      if (
        params.forward &&
        (eventType === "payment_intent.amount_capturable_updated" ||
          eventType === "payment_intent.succeeded")
      ) {
        await params.forward()
      }

      const obj =
        event.data && typeof event.data === "object" && event.data.object && typeof event.data.object === "object"
          ? (event.data.object as Record<string, unknown>)
          : null
      const meta =
        obj?.metadata && typeof obj.metadata === "object"
          ? (obj.metadata as Record<string, unknown>)
          : null
      const orderId =
        typeof meta?.order_id === "string" && meta.order_id.trim()
          ? meta.order_id.trim()
          : null

      // Enqueue idempotent fulfilment onto the worker bus so print rendering never blocks webhooks
      let fulfilmentTriggered = false
      if (
        (eventType === "payment_intent.succeeded" || eventType === "charge.succeeded") &&
        orderId
      ) {
        if (params.onFulfilOrder) {
          await params.onFulfilOrder(orderId)
        } else if (params.fulfilOptions) {
          await runOrderFulfilment(container, orderId, params.fulfilOptions)
        } else {
          await enqueueFulfilmentForOrder(container, orderId)
        }
        fulfilmentTriggered = true
      }

      const alertKind =
        eventType === "charge.dispute.created" || eventType === "charge.dispute.updated"
          ? "dispute"
          : eventType === "charge.refunded"
            ? "refund"
            : eventType === "payment_intent.canceled"
              ? "payment_canceled"
              : null

      let alertRecorded = false
      if (alertKind) {
        const paymentRef =
          typeof obj?.payment_intent === "string"
            ? obj.payment_intent
            : typeof obj?.charge === "string"
              ? obj.charge
              : typeof obj?.id === "string"
                ? obj.id
                : null
        const reasonText =
          typeof obj?.reason === "string" && obj.reason.trim()
            ? obj.reason.trim()
            : typeof obj?.cancellation_reason === "string" && obj.cancellation_reason.trim()
              ? obj.cancellation_reason.trim()
              : eventType
        const alertPayload: Omit<PaymentAlertInput, "provider"> = {
          kind: alertKind,
          eventId,
          eventType,
          orderId,
          paymentRef,
          reason: `Stripe ${eventType}: ${reasonText}`,
          // The shop sells in USD only, so Stripe's smallest unit is always the cent.
          ...(alertKind === "refund" && typeof obj?.amount_refunded === "number"
            ? { refundedTotal: obj.amount_refunded / 100 }
            : {}),
        }
        if (params.onPaymentAlert) {
          await params.onPaymentAlert(alertPayload)
          alertRecorded = true
        } else {
          const result = await recordPaymentAlert(container, { provider: "stripe", ...alertPayload })
          alertRecorded = !result.suppressed
        }
      }

      return {
        fulfilment_triggered: fulfilmentTriggered,
        ...(alertRecorded ? { alert_recorded: true } : {}),
      }
    },
    params.claimOptions
  )
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const rawBody =
    (req as MedusaRequest & { rawBody?: Buffer }).rawBody ??
    Buffer.from(JSON.stringify(req.body ?? {}), "utf8")
  const sig =
    typeof req.headers["stripe-signature"] === "string"
      ? req.headers["stripe-signature"]
      : undefined

  const outcome = await processStripeWebhook(req.scope, {
    rawBody,
    signatureHeader: sig,
    secret: process.env.STRIPE_WEBHOOK_SECRET,
    forward: () =>
      forwardToMedusaPayments(req.scope, "stripe_stripe", {
        data: req.body,
        rawData: rawBody,
        headers: { "stripe-signature": sig },
      }),
  })
  res.status(outcome.status).json(outcome.body)
}
