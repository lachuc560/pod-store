import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { KnexQueryLike } from "../lib/upload-attachments"
import { REVIEWS_MODULE } from "../modules/reviews"
import type ReviewsModuleService from "../modules/reviews/service"

export default async function rebuildReviewAggregates({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const reviewsService = container.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as KnexQueryLike
  const stats = await reviewsService.rebuildAllAggregates(pg)
  logger.info(
    `Rebuilt pod_review_aggregate and pod_review_topic: products=${stats.products} approved_reviews=${stats.reviews}`
  )
}
