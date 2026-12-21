import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { deleteLineItemsWorkflow, updateLineItemInCartWorkflow } from "@medusajs/medusa/core-flows"
import { isPlainObject, MAX_LINE_QUANTITY } from "@pod-store/personalizer"
import {
  resolveCartCountryFromRegion,
  retrieveBackendCartWithTotals,
} from "../../../../../../../lib/cart-quote"
import { repriceCartQuantityBreaks } from "../../../../../../../lib/quantity-breaks"
import { extractOwnerTokenFromHeaders } from "../../../../../../../lib/upload-security"
import { validateAndSnapshotPersonalisation } from "../../../../../../../workflows/hooks/validate-personalisation"

const SAFE_CART_ID = /^cart_[a-zA-Z0-9]{10,64}$/
const SAFE_LINE_ID = /^[a-zA-Z0-9_-]{6,80}$/

export function parseUpdateLineBody(
  body: unknown
):
  | { ok: true; quantity?: number; metadata?: Record<string, unknown>; country?: string }
  | { ok: false; error: string } {
  if (!isPlainObject(body)) {
    return { ok: false, error: "Request body must be a JSON object." }
  }

  let quantity: number | undefined
  if (body.quantity !== undefined) {
    if (
      typeof body.quantity !== "number" ||
      !Number.isInteger(body.quantity) ||
      body.quantity < 0 ||
      body.quantity > MAX_LINE_QUANTITY
    ) {
      return {
        ok: false,
        error: `quantity must be a whole number between 0 and ${MAX_LINE_QUANTITY}.`,
      }
    }
    quantity = body.quantity
  }

  let metadata: Record<string, unknown> | undefined
  if (body.metadata !== undefined) {
    if (!isPlainObject(body.metadata)) {
      return { ok: false, error: "metadata must be an object." }
    }
    metadata = body.metadata
  }

  let country: string | undefined
  if (body.country !== undefined) {
    if (typeof body.country !== "string" || !/^[A-Za-z]{2}$/.test(body.country.trim())) {
      return { ok: false, error: "country must be a 2-letter ISO country code." }
    }
    country = body.country.trim().toUpperCase()
  }

  if (quantity === undefined && metadata === undefined) {
    return { ok: false, error: "Provide quantity or metadata to update." }
  }

  return { ok: true, quantity, metadata, country }
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const cartId = String(req.params?.id || "").trim()
  const lineId = String(req.params?.lineId || "").trim()
  if (!SAFE_CART_ID.test(cartId) || !SAFE_LINE_ID.test(lineId)) {
    res.status(400).json({ error: "Invalid cart or line item id." })
    return
  }

  const parsed = parseUpdateLineBody(req.body)
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error })
    return
  }

  const existing = await retrieveBackendCartWithTotals(req.scope, cartId, parsed.country)
  if (!existing) {
    res.status(404).json({ error: "Cart not found." })
    return
  }

  const line = (existing.cart.items || []).find((li) => li.id === lineId)
  if (!line || !line.variant_id) {
    res.status(404).json({ error: "Cart line item not found." })
    return
  }

  const ownerToken = extractOwnerTokenFromHeaders(req.headers)
  const destinationCountry = resolveCartCountryFromRegion(existing.cart, parsed.country)

  try {
    let nextMetadata: Record<string, unknown> | undefined
    if (parsed.quantity !== 0) {
      if (parsed.metadata !== undefined) {
        // Item 7: editing a personalised line ALWAYS mints a NEW immutable snapshot
        const validated = await validateAndSnapshotPersonalisation(
          req.scope,
          line.variant_id,
          parsed.metadata,
          {
            cartId,
            ownerToken,
            destinationCountry,
            forceNewSnapshot: true,
            allowVerifiedServerKeys: false,
          }
        )
        nextMetadata = validated.canonicalMetadata
      } else {
        // Quantity-only update still re-validates existing metadata fail-closed
        await validateAndSnapshotPersonalisation(
          req.scope,
          line.variant_id,
          line.metadata ?? undefined,
          {
            cartId,
            ownerToken,
            destinationCountry,
            forceNewSnapshot: false,
            allowVerifiedServerKeys: true,
          }
        )
      }
    }

    await updateLineItemInCartWorkflow(req.scope).run({
      input: {
        cart_id: cartId,
        item_id: lineId,
        update: {
          ...(parsed.quantity !== undefined ? { quantity: parsed.quantity } : {}),
          ...(nextMetadata !== undefined ? { metadata: nextMetadata } : {}),
        },
      },
    })

    // Recompute server-authoritative quantity price breaks across remaining cart lines
    await repriceCartQuantityBreaks(req.scope, cartId)
  } catch (err) {
    if (err instanceof MedusaError || MedusaError.isMedusaError(err)) {
      const mErr = err as MedusaError
      const status = mErr.type === MedusaError.Types.NOT_FOUND ? 404 : 400
      res.status(status).json({ error: mErr.message })
      return
    }
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      error?: (msg: string) => void
    }
    logger.error?.(`POST /store/pod/carts/${cartId}/items/${lineId} failed: ${err instanceof Error ? err.stack || err.message : String(err)}`)
    res.status(500).json({ error: "Could not update cart item." })
    return
  }

  const updated = await retrieveBackendCartWithTotals(req.scope, cartId, destinationCountry)
  if (!updated) {
    res.status(500).json({ error: "Could not load updated cart." })
    return
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(200).json(updated)
}

/**
 * Removes one line, then reprices quantity breaks for the lines that remain (a break that
 * depended on the removed line's quantity no longer applies) and recomputes promotions,
 * shipping and the payment amount. Medusa's own DELETE /store/carts/:id/line-items/:lineId
 * does not know about quantity breaks, so the storefront deletes through this route.
 */
export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  const cartId = String(req.params?.id || "").trim()
  const lineId = String(req.params?.lineId || "").trim()
  if (!SAFE_CART_ID.test(cartId) || !SAFE_LINE_ID.test(lineId)) {
    res.status(400).json({ error: "Invalid cart or line item id." })
    return
  }

  const rawCountry = typeof req.query?.country === "string" ? req.query.country.trim() : null
  const existing = await retrieveBackendCartWithTotals(req.scope, cartId, rawCountry)
  if (!existing) {
    res.status(404).json({ error: "Cart not found." })
    return
  }
  const line = (existing.cart.items || []).find((li) => li.id === lineId)
  if (!line) {
    res.status(404).json({ error: "Cart line item not found." })
    return
  }
  const destinationCountry = resolveCartCountryFromRegion(existing.cart, rawCountry)

  try {
    await deleteLineItemsWorkflow(req.scope).run({
      input: { cart_id: cartId, ids: [lineId] },
    })
    await repriceCartQuantityBreaks(req.scope, cartId)
  } catch (err) {
    if (err instanceof MedusaError || MedusaError.isMedusaError(err)) {
      const mErr = err as MedusaError
      const status = mErr.type === MedusaError.Types.NOT_FOUND ? 404 : 400
      res.status(status).json({ error: mErr.message })
      return
    }
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      error?: (msg: string) => void
    }
    logger.error?.(`DELETE /store/pod/carts/${cartId}/items/${lineId} failed: ${err instanceof Error ? err.stack || err.message : String(err)}`)
    res.status(500).json({ error: "Could not remove cart item." })
    return
  }

  const updated = await retrieveBackendCartWithTotals(req.scope, cartId, destinationCountry)
  if (!updated) {
    res.status(500).json({ error: "Could not load updated cart." })
    return
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(200).json(updated)
}
