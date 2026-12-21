import { errorMessage } from "../../lib/error-message"
import { randomBytes } from "node:crypto"
import type { INotificationModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { QueryGraphLike } from "../../lib/pagination"
import { resolveStoreName, resolveStoreUrl } from "../../lib/store-url"
import {
  type KnexQueryLike,
  resolvePgConnectionOptional,
} from "../../lib/upload-attachments"
import { FULFIL_MODULE } from "../fulfil"
import type FulfilModuleService from "../fulfil/service"
import { REVIEWS_MODULE } from "."
import {
  evaluateOrderReviewEligibility,
  normalizeOrderNumberInput,
  type OrderEligibilityCandidate,
} from "./eligibility"
import { renderReviewInviteEmailHtml } from "./invite-email"
import type ReviewsModuleService from "./service"
import { signReviewToken } from "./signed-link"

export const REVIEW_INVITE_REQUEST_KIND = "review_invite_request" as const
export const REVIEW_INVITE_REQUEST_ID = "review_invite_request" as const
export const REVIEW_INVITE_REQUEST_ENQUEUED_EVENT = "pod.review_invite_request.enqueued" as const
export const INVITE_TTL_SECONDS = 30 * 24 * 60 * 60 // 30 days

export interface ReviewInviteRequestPayload {
  kind: typeof REVIEW_INVITE_REQUEST_KIND
  order_number: string
  email: string
  product_handle?: string
  product_id?: string
  requested_at: string
}

interface OutboxRowLike {
  id: string
  request_id: string
  order_id: string
  tracking_number: string
  customer_email: string
  payload_json: Record<string, unknown>
  status: string
  attempts: number
  max_attempts: number
  next_attempt_at?: Date | string | null
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { code?: string; message?: string; cause?: { code?: string } }
  if (e.code === "23505" || e.cause?.code === "23505") return true
  if (typeof e.message === "string" && /unique|duplicate key/i.test(e.message)) return true
  return false
}

function resolveOptionalFulfilService(
  scope: Pick<MedusaContainer, "resolve">
): FulfilModuleService | null {
  try {
    return scope.resolve(FULFIL_MODULE) as FulfilModuleService
  } catch {
    return null
  }
}

async function resolveDeliveredLineIdsFromFulfil(
  scope: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<Set<string>> {
  const delivered = new Set<string>()
  const fulfilService = resolveOptionalFulfilService(scope)
  if (!fulfilService) return delivered
  if (
    typeof fulfilService.listFulfilOrderLines !== "function" ||
    typeof fulfilService.listFulfilRequests !== "function"
  ) {
    return delivered
  }
  const [lines, requests] = await Promise.all([
    fulfilService.listFulfilOrderLines({ order_id: orderId }, { take: 200 }),
    fulfilService.listFulfilRequests({ order_id: orderId }, { take: 200 }),
  ])
  const deliveredRequestIds = new Set<string>()
  for (const r of requests || []) {
    const status = String(r.status || "").toLowerCase()
    if (status === "delivered" || (r.delivered_at && status !== "cancelled")) {
      deliveredRequestIds.add(r.id)
    }
  }
  for (const line of lines || []) {
    if (line.cancelled) continue
    if (line.request_id && deliveredRequestIds.has(line.request_id) && line.order_line_item_id) {
      delivered.add(line.order_line_item_id)
    }
  }
  return delivered
}

/**
 * Get or create an active review invite for a delivered order line using an atomic upsert
 * on the unique `order_line_id` index (`IDX_pod_review_invite_order_line_id_unique`).
 * Never invalidates an existing unused invite that has not expired.
 */
export async function getOrCreateStableReviewInvite(
  reviewsService: ReviewsModuleService,
  match: {
    order_id: string
    order_line_id: string
    product_id: string
    product_handle: string
    product_title: string
    customer_email: string
  },
  nowMs = Date.now(),
  pg?: KnexQueryLike | null
): Promise<{ inviteId: string; token: string; tokenHash: string; expiresAt: Date; reused: boolean }> {
  const nowDate = new Date(nowMs)
  const proposedId = `revinv_${nowMs.toString(36)}_${randomBytes(6).toString("hex")}`
  const proposedSigned = signReviewToken({
    invite_id: proposedId,
    order_id: match.order_id,
    order_line_id: match.order_line_id,
    product_id: match.product_id,
    product_handle: match.product_handle,
    ttlSeconds: INVITE_TTL_SECONDS,
    nowMs,
  })

  if (pg && typeof pg.raw === "function") {
    const inserted = await pg.raw(
      `insert into "pod_review_invite" (
         "id", "order_id", "order_line_id", "product_id", "product_handle",
         "product_title", "customer_email", "token_hash", "expires_at",
         "sent_at", "used_at", "created_at", "updated_at"
       )
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, ?, ?)
       on conflict ("order_line_id") where deleted_at is null do nothing
       returning "id", "order_id", "order_line_id", "product_id", "product_handle",
                 "token_hash", "expires_at", "used_at"`,
      [
        proposedId,
        match.order_id,
        match.order_line_id,
        match.product_id,
        match.product_handle,
        match.product_title,
        match.customer_email,
        proposedSigned.tokenHash,
        proposedSigned.expiresAt,
        nowDate,
        nowDate,
        nowDate,
      ]
    )

    if (inserted.rows && inserted.rows.length > 0) {
      return {
        inviteId: proposedId,
        token: proposedSigned.token,
        tokenHash: proposedSigned.tokenHash,
        expiresAt: proposedSigned.expiresAt,
        reused: false,
      }
    }

    const existingRes = await pg.raw(
      `select "id", "order_id", "order_line_id", "product_id", "product_handle",
              "token_hash", "expires_at", "used_at"
       from "pod_review_invite"
       where "order_line_id" = ? and "deleted_at" is null
       limit 1`,
      [match.order_line_id]
    )
    const existing = existingRes.rows?.[0]
    if (existing && !existing.used_at) {
      const existingId = String(existing.id)
      const existingExpMs = new Date(String(existing.expires_at)).getTime()
      if (Number.isFinite(existingExpMs) && existingExpMs > nowMs) {
        const expSec = Math.floor(existingExpMs / 1000)
        const signed = signReviewToken({
          invite_id: existingId,
          order_id: String(existing.order_id),
          order_line_id: String(existing.order_line_id),
          product_id: String(existing.product_id),
          product_handle: String(existing.product_handle),
          exp: expSec,
        })
        if (signed.tokenHash === String(existing.token_hash)) {
          return {
            inviteId: existingId,
            token: signed.token,
            tokenHash: signed.tokenHash,
            expiresAt: new Date(existingExpMs),
            reused: true,
          }
        }
      }

      const rotated = signReviewToken({
        invite_id: existingId,
        order_id: match.order_id,
        order_line_id: match.order_line_id,
        product_id: match.product_id,
        product_handle: match.product_handle,
        ttlSeconds: INVITE_TTL_SECONDS,
        nowMs,
      })
      await pg.raw(
        `update "pod_review_invite"
         set "token_hash" = ?, "expires_at" = ?, "sent_at" = ?, "updated_at" = ?
         where "id" = ? and "used_at" is null and "deleted_at" is null`,
        [rotated.tokenHash, rotated.expiresAt, nowDate, nowDate, existingId]
      )
      return {
        inviteId: existingId,
        token: rotated.token,
        tokenHash: rotated.tokenHash,
        expiresAt: rotated.expiresAt,
        reused: false,
      }
    }
  }

  const existing = await reviewsService.listReviewInvites(
    { order_line_id: match.order_line_id },
    { take: 5 }
  )
  const reusable = existing.find((inv) => {
    if (inv.used_at) return false
    const expMs = new Date(inv.expires_at).getTime()
    return Number.isFinite(expMs) && expMs > nowMs
  })

  if (reusable) {
    const expSec = Math.floor(new Date(reusable.expires_at).getTime() / 1000)
    const signed = signReviewToken({
      invite_id: reusable.id,
      order_id: reusable.order_id,
      order_line_id: reusable.order_line_id,
      product_id: reusable.product_id,
      product_handle: reusable.product_handle,
      exp: expSec,
    })
    if (signed.tokenHash === reusable.token_hash) {
      return {
        inviteId: reusable.id,
        token: signed.token,
        tokenHash: signed.tokenHash,
        expiresAt: new Date(reusable.expires_at),
        reused: true,
      }
    }
  }

  const expiredUnused = existing.find((inv) => !inv.used_at)
  if (expiredUnused) {
    const rotated = signReviewToken({
      invite_id: expiredUnused.id,
      order_id: match.order_id,
      order_line_id: match.order_line_id,
      product_id: match.product_id,
      product_handle: match.product_handle,
      ttlSeconds: INVITE_TTL_SECONDS,
      nowMs,
    })
    await reviewsService.updateReviewInvites({
      id: expiredUnused.id,
      token_hash: rotated.tokenHash,
      expires_at: rotated.expiresAt,
      sent_at: nowDate,
    })
    return {
      inviteId: expiredUnused.id,
      token: rotated.token,
      tokenHash: rotated.tokenHash,
      expiresAt: rotated.expiresAt,
      reused: false,
    }
  }

  try {
    await reviewsService.createReviewInvites({
      id: proposedId,
      order_id: match.order_id,
      order_line_id: match.order_line_id,
      product_id: match.product_id,
      product_handle: match.product_handle,
      product_title: match.product_title,
      customer_email: match.customer_email,
      token_hash: proposedSigned.tokenHash,
      expires_at: proposedSigned.expiresAt,
      sent_at: nowDate,
      used_at: null,
    })
    return {
      inviteId: proposedId,
      token: proposedSigned.token,
      tokenHash: proposedSigned.tokenHash,
      expiresAt: proposedSigned.expiresAt,
      reused: false,
    }
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const winner = (
        await reviewsService.listReviewInvites({ order_line_id: match.order_line_id }, { take: 1 })
      )[0]
      if (winner && !winner.used_at) {
        const expSec = Math.floor(new Date(winner.expires_at).getTime() / 1000)
        const signed = signReviewToken({
          invite_id: winner.id,
          order_id: winner.order_id,
          order_line_id: winner.order_line_id,
          product_id: winner.product_id,
          product_handle: winner.product_handle,
          exp: expSec,
        })
        return {
          inviteId: winner.id,
          token: signed.token,
          tokenHash: signed.tokenHash,
          expiresAt: new Date(winner.expires_at),
          reused: true,
        }
      }
    }
    throw err
  }
}

export async function lookupOrderAndEvaluateEligibility(
  scope: Pick<MedusaContainer, "resolve">,
  params: {
    parsedOrder: { displayId: number | null; orderId: string | null }
    emailRaw: string
    authCustomerId: string | null
    productHandle: string
    productId: string
  }
) {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const filters: Record<string, unknown> = params.parsedOrder.orderId
    ? { id: params.parsedOrder.orderId }
    : { display_id: params.parsedOrder.displayId }

  const { data: orders } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "display_id",
      "customer_id",
      "email",
      "status",
      "fulfillment_status",
      "metadata",
      "items.id",
      "items.title",
      "items.product_id",
      "items.product_handle",
      "items.product_title",
      "items.variant.product.id",
      "items.variant.product.handle",
      "items.variant.product.title",
      "fulfillments.delivered_at",
      "fulfillments.canceled_at",
      "fulfillments.items.line_item_id",
      "fulfillments.items.quantity",
    ],
    filters,
  })

  const order = (orders as OrderEligibilityCandidate[])[0] ?? null

  const reviewsService = scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const existingReviewedLineIds = new Set<string>()
  const fulfilDeliveredLineIds = new Set<string>()

  if (order) {
    const [existingReviews, fulfilDelivered] = await Promise.all([
      reviewsService.listReviews({ order_id: order.id }, { take: 200 }),
      resolveDeliveredLineIdsFromFulfil(scope, order.id),
    ])
    for (const r of existingReviews) {
      if (r.order_line_id) existingReviewedLineIds.add(r.order_line_id)
    }
    for (const lid of fulfilDelivered) {
      fulfilDeliveredLineIds.add(lid)
    }
  }

  const isAuthenticatedOwner = Boolean(
    params.authCustomerId && order?.customer_id && order.customer_id === params.authCustomerId
  )
  const effectiveEmail =
    isAuthenticatedOwner && order?.email ? order.email.trim().toLowerCase() : params.emailRaw

  const verdict = evaluateOrderReviewEligibility({
    order,
    email: effectiveEmail,
    authenticatedCustomerId: params.authCustomerId,
    productHandle: params.productHandle || null,
    productId: params.productId || null,
    alreadyReviewedLineIds: existingReviewedLineIds,
    deliveredLineIds: fulfilDeliveredLineIds,
  })

  return { order, reviewsService, isAuthenticatedOwner, verdict }
}

