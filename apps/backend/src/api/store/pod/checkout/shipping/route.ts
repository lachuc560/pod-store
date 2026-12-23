import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  addShippingMethodToCartWorkflow,
  refreshPaymentCollectionForCartWorkflow,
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
  const optionId = typeof body.option_id === "string" ? body.option_id.trim() : ""

  if (!SAFE_CART_ID_RE.test(cartId)) {
    res.status(400).json({ error: "A valid cart_id is required." })
    return
  }
  if (!optionId || !/^so_[a-zA-Z0-9]+$/.test(optionId)) {
    res.status(400).json({ error: "Select a valid delivery method." })
    return
  }

  try {
    const preSession = await loadCheckoutSession(req.scope, cartId)
    if (!preSession) {
      res.status(404).json({ error: "Cart not found." })
      return
    }
    if (!preSession.shipping_options.some((o) => o.id === optionId)) {
      res.status(400).json({ error: "The selected delivery method is not available." })
      return
    }

    await addShippingMethodToCartWorkflow(req.scope).run({
      input: {
        cart_id: cartId,
        options: [{ id: optionId }],
      },
    })

    await updateTaxLinesWorkflow(req.scope).run({
      input: {
        cart_id: cartId,
        force_tax_calculation: true,
      },
    })

    try {
      await refreshPaymentCollectionForCartWorkflow(req.scope).run({
        input: { cart_id: cartId },
      })
    } catch {
      // No payment collection yet; fine
    }

    const session = await loadCheckoutSession(req.scope, cartId)
    if (!session) {
      res.status(404).json({ error: "Cart not found." })
      return
    }

    const chosenOpt = session.shipping_options.find((o) => o.id === optionId)
    if (chosenOpt?.estimate_label) {
      try {
        await updateCartWorkflow(req.scope).run({
          input: {
            id: cartId,
            metadata: {
              delivery_estimate: chosenOpt.estimate_label,
              promo_codes: session.promo_codes,
            },
          },
        })
      } catch {
        // Non-fatal metadata update
      }
    }

    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({ checkout: session })
  } catch {
    res.status(400).json({
      error: "Could not apply the selected delivery method. Please choose another option.",
    })
  }
}
