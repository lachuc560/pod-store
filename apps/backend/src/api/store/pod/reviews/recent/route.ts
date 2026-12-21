import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { graphByIdsBatched, type QueryGraphLike } from "../../../../../lib/pagination"
import { REVIEWS_MODULE } from "../../../../../modules/reviews"
import type ReviewsModuleService from "../../../../../modules/reviews/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const rawLimit = Number(req.query?.limit ?? 6)
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(12, Math.floor(rawLimit)) : 6

  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const { total, reviews } = await reviewsService.listRecentApprovedReviews(limit)

  const productIds = [...new Set(reviews.map((r) => r.product_id).filter(Boolean))]
  const productById = new Map<string, { title: string; handle: string; thumbnail: string | null }>()

  if (productIds.length > 0) {
    try {
      const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
      const rows = await graphByIdsBatched<{
        id: string
        handle: string
        title: string
        thumbnail?: string | null
      }>(query, "product", ["id", "handle", "title", "thumbnail"], "id", productIds)
      for (const row of rows) {
        productById.set(row.id, {
          title: row.title,
          handle: row.handle,
          thumbnail: row.thumbnail ?? null,
        })
      }
    } catch {
      // Proceed with handle fallback if product graph fails
    }
  }

  res.status(200).json({
    total_approved: total,
    reviews: reviews.map((r) => {
      const prod = productById.get(r.product_id)
      return {
        id: r.id,
        product_id: r.product_id,
        product_handle: prod?.handle ?? r.product_handle,
        product_title: prod?.title ?? r.product_handle,
        product_thumbnail: prod?.thumbnail ?? null,
        author_name: r.author_name,
        rating: r.rating,
        title: r.title,
        body: r.body,
        photos: r.photos,
        verified: r.provenance === "verified_order",
        provenance: r.provenance,
        source: r.source ?? null,
        created_at: (r.reviewed_at ?? r.created_at).toISOString(),
      }
    }),
  })
}
