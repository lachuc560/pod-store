import type {
  CalculatedShippingOptionPrice,
  CalculateShippingOptionPriceContext,
  CreateFulfillmentResult,
  FulfillmentOption,
} from "@medusajs/framework/types"
import { AbstractFulfillmentProviderService, MedusaError } from "@medusajs/framework/utils"
import { quoteStandardShipping, type StandardShippingQuoteInput } from "../../lib/cart-quote"

/** Key the setCalculatedShippingPricingContext hook puts on the pricing context. */
export const POD_SHIPPING_CONTEXT_KEY = "pod_standard_shipping_input"

export const POD_STANDARD_OPTION_ID = "pod-standard"

export function readStandardShippingInput(context: unknown): StandardShippingQuoteInput | null {
  if (!context || typeof context !== "object") return null
  const raw = (context as Record<string, unknown>)[POD_SHIPPING_CONTEXT_KEY]
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.itemsAfterDiscount !== "number" ||
    !Number.isFinite(r.itemsAfterDiscount) ||
    typeof r.currency !== "string" ||
    typeof r.country !== "string" ||
    typeof r.itemCount !== "number" ||
    !Number.isFinite(r.itemCount)
  ) {
    return null
  }
  return {
    itemsAfterDiscount: r.itemsAfterDiscount,
    currency: r.currency,
    country: r.country,
    itemCount: r.itemCount,
  }
}

/**
 * Prices the "Standard US Shipping" option. The amount comes from
 * quoteStandardShipping, the same function the cart quote uses, so the free-shipping
 * promise in the cart is what checkout charges. Fulfilment itself is handled outside
 * Medusa (the fulfil module), so the fulfilment calls behave like the manual provider.
 */
class PodStandardShippingProviderService extends AbstractFulfillmentProviderService {
  static identifier = "pod-standard"

  async getFulfillmentOptions(): Promise<FulfillmentOption[]> {
    return [{ id: POD_STANDARD_OPTION_ID }]
  }

  async validateFulfillmentData(
    _optionData: Record<string, unknown>,
    data: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    return data
  }

  async validateOption(): Promise<boolean> {
    return true
  }

  async canCalculate(): Promise<boolean> {
    return true
  }

  async calculatePrice(
    _optionData: Record<string, unknown>,
    _data: Record<string, unknown>,
    context: CalculateShippingOptionPriceContext
  ): Promise<CalculatedShippingOptionPrice> {
    const input = readStandardShippingInput(context)
    if (!input) {
      // Fail closed: without the cart basis we cannot know whether shipping is free.
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "Standard shipping could not be priced for this cart."
      )
    }
    const quote = quoteStandardShipping(input)
    if (quote.amount === null) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Standard shipping is not available for this destination."
      )
    }
    return {
      calculated_amount: quote.amount,
      is_calculated_price_tax_inclusive: false,
    }
  }

  async createFulfillment(): Promise<CreateFulfillmentResult> {
    return { data: {}, labels: [] }
  }

  async cancelFulfillment(): Promise<Record<string, unknown>> {
    return {}
  }

  async createReturnFulfillment(): Promise<CreateFulfillmentResult> {
    return { data: {}, labels: [] }
  }
}

export default PodStandardShippingProviderService
