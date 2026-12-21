import { errorMessage } from "../../../../../lib/error-message"
import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  transferCartCustomerWorkflow,
  updateCartWorkflow,
  updateTaxLinesWorkflow,
} from "@medusajs/medusa/core-flows"
import type { QueryGraphLike } from "../../../../../lib/pagination"
import {
  containsRawCardFields,
  loadCheckoutSession,
  SAFE_CART_ID_RE,
  validateContactAddressInput,
} from "../../../../../lib/checkout-helpers"
import { syncCartMarketingConsent } from "../../../../../lib/cart-reminder"
import { recordMarketingConsent } from "../../../../../lib/newsletter"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as Record<string, unknown>

  if (containsRawCardFields(body)) {
    res.status(400).json({ error: "Card details are never accepted by this endpoint." })
    return
  }

  const cartId = typeof body.cart_id === "string" ? body.cart_id.trim() : ""
  if (!SAFE_CART_ID_RE.test(cartId)) {
    res.status(400).json({ error: "A valid cart_id is required." })
    return
  }

  const validation = validateContactAddressInput(body)
  if (!validation.valid || !validation.normalized) {
    res.status(400).json({
      error: "Please fix the highlighted fields.",
      field_errors: validation.errors,
    })
    return
  }

  const { email, marketing_consent, shipping_address } = validation.normalized

  try {
    const authCtx = (req as AuthenticatedMedusaRequest).auth_context
    const signedInCustomerId =
      authCtx?.actor_type === "customer" && typeof authCtx.actor_id === "string" && authCtx.actor_id.trim()
        ? authCtx.actor_id.trim()
        : null
    if (signedInCustomerId) {
      const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
      const { data: carts } = await query.graph({
        entity: "cart",
        fields: ["id", "customer_id"],
        filters: { id: cartId },
      })
      const cartRow = (carts as Array<{ id: string; customer_id?: string | null }>)[0]
      if (cartRow) {
        if (cartRow.customer_id && cartRow.customer_id !== signedInCustomerId) {
          res.status(403).json({ error: "This cart belongs to another customer account." })
          return
        }
        if (!cartRow.customer_id) {
          await transferCartCustomerWorkflow(req.scope).run({
            input: {
              id: cartId,
              customer_id: signedInCustomerId,
            },
          })
        }
      }
    }

    await updateCartWorkflow(req.scope).run({
      input: {
        id: cartId,
        email,
        shipping_address,
        billing_address: shipping_address,
      },
    })

    // Refresh tax lines immediately based on the updated state/province
    try {
      await updateTaxLinesWorkflow(req.scope).run({
        input: {
          cart_id: cartId,
          force_tax_calculation: true,
        },
      })
    } catch {
      // Non-fatal if cart has no items yet
    }

    try {
      const { fresh } = await syncCartMarketingConsent(req.scope, {
        cartId,
        email,
        consent: marketing_consent,
      })
      if (marketing_consent && fresh) {
        try {
          await recordMarketingConsent(req.scope, { email, source: "checkout" })
        } catch (err) {
          // Undo, so that saving the form again counts as a fresh tick.
          await syncCartMarketingConsent(req.scope, { cartId, email, consent: false })
          throw err
        }
      }
    } catch (err) {
      // Checkout must not fail over the email box, but a lost opt-in should be visible.
      const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
      logger.error(
        `[checkout] could not save marketing consent: ${errorMessage(err)}`
      )
    }

    const session = await loadCheckoutSession(req.scope, cartId)
    if (!session) {
      res.status(404).json({ error: "Cart not found." })
      return
    }

    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({ checkout: session })
  } catch {
    res.status(400).json({
      error: "Could not save contact and shipping details. Please check your address and try again.",
    })
  }
}
