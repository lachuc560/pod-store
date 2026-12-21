import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  isPayPalUnclearMessage,
  markPayPalAttempt,
  PAYMENT_UNCLEAR_MESSAGE,
} from "../../../../../lib/paypal-attempt"
import { errorMessage } from "../../../../../lib/error-message"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  completeCartWorkflow,
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
  refreshPaymentCollectionForCartWorkflow,
  transferCartCustomerWorkflow,
  updateTaxLinesWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  buildSafeCheckoutErrorResponse,
  isPaymentNotApprovedError,
  PAYMENT_NOT_APPROVED_MESSAGE,
} from "../../../../../lib/checkout-errors"
import {
  extractCheckoutSecretFromRequest,
  GENERIC_ORDER_ACCESS_DENIED,
  verifyCartCompletionOwnership,
  verifyCompletedOrderRecoveryOwnership,
} from "../../../../../lib/cart-checkout-secret"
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
import type { QueryGraphLike } from "../../../../../lib/pagination"
import { isExternalPaymentProvider, listEnabledPaymentProviderIds, PAYPAL_PROVIDER_ID } from "../../../../../lib/payment-config"
import {
  finalizeCompletedOrder,
  findExistingOrderIdForCart,
} from "../../../../../lib/post-order-tasks"
import { repriceCartQuantityBreaks } from "../../../../../lib/quantity-breaks"
import { extractOwnerTokenFromHeaders } from "../../../../../lib/upload-security"
import {
  extractPhotoUploadIdsFromMetadata,
  validateCartLinesForCompletion,
  type CartForCompletionCheck,
} from "../../../../../workflows/hooks/validate-personalisation"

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

  const authCtx = (req as AuthenticatedMedusaRequest).auth_context
  const signedInCustomerId =
    authCtx?.actor_type === "customer" && typeof authCtx.actor_id === "string" && authCtx.actor_id.trim()
      ? authCtx.actor_id.trim()
      : null
  const checkoutSecret = extractCheckoutSecretFromRequest(req.headers, body)

  // N23: Enforce ownership BEFORE idempotency replay so an unauthorised caller
  // can never obtain cached order data or an access token by supplying an Idempotency-Key.
  let preExistingOrderId: string | null = null
  try {
    preExistingOrderId = await findExistingOrderIdForCart(req.scope, cartId)
  } catch {
    res.setHeader("Cache-Control", "no-store")
    res.status(403).json({ error: GENERIC_ORDER_ACCESS_DENIED })
    return
  }

  if (preExistingOrderId) {
    const authCheck = await verifyCompletedOrderRecoveryOwnership(req.scope, {
      cartId,
      orderId: preExistingOrderId,
      signedInCustomerId,
      checkoutSecret,
    })
    if (!authCheck.ok) {
      res.setHeader("Cache-Control", "no-store")
      res.status(authCheck.statusCode).json({ error: authCheck.error })
      return
    }
  } else {
    const cartCheck = await verifyCartCompletionOwnership(req.scope, {
      cartId,
      signedInCustomerId,
      checkoutSecret,
    })
    if (!cartCheck.ok) {
      res.setHeader("Cache-Control", "no-store")
      res.status(cartCheck.statusCode).json({
        error: cartCheck.error,
        ...(cartCheck.code ? { code: cartCheck.code } : {}),
      })
      return
    }
  }

  const rawIdemKey =
    (typeof req.headers["idempotency-key"] === "string" ? req.headers["idempotency-key"] : null) ||
    (typeof body.idempotency_key === "string" ? body.idempotency_key : null)
  const idempotencyKey = normalizeIdempotencyKey(rawIdemKey)

  // Hash only authoritative identifiers — completely ignore any tampered price/total fields
  const requestHash = hashRequestPayload({
    cart_id: cartId,
    provider_id: requestedProvider,
  })

  const outcome = await runWithIdempotency<Record<string, unknown>>(req.scope, {
    scope: "checkout-complete",
    key: idempotencyKey,
    requestHash,
    execute: async () => {
      const logger = (() => {
        try {
          return req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
            info?: (msg: string) => void
            warn?: (msg: string) => void
            error?: (msg: string) => void
          }
        } catch {
          return null
        }
      })()

      const ownerToken = extractOwnerTokenFromHeaders(req.headers)

      // 0. If this cart ALREADY produced an order, verify ownership fail-closed
      //    and return that same order idempotently (never create a second order).
      let alreadyCreatedOrderId: string | null = preExistingOrderId
      if (!alreadyCreatedOrderId) {
        try {
          alreadyCreatedOrderId = await findExistingOrderIdForCart(req.scope, cartId)
        } catch {
          return {
            statusCode: 403,
            body: { error: GENERIC_ORDER_ACCESS_DENIED },
          }
        }
      }
      if (alreadyCreatedOrderId) {
        const recoveryAuth = await verifyCompletedOrderRecoveryOwnership(req.scope, {
          cartId,
          orderId: alreadyCreatedOrderId,
          signedInCustomerId,
          checkoutSecret,
        })
        if (!recoveryAuth.ok) {
          return {
            statusCode: recoveryAuth.statusCode,
            body: { error: recoveryAuth.error },
          }
        }
        const recovered = await finalizeCompletedOrder(req.scope, {
          orderId: alreadyCreatedOrderId,
          cartId,
          fallbackEmail: recoveryAuth.orderEmail ?? null,
          ownerToken,
          logger,
        })
        return {
          statusCode: 200,
          body: recovered as unknown as Record<string, unknown>,
        }
      }

      const session = await loadCheckoutSession(req.scope, cartId)
      if (!session) {
        return { statusCode: 404, body: { error: "Cart not found." } }
      }
      if (session.item_count === 0) {
        return { statusCode: 400, body: { error: "Your cart is empty." } }
      }
      if (!session.email || !session.shipping_address) {
        return {
          statusCode: 400,
          body: { error: "Enter your contact email and shipping address before placing an order." },
        }
      }
      if (!session.selected_shipping_option_id) {
        return {
          statusCode: 400,
          body: { error: "Choose a delivery method before placing your order." },
        }
      }

      // 1. Re-validate EVERY personalised line before completion (same rules as at add time)
      const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
      const { data: carts } = await query.graph({
        entity: "cart",
        fields: [
          "id",
          "customer_id",
          "shipping_address.country_code",
          "items.id",
          "items.variant_id",
          "items.quantity",
          "items.metadata",
        ],
        filters: { id: cartId },
      })
      const cartForCheck = (carts as Array<CartForCompletionCheck & { customer_id?: string | null }>)[0]
      if (!cartForCheck) {
        return { statusCode: 404, body: { error: "Cart not found." } }
      }

      // Attach signed-in customer_id to cart before completion so the resulting order is owned by that customer.
      if (signedInCustomerId) {
        if (cartForCheck.customer_id && cartForCheck.customer_id !== signedInCustomerId) {
          return {
            statusCode: 403,
            body: { error: "This cart belongs to another customer account." },
          }
        }
        if (!cartForCheck.customer_id) {
          await transferCartCustomerWorkflow(req.scope).run({
            input: {
              id: cartId,
              customer_id: signedInCustomerId,
            },
          })
        }
      }

      try {
        await validateCartLinesForCompletion(req.scope, cartForCheck, { ownerToken })
      } catch (err) {
        const safe = buildSafeCheckoutErrorResponse(err, logger, {
          cartId,
          stage: "validate_lines",
        })
        return { statusCode: safe.statusCode, body: safe.body }
      }

      const uploadIds: string[] = []
      for (const li of cartForCheck.items || []) {
        for (const uid of extractPhotoUploadIdsFromMetadata(li.metadata)) {
          uploadIds.push(uid)
        }
      }

      // 2. Pre-order steps + point of no return (`completeCartWorkflow`)
      let orderId: string
      let paypalSessionId: string | null = null
      try {
        // Safety net: quantity breaks, promotions and shipping are recomputed from the cart
        // as stored now, so no path that skipped repricing can reach the order.
        await repriceCartQuantityBreaks(req.scope, cartId, { refreshEvenIfUnchanged: true })

        await updateTaxLinesWorkflow(req.scope).run({
          input: { cart_id: cartId, force_tax_calculation: true },
        })

        let paymentCollectionId = session.payment_collection_id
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

        // Ensure an active payment session exists for the selected provider with the latest server amount
        const latestSession = await loadCheckoutSession(req.scope, cartId)
        if (!latestSession) {
          return { statusCode: 404, body: { error: "Cart not found." } }
        }
        // The shopper confirmed the total they saw. If the recompute moved it, stop and let
        // them review instead of charging a different amount.
        // `expected_total` is the total on the review step the shopper clicked from; without it
        // (older clients) fall back to the total loaded at the start of this request.
        const expectedTotal =
          typeof body.expected_total === "number" && Number.isFinite(body.expected_total)
            ? body.expected_total
            : null
        if (
          totalsChangedForReview(session.totals.total, latestSession.totals.total) ||
          (expectedTotal !== null && totalsChangedForReview(expectedTotal, latestSession.totals.total))
        ) {
          return {
            statusCode: 409,
            body: {
              error: "Your order total was updated. Review the new total and place your order again.",
              code: "TOTAL_CHANGED",
            },
          }
        }
        const needsNewSession =
          !latestSession?.active_payment_session ||
          latestSession.active_payment_session.provider_id !== requestedProvider ||
          totalsChangedForReview(
            Number(latestSession.active_payment_session.amount || 0),
            Number(latestSession.totals.total || 0)
          )

        // A card or PayPal payment is approved by the shopper against one exact session. A
        // session made here would be unapproved, so send them back to the payment step.
        if (needsNewSession && isExternalPaymentProvider(requestedProvider)) {
          return {
            statusCode: 409,
            body: {
              error: "Enter your payment details again to place your order.",
              code: "PAYMENT_REQUIRED",
            },
          }
        }

        if (needsNewSession) {
          await createPaymentSessionsWorkflow(req.scope).run({
            input: {
              payment_collection_id: paymentCollectionId,
              provider_id: requestedProvider,
            },
          })
        }

        if (requestedProvider === PAYPAL_PROVIDER_ID && latestSession.active_payment_session) {
          paypalSessionId = latestSession.active_payment_session.id
          await markPayPalAttempt(req.scope, paypalSessionId, new Date())
        }
        const { result: completed } = await completeCartWorkflow(req.scope).run({
          input: { id: cartId },
        })
        orderId = completed.id
      } catch (err) {
        // Race recovery: if another request completed this cart in parallel, verify ownership fail-closed first
        let racedOrderId: string | null = null
        try {
          racedOrderId = await findExistingOrderIdForCart(req.scope, cartId)
        } catch {
          return {
            statusCode: 403,
            body: { error: GENERIC_ORDER_ACCESS_DENIED },
          }
        }
        if (racedOrderId) {
          const raceAuth = await verifyCompletedOrderRecoveryOwnership(req.scope, {
            cartId,
            orderId: racedOrderId,
            signedInCustomerId,
            checkoutSecret,
          })
          if (!raceAuth.ok) {
            return {
              statusCode: raceAuth.statusCode,
              body: { error: raceAuth.error },
            }
          }
          orderId = racedOrderId
        } else if (isPaymentNotApprovedError(err)) {
          // A clear no: the next PayPal payment may start right away.
          if (paypalSessionId) await markPayPalAttempt(req.scope, paypalSessionId, null)
          return {
            statusCode: 402,
            body: { error: PAYMENT_NOT_APPROVED_MESSAGE, code: "PAYMENT_REQUIRED" },
          }
        } else if (paypalSessionId && isPayPalUnclearMessage(errorMessage(err))) {
          logger?.error?.(
            `[checkout-complete] PayPal outcome unclear cart_id=${cartId} session=${paypalSessionId}: ${errorMessage(err)}`
          )
          return {
            statusCode: 409,
            body: { error: PAYMENT_UNCLEAR_MESSAGE, code: "PAYMENT_UNCLEAR" },
          }
        } else {
          const safe = buildSafeCheckoutErrorResponse(err, logger, {
            cartId,
            stage: "complete_cart",
          })
          return { statusCode: safe.statusCode, body: safe.body }
        }
      }

      // 3. POINT OF NO RETURN: Order exists. Nothing after this point can turn the response into an error.
      const finalized = await finalizeCompletedOrder(req.scope, {
        orderId,
        cartId,
        fallbackEmail: session.email,
        uploadIds,
        ownerToken,
        logger,
      })

      return {
        statusCode: 200,
        body: finalized as unknown as Record<string, unknown>,
      }
    },
  })

  if (outcome.replayed) {
    res.setHeader("X-Idempotent-Replay", "true")
  }
  res.setHeader("Cache-Control", "no-store")
  res.status(outcome.statusCode).json(outcome.body)
}
