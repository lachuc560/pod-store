import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { OrderConfirmationData } from "@pod-store/personalizer"
import { randomBytes } from "node:crypto"
import {
  buildOrderConfirmationData,
  createOrderAccessToken,
  queryOrderById,
  sendOrderConfirmationEmailOnce,
} from "./order-confirmation-builder"
import type { QueryGraphLike } from "./pagination"
import {
  attachPersonalisationUploadToOrderAtomic,
  resolvePgConnectionOptional,
} from "./upload-attachments"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import { extractPhotoUploadIdsFromMetadata } from "../workflows/hooks/validate-personalisation"

export const POST_ORDER_TASK_NAMES = [
  "bind_uploads",
  "send_confirmation_email",
  "load_confirmation",
] as const

export type PostOrderTaskName = (typeof POST_ORDER_TASK_NAMES)[number]
export type PostOrderTaskStatus = "pending" | "running" | "done" | "failed"

export const MAX_POST_ORDER_ATTEMPTS = 10
export const POST_ORDER_TASK_LEASE_MS = 5 * 60 * 1000 // 5 minutes
export const POST_ORDER_TASK_HEARTBEAT_MS = 60 * 1000 // 60 seconds
export const POST_ORDER_TASK_TIMEOUT_MS = 4 * 60 * 1000 // 4 minutes
// A handler that never settles must not hold its claim for ever. After this long the
// heartbeat stops, the lease runs out and another attempt may start; the handlers are
// idempotent, and the attempt limit still ends in "failed" for an operator to see.
export const POST_ORDER_TASK_MAX_HOLD_MS = 15 * 60 * 1000 // 15 minutes
export const RECONCILE_ORDER_WINDOW_MS = 48 * 60 * 60 * 1000 // 48 hours
const RETRY_BATCH_SIZE = 50
const RECONCILE_BATCH_SIZE = 50

export interface PostOrderTaskPayload {
  cart_id?: string | null
  upload_ids?: string[]
  email?: string | null
}

export interface PostOrderTaskRow {
  id: string
  order_id: string
  cart_id: string | null
  task: PostOrderTaskName
  status: PostOrderTaskStatus
  attempts: number
  payload: PostOrderTaskPayload | null
  last_error: string | null
  completed_at: Date | string | null
  claimed_at?: Date | string | null
  claim_token?: string | null
}

export interface PostOrderTaskExecutors {
  bindUploads?: (ctx: {
    orderId: string
    cartId: string | null
    uploadIds: string[]
    ownerToken: string | null
    signal?: AbortSignal
  }) => Promise<void>
  sendConfirmationEmail?: (orderId: string, signal?: AbortSignal) => Promise<void>
  loadConfirmation?: (orderId: string, signal?: AbortSignal) => Promise<OrderConfirmationData>
}

export interface PostOrderLogger {
  info?: (msg: string) => void
  warn?: (msg: string) => void
  error?: (msg: string) => void
}

function generateTaskId(): string {
  return `potask_${randomBytes(12).toString("hex")}`
}

function isUniqueError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { code?: string; message?: string; cause?: { code?: string } }
  if (e.code === "23505" || e.cause?.code === "23505") return true
  return typeof e.message === "string" && /unique|duplicate key/i.test(e.message)
}

function toSafeErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || "Unknown error")
  return msg.slice(0, 500)
}

function normalizeTaskRow(raw: Record<string, unknown>): PostOrderTaskRow {
  const rawPayload = raw.payload
  const payload: PostOrderTaskPayload | null =
    rawPayload && typeof rawPayload === "object"
      ? (rawPayload as PostOrderTaskPayload)
      : null
  return {
    id: String(raw.id),
    order_id: String(raw.order_id),
    cart_id: raw.cart_id != null ? String(raw.cart_id) : null,
    task: String(raw.task) as PostOrderTaskName,
    status: (String(raw.status || "pending") as PostOrderTaskStatus) || "pending",
    attempts: Number(raw.attempts || 0),
    payload,
    last_error: raw.last_error != null ? String(raw.last_error) : null,
    completed_at:
      raw.completed_at instanceof Date || typeof raw.completed_at === "string"
        ? raw.completed_at
        : null,
    claimed_at:
      raw.claimed_at instanceof Date || typeof raw.claimed_at === "string"
        ? raw.claimed_at
        : null,
    claim_token: raw.claim_token != null ? String(raw.claim_token) : null,
  }
}

/**
 * Looks up whether `cartId` has already produced an order.
 * Checks Medusa's `order_cart` link table first, then `post_order_task.cart_id`.
 * Never swallows database errors: returns the order id, `null` only when the
 * queries succeeded and found nothing, and throws otherwise.
 */
