import { errorMessage } from "../../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { loadCheckoutSession, SAFE_CART_ID_RE } from "../../../../../lib/checkout-helpers"
import { repriceCartQuantityBreaks } from "../../../../../lib/quantity-breaks"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const cartId = typeof req.query?.cart_id === "string" ? req.query.cart_id.trim() : ""
  if (!SAFE_CART_ID_RE.test(cartId)) {
    res.status(400).json({ error: "A valid cart_id query parameter is required." })
    return
  }

  // Checkout shows totals before the shopper's first checkout step. Recompute quantity
  // breaks, promotions and shipping from the cart as stored now so a discount computed
  // from an older unit price is never shown (or charged).
  try {
    await repriceCartQuantityBreaks(req.scope, cartId, { refreshEvenIfUnchanged: true })
  } catch (err) {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      warn?: (msg: string) => void
    }
    logger.warn?.(
      `GET /store/pod/checkout/session refresh skipped for ${cartId}: ${errorMessage(err)}`
    )
  }

  const session = await loadCheckoutSession(req.scope, cartId)
  if (!session) {
    res.status(404).json({ error: "Cart not found." })
    return
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(200).json({ checkout: session })
}
