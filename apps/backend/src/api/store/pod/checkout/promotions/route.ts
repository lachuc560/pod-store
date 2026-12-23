import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules, PromotionActions } from "@medusajs/framework/utils"
import {
  refreshCartItemsWorkflow,
  updateCartPromotionsWorkflow,
  updateCartWorkflow,
  updateTaxLinesWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  containsRawCardFields,
  loadCheckoutSession,
  SAFE_CART_ID_RE,
} from "../../../../../lib/checkout-helpers"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as Record<string, unknown>

  if (containsRawCardFields(body)) {
    res.status(400).json({ error: "Card details are never accepted by this endpoint." })
    return
  }

  const cartId = typeof body.cart_id === "string" ? body.cart_id.trim() : ""
  const actionRaw = typeof body.action === "string" ? body.action.trim().toLowerCase() : "add"
  const rawCode = typeof body.code === "string" ? body.code.trim().toUpperCase() : ""

  if (!SAFE_CART_ID_RE.test(cartId)) {
    res.status(400).json({ error: "A valid cart_id is required." })
    return
  }
  if (!rawCode || rawCode.length > 64 || !/^[A-Z0-9_-]+$/.test(rawCode)) {
    res.status(400).json({ error: "Enter a valid discount code." })
    return
  }

  if (actionRaw !== "add" && actionRaw !== "remove") {
    res.status(400).json({ error: "Unsupported promotion action." })
    return
  }

  // Verify code exists and is active before applying so declined codes give a clear error
  if (actionRaw === "add") {
    const promotionService = req.scope.resolve(Modules.PROMOTION) as {
      listPromotions: (filter: Record<string, unknown>) => Promise<Array<{ id: string; code?: string; status?: string }>>
    }
    const matches = await promotionService.listPromotions({ code: rawCode })
    const activeMatch = matches.find((p) => !p.status || p.status === "active")
    if (!activeMatch) {
      res.status(400).json({
        error: `Discount code "${rawCode}" is not valid or has expired.`,
      })
      return
    }
  }

  try {
    await updateCartPromotionsWorkflow(req.scope).run({
      input: {
        cart_id: cartId,
        promo_codes: [rawCode],
        action: actionRaw === "remove" ? PromotionActions.REMOVE : PromotionActions.ADD,
        force_refresh_payment_collection: true,
      },
    })

    // Re-run calculated shipping pricing (and tax/payment) after the discount changes,
    // so orders crossing the $75 post-discount threshold update shipping immediately.
    await refreshCartItemsWorkflow(req.scope).run({
      input: { cart_id: cartId },
    })

    try {
      await updateTaxLinesWorkflow(req.scope).run({
        input: {
          cart_id: cartId,
          force_tax_calculation: true,
        },
      })
    } catch {
      // Non-fatal
    }

    const session = await loadCheckoutSession(req.scope, cartId)
    if (!session) {
      res.status(404).json({ error: "Cart not found." })
      return
    }

    if (actionRaw === "add" && !session.promo_codes.includes(rawCode)) {
      res.status(400).json({
        error: `Discount code "${rawCode}" could not be applied to the items in your cart.`,
      })
      return
    }

    try {
      await updateCartWorkflow(req.scope).run({
        input: {
          id: cartId,
          metadata: {
            promo_codes: session.promo_codes,
          },
        },
      })
    } catch {
      // Non-fatal
    }

    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({ checkout: session })
  } catch {
    res.status(400).json({
      error: `Discount code "${rawCode}" is not valid or cannot be applied right now.`,
    })
  }
}