export async function findExistingOrderIdForCart(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string
): Promise<string | null> {
  if (!cartId) return null

  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const linked = await pg.raw(
      `select "order_id"
       from "order_cart"
       where "cart_id" = ? and "deleted_at" is null
       order by "created_at" asc
       limit 1`,
      [cartId]
    )
    const linkedOrderId = linked.rows?.[0]?.order_id
    if (typeof linkedOrderId === "string" && linkedOrderId.trim()) {
      return linkedOrderId.trim()
    }

    const fromTask = await pg.raw(
      `select "order_id"
       from "post_order_task"
       where "cart_id" = ? and "deleted_at" is null
       order by "created_at" asc
       limit 1`,
      [cartId]
    )
    const taskOrderId = fromTask.rows?.[0]?.order_id
    if (typeof taskOrderId === "string" && taskOrderId.trim()) {
      return taskOrderId.trim()
    }

    return null
  }

  let queried = false
  let query: QueryGraphLike | null = null
  try {
    query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  } catch {
    query = null
  }
  if (query && typeof query.graph === "function") {
    queried = true
    const { data } = await query.graph({
      entity: "order_cart",
      fields: ["order_id", "cart_id"],
      filters: { cart_id: cartId },
    })
    const first = (data as Array<{ order_id?: string }>)[0]
    if (first?.order_id && typeof first.order_id === "string" && first.order_id.trim()) {
      return first.order_id.trim()
    }
  }

  let podService: PodModuleService | null = null
  try {
    podService = container.resolve(POD_MODULE) as PodModuleService
  } catch {
    podService = null
  }
  if (podService && typeof podService.listPostOrderTasks === "function") {
    queried = true
    const tasks = await podService.listPostOrderTasks({ cart_id: cartId }, { take: 1 })
    if (tasks[0]?.order_id) return String(tasks[0].order_id)
  }

  if (!queried) {
    throw new Error(
      "Unable to look up existing order for cart: no database connection or query service available."
    )
  }

  return null
}

/**
 * Ensures a `post_order_task` row exists for `(orderId, task)` idempotently.
 */
export async function ensurePostOrderTask(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    orderId: string
    cartId?: string | null
    task: PostOrderTaskName
    payload?: PostOrderTaskPayload | null
  }
): Promise<PostOrderTaskRow> {
  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const id = generateTaskId()
    const payloadJson = input.payload ? JSON.stringify(input.payload) : null
    await pg.raw(
      `insert into "post_order_task"
        ("id", "order_id", "cart_id", "task", "status", "attempts", "payload", "created_at", "updated_at")
       values (?, ?, ?, ?, 'pending', 0, ?::jsonb, now(), now())
       on conflict ("order_id", "task") where deleted_at is null
       do nothing`,
      [id, input.orderId, input.cartId ?? null, input.task, payloadJson]
    )
    const found = await pg.raw(
      `select id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token
       from "post_order_task"
       where "order_id" = ? and "task" = ? and "deleted_at" is null
       limit 1`,
      [input.orderId, input.task]
    )
    if (found.rows?.[0]) {
      return normalizeTaskRow(found.rows[0])
    }
  }

  const podService = container.resolve(POD_MODULE) as PodModuleService
  const existing = await podService.listPostOrderTasks(
    { order_id: input.orderId, task: input.task },
    { take: 1 }
  )
  if (existing.length > 0) {
    return normalizeTaskRow(existing[0] as unknown as Record<string, unknown>)
  }

  try {
    const created = await podService.createPostOrderTasks({
      order_id: input.orderId,
      cart_id: input.cartId ?? null,
      task: input.task,
      status: "pending",
      attempts: 0,
      payload: (input.payload ?? null) as Record<string, unknown> | null,
      last_error: null,
      completed_at: null,
    })
    return normalizeTaskRow(created as unknown as Record<string, unknown>)
  } catch (err) {
    if (isUniqueError(err)) {
      const raced = await podService.listPostOrderTasks(
        { order_id: input.orderId, task: input.task },
        { take: 1 }
      )
      if (raced.length > 0) {
        return normalizeTaskRow(raced[0] as unknown as Record<string, unknown>)
      }
    }
    throw err
  }
}

const inMemoryClaimLocks = new Set<string>()

export type ClaimPostOrderTaskResult =
  | { claimed: true; row: PostOrderTaskRow; claimToken: string }
  | { claimed: false; status: PostOrderTaskStatus; attempts: number }

/**
 * N25: Atomically claims a `post_order_task` row by transitioning it to `running`
 * with a fresh `claim_token`, `claimed_at`, and `attempts = attempts + 1` in the
 * same statement. Only eligible rows (`pending`, or `running` whose lease is older
 * than `leaseMs`) with `attempts < MAX_POST_ORDER_ATTEMPTS` can be claimed.
 * Uses a fresh database `now()` unless an explicit test clock `options.now` is supplied.
 * Terminal `done` rows are never claimed.
 */
