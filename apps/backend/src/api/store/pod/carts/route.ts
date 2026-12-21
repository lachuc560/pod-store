import { errorMessage } from "../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { createCartWorkflow } from "@medusajs/medusa/core-flows"
import {
  CART_CHECKOUT_SECRET_METADATA_KEY,
  generateCheckoutSecret,
  hashCheckoutSecret,
} from "../../../../lib/cart-checkout-secret"

const SAFE_REGION_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/

/**
 * N23b: Server-only cart creation endpoint.
 * Generates the guest checkout secret and stores ONLY its SHA-256 hash in
 * `cart.metadata._checkout_secret_hash` server-side via `createCartWorkflow`.
 * Never accepts arbitrary or underscore-prefixed metadata keys from the caller.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<
    string,
    unknown
  >
  const regionId = typeof body.region_id === "string" ? body.region_id.trim() : ""
  if (!regionId || !SAFE_REGION_ID_RE.test(regionId)) {
    res.status(400).json({ error: "A valid region_id is required." })
    return
  }

  const checkoutSecret = generateCheckoutSecret()
  const checkoutSecretHash = hashCheckoutSecret(checkoutSecret)

  try {
    const { result: created } = await createCartWorkflow(req.scope).run({
      input: {
        region_id: regionId,
        metadata: {
          [CART_CHECKOUT_SECRET_METADATA_KEY]: checkoutSecretHash,
        },
      },
    })

    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({
      cart: {
        id: created.id,
        region_id: created.region_id ?? regionId,
        currency_code: created.currency_code ?? "usd",
      },
      checkout_secret: checkoutSecret,
    })
  } catch (err) {
    if (err instanceof MedusaError || MedusaError.isMedusaError(err)) {
      const mErr = err as MedusaError
      const status = mErr.type === MedusaError.Types.NOT_FOUND ? 404 : 400
      res.status(status).json({ error: mErr.message })
      return
    }
    const logger = (() => {
      try {
        return req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
          error?: (msg: string) => void
        }
      } catch {
        return null
      }
    })()
    logger?.error?.(
      `POST /store/pod/carts failed: ${errorMessage(err)}`
    )
    res.status(500).json({ error: "Could not create cart." })
  }
}
