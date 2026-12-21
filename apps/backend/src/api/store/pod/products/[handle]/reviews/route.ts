import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isDemoDataEnabled } from "../../../../../../lib/demo-data"
import type { QueryGraphLike } from "../../../../../../lib/pagination"
import { resolvePgConnectionOptional } from "../../../../../../lib/upload-attachments"
import { REVIEWS_MODULE } from "../../../../../../modules/reviews"
import type ReviewsModuleService from "../../../../../../modules/reviews/service"
import {
  InvalidReviewQueryError,
  MAX_PRODUCT_REVIEWS_LIMIT,
} from "../../../../../../modules/reviews/service"
import { computeMentionedTopics } from "../../../../../../modules/reviews/topics"

const MAX_PRODUCT_GALLERY_PHOTOS = 12

async function resolveProductIdByHandle(
  req: MedusaRequest,
  handle: string,
  reviewsService: ReviewsModuleService
): Promise<string | null> {
  // 1. Authoritative resolution from Medusa product catalog by URL handle (Item 16 / N10)
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
    const { data } = await query.graph({
      entity: "product",
      fields: ["id", "handle"],
      filters: { handle },
    })
    const prod = (data as Array<{ id?: string }>)[0]
    if (prod?.id) return prod.id
  } catch {
    // Fall back to aggregate lookup if query graph is mocked/unavailable
  }

  // 2. Fallback to pod_review_aggregate by product_handle (never from pageSlice[0])
  try {
    const aggs = await reviewsService.listReviewAggregates({ product_handle: handle }, { take: 1 })
    if (aggs[0]?.product_id) return aggs[0].product_id
  } catch {
    // ignore
  }

  return null
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const handle = String(req.params?.handle || "").trim()
  if (!handle) {
    res.status(400).json({ error: "Product handle is required." })
    return
  }

  const rawPage = req.query?.page !== undefined ? Number(req.query.page) : 1
  if (!Number.isFinite(rawPage) || !Number.isInteger(rawPage) || rawPage < 1) {
    res.status(400).json({ error: "page must be a positive whole number." })
    return
  }
  const page = rawPage

  // Item 14 (N07, 26): Reject limit above MAX_PRODUCT_REVIEWS_LIMIT with HTTP 400 (no silent clamp)
  const rawLimit = req.query?.limit !== undefined ? Number(req.query.limit) : 5
  if (
    !Number.isFinite(rawLimit) ||
    !Number.isInteger(rawLimit) ||
    rawLimit < 1 ||
    rawLimit > MAX_PRODUCT_REVIEWS_LIMIT
  ) {
    res.status(400).json({
      error: `limit must be a whole number between 1 and ${MAX_PRODUCT_REVIEWS_LIMIT}.`,
    })
    return
  }
  const limit = rawLimit

  const topic = typeof req.query?.topic === "string" ? req.query.topic.trim().toLowerCase() : ""
  const includeDemo = isDemoDataEnabled()
  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const pg = resolvePgConnectionOptional(req.scope)

  // 1. Resolve product ID from URL handle independently of page/filter results (Item 16 / N10)
  const productId = await resolveProductIdByHandle(req, handle, reviewsService)

  // 2. Read summary from precomputed aggregate table (verified, real, demo kept separate)
  const breakdown = await reviewsService.getProductAggregateBreakdown(
    productId ? { product_id: productId } : { product_handle: handle },
    { includeDemo }
  )
  const summary = breakdown.display

  // 3. Database-side topic-filtered and paginated reviews query (Item 14 / N07)
  let pageSlice: Awaited<ReturnType<ReviewsModuleService["listApprovedReviewsPaged"]>>["reviews"]
  let total: number
  try {
    const paged = await reviewsService.listApprovedReviewsPaged({
      ...(productId ? { product_id: productId } : { product_handle: handle }),
      topic: topic || null,
      page,
      limit,
      maxLimit: MAX_PRODUCT_REVIEWS_LIMIT,
      includeDemo,
      pg,
    })
    pageSlice = paged.reviews
    total = paged.total
  } catch (err) {
    if (err instanceof InvalidReviewQueryError) {
      res.status(400).json({ error: err.message })
      return
    }
    throw err
  }

  // 4. Bounded photo gallery & total from approved, visible reviews across the whole product
  //    (never changes with page or topic filter — Item 16 / N09, N10)
  let allPhotos: Array<{ url: string; review_id: string; author_name: string; title: string }> = []
  let totalPhotos = 0
  if (productId) {
    const gallery = await reviewsService.listProductPhotosBounded(productId, {
      limit: MAX_PRODUCT_GALLERY_PHOTOS,
      includeDemo,
      pg,
    })
    allPhotos = gallery.photos.slice(0, MAX_PRODUCT_GALLERY_PHOTOS)
    totalPhotos = gallery.total
  }

  // 5. Topic chips computed across the whole eligible product collection (independent of page/filter — Item 16 / N10)
  const topics =
    pg && typeof reviewsService.listTopicCountsForCollection === "function"
      ? await reviewsService.listTopicCountsForCollection(pg, {
          product_id: productId,
          product_handle: productId ? null : handle,
          includeDemo,
        })
      : computeMentionedTopics(pageSlice)

  const helpfulMap =
    typeof reviewsService.countHelpfulVotesByReviewIds === "function"
      ? await reviewsService.countHelpfulVotesByReviewIds(pageSlice.map((r) => r.id))
      : new Map<string, number>()

  const pageItems = pageSlice.map((r) => ({
    id: r.id,
    author_name: r.author_name,
    rating: r.rating,
    title: r.title,
    body: r.body,
    photos: r.photos,
    verified: r.provenance === "verified_order",
    provenance: r.provenance,
    helpful_count: helpfulMap.get(r.id) ?? 0,
    source: r.source ?? null,
    source_url: r.source_url ?? null,
    created_at: (r.reviewed_at ?? r.created_at).toISOString(),
  }))

  const offset = (page - 1) * limit
  res.status(200).json({
    summary,
    real_summary: breakdown.verified,
    demo_summary: breakdown.demo,
    topics,
    active_topic: topic || null,
    all_photos: allPhotos,
    total_photos: totalPhotos,
    reviews: pageItems,
    page,
    limit,
    total,
    has_more: offset + pageItems.length < total,
  })
}