export async function claimPostOrderTask(
  container: Pick<MedusaContainer, "resolve">,
  taskId: string,
  options?: { now?: Date; leaseMs?: number }
): Promise<ClaimPostOrderTaskResult> {
  const leaseMs = options?.leaseMs ?? POST_ORDER_TASK_LEASE_MS
  const claimToken = randomBytes(16).toString("hex")

  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const claimed = options?.now
      ? await pg.raw(
          `update "post_order_task"
           set "status" = 'running',
               "attempts" = "attempts" + 1,
               "claimed_at" = ?,
               "claim_token" = ?,
               "updated_at" = now()
           where "id" = ?
             and "deleted_at" is null
             and "status" <> 'done'
             and "attempts" < ?
             and (
               "status" = 'pending'
               or ("status" = 'running' and ("claimed_at" is null or "claimed_at" < ?))
             )
           returning id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token`,
          [
            options.now,
            claimToken,
            taskId,
            MAX_POST_ORDER_ATTEMPTS,
            new Date(options.now.getTime() - leaseMs),
          ]
        )
      : await pg.raw(
          `update "post_order_task"
           set "status" = 'running',
               "attempts" = "attempts" + 1,
               "claimed_at" = now(),
               "claim_token" = ?,
               "updated_at" = now()
           where "id" = ?
             and "deleted_at" is null
             and "status" <> 'done'
             and "attempts" < ?
             and (
               "status" = 'pending'
               or ("status" = 'running' and ("claimed_at" is null or "claimed_at" < now() - (? * interval '1 millisecond')))
             )
           returning id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token`,
          [claimToken, taskId, MAX_POST_ORDER_ATTEMPTS, leaseMs]
        )
    if (claimed.rows && claimed.rows.length > 0) {
      return {
        claimed: true,
        row: normalizeTaskRow(claimed.rows[0]),
        claimToken,
      }
    }
    const existing = await pg.raw(
      `select "status", "attempts"
       from "post_order_task"
       where "id" = ? and "deleted_at" is null
       limit 1`,
      [taskId]
    )
    const cur = existing.rows?.[0]
    return {
      claimed: false,
      status: cur ? (String(cur.status) as PostOrderTaskStatus) : "failed",
      attempts: cur ? Number(cur.attempts || 0) : 0,
    }
  }

  // Fallback for unit-test containers without PG_CONNECTION
  const now = options?.now ?? new Date()
  const leaseCutoff = new Date(now.getTime() - leaseMs)
  if (inMemoryClaimLocks.has(taskId)) {
    return { claimed: false, status: "running", attempts: 0 }
  }
  inMemoryClaimLocks.add(taskId)
  try {
    const podService = container.resolve(POD_MODULE) as PodModuleService
    const found = await podService.listPostOrderTasks({ id: taskId }, { take: 1 })
    const raw = found[0] as unknown as Record<string, unknown> | undefined
    if (!raw) {
      return { claimed: false, status: "failed", attempts: 0 }
    }
    const row = normalizeTaskRow(raw)
    if (row.status === "done" || row.attempts >= MAX_POST_ORDER_ATTEMPTS) {
      return { claimed: false, status: row.status, attempts: row.attempts }
    }
    const claimedAtMs = row.claimed_at ? new Date(row.claimed_at).getTime() : null
    const leaseExpired =
      row.status === "running" && (claimedAtMs === null || claimedAtMs < leaseCutoff.getTime())
    if (row.status !== "pending" && !leaseExpired) {
      return { claimed: false, status: row.status, attempts: row.attempts }
    }
    const nextAttempts = row.attempts + 1
    await podService.updatePostOrderTasks({
      id: taskId,
      status: "running",
      attempts: nextAttempts,
      claimed_at: now,
      claim_token: claimToken,
    })
    return {
      claimed: true,
      row: {
        ...row,
        status: "running",
        attempts: nextAttempts,
        claimed_at: now,
        claim_token: claimToken,
      },
      claimToken,
    }
  } finally {
    inMemoryClaimLocks.delete(taskId)
  }
}

/**
 * N25: Renews an active task lease (`claimed_at = now()`) while the handler is still
 * executing, gated on `status = 'running'` and matching `claim_token`.
 */
export async function renewPostOrderTaskLease(
  container: Pick<MedusaContainer, "resolve">,
  input: { id: string; claimToken: string }
): Promise<boolean> {
  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const res = await pg.raw(
      `update "post_order_task"
       set "claimed_at" = now(),
           "updated_at" = now()
       where "id" = ?
         and "deleted_at" is null
         and "status" = 'running'
         and "claim_token" = ?
       returning "id"`,
      [input.id, input.claimToken]
    )
    return Boolean(res.rows && res.rows.length > 0)
  }

  const podService = container.resolve(POD_MODULE) as PodModuleService
  const found = await podService.listPostOrderTasks({ id: input.id }, { take: 1 })
  const raw = found[0] as unknown as Record<string, unknown> | undefined
  if (!raw) return false
  const current = normalizeTaskRow(raw)
  if (current.status !== "running" || current.claim_token !== input.claimToken) {
    return false
  }
  await podService.updatePostOrderTasks({
    id: input.id,
    claimed_at: new Date(),
  })
  return true
}

export async function readPostOrderTaskRow(
  container: Pick<MedusaContainer, "resolve">,
  taskId: string
): Promise<PostOrderTaskRow | null> {
  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const res = await pg.raw(
      `select id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token
       from "post_order_task"
       where "id" = ? and "deleted_at" is null
       limit 1`,
      [taskId]
    )
    return res.rows?.[0] ? normalizeTaskRow(res.rows[0]) : null
  }

  const podService = container.resolve(POD_MODULE) as PodModuleService
  const found = await podService.listPostOrderTasks({ id: taskId }, { take: 1 })
  const raw = found[0] as unknown as Record<string, unknown> | undefined
  return raw ? normalizeTaskRow(raw) : null
}

/**
 * N25: Conditional completion/failure update gated on matching `claim_token` and `status = 'running'`.
 * Terminal `done` rows are never overwritten.
 */
export async function finishClaimedPostOrderTask(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    id: string
    claimToken: string
    status: "done" | "pending" | "failed"
    attempts: number
    last_error: string | null
    completed_at: Date | null
  }
): Promise<boolean> {
  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const res = await pg.raw(
      `update "post_order_task"
       set "status" = ?,
           "attempts" = ?,
           "last_error" = ?,
           "completed_at" = ?,
           "claimed_at" = null,
           "claim_token" = null,
           "updated_at" = now()
       where "id" = ?
         and "deleted_at" is null
         and "status" = 'running'
         and "claim_token" = ?
       returning "id"`,
      [
        input.status,
        input.attempts,
        input.last_error,
        input.completed_at,
        input.id,
        input.claimToken,
      ]
    )
    return Boolean(res.rows && res.rows.length > 0)
  }

  const podService = container.resolve(POD_MODULE) as PodModuleService
  const found = await podService.listPostOrderTasks({ id: input.id }, { take: 1 })
  const raw = found[0] as unknown as Record<string, unknown> | undefined
  if (!raw) return false
  const current = normalizeTaskRow(raw)
  if (current.status !== "running" || current.claim_token !== input.claimToken) {
    return false
  }
  await podService.updatePostOrderTasks({
    id: input.id,
    status: input.status,
    attempts: input.attempts,
    last_error: input.last_error,
    completed_at: input.completed_at,
    claimed_at: null,
    claim_token: null,
  })
  return true
}

