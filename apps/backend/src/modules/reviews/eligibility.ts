import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export interface OrderEligibilityCandidate {
  id: string
  customer_id?: string | null
  display_id?: number | string | null
  email?: string | null
  fulfillment_status?: string | null
  status?: string | null
  metadata?: Record<string, unknown> | null
  fulfillments?: Array<{
    delivered_at?: string | Date | null
    canceled_at?: string | Date | null
    items?: Array<{
      line_item_id?: string | null
      quantity?: number | null
    }> | null
  }> | null
  items?: Array<{
    id: string
    product_id?: string | null
    product_handle?: string | null
    product_title?: string | null
    title?: string | null
    variant?: {
      product?: {
        id?: string | null
        handle?: string | null
        title?: string | null
      } | null
    } | null
  }> | null
}

export interface ReviewEligibilityResult {
  eligible: boolean
  reason?:
    | "invalid_input"
    | "order_not_found"
    | "email_mismatch"
    | "not_delivered"
    | "product_not_in_order"
    | "already_reviewed"
  message: string
  match?: {
    order_id: string
    order_line_id: string
    product_id: string
    product_handle: string
    product_title: string
    customer_email: string
  }
}

export function normalizeOrderNumberInput(raw: string): {
  raw: string
  displayId: number | null
  orderId: string | null
} {
  const trimmed = raw.trim()
  if (!trimmed) return { raw: "", displayId: null, orderId: null }
  const cleaned = trimmed.replace(/^#/, "").trim()
  if (/^\d{1,12}$/.test(cleaned)) {
    return { raw: trimmed, displayId: Number.parseInt(cleaned, 10), orderId: null }
  }
  if (/^order_[a-zA-Z0-9]{6,64}$/.test(cleaned)) {
    return { raw: trimmed, displayId: null, orderId: cleaned }
  }
  return { raw: trimmed, displayId: null, orderId: null }
}

/**
 * Determine which specific order line items have been delivered.
 * A delivered mug never makes an unshipped canvas on the same order reviewable.
 */
export function getDeliveredOrderLineIds(
  order: OrderEligibilityCandidate,
  deliveredLineIdsFromFulfil?: ReadonlySet<string> | null
): Set<string> {
  const delivered = new Set<string>()
  if (order.status === "canceled") return delivered

  if (deliveredLineIdsFromFulfil) {
    for (const id of deliveredLineIdsFromFulfil) {
      if (id) delivered.add(id)
    }
  }

  if (Array.isArray(order.fulfillments)) {
    for (const f of order.fulfillments) {
      if (!f || f.canceled_at || !f.delivered_at) continue
      const items = Array.isArray(f.items) ? f.items : []
      for (const fi of items) {
        const lineId = typeof fi?.line_item_id === "string" ? fi.line_item_id.trim() : ""
        const qty = fi?.quantity === undefined || fi?.quantity === null ? 1 : Number(fi.quantity)
        if (lineId && Number.isFinite(qty) && qty > 0) {
          delivered.add(lineId)
        }
      }
    }
  }

  return delivered
}

export function isOrderLineDelivered(
  order: OrderEligibilityCandidate,
  orderLineId: string,
  deliveredLineIdsFromFulfil?: ReadonlySet<string> | null
): boolean {
  if (!orderLineId) return false
  return getDeliveredOrderLineIds(order, deliveredLineIdsFromFulfil).has(orderLineId)
}

export function evaluateOrderReviewEligibility(input: {
  order: OrderEligibilityCandidate | null
  email?: string | null
  authenticatedCustomerId?: string | null
  productHandle?: string | null
  productId?: string | null
  deliveredLineIds?: ReadonlySet<string> | null
  alreadyReviewedLineIds?: ReadonlySet<string>
}): ReviewEligibilityResult {
  const authCustomerId = (input.authenticatedCustomerId || "").trim()
  const cleanEmail = (input.email || "").trim().toLowerCase()

  const isAuthenticatedOwner = Boolean(
    authCustomerId && input.order?.customer_id && input.order.customer_id === authCustomerId
  )

  if (!isAuthenticatedOwner) {
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return {
        eligible: false,
        reason: "invalid_input",
        message: "Enter the email address used on your order.",
      }
    }
  }

  if (!input.order) {
    return {
      eligible: false,
      reason: "order_not_found",
      message:
        "Reviews are from verified buyers only. We could not match that order number and email to a delivered order for this item.",
    }
  }

  const orderEmail = String(input.order.email || "").trim().toLowerCase()
  if (!isAuthenticatedOwner) {
    if (!orderEmail || orderEmail !== cleanEmail) {
      return {
        eligible: false,
        reason: "email_mismatch",
        message:
          "Reviews are from verified buyers only. We could not match that order number and email to a delivered order for this item.",
      }
    }
  }

  const targetHandle = input.productHandle?.trim().toLowerCase() || ""
  const targetId = input.productId?.trim() || ""
  const items = Array.isArray(input.order.items) ? input.order.items : []

  const matchingLines = items.filter((li) => {
    const pid = li.product_id || li.variant?.product?.id || ""
    const handle = (li.product_handle || li.variant?.product?.handle || "").toLowerCase()
    if (targetId && pid === targetId) return true
    if (targetHandle && handle === targetHandle) return true
    if (!targetId && !targetHandle && (pid || handle)) return true
    return false
  })

  if (matchingLines.length === 0) {
    return {
      eligible: false,
      reason: "product_not_in_order",
      message:
        "Reviews are from verified buyers only. That order does not contain this item.",
    }
  }

  const deliveredSet = getDeliveredOrderLineIds(input.order, input.deliveredLineIds)
  const deliveredMatchingLines = matchingLines.filter((li) => deliveredSet.has(li.id))

  if (deliveredMatchingLines.length === 0) {
    return {
      eligible: false,
      reason: "not_delivered",
      message:
        "Reviews open once this item has been delivered. Check back after your package arrives.",
    }
  }

  const reviewedSet = input.alreadyReviewedLineIds ?? new Set<string>()
  const unreviewed = deliveredMatchingLines.find((li) => !reviewedSet.has(li.id))
  if (!unreviewed) {
    return {
      eligible: false,
      reason: "already_reviewed",
      message: "A review has already been submitted for this item on that order.",
    }
  }

  const pid = unreviewed.product_id || unreviewed.variant?.product?.id || targetId
  const handle = unreviewed.product_handle || unreviewed.variant?.product?.handle || targetHandle
  const title =
    unreviewed.product_title ||
    unreviewed.variant?.product?.title ||
    unreviewed.title ||
    handle

  return {
    eligible: true,
    message: "Order verified. You can write your review below.",
    match: {
      order_id: input.order.id,
      order_line_id: unreviewed.id,
      product_id: pid,
      product_handle: handle,
      product_title: title,
      customer_email: orderEmail || cleanEmail,
    },
  }
}

