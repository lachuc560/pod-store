import { readdir, stat, unlink } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"
import type { IFileModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { resolveStorageProviderKind } from "../lib/file-storage-config"
import {
  isMissingStorageFileError,
  resolvePgConnectionOptional,
} from "../lib/upload-attachments"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"

export const ORPHAN_UPLOAD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const UPLOAD_KEY_MARKER = "pod-upload-"

export interface StoredFileEntry {
  storageKey: string
  mtimeMs: number
  absolutePath?: string
}

export interface ReconcileOrphanUploadsOptions {
  dryRun?: boolean
  nowMs?: number
  maxAgeMs?: number
  privateUploadDir?: string
  /**
   * Optional custom lister (used for S3 or tests). When omitted in local storage mode,
   * scans the configured `LOCAL_PRIVATE_UPLOAD_DIR` / `PRIVATE_DATA_ROOT/uploads` directory.
   */
  listStoredFiles?: () => Promise<StoredFileEntry[]>
  env?: Record<string, string | undefined>
}

export interface ReconcileOrphanUploadsResult {
  dry_run: boolean
  scanned: number
  orphans_found: number
  deleted: number
  failed: number
  orphan_keys: string[]
}

export function resolveLocalPrivateUploadDir(
  env: Record<string, string | undefined> = process.env
): string {
  const explicit = (env.LOCAL_PRIVATE_UPLOAD_DIR || "").trim()
  if (explicit) {
    return isAbsolute(explicit) ? explicit : resolve(process.cwd(), explicit)
  }
  const privateRoot = (env.PRIVATE_DATA_ROOT || "").trim()
  if (privateRoot) {
    const dir = `${privateRoot.replace(/\/+$/, "")}/uploads`
    return isAbsolute(dir) ? dir : resolve(process.cwd(), dir)
  }
  return resolve(process.cwd(), "uploads/private")
}

async function listLocalPrivateUploadFiles(dir: string): Promise<StoredFileEntry[]> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }

  const out: StoredFileEntry[] = []
  for (const name of entries) {
    if (!name.includes(UPLOAD_KEY_MARKER)) continue
    const fullPath = join(dir, name)
    try {
      const info = await stat(fullPath)
      if (!info.isFile()) continue
      out.push({
        storageKey: name,
        mtimeMs: info.mtimeMs,
        absolutePath: fullPath,
      })
    } catch {
      // Skip files that disappeared concurrently
    }
  }
  return out
}

async function findExistingUploadKeys(
  container: Pick<MedusaContainer, "resolve">,
  keys: string[]
): Promise<Set<string>> {
  const existing = new Set<string>()
  if (keys.length === 0) return existing

  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const chunkSize = 500
    for (let i = 0; i < keys.length; i += chunkSize) {
      const slice = keys.slice(i, i + chunkSize)
      const res = await pg.raw(
        `select "storage_key" from "pod_upload" where "storage_key" = any(?) and "deleted_at" is null`,
        [slice]
      )
      for (const row of res.rows || []) {
        if (typeof row.storage_key === "string") {
          existing.add(row.storage_key)
        }
      }
    }
    return existing
  }

  const podService = container.resolve(POD_MODULE) as PodModuleService
  let skip = 0
  const take = 200
  while (true) {
    const batch = await podService.listPodUploads({}, { skip, take })
    for (const row of batch) {
      if (row.storage_key) existing.add(row.storage_key)
    }
    if (batch.length < take) break
    skip += take
  }
  return existing
}

/**
 * Weekly storage reconciliation job (Item 5 / N13):
 * Lists stored upload files without a matching `pod_upload` database row and removes
 * orphans older than 7 days (or only reports them when `dryRun: true`).
 */
export async function reconcileOrphanUploads(
  container: Pick<MedusaContainer, "resolve">,
  options: ReconcileOrphanUploadsOptions = {}
): Promise<ReconcileOrphanUploadsResult> {
  const env = options.env ?? process.env
  const dryRun =
    options.dryRun !== undefined
      ? options.dryRun
      : String(env.RECONCILE_UPLOADS_DRY_RUN || "").toLowerCase() === "true"
  const nowMs = options.nowMs ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? ORPHAN_UPLOAD_MAX_AGE_MS
  const cutoffMs = nowMs - maxAgeMs

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info: (msg: string) => void
    warn?: (msg: string) => void
  }

  let storedFiles: StoredFileEntry[]
  if (options.listStoredFiles) {
    storedFiles = await options.listStoredFiles()
  } else {
    const provider = resolveStorageProviderKind(env)
    if (provider === "local") {
      const dir = options.privateUploadDir || resolveLocalPrivateUploadDir(env)
      storedFiles = await listLocalPrivateUploadFiles(dir)
    } else {
      logger.warn?.(
        "Orphan upload reconciliation skipped automatic listing for S3 without a custom lister."
      )
      storedFiles = []
    }
  }

  const uploadEntries = storedFiles.filter((f) => f.storageKey.includes(UPLOAD_KEY_MARKER))
  const oldCandidates = uploadEntries.filter((f) => Number.isFinite(f.mtimeMs) && f.mtimeMs < cutoffMs)

  const existingKeys = await findExistingUploadKeys(
    container,
    oldCandidates.map((c) => c.storageKey)
  )

  const orphans = oldCandidates.filter((c) => !existingKeys.has(c.storageKey))
  const orphanKeys = orphans.map((o) => o.storageKey)

  let deleted = 0
  let failed = 0

  if (!dryRun && orphans.length > 0) {
    let fileService: IFileModuleService | null = null
    try {
      fileService = container.resolve(Modules.FILE) as IFileModuleService
    } catch {
      fileService = null
    }

    for (const orphan of orphans) {
      try {
        if (fileService && typeof fileService.deleteFiles === "function") {
          await fileService.deleteFiles([orphan.storageKey])
        } else if (orphan.absolutePath) {
          await unlink(orphan.absolutePath)
        } else {
          throw new Error("No deletion handler available for orphan upload")
        }
        deleted += 1
      } catch (err) {
        if (isMissingStorageFileError(err)) {
          deleted += 1
          continue
        }
        // If local path still exists and fileService failed to resolve it, try direct unlink
        if (orphan.absolutePath) {
          try {
            await unlink(orphan.absolutePath)
            deleted += 1
            continue
          } catch (unlinkErr) {
            if (isMissingStorageFileError(unlinkErr)) {
              deleted += 1
              continue
            }
            // Fall through to failed counter
          }
        }
        failed += 1
      }
    }
  }

  logger.info(
    `Orphan upload reconciliation complete: dry_run=${dryRun} scanned=${uploadEntries.length} orphans_found=${orphans.length} deleted=${deleted} failed=${failed}`
  )

  return {
    dry_run: dryRun,
    scanned: uploadEntries.length,
    orphans_found: orphans.length,
    deleted,
    failed,
    orphan_keys: orphanKeys,
  }
}

export default async function reconcileOrphanUploadsJob(container: MedusaContainer) {
  return reconcileOrphanUploads(container)
}

export const config = {
  name: "reconcile-orphan-uploads",
  schedule: "0 3 * * 0",
}