async function defaultBindUploadsForOrder(
  container: Pick<MedusaContainer, "resolve">,
  ctx: {
    orderId: string
    cartId: string | null
    uploadIds: string[]
    ownerToken: string | null
  }
): Promise<void> {
  const allUploadIds = new Set<string>(ctx.uploadIds.filter(Boolean))
  const podService = container.resolve(POD_MODULE) as PodModuleService

  if (ctx.cartId) {
    const cartUploads = await podService.listPodUploads({ attached_cart_id: ctx.cartId })
    for (const upl of cartUploads) {
      if (upl?.id) allUploadIds.add(upl.id)
    }
  }

  // Also inspect the persisted order items so retries work even without cart context
  try {
    const orderRow = await queryOrderById(container, ctx.orderId)
    for (const li of orderRow?.items || []) {
      for (const uid of extractPhotoUploadIdsFromMetadata(li.metadata)) {
        allUploadIds.add(uid)
      }
    }
  } catch {
    // If orderRow cannot be queried yet, still bind known upload IDs; if none, let it retry when uploadIds exist
  }

  const pg = resolvePgConnectionOptional(container)
  for (const uid of allUploadIds) {
    if (pg) {
      await attachPersonalisationUploadToOrderAtomic(pg, {
        uploadId: uid,
        orderId: ctx.orderId,
        cartId: ctx.cartId,
        ownerToken: ctx.ownerToken,
      })
    } else {
      await podService.updatePodUploads({
        id: uid,
        status: "attached",
        attached_order_id: ctx.orderId,
        attached_entity_type: "order",
        attached_entity_id: ctx.orderId,
      })
    }
  }
}