/**
 * N18: Persists ONE neutral `review_invite_request` row into the existing durable outbox
 * (`fulfil_email_outbox`) BEFORE the eligibility endpoint answers.
 * Performs NO order lookup and NEVER silently catches persistence errors.
 */
export async function enqueueReviewInviteRequest(
  scope: Pick<MedusaContainer, "resolve">,
  input: {
    orderNumber: string
    email: string
    productHandle?: string
    productId?: string
    requestedAt?: Date
  }
): Promise<{ outboxId: string; requestedAt: string }> {
  const nowDate = input.requestedAt ?? new Date()
  const requestedAtIso = nowDate.toISOString()
  const trackingKey = `req_${nowDate.getTime().toString(36)}_${randomBytes(8).toString("hex")}`
  const payload: ReviewInviteRequestPayload = {
    kind: REVIEW_INVITE_REQUEST_KIND,
    order_number: input.orderNumber,
    email: input.email,
    ...(input.productHandle ? { product_handle: input.productHandle } : {}),
    ...(input.productId ? { product_id: input.productId } : {}),
    requested_at: requestedAtIso,
  }

async function notifyOutboxWorker(
  scope: Pick<MedusaContainer, "resolve">,
  outboxId: string
): Promise<void> {
  let eventBus: { emit?: (msg: { name: string; data: Record<string, unknown> }) => Promise<void> } | null = null
  try {
    eventBus = scope.resolve(Modules.EVENT_BUS) as {
      emit?: (msg: { name: string; data: Record<string, unknown> }) => Promise<void>
    }
  } catch {
    return
  }
  if (!eventBus || typeof eventBus.emit !== "function") return
  try {
    await eventBus.emit({
      name: REVIEW_INVITE_REQUEST_ENQUEUED_EVENT,
      data: { outbox_id: outboxId },
    })
  } catch (err) {
    try {
      const logger = scope.resolve(ContainerRegistrationKeys.LOGGER) as {
        warn?: (msg: string) => void
      }
      logger?.warn?.(
        `[review-invite-outbox] event bus wake-up failed for ${outboxId} (cron will sweep): ${errorMessage(err)}`
      )
    } catch {
      // Logger unavailable in unit mocks
    }
  }
}

  const fulfilService = resolveOptionalFulfilService(scope)
  if (fulfilService && typeof fulfilService.createFulfilEmailOutboxes === "function") {
    const row = await fulfilService.createFulfilEmailOutboxes({
      request_id: REVIEW_INVITE_REQUEST_ID,
      order_id: input.orderNumber,
      tracking_number: trackingKey,
      customer_email: input.email,
      payload_json: payload as unknown as Record<string, unknown>,
      status: "pending",
      attempts: 0,
      max_attempts: 5,
      next_attempt_at: nowDate,
      sent_at: null,
      last_error: null,
    })
    const outboxId = String(row.id)
    await notifyOutboxWorker(scope, outboxId)
    return { outboxId, requestedAt: requestedAtIso }
  }

  const pg = resolvePgConnectionOptional(scope)
  if (pg) {
    const outboxId = `fmail_${nowDate.getTime().toString(36)}_${randomBytes(6).toString("hex")}`
    await pg.raw(
      `insert into "fulfil_email_outbox" (
         "id", "request_id", "order_id", "tracking_number", "customer_email",
         "payload_json", "status", "attempts", "max_attempts",
         "next_attempt_at", "sent_at", "last_error", "created_at", "updated_at"
       )
       values (?, ?, ?, ?, ?, ?::jsonb, 'pending', 0, 5, ?, null, null, ?, ?)`,
      [
        outboxId,
        REVIEW_INVITE_REQUEST_ID,
        input.orderNumber,
        trackingKey,
        input.email,
        JSON.stringify(payload),
        nowDate,
        nowDate,
        nowDate,
      ]
    )
    await notifyOutboxWorker(scope, outboxId)
    return { outboxId, requestedAt: requestedAtIso }
  }

  throw new Error("Durable email outbox is unavailable; cannot enqueue review_invite_request.")
}

