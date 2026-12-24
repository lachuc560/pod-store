import { readdir, unlink } from "node:fs/promises"
import { join, resolve } from "node:path"
import type { IFileModuleService } from "@medusajs/framework/types"
import {
  resolveManualBundlesDir,
  resolvePrivateFulfilAssetsDir,
  resolvePrivatePrintDir,
} from "../modules/fulfil/adapters/dry-run"
import { parsePrintStorageKey, safeSlug } from "../modules/fulfil/print-builder"
import { isMissingStorageFileError, type KnexQueryLike } from "./upload-attachments"

export type FileDeleter = Pick<IFileModuleService, "deleteFiles">

export async function deleteStorageFileIdempotent(
  fileService: FileDeleter,
  storageKey: string
): Promise<void> {
  try {
    await fileService.deleteFiles([storageKey])
  } catch (err) {
    if (isMissingStorageFileError(err)) return
    throw err
  }
}

/**
 * Each print file is also written to the private disk, once per attempt, and copied into the
 * bundle of a manual order. Every copy is named `…flprint_<order>_<line id>….png`.
 */
async function deleteLocalPrintCopies(
  lineItemIds: string[],
  env: Record<string, string | undefined>
): Promise<void> {
  const slugs = lineItemIds.filter(Boolean).map(safeSlug)
  if (slugs.length === 0) return
  const isCopy = (name: string) => {
    const start = name.indexOf("flprint_")
    if (start === -1 || !name.endsWith(".png")) return false
    const rest = name.slice(start)
    return slugs.some((s) => rest.includes(`_${s}_`) || rest.endsWith(`_${s}.png`))
  }
  const list = async (dir: string) => {
    try {
      return await readdir(dir, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return []
      throw err
    }
  }

  const manualDir = resolveManualBundlesDir(undefined, env)
  const bundles = (await list(manualDir))
    .filter((e) => e.isDirectory() && e.name.endsWith("-bundle"))
    .map((e) => join(manualDir, e.name))
  const dirs = new Set(
    [resolvePrivatePrintDir(undefined, env), resolvePrivateFulfilAssetsDir(env), ...bundles].map((d) =>
      resolve(d)
    )
  )
  for (const dir of dirs) {
    for (const entry of await list(dir)) {
      if (!entry.isFile() || !isCopy(entry.name)) continue
      try {
        await unlink(join(dir, entry.name))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
      }
    }
  }
}

/**
 * Deletes every print file made for an order: the current ones, those of earlier attempts named in
 * the supplier requests, and the copies on disk. The keys are cleared last, so a failure leaves
 * them in place for the next try.
 */
export async function deletePrintFilesOfOrder(
  db: KnexQueryLike,
  fileService: FileDeleter,
  orderId: string,
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  const lines =
    (
      await db.raw(
        `select "order_line_item_id", "print_file_key" from "fulfil_order_line" where "order_id" = ?`,
        [orderId]
      )
    ).rows || []
  const requests =
    (
      await db.raw(
        `select "payload_json" from "fulfil_request" where "order_id" = ? and "payload_json" is not null`,
        [orderId]
      )
    ).rows || []

  const keys = new Set<string>()
  for (const l of lines) if (l.print_file_key) keys.add(String(l.print_file_key))
  for (const r of requests) {
    for (const [, value] of JSON.stringify(r.payload_json).matchAll(/"([^"\\]*flprint_[^"\\]*\.png)"/g)) {
      if (parsePrintStorageKey(value, env.S3_PREFIX).ok) keys.add(value)
    }
  }

  for (const key of keys) await deleteStorageFileIdempotent(fileService, key)
  await deleteLocalPrintCopies(
    lines.map((l) => String(l.order_line_item_id || "")),
    env
  )
  await db.raw(
    `update "fulfil_order_line"
        set "print_file_key" = null, "print_file_dev_path" = null, "updated_at" = now()
      where "order_id" = ?
        and ("print_file_key" is not null or "print_file_dev_path" is not null)`,
    [orderId]
  )
}
