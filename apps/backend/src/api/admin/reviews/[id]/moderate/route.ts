import { errorMessage } from "../../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { QueryGraphLike } from "../../../../../lib/pagination"
import { syncProductsInSearch } from "../../../../../lib/search-index"
import { revalidateStorefrontTags } from "../../../../../lib/storefront-revalidate"
import { REVIEWS_MODULE } from "../../../../../modules/reviews"
import type ReviewsModuleService from "../../../../../modules/reviews/service"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  if (!id) {
    res.status(400).json({ error: "Review id is required." })
    return
  }

  const body = (req.body ?? {}) as Record<string, unknown>
  const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : ""
  if (status !== "approved" && status !== "rejected") {
    res.status(400).json({ error: "Status must be 'approved' or 'rejected'." })
    return
  }

  const moderationNote =
    typeof body.moderation_note === "string" ? body.moderation_note.trim().slice(0, 500) : null

  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const existing = await reviewsService.listReviews({ id }, { take: 1 })
  const review = existing[0]
  if (!review) {
    res.status(404).json({ error: "Review not found." })
    return
  }

  // Look up product_type / template_name so pod_review_aggregate stays ready for SQL GROUP BY
  let productType: string | null = null
  let templateName: string | null = null
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
    const { data } = await query.graph({
      entity: "product",
      fields: ["id", "pod_template.product_type", "pod_template.name"],
      filters: { id: review.product_id },
    })
    const prod = (data as Array<{ pod_template?: { product_type?: string; name?: string } }>)[0]
    if (prod?.pod_template) {
      productType = (prod.pod_template.product_type || "other").toLowerCase()
      templateName = prod.pod_template.name || prod.pod_template.product_type || "Other"
    }
  } catch {
    // Non-fatal
  }

  // Single transaction: update review status + apply product aggregate counter deltas + sync topics (N12)
  const updated =
    typeof reviewsService.moderateReviewAtomic === "function"
      ? await reviewsService.moderateReviewAtomic({
          id: review.id,
          status,
          moderation_note: moderationNote,
          product_type: productType,
          template_name: templateName,
        })
      : await reviewsService.updateReviews({
          id: review.id,
          status,
          moderation_note: moderationNote,
          moderated_at: new Date(),
        })

  if (!updated) {
    res.status(404).json({ error: "Review not found." })
    return
  }

  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await syncProductsInSearch(req.scope, [review.product_id])
  } catch (err) {
    logger.warn(
      `Search sync after review moderation failed for ${review.product_id}: ${
        errorMessage(err)
      }`
    )
  }

  await revalidateStorefrontTags(
    [
      "catalog",
      "listings",
      "products",
      "reviews",
      "home",
      `product:${review.product_handle}`,
      `reviews:${review.product_handle}`,
    ],
    logger
  )

  res.status(200).json({
    ok: true,
    review: {
      id: updated.id,
      status: updated.status,
      moderation_note: updated.moderation_note ?? null,
      moderated_at: updated.moderated_at ? new Date(updated.moderated_at).toISOString() : null,
    },
  })
}
