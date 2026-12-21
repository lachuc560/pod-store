import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  buildOrderTrackingPayload,
  collectOrderAccessTokens,
  hasOrderAccess,
  queryOrderByDisplayIdOrId,
} from "../../../../../lib/order-confirmation-builder"

const UNIFORM_NOT_FOUND_ERROR =
  "We could not find an order matching that order number and email address."

/**
 * Order status lookup.
 * - Order number + email: status, dates, item titles and quantities only.
 * - Order number + signed order access token (confirmation page cookie or emailed link):
 *   the same plus personalisation answers and previews, and `verified_access: true`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as {
    order_number?: unknown
    email?: unknown
    access_token?: unknown
    access_tokens?: unknown
  }
  const orderNumber = typeof body.order_number === "string" ? body.order_number.trim() : ""
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
  const tokens = collectOrderAccessTokens({
    header: req.headers["x-order-access-token"],
    single: body.access_token,
    list: body.access_tokens,
  })

  res.setHeader("Cache-Control", "no-store")

  // Always return identical status and error text whenever a value is missing or mismatched
  if (!orderNumber || (!email && tokens.length === 0)) {
    res.status(404).json({ error: UNIFORM_NOT_FOUND_ERROR })
    return
  }

  const order = await queryOrderByDisplayIdOrId(req.scope, orderNumber)
  if (!order || !order.email) {
    res.status(404).json({ error: UNIFORM_NOT_FOUND_ERROR })
    return
  }

  const verifiedAccess = hasOrderAccess(order, tokens)
  const emailMatches = Boolean(email) && order.email.trim().toLowerCase() === email
  // A typed email must match even when the browser holds a token for this order: answering
  // a wrong email with the order would look like a leak to the person typing it.
  if ((email && !emailMatches) || (!verifiedAccess && !emailMatches)) {
    res.status(404).json({ error: UNIFORM_NOT_FOUND_ERROR })
    return
  }

  const tracking = await buildOrderTrackingPayload(req.scope, order, { verifiedAccess })
  res.status(200).json({ tracking })
}