export const VOTER_COOKIE_NAME = "pod_voter"

function getVoterSigningSecret(
  secretOverride?: string,
  env: Record<string, string | undefined> = process.env
): string {
  const secret = (
    secretOverride ||
    env.REVIEW_TOKEN_SECRET ||
    env.COOKIE_SECRET ||
    env.JWT_SECRET ||
    ""
  ).trim()
  if (!secret) {
    throw new Error("Missing REVIEW_TOKEN_SECRET, COOKIE_SECRET, or JWT_SECRET for voter signing.")
  }
  return secret
}

/**
 * Issue a server-signed voter cookie value: "<voterId>.<hmacHex>".
 */
export function issueSignedVoterCookie(
  secretOverride?: string,
  env: Record<string, string | undefined> = process.env
): { cookieValue: string; voterId: string } {
  const voterId = randomBytes(16).toString("hex")
  const secret = getVoterSigningSecret(secretOverride, env)
  const sig = createHmac("sha256", secret).update(`voter:${voterId}`, "utf8").digest("hex")
  return {
    voterId,
    cookieValue: `${voterId}.${sig}`,
  }
}

/**
 * Verify a server-signed voter cookie value. Returns the voterId if valid, or null if unsigned/tampered.
 */
export function verifySignedVoterCookie(
  rawValue: string | null | undefined,
  secretOverride?: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (typeof rawValue !== "string") return null
  const trimmed = rawValue.trim()
  const dotIdx = trimmed.indexOf(".")
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf(".")) return null
  const voterId = trimmed.slice(0, dotIdx)
  const sigHex = trimmed.slice(dotIdx + 1)
  if (!/^[a-f0-9]{16,64}$/.test(voterId) || !/^[a-f0-9]{64}$/.test(sigHex)) {
    return null
  }
  let secret: string
  try {
    secret = getVoterSigningSecret(secretOverride, env)
  } catch {
    return null
  }
  const expected = createHmac("sha256", secret).update(`voter:${voterId}`, "utf8").digest("hex")
  const a = Buffer.from(sigHex, "hex")
  const b = Buffer.from(expected, "hex")
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  return voterId
}

export function hashVoterSessionToken(rawToken: string, secretOverride?: string): string {
  const secret = getVoterSigningSecret(secretOverride)
  return createHmac("sha256", secret).update(rawToken.trim(), "utf8").digest("hex")
}

export function hashCustomerVoterId(customerId: string, secretOverride?: string): string {
  const secret = getVoterSigningSecret(secretOverride)
  return createHmac("sha256", secret).update(`customer:${customerId.trim()}`, "utf8").digest("hex")
}

export interface HelpfulVoteRepository {
  hasVote(reviewId: string, voterHash: string): Promise<boolean>
  createVote(reviewId: string, voterHash: string): Promise<void>
  countVotes(reviewId: string): Promise<number>
}

export async function recordUniqueHelpfulVote(
  repo: HelpfulVoteRepository,
  reviewId: string,
  voterHash: string
): Promise<{ added: boolean; already_voted: boolean; helpful_count: number }> {
  const exists = await repo.hasVote(reviewId, voterHash)
  if (exists) {
    const count = await repo.countVotes(reviewId)
    return { added: false, already_voted: true, helpful_count: count }
  }
  try {
    await repo.createVote(reviewId, voterHash)
    const count = await repo.countVotes(reviewId)
    return { added: true, already_voted: false, helpful_count: count }
  } catch {
    // Unique constraint race on (review_id, voter_hash)
    const count = await repo.countVotes(reviewId)
    return { added: false, already_voted: true, helpful_count: count }
  }
}