/**
 * Worker handler for a single `review_invite_request` outbox payload (N18).
 * Decides eligibility inside the worker and either sends the review link email once
 * or drops the request cleanly if ineligible.
 */
export async function processOneReviewInviteRequest(
  scope: Pick<MedusaContainer, "resolve">,
  payload: ReviewInviteRequestPayload,
  nowMs = Date.now()
): Promise<{ action: "sent"; inviteId: string; orderId: string } | { action: "dropped"; reason: string }> {
  const parsedOrder = normalizeOrderNumberInput(String(payload.order_number || ""))
  const emailRaw = String(payload.email || "").trim().toLowerCase()
  if ((!parsedOrder.displayId && !parsedOrder.orderId) || !emailRaw) {
    return { action: "dropped", reason: "invalid_input" }
  }

  const { order, reviewsService, verdict } = await lookupOrderAndEvaluateEligibility(scope, {
    parsedOrder,
    emailRaw,
    authCustomerId: null,
    productHandle: String(payload.product_handle || "").trim(),
    productId: String(payload.product_id || "").trim(),
  })

  if (!verdict.eligible || !verdict.match) {
    return { action: "dropped", reason: verdict.reason || "ineligible" }
  }

  const pg = resolvePgConnectionOptional(scope)
  const invite = await getOrCreateStableReviewInvite(reviewsService, verdict.match, nowMs, pg)

  const storefrontUrl = resolveStoreUrl()
  const storeName = resolveStoreName()
  const cleanOrder = String(order?.display_id ?? verdict.match.order_id).replace(/^#/, "")
  const reviewUrl = `${storefrontUrl}/review?token=${encodeURIComponent(invite.token)}`
  const html = renderReviewInviteEmailHtml({
    storeName,
    orderNumber: cleanOrder,
    customerEmail: verdict.match.customer_email,
    items: [
      {
        productTitle: verdict.match.product_title,
        reviewUrl,
      },
    ],
  })
  const subject = `Your review link for order #${cleanOrder} (${storeName})`

  const notificationService = scope.resolve(Modules.NOTIFICATION) as INotificationModuleService
  await notificationService.createNotifications({
    to: verdict.match.customer_email,
    channel: "email",
    template: "review-invite",
    data: {
      order_number: `${cleanOrder}-review-link`,
      subject,
      html,
    },
  })

  return {
    action: "sent",
    inviteId: invite.inviteId,
    orderId: verdict.match.order_id,
  }
}

/**
 * Processes pending `review_invite_request` rows directly from `fulfil_email_outbox`
 * via either `FulfilModuleService` or direct `PG_CONNECTION` (atomic claim, retry on error).
 */
export async function processPendingReviewInviteRequests(
  scope: Pick<MedusaContainer, "resolve">,
  options?: { nowMs?: number }
): Promise<{ processed: number; sent: number; dropped: number; failed: number }> {
  const nowMs = options?.nowMs ?? Date.now()
  const nowDate = new Date(nowMs)
  const fulfilService = resolveOptionalFulfilService(scope)
  const pg = resolvePgConnectionOptional(scope)

  let processed = 0
  let sent = 0
  let dropped = 0
  let failed = 0

  if (
    fulfilService &&
    typeof fulfilService.listAllEmailOutbox === "function" &&
    typeof fulfilService.claimEmailOutboxRow === "function" &&
    typeof fulfilService.updateFulfilEmailOutboxes === "function"
  ) {
    const pendingRows = (await fulfilService.listAllEmailOutbox({
      status: "pending",
    })) as unknown as OutboxRowLike[]

    for (const row of pendingRows) {
      const payload = row.payload_json
      if (!payload || payload.kind !== REVIEW_INVITE_REQUEST_KIND) continue
      if (row.next_attempt_at && new Date(row.next_attempt_at).getTime() > nowMs) continue

      const claimToken = `mclm_${randomBytes(10).toString("hex")}`
      const claimed = await fulfilService.claimEmailOutboxRow(row.id, nowDate, pg, claimToken)
      if (!claimed) continue

      processed += 1
      try {
        const result = await processOneReviewInviteRequest(
          scope,
          payload as unknown as ReviewInviteRequestPayload,
          nowMs
        )
        if (result.action === "sent") {
          await fulfilService.updateFulfilEmailOutboxes({
            id: row.id,
            status: "sent",
            attempts: Number(row.attempts || 0) + 1,
            sent_at: nowDate,
            last_error: null,
          })
          sent += 1
        } else {
          await fulfilService.updateFulfilEmailOutboxes({
            id: row.id,
            status: "dropped",
            attempts: Number(row.attempts || 0) + 1,
            last_error: null,
          })
          dropped += 1
        }
      } catch (err) {
        const nextAttempts = Number(row.attempts || 0) + 1
        const maxAttempts = Number(row.max_attempts || 5)
        const backoffMs = Math.min(60 * 60 * 1000, 60_000 * Math.pow(2, nextAttempts - 1))
        await fulfilService.updateFulfilEmailOutboxes({
          id: row.id,
          status: nextAttempts >= maxAttempts ? "failed" : "pending",
          attempts: nextAttempts,
          next_attempt_at: new Date(nowMs + backoffMs),
          last_error: errorMessage(err),
        })
        failed += 1
      }
    }
    return { processed, sent, dropped, failed }
  }

  if (!pg) {
    throw new Error("Durable email outbox is unavailable; cannot process review_invite_request rows.")
  }

  const batchSize = 50
  while (true) {
    const claimToken = `mclm_${randomBytes(10).toString("hex")}`
    const claimedRes = await pg.raw(
      `with candidates as (
         select "id"
         from "fulfil_email_outbox"
         where "request_id" = ?
           and "status" = 'pending'
           and "deleted_at" is null
           and ("next_attempt_at" is null or "next_attempt_at" <= ?)
         order by "created_at" asc
         limit ?
         for update skip locked
       )
       update "fulfil_email_outbox" o
       set "status" = 'sending',
           "claim_token" = ?,
           "claimed_at" = ?,
           "updated_at" = ?
       from candidates c
       where o."id" = c."id"
         and o."status" = 'pending'
         and o."deleted_at" is null
       returning o."id", o."request_id", o."order_id", o."tracking_number", o."customer_email",
                 o."payload_json", o."status", o."attempts", o."max_attempts", o."next_attempt_at"`,
      [REVIEW_INVITE_REQUEST_ID, nowDate, batchSize, claimToken, nowDate, nowDate]
    )
    const rows = (claimedRes.rows || []) as unknown as OutboxRowLike[]
    if (rows.length === 0) break

    for (const row of rows) {
      processed += 1
      const payload = row.payload_json
      try {
        const result = await processOneReviewInviteRequest(
          scope,
          payload as unknown as ReviewInviteRequestPayload,
          nowMs
        )
        if (result.action === "sent") {
          await pg.raw(
            `update "fulfil_email_outbox"
             set "status" = 'sent', "attempts" = ?, "sent_at" = ?, "last_error" = null, "updated_at" = ?
             where "id" = ?`,
            [Number(row.attempts || 0) + 1, nowDate, nowDate, row.id]
          )
          sent += 1
        } else {
          await pg.raw(
            `update "fulfil_email_outbox"
             set "status" = 'dropped', "attempts" = ?, "last_error" = null, "updated_at" = ?
             where "id" = ?`,
            [Number(row.attempts || 0) + 1, nowDate, row.id]
          )
          dropped += 1
        }
      } catch (err) {
        const nextAttempts = Number(row.attempts || 0) + 1
        const maxAttempts = Number(row.max_attempts || 5)
        const backoffMs = Math.min(60 * 60 * 1000, 60_000 * Math.pow(2, nextAttempts - 1))
        await pg.raw(
          `update "fulfil_email_outbox"
           set "status" = ?, "attempts" = ?, "next_attempt_at" = ?, "last_error" = ?, "updated_at" = ?
           where "id" = ?`,
          [
            nextAttempts >= maxAttempts ? "failed" : "pending",
            nextAttempts,
            new Date(nowMs + backoffMs),
            errorMessage(err),
            nowDate,
            row.id,
          ]
        )
        failed += 1
      }
    }

    if (rows.length < batchSize) break
  }

  return { processed, sent, dropped, failed }
}
