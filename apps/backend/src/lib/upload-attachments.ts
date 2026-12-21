import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { UploadPurpose } from "./upload-security"

export type UploadLifecycleStatus = "ready" | "attached" | "deleting"

export interface KnexQueryLike {
  raw(sql: string, bindings?: unknown[]): Promise<{ rows?: Array<Record<string, unknown>> }>
  transaction?: <T>(cb: (trx: KnexQueryLike) => Promise<T>) => Promise<T>
}

export class UploadAttachmentError extends Error {
  readonly status: number
  readonly code:
    | "not_found"
    | "wrong_purpose"
    | "wrong_owner"
    | "already_attached"
    | "deleting"
    | "not_ready"

  constructor(
    status: number,
    code: UploadAttachmentError["code"],
    message: string
  ) {
    super(message)
    this.name = "UploadAttachmentError"
    this.status = status
    this.code = code
  }
}

export interface PodUploadRowSummary {
  id: string
  storage_key: string
  status: UploadLifecycleStatus
  purpose: string
  owner_token: string
  owner_key: string | null
  width: number
  height: number
  content_type: string
  attached_cart_id: string | null
  attached_order_id: string | null
  attached_entity_type: string | null
  attached_entity_id: string | null
}

export function resolvePgConnectionOptional(
  container: Pick<MedusaContainer, "resolve"> | null | undefined
): KnexQueryLike | null {
  if (!container) return null
  try {
    const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as KnexQueryLike
    if (pg && typeof pg.raw === "function") return pg
    return null
  } catch {
    return null
  }
}

function mapRow(raw: Record<string, unknown>): PodUploadRowSummary {
  return {
    id: String(raw.id),
    storage_key: String(raw.storage_key),
    status: (raw.status as UploadLifecycleStatus) || "ready",
    purpose: String(raw.purpose || "personalisation"),
    owner_token: String(raw.owner_token || ""),
    owner_key: raw.owner_key != null ? String(raw.owner_key) : null,
    width: Number(raw.width || 0),
    height: Number(raw.height || 0),
    content_type: String(raw.content_type || "image/jpeg"),
    attached_cart_id: raw.attached_cart_id != null ? String(raw.attached_cart_id) : null,
    attached_order_id: raw.attached_order_id != null ? String(raw.attached_order_id) : null,
    attached_entity_type:
      raw.attached_entity_type != null ? String(raw.attached_entity_type) : null,
    attached_entity_id: raw.attached_entity_id != null ? String(raw.attached_entity_id) : null,
  }
}

async function inspectUploadRow(
  db: KnexQueryLike,
  uploadId: string
): Promise<PodUploadRowSummary | null> {
  const res = await db.raw(
    `select id, storage_key, status, purpose, owner_token, owner_key, width, height, content_type,
            attached_cart_id, attached_order_id, attached_entity_type, attached_entity_id
     from "pod_upload"
     where "id" = ? and "deleted_at" is null
     limit 1`,
    [uploadId]
  )
  const row = res.rows?.[0]
  return row ? mapRow(row) : null
}

export const DELETING_UPLOAD_LEASE_MS = 15 * 60 * 1000 // 15 minutes

/**
 * Returns true when a storage deletion error indicates the file is already absent
 * (ENOENT, S3 NoSuchKey/NotFound, HTTP 404). Missing files count as deleted.
 */
export function isMissingStorageFileError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as {
    code?: string
    name?: string
    status?: number
    statusCode?: number
    message?: string
    cause?: { code?: string; name?: string; status?: number; statusCode?: number; message?: string }
    $metadata?: { httpStatusCode?: number }
  }
  const codes = [e.code, e.name, e.cause?.code, e.cause?.name]
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.toLowerCase())
  if (
    codes.some(
      (c) =>
        c === "enoent" ||
        c === "nosuchkey" ||
        c === "notfound" ||
        c === "not_found" ||
        c === "404"
    )
  ) {
    return true
  }
  const statuses = [e.status, e.statusCode, e.cause?.status, e.cause?.statusCode, e.$metadata?.httpStatusCode]
  if (statuses.includes(404)) return true
  const msg = `${e.message || ""} ${e.cause?.message || ""}`
  return /\b(enoent|no such file|nosuchkey|not found|does not exist)\b/i.test(msg)
}

