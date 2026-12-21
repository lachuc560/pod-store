import type { IFileModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  claimAbandonedUploadsForDeletion,
  DELETING_UPLOAD_LEASE_MS,
  deleteClaimedUploadRow,
  isMissingStorageFileError,
  resolvePgConnectionOptional,
} from "../lib/upload-attachments"
import { ABANDONED_UPLOAD_TTL_MS } from "../lib/upload-security"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"

const BATCH_SIZE = 100

/**
 * Deletes uploads that were never attached to a cart, order, review, or support ticket
 * after ABANDONED_UPLOAD_TTL_MS (24 hours).
 *
 * Atomically claims eligible rows by transitioning `status: 'ready' -> 'deleting'`
 * via a conditional SQL update before touching file storage, and deletes only rows
 * that this run claimed.
 */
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

export async function cleanupAbandonedUploads(
  container: Pick<MedusaContainer, "resolve">,
  nowMs = Date.now()
): Promise<{ claimed: number; deleted: number; failed: number }> {
  const fileService = container.resolve(Modules.FILE) as IFileModuleService
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info: (msg: string) => void
    warn?: (msg: string) => void
  }

  const cutoff = new Date(nowMs - ABANDONED_UPLOAD_TTL_MS)
  const now = new Date(nowMs)
  const pg = resolvePgConnectionOptional(container)

  let claimedTotal = 0
  let deleted = 0
  let failed = 0

  if (pg) {
    while (true) {
      const claimed = await claimAbandonedUploadsForDeletion(
        pg,
        cutoff,
        BATCH_SIZE,
        now,
        DELETING_UPLOAD_LEASE_MS
      )
      if (claimed.length === 0) break
      claimedTotal += claimed.length

      for (const item of claimed) {
        try {
          await deleteStorageFileIdempotent(fileService, item.storage_key)
          await deleteClaimedUploadRow(pg, item.id)
          deleted += 1
        } catch {
          failed += 1
        }
      }

      if (claimed.length < BATCH_SIZE) break
    }
  } else {
    // Support unit-test containers exposing an explicit conditional claim method on podService.
    const podService = container.resolve(POD_MODULE) as PodModuleService & {
      claimAbandonedUploadsForDeletion?: (
        cutoffDate: Date,
        limit: number,
        nowDate: Date
      ) => Promise<Array<{ id: string; storage_key: string }>>
    }

    if (typeof podService.claimAbandonedUploadsForDeletion !== "function") {
      throw new Error(
        "cleanupAbandonedUploads requires PG_CONNECTION or podService.claimAbandonedUploadsForDeletion for atomic claiming."
      )
    }

    while (true) {
      const claimed = await podService.claimAbandonedUploadsForDeletion(cutoff, BATCH_SIZE, now)
      if (claimed.length === 0) break
      claimedTotal += claimed.length

      for (const item of claimed) {
        try {
          await deleteStorageFileIdempotent(fileService, item.storage_key)
          await podService.deletePodUploads([item.id])
          deleted += 1
        } catch {
          failed += 1
        }
      }

      if (claimed.length < BATCH_SIZE) break
    }
  }

  logger.info(
    `Abandoned upload cleanup complete: claimed=${claimedTotal} deleted=${deleted} failed=${failed}`
  )
  return { claimed: claimedTotal, deleted, failed }
}

export default async function cleanupAbandonedUploadsJob(container: MedusaContainer) {
  return cleanupAbandonedUploads(container)
}

export const config = {
  name: "cleanup-abandoned-uploads",
  schedule: "0 * * * *",
}
