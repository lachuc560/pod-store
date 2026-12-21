import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { addToCartWorkflow, updateCartWorkflow } from "@medusajs/medusa/core-flows"
import {
  isPlainObject,
  MAX_CART_BATCH_LINES,
  MAX_LINE_QUANTITY,
} from "@pod-store/personalizer"
import {
  resolveCartCountryFromRegion,
  retrieveBackendCartWithTotals,
} from "../../../../../../lib/cart-quote"
import { findMergedQuantityOverCap } from "../../../../../../lib/qty-line-cap"
import { repriceCartQuantityBreaks } from "../../../../../../lib/quantity-breaks"
import { extractOwnerTokenFromHeaders } from "../../../../../../lib/upload-security"
import { validateAndSnapshotPersonalisation } from "../../../../../../workflows/hooks/validate-personalisation"

const SAFE_CART_ID = /^cart_[a-zA-Z0-9]{10,64}$/
const SAFE_VARIANT_ID = /^variant_[a-zA-Z0-9]{6,64}$/

export interface ParsedAddItem {
  variant_id: string
  quantity: number
  metadata?: Record<string, unknown>
}

export function parseBatchAddBody(
  body: unknown
):
  | {
      ok: true
      items: ParsedAddItem[]
      country?: string
      preferred_shipping_code?: "standard" | "premium"
    }
  | { ok: false; error: string } {
  if (!isPlainObject(body)) {
    return { ok: false, error: "Request body must be a JSON object." }
  }
  const rawItems = body.items
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, error: "items must be a non-empty array." }
  }
  if (rawItems.length > MAX_CART_BATCH_LINES) {
    return {
      ok: false,
      error: `A single cart request can add at most ${MAX_CART_BATCH_LINES} lines.`,
    }
  }

  const parsed: ParsedAddItem[] = []
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry = rawItems[i]
    if (!isPlainObject(entry)) {
      return { ok: false, error: `items[${i}] must be an object.` }
    }
    const vid = typeof entry.variant_id === "string" ? entry.variant_id.trim() : ""
    if (!vid || (!SAFE_VARIANT_ID.test(vid) && !/^[a-zA-Z0-9_-]{3,80}$/.test(vid))) {
      return { ok: false, error: `items[${i}].variant_id is required.` }
    }
    const qty = entry.quantity
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > MAX_LINE_QUANTITY) {
      return {
        ok: false,
        error: `items[${i}].quantity must be a whole number between 1 and ${MAX_LINE_QUANTITY}.`,
      }
    }
    let metadata: Record<string, unknown> | undefined
    if (entry.metadata !== undefined && entry.metadata !== null) {
      if (!isPlainObject(entry.metadata)) {
        return { ok: false, error: `items[${i}].metadata must be an object.` }
      }
      metadata = entry.metadata
    }
    parsed.push({ variant_id: vid, quantity: qty, ...(metadata ? { metadata } : {}) })
  }

  let country: string | undefined
  if (body.country !== undefined) {
    if (typeof body.country !== "string" || !/^[A-Za-z]{2}$/.test(body.country.trim())) {
      return { ok: false, error: "country must be a 2-letter ISO country code." }
    }
    country = body.country.trim().toUpperCase()
  }

  let preferredShippingCode: "standard" | "premium" | undefined
  if (body.preferred_shipping_code !== undefined && body.preferred_shipping_code !== null) {
    const rawPref = String(body.preferred_shipping_code).trim().toLowerCase()
    if (rawPref === "standard" || rawPref === "premium") {
      preferredShippingCode = rawPref
    }
  }

  return {
    ok: true,
    items: parsed,
    country,
    ...(preferredShippingCode ? { preferred_shipping_code: preferredShippingCode } : {}),
  }
}


export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const cartId = String(req.params?.id || "").trim()
  if (!SAFE_CART_ID.test(cartId)) {
    res.status(400).json({ error: "Invalid cart id." })
    return
  }

  const parsed = parseBatchAddBody(req.body)
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error })
    return
  }

  const existing = await retrieveBackendCartWithTotals(req.scope, cartId, parsed.country)
  if (!existing) {
    res.status(404).json({ error: "Cart not found." })
    return
  }

  const ownerToken = extractOwnerTokenFromHeaders(req.headers)
  const destinationCountry = resolveCartCountryFromRegion(existing.cart, parsed.country)

  // Validate ALL items in the batch first so a failing line aborts the whole batch (all-or-nothing)
  const preparedItems: Array<{
    variant_id: string
    quantity: number
    metadata?: Record<string, unknown>
  }> = []

  try {
    for (const item of parsed.items) {
      const validated = await validateAndSnapshotPersonalisation(
        req.scope,
        item.variant_id,
        item.metadata,
        {
          cartId,
          ownerToken,
          destinationCountry,
          forceNewSnapshot: true,
          allowVerifiedServerKeys: false,
        }
      )
      preparedItems.push({
        variant_id: item.variant_id,
        quantity: item.quantity,
        ...(validated.canonicalMetadata ? { metadata: validated.canonicalMetadata } : {}),
      })
    }

    // The per-line cap applies to the line after Medusa merges the add into it.
    const overCap = findMergedQuantityOverCap(existing.cart.items || [], preparedItems)
    if (overCap) {
      res.status(400).json({
        error: `You can order at most ${MAX_LINE_QUANTITY} of one item on a line. This add would make it ${overCap.quantity}.`,
      })
      return
    }

    await addToCartWorkflow(req.scope).run({
      input: {
        cart_id: cartId,
        items: preparedItems,
      },
    })

    // Server-authoritative quantity price breaks (never trusts any client price)
    await repriceCartQuantityBreaks(req.scope, cartId)

    if (parsed.preferred_shipping_code) {
      try {
        await updateCartWorkflow(req.scope).run({
          input: {
            id: cartId,
            metadata: {
              preferred_shipping_code: parsed.preferred_shipping_code,
            },
          },
        })
      } catch {
        // Non-fatal preference metadata update
      }
    }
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
    logger.error?.(`POST /store/pod/carts/${cartId}/items failed: ${err instanceof Error ? err.stack || err.message : String(err)}`)
    res.status(500).json({ error: "Could not add items to cart." })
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
