import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IFileModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  extractOwnerTokenFromHeaders,
  verifyUploadSignature,
} from "../../../../../lib/upload-security"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"
import { REVIEWS_MODULE } from "../../../../../modules/reviews"
import type ReviewsModuleService from "../../../../../modules/reviews/service"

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

  const exp = typeof req.query?.exp === "string" ? req.query.exp.trim() : undefined
  const sig = typeof req.query?.sig === "string" ? req.query.sig.trim() : undefined
  const hasSignedAccess = verifyUploadSignature(upload.id, exp, sig)
  const ownerToken = extractOwnerTokenFromHeaders(req.headers)
  const hasOwnerAccess = Boolean(ownerToken && ownerToken === upload.owner_token)

  // Public read is ONLY permitted for purpose="review" uploads attached to an APPROVED review.
  // Personalisation and support uploads are strictly private (owner or signed URL only).
  let hasApprovedReviewAccess = false
  if (
    !hasSignedAccess &&
    !hasOwnerAccess &&
    upload.purpose === "review" &&
    upload.attached_entity_type === "review" &&
    upload.attached_entity_id
  ) {
    try {
      const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
      const revRows = await reviewsService.listReviews(
        { id: upload.attached_entity_id, status: "approved" },
        { take: 1 }
      )
      hasApprovedReviewAccess = revRows.length > 0
    } catch {
      hasApprovedReviewAccess = false
    }
  }

  if (!hasSignedAccess && !hasOwnerAccess && !hasApprovedReviewAccess) {
    res.setHeader("Cache-Control", "no-store")
    res.status(403).json({ error: "Not authorized to access this upload." })
    return
  }

  try {
    const fileModuleService = req.scope.resolve<IFileModuleService>(Modules.FILE)
    const buffer = await fileModuleService.getAsBuffer(upload.storage_key)
    if (!buffer || buffer.length === 0) {
      res.setHeader("Cache-Control", "no-store")
      res.status(404).json({ error: "Uploaded photo not found." })
      return
    }
    res.setHeader("Content-Type", upload.content_type || "image/jpeg")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader(
      "Cache-Control",
      hasApprovedReviewAccess ? "public, max-age=3600" : "no-store"
    )
    res.status(200).send(buffer)
  } catch {
    res.setHeader("Cache-Control", "no-store")
    res.status(404).json({ error: "Uploaded photo not found." })
  }
}
