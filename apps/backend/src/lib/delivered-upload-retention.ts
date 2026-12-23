import type { IFileModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  DELETING_UPLOAD_LEASE_MS,
  isMissingStorageFileError,
  type KnexQueryLike,
  resolvePgConnectionOptional,
} from "./upload-attachments"

export const DELIVERED_UPLOAD_RETENTION_DAYS = 90
export const DELIVERED_UPLOAD_RETENTION_MS =
  DELIVERED_UPLOAD_RETENTION_DAYS * 24 * 60 * 60 * 1000
const DEFAULT_BATCH_SIZE = 100

export interface ClaimedDeliveredUpload {
  id: string
  storage_key: string
  order_id: string
}

export interface CleanupDeliveredUploadsResult {
  claimed: number
  deleted: number
  failed: number
}

/**
 * Atomically claims customer `personalisation` uploads attached to orders that:
 *  1) Have `fulfil_order_state.status = 'delivered'`, `manual_review = false`,
 *     empty `attention_reason`, and no dispute audit log entry, AND
 *  2) Have at least one non-cancelled `fulfil_request`, and EVERY non-cancelled
 *     `fulfil_request` on the order is `'delivered'` with `delivered_at <= cutoff`.
 *
 * Also re-claims stale `'deleting'` rows whose lease expired (> 15 min) so retries
 * remain idempotent after transient storage failures.
 */
export async function claimDeliveredOrderUploadsForDeletion(
  db: KnexQueryLike,
  cutoff: Date,
  limit = DEFAULT_BATCH_SIZE,
  now: Date = new Date(),
  deletingLeaseMs = DELETING_UPLOAD_LEASE_MS
): Promise<ClaimedDeliveredUpload[]> {
  const staleDeletingCutoff = new Date(now.getTime() - deletingLeaseMs)
  const res = await db.raw(
    `with candidates as (
       select
         u."id",
         coalesce(
           u."attached_order_id",
           case when u."attached_entity_type" = 'order' then u."attached_entity_id" else null end
         ) as "order_id"
       from "pod_upload" u
       join "fulfil_order_state" s
         on s."order_id" = coalesce(
           u."attached_order_id",
           case when u."attached_entity_type" = 'order' then u."attached_entity_id" else null end
         )
        and s."deleted_at" is null
       where u."deleted_at" is null
         and u."purpose" = 'personalisation'
         and (
           u."status" = 'attached'
           or (u."status" = 'deleting' and u."updated_at" < ?)
         )
         and s."status" = 'delivered'
         and coalesce(s."manual_review", false) = false
         and coalesce(trim(s."attention_reason"), '') = ''
         and not exists (
           select 1
           from "fulfil_audit_log" a
           where a."order_id" = s."order_id"
             and a."deleted_at" is null
             and (
               a."action" = 'payment_alert_dispute'
               or lower(coalesce(a."reason", '')) like '%dispute%'
             )
         )
         and exists (
           select 1
           from "fulfil_request" q_has
           where q_has."order_id" = s."order_id"
             and q_has."deleted_at" is null
             and q_has."status" <> 'cancelled'
         )
         and not exists (
           select 1
           from "fulfil_request" q_open
           where q_open."order_id" = s."order_id"
             and q_open."deleted_at" is null
             and q_open."status" <> 'cancelled'
             and (
               q_open."status" <> 'delivered'
               or q_open."delivered_at" is null
               or q_open."delivered_at" > ?
             )
         )
       order by u."created_at" asc
       limit ?
       for update of u skip locked
     )
     update "pod_upload" u
     set "status" = 'deleting',
         "updated_at" = ?
     from candidates c
     where u."id" = c."id"
       and u."deleted_at" is null
       and (
         u."status" = 'attached'
         or (u."status" = 'deleting' and u."updated_at" < ?)
       )
     returning u."id", u."storage_key", c."order_id"`,
    [staleDeletingCutoff, cutoff, limit, now, staleDeletingCutoff]
  )

  return (res.rows || []).map((r) => ({
    id: String(r.id),
    storage_key: String(r.storage_key),
    order_id: String(r.order_id),
  }))
}

export async function deleteClaimedDeliveredUploadRow(
  db: KnexQueryLike,
  uploadId: string
): Promise<boolean> {
  const res = await db.raw(
    `delete from "pod_upload"
     where "id" = ?
       and "status" = 'deleting'
     returning "id"`,
    [uploadId]
  )
  return Boolean(res.rows && res.rows.length > 0)
}

async function deleteStorageFileIdempotent(
  fileService: IFileModuleService,
  storageKey: string
): Promise<void> {
  try {
    await fileService.deleteFiles([storageKey])
  } catch (err) {
    if (isMissingStorageFileError(err)) {
      return
    }
    throw err
  }
}

export interface CleanupDeliveredOrderUploadsOptions {
  nowMs?: number
  retentionDays?: number
  batchSize?: number
}

/**
 * Daily retention job (7.6): deletes customer-uploaded personalization photos 90 days
 * after all parcels of a clean `delivered` order were delivered. Never deletes uploads
 * for undelivered orders, orders under dispute, or orders flagged `needs_attention` /
 * `manual_review`.
 */
export async function cleanupDeliveredOrderUploads(
  container: Pick<MedusaContainer, "resolve">,
  options: CleanupDeliveredOrderUploadsOptions = {}
): Promise<CleanupDeliveredUploadsResult> {
  const pg = resolvePgConnectionOptional(container)
  if (!pg) {
    throw new Error("cleanupDeliveredOrderUploads requires PG_CONNECTION.")
  }

  const fileService = container.resolve(Modules.FILE) as IFileModuleService
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info: (msg: string) => void
  }

  const nowMs = options.nowMs ?? Date.now()
  const retentionDays = options.retentionDays ?? DELIVERED_UPLOAD_RETENTION_DAYS
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const now = new Date(nowMs)
  const cutoff = new Date(nowMs - retentionDays * 24 * 60 * 60 * 1000)

  let claimedTotal = 0
  let deleted = 0
  let failed = 0

  while (true) {
    const claimed = await claimDeliveredOrderUploadsForDeletion(pg, cutoff, batchSize, now)
    if (claimed.length === 0) break
    claimedTotal += claimed.length

    for (const item of claimed) {
      try {
        await deleteStorageFileIdempotent(fileService, item.storage_key)
        await deleteClaimedDeliveredUploadRow(pg, item.id)
        deleted += 1
      } catch {
        failed += 1
      }
    }

    if (claimed.length < batchSize) break
  }

  logger.info(
    `Delivered order upload retention cleanup complete (${retentionDays}d): claimed=${claimedTotal} deleted=${deleted} failed=${failed}`
  )
  return { claimed: claimedTotal, deleted, failed }
}
