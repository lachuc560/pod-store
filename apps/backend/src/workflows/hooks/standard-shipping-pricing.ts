import { MedusaError } from "@medusajs/framework/utils"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { listShippingOptionsForCartWithPricingWorkflow } from "@medusajs/medusa/core-flows"
import { loadStandardShippingInput } from "../../lib/cart-quote"
import { POD_SHIPPING_CONTEXT_KEY } from "../../modules/pod-shipping/service"

/**
 * Gives the standard-shipping provider the cart basis it needs (item subtotal after
 * discounts, currency, destination, item count). This workflow runs whenever Medusa
 * lists or re-prices shipping for a cart: listing options at checkout, adding a
 * shipping method, and refreshing methods after any cart or promotion change.
 */
listShippingOptionsForCartWithPricingWorkflow.hooks.setCalculatedShippingPricingContext(
  async ({ input }, { container }) => {
    const cartId = (input as { cart_id?: string }).cart_id
    if (!cartId) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "A cart is required to price shipping.")
    }
    const shippingInput = await loadStandardShippingInput(container, cartId)
    if (!shippingInput) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found.")
    }
    return new StepResponse({ [POD_SHIPPING_CONTEXT_KEY]: shippingInput })
  }
)
