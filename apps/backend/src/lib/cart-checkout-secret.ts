import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { queryOrderById } from "./order-confirmation-builder"
import type { QueryGraphLike } from "./pagination"
import { resolvePgConnectionOptional } from "./upload-attachments"

export const CART_CHECKOUT_SECRET_METADATA_KEY = "_checkout_secret_hash"
export const CART_CHECKOUT_SECRET_HEADER = "x-cart-checkout-secret"
export const CART_REFRESH_REQUIRED_CODE = "CART_REFRESH_REQUIRED"
export const CART_REFRESH_REQUIRED_ERROR =
  "Your cart session needs to be refreshed before checkout. Please refresh your cart to continue."

export const GENERIC_ORDER_ACCESS_DENIED =
  "We could not verify access to this checkout session."

const CHECKOUT_SECRET_RE = /^[a-f0-9]{32,128}$/i
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i

export function generateCheckoutSecret(): string {
  return randomBytes(32).toString("hex")
}

export function hashCheckoutSecret(secret: string): string {
  return createHash("sha256").update(secret.trim(), "utf8").digest("hex")
}

export function isValidCheckoutSecret(raw: unknown): raw is string {
  return typeof raw === "string" && CHECKOUT_SECRET_RE.test(raw.trim())
}

export function verifyCheckoutSecret(rawSecret: unknown, expectedHash: unknown): boolean {
  if (!isValidCheckoutSecret(rawSecret)) return false
  if (typeof expectedHash !== "string" || !SHA256_HEX_RE.test(expectedHash.trim())) {
    return false
  }
  const actualBuf = Buffer.from(hashCheckoutSecret(rawSecret), "hex")
  const expectedBuf = Buffer.from(expectedHash.trim().toLowerCase(), "hex")
  if (actualBuf.length !== expectedBuf.length) return false
  return timingSafeEqual(actualBuf, expectedBuf)
}

export function extractCheckoutSecretFromRequest(
  headers: Record<string, string | string[] | undefined>,
  body?: Record<string, unknown> | null
): string | null {
  const rawHeader = headers[CART_CHECKOUT_SECRET_HEADER]
  const fromHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  if (typeof fromHeader === "string" && fromHeader.trim()) {
    return fromHeader.trim()
  }
  if (body && typeof body.checkout_secret === "string" && body.checkout_secret.trim()) {
    return body.checkout_secret.trim()
  }
  return null
}

export interface CartOwnershipRecord {
  id: string
  customer_id: string | null
  customer_has_account: boolean | null
  checkout_secret_hash: string | null
}

export interface OrderOwnershipRecord {
  id: string
  customer_id: string | null
  customer_has_account: boolean | null
  email: string | null
}

function isAccountOwnedCustomer(
  customerId: string | null,
  customerHasAccount: boolean | null
): boolean {
  // In Medusa 2.x, guest checkouts create a `customer` row with `has_account = false`.
  // Only `has_account !== false` with a non-null customer_id represents a registered customer account.
  return Boolean(customerId) && customerHasAccount !== false
}

function readSecretHashFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null
  const val = (metadata as Record<string, unknown>)[CART_CHECKOUT_SECRET_METADATA_KEY]
  return typeof val === "string" && val.trim() ? val.trim() : null
}

/**
 * Loads cart ownership and checkout secret hash.
 * Throws on any database/query failure so callers fail closed.
 */
export async function loadCartOwnershipRecord(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string
): Promise<CartOwnershipRecord | null> {
  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const res = await pg.raw(
      `select c."id", c."customer_id", c."metadata", cu."has_account" as "customer_has_account"
       from "cart" c
       left join "customer" cu on cu."id" = c."customer_id" and cu."deleted_at" is null
       where c."id" = ? and c."deleted_at" is null
       limit 1`,
      [cartId]
    )
    const row = res.rows?.[0]
    if (!row) return null
    return {
      id: String(row.id),
      customer_id:
        typeof row.customer_id === "string" && row.customer_id.trim()
          ? row.customer_id.trim()
          : null,
      customer_has_account:
        typeof row.customer_has_account === "boolean" ? row.customer_has_account : null,
      checkout_secret_hash: readSecretHashFromMetadata(row.metadata),
    }
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "cart",
    fields: ["id", "customer_id", "metadata"],
    filters: { id: cartId },
  })
  const row = (data as Array<{ id: string; customer_id?: string | null; metadata?: unknown }>)[0]
  if (!row) return null
  return {
    id: String(row.id),
    customer_id:
      typeof row.customer_id === "string" && row.customer_id.trim()
        ? row.customer_id.trim()
        : null,
    customer_has_account: null,
    checkout_secret_hash: readSecretHashFromMetadata(row.metadata),
  }
}