async function defaultLoadConfirmation(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<OrderConfirmationData> {
  const orderRow = await queryOrderById(container, orderId)
  if (!orderRow) {
    throw new Error(`Order ${orderId} could not be loaded yet.`)
  }
  return buildOrderConfirmationData(container, orderRow)
}

/**
 * Executes a single post-order task ONLY after an atomic claim (`status = 'running'`,
 * `claimed_at`, `claim_token`). Completion and failure updates are conditional on the
 * claim token, and terminal `done` is never overwritten. Never throws.
 */
export async function runSinglePostOrderTask(
  container: Pick<MedusaContainer, "resolve">,
  taskRow: PostOrderTaskRow,
  options?: {
    ownerToken?: string | null
    executors?: PostOrderTaskExecutors
    logger?: PostOrderLogger | null
    now?: Date
    leaseMs?: number
    heartbeatMs?: number
    maxHoldMs?: number
    timeoutMs?: number
  }
): Promise<{
  ok: boolean
  status: PostOrderTaskStatus
  attempts: number
  confirmation?: OrderConfirmationData
  error?: string
  skipped?: boolean
}> {
  if (taskRow.status === "done") {
    return { ok: true, status: "done", attempts: taskRow.attempts, skipped: true }
  }

  let claim: ClaimPostOrderTaskResult
  try {
    claim = await claimPostOrderTask(container, taskRow.id, {
      ...(options?.now ? { now: options.now } : {}),
      leaseMs: options?.leaseMs,
    })
  } catch (claimErr) {
    const errMsg = toSafeErrorMessage(claimErr)
    options?.logger?.error?.(
      `[post-order-task] atomic claim failed order_id=${taskRow.order_id} task=${taskRow.task}: ${errMsg}`
    )
    return {
      ok: false,
      status: taskRow.status,
      attempts: Number(taskRow.attempts || 0),
      error: errMsg,
    }
  }

  if (!claim.claimed) {
    return {
      ok: claim.status === "done",
      status: claim.status,
      attempts: claim.attempts,
      skipped: true,
    }
  }

  const claimedRow = claim.row
  const claimToken = claim.claimToken
  // Attempts was already incremented atomically inside claimPostOrderTask
  const currentAttempts = Number(claimedRow.attempts || 1)
  const payload = claimedRow.payload || {}
  const cartId = claimedRow.cart_id ?? payload.cart_id ?? null
  const uploadIds = Array.isArray(payload.upload_ids) ? payload.upload_ids.map(String) : []
  const heartbeatMs = options?.heartbeatMs ?? POST_ORDER_TASK_HEARTBEAT_MS
  const timeoutMs = options?.timeoutMs ?? POST_ORDER_TASK_TIMEOUT_MS
  const maxHoldMs = options?.maxHoldMs ?? POST_ORDER_TASK_MAX_HOLD_MS

  const controller = new AbortController()
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null
  // N28: a timeout only stops the caller from waiting. The handler may still be running
  // (default handlers cannot be cancelled), so the lease is kept alive by the heartbeat
  // until the handler really settles. No other worker can claim the task meanwhile; if
  // this process dies the heartbeat stops and the lease expires normally.
  let timedOut = false
  let execPromise: Promise<OrderConfirmationData | undefined> | null = null

  const executeTask = async (): Promise<OrderConfirmationData | undefined> => {
    if (claimedRow.task === "bind_uploads") {
      if (options?.executors?.bindUploads) {
        await options.executors.bindUploads({
          orderId: claimedRow.order_id,
          cartId,
          uploadIds,
          ownerToken: options.ownerToken ?? null,
          signal: controller.signal,
        })
      } else {
        await defaultBindUploadsForOrder(container, {
          orderId: claimedRow.order_id,
          cartId,
          uploadIds,
          ownerToken: options?.ownerToken ?? null,
        })
      }
      return undefined
    }
    if (claimedRow.task === "send_confirmation_email") {
      if (options?.executors?.sendConfirmationEmail) {
        await options.executors.sendConfirmationEmail(claimedRow.order_id, controller.signal)
      } else {
        await sendOrderConfirmationEmailOnce(container, claimedRow.order_id)
      }
      return undefined
    }
    if (claimedRow.task === "load_confirmation") {
      if (options?.executors?.loadConfirmation) {
        return options.executors.loadConfirmation(claimedRow.order_id, controller.signal)
      }
      return defaultLoadConfirmation(container, claimedRow.order_id)
    }
    throw new Error(`Unknown post-order task: ${String(claimedRow.task)}`)
  }

  const runWithLeaseAndTimeout = async (): Promise<OrderConfirmationData | undefined> => {
    return new Promise<OrderConfirmationData | undefined>((resolve, reject) => {
      let settled = false
      const settleResolve = (val: OrderConfirmationData | undefined) => {
        if (settled) return
        settled = true
        resolve(val)
      }
      const settleReject = (err: unknown) => {
        if (settled) return
        settled = true
        reject(err)
      }

      if (heartbeatMs > 0) {
        const holdStartedAt = Date.now()
        heartbeatTimer = setInterval(() => {
          if (Date.now() - holdStartedAt > maxHoldMs) {
            if (heartbeatTimer) {
              clearInterval(heartbeatTimer)
              heartbeatTimer = null
            }
            options?.logger?.error?.(
              `[post-order-task] order_id=${claimedRow.order_id} task=${claimedRow.task} attempt=${currentAttempts} still running after ${maxHoldMs}ms; claim released for retry`
            )
            return
          }
          void renewPostOrderTaskLease(container, { id: claimedRow.id, claimToken })
            .then((renewed) => {
              if (!renewed && !settled) {
                const lostErr = new Error(
                  `Post-order task ${claimedRow.task} aborted: lease was lost.`
                )
                controller.abort(lostErr)
                settleReject(lostErr)
              }
            })
            .catch((hbErr) => {
              options?.logger?.warn?.(
                `[post-order-task] lease heartbeat failed order_id=${claimedRow.order_id} task=${claimedRow.task}: ${toSafeErrorMessage(hbErr)}`
              )
            })
        }, heartbeatMs)
        heartbeatTimer.unref?.()
      }

      if (timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (settled) return
          const timeoutErr = new Error(
            `Post-order task ${claimedRow.task} timed out after ${timeoutMs}ms and was aborted.`
          )
          timedOut = true
          controller.abort(timeoutErr)
          settleReject(timeoutErr)
        }, timeoutMs)
        timeoutTimer.unref?.()
      }

      execPromise = executeTask()
      execPromise.then(settleResolve, settleReject)
    })
  }

  const clearTimers = (opts?: { keepHeartbeat?: boolean }) => {
    if (heartbeatTimer && !opts?.keepHeartbeat) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (timeoutTimer) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
  }

  try {
    let confirmation: OrderConfirmationData | undefined
    try {
      confirmation = await runWithLeaseAndTimeout()
    } finally {
      clearTimers({ keepHeartbeat: timedOut })
    }

    let persisted = false
    let finishErrMsg: string | null = null
    try {
      persisted = await finishClaimedPostOrderTask(container, {
        id: claimedRow.id,
        claimToken,
        status: "done",
        attempts: currentAttempts,
        last_error: null,
        completed_at: new Date(),
      })
    } catch (updateErr) {
      finishErrMsg = toSafeErrorMessage(updateErr)
      options?.logger?.error?.(
        `[post-order-task] failed to mark task done order_id=${claimedRow.order_id} task=${claimedRow.task}: ${finishErrMsg}`
      )
    }

    if (persisted) {
      return { ok: true, status: "done", attempts: currentAttempts, confirmation }
    }

    // Conditional update did not apply or threw: re-read actual persisted row; never assume "done"
    try {
      const actual = await readPostOrderTaskRow(container, claimedRow.id)
      if (actual) {
        const isDone = actual.status === "done"
        return {
          ok: isDone,
          status: actual.status,
          attempts: actual.attempts,
          ...(isDone ? { confirmation } : {}),
          ...(finishErrMsg
            ? { error: finishErrMsg }
            : !isDone
              ? { error: "Task completion update did not apply because the claim was superseded." }
              : {}),
        }
      }
    } catch (readErr) {
      options?.logger?.error?.(
        `[post-order-task] failed to re-read task after finish failure order_id=${claimedRow.order_id} task=${claimedRow.task}: ${toSafeErrorMessage(readErr)}`
      )
    }

    return {
      ok: false,
      status: "running",
      attempts: currentAttempts,
      error:
        finishErrMsg || "Task completion update did not apply and current row state could not be read.",
    }
  } catch (err) {
    const errMsg = toSafeErrorMessage(err)
    const nextStatus: "pending" | "failed" =
      currentAttempts >= MAX_POST_ORDER_ATTEMPTS ? "failed" : "pending"

    if (timedOut && execPromise) {
      // The handler is still running in this process. Keep the claim (status stays
      // "running", heartbeat keeps renewing the lease) and record the real outcome when
      // the handler settles. Releasing the claim here would let a second worker run the
      // same side effect at the same time.
      const stillRunning: Promise<OrderConfirmationData | undefined> = execPromise
      void stillRunning
        .then(
          // A run that was told to stop is never recorded as done, even if it returned
          // normally: it goes back to pending and the handlers are idempotent.
          () =>
            finishClaimedPostOrderTask(container, {
              id: claimedRow.id,
              claimToken,
              status: nextStatus,
              attempts: currentAttempts,
              last_error: errMsg,
              completed_at: null,
            }),
          (lateErr) =>
            finishClaimedPostOrderTask(container, {
              id: claimedRow.id,
              claimToken,
              status: nextStatus,
              attempts: currentAttempts,
              last_error: toSafeErrorMessage(lateErr),
              completed_at: null,
            })
        )
        .catch((persistErr) => {
          options?.logger?.error?.(
            `[post-order-task] failed to persist late outcome order_id=${claimedRow.order_id} task=${claimedRow.task}: ${toSafeErrorMessage(persistErr)}`
          )
        })
        .finally(() => clearTimers())
      options?.logger?.warn?.(
        `[post-order-task] order_id=${claimedRow.order_id} task=${claimedRow.task} attempt=${currentAttempts} exceeded ${timeoutMs}ms; claim kept until the handler settles`
      )
      return { ok: false, status: "running", attempts: currentAttempts, error: errMsg }
    }
    clearTimers()

    options?.logger?.error?.(
      `[post-order-task] order_id=${claimedRow.order_id} task=${claimedRow.task} attempt=${currentAttempts} status=${nextStatus} error=${errMsg}`
    )

    let persisted = false
    let finishErrMsg: string | null = null
    try {
      persisted = await finishClaimedPostOrderTask(container, {
        id: claimedRow.id,
        claimToken,
        status: nextStatus,
        attempts: currentAttempts,
        last_error: errMsg,
        completed_at: null,
      })
    } catch (updateErr) {
      finishErrMsg = toSafeErrorMessage(updateErr)
      options?.logger?.error?.(
        `[post-order-task] failed to persist retry state order_id=${claimedRow.order_id} task=${claimedRow.task}: ${finishErrMsg}`
      )
    }

    if (persisted) {
      return { ok: false, status: nextStatus, attempts: currentAttempts, error: errMsg }
    }

    try {
      const actual = await readPostOrderTaskRow(container, claimedRow.id)
      if (actual) {
        return {
          ok: actual.status === "done",
          status: actual.status,
          attempts: actual.attempts,
          error: finishErrMsg ? `${errMsg}; persist failed: ${finishErrMsg}` : errMsg,
        }
      }
    } catch (readErr) {
      options?.logger?.error?.(
        `[post-order-task] failed to re-read task after retry-state failure order_id=${claimedRow.order_id} task=${claimedRow.task}: ${toSafeErrorMessage(readErr)}`
      )
    }

    return {
      ok: false,
      status: "running",
      attempts: currentAttempts,
      error: finishErrMsg ? `${errMsg}; persist failed: ${finishErrMsg}` : errMsg,
    }
  }
}

