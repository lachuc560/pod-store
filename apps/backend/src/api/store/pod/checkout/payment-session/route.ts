import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
  refreshPaymentCollectionForCartWorkflow,
  updateTaxLinesWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  containsRawCardFields,
  loadCheckoutSession,
  SAFE_CART_ID_RE,
  totalsChangedForReview,
} from "../../../../../lib/checkout-helpers"
import {
  hashRequestPayload,
  normalizeIdempotencyKey,
  runWithIdempotency,
} from "../../../../../lib/idempotency"
import { findExistingOrderIdForCart } from "../../../../../lib/post-order-tasks"
import {
  checkEarlierPayPalPayment,
  PAYMENT_UNCLEAR_MESSAGE,
} from "../../../../../lib/paypal-attempt"
import { errorMessage } from "../../../../../lib/error-message"
import { loadClientPayment } from "../../../../../lib/client-payment"
import { listEnabledPaymentProviderIds, STRIPE_PROVIDER_ID } from "../../../../../lib/payment-config"
import { repriceCartQuantityBreaks } from "../../../../../lib/quantity-breaks"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as Record<string, unknown>

  if (containsRawCardFields(body)) {
    res.status(400).json({ error: "Card details are never accepted by our server." })
    return
  }

  const cartId = typeof body.cart_id === "string" ? body.cart_id.trim() : ""
  if (!SAFE_CART_ID_RE.test(cartId)) {
    res.status(400).json({ error: "A valid cart_id is required." })
    return
  }

  const enabledIds = listEnabledPaymentProviderIds(process.env)
  const requestedProvider =
    typeof body.provider_id === "string" && body.provider_id.trim()
      ? body.provider_id.trim()
      : enabledIds[0] || ""

  if (!requestedProvider || !enabledIds.includes(requestedProvider)) {
    res.status(400).json({ error: "Selected payment provider is not available." })
    return
  }

  const rawIdemKey =
    (typeof req.headers["idempotency-key"] === "string" ? req.headers["idempotency-key"] : null) ||
    (typeof body.idempotency_key === "string" ? body.idempotency_key : null)
  const idempotencyKey = normalizeIdempotencyKey(rawIdemKey)

  // The total the shopper sees. It never sets a price: it only stops the payment when the
  // server's own total is different, so nobody approves an amount they were not shown.
  const expectedTotal =
    typeof body.expected_total === "number" && Number.isFinite(body.expected_total)
      ? body.expected_total
      : null

  // Only hash authoritative intent fields (cart_id + provider_id); ignore any tampered price fields
  const requestHash = hashRequestPayload({
    cart_id: cartId,
    provider_id: requestedProvider,
  })

  const outcome = await runWithIdempotency<Record<string, unknown>>(req.scope, {
    scope: "checkout-payment-session",
    key: idempotencyKey,
    requestHash,
    execute: async () => {
      // The order may exist although the shopper never heard back (lost answer, closed tab).
      // `/complete` checks ownership and returns that order, so point the browser there.
      if (await findExistingOrderIdForCart(req.scope, cartId)) {
        return {
          statusCode: 409,
          body: { error: "Your order is already placed.", code: "ORDER_EXISTS" },
        }
      }
      const current = await loadCheckoutSession(req.scope, cartId)
      if (!current) {
        return { statusCode: 404, body: { error: "Cart not found." } }
      }
      if (current.item_count === 0) {
        return { statusCode: 400, body: { error: "Your cart is empty." } }
      }
      if (!current.email || !current.shipping_address) {
        return {
          statusCode: 400,
          body: { error: "Enter contact and shipping address details before choosing payment." },
        }
      }
      if (!current.selected_shipping_option_id) {
        return {
          statusCode: 400,
          body: { error: "Choose a delivery method before initializing payment." },
        }
      }

      const earlier = await checkEarlierPayPalPayment(req.scope, {
        cartId,
        total: current.totals.total,
      })
      if (earlier === "taken") {
        return {
          statusCode: 409,
          body: { error: "PayPal already confirmed your payment.", code: "PAYMENT_TAKEN" },
        }
      }
      if (earlier === "unclear") {
        return {
          statusCode: 409,
          body: { error: PAYMENT_UNCLEAR_MESSAGE, code: "PAYMENT_UNCLEAR" },
        }
      }

      try {
        await repriceCartQuantityBreaks(req.scope, cartId, { refreshEvenIfUnchanged: true })

        // Server-side tax & total recalculation before creating/refreshing payment collection
        await updateTaxLinesWorkflow(req.scope).run({
          input: { cart_id: cartId, force_tax_calculation: true },
        })

        let paymentCollectionId = current.payment_collection_id
        if (!paymentCollectionId) {
          const { result: created } = await createPaymentCollectionForCartWorkflow(req.scope).run({
            input: { cart_id: cartId },
          })
          paymentCollectionId = created.id
        } else {
          await refreshPaymentCollectionForCartWorkflow(req.scope).run({
            input: { cart_id: cartId },
          })
        }

        const priced = await loadCheckoutSession(req.scope, cartId)
        if (!priced) {
          return { statusCode: 404, body: { error: "Cart not found." } }
        }
        if (expectedTotal !== null && totalsChangedForReview(expectedTotal, priced.totals.total)) {
          return {
            statusCode: 409,
            body: {
              error: "Your order total was updated. Review the new total and place your order again.",
              code: "TOTAL_CHANGED",
              checkout: priced,
            },
          }
        }

        // Keep a card payment that still matches: replacing it would cancel the one the
        // shopper's card form is bound to. PayPal approvals expire, so those start fresh.
        const active = priced.active_payment_session
        const reusable =
          requestedProvider === STRIPE_PROVIDER_ID &&
          active?.provider_id === STRIPE_PROVIDER_ID &&
          ["pending", "requires_more"].includes(active.status) &&
          !totalsChangedForReview(Number(active.amount), priced.totals.total)
        if (!reusable) {
          await createPaymentSessionsWorkflow(req.scope).run({
            input: {
              payment_collection_id: paymentCollectionId,
              provider_id: requestedProvider,
            },
          })
        }

        const updated = reusable ? priced : await loadCheckoutSession(req.scope, cartId)
        if (!updated) {
          return { statusCode: 404, body: { error: "Cart not found." } }
        }

        return {
          statusCode: 200,
          body: {
            checkout: updated,
            payment_session: updated.active_payment_session,
          },
        }
      } catch (err) {
        logPaymentSessionFailure(req, cartId, requestedProvider, err)
        return {
          statusCode: 502,
          body: { error: "This payment method is not responding. Try again or choose another one." },
        }
      }
    },
  })

  if (outcome.replayed) {
    res.setHeader("X-Idempotent-Replay", "true")
  }
  // Added after the idempotent part so the client secret is never stored with the response.
  let clientPayment = null
  const sessionId = (outcome.body.payment_session as { id?: string } | null | undefined)?.id
  if (outcome.statusCode === 200 && sessionId) {
    try {
      clientPayment = await loadClientPayment(req.scope, sessionId)
    } catch (err) {
      logPaymentSessionFailure(req, cartId, requestedProvider, err)
    }
  }
  res.setHeader("Cache-Control", "no-store")
  res.status(outcome.statusCode).json({ ...outcome.body, client_payment: clientPayment })
}

function logPaymentSessionFailure(
  req: MedusaRequest,
  cartId: string,
  providerId: string,
  err: unknown
): void {
  const detail = errorMessage(err)
  try {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      error: (msg: string) => void
    }
    logger.error(`[payment-session] failed cart_id=${cartId} provider=${providerId}: ${detail}`)
  } catch {
    console.error(`[payment-session] failed cart_id=${cartId} provider=${providerId}: ${detail}`)
  }
}
