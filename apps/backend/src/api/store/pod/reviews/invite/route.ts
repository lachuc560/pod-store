import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { REVIEWS_MODULE } from "../../../../../modules/reviews"
import type ReviewsModuleService from "../../../../../modules/reviews/service"
import { verifyReviewToken } from "../../../../../modules/reviews/signed-link"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const token = typeof req.query?.token === "string" ? req.query.token.trim() : ""
  if (!token) {
    res.status(400).json({ valid: false, error: "Review link token is required." })
    return
  }

  const verified = verifyReviewToken(token)
  if (!verified.ok) {
    const status = verified.reason === "expired" ? 410 : 400
    res.status(status).json({
      valid: false,
      reason: verified.reason,
      error:
        verified.reason === "expired"
          ? "This review link has expired."
          : "This review link is invalid.",
    })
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
    res.status(404).json({ valid: false, error: "Review invitation was not found." })
    return
  }

  if (invite.used_at) {
    res.status(409).json({
      valid: false,
      reason: "already_used",
      error: "A review has already been submitted for this order item.",
    })
    return
  }

  if (new Date(invite.expires_at).getTime() < Date.now()) {
    res.status(410).json({
      valid: false,
      reason: "expired",
      error: "This review link has expired.",
    })
    return
  }

  res.status(200).json({
    valid: true,
    invite: {
      id: invite.id,
      product_id: invite.product_id,
      product_handle: invite.product_handle,
      product_title: invite.product_title,
      customer_name: invite.customer_name,
      expires_at: new Date(invite.expires_at).toISOString(),
    },
  })
}
