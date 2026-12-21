import { randomBytes } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import { errorMessage } from "./error-message"

export const GENERIC_CHECKOUT_ERROR =
  "We could not finish your order. Try again: you will not be charged twice. If this keeps happening, contact support."

const SHOPPER_FIXABLE_PATTERNS: readonly RegExp[] = [
  /^Your cart is empty\.$/i,
  /^Cannot complete an empty cart\.$/i,
  /^Enter your contact email and shipping address before placing an order\.$/i,
  /^Choose a delivery method before placing your order\.$/i,
  /^Selected payment provider is not available\.$/i,
  /^Card details are never accepted by our server\.$/i,
  /^This cart belongs to another customer account\.$/i,
  /^Cart not found\.$/i,
  /^Personali[sz]ation details are required for this product\.$/i,
  /^Personali[sz]ation configuration is out of date\./i,
  /^Personali[sz]ation snapshot is missing or out of date\./i,
  /^One or more personali[sz]ed items failed validation\./i,
  /^Photo for .+ is too small/i,
  /^Uploaded photo for .+ was not found\.$/i,
  /^Uploaded photo for .+ belongs to another session\.$/i,
  /^Please (?:enter|fill|choose|select|upload)\b/i,
  /^Enter a valid\b/i,
  /^Must be \d+ characters or fewer/i,
  /^Payment (?:was declined|could not be authorised|could not be authorized)/i,
]

export const PAYMENT_NOT_APPROVED_MESSAGE =
  "Your payment was not approved. Nothing was charged. Check the details or use another payment method."

/** Medusa throws this when the provider says the shopper's payment is not authorised. */
export function isPaymentNotApprovedError(err: unknown): boolean {
  const message = errorMessage(err)
  return /^Session: \S+ was not authorized with the provider\.?$/i.test(message.trim())
}

export function generateCheckoutErrorReference(): string {
  return `CHK-${randomBytes(4).toString("hex").toUpperCase()}`
}

export function isShopperFixableCheckoutMessage(message: string): boolean {
  const trimmed = message.trim()
  if (!trimmed) return false
  // Never pass through messages mentioning internal keys, stack frames, SQL, or code identifiers
  if (
    /unexpected metadata key|_[a-z]+_|template mismatch|link is missing|variant was not found|medusa|postgres|mikroorm|select |insert |update |constraint|econnrefused|etimedout/i.test(
      trimmed
    )
  ) {
    return false
  }
  return SHOPPER_FIXABLE_PATTERNS.some((re) => re.test(trimmed))
}

export interface SafeCheckoutErrorOutcome {
  statusCode: number
  body: {
    error: string
    reference_id?: string
  }
  isShopperFixable: boolean
  internalMessage: string
}

export function buildSafeCheckoutErrorResponse(
  err: unknown,
  logger?: { error?: (msg: string) => void } | null,
  context: { cartId?: string; stage?: string } = {}
): SafeCheckoutErrorOutcome {
  const internalMessage = errorMessage(err)

  if (
    (err instanceof MedusaError || MedusaError.isMedusaError(err)) &&
    isShopperFixableCheckoutMessage(internalMessage)
  ) {
    return {
      statusCode: 400,
      body: { error: internalMessage.trim() },
      isShopperFixable: true,
      internalMessage,
    }
  }

  const referenceId = generateCheckoutErrorReference()
  const stack = err instanceof Error && err.stack ? ` | ${err.stack}` : ""
  logger?.error?.(
    `[checkout-complete] reference_id=${referenceId} stage=${context.stage || "complete"} cart_id=${context.cartId || "unknown"} internal_error=${internalMessage}${stack}`
  )

  return {
    statusCode: 500,
    body: {
      error: GENERIC_CHECKOUT_ERROR,
      reference_id: referenceId,
    },
    isShopperFixable: false,
    internalMessage,
  }
}
