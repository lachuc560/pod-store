import { errorMessage } from "../../../../../lib/error-message"
import type {
  AuthenticatedMedusaRequest,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sendOrderCancellationEmailOnce } from "../../../../../lib/order-cancellation-email"
import {
  buildOrderTrackingPayload,
  collectOrderAccessTokens,
  hasOrderAccess,
  queryOrderByDisplayIdOrId,
} from "../../../../../lib/order-confirmation-builder"
import {
  cancelFulfilmentOrder,
  type CancelFulfilmentResult,
} from "../../../../../modules/fulfil/workflow"

const UNIFORM_NOT_FOUND_ERROR =
  "We could not find an order matching that order number and email address."

export const CANCEL_PROOF_REQUIRED_ERROR =
  "Use the link in your order confirmation email to cancel."
export const CANCEL_NOT_POSSIBLE_ERROR =
  "This order can no longer be canceled online. Contact support."
export const CANCEL_INCOMPLETE_ERROR =
  "We could not finish cancelling this order online. Contact support."

/** Maps a workflow failure to a fixed shopper message. Internal detail is logged, never returned. */
export function shopperCancelError(outcome: CancelFulfilmentResult): { status: number; error: string } {
  if (outcome.code === "needs_attention" || outcome.code === "payment_cancel_failed") {
    return { status: 409, error: CANCEL_INCOMPLETE_ERROR }
  }
  return { status: 409, error: CANCEL_NOT_POSSIBLE_ERROR }
}

/**
 * Shopper self-cancel. Knowing the order number and email is not enough: the caller must
 * prove possession with the signed order access token (confirmation page cookie or the
 * emailed link) or be the signed-in customer who owns the order.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as {
    order_number?: unknown
    reason?: unknown
    access_token?: unknown
    access_tokens?: unknown
  }
  const orderNumber = typeof body.order_number === "string" ? body.order_number.trim() : ""
  const reason =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 200)
      : "Canceled by shopper within cancellation window"
  const tokens = collectOrderAccessTokens({
    header: req.headers["x-order-access-token"],
    single: body.access_token,
    list: body.access_tokens,
  })
  const actorCustomerId =
    (req as AuthenticatedMedusaRequest).auth_context?.actor_type === "customer"
      ? (req as AuthenticatedMedusaRequest).auth_context?.actor_id?.trim() || ""
      : ""

  res.setHeader("Cache-Control", "no-store")

  if (!orderNumber) {
    res.status(404).json({ error: UNIFORM_NOT_FOUND_ERROR })
    return
  }

  if (tokens.length === 0 && !actorCustomerId) {
    res.status(403).json({ error: CANCEL_PROOF_REQUIRED_ERROR, code: "proof_required" })
    return
  }

  const order = await queryOrderByDisplayIdOrId(req.scope, orderNumber)
  const tokenOk = Boolean(order && hasOrderAccess(order, tokens))
  const ownerOk = Boolean(
    order && actorCustomerId && order.customer_id && order.customer_id === actorCustomerId
  )
  if (!order || (!tokenOk && !ownerOk)) {
    // Same answer whether the order exists or not: no enumeration through this route.
    res.status(403).json({ error: CANCEL_PROOF_REQUIRED_ERROR, code: "proof_required" })
    return
  }

  const outcome = await cancelFulfilmentOrder(req.scope, {
    orderId: order.id,
    actor: "customer",
    actorId: actorCustomerId || undefined,
    reason,
    orderCreatedAt: order.created_at,
  })

  if (!outcome.ok) {
    logCancelFailure(req, order.id, outcome)
    const mapped = shopperCancelError(outcome)
    res.status(mapped.status).json({ error: mapped.error })
    return
  }

  try {
    await sendOrderCancellationEmailOnce(req.scope, order)
  } catch (err) {
    logError(req, `[orders/cancel] cancellation email failed order_id=${order.id}: ${errText(err)}`)
  }

  const fresh = (await queryOrderByDisplayIdOrId(req.scope, order.id)) ?? order
  const tracking = await buildOrderTrackingPayload(req.scope, fresh, { verifiedAccess: true })
  res.status(200).json({ cancelled: true, cancelled_at: outcome.cancelledAt, tracking })
}

function errText(err: unknown): string {
  return errorMessage(err)
}

function logError(req: MedusaRequest, message: string): void {
  try {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      error: (msg: string) => void
    }
    logger.error(message)
  } catch {
    console.error(message)
  }
}

function logCancelFailure(req: MedusaRequest, orderId: string, outcome: CancelFulfilmentResult): void {
  logError(
    req,
    `[orders/cancel] self-cancel refused order_id=${orderId} code=${outcome.code ?? "unknown"} status=${
      outcome.status ?? "-"
    } detail=${outcome.error ?? "-"}`
  )
}
