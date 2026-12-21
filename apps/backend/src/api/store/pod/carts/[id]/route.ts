import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { retrieveBackendCartWithTotals } from "../../../../../lib/cart-quote"

const SAFE_CART_ID = /^cart_[a-zA-Z0-9]{10,64}$/

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const cartId = String(req.params?.id || "").trim()
  if (!SAFE_CART_ID.test(cartId)) {
    res.status(400).json({ error: "Invalid cart id." })
    return
  }

  const rawCountry = typeof req.query?.country === "string" ? req.query.country.trim() : null
  const result = await retrieveBackendCartWithTotals(req.scope, cartId, rawCountry)
  if (!result) {
    res.status(404).json({ error: "Cart not found." })
    return
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(200).json(result)
}
