import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { resolvePgConnectionOptional } from "../../../../../lib/upload-attachments"
import { normalizeOrderNumberInput } from "../../../../../modules/reviews/eligibility"
import {
  enqueueReviewInviteRequest,
  getOrCreateStableReviewInvite,
  lookupOrderAndEvaluateEligibility,
} from "../../../../../modules/reviews/invite-outbox"

export { getOrCreateStableReviewInvite }

const UNIFORM_EMAIL_RESPONSE_MESSAGE = "If that order exists we have emailed a review link."
export const NOT_DELIVERED_MESSAGE =
  "Reviews open once your order is delivered. We will email you a link then."

/**
 * True when the order exists, the typed email matches it, the item is in it, the order is not
 * cancelled, and nothing matching has been delivered yet. The caller already knows the order
 * number and email, which the track-order page accepts for the same status, so saying "not
 * delivered yet" reveals nothing new. Unknown orders and mismatches keep the uniform answer.
 */
async function isKnownUndeliveredOrder(
  scope: AuthenticatedMedusaRequest["scope"],
  params: {
    parsedOrder: { displayId: number | null; orderId: string | null }
    emailRaw: string
    productHandle: string
    productId: string
  }
): Promise<boolean> {
  if (!params.emailRaw) return false
  const { order, verdict } = await lookupOrderAndEvaluateEligibility(scope, {
    ...params,
    authCustomerId: null,
  })
  if (!order || verdict.reason !== "not_delivered") return false
  const status = String(order.status || "").toLowerCase()
  return status !== "canceled" && status !== "cancelled"
}

function sendNotDelivered(res: MedusaResponse): void {
  res.setHeader("Cache-Control", "no-store")
  res.status(200).json({
    eligible: false,
    emailed: false,
    reason: "not_delivered",
    message: NOT_DELIVERED_MESSAGE,
  })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as Record<string, unknown>
  const orderNumberRaw = typeof body.order_number === "string" ? body.order_number.trim() : ""
  const emailRaw = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
  const productHandle =
    typeof body.product_handle === "string" ? body.product_handle.trim() : ""
  const productId = typeof body.product_id === "string" ? body.product_id.trim() : ""

  const authCtx = req.auth_context
  const authCustomerId =
    authCtx?.actor_type === "customer" && typeof authCtx.actor_id === "string" && authCtx.actor_id.trim()
      ? authCtx.actor_id.trim()
      : null

  const parsedOrder = normalizeOrderNumberInput(orderNumberRaw)
  if (!parsedOrder.displayId && !parsedOrder.orderId) {
    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({
      eligible: false,
      reason: "invalid_input",
      message: "Enter a valid order number (for example #1001).",
    })
    return
  }

  if (!authCustomerId && (!emailRaw || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailRaw))) {
    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({
      eligible: false,
      reason: "invalid_input",
      message: "Enter the email address used on your order.",
    })
    return
  }

  // Path (b) — Unauthenticated caller (N11 & N18):
  // Persist ONE neutral `review_invite_request` row into the durable outbox BEFORE answering.
  // The worker decides eligibility and sends or drops; no order lookup in the request path,
  // no in-memory deferred callback, and no silent error swallowing.
  if (!authCustomerId) {
    if (
      await isKnownUndeliveredOrder(req.scope, { parsedOrder, emailRaw, productHandle, productId })
    ) {
      sendNotDelivered(res)
      return
    }
    await enqueueReviewInviteRequest(req.scope, {
      orderNumber: orderNumberRaw,
      email: emailRaw,
      productHandle: productHandle || undefined,
      productId: productId || undefined,
      requestedAt: new Date(),
    })

    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({
      eligible: false,
      emailed: true,
      delivery_mode: "email",
      message: UNIFORM_EMAIL_RESPONSE_MESSAGE,
    })
    return
  }

  // Path (a) — Authenticated customer: check ownership; only the customer_id owner gets a direct token
  const { reviewsService, isAuthenticatedOwner, verdict } =
    await lookupOrderAndEvaluateEligibility(req.scope, {
      parsedOrder,
      emailRaw,
      authCustomerId,
      productHandle,
      productId,
    })

  if (isAuthenticatedOwner) {
    res.setHeader("Cache-Control", "no-store")
    if (!verdict.eligible || !verdict.match) {
      res.status(200).json({
        eligible: false,
        delivery_mode: "direct",
        reason: verdict.reason ?? "order_not_found",
        message: verdict.message,
      })
      return
    }

    const pg = resolvePgConnectionOptional(req.scope)
    const invite = await getOrCreateStableReviewInvite(reviewsService, verdict.match, Date.now(), pg)
    res.status(200).json({
      eligible: true,
      delivery_mode: "direct",
      message: verdict.message,
      token: invite.token,
      invite_id: invite.inviteId,
      product_handle: verdict.match.product_handle,
      product_title: verdict.match.product_title,
    })
    return
  }

  // Signed-in caller querying someone else's order: never return a token; write one neutral
  // outbox row before answering so the worker handles eligibility and delivery durably.
  if (
    emailRaw &&
    (await isKnownUndeliveredOrder(req.scope, { parsedOrder, emailRaw, productHandle, productId }))
  ) {
    sendNotDelivered(res)
    return
  }
  if (emailRaw) {
    await enqueueReviewInviteRequest(req.scope, {
      orderNumber: orderNumberRaw,
      email: emailRaw,
      productHandle: productHandle || undefined,
      productId: productId || undefined,
      requestedAt: new Date(),
    })
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(200).json({
    eligible: false,
    emailed: true,
    delivery_mode: "email",
    message: UNIFORM_EMAIL_RESPONSE_MESSAGE,
  })
}