export interface FinalizeCompletedOrderResult {
  type: "order"
  order_id: string
  order: OrderConfirmationData | { order_id: string; order_number: string; email: string }
  access_token?: string
  post_order_pending: boolean
}

/**
 * Runs every post-order step after `completeCartWorkflow` succeeds (the point of no return).
 * Every step runs in its own guarded block, is idempotent, and is tracked in `post_order_task`.
 * Never throws and never converts a created order into an error response.
 */
export async function finalizeCompletedOrder(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    orderId: string
    cartId: string | null
    fallbackEmail?: string | null
    uploadIds?: string[]
    ownerToken?: string | null
    logger?: PostOrderLogger | null
    executors?: PostOrderTaskExecutors
  }
): Promise<FinalizeCompletedOrderResult> {
  const basePayload: PostOrderTaskPayload = {
    cart_id: input.cartId,
    upload_ids: [...new Set((input.uploadIds || []).filter(Boolean))],
    email: input.fallbackEmail ?? null,
  }

  let anyPending = false
  let confirmation: OrderConfirmationData | undefined

  const executeGuarded = async (task: PostOrderTaskName) => {
    try {
      const row = await ensurePostOrderTask(container, {
        orderId: input.orderId,
        cartId: input.cartId,
        task,
        payload: basePayload,
      })
      const res = await runSinglePostOrderTask(container, row, {
        ownerToken: input.ownerToken ?? null,
        executors: input.executors,
        logger: input.logger,
      })
      if (!res.ok) {
        anyPending = true
      }
      if (task === "load_confirmation") {
        if (res.confirmation) {
          confirmation = res.confirmation
        } else if (row.status === "done" || res.status === "done") {
          // Previously completed task on a retry request: still load fresh order confirmation if possible
          try {
            confirmation = optionsLoadOrDefault(container, input.orderId, input.executors)
              ? await (input.executors?.loadConfirmation
                  ? input.executors.loadConfirmation(input.orderId)
                  : defaultLoadConfirmation(container, input.orderId))
              : undefined
          } catch (loadErr) {
            anyPending = true
            input.logger?.error?.(
              `[post-order-task] reload confirmation failed order_id=${input.orderId}: ${toSafeErrorMessage(loadErr)}`
            )
          }
        }
      }
    } catch (err) {
      anyPending = true
      input.logger?.error?.(
        `[post-order-task] guarded step failed order_id=${input.orderId} task=${task}: ${toSafeErrorMessage(err)}`
      )
    }
  }

  await executeGuarded("bind_uploads")
  await executeGuarded("send_confirmation_email")
  await executeGuarded("load_confirmation")

  const resolvedEmail = (confirmation?.email || input.fallbackEmail || "").trim()
  let accessToken: string | undefined
  if (resolvedEmail) {
    try {
      accessToken = createOrderAccessToken(input.orderId, resolvedEmail)
    } catch (err) {
      input.logger?.error?.(
        `[post-order-task] access token creation failed order_id=${input.orderId}: ${toSafeErrorMessage(err)}`
      )
    }
  }

  return {
    type: "order",
    order_id: input.orderId,
    order: confirmation ?? {
      order_id: input.orderId,
      order_number: input.orderId,
      email: resolvedEmail,
    },
    ...(accessToken ? { access_token: accessToken } : {}),
    post_order_pending: anyPending,
  }
}

