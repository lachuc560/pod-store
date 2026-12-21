import { errorMessage } from "../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recoverCart } from "../../../../lib/cart-recovery"
import { SAFE_CART_ID_RE } from "../../../../lib/checkout-helpers"

const HTTP_STATUS = {
  invalid: 400,
  expired: 410,
  unavailable: 410,
  current: 200,
  ready: 200,
  restored: 200,
} as const

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>
  const currentCartId =
    typeof body.current_cart_id === "string" && SAFE_CART_ID_RE.test(body.current_cart_id)
      ? body.current_cart_id
      : null
  res.setHeader("Cache-Control", "no-store")
  try {
    const result = await recoverCart(req.scope, {
      token: body.token,
      mode: body.mode === "restore" ? "restore" : "check",
      currentCartId,
    })
    res.status(HTTP_STATUS[result.status]).json(result)
  } catch (err) {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    logger.error(`POST /store/pod/cart-recovery failed: ${errorMessage(err)}`)
    res.status(500).json({ error: "Could not open your cart right now. Please try again." })
  }
}
