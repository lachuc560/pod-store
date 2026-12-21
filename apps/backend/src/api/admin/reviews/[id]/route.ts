import { errorMessage } from "../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { syncProductsInSearch } from "../../../../lib/search-index"
import { revalidateStorefrontTags } from "../../../../lib/storefront-revalidate"
import { REVIEWS_MODULE } from "../../../../modules/reviews"
import type ReviewsModuleService from "../../../../modules/reviews/service"

export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  if (!id) {
    res.status(400).json({ error: "Review id is required." })
    return
  }

  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const deleted =
    typeof reviewsService.deleteReviewAtomic === "function"
      ? await reviewsService.deleteReviewAtomic(id)
      : null

  let review = deleted
  if (!review) {
    const existing = await reviewsService.listReviews({ id }, { take: 1 })
    const found = existing[0]
    if (!found) {
      res.status(404).json({ error: "Review not found." })
      return
    }
    if (typeof reviewsService.deleteReviewArtifacts === "function") {
      await reviewsService.deleteReviewArtifacts(found.id)
    }
    await reviewsService.deleteReviews(found.id)
    review = {
      id: found.id,
      product_id: found.product_id,
      product_handle: found.product_handle,
    } as typeof deleted
  }

  if (!review) {
    res.status(404).json({ error: "Review not found." })
    return
  }

  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await syncProductsInSearch(req.scope, [review.product_id])
  } catch (err) {
    logger.warn(
      `Search sync after review removal failed for ${review.product_id}: ${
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
    deleted: true,
    id: review.id,
    product_id: review.product_id,
    product_handle: review.product_handle,
  })
}