/**
 * Atomically claims unattached `ready` uploads older than `cutoff`, OR stale `deleting`
 * uploads whose deletion lease (`updated_at`) is older than `deletingLeaseMs` (15 minutes),
 * setting `status = 'deleting'` and refreshing `updated_at = now`.
 * Only rows returned by this conditional update may be deleted by the cleanup job.
 */
export async function claimAbandonedUploadsForDeletion(
  db: KnexQueryLike,
  cutoff: Date,
  limit = 100,
  now: Date = new Date(),
  deletingLeaseMs = DELETING_UPLOAD_LEASE_MS
): Promise<Array<{ id: string; storage_key: string }>> {
  const staleDeletingCutoff = new Date(now.getTime() - deletingLeaseMs)
  const res = await db.raw(
    `with candidates as (
       select "id"
       from "pod_upload"
       where "attached_cart_id" is null
         and "attached_order_id" is null
         and "attached_entity_id" is null
         and "deleted_at" is null
         and (
           ("status" = 'ready' and "created_at" < ?)
           or ("status" = 'deleting' and "updated_at" < ?)
         )
       order by "created_at" asc
       limit ?
       for update skip locked
     )
     update "pod_upload" u
     set "status" = 'deleting',
         "updated_at" = ?
     from candidates c
     where u."id" = c."id"
       and u."attached_cart_id" is null
       and u."attached_order_id" is null
       and u."attached_entity_id" is null
       and u."deleted_at" is null
       and (
         (u."status" = 'ready' and u."created_at" < ?)
         or (u."status" = 'deleting' and u."updated_at" < ?)
       )
     returning u."id", u."storage_key"`,
    [cutoff, staleDeletingCutoff, limit, now, cutoff, staleDeletingCutoff]
  )
  return (res.rows || []).map((r) => ({
    id: String(r.id),
    storage_key: String(r.storage_key),
  }))
}

/**
 * Deletes a previously claimed (`status = 'deleting'`) upload row from `pod_upload`.
 * Refuses to delete rows that are not in `deleting` state.
 */
export async function deleteClaimedUploadRow(
  db: KnexQueryLike,
  uploadId: string
): Promise<boolean> {
  const res = await db.raw(
    `delete from "pod_upload"
     where "id" = ?
       and "status" = 'deleting'
       and "attached_cart_id" is null
       and "attached_order_id" is null
       and "attached_entity_id" is null
     returning "id"`,
    [uploadId]
  )
  return Boolean(res.rows && res.rows.length > 0)
}

/**
 * Atomically attaches a `ready` upload to a review or support ticket inside a caller's transaction.
 * Refuses any upload whose status is not `ready` (including `deleting` or already `attached`),
 * or whose `purpose` or `owner_key` does not match.
 */
export async function attachScopedUploadAtomic(
  db: KnexQueryLike,
  input: {
    uploadId: string
    expectedPurpose: Exclude<UploadPurpose, "personalisation">
    expectedOwnerKey: string
    entityType: "review" | "support_ticket"
    entityId: string
    now?: Date
  }
): Promise<PodUploadRowSummary> {
  const now = input.now ?? new Date()
  const updated = await db.raw(
    `update "pod_upload"
     set "status" = 'attached',
         "attached_entity_type" = ?,
         "attached_entity_id" = ?,
         "updated_at" = ?
     where "id" = ?
       and "status" = 'ready'
       and "purpose" = ?
       and "owner_key" = ?
       and "attached_cart_id" is null
       and "attached_order_id" is null
       and "attached_entity_id" is null
       and "deleted_at" is null
     returning id, storage_key, status, purpose, owner_token, owner_key, width, height, content_type,
               attached_cart_id, attached_order_id, attached_entity_type, attached_entity_id`,
    [
      input.entityType,
      input.entityId,
      now,
      input.uploadId,
      input.expectedPurpose,
      input.expectedOwnerKey,
    ]
  )

  if (updated.rows && updated.rows.length > 0) {
    return mapRow(updated.rows[0])
  }

  const row = await inspectUploadRow(db, input.uploadId)
  if (!row) {
    throw new UploadAttachmentError(400, "not_found", "Attached photo upload was not found.")
  }
  if (row.purpose !== input.expectedPurpose) {
    throw new UploadAttachmentError(
      403,
      "wrong_purpose",
      input.entityType === "review"
        ? "This upload cannot be attached to a review."
        : "This upload cannot be attached to a support ticket."
    )
  }
  if (!row.owner_key || row.owner_key !== input.expectedOwnerKey) {
    throw new UploadAttachmentError(
      403,
      "wrong_owner",
      input.entityType === "review"
        ? "This upload does not belong to your review invitation."
        : "This upload does not belong to your support submission."
    )
  }
  if (row.status === "deleting") {
    throw new UploadAttachmentError(
      409,
      "deleting",
      "This uploaded photo has expired and is being removed. Please upload your photo again."
    )
  }
  if (
    row.status === "attached" ||
    row.attached_entity_id ||
    row.attached_cart_id ||
    row.attached_order_id
  ) {
    throw new UploadAttachmentError(
      409,
      "already_attached",
      "This upload has already been attached."
    )
  }
  throw new UploadAttachmentError(
    409,
    "not_ready",
    "This upload is not available to attach. Please upload your photo again."
  )
}

