import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"
import { REVIEWS_MODULE } from "../../../../../modules/reviews"
import type ReviewsModuleService from "../../../../../modules/reviews/service"
import {
  ReviewSubmissionError,
  validateAndNormalizeReviewSubmission,
} from "../../../../../modules/reviews/service"
import { verifyReviewToken } from "../../../../../modules/reviews/signed-link"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as Record<string, unknown>
  const token = typeof body.token === "string" ? body.token.trim() : ""
  if (!token) {
    res.status(400).json({ error: "A signed review link token is required." })
    return
  }

  const verified = verifyReviewToken(token)
  if (!verified.ok) {
    const status = verified.reason === "expired" ? 410 : 403
    res.status(status).json({
      error:
        verified.reason === "expired"
          ? "This review link has expired."
          : "This review link is invalid.",
    })
    return
  }

  const validation = validateAndNormalizeReviewSubmission(body)
  if (!validation.ok) {
    res.status(400).json({ error: validation.error })
    return
  }

  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const invites = await reviewsService.listReviewInvites(
    {
      id: verified.payload.invite_id,
      token_hash: verified.tokenHash,
    },
    { take: 1 }
  )
  const invite = invites[0]
  if (!invite) {
    res.status(404).json({ error: "Review invitation was not found." })
    return
  }

  if (invite.used_at) {
    res.status(409).json({ error: "A review has already been submitted for this order item." })
    return
  }

  if (new Date(invite.expires_at).getTime() <= Date.now()) {
    res.status(410).json({ error: "This review link has expired." })
    return
  }

  const normalized = validation.data

  // Verify every photo upload ID belongs to purpose="review" and owner_key=invite.id (Item 6)
  const resolvedPhotoUrls: string[] = []
  const verifiedUploadIds: string[] = []
  if (normalized.photo_ids.length > 0) {
    const podService = req.scope.resolve<PodModuleService>(POD_MODULE)
    for (const uploadId of normalized.photo_ids) {
      const rows = await podService.listPodUploads({ id: uploadId }, { take: 1 })
      const upl = rows[0]
      if (!upl) {
        res.status(400).json({ error: "Attached photo upload was not found." })
        return
      }
      if (upl.purpose !== "review") {
        res.status(403).json({
          error: "This upload cannot be attached to a review.",
        })
        return
      }
      if (!upl.owner_key || upl.owner_key !== invite.id) {
        res.status(403).json({
          error: "This upload does not belong to your review invitation.",
        })
        return
      }
      if (upl.status === "deleting") {
        res.status(409).json({
          error: "Your uploaded photo expired. Please upload it again and retry.",
        })
        return
      }
      if (
        upl.status === "attached" ||
        upl.attached_entity_id ||
        upl.attached_cart_id ||
        upl.attached_order_id
      ) {
        res.status(409).json({
          error: "This upload has already been attached.",
        })
        return
      }
      verifiedUploadIds.push(upl.id)
      resolvedPhotoUrls.push(`/api/uploads/${encodeURIComponent(upl.id)}`)
    }
  }

  // Atomically consume invite + insert review (unique order_line_id) + bind pod_upload rows
  // (`status = 'ready' -> 'attached'`) + insert review photos in ONE transaction (N02).
  try {
    const created = await reviewsService.submitVerifiedReviewAtomic({
      invite_id: invite.id,
      token_hash: verified.tokenHash,
      product_id: invite.product_id,
      product_handle: invite.product_handle,
      order_id: invite.order_id,
      order_line_id: invite.order_line_id,
      author_name: normalized.author_name,
      author_email: invite.customer_email,
      rating: normalized.rating,
      title: normalized.title,
      body: normalized.body,
      photo_urls: resolvedPhotoUrls,
      photo_upload_ids: verifiedUploadIds,
    })

    res.setHeader("Cache-Control", "no-store")
    res.status(201).json({
      ok: true,
      review: {
        id: created.id,
        status: created.status,
        verified: true,
        provenance: "verified_order",
        product_handle: created.product_handle,
      },
    })
  } catch (err) {
    if (err instanceof ReviewSubmissionError) {
      res.status(err.status).json({ error: err.message })
      return
    }
    res.status(500).json({ error: "Could not submit your review right now." })
  }
}
