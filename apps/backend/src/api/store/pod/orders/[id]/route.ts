import type {
  AuthenticatedMedusaRequest,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  buildOrderConfirmationData,
  queryOrderById,
  verifyOrderAccessToken,
} from "../../../../../lib/order-confirmation-builder"

const SAFE_ORDER_ID = /^order_[a-zA-Z0-9]{10,64}$/

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const orderId = String(req.params?.id || "").trim()
  if (!SAFE_ORDER_ID.test(orderId)) {
    res.status(404).json({ error: "Order not found." })
    return
  }

  const token =
    (typeof req.headers["x-order-access-token"] === "string"
      ? req.headers["x-order-access-token"].trim()
      : "") ||
    (typeof req.query?.token === "string" ? req.query.token.trim() : "")

  const actorCustomerId =
    (req as AuthenticatedMedusaRequest).auth_context?.actor_id?.trim() || ""

  const order = await queryOrderById(req.scope, orderId)
  if (!order || !order.email) {
    res.status(404).json({ error: "Order not found." })
    return
  }

  // Proof of possession only: the signed order access token or the signed-in owner.
  // An email address is a fact anyone may know, so it is never accepted here.
  const tokenOk = Boolean(
    token &&
      verifyOrderAccessToken(order.id, order.email, token, { orderCreatedAt: order.created_at ?? null })
  )
  const ownerOk = Boolean(actorCustomerId && order.customer_id && order.customer_id === actorCustomerId)

  if (!tokenOk && !ownerOk) {
    res.status(404).json({ error: "Order not found." })
    return
  }

  const confirmation = await buildOrderConfirmationData(req.scope, order)
  res.setHeader("Cache-Control", "no-store")
  res.status(200).json({ order: confirmation })
}
