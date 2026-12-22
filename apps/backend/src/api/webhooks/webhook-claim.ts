import { errorMessage } from "../../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules, PaymentWebhookEvents } from "@medusajs/framework/utils"
import { POD_MODULE } from "../../modules/pod"
import type PodModuleService from "../../modules/pod/service"

/**
 * Webhook idempotency without losing events.
 *
 * An event is recorded as processed (`<provider>:<event id>`) only AFTER its handling
 * succeeded. While it is being handled a claim row (`<provider>:<event id>:processing`)
 * holds it, so a concurrent duplicate delivery gets 409 and the provider retries later.
 * On failure the claim is released, so the provider's retry handles the event again.
 * A claim left behind by a crashed process is taken over once it is older than `staleMs`;
 * the takeover deletes the stale row by id, so two takers cannot both win.
 */

export const WEBHOOK_CLAIM_STALE_MS = 10 * 60 * 1000
export const FORWARD_DELAY_MS = 15_000
export const FULFIL_REQUESTED_EVENT = "pod.fulfil.requested"

/**
 * Hands a verified event to Medusa's own payment handler, which captures the payment or
 * completes the cart of a shopper who paid and then closed the tab. The delay lets a
 * shopper who is still on the page finish first, so both paths do not race.
 */
export async function forwardToMedusaPayments(
  container: Pick<MedusaContainer, "resolve">,
  provider: "stripe_stripe" | "paypal_paypal",
  payload: { data: unknown; rawData: Buffer; headers: Record<string, unknown> }
): Promise<void> {
  const eventBus = container.resolve(Modules.EVENT_BUS) as {
    emit: (data: unknown, options?: Record<string, unknown>) => Promise<void>
  }
  await eventBus.emit(
    { name: PaymentWebhookEvents.WebhookReceived, data: { provider, payload } },
    { delay: FORWARD_DELAY_MS, attempts: 5, backoff: { type: "exponential", delay: 5000 } }
  )
}

/**
 * Enqueues idempotent order fulfilment on the worker event bus so webhook handlers never
 * block or allocate print-render memory inside the HTTP server process.
 */
export async function enqueueFulfilmentForOrder(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<void> {
  const eventBus = container.resolve(Modules.EVENT_BUS) as {
    emit: (data: unknown, options?: Record<string, unknown>) => Promise<void>
  }
  await eventBus.emit(
    { name: FULFIL_REQUESTED_EVENT, data: { order_id: orderId } },
    { attempts: 5, backoff: { type: "exponential", delay: 5000 } }
  )
}

type WebhookEventRow = { id: string; processed_at?: string | Date | null }

type PodWebhookService = Pick<
  PodModuleService,
  "listPodWebhookEvents" | "createPodWebhookEvents" | "deletePodWebhookEvents"
>

export function isUniqueError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { code?: string; message?: string; cause?: { code?: string } }
  return (
    e.code === "23505" ||
    e.cause?.code === "23505" ||
    (typeof e.message === "string" && /unique|duplicate key/i.test(e.message))
  )
}

export type WebhookClaim =
  | { kind: "duplicate" }
  | { kind: "in_flight" }
  | { kind: "claimed"; claimId: string }

export interface WebhookEventIdentity {
  provider: "stripe" | "paypal" | "merchize"
  eventId: string
  eventType: string
  payloadHash: string
}

function processedKey(e: WebhookEventIdentity): string {
  return `${e.provider}:${e.eventId}`
}

function claimKey(e: WebhookEventIdentity): string {
  return `${e.provider}:${e.eventId}:processing`
}

async function findOne(svc: PodWebhookService, dedupeKey: string): Promise<WebhookEventRow | null> {
  const rows = (await svc.listPodWebhookEvents({ dedupe_key: dedupeKey }, { take: 1 })) as WebhookEventRow[]
  return rows[0] ?? null
}

