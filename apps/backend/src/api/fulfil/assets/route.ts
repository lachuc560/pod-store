import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IFileModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { resolvePrivateFulfilAssetsDir } from "../../../modules/fulfil/adapters/dry-run"
import {
  isValidAssetKey,
  resolveContainedPrivateAssetPath,
  verifyPrintAssetSignature,
} from "../../../modules/fulfil/signed-assets"

/**
 * Serves private print-ready PNG files strictly via HMAC-signed, expiring links.
 * Enforces strict asset key allow-list (`^[A-Za-z0-9._-]+$`), realpath containment inside the
 * private root, and symlink refusal.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const key = typeof req.query?.key === "string" ? req.query.key.trim() : ""
  const exp = typeof req.query?.exp === "string" ? req.query.exp.trim() : undefined
  const sig = typeof req.query?.sig === "string" ? req.query.sig.trim() : undefined

  if (!isValidAssetKey(key) || !verifyPrintAssetSignature(key, exp, sig)) {
    res.setHeader("Cache-Control", "no-store")
    res.status(403).json({ error: "Invalid or expired print file link." })
    return
  }

  // First check contained private directory (never falls back to uncontained paths or symlinks)
  const privateRoot = resolvePrivateFulfilAssetsDir()
  const contained = resolveContainedPrivateAssetPath(privateRoot, key)
  if (contained.ok) {
    const out = readFileSync(contained.filePath)
    res.setHeader("Content-Type", "image/png")
    res.setHeader("Cache-Control", "private, no-store")
    res.setHeader("Content-Disposition", `inline; filename="${key}"`)
    res.status(200).send(out)
    return
  }

  // Otherwise try Medusa File module private storage (production)
  try {
    const fileService = req.scope.resolve(Modules.FILE) as IFileModuleService
    const buf = await fileService.getAsBuffer(key)
    const out = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
    res.setHeader("Content-Type", "image/png")
    res.setHeader("Cache-Control", "private, no-store")
    res.setHeader("Content-Disposition", `inline; filename="${key}"`)
    res.status(200).send(out)
    return
  } catch {
    res.setHeader("Cache-Control", "no-store")
    res.status(404).json({ error: "Print file not found." })
  }
}