function optionsLoadOrDefault(
  _container: Pick<MedusaContainer, "resolve">,
  _orderId: string,
  _executors?: PostOrderTaskExecutors
): boolean {
  return true
}

/**
 * Background retry worker for pending `post_order_task` rows.
 * Paginates cleanly in batches and runs every pending task idempotently.
 */
export async function retryPendingPostOrderTasks(
  container: Pick<MedusaContainer, "resolve">,
  options?: {
    executors?: PostOrderTaskExecutors
    logger?: PostOrderLogger | null
    batchSize?: number
    now?: Date
    leaseMs?: number
    heartbeatMs?: number
    maxHoldMs?: number
    timeoutMs?: number
  }
): Promise<{ processed: number; completed: number; pending: number; failed: number }> {
  const batchSize = options?.batchSize ?? RETRY_BATCH_SIZE
  const leaseMs = options?.leaseMs ?? POST_ORDER_TASK_LEASE_MS
  const summary = { processed: 0, completed: 0, pending: 0, failed: 0 }
  const seenIds = new Set<string>()
  const pg = resolvePgConnectionOptional(container)

  if (pg) {
    // N29: a worker that crashed on its last allowed attempt leaves a row "running" that
    // no query would pick up again. Once its lease has expired it is marked failed so an
    // operator can see it.
    const exhausted = options?.now
      ? await pg.raw(
          `update "post_order_task"
           set "status" = 'failed',
               "last_error" = coalesce("last_error", 'Worker stopped during the final attempt.'),
               "claim_token" = null,
               "updated_at" = now()
           where "status" = 'running'
             and "attempts" >= ?
             and ("claimed_at" is null or "claimed_at" < ?)
             and "deleted_at" is null
           returning id`,
          [MAX_POST_ORDER_ATTEMPTS, new Date(options.now.getTime() - leaseMs)]
        )
      : await pg.raw(
          `update "post_order_task"
           set "status" = 'failed',
               "last_error" = coalesce("last_error", 'Worker stopped during the final attempt.'),
               "claim_token" = null,
               "updated_at" = now()
           where "status" = 'running'
             and "attempts" >= ?
             and ("claimed_at" is null or "claimed_at" < now() - (? * interval '1 millisecond'))
             and "deleted_at" is null
           returning id`,
          [MAX_POST_ORDER_ATTEMPTS, leaseMs]
        )
    const exhaustedCount = (exhausted.rows || []).length
    if (exhaustedCount > 0) {
      summary.failed += exhaustedCount
      options?.logger?.error?.(
        `[post-order-task] ${exhaustedCount} task(s) marked failed after the final attempt never finished`
      )
    }

    let offset = 0
    while (true) {
      const res = options?.now
        ? await pg.raw(
            `select id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token
             from "post_order_task"
             where (
                 "status" = 'pending'
                 or ("status" = 'running' and ("claimed_at" is null or "claimed_at" < ?))
               )
               and "attempts" < ?
               and "deleted_at" is null
             order by "created_at" asc
             limit ? offset ?`,
            [new Date(options.now.getTime() - leaseMs), MAX_POST_ORDER_ATTEMPTS, batchSize, offset]
          )
        : await pg.raw(
            `select id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token
             from "post_order_task"
             where (
                 "status" = 'pending'
                 or ("status" = 'running' and ("claimed_at" is null or "claimed_at" < now() - (? * interval '1 millisecond')))
               )
               and "attempts" < ?
               and "deleted_at" is null
             order by "created_at" asc
             limit ? offset ?`,
            [leaseMs, MAX_POST_ORDER_ATTEMPTS, batchSize, offset]
          )
      const rows = (res.rows || []).map(normalizeTaskRow)
      if (rows.length === 0) break

      let progressed = false
      for (const row of rows) {
        if (seenIds.has(row.id)) continue
        seenIds.add(row.id)
        progressed = true
        summary.processed += 1
        const out = await runSinglePostOrderTask(container, row, {
          executors: options?.executors,
          logger: options?.logger,
          ...(options?.now ? { now: options.now } : {}),
          leaseMs,
          heartbeatMs: options?.heartbeatMs,
          maxHoldMs: options?.maxHoldMs,
          timeoutMs: options?.timeoutMs,
        })
        if (out.status === "done") summary.completed += 1
        else if (out.status === "failed") summary.failed += 1
        else summary.pending += 1
      }

      if (rows.length < batchSize || !progressed) break
      // Re-read from offset 0 when rows transitioned out of pending; advance only by rows that remained pending
      offset = summary.pending
    }
    return summary
  }

  const podService = container.resolve(POD_MODULE) as PodModuleService
  let skip = 0
  while (true) {
    const rawRows = await podService.listPostOrderTasks(
      { status: "pending" },
      { skip, take: batchSize }
    )
    const rows = rawRows
      .map((r) => normalizeTaskRow(r as unknown as Record<string, unknown>))
      .filter((r) => r.attempts < MAX_POST_ORDER_ATTEMPTS)
    if (rows.length === 0) break

    let progressed = false
    for (const row of rows) {
      if (seenIds.has(row.id)) continue
      seenIds.add(row.id)
      progressed = true
      summary.processed += 1
      const out = await runSinglePostOrderTask(container, row, {
        executors: options?.executors,
        logger: options?.logger,
        ...(options?.now ? { now: options.now } : {}),
        leaseMs,
        heartbeatMs: options?.heartbeatMs,
        maxHoldMs: options?.maxHoldMs,
        timeoutMs: options?.timeoutMs,
      })
      if (out.status === "done") summary.completed += 1
      else if (out.status === "failed") summary.failed += 1
      else summary.pending += 1
    }

    if (rawRows.length < batchSize || !progressed) break
    skip = summary.pending
  }

  return summary
}