/**
 * Atomically attaches a `ready` personalisation upload to a cart in a single conditional UPDATE.
 * When `allowSameCartReuse` is true, permits an upload already `attached` to the SAME `cartId`
 * (and not yet bound to an order, and matching `ownerToken` if provided) for edits/quantity updates
 * or reusing the same photo on another line in the same cart.
 */
export async function attachPersonalisationUploadToCartAtomic(
  db: KnexQueryLike,
  input: {
    uploadId: string
    cartId: string
    ownerToken?: string | null
    allowSameCartReuse?: boolean
    now?: Date
  }
): Promise<PodUploadRowSummary> {
  const now = input.now ?? new Date()

  // Primary atomic transition: ready -> attached for this cart + owner
  if (input.ownerToken) {
    const claimed = await db.raw(
      `update "pod_upload"
       set "status" = 'attached',
           "attached_cart_id" = ?,
           "attached_entity_type" = 'cart',
           "attached_entity_id" = ?,
           "updated_at" = ?
       where "id" = ?
         and "status" = 'ready'
         and "purpose" = 'personalisation'
         and ("owner_token" = ? or "owner_key" = ?)
         and "attached_cart_id" is null
         and "attached_order_id" is null
         and "attached_entity_id" is null
         and "deleted_at" is null
       returning id, storage_key, status, purpose, owner_token, owner_key, width, height, content_type,
                 attached_cart_id, attached_order_id, attached_entity_type, attached_entity_id`,
      [input.cartId, input.cartId, now, input.uploadId, input.ownerToken, input.ownerToken]
    )
    if (claimed.rows && claimed.rows.length > 0) {
      return mapRow(claimed.rows[0])
    }
  }

  const row = await inspectUploadRow(db, input.uploadId)
  if (!row) {
    throw new UploadAttachmentError(400, "not_found", "Uploaded photo was not found.")
  }
  if (row.purpose !== "personalisation") {
    throw new UploadAttachmentError(
      403,
      "wrong_purpose",
      "Uploaded photo cannot be used for product personalization."
    )
  }
  if (row.status === "deleting") {
    throw new UploadAttachmentError(
      409,
      "deleting",
      "Uploaded photo has expired and is being removed. Please upload it again."
    )
  }
  if (row.attached_order_id) {
    throw new UploadAttachmentError(
      409,
      "already_attached",
      "Uploaded photo is already attached to a placed order."
    )
  }
  if (
    input.allowSameCartReuse &&
    row.status === "attached" &&
    row.attached_cart_id === input.cartId &&
    (!input.ownerToken || row.owner_token === input.ownerToken)
  ) {
    return row
  }
  if (row.attached_cart_id && row.attached_cart_id !== input.cartId) {
    throw new UploadAttachmentError(
      403,
      "wrong_owner",
      "Uploaded photo belongs to another cart."
    )
  }
  if (row.attached_entity_id && row.attached_entity_type !== "cart") {
    throw new UploadAttachmentError(
      409,
      "already_attached",
      "Uploaded photo has already been attached."
    )
  }
  if (!input.ownerToken || (row.owner_token !== input.ownerToken && row.owner_key !== input.ownerToken)) {
    throw new UploadAttachmentError(
      403,
      "wrong_owner",
      "Uploaded photo belongs to another session."
    )
  }
  throw new UploadAttachmentError(
    409,
    "not_ready",
    "Uploaded photo is not ready to attach. Please upload it again."
  )
}