/**
 * Loads order ownership (`customer_id`, `customer_has_account`, `email`).
 * Throws on any database/query failure so callers fail closed.
 */
export async function loadOrderOwnershipRecord(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<OrderOwnershipRecord | null> {
  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const res = await pg.raw(
      `select o."id", o."customer_id", o."email", cu."has_account" as "customer_has_account"
       from "order" o
       left join "customer" cu on cu."id" = o."customer_id" and cu."deleted_at" is null
       where o."id" = ? and o."deleted_at" is null
       limit 1`,
      [orderId]
    )
    const row = res.rows?.[0]
    if (!row) return null
    return {
      id: String(row.id),
      customer_id:
        typeof row.customer_id === "string" && row.customer_id.trim()
          ? row.customer_id.trim()
          : null,
      customer_has_account:
        typeof row.customer_has_account === "boolean" ? row.customer_has_account : null,
      email: typeof row.email === "string" && row.email.trim() ? row.email.trim() : null,
    }
  }

  const orderRow = await queryOrderById(container, orderId)
  if (!orderRow) return null
  return {
    id: String(orderRow.id),
    customer_id:
      typeof orderRow.customer_id === "string" && orderRow.customer_id.trim()
        ? orderRow.customer_id.trim()
        : null,
    customer_has_account: null,
    email: typeof orderRow.email === "string" && orderRow.email.trim() ? orderRow.email.trim() : null,
  }
}

export type OwnershipCheckResult =
  | { ok: true; orderEmail?: string | null }
  | { ok: false; statusCode: 403 | 404 | 409; error: string; code?: string }

/**
 * Verifies ownership before completing an active cart (no order yet).
 * Requires a valid checkout_secret matching cart metadata hash, and ensures
 * customer-owned carts cannot be completed by another customer or a guest.
 * Legacy guest carts created before T16 (lacking `_checkout_secret_hash`) are
 * refused with `CART_REFRESH_REQUIRED` so the storefront can recreate the cart
 * with the same lines.
 * Fails closed on any query error.
 */
export async function verifyCartCompletionOwnership(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    cartId: string
    signedInCustomerId: string | null
    checkoutSecret: string | null
  }
): Promise<OwnershipCheckResult> {
  let cart: CartOwnershipRecord | null
  try {
    cart = await loadCartOwnershipRecord(container, input.cartId)
  } catch {
    return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
  }

  if (!cart) {
    return { ok: false, statusCode: 404, error: "Cart not found." }
  }

  if (isAccountOwnedCustomer(cart.customer_id, cart.customer_has_account)) {
    if (!input.signedInCustomerId || cart.customer_id !== input.signedInCustomerId) {
      return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
    }
  }

  if (!cart.checkout_secret_hash) {
    if (!input.signedInCustomerId) {
      return {
        ok: false,
        statusCode: 409,
        code: CART_REFRESH_REQUIRED_CODE,
        error: CART_REFRESH_REQUIRED_ERROR,
      }
    }
    return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
  }

  if (!verifyCheckoutSecret(input.checkoutSecret, cart.checkout_secret_hash)) {
    return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
  }

  return { ok: true }
}

/**
 * Verifies ownership on the "cart already produced an order" recovery branch.
 * Owner means:
 * - For a customer-owned order: the signed-in customer whose id matches `order.customer_id`
 *   (and if a checkout secret is supplied, it must match the cart's stored hash).
 * - For a guest order (`order.customer_id` is null): a request carrying the cart's valid
 *   `checkout_secret` matching `cart.metadata._checkout_secret_hash`.
 * Fails closed on any ownership query error or missing record.
 */
export async function verifyCompletedOrderRecoveryOwnership(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    cartId: string
    orderId: string
    signedInCustomerId: string | null
    checkoutSecret: string | null
  }
): Promise<OwnershipCheckResult> {
  let order: OrderOwnershipRecord | null
  let cart: CartOwnershipRecord | null
  try {
    ;[order, cart] = await Promise.all([
      loadOrderOwnershipRecord(container, input.orderId),
      loadCartOwnershipRecord(container, input.cartId),
    ])
  } catch {
    return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
  }

  if (!order) {
    return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
  }

  const secretValid = cart
    ? verifyCheckoutSecret(input.checkoutSecret, cart.checkout_secret_hash)
    : false

  if (isAccountOwnedCustomer(order.customer_id, order.customer_has_account)) {
    if (!input.signedInCustomerId || input.signedInCustomerId !== order.customer_id) {
      return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
    }
    // If a secret was sent, reject a wrong secret
    if (input.checkoutSecret !== null && !secretValid) {
      return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
    }
    return { ok: true, orderEmail: order.email }
  }

  // Guest order: must present the cart's matching checkout_secret
  if (!secretValid) {
    return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
  }

  return { ok: true, orderEmail: order.email }
}
