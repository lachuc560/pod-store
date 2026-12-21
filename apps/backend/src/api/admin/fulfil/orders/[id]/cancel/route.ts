import { errorMessage } from "../../../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sendOrderCancellationEmailOnce } from "../../../../../../lib/order-cancellation-email"
import { queryOrderByDisplayIdOrId } from "../../../../../../lib/order-confirmation-builder"
import { FULFIL_MODULE } from "../../../../../../modules/fulfil"
import type FulfilModuleService from "../../../../../../modules/fulfil/service"
import {
  cancelFulfilmentOrder,
  readCommerceOrderSettlement,
} from "../../../../../../modules/fulfil/workflow"

export type CancelMode = "cancel_and_refund" | "production_only"
export type CancelEmailOutcome = "sent" | "already_sent" | "no_address" | "failed" | "not_applicable"

/**
 * Operator cancel. The caller must say what happens to the money:
 * - `cancel_and_refund` stops production, refunds (or voids) the payment, cancels the order
 *   and emails the customer once.
 * - `production_only` stops production and leaves the order and payment as they are.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const orderId = String(req.params?.id || "").trim()
  const body = (req.body || {}) as { reason?: unknown; mode?: unknown }
  const reason =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 200)
      : "Canceled by operator"

  if (!orderId) {
    res.status(400).json({ error: "Order id is required." })
    return
  }
  if (body.mode !== "cancel_and_refund" && body.mode !== "production_only") {
    res.status(400).json({
      error: 'Choose what happens to the payment: mode must be "cancel_and_refund" or "production_only".',
    })
    return
  }
  const refund = body.mode === "cancel_and_refund"

  if (!(await readCommerceOrderSettlement(req.scope, orderId))) {
    const fulfil = req.scope.resolve(FULFIL_MODULE) as FulfilModuleService
    const [state] = await fulfil.listFulfilOrderStates({ order_id: orderId }, { take: 1 })
    if (refund || !state) {
      res.status(404).json({ error: "Order not found, so there is nothing to refund or cancel." })
      return
    }
  }

  const actorId =
    (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id || "admin"
  const outcome = await cancelFulfilmentOrder(req.scope, {
    orderId,
    actor: "admin",
    actorId,
    reason,
    cancelCommerceOrderEnabled: refund,
  })
  if (!outcome.ok) {
    // Say what happened to the money on every failure, so nobody assumes a refund was made.
    const moneyNote = !refund
      ? ""
      : outcome.code === "payment_cancel_failed"
        ? " Fix the payment problem, then press Cancel order again to retry the refund."
        : outcome.code === "in_progress"
          ? ""
          : " No refund was made."
    res.status(outcome.statusCode).json({
      error: `${sentence(outcome.error || "The order could not be canceled.")}${moneyNote}`,
      code: outcome.code,
      status: outcome.status,
      outcomes: outcome.outcomes,
    })
    return
  }

  let email: CancelEmailOutcome = "not_applicable"
  let settlement: Awaited<ReturnType<typeof readCommerceOrderSettlement>> = null
  if (refund) {
    settlement = await readCommerceOrderSettlement(req.scope, orderId)
    try {
      const order = await queryOrderByDisplayIdOrId(req.scope, orderId)
      if (!order?.email) {
        email = "no_address"
      } else {
        const sent = await sendOrderCancellationEmailOnce(req.scope, order, { cancelledBy: "shop" })
        email = sent.sent ? "sent" : sent.skipped ? "already_sent" : "no_address"
      }
    } catch (err) {
      email = "failed"
      const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
      logger.error(
        `[admin/cancel] cancellation email failed order_id=${orderId}: ${
          errorMessage(err)
        }`
      )
    }
  }

  res.status(200).json({
    cancelled: true,
    mode: body.mode,
    status: outcome.status,
    cancelled_at: outcome.cancelledAt,
    outcomes: outcome.outcomes,
    refund: settlement
      ? { refunded: settlement.refunded, currency: settlement.currency }
      : null,
    email,
  })
}

function sentence(text: string): string {
  const trimmed = text.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}