export async function claimWebhookEvent(
  container: Pick<MedusaContainer, "resolve">,
  event: WebhookEventIdentity,
  options?: { nowMs?: number; staleMs?: number }
): Promise<WebhookClaim> {
  const svc = container.resolve(POD_MODULE) as PodWebhookService
  const nowMs = options?.nowMs ?? Date.now()
  const staleMs = options?.staleMs ?? WEBHOOK_CLAIM_STALE_MS

  if (await findOne(svc, processedKey(event))) return { kind: "duplicate" }

  const existingClaim = await findOne(svc, claimKey(event))
  if (existingClaim) {
    const claimedAt = existingClaim.processed_at ? new Date(existingClaim.processed_at).getTime() : NaN
    if (Number.isFinite(claimedAt) && nowMs - claimedAt < staleMs) return { kind: "in_flight" }
    // Stale claim from a crashed handler: delete exactly that row, then race for a new claim.
    await svc.deletePodWebhookEvents(existingClaim.id)
  }

  try {
    const created = (await svc.createPodWebhookEvents({
      provider: event.provider,
      event_id: event.eventId,
      event_type: event.eventType,
      dedupe_key: claimKey(event),
      payload_hash: event.payloadHash,
      // On a claim row this is the claim time, used to detect a stale claim.
      processed_at: new Date(nowMs),
    })) as unknown as WebhookEventRow
    // Another handler may have finished between our first check and this claim.
    if (await findOne(svc, processedKey(event))) {
      await svc.deletePodWebhookEvents(created.id)
      return { kind: "duplicate" }
    }
    return { kind: "claimed", claimId: created.id }
  } catch (err) {
    if (isUniqueError(err)) {
      if (await findOne(svc, processedKey(event))) return { kind: "duplicate" }
      return { kind: "in_flight" }
    }
    throw err
  }
}

/** Records the event as processed, then releases the claim. */
export async function completeWebhookEvent(
  container: Pick<MedusaContainer, "resolve">,
  event: WebhookEventIdentity,
  claimId: string
): Promise<void> {
  const svc = container.resolve(POD_MODULE) as PodWebhookService
  try {
    await svc.createPodWebhookEvents({
      provider: event.provider,
      event_id: event.eventId,
      event_type: event.eventType,
      dedupe_key: processedKey(event),
      payload_hash: event.payloadHash,
      processed_at: new Date(),
    })
  } catch (err) {
    if (!isUniqueError(err)) throw err
  }
  await svc.deletePodWebhookEvents(claimId)
}

/** Releases the claim after a failed handling so the provider's retry processes the event. */
export async function releaseWebhookClaim(
  container: Pick<MedusaContainer, "resolve">,
  claimId: string
): Promise<void> {
  const svc = container.resolve(POD_MODULE) as PodWebhookService
  await svc.deletePodWebhookEvents(claimId)
}

export function logWebhookError(container: Pick<MedusaContainer, "resolve">, message: string): void {
  try {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { error: (m: string) => void }
    logger.error(message)
  } catch {
    console.error(message)
  }
}

/**
 * Runs `handle` under a claim. Returns the provider-facing outcome:
 * 200 duplicate, 409 in flight (provider retries), 500 on failure (claim released, provider retries).
 */
export async function processClaimedWebhookEvent(
  container: Pick<MedusaContainer, "resolve">,
  event: WebhookEventIdentity,
  handle: () => Promise<Record<string, unknown>>,
  options?: { nowMs?: number; staleMs?: number }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const base = { event_id: event.eventId, event_type: event.eventType }
  const claim = await claimWebhookEvent(container, event, options)
  if (claim.kind === "duplicate") {
    return { status: 200, body: { received: true, duplicate: true, ...base } }
  }
  if (claim.kind === "in_flight") {
    return { status: 409, body: { received: false, in_progress: true, ...base } }
  }

  let result: Record<string, unknown>
  try {
    result = await handle()
  } catch (err) {
    logWebhookError(
      container,
      `[webhooks/${event.provider}] handling failed event_id=${event.eventId}: ${
        errorMessage(err)
      }`
    )
    try {
      await releaseWebhookClaim(container, claim.claimId)
    } catch (releaseErr) {
      logWebhookError(
        container,
        `[webhooks/${event.provider}] claim release failed event_id=${event.eventId} (stale takeover will retry): ${
          errorMessage(releaseErr)
        }`
      )
    }
    return { status: 500, body: { received: false, error: "Webhook handling failed.", ...base } }
  }

  await completeWebhookEvent(container, event, claim.claimId)
  return { status: 200, body: { received: true, duplicate: false, ...base, ...result } }
}
