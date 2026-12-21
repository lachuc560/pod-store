import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IFileModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { verifyUploadSignature } from "../../../../../../lib/upload-security"
import { POD_MODULE } from "../../../../../../modules/pod"
import type PodModuleService from "../../../../../../modules/pod/service"

/**
 * Photo bytes for the admin. `/store/pod/uploads/:id` cannot serve an admin page: store routes
 * need a publishable key header, and in production only the storefront server may call them.
 * Needs a signed-in admin (all `/admin` routes do) and the expiring link from `signed-url`.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  const id = String(req.params?.id || "")
  const exp = typeof req.query?.exp === "string" ? req.query.exp : undefined
  const sig = typeof req.query?.sig === "string" ? req.query.sig : undefined
  if (!verifyUploadSignature(id, exp, sig)) {
    res.status(403).json({ error: "This photo link has expired. Reload the page." })
    return
  }
  const [upload] = await (req.scope.resolve(POD_MODULE) as PodModuleService).listPodUploads({ id }, { take: 1 })
  if (!upload) {
    res.status(404).json({ error: "Uploaded photo not found." })
    return
  }
  let file: Buffer
  try {
    file = await (req.scope.resolve(Modules.FILE) as IFileModuleService).getAsBuffer(upload.storage_key)
  } catch {
    res.status(404).json({ error: "The photo file is no longer stored." })
    return
  }
  res.setHeader("Content-Type", upload.content_type || "image/jpeg")
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.status(200).send(file)
}