/**
 * Atomically binds a personalisation upload to a placed order.
 * - If `cartId` is provided, promotes an upload already attached to `cartId` (status = 'attached',
 *   attached_order_id IS NULL) to `attached_order_id = orderId`, OR attaches a `ready` upload owned by `ownerToken`.
 * - If `cartId` is omitted (direct order attach), strictly requires `status = 'ready'` and sets `status = 'attached'`.
 * Always refuses `status = 'deleting'`, wrong purpose, or uploads attached to another cart or order.
 */
export async function attachPersonalisationUploadToOrderAtomic(
  db: KnexQueryLike,
  input: {
    uploadId: string
    orderId: string
    cartId?: string | null
    ownerToken?: string | null
    now?: Date
  }
): Promise<PodUploadRowSummary> {
  const now = input.now ?? new Date()

  if (input.cartId) {
    const promoted = await db.raw(
      `update "pod_upload"
       set "status" = 'attached',
           "attached_order_id" = ?,
           "attached_entity_type" = 'order',
           "attached_entity_id" = ?,
           "updated_at" = ?
       where "id" = ?
         and "purpose" = 'personalisation'
         and "deleted_at" is null
         and "status" = 'attached'
         and "attached_cart_id" = ?
         and ("attached_order_id" is null or "attached_order_id" = ?)
       returning id, storage_key, status, purpose, owner_token, owner_key, width, height, content_type,
                 attached_cart_id, attached_order_id, attached_entity_type, attached_entity_id`,
      [input.orderId, input.orderId, now, input.uploadId, input.cartId, input.orderId]
    )
    if (promoted.rows && promoted.rows.length > 0) {
      return mapRow(promoted.rows[0])
    }
  } else {
    const ownerClause = input.ownerToken
      ? `and ("owner_token" = ? or "owner_key" = ?)`
      : ""
    const bindings: unknown[] = [input.orderId, input.orderId, now, input.uploadId]
    if (input.ownerToken) {
      bindings.push(input.ownerToken, input.ownerToken)
    }
    const claimed = await db.raw(
      `update "pod_upload"
       set "status" = 'attached',
           "attached_order_id" = ?,
           "attached_entity_type" = 'order',
           "attached_entity_id" = ?,
           "updated_at" = ?
       where "id" = ?
         and "status" = 'ready'
         and "purpose" = 'personalisation'
         ${ownerClause}
         and "attached_cart_id" is null
         and "attached_order_id" is null
         and "attached_entity_id" is null
         and "deleted_at" is null
       returning id, storage_key, status, purpose, owner_token, owner_key, width, height, content_type,
                 attached_cart_id, attached_order_id, attached_entity_type, attached_entity_id`,
      bindings
    )
    if (claimed.rows && claimed.rows.length > 0) {
      return mapRow(claimed.rows[0])
    }
  }

  const row = await inspectUploadRow(db, input.uploadId)
  if (!row) {
    throw new UploadAttachmentError(400, "not_found", "Uploaded photo was not found.")
  }
  if (row.purpose !== "personalisation") {
    throw new UploadAttachmentError(
      403,
      "wrong_purpose",
      "Uploaded photo cannot be attached to an order."
    )
  }
  if (row.status === "deleting") {
    throw new UploadAttachmentError(
      409,
      "deleting",
      "Uploaded photo is being deleted and cannot be attached to an order."
    )
  }
  if (row.status === "attached" && row.attached_order_id === input.orderId) {
    return row
  }
  if (row.attached_order_id && row.attached_order_id !== input.orderId) {
    throw new UploadAttachmentError(
      409,
      "already_attached",
      "Uploaded photo is already attached to another order."
    )
  }
  if (input.cartId && row.attached_cart_id !== input.cartId) {
    throw new UploadAttachmentError(
      403,
      "wrong_owner",
      "Uploaded photo does not belong to this cart."
    )
  }
  throw new UploadAttachmentError(
    409,
    "not_ready",
    "Uploaded photo is not ready to attach to this order."
  )
}
