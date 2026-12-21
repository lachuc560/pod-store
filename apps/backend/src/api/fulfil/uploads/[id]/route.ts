import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IFileModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { verifyUploadSignature } from "../../../../lib/upload-security"
import { POD_MODULE } from "../../../../modules/pod"
import type PodModuleService from "../../../../modules/pod/service"

const SAFE_UPLOAD_ID = /^podupl_[a-zA-Z0-9]{10,64}$/

/**
 * Serves private customer photo uploads to print suppliers strictly via HMAC-signed,
 * expiring links (`?exp=...&sig=...`). Rejects missing, tampered, or expired links with 403.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const uploadId = String(req.params?.id || "").trim()
  if (!SAFE_UPLOAD_ID.test(uploadId)) {
    res.setHeader("Cache-Control", "no-store")
    res.status(404).json({ error: "Upload not found." })
    return
  }

  const exp = typeof req.query?.exp === "string" ? req.query.exp.trim() : undefined
  const sig = typeof req.query?.sig === "string" ? req.query.sig.trim() : undefined
  if (!verifyUploadSignature(uploadId, exp, sig)) {
    res.setHeader("Cache-Control", "no-store")
    res.status(403).json({ error: "Invalid or expired upload link." })
    return
  }

  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const rows = await podService.listPodUploads({ id: uploadId }, { take: 1 })
  const row = rows[0]
  if (!row) {
    res.status(404).json({ error: "Upload not found." })
    return
  }

  try {
    const fileService = req.scope.resolve(Modules.FILE) as IFileModuleService
    const buf = await fileService.getAsBuffer(row.storage_key)
    const out = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
    res.setHeader("Content-Type", row.content_type || "image/png")
    res.setHeader("Cache-Control", "private, no-store")
    res.status(200).send(out)
  } catch {
    res.status(404).json({ error: "Upload binary not found." })
  }
}