/**
 * N24: Finds orders created in the last 48 hours lacking any of the expected
 * `post_order_task` rows, creates the missing rows idempotently (unique on
 * `(order_id, task)`), and executes them so recovered orders complete to `done`.
 */
export async function reconcileMissingPostOrderTasks(
  container: Pick<MedusaContainer, "resolve">,
  options?: {
    nowMs?: number
    windowMs?: number
    batchSize?: number
    runTasks?: boolean
    orderIds?: string[]
    executors?: PostOrderTaskExecutors
    logger?: PostOrderLogger | null
  }
): Promise<{
  orders_reconciled: number
  tasks_created: number
  tasks_completed: number
  tasks_pending: number
  tasks_failed: number
}> {
  const nowMs = options?.nowMs ?? Date.now()
  const windowMs = options?.windowMs ?? RECONCILE_ORDER_WINDOW_MS
  const batchSize = options?.batchSize ?? RECONCILE_BATCH_SIZE
  const runTasks = options?.runTasks !== false
  const cutoff = new Date(nowMs - windowMs)
  const expectedTasks = [...POST_ORDER_TASK_NAMES]

  const summary = {
    orders_reconciled: 0,
    tasks_created: 0,
    tasks_completed: 0,
    tasks_pending: 0,
    tasks_failed: 0,
  }

  const pg = resolvePgConnectionOptional(container)
  if (!pg) {
    throw new Error("reconcileMissingPostOrderTasks requires PG_CONNECTION.")
  }

  const seenOrderIds = new Set<string>()
  const reconciledOrderIds: string[] = []
  const scopedOrderIds =
    Array.isArray(options?.orderIds) && options.orderIds.length > 0 ? options.orderIds : null

  while (true) {
    const scopeClause = scopedOrderIds ? `and o."id" = any(?)` : ""
    const params: unknown[] = [cutoff]
    if (scopedOrderIds) params.push(scopedOrderIds)
    params.push(expectedTasks, expectedTasks.length, batchSize)

    const res = await pg.raw(
      `select o."id" as order_id,
              o."email" as email,
              oc."cart_id" as cart_id
       from "order" o
       left join "order_cart" oc
         on oc."order_id" = o."id" and oc."deleted_at" is null
       where o."deleted_at" is null
         and coalesce(o."is_draft_order", false) = false
         and o."created_at" >= ?
         ${scopeClause}
         and (
           select count(distinct t."task")
           from "post_order_task" t
           where t."order_id" = o."id"
             and t."deleted_at" is null
             and t."task" = any(?)
         ) < ?
       order by o."created_at" asc, o."id" asc
       limit ?`,
      params
    )
    const rows = res.rows || []
    if (rows.length === 0) break

    let progressed = false
    for (const raw of rows) {
      const orderId = String(raw.order_id || "").trim()
      if (!orderId || seenOrderIds.has(orderId)) continue
      seenOrderIds.add(orderId)
      progressed = true

      const cartId = raw.cart_id != null ? String(raw.cart_id) : null
      const email = raw.email != null ? String(raw.email) : null
      const payloadJson = JSON.stringify({
        cart_id: cartId,
        upload_ids: [],
        email,
      } satisfies PostOrderTaskPayload)

      let createdForOrder = 0
      for (const task of expectedTasks) {
        const ins = await pg.raw(
          `insert into "post_order_task"
             ("id", "order_id", "cart_id", "task", "status", "attempts", "payload", "created_at", "updated_at")
           values (?, ?, ?, ?, 'pending', 0, ?::jsonb, now(), now())
           on conflict ("order_id", "task") where deleted_at is null
           do nothing
           returning "id"`,
          [generateTaskId(), orderId, cartId, task, payloadJson]
        )
        if (ins.rows && ins.rows.length > 0) {
          createdForOrder += 1
          summary.tasks_created += 1
        }
      }

      if (createdForOrder > 0) {
        summary.orders_reconciled += 1
        reconciledOrderIds.push(orderId)
      }
    }

    if (rows.length < batchSize || !progressed) break
  }

  if (runTasks && reconciledOrderIds.length > 0) {
    for (const orderId of reconciledOrderIds) {
      const taskRes = await pg.raw(
        `select id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token
         from "post_order_task"
         where "order_id" = ? and "deleted_at" is null
         order by "created_at" asc`,
        [orderId]
      )
      for (const raw of taskRes.rows || []) {
        const taskRow = normalizeTaskRow(raw)
        if (taskRow.status === "done") continue
        const out = await runSinglePostOrderTask(container, taskRow, {
          executors: options?.executors,
          logger: options?.logger,
        })
        if (out.status === "done") summary.tasks_completed += 1
        else if (out.status === "failed") summary.tasks_failed += 1
        else summary.tasks_pending += 1
      }
    }
  }

  return summary
}
