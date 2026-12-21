import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isDemoDataEnabled } from "../../../../lib/demo-data"
import { graphAllPaged, graphByIdsBatched, type QueryGraphLike } from "../../../../lib/pagination"
import { resolvePgConnectionOptional } from "../../../../lib/upload-attachments"
import { REVIEWS_MODULE } from "../../../../modules/reviews"
import {
  hashCustomerVoterId,
  hashVoterSessionToken,
  verifySignedVoterCookie,
  VOTER_COOKIE_NAME,
} from "../../../../modules/reviews/eligibility"
import type ReviewsModuleService from "../../../../modules/reviews/service"
import {
  InvalidReviewQueryError,
  MAX_REVIEWS_HUB_LIMIT,
  type ProductTypeAggregateRow,
} from "../../../../modules/reviews/service"
import { computeMentionedTopics } from "../../../../modules/reviews/topics"

interface ProductMetaRow {
  id: string
  handle: string
  title: string
  thumbnail?: string | null
  pod_template?: {
    product_type?: string | null
    name?: string | null
  } | null
}

function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=")
    if (idx === -1) continue
    const k = part.slice(0, idx).trim()
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim())
      } catch {
        return part.slice(idx + 1).trim()
      }
    }
  }
  return null
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = typeof req.query?.q === "string" ? req.query.q.trim() : ""
  const rawSort = typeof req.query?.sort === "string" ? req.query.sort.trim().toLowerCase() : "newest"
  const sort: "newest" | "highest" | "lowest" =
    rawSort === "highest" ? "highest" : rawSort === "lowest" ? "lowest" : "newest"
  const rawRating = typeof req.query?.rating === "string" ? Number(req.query.rating) : Number.NaN
  const ratingFilter =
    Number.isInteger(rawRating) && rawRating >= 1 && rawRating <= 5 ? rawRating : null
  const productTypeFilter =
    typeof req.query?.product_type === "string" ? req.query.product_type.trim().toLowerCase() : ""
  const withPhotos =
    String(req.query?.with_photos ?? "").trim().toLowerCase() === "true" ||
    String(req.query?.with_photos ?? "").trim() === "1"
  const topicFilter =
    typeof req.query?.topic === "string" ? req.query.topic.trim().toLowerCase() : ""

  const rawPage = req.query?.page !== undefined ? Number(req.query.page) : 1
  if (!Number.isFinite(rawPage) || !Number.isInteger(rawPage) || rawPage < 1) {
    res.status(400).json({ error: "page must be a positive whole number." })
    return
  }
  const page = rawPage

  // Item 14 (N07, 26): No silent clamping — reject limit above MAX_REVIEWS_HUB_LIMIT with HTTP 400
  const rawLimit = req.query?.limit !== undefined ? Number(req.query.limit) : 10
  if (
    !Number.isFinite(rawLimit) ||
    !Number.isInteger(rawLimit) ||
    rawLimit < 1 ||
    rawLimit > MAX_REVIEWS_HUB_LIMIT
  ) {
    res.status(400).json({
      error: `limit must be a whole number between 1 and ${MAX_REVIEWS_HUB_LIMIT}.`,
    })
    return
  }
  const limit = rawLimit

  const includeDemo = isDemoDataEnabled()
  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const pg = resolvePgConnectionOptional(req.scope)
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike

  // 1. Site-wide summary derived by SQL SUM over pod_review_aggregate (Item 15 / N08, N12)
  const siteBreakdown = await reviewsService.getSiteAggregateBreakdown({ includeDemo, pg })
  const summary = siteBreakdown.display
  // Only verified_order reviews count in JSON-LD (Item 16)
  const realSummary = siteBreakdown.verified

  // 2. Per-product-type summary via SQL GROUP BY over pod_review_aggregate (Item 15 / N08 — no take: 500 cap)
  let byProductType: ProductTypeAggregateRow[] = []
  let filterProductIds: string[] | null = null

  if (pg && typeof reviewsService.listProductTypeAggregatesSql === "function") {
    byProductType = await reviewsService.listProductTypeAggregatesSql(pg, { includeDemo })
    if (productTypeFilter) {
      filterProductIds = await reviewsService.listProductIdsByTypeSql(pg, productTypeFilter)
    }
  } else {
    // Fallback for unit-test mocks without PG_CONNECTION
    try {
      const allProds = await graphAllPaged<ProductMetaRow>(
        query,
        "product",
        ["id", "handle", "title", "thumbnail", "pod_template.product_type", "pod_template.name"]
      )
      if (productTypeFilter) {
        filterProductIds = allProds
          .filter(
            (p) => (p.pod_template?.product_type || "other").toLowerCase() === productTypeFilter
          )
          .map((p) => p.id)
      }
    } catch {
      // Non-fatal
    }
  }

  // 3. Database-side filtered, topic-joined, searched & paginated review query (Item 14 / N07, 26)
  let pageSlice: Awaited<ReturnType<ReviewsModuleService["listApprovedReviewsPaged"]>>["reviews"]
  let total: number
  let safePage = page

  try {
    const paged = await reviewsService.listApprovedReviewsPaged({
      product_ids: filterProductIds,
      rating: ratingFilter,
      with_photos: withPhotos,
      topic: topicFilter || null,
      q: q || null,
      sort,
      page,
      limit,
      maxLimit: MAX_REVIEWS_HUB_LIMIT,
      includeDemo,
      pg,
    })
    total = paged.total
    const totalPages = Math.max(1, Math.ceil(total / limit))
    safePage = Math.min(page, totalPages)
    if (safePage !== page && total > 0) {
      const clamped = await reviewsService.listApprovedReviewsPaged({
        product_ids: filterProductIds,
        rating: ratingFilter,
        with_photos: withPhotos,
        topic: topicFilter || null,
        q: q || null,
        sort,
        page: safePage,
        limit,
        maxLimit: MAX_REVIEWS_HUB_LIMIT,
        includeDemo,
        pg,
      })
      pageSlice = clamped.reviews
    } else {
      pageSlice = paged.reviews
    }
  } catch (err) {
    if (err instanceof InvalidReviewQueryError) {
      res.status(400).json({ error: err.message })
      return
    }
    throw err
  }

  // 4. Hydrate product metadata strictly for the reviews on the current page
  const productMeta = new Map<
    string,
    { handle: string; title: string; thumbnail: string | null; product_type: string; template_name: string }
  >()
  const pageProductIds = [...new Set(pageSlice.map((r) => r.product_id).filter(Boolean))]
  if (pageProductIds.length > 0) {
    try {
      const rows = await graphByIdsBatched<ProductMetaRow>(
        query,
        "product",
        ["id", "handle", "title", "thumbnail", "pod_template.product_type", "pod_template.name"],
        "id",
        pageProductIds
      )
      for (const row of rows) {
        productMeta.set(row.id, {
          handle: row.handle,
          title: row.title,
          thumbnail: row.thumbnail ?? null,
          product_type: (row.pod_template?.product_type || "other").toLowerCase(),
          template_name: row.pod_template?.name || row.pod_template?.product_type || "Other",
        })
      }
    } catch {
      // Non-fatal
    }
  }

  // 5. Topic chips from the whole eligible collection (SQL GROUP BY over pod_review_topic)
  const topics =
    pg && typeof reviewsService.listTopicCountsForCollection === "function"
      ? await reviewsService.listTopicCountsForCollection(pg, { includeDemo })
      : computeMentionedTopics(pageSlice)

  const pageIds = pageSlice.map((r) => r.id)
  const helpfulMap =
    typeof reviewsService.countHelpfulVotesByReviewIds === "function"
      ? await reviewsService.countHelpfulVotesByReviewIds(pageIds)
      : new Map<string, number>()

  // Determine voter identity from signed-in customer ID OR verified signed voter cookie (Item 19)
  const authCtx = req.auth_context
  const signedInCustomerId =
    authCtx?.actor_type === "customer" && typeof authCtx.actor_id === "string" && authCtx.actor_id.trim()
      ? authCtx.actor_id.trim()
      : null

  let voterHash: string | null = null
  if (signedInCustomerId) {
    voterHash = hashCustomerVoterId(signedInCustomerId)
  } else {
    const verifiedVoterId = verifySignedVoterCookie(
      readCookieValue(req.headers.cookie, VOTER_COOKIE_NAME)
    )
    if (verifiedVoterId) {
      voterHash = hashVoterSessionToken(verifiedVoterId)
    }
  }

  const votedSet = new Set<string>()
  if (voterHash && pageIds.length > 0) {
    try {
      const myVotes = await reviewsService.listReviewHelpfulVotes(
        { review_id: pageIds, voter_hash: voterHash },
        { take: pageIds.length }
      )
      for (const v of myVotes) votedSet.add(v.review_id)
    } catch {
      // Non-fatal
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / limit))
  const items = pageSlice.map((r) => {
    const meta = productMeta.get(r.product_id)
    return {
      id: r.id,
      product_id: r.product_id,
      product_handle: meta?.handle ?? r.product_handle,
      product_title: meta?.title ?? r.product_handle,
      product_type: meta?.product_type ?? "other",
      product_thumbnail: meta?.thumbnail ?? null,
      author_name: r.author_name,
      rating: r.rating,
      title: r.title,
      body: r.body,
      photos: r.photos,
      verified: r.provenance === "verified_order",
      provenance: r.provenance,
      source: r.source ?? null,
      source_url: r.source_url ?? null,
      helpful_count: helpfulMap.get(r.id) ?? 0,
      voted_by_me: votedSet.has(r.id),
      created_at: (r.reviewed_at ?? r.created_at).toISOString(),
    }
  })

  res.status(200).json({
    summary,
    real_summary: realSummary,
    demo_summary: siteBreakdown.demo,
    topics,
    by_product_type: byProductType,
    reviews: items,
    page: safePage,
    limit,
    total,
    total_pages: totalPages,
    has_more: safePage < totalPages,
  })
}
