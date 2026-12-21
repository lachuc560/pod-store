import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { signUploadUrl } from "../../../../../../lib/upload-security"
import { POD_MODULE } from "../../../../../../modules/pod"
import type PodModuleService from "../../../../../../modules/pod/service"

const SAFE_UPLOAD_ROW_ID = /^[a-zA-Z0-9_-]{8,100}$/

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  if (!id || !SAFE_UPLOAD_ROW_ID.test(id)) {
    res.setHeader("Cache-Control", "no-store")
    res.status(404).json({ error: "Uploaded photo not found." })
    return
  }

  const podService = req.scope.resolve<PodModuleService>(POD_MODULE)
  const rows = await podService.listPodUploads({ id }, { take: 1 })
  const upload = rows[0]
  if (!upload) {
    res.setHeader("Cache-Control", "no-store")
    res.status(404).json({ error: "Uploaded photo not found." })
    return
  }

  const signed = signUploadUrl(upload.id)
  res.setHeader("Cache-Control", "no-store")
  res.status(200).json({
    id: upload.id,
    url: `/admin/pod/uploads/${encodeURIComponent(upload.id)}/content?${signed.query}`,
    expires_at: new Date(signed.exp * 1000).toISOString(),
    width: upload.width,
    height: upload.height,
    byte_size: upload.byte_size,
    content_type: upload.content_type,
  })
}
