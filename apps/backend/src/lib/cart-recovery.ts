import type { MedusaContainer } from "@medusajs/framework/types"
import { PromotionActions } from "@medusajs/framework/utils"
import {
  addToCartWorkflow,
  createCartWorkflow,
  updateCartPromotionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { isPlainObject } from "@pod-store/personalizer"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import {
  extractPhotoUploadIdsFromMetadata,
  validateAndSnapshotPersonalisation,
} from "../workflows/hooks/validate-personalisation"
import {
  CART_CHECKOUT_SECRET_METADATA_KEY,
  generateCheckoutSecret,
  hashCheckoutSecret,
} from "./cart-checkout-secret"
import { type BackendCartLineItem, retrieveBackendCartWithTotals } from "./cart-quote"
import { verifyEmailLink } from "./email-link-token"
import { repriceCartQuantityBreaks } from "./quantity-breaks"
import { resolvePgConnectionOptional } from "./upload-attachments"

export const RECOVERED_FROM_METADATA_KEY = "_recovered_from"

export interface SkippedRecoveryLine {
  title: string
  reason: "photo" | "unavailable"
}

export type CartRecoveryResult =
  | { status: "invalid" | "expired" | "unavailable" }
  /** The browser already holds this cart, or one restored from this same link. */
  | { status: "current" }
  | { status: "ready" }
  | {
      status: "restored"
      cart_id: string
      checkout_secret: string
      skipped: SkippedRecoveryLine[]
    }

/** Only what the shopper chose for the item. Nothing server-managed is carried over. */
export function copyableLineMetadata(
  metadata: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!isPlainObject(metadata) || !isPlainObject(metadata._data)) return undefined
  return {
    _template: metadata._template,
    _config: metadata._config,
    _data: metadata._data,
  }
}

/**
 * Opens an emailed cart link. The original cart id is as good as a key to that checkout
 * (it answers with the email and shipping address), so it never leaves the server. The
 * holder gets a new guest cart with the same lines and its own checkout secret: no email,
 * no address, no link to the old cart or to any order made from it.
 *
 * Lines with an uploaded photo are not copied. The photo is private to the browser that
 * uploaded it, and an emailed link can be forwarded.
 */
export async function recoverCart(
  container: MedusaContainer,
  input: {
    token: unknown
    mode: "check" | "restore"
    currentCartId?: string | null
    nowMs?: number
  }
): Promise<CartRecoveryResult> {
  const nowMs = input.nowMs ?? Date.now()
  const verified = verifyEmailLink("cart-recovery", input.token, { nowMs })
  if (!verified.ok) return { status: verified.reason }

  const pg = resolvePgConnectionOptional(container)
  if (!pg) throw new Error("Database connection is required to recover a cart.")
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const reminder = (await podService.listPodCartReminders({ id: verified.id }, { take: 1 }))[0]
  if (!reminder) return { status: "unavailable" }

  // Ordered, paid or deleted carts are gone for link holders. One answer for all of them.
  const open = await pg.raw(
    `select c."id", c."region_id" from "cart" c
     where c."id" = ? and c."deleted_at" is null and c."completed_at" is null
       and not exists (select 1 from "order_cart" oc where oc."cart_id" = c."id" and oc."deleted_at" is null)
       and not exists (
         select 1 from "cart_payment_collection" cpc
         join "payment_collection" pc on pc."id" = cpc."payment_collection_id"
         where cpc."cart_id" = c."id" and cpc."deleted_at" is null and pc."deleted_at" is null
           and pc."status" in ('authorized', 'partially_authorized', 'partially_captured', 'completed')
       )
     limit 1`,
    [reminder.cart_id]
  )
  const source = open.rows?.[0]
  if (!source) return { status: "unavailable" }

  if (input.currentCartId) {
    if (input.currentCartId === reminder.cart_id) return { status: "current" }
    const current = await pg.raw(
      `select 1 from "cart" c where c."id" = ? and c."deleted_at" is null and c."completed_at" is null
         and c."metadata"->>'${RECOVERED_FROM_METADATA_KEY}' = ?
         and exists (select 1 from "cart_line_item" li where li."cart_id" = c."id" and li."deleted_at" is null)
       limit 1`,
      [input.currentCartId, reminder.id]
    )
    if (current.rows?.length) return { status: "current" }
  }

  const loaded = await retrieveBackendCartWithTotals(container, reminder.cart_id)
  const lines = loaded?.cart.items || []
  if (!loaded || lines.length === 0 || typeof source.region_id !== "string") {
    return { status: "unavailable" }
  }
  if (input.mode === "check") return { status: "ready" }

  const checkoutSecret = generateCheckoutSecret()
  const { result: created } = await createCartWorkflow(container).run({
    input: {
      region_id: source.region_id,
      metadata: {
        [CART_CHECKOUT_SECRET_METADATA_KEY]: hashCheckoutSecret(checkoutSecret),
        [RECOVERED_FROM_METADATA_KEY]: reminder.id,
      },
    },
  })

  const skipped: SkippedRecoveryLine[] = []
  let added = 0
  for (const line of lines) {
    const outcome = await copyLine(container, created.id, loaded.totals.country, line)
    if (outcome === "added") added += 1
    else skipped.push({ title: line.title, reason: outcome })
  }

  if (added > 0) {
    await repriceCartQuantityBreaks(container, created.id)
    if (loaded.totals.promo_codes.length > 0) {
      try {
        await updateCartPromotionsWorkflow(container).run({
          input: {
            cart_id: created.id,
            promo_codes: loaded.totals.promo_codes,
            action: PromotionActions.ADD,
          },
        })
      } catch {
        // The code ended since the email was sent; the cart page shows the real total.
      }
    }
  }
  if (!reminder.recovered_at) {
    await podService.updatePodCartReminders({ id: reminder.id, recovered_at: new Date(nowMs) })
  }
  return { status: "restored", cart_id: created.id, checkout_secret: checkoutSecret, skipped }
}

async function copyLine(
  container: MedusaContainer,
  cartId: string,
  destinationCountry: string,
  line: BackendCartLineItem
): Promise<"added" | SkippedRecoveryLine["reason"]> {
  if (!line.variant_id) return "unavailable"
  if (extractPhotoUploadIdsFromMetadata(line.metadata).length > 0) return "photo"
  try {
    const validated = await validateAndSnapshotPersonalisation(
      container,
      line.variant_id,
      copyableLineMetadata(line.metadata),
      { cartId, destinationCountry, forceNewSnapshot: true, allowVerifiedServerKeys: false }
    )
    await addToCartWorkflow(container).run({
      input: {
        cart_id: cartId,
        items: [
          {
            variant_id: line.variant_id,
            quantity: Number(line.quantity),
            ...(validated.canonicalMetadata ? { metadata: validated.canonicalMetadata } : {}),
          },
        ],
      },
    })
    return "added"
  } catch {
    return "unavailable"
  }
}
