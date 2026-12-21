import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules, PaymentActions } from "@medusajs/framework/utils"
import { createHash } from "node:crypto"
import { recordPaymentAlert, type PaymentAlertInput } from "../../../lib/payment-alerts"
import { markPayPalSessionDenied } from "../../../lib/paypal-attempt"
import {
  type PayPalCertFetcher,
  type PayPalSignatureHeaders,
  verifyPayPalWebhookSignature,
} from "../../../lib/webhook-verify"
import { runOrderFulfilment, type RunFulfilmentOptions } from "../../../modules/fulfil/workflow"
import {
  enqueueFulfilmentForOrder,
  forwardToMedusaPayments,
  processClaimedWebhookEvent,
} from "../webhook-claim"

export interface PayPalWebhookOutcome {
  status: number
  body: Record<string, unknown>
}

export async function processPayPalWebhook(
  container: Pick<MedusaContainer, "resolve">,
  params: {
    rawBody: Buffer | string
    headers: PayPalSignatureHeaders
    webhookId: string | undefined
    publicKeyPem?: string
    certFetcher?: PayPalCertFetcher
    fulfilOptions?: RunFulfilmentOptions
    onFulfilOrder?: (orderId: string) => Promise<void>
    onPaymentAlert?: (alert: Omit<PaymentAlertInput, "provider">) => Promise<Record<string, unknown>>
    forward?: () => Promise<void>
    /** PayPal turned a pending payment down. */
    onDenied?: () => Promise<void>
    claimOptions?: { nowMs?: number; staleMs?: number }
  }
): Promise<PayPalWebhookOutcome> {
  const verified = await verifyPayPalWebhookSignature({
    rawBody: params.rawBody,
    headers: params.headers,
    webhookId: params.webhookId,
    publicKeyPem: params.publicKeyPem,
    certFetcher: params.certFetcher,
  })

  if (!verified.valid) {
    return {
      status: 400,
      body: { received: false, error: "Invalid PayPal webhook signature." },
    }
  }

  let event: { id?: string; event_type?: string; resource?: Record<string, unknown> }
  try {
    const rawStr = Buffer.isBuffer(params.rawBody)
      ? params.rawBody.toString("utf8")
      : params.rawBody
    event = JSON.parse(rawStr) as {
      id?: string
      event_type?: string
      resource?: Record<string, unknown>
    }
  } catch {
    return {
      status: 400,
      body: { received: false, error: "Invalid JSON webhook payload." },
    }
  }

  const eventId = typeof event.id === "string" ? event.id.trim() : ""
  const eventType = typeof event.event_type === "string" ? event.event_type.trim() : ""
  if (!eventId || !eventType) {
    return {
      status: 400,
      body: { received: false, error: "PayPal webhook event is missing id or event_type." },
    }
  }

  const payloadHash = createHash("sha256")
    .update(Buffer.isBuffer(params.rawBody) ? params.rawBody : Buffer.from(params.rawBody, "utf8"))
    .digest("hex")

  // The event is recorded as processed only after handling succeeds (see webhook-claim.ts).
  return processClaimedWebhookEvent(
    container,
    { provider: "paypal", eventId, eventType, payloadHash },
    async () => {
      if (params.forward && eventType === "PAYMENT.CAPTURE.COMPLETED") {
        await params.forward()
      }

      if (params.onDenied && eventType === "PAYMENT.CAPTURE.DENIED") {
        await params.onDenied()
      }

      const resource =
        event.resource && typeof event.resource === "object"
          ? (event.resource as Record<string, unknown>)
          : null
      const orderId =
        typeof resource?.custom_id === "string" && resource.custom_id.trim().startsWith("order_")
          ? resource.custom_id.trim()
          : typeof resource?.order_id === "string" && resource.order_id.trim()
            ? resource.order_id.trim()
            : null

      // Enqueue idempotent fulfilment onto the worker bus so print rendering never blocks webhooks
      let fulfilmentTriggered = false
      if (eventType === "PAYMENT.CAPTURE.COMPLETED" && orderId) {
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
        eventType === "CUSTOMER.DISPUTE.CREATED"
          ? "dispute"
          : eventType === "PAYMENT.CAPTURE.REFUNDED" || eventType === "PAYMENT.CAPTURE.REVERSED"
            ? "refund"
            : null

      let alertRecorded = false
      if (alertKind) {
        const paymentRef = typeof resource?.id === "string" ? resource.id.trim() : null
        const reasonText =
          typeof resource?.reason === "string" && resource.reason.trim()
            ? resource.reason.trim()
            : eventType
        const alertPayload: Omit<PaymentAlertInput, "provider"> = {
          kind: alertKind,
          eventId,
          eventType,
          orderId,
          paymentRef,
          reason: `PayPal ${eventType}: ${reasonText}`,
        }
        if (params.onPaymentAlert) {
          await params.onPaymentAlert(alertPayload)
        } else {
          await recordPaymentAlert(container, { provider: "paypal", ...alertPayload })
        }
        alertRecorded = true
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

  const headerStr = (name: string): string | undefined => {
    const val = req.headers[name]
    return typeof val === "string" ? val : undefined
  }

  const outcome = await processPayPalWebhook(req.scope, {
    rawBody,
    headers: {
      transmissionId: headerStr("paypal-transmission-id"),
      transmissionTime: headerStr("paypal-transmission-time"),
      transmissionSig: headerStr("paypal-transmission-sig"),
      certUrl: headerStr("paypal-cert-url"),
      authAlgo: headerStr("paypal-auth-algo"),
    },
    webhookId: process.env.PAYPAL_WEBHOOK_ID,
    onDenied: async () => {
      // Read back from PayPal by the provider, so the session id is PayPal's, not the payload's.
      const payments = req.scope.resolve(Modules.PAYMENT)
      const result = await payments.getWebhookActionAndData({
        provider: "paypal_paypal",
        payload: { data: req.body as Record<string, unknown>, rawData: rawBody, headers: {} },
      })
      const sessionId = result.action === PaymentActions.FAILED ? result.data?.session_id : null
      if (sessionId) await markPayPalSessionDenied(req.scope, sessionId)
    },
    forward: () =>
      forwardToMedusaPayments(req.scope, "paypal_paypal", {
        data: req.body,
        rawData: rawBody,
        headers: {},
      }),
  })
  res.status(outcome.status).json(outcome.body)
}
