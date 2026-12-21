import { randomBytes } from "node:crypto"
import type { Context } from "@medusajs/framework/types"
import {
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
} from "@medusajs/framework/utils"
import { isDemoDataEnabled } from "../../lib/demo-data"
import type { KnexQueryLike } from "../../lib/upload-attachments"
import Review from "./models/review"
import ReviewAggregate from "./models/review-aggregate"
import ReviewHelpfulVote from "./models/review-helpful-vote"
import ReviewInvite from "./models/review-invite"
import ReviewPhoto from "./models/review-photo"
import ReviewTopic from "./models/review-topic"
import {
  computeReviewSummary,
  extractMatchingTopicSlugs,
  getTopicLabelBySlug,
  type MentionedTopicCount,
  type ReviewSummaryStats,
} from "./topics"

const PAGE_SIZE = 200
export const OPAQUE_UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,100}$/
export const MAX_REVIEWS_HUB_LIMIT = 30
export const MAX_PRODUCT_REVIEWS_LIMIT = 20

export class InvalidReviewQueryError extends Error {
  readonly status = 400
  constructor(message: string) {
    super(message)
    this.name = "InvalidReviewQueryError"
  }
}

export interface ProductTypeAggregateRow {
  product_type: string
  label: string
  average: number
  count: number
}

export type ReviewStatus = "pending" | "approved" | "rejected"
export type ReviewProvenance = "verified_order" | "imported" | "demo"

export interface NormalizedReviewSubmission {
  author_name: string
  rating: number
  title: string
  body: string
  photo_ids: string[]
}

export interface ReviewRecord {
  id: string
  product_id: string
  product_handle: string
  order_id: string
  order_line_id: string
  author_name: string
  author_email: string
  rating: number
  title: string
  body: string
  photos: string[]
  has_photos: boolean
  verified: boolean
  provenance: ReviewProvenance
  external_id: string | null
  source: string | null
  source_url: string | null
  order_ref: string | null
  reviewed_at: Date | null
  status: ReviewStatus
  moderation_note: string | null
  moderated_at: Date | null
  is_demo: boolean
  created_at: Date
}

export class ReviewSubmissionError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
    this.name = "ReviewSubmissionError"
  }
}

export function normalizeReviewProvenance(row: {
  provenance?: string | null
  is_demo?: boolean | null
  order_line_id?: string | null
  source?: string | null
}): ReviewProvenance {
  if (row.is_demo) return "demo"
  const raw = typeof row.provenance === "string" ? row.provenance.trim().toLowerCase() : ""
  if (raw === "verified_order" || raw === "imported" || raw === "demo") {
    return raw
  }
  if (typeof row.order_line_id === "string" && row.order_line_id.startsWith("import:")) {
    return "imported"
  }
  if (row.source && !row.is_demo) {
    return "imported"
  }
  return "verified_order"
}

export function normalizeImportSource(source: string): string {
  return source.trim().toLowerCase().replace(/\s+/g, "-")
}

/**
 * Canonical deduplication key for imported reviews: source + external_id.
 * Two reviews from the same external order get distinct keys because each review has its own external_id.
 */
export function buildImportOrderLineKey(
  source: string,
  externalId: string
): string {
  const normSource = normalizeImportSource(source)
  const normExternal = externalId.trim()
  return `import:${normSource}:${normExternal}`
}

export function extractReviewPhotos(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && v.length > 0)
  }
  if (raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items)) {
    return ((raw as { items: unknown[] }).items).filter(
      (v): v is string => typeof v === "string" && v.length > 0
    )
  }
  return []
}

export function isOpaqueUploadId(value: unknown): value is string {
  if (typeof value !== "string") return false
  const trimmed = value.trim()
  if (!trimmed) return false
  if (trimmed.includes("/") || trimmed.includes(":") || trimmed.includes("?") || trimmed.includes(".")) {
    return false
  }
  return OPAQUE_UPLOAD_ID_RE.test(trimmed)
}

export function validateAndNormalizeReviewSubmission(raw: unknown):
  | { ok: true; data: NormalizedReviewSubmission }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Review payload must be a JSON object." }
  }
  const obj = raw as Record<string, unknown>

  const rating = Number(obj.rating)
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { ok: false, error: "Rating must be a whole number from 1 to 5." }
  }

  const authorName =
    typeof obj.author_name === "string" ? obj.author_name.trim().replace(/\s+/g, " ") : ""
  if (authorName.length < 1 || authorName.length > 80) {
    return { ok: false, error: "Name must be between 1 and 80 characters." }
  }

  const title = typeof obj.title === "string" ? obj.title.trim().replace(/\s+/g, " ") : ""
  if (title.length < 2 || title.length > 120) {
    return { ok: false, error: "Review title must be between 2 and 120 characters." }
  }

  const body = typeof obj.body === "string" ? obj.body.trim() : ""
  if (body.length < 5 || body.length > 2000) {
    return { ok: false, error: "Review text must be between 5 and 2000 characters." }
  }

  // Accept photo_ids (preferred) or photos, strictly as opaque upload IDs (never URLs).
  const rawPhotoList =
    obj.photo_ids !== undefined && obj.photo_ids !== null ? obj.photo_ids : obj.photos
  const photoIds: string[] = []
  if (rawPhotoList !== undefined && rawPhotoList !== null) {
    if (!Array.isArray(rawPhotoList)) {
      return { ok: false, error: "Photos must be an array of upload IDs." }
    }
    if (rawPhotoList.length > 4) {
      return { ok: false, error: "You can attach up to 4 photos." }
    }
    for (const item of rawPhotoList) {
      if (typeof item !== "string") {
        return { ok: false, error: "Invalid photo attachment ID." }
      }
      const trimmed = item.trim()
      if (!isOpaqueUploadId(trimmed)) {
        return {
          ok: false,
          error: "Photo attachments must be opaque upload IDs, not URLs.",
        }
      }
      if (!photoIds.includes(trimmed)) {
        photoIds.push(trimmed)
      }
    }
  }

  return {
    ok: true,
    data: {
      author_name: authorName,
      rating,
      title,
      body,
      photo_ids: photoIds,
    },
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { code?: string; message?: string; cause?: { code?: string } }
  if (e.code === "23505" || e.cause?.code === "23505") return true
  if (typeof e.message === "string" && /unique|duplicate key/i.test(e.message)) return true
  return false
}

export interface AggregateBreakdown {
  verified: ReviewSummaryStats
  real: ReviewSummaryStats
  demo: ReviewSummaryStats
  display: ReviewSummaryStats
}

function statsFromBuckets(
  count: number,
  sum: number,
  s1: number,
  s2: number,
  s3: number,
  s4: number,
  s5: number
): ReviewSummaryStats {
  const safeCount = Math.max(0, Math.floor(count))
  const breakdown: Record<1 | 2 | 3 | 4 | 5, number> = {
    1: Math.max(0, Math.floor(s1)),
    2: Math.max(0, Math.floor(s2)),
    3: Math.max(0, Math.floor(s3)),
    4: Math.max(0, Math.floor(s4)),
    5: Math.max(0, Math.floor(s5)),
  }
  return {
    count: safeCount,
    average: safeCount > 0 ? Number((sum / safeCount).toFixed(2)) : null,
    breakdown,
  }
}

export function emptyReviewSummary(): ReviewSummaryStats {
  return {
    count: 0,
    average: null,
    breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  }
}

export function aggregateRowToBreakdown(
  row: {
    verified_count?: number
    verified_rating_sum?: number
    verified_s1?: number
    verified_s2?: number
    verified_s3?: number
    verified_s4?: number
    verified_s5?: number
    real_count?: number
    real_rating_sum?: number
    real_s1?: number
    real_s2?: number
    real_s3?: number
    real_s4?: number
    real_s5?: number
    demo_count?: number
    demo_rating_sum?: number
    demo_s1?: number
    demo_s2?: number
    demo_s3?: number
    demo_s4?: number
    demo_s5?: number
  } | null | undefined,
  includeDemo: boolean
): AggregateBreakdown {
  if (!row) {
    const empty = emptyReviewSummary()
    return { verified: empty, real: empty, demo: empty, display: empty }
  }
  const verified = statsFromBuckets(
    row.verified_count ?? 0,
    row.verified_rating_sum ?? 0,
    row.verified_s1 ?? 0,
    row.verified_s2 ?? 0,
    row.verified_s3 ?? 0,
    row.verified_s4 ?? 0,
    row.verified_s5 ?? 0
  )
  const real = statsFromBuckets(
    row.real_count ?? 0,
    row.real_rating_sum ?? 0,
    row.real_s1 ?? 0,
    row.real_s2 ?? 0,
    row.real_s3 ?? 0,
    row.real_s4 ?? 0,
    row.real_s5 ?? 0
  )
  const demo = statsFromBuckets(
    row.demo_count ?? 0,
    row.demo_rating_sum ?? 0,
    row.demo_s1 ?? 0,
    row.demo_s2 ?? 0,
    row.demo_s3 ?? 0,
    row.demo_s4 ?? 0,
    row.demo_s5 ?? 0
  )
  const display = includeDemo
    ? statsFromBuckets(
        (row.real_count ?? 0) + (row.demo_count ?? 0),
        (row.real_rating_sum ?? 0) + (row.demo_rating_sum ?? 0),
        (row.real_s1 ?? 0) + (row.demo_s1 ?? 0),
        (row.real_s2 ?? 0) + (row.demo_s2 ?? 0),
        (row.real_s3 ?? 0) + (row.demo_s3 ?? 0),
        (row.real_s4 ?? 0) + (row.demo_s4 ?? 0),
        (row.real_s5 ?? 0) + (row.demo_s5 ?? 0)
      )
    : real
  return { verified, real, demo, display }
}

function mapReviewRow(row: {
  id: string
  product_id: string
  product_handle: string
  order_id: string
  order_line_id: string
  author_name: string
  author_email: string
  rating: number
  title: string
  body: string
  photos: unknown
  has_photos?: boolean | null
  verified: boolean
  provenance?: string | null
  external_id?: string | null
  source?: string | null
  source_url?: string | null
  order_ref?: string | null
  reviewed_at?: string | Date | null
  status: string
  moderation_note?: string | null
  moderated_at?: string | Date | null
  is_demo?: boolean | null
  created_at: string | Date
}): ReviewRecord {
  const photos = extractReviewPhotos(row.photos)
  const provenance = normalizeReviewProvenance(row)
  return {
    id: row.id,
    product_id: row.product_id,
    product_handle: row.product_handle,
    order_id: row.order_id,
    order_line_id: row.order_line_id,
    author_name: row.author_name,
    author_email: row.author_email,
    rating: Number(row.rating),
    title: row.title,
    body: row.body,
    photos,
    has_photos: typeof row.has_photos === "boolean" ? row.has_photos : photos.length > 0,
    verified: provenance === "verified_order",
    provenance,
    external_id: row.external_id ?? null,
    source: row.source ?? null,
    source_url: row.source_url ?? null,
    order_ref: row.order_ref ?? null,
    reviewed_at: row.reviewed_at ? new Date(row.reviewed_at) : null,
    status: (row.status as ReviewStatus) || "pending",
    moderation_note: row.moderation_note ?? null,
    moderated_at: row.moderated_at ? new Date(row.moderated_at) : null,
    is_demo: Boolean(row.is_demo),
    created_at: new Date(row.created_at),
  }
}

function computeAggregateCounters(
  rows: Array<{ rating: number; is_demo?: boolean | null; provenance?: string | null; order_line_id?: string | null; source?: string | null }>
) {
  const out = {
    verified_count: 0,
    verified_rating_sum: 0,
    verified_s1: 0,
    verified_s2: 0,
    verified_s3: 0,
    verified_s4: 0,
    verified_s5: 0,
    real_count: 0,
    real_rating_sum: 0,
    real_s1: 0,
    real_s2: 0,
    real_s3: 0,
    real_s4: 0,
    real_s5: 0,
    demo_count: 0,
    demo_rating_sum: 0,
    demo_s1: 0,
    demo_s2: 0,
    demo_s3: 0,
    demo_s4: 0,
    demo_s5: 0,
  }
  for (const r of rows) {
    const rating = Math.max(1, Math.min(5, Math.round(Number(r.rating) || 0)))
    const starKey = `s${rating}` as "s1" | "s2" | "s3" | "s4" | "s5"
    const prov = normalizeReviewProvenance(r)
    if (prov === "demo") {
      out.demo_count += 1
      out.demo_rating_sum += rating
      out[`demo_${starKey}`] += 1
    } else {
      out.real_count += 1
      out.real_rating_sum += rating
      out[`real_${starKey}`] += 1
      if (prov === "verified_order") {
        out.verified_count += 1
        out.verified_rating_sum += rating
        out[`verified_${starKey}`] += 1
      }
    }
  }
  return out
}

class ReviewsModuleService extends MedusaService({
  Review,
  ReviewInvite,
  ReviewPhoto,
  ReviewHelpfulVote,
  ReviewAggregate,
  ReviewTopic,
}) {
  /**
   * Atomically consumes the review invite, creates the review row, binds any uploaded review
   * photos in `pod_upload` (`status = 'ready' -> 'attached'`), and creates the `pod_review_photo`
   * rows in a single database transaction (Item 3 / N02).
   * If binding any upload fails, the entire transaction rolls back and the invite remains unused.
   */
  @InjectTransactionManager()
  async submitVerifiedReviewAtomic(
    input: {
      invite_id: string
      token_hash: string
      product_id: string
      product_handle: string
      order_id: string
      order_line_id: string
      author_name: string
      author_email: string
      rating: number
      title: string
      body: string
      photo_urls: string[]
      photo_upload_ids?: string[]
      now?: Date
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReviewRecord> {
    const now = input.now ?? new Date()
    const txManager = sharedContext.transactionManager as
      | {
          getConnection?: () => {
            execute: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>
          }
        }
      | undefined

    // 1. Atomically consume the invite (prevents concurrent replay / double submission)
    if (txManager && typeof txManager.getConnection === "function") {
      const conn = txManager.getConnection()
      const updated = await conn.execute(
        `update "pod_review_invite"
         set "used_at" = ?, "updated_at" = ?
         where "id" = ? and "token_hash" = ? and "used_at" is null and "expires_at" > ? and "deleted_at" is null
         returning "id"`,
        [now, now, input.invite_id, input.token_hash, now]
      )
      if (!Array.isArray(updated) || updated.length === 0) {
        const existing = await this.listReviewInvites(
          { id: input.invite_id, token_hash: input.token_hash },
          { take: 1 },
          sharedContext
        )
        const inv = existing[0]
        if (!inv) {
          throw new ReviewSubmissionError(404, "Review invitation was not found.")
        }
        if (inv.used_at) {
          throw new ReviewSubmissionError(
            409,
            "A review has already been submitted for this order item."
          )
        }
        if (new Date(inv.expires_at).getTime() <= now.getTime()) {
          throw new ReviewSubmissionError(410, "This review link has expired.")
        }
        throw new ReviewSubmissionError(
          409,
          "A review has already been submitted for this order item."
        )
      }
    } else {
      const existing = await this.listReviewInvites(
        { id: input.invite_id, token_hash: input.token_hash },
        { take: 1 },
        sharedContext
      )
      const inv = existing[0]
      if (!inv) {
        throw new ReviewSubmissionError(404, "Review invitation was not found.")
      }
      if (inv.used_at) {
        throw new ReviewSubmissionError(
          409,
          "A review has already been submitted for this order item."
        )
      }
      if (new Date(inv.expires_at).getTime() <= now.getTime()) {
        throw new ReviewSubmissionError(410, "This review link has expired.")
      }
      await this.updateReviewInvites(
        { id: inv.id, used_at: now },
        sharedContext
      )
    }

    // 2. Create the review row inside the same transaction (DB unique constraint on order_line_id enforces 1 per line)
    let created: Parameters<typeof mapReviewRow>[0]
    try {
      const createdRow = await this.createReviews(
        {
          product_id: input.product_id,
          product_handle: input.product_handle,
          order_id: input.order_id,
          order_line_id: input.order_line_id,
          author_name: input.author_name,
          author_email: input.author_email,
          rating: input.rating,
          title: input.title,
          body: input.body,
          photos: { items: input.photo_urls },
          has_photos: input.photo_urls.length > 0,
          verified: true,
          provenance: "verified_order",
          external_id: null,
          source: null,
          source_url: null,
          order_ref: null,
          reviewed_at: now,
          status: "pending",
          moderation_note: null,
          moderated_at: null,
          is_demo: false,
        },
        sharedContext
      )
      created = Array.isArray(createdRow) ? createdRow[0] : createdRow
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ReviewSubmissionError(
          409,
          "A review has already been submitted for this order item."
        )
      }
      throw err
    }

    // 3. Atomically bind every uploaded review photo (`status = 'ready' -> 'attached'`) INSIDE
    //    the same transaction so any binding failure rolls back the review and invite consumption.
    const uploadIds = Array.isArray(input.photo_upload_ids) ? input.photo_upload_ids : []
    if (uploadIds.length > 0) {
      if (!txManager || typeof txManager.getConnection !== "function") {
        throw new ReviewSubmissionError(
          500,
          "Could not attach your review photos right now. Your review was not submitted; please try again with the same link."
        )
      }
      const conn = txManager.getConnection()
      for (const uploadId of uploadIds) {
        const bound = await conn.execute(
          `update "pod_upload"
           set "status" = 'attached',
               "attached_entity_type" = 'review',
               "attached_entity_id" = ?,
               "updated_at" = ?
           where "id" = ?
             and "status" = 'ready'
             and "purpose" = 'review'
             and "owner_key" = ?
             and "attached_cart_id" is null
             and "attached_order_id" is null
             and "attached_entity_id" is null
             and "deleted_at" is null
           returning "id"`,
          [created.id, now, uploadId, input.invite_id]
        )
        if (!Array.isArray(bound) || bound.length === 0) {
          const rows = await conn.execute(
            `select "id", "purpose", "owner_key", "status", "attached_cart_id", "attached_order_id", "attached_entity_id"
             from "pod_upload"
             where "id" = ? and "deleted_at" is null
             limit 1`,
            [uploadId]
          )
          const upl = rows?.[0]
          if (!upl) {
            throw new ReviewSubmissionError(
              400,
              "Attached photo upload was not found. Your review was not submitted; please re-upload and try again with the same link."
            )
          }
          if (String(upl.purpose || "") !== "review") {
            throw new ReviewSubmissionError(
              403,
              "This upload cannot be attached to a review."
            )
          }
          if (!upl.owner_key || String(upl.owner_key) !== input.invite_id) {
            throw new ReviewSubmissionError(
              403,
              "This upload does not belong to your review invitation."
            )
          }
          if (String(upl.status || "") === "deleting") {
            throw new ReviewSubmissionError(
              409,
              "Your uploaded photo expired before submission. Your review was not submitted; please upload your photo again using the same link."
            )
          }
          throw new ReviewSubmissionError(
            409,
            "This upload has already been attached. Your review was not submitted; please try again with the same link."
          )
        }
      }
    }

    // 4. Create photo rows inside the same transaction so photo errors roll back the review, upload bindings, and invite consumption
    if (input.photo_urls.length > 0) {
      await this.createReviewPhotos(
        input.photo_urls.map((url) => ({
          review_id: created.id,
          product_id: input.product_id,
          url,
          is_demo: false,
        })),
        sharedContext
      )
    }

    return mapReviewRow(created)
  }

  /**
   * Database-side paginated and filtered query for approved public reviews (Item 14 / N07, 26).
   * - Refuses `limit > maxLimit` with `InvalidReviewQueryError` (HTTP 400) instead of silent clamping.
   * - Applies `topic` filtering via SQL JOIN on `pod_review_topic` BEFORE paging.
   * - Applies text search `q` via SQL ILIKE BEFORE paging.
   */
  async listApprovedReviewsPaged(input: {
    product_id?: string | null
    product_handle?: string | null
    product_ids?: string[] | null
    rating?: number | null
    with_photos?: boolean
    provenance?: ReviewProvenance | null
    topic?: string | null
    q?: string | null
    sort?: "newest" | "highest" | "lowest"
    page?: number
    limit?: number
    maxLimit?: number
    includeDemo?: boolean
    pg?: KnexQueryLike | null
  }): Promise<{ reviews: ReviewRecord[]; total: number; page: number; limit: number }> {
    const includeDemo = input.includeDemo ?? isDemoDataEnabled()
    const maxLimit = input.maxLimit ?? MAX_REVIEWS_HUB_LIMIT
    const page = Number.isFinite(input.page) && (input.page ?? 1) >= 1 ? Math.floor(input.page!) : 1

    if (input.limit !== undefined) {
      if (!Number.isFinite(input.limit) || !Number.isInteger(input.limit) || input.limit < 1) {
        throw new InvalidReviewQueryError(`limit must be a whole number between 1 and ${maxLimit}.`)
      }
      if (input.limit > maxLimit) {
        throw new InvalidReviewQueryError(`limit cannot exceed ${maxLimit}.`)
      }
    }
    const limit = input.limit ?? 10
    const skip = (page - 1) * limit

    if (Array.isArray(input.product_ids) && input.product_ids.length === 0) {
      return { reviews: [], total: 0, page, limit }
    }

    const topicSlug = typeof input.topic === "string" ? input.topic.trim().toLowerCase() : ""
    const searchQuery = typeof input.q === "string" ? input.q.trim() : ""

    // Primary SQL path (supports topic JOIN and ILIKE search in the DB before LIMIT/OFFSET)
    if (input.pg && typeof input.pg.raw === "function") {
      const joins: string[] = []
      const conditions: string[] = [`r."status" = 'approved'`, `r."deleted_at" is null`]
      const bindings: unknown[] = []

      if (topicSlug) {
        joins.push(
          `inner join "pod_review_topic" t on t."review_id" = r."id" and t."topic" = ? and t."deleted_at" is null`
        )
        bindings.push(topicSlug)
      }
      if (!includeDemo) {
        conditions.push(`r."is_demo" = false`)
      }
      if (input.product_id) {
        conditions.push(`r."product_id" = ?`)
        bindings.push(input.product_id)
      }
      if (input.product_handle) {
        conditions.push(`r."product_handle" = ?`)
        bindings.push(input.product_handle)
      }
      if (Array.isArray(input.product_ids) && input.product_ids.length > 0) {
        conditions.push(`r."product_id" = any(?)`)
        bindings.push(input.product_ids)
      }
      if (typeof input.rating === "number" && Number.isInteger(input.rating)) {
        conditions.push(`r."rating" = ?`)
        bindings.push(input.rating)
      }
      if (input.with_photos) {
        conditions.push(`r."has_photos" = true`)
      }
      if (input.provenance) {
        conditions.push(`r."provenance" = ?`)
        bindings.push(input.provenance)
      }
      if (searchQuery) {
        const likePat = `%${searchQuery.replace(/[%_\\]/g, "\\$&")}%`
        conditions.push(
          `(r."title" ilike ? escape '\\' or r."body" ilike ? escape '\\' or r."author_name" ilike ? escape '\\' or r."product_handle" ilike ? escape '\\')`
        )
        bindings.push(likePat, likePat, likePat, likePat)
      }

      const joinSql = joins.join(" ")
      const whereSql = conditions.join(" and ")

      let orderSql = `r."created_at" desc, r."id" desc`
      if (input.sort === "highest") {
        orderSql = `r."rating" desc, r."created_at" desc, r."id" desc`
      } else if (input.sort === "lowest") {
        orderSql = `r."rating" asc, r."created_at" desc, r."id" desc`
      }

      const countRes = await input.pg.raw(
        `select count(*)::int as total from "pod_review" r ${joinSql} where ${whereSql}`,
        bindings
      )
      const total = Number(countRes.rows?.[0]?.total ?? 0)
      if (total === 0) {
        return { reviews: [], total: 0, page, limit }
      }

      const rowsRes = await input.pg.raw(
        `select r."id", r."product_id", r."product_handle", r."order_id", r."order_line_id",
                r."author_name", r."author_email", r."rating", r."title", r."body",
                r."photos", r."has_photos", r."verified", r."provenance", r."external_id",
                r."source", r."source_url", r."order_ref", r."reviewed_at", r."status",
                r."moderation_note", r."moderated_at", r."is_demo", r."created_at"
         from "pod_review" r
         ${joinSql}
         where ${whereSql}
         order by ${orderSql}
         limit ? offset ?`,
        [...bindings, limit, skip]
      )
      const mapped = (rowsRes.rows || []).map((row) =>
        mapReviewRow(row as unknown as Parameters<typeof mapReviewRow>[0])
      )
      return { reviews: mapped, total, page, limit }
    }

    // Fallback path when PG_CONNECTION is not injected (unit tests with service mocks)
    const where: Record<string, unknown> = { status: "approved" }
    if (!includeDemo) where.is_demo = false
    if (input.product_id) where.product_id = input.product_id
    if (input.product_handle) where.product_handle = input.product_handle
    if (Array.isArray(input.product_ids)) {
      where.product_id = input.product_ids
    }
    if (typeof input.rating === "number" && Number.isInteger(input.rating)) {
      where.rating = input.rating
    }
    if (input.with_photos) {
      where.has_photos = true
    }
    if (input.provenance) {
      where.provenance = input.provenance
    }

    let order: Record<string, "ASC" | "DESC"> = { created_at: "DESC" }
    if (input.sort === "highest") {
      order = { rating: "DESC", created_at: "DESC" }
    } else if (input.sort === "lowest") {
      order = { rating: "ASC", created_at: "DESC" }
    }

    const [rows, total] = await this.listAndCountReviews(where, {
      skip,
      take: limit,
      order,
    })

    return {
      reviews: rows.filter((r) => includeDemo || !Boolean(r.is_demo)).map(mapReviewRow),
      total,
      page,
      limit,
    }
  }

  /**
   * Computes topic chip counts across the ENTIRE eligible approved collection via SQL GROUP BY
   * over `pod_review_topic` joined to approved, visible `pod_review` rows (Item 14 & 16 / N07, N10).
   */
  async listTopicCountsForCollection(
    pg: KnexQueryLike,
    options: {
      product_id?: string | null
      product_handle?: string | null
      includeDemo?: boolean
    } = {}
  ): Promise<MentionedTopicCount[]> {
    const includeDemo = options.includeDemo ?? isDemoDataEnabled()
    const conditions: string[] = [
      `r."status" = 'approved'`,
      `r."deleted_at" is null`,
      `t."deleted_at" is null`,
    ]
    const bindings: unknown[] = []
    if (!includeDemo) {
      conditions.push(`r."is_demo" = false`)
    }
    if (options.product_id) {
      conditions.push(`r."product_id" = ?`)
      bindings.push(options.product_id)
    } else if (options.product_handle) {
      conditions.push(`r."product_handle" = ?`)
      bindings.push(options.product_handle)
    }

    const res = await pg.raw(
      `select t."topic", count(*)::int as cnt
       from "pod_review_topic" t
       inner join "pod_review" r on r."id" = t."review_id"
       where ${conditions.join(" and ")}
       group by t."topic"
       order by cnt desc, t."topic" asc`,
      bindings
    )

    return (res.rows || [])
      .map((row) => {
        const slug = String(row.topic || "").trim().toLowerCase()
        const count = Number(row.cnt || 0)
        return {
          slug,
          label: getTopicLabelBySlug(slug),
          count,
        }
      })
      .filter((item) => item.slug && item.count > 0)
  }

  /**
   * Bounded photo gallery query for a product (Item 16 / N09):
   * Counts and returns ONLY photos joined to approved, non-deleted, visible parent reviews.
   */
  async listProductPhotosBounded(
    productId: string,
    options: { limit?: number; includeDemo?: boolean; pg?: KnexQueryLike | null } = {}
  ): Promise<{
    photos: Array<{ url: string; review_id: string; author_name: string; title: string }>
    total: number
  }> {
    const includeDemo = options.includeDemo ?? isDemoDataEnabled()
    const limit = Math.max(1, Math.min(12, Math.floor(options.limit ?? 12)))

    if (options.pg && typeof options.pg.raw === "function") {
      const demoClause = includeDemo ? "" : `and r."is_demo" = false and p."is_demo" = false`
      const countRes = await options.pg.raw(
        `select count(*)::int as total
         from "pod_review_photo" p
         inner join "pod_review" r on r."id" = p."review_id"
         where r."product_id" = ?
           and r."status" = 'approved'
           and r."deleted_at" is null
           and p."deleted_at" is null
           ${demoClause}`,
        [productId]
      )
      const total = Number(countRes.rows?.[0]?.total ?? 0)
      if (total === 0) {
        return { photos: [], total: 0 }
      }

      const rowsRes = await options.pg.raw(
        `select p."url", p."review_id", r."author_name", r."title"
         from "pod_review_photo" p
         inner join "pod_review" r on r."id" = p."review_id"
         where r."product_id" = ?
           and r."status" = 'approved'
           and r."deleted_at" is null
           and p."deleted_at" is null
           ${demoClause}
         order by r."created_at" desc, p."created_at" desc, p."id" asc
         limit ?`,
        [productId, limit]
      )
      const photos = (rowsRes.rows || []).map((row) => ({
        url: String(row.url),
        review_id: String(row.review_id),
        author_name: String(row.author_name || ""),
        title: String(row.title || ""),
      }))
      return { photos, total }
    }

    // Fallback when PG_CONNECTION is unavailable (unit test mocks)
    const where: Record<string, unknown> = {
      product_id: productId,
      status: "approved",
      has_photos: true,
    }
    if (!includeDemo) where.is_demo = false

    const out: Array<{ url: string; review_id: string; author_name: string; title: string }> = []
    let total = 0
    let skip = 0
    while (true) {
      const reviewRows = await this.listReviews(where, {
        skip,
        take: PAGE_SIZE,
        order: { created_at: "DESC" },
      })
      for (const r of reviewRows) {
        if (!includeDemo && Boolean(r.is_demo)) continue
        const urls = extractReviewPhotos(r.photos)
        total += urls.length
        for (const url of urls) {
          if (out.length < limit) {
            out.push({
              url,
              review_id: r.id,
              author_name: r.author_name,
              title: r.title,
            })
          }
        }
      }
      if (reviewRows.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }

    return { photos: out, total }
  }

  /**
   * Computes single-review counter delta (+1 on approve/import, -1 on unapprove/delete)
   * and applies it atomically to the product's `pod_review_aggregate` row inside `conn`.
   * Never scans `pod_review` or recomputes the site aggregate (Item 15 / N12).
   */
  async applyProductAggregateDeltaSql(
    conn: { execute: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>> },
    review: {
      product_id: string
      product_handle: string
      rating: number
      is_demo?: boolean
      provenance?: string | null
      order_line_id?: string | null
      source?: string | null
    },
    sign: 1 | -1,
    meta?: { product_type?: string | null; template_name?: string | null; now?: Date }
  ): Promise<void> {
    const rating = Math.round(Number(review.rating))
    if (rating < 1 || rating > 5) return
    const prov = normalizeReviewProvenance(review)
    const isDemo = prov === "demo"
    const isVerified = prov === "verified_order"
    const isReal = !isDemo

    const vCnt = isVerified ? sign : 0
    const vSum = isVerified ? sign * rating : 0
    const vS = [1, 2, 3, 4, 5].map((s) => (isVerified && rating === s ? sign : 0))

    const rCnt = isReal ? sign : 0
    const rSum = isReal ? sign * rating : 0
    const rS = [1, 2, 3, 4, 5].map((s) => (isReal && rating === s ? sign : 0))

    const dCnt = isDemo ? sign : 0
    const dSum = isDemo ? sign * rating : 0
    const dS = [1, 2, 3, 4, 5].map((s) => (isDemo && rating === s ? sign : 0))

    const scopeKey = `product:${review.product_id}`
    const now = meta?.now ?? new Date()
    const newId = `ragg_${randomBytes(12).toString("hex")}`
    const productType = meta?.product_type?.trim().toLowerCase() || null
    const templateName = meta?.template_name?.trim() || null

    await conn.execute(
      `insert into "pod_review_aggregate" (
         "id", "scope_key", "product_id", "product_handle", "product_type", "template_name",
         "verified_count", "verified_rating_sum", "verified_s1", "verified_s2", "verified_s3", "verified_s4", "verified_s5",
         "real_count", "real_rating_sum", "real_s1", "real_s2", "real_s3", "real_s4", "real_s5",
         "demo_count", "demo_rating_sum", "demo_s1", "demo_s2", "demo_s3", "demo_s4", "demo_s5",
         "created_at", "updated_at"
       )
       values (
         ?, ?, ?, ?, ?, ?,
         greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?),
         greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?),
         greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?), greatest(0, ?),
         ?, ?
       )
       on conflict ("scope_key") do update set
         "product_handle" = coalesce(excluded."product_handle", "pod_review_aggregate"."product_handle"),
         "product_type" = coalesce(excluded."product_type", "pod_review_aggregate"."product_type"),
         "template_name" = coalesce(excluded."template_name", "pod_review_aggregate"."template_name"),
         "verified_count" = greatest(0, "pod_review_aggregate"."verified_count" + ?),
         "verified_rating_sum" = greatest(0, "pod_review_aggregate"."verified_rating_sum" + ?),
         "verified_s1" = greatest(0, "pod_review_aggregate"."verified_s1" + ?),
         "verified_s2" = greatest(0, "pod_review_aggregate"."verified_s2" + ?),
         "verified_s3" = greatest(0, "pod_review_aggregate"."verified_s3" + ?),
         "verified_s4" = greatest(0, "pod_review_aggregate"."verified_s4" + ?),
         "verified_s5" = greatest(0, "pod_review_aggregate"."verified_s5" + ?),
         "real_count" = greatest(0, "pod_review_aggregate"."real_count" + ?),
         "real_rating_sum" = greatest(0, "pod_review_aggregate"."real_rating_sum" + ?),
         "real_s1" = greatest(0, "pod_review_aggregate"."real_s1" + ?),
         "real_s2" = greatest(0, "pod_review_aggregate"."real_s2" + ?),
         "real_s3" = greatest(0, "pod_review_aggregate"."real_s3" + ?),
         "real_s4" = greatest(0, "pod_review_aggregate"."real_s4" + ?),
         "real_s5" = greatest(0, "pod_review_aggregate"."real_s5" + ?),
         "demo_count" = greatest(0, "pod_review_aggregate"."demo_count" + ?),
         "demo_rating_sum" = greatest(0, "pod_review_aggregate"."demo_rating_sum" + ?),
         "demo_s1" = greatest(0, "pod_review_aggregate"."demo_s1" + ?),
         "demo_s2" = greatest(0, "pod_review_aggregate"."demo_s2" + ?),
         "demo_s3" = greatest(0, "pod_review_aggregate"."demo_s3" + ?),
         "demo_s4" = greatest(0, "pod_review_aggregate"."demo_s4" + ?),
         "demo_s5" = greatest(0, "pod_review_aggregate"."demo_s5" + ?),
         "deleted_at" = null,
         "updated_at" = ?`,
      [
        newId,
        scopeKey,
        review.product_id,
        review.product_handle,
        productType,
        templateName,
        vCnt,
        vSum,
        vS[0],
        vS[1],
        vS[2],
        vS[3],
        vS[4],
        rCnt,
        rSum,
        rS[0],
        rS[1],
        rS[2],
        rS[3],
        rS[4],
        dCnt,
        dSum,
        dS[0],
        dS[1],
        dS[2],
        dS[3],
        dS[4],
        now,
        now,
        // conflict update deltas
        vCnt,
        vSum,
        vS[0],
        vS[1],
        vS[2],
        vS[3],
        vS[4],
        rCnt,
        rSum,
        rS[0],
        rS[1],
        rS[2],
        rS[3],
        rS[4],
        dCnt,
        dSum,
        dS[0],
        dS[1],
        dS[2],
        dS[3],
        dS[4],
        now,
      ]
    )
  }

  /**
   * Replaces `pod_review_topic` rows for a single review inside a transaction.
   * When `active` is true (approved review), inserts all matching topic slugs;
   * otherwise deletes all topic rows for that review.
   */
  async syncReviewTopicsSql(
    conn: { execute: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>> },
    reviewId: string,
    title: string,
    body: string,
    active: boolean,
    now: Date = new Date()
  ): Promise<string[]> {
    await conn.execute(`delete from "pod_review_topic" where "review_id" = ?`, [reviewId])
    if (!active) return []
    const slugs = extractMatchingTopicSlugs({ title, body })
    for (const slug of slugs) {
      const id = `rtop_${randomBytes(12).toString("hex")}`
      await conn.execute(
        `insert into "pod_review_topic" ("id", "review_id", "topic", "created_at", "updated_at")
         values (?, ?, ?, ?, ?)
         on conflict ("review_id", "topic") where deleted_at is null do nothing`,
        [id, reviewId, slug, now, now]
      )
    }
    return slugs
  }

  /**
   * Moderates a single review (approve/reject), applies exact counter deltas (+1/-1) to
   * that product's `pod_review_aggregate` row, and syncs `pod_review_topic` in ONE DB transaction.
   * Never scans all reviews or recomputes the site aggregate (Item 15 / N12).
   */
  @InjectTransactionManager()
  async moderateReviewAtomic(
    input: {
      id: string
      status: "approved" | "rejected"
      moderation_note: string | null
      product_type?: string | null
      template_name?: string | null
      now?: Date
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReviewRecord | null> {
    const now = input.now ?? new Date()
    const txManager = sharedContext.transactionManager as
      | {
          getConnection?: () => {
            execute: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>
          }
        }
      | undefined

    if (txManager && typeof txManager.getConnection === "function") {
      const conn = txManager.getConnection()
      const locked = await conn.execute(
        `select "id", "product_id", "product_handle", "order_id", "order_line_id",
                "author_name", "author_email", "rating", "title", "body",
                "photos", "has_photos", "verified", "provenance", "external_id",
                "source", "source_url", "order_ref", "reviewed_at", "status",
                "moderation_note", "moderated_at", "is_demo", "created_at"
         from "pod_review"
         where "id" = ? and "deleted_at" is null
         for update`,
        [input.id]
      )
      const current = locked?.[0]
      if (!current) return null

      const prevApproved = String(current.status) === "approved"
      const nextApproved = input.status === "approved"
      const deltaSign: 1 | -1 | 0 =
        !prevApproved && nextApproved ? 1 : prevApproved && !nextApproved ? -1 : 0

      await conn.execute(
        `update "pod_review"
         set "status" = ?, "moderation_note" = ?, "moderated_at" = ?, "updated_at" = ?
         where "id" = ?`,
        [input.status, input.moderation_note, now, now, input.id]
      )

      if (deltaSign !== 0) {
        await this.applyProductAggregateDeltaSql(
          conn,
          {
            product_id: String(current.product_id),
            product_handle: String(current.product_handle),
            rating: Number(current.rating),
            is_demo: Boolean(current.is_demo),
            provenance: current.provenance != null ? String(current.provenance) : null,
            order_line_id: current.order_line_id != null ? String(current.order_line_id) : null,
            source: current.source != null ? String(current.source) : null,
          },
          deltaSign,
          {
            product_type: input.product_type,
            template_name: input.template_name,
            now,
          }
        )
      }

      await this.syncReviewTopicsSql(
        conn,
        input.id,
        String(current.title || ""),
        String(current.body || ""),
        nextApproved,
        now
      )

      return mapReviewRow({
        ...(current as unknown as Parameters<typeof mapReviewRow>[0]),
        status: input.status,
        moderation_note: input.moderation_note,
        moderated_at: now,
      })
    }

    // Fallback when running with mocked unit-test service (no transactionManager)
    const existing = await this.listReviews({ id: input.id }, { take: 1 }, sharedContext)
    const review = existing[0]
    if (!review) return null
    const updated = await this.updateReviews(
      {
        id: review.id,
        status: input.status,
        moderation_note: input.moderation_note,
        moderated_at: now,
      },
      sharedContext
    )
    return mapReviewRow(Array.isArray(updated) ? updated[0] : updated)
  }

  /**
   * Atomically deletes a review, removes its artifacts (photos, votes, topics), and
   * decrements the product aggregate by -1 if the review was approved — all in ONE transaction.
   */
  @InjectTransactionManager()
  async deleteReviewAtomic(
    reviewId: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ReviewRecord | null> {
    const now = new Date()
    const txManager = sharedContext.transactionManager as
      | {
          getConnection?: () => {
            execute: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>
          }
        }
      | undefined

    if (txManager && typeof txManager.getConnection === "function") {
      const conn = txManager.getConnection()
      const locked = await conn.execute(
        `select "id", "product_id", "product_handle", "order_id", "order_line_id",
                "author_name", "author_email", "rating", "title", "body",
                "photos", "has_photos", "verified", "provenance", "external_id",
                "source", "source_url", "order_ref", "reviewed_at", "status",
                "moderation_note", "moderated_at", "is_demo", "created_at"
         from "pod_review"
         where "id" = ? and "deleted_at" is null
         for update`,
        [reviewId]
      )
      const current = locked?.[0]
      if (!current) return null

      await conn.execute(`delete from "pod_review_topic" where "review_id" = ?`, [reviewId])
      await conn.execute(`delete from "pod_review_photo" where "review_id" = ?`, [reviewId])
      await conn.execute(`delete from "pod_review_helpful_vote" where "review_id" = ?`, [reviewId])
      await conn.execute(`delete from "pod_review" where "id" = ?`, [reviewId])

      if (String(current.status) === "approved") {
        await this.applyProductAggregateDeltaSql(
          conn,
          {
            product_id: String(current.product_id),
            product_handle: String(current.product_handle),
            rating: Number(current.rating),
            is_demo: Boolean(current.is_demo),
            provenance: current.provenance != null ? String(current.provenance) : null,
            order_line_id: current.order_line_id != null ? String(current.order_line_id) : null,
            source: current.source != null ? String(current.source) : null,
          },
          -1,
          { now }
        )
      }

      return mapReviewRow(current as unknown as Parameters<typeof mapReviewRow>[0])
    }

    const existing = await this.listReviews({ id: reviewId }, { take: 1 }, sharedContext)
    const review = existing[0]
    if (!review) return null
    await this.deleteReviewArtifacts(review.id)
    await this.deleteReviews(review.id, sharedContext)
    return mapReviewRow(review)
  }

  /**
   * Recomputes a single product's aggregate row via SQL GROUP BY (never touches site aggregate
   * or scans other products' reviews — Item 15 / N12).
   */
  async refreshAggregatesForProduct(
    productId: string,
    productHandle?: string | null,
    pg?: KnexQueryLike | null,
    meta?: { product_type?: string | null; template_name?: string | null }
  ): Promise<void> {
    if (!productId) return

    if (pg && typeof pg.raw === "function") {
      const res = await pg.raw(
        `select
           max("product_handle") as product_handle,
           count(*) filter (where "provenance" = 'verified_order' and "is_demo" = false)::int as verified_count,
           coalesce(sum("rating") filter (where "provenance" = 'verified_order' and "is_demo" = false), 0)::int as verified_rating_sum,
           count(*) filter (where "provenance" = 'verified_order' and "is_demo" = false and round("rating") = 1)::int as verified_s1,
           count(*) filter (where "provenance" = 'verified_order' and "is_demo" = false and round("rating") = 2)::int as verified_s2,
           count(*) filter (where "provenance" = 'verified_order' and "is_demo" = false and round("rating") = 3)::int as verified_s3,
           count(*) filter (where "provenance" = 'verified_order' and "is_demo" = false and round("rating") = 4)::int as verified_s4,
           count(*) filter (where "provenance" = 'verified_order' and "is_demo" = false and round("rating") = 5)::int as verified_s5,
           count(*) filter (where "is_demo" = false)::int as real_count,
           coalesce(sum("rating") filter (where "is_demo" = false), 0)::int as real_rating_sum,
           count(*) filter (where "is_demo" = false and round("rating") = 1)::int as real_s1,
           count(*) filter (where "is_demo" = false and round("rating") = 2)::int as real_s2,
           count(*) filter (where "is_demo" = false and round("rating") = 3)::int as real_s3,
           count(*) filter (where "is_demo" = false and round("rating") = 4)::int as real_s4,
           count(*) filter (where "is_demo" = false and round("rating") = 5)::int as real_s5,
           count(*) filter (where "is_demo" = true)::int as demo_count,
           coalesce(sum("rating") filter (where "is_demo" = true), 0)::int as demo_rating_sum,
           count(*) filter (where "is_demo" = true and round("rating") = 1)::int as demo_s1,
           count(*) filter (where "is_demo" = true and round("rating") = 2)::int as demo_s2,
           count(*) filter (where "is_demo" = true and round("rating") = 3)::int as demo_s3,
           count(*) filter (where "is_demo" = true and round("rating") = 4)::int as demo_s4,
           count(*) filter (where "is_demo" = true and round("rating") = 5)::int as demo_s5
         from "pod_review"
         where "product_id" = ? and "status" = 'approved' and "deleted_at" is null`,
        [productId]
      )
      const row = res.rows?.[0] || {}
      const handle = productHandle || (row.product_handle ? String(row.product_handle) : null)
      const now = new Date()
      const newId = `ragg_${randomBytes(12).toString("hex")}`
      await pg.raw(
        `insert into "pod_review_aggregate" (
           "id", "scope_key", "product_id", "product_handle", "product_type", "template_name",
           "verified_count", "verified_rating_sum", "verified_s1", "verified_s2", "verified_s3", "verified_s4", "verified_s5",
           "real_count", "real_rating_sum", "real_s1", "real_s2", "real_s3", "real_s4", "real_s5",
           "demo_count", "demo_rating_sum", "demo_s1", "demo_s2", "demo_s3", "demo_s4", "demo_s5",
           "created_at", "updated_at"
         ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict ("scope_key") do update set
           "product_handle" = coalesce(excluded."product_handle", "pod_review_aggregate"."product_handle"),
           "product_type" = coalesce(excluded."product_type", "pod_review_aggregate"."product_type"),
           "template_name" = coalesce(excluded."template_name", "pod_review_aggregate"."template_name"),
           "verified_count" = excluded."verified_count",
           "verified_rating_sum" = excluded."verified_rating_sum",
           "verified_s1" = excluded."verified_s1",
           "verified_s2" = excluded."verified_s2",
           "verified_s3" = excluded."verified_s3",
           "verified_s4" = excluded."verified_s4",
           "verified_s5" = excluded."verified_s5",
           "real_count" = excluded."real_count",
           "real_rating_sum" = excluded."real_rating_sum",
           "real_s1" = excluded."real_s1",
           "real_s2" = excluded."real_s2",
           "real_s3" = excluded."real_s3",
           "real_s4" = excluded."real_s4",
           "real_s5" = excluded."real_s5",
           "demo_count" = excluded."demo_count",
           "demo_rating_sum" = excluded."demo_rating_sum",
           "demo_s1" = excluded."demo_s1",
           "demo_s2" = excluded."demo_s2",
           "demo_s3" = excluded."demo_s3",
           "demo_s4" = excluded."demo_s4",
           "demo_s5" = excluded."demo_s5",
           "deleted_at" = null,
           "updated_at" = excluded."updated_at"`,
        [
          newId,
          `product:${productId}`,
          productId,
          handle,
          meta?.product_type?.trim().toLowerCase() || null,
          meta?.template_name?.trim() || null,
          Number(row.verified_count ?? 0),
          Number(row.verified_rating_sum ?? 0),
          Number(row.verified_s1 ?? 0),
          Number(row.verified_s2 ?? 0),
          Number(row.verified_s3 ?? 0),
          Number(row.verified_s4 ?? 0),
          Number(row.verified_s5 ?? 0),
          Number(row.real_count ?? 0),
          Number(row.real_rating_sum ?? 0),
          Number(row.real_s1 ?? 0),
          Number(row.real_s2 ?? 0),
          Number(row.real_s3 ?? 0),
          Number(row.real_s4 ?? 0),
          Number(row.real_s5 ?? 0),
          Number(row.demo_count ?? 0),
          Number(row.demo_rating_sum ?? 0),
          Number(row.demo_s1 ?? 0),
          Number(row.demo_s2 ?? 0),
          Number(row.demo_s3 ?? 0),
          Number(row.demo_s4 ?? 0),
          Number(row.demo_s5 ?? 0),
          now,
          now,
        ]
      )
      return
    }

    // Fallback when PG_CONNECTION is not passed (single product only — NEVER scans site-wide!)
    const productRows: Array<{
      rating: number
      is_demo: boolean
      provenance?: string | null
      order_line_id?: string | null
      source?: string | null
      product_handle?: string | null
    }> = []
    let skip = 0
    while (true) {
      const batch = await this.listReviews(
        { product_id: productId, status: "approved" },
        { skip, take: PAGE_SIZE }
      )
      for (const r of batch) {
        productRows.push({
          rating: Number(r.rating),
          is_demo: Boolean(r.is_demo),
          provenance: r.provenance ?? null,
          order_line_id: r.order_line_id ?? null,
          source: r.source ?? null,
          product_handle: r.product_handle ?? null,
        })
      }
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }

    const handle = productHandle || productRows[0]?.product_handle || null
    const counters = computeAggregateCounters(productRows)
    await this.upsertAggregateRow(`product:${productId}`, {
      product_id: productId,
      product_handle: handle,
      product_type: meta?.product_type?.trim().toLowerCase() || null,
      template_name: meta?.template_name?.trim() || null,
      ...counters,
    })
  }

  /**
   * Site-wide summary derived by SQL SUM over `pod_review_aggregate` (Item 15 / N08, N12).
   * Never loads rows into memory or scans `pod_review`.
   */
  async getSiteAggregateBreakdown(
    options?: { includeDemo?: boolean; pg?: KnexQueryLike | null }
  ): Promise<AggregateBreakdown> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const pg = options?.pg
    if (pg && typeof pg.raw === "function") {
      const res = await pg.raw(
        `select
           coalesce(sum("verified_count"), 0)::int as verified_count,
           coalesce(sum("verified_rating_sum"), 0)::int as verified_rating_sum,
           coalesce(sum("verified_s1"), 0)::int as verified_s1,
           coalesce(sum("verified_s2"), 0)::int as verified_s2,
           coalesce(sum("verified_s3"), 0)::int as verified_s3,
           coalesce(sum("verified_s4"), 0)::int as verified_s4,
           coalesce(sum("verified_s5"), 0)::int as verified_s5,
           coalesce(sum("real_count"), 0)::int as real_count,
           coalesce(sum("real_rating_sum"), 0)::int as real_rating_sum,
           coalesce(sum("real_s1"), 0)::int as real_s1,
           coalesce(sum("real_s2"), 0)::int as real_s2,
           coalesce(sum("real_s3"), 0)::int as real_s3,
           coalesce(sum("real_s4"), 0)::int as real_s4,
           coalesce(sum("real_s5"), 0)::int as real_s5,
           coalesce(sum("demo_count"), 0)::int as demo_count,
           coalesce(sum("demo_rating_sum"), 0)::int as demo_rating_sum,
           coalesce(sum("demo_s1"), 0)::int as demo_s1,
           coalesce(sum("demo_s2"), 0)::int as demo_s2,
           coalesce(sum("demo_s3"), 0)::int as demo_s3,
           coalesce(sum("demo_s4"), 0)::int as demo_s4,
           coalesce(sum("demo_s5"), 0)::int as demo_s5
         from "pod_review_aggregate"
         where "product_id" is not null and "deleted_at" is null`
      )
      return aggregateRowToBreakdown(res.rows?.[0] ?? null, includeDemo)
    }

    // Fallback when PG_CONNECTION is not passed in unit tests: sum product aggregate rows paged
    const totals = {
      verified_count: 0,
      verified_rating_sum: 0,
      verified_s1: 0,
      verified_s2: 0,
      verified_s3: 0,
      verified_s4: 0,
      verified_s5: 0,
      real_count: 0,
      real_rating_sum: 0,
      real_s1: 0,
      real_s2: 0,
      real_s3: 0,
      real_s4: 0,
      real_s5: 0,
      demo_count: 0,
      demo_rating_sum: 0,
      demo_s1: 0,
      demo_s2: 0,
      demo_s3: 0,
      demo_s4: 0,
      demo_s5: 0,
    }
    let skip = 0
    while (true) {
      const batch = await this.listReviewAggregates({}, { skip, take: PAGE_SIZE })
      for (const a of batch) {
        if (!a.product_id) continue
        totals.verified_count += Number(a.verified_count ?? 0)
        totals.verified_rating_sum += Number(a.verified_rating_sum ?? 0)
        totals.verified_s1 += Number(a.verified_s1 ?? 0)
        totals.verified_s2 += Number(a.verified_s2 ?? 0)
        totals.verified_s3 += Number(a.verified_s3 ?? 0)
        totals.verified_s4 += Number(a.verified_s4 ?? 0)
        totals.verified_s5 += Number(a.verified_s5 ?? 0)
        totals.real_count += Number(a.real_count ?? 0)
        totals.real_rating_sum += Number(a.real_rating_sum ?? 0)
        totals.real_s1 += Number(a.real_s1 ?? 0)
        totals.real_s2 += Number(a.real_s2 ?? 0)
        totals.real_s3 += Number(a.real_s3 ?? 0)
        totals.real_s4 += Number(a.real_s4 ?? 0)
        totals.real_s5 += Number(a.real_s5 ?? 0)
        totals.demo_count += Number(a.demo_count ?? 0)
        totals.demo_rating_sum += Number(a.demo_rating_sum ?? 0)
        totals.demo_s1 += Number(a.demo_s1 ?? 0)
        totals.demo_s2 += Number(a.demo_s2 ?? 0)
        totals.demo_s3 += Number(a.demo_s3 ?? 0)
        totals.demo_s4 += Number(a.demo_s4 ?? 0)
        totals.demo_s5 += Number(a.demo_s5 ?? 0)
      }
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return aggregateRowToBreakdown(totals, includeDemo)
  }

  /**
   * Per-product-type summary computed directly via SQL GROUP BY over `pod_review_aggregate`
   * (Item 15 / N08 — no arbitrary 500-row cap and no loading aggregate rows into JS memory).
   */
  async listProductTypeAggregatesSql(
    pg: KnexQueryLike,
    options?: { includeDemo?: boolean }
  ): Promise<ProductTypeAggregateRow[]> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const cntExpr = includeDemo ? `("real_count" + "demo_count")` : `"real_count"`
    const sumExpr = includeDemo ? `("real_rating_sum" + "demo_rating_sum")` : `"real_rating_sum"`

    const res = await pg.raw(
      `select
         coalesce(nullif(lower(trim("product_type")), ''), 'other') as product_type,
         coalesce(
           max(nullif(trim("template_name"), '')),
           coalesce(nullif(lower(trim("product_type")), ''), 'other')
         ) as label,
         sum(${cntExpr})::int as count,
         sum(${sumExpr})::int as rating_sum
       from "pod_review_aggregate"
       where "product_id" is not null and "deleted_at" is null
       group by coalesce(nullif(lower(trim("product_type")), ''), 'other')
       having sum(${cntExpr}) > 0
       order by sum(${cntExpr}) desc, (sum(${sumExpr})::float / nullif(sum(${cntExpr}), 0)) desc`
    )

    return (res.rows || []).map((row) => {
      const count = Number(row.count || 0)
      const ratingSum = Number(row.rating_sum || 0)
      return {
        product_type: String(row.product_type || "other"),
        label: String(row.label || row.product_type || "Other"),
        average: count > 0 ? Number((ratingSum / count).toFixed(2)) : 0,
        count,
      }
    })
  }

  /**
   * Lists product IDs matching a given `product_type` directly from `pod_review_aggregate`.
   */
  async listProductIdsByTypeSql(
    pg: KnexQueryLike,
    productType: string
  ): Promise<string[]> {
    const clean = productType.trim().toLowerCase()
    if (!clean) return []
    const res = await pg.raw(
      `select "product_id"
       from "pod_review_aggregate"
       where "product_id" is not null
         and "deleted_at" is null
         and coalesce(nullif(lower(trim("product_type")), ''), 'other') = ?`,
      [clean]
    )
    return (res.rows || []).map((r) => String(r.product_id)).filter(Boolean)
  }

  /**
   * Idempotent backfill of `pod_review_topic` for all approved reviews (Item 14 / N07).
   */
  async backfillAllReviewTopics(
    pg: KnexQueryLike
  ): Promise<{ reviews: number; topic_links: number }> {
    const conn = {
      async execute(sql: string, params?: unknown[]) {
        const res = await pg.raw(sql, params)
        return res.rows || []
      },
    }

    let reviewCount = 0
    let linkCount = 0
    let lastId = ""
    const batchSize = 500
    while (true) {
      const batch = await conn.execute(
        `select "id", "title", "body"
         from "pod_review"
         where "status" = 'approved' and "deleted_at" is null and "id" > ?
         order by "id" asc
         limit ?`,
        [lastId, batchSize]
      )
      if (batch.length === 0) break
      for (const r of batch) {
        const id = String(r.id)
        const slugs = await this.syncReviewTopicsSql(
          conn,
          id,
          String(r.title || ""),
          String(r.body || ""),
          true
        )
        reviewCount += 1
        linkCount += slugs.length
        lastId = id
      }
      if (batch.length < batchSize) break
    }
    // Also purge any topic links belonging to non-approved or deleted reviews
    await conn.execute(
      `delete from "pod_review_topic" t
       where not exists (
         select 1 from "pod_review" r
         where r."id" = t."review_id" and r."status" = 'approved' and r."deleted_at" is null
       )`
    )
    return { reviews: reviewCount, topic_links: linkCount }
  }

  async rebuildAllAggregates(
    pg?: KnexQueryLike | null
  ): Promise<{ products: number; reviews: number }> {
    if (pg && typeof pg.raw === "function") {
      const grouped = await pg.raw(
        `select
           r."product_id",
           max(r."product_handle") as product_handle,
           count(*)::int as total_reviews,
           count(*) filter (where r."provenance" = 'verified_order' and r."is_demo" = false)::int as verified_count,
           coalesce(sum(r."rating") filter (where r."provenance" = 'verified_order' and r."is_demo" = false), 0)::int as verified_rating_sum,
           count(*) filter (where r."provenance" = 'verified_order' and r."is_demo" = false and round(r."rating") = 1)::int as verified_s1,
           count(*) filter (where r."provenance" = 'verified_order' and r."is_demo" = false and round(r."rating") = 2)::int as verified_s2,
           count(*) filter (where r."provenance" = 'verified_order' and r."is_demo" = false and round(r."rating") = 3)::int as verified_s3,
           count(*) filter (where r."provenance" = 'verified_order' and r."is_demo" = false and round(r."rating") = 4)::int as verified_s4,
           count(*) filter (where r."provenance" = 'verified_order' and r."is_demo" = false and round(r."rating") = 5)::int as verified_s5,
           count(*) filter (where r."is_demo" = false)::int as real_count,
           coalesce(sum(r."rating") filter (where r."is_demo" = false), 0)::int as real_rating_sum,
           count(*) filter (where r."is_demo" = false and round(r."rating") = 1)::int as real_s1,
           count(*) filter (where r."is_demo" = false and round(r."rating") = 2)::int as real_s2,
           count(*) filter (where r."is_demo" = false and round(r."rating") = 3)::int as real_s3,
           count(*) filter (where r."is_demo" = false and round(r."rating") = 4)::int as real_s4,
           count(*) filter (where r."is_demo" = false and round(r."rating") = 5)::int as real_s5,
           count(*) filter (where r."is_demo" = true)::int as demo_count,
           coalesce(sum(r."rating") filter (where r."is_demo" = true), 0)::int as demo_rating_sum,
           count(*) filter (where r."is_demo" = true and round(r."rating") = 1)::int as demo_s1,
           count(*) filter (where r."is_demo" = true and round(r."rating") = 2)::int as demo_s2,
           count(*) filter (where r."is_demo" = true and round(r."rating") = 3)::int as demo_s3,
           count(*) filter (where r."is_demo" = true and round(r."rating") = 4)::int as demo_s4,
           count(*) filter (where r."is_demo" = true and round(r."rating") = 5)::int as demo_s5
         from "pod_review" r
         where r."status" = 'approved' and r."deleted_at" is null
         group by r."product_id"`
      )

      const now = new Date()
      const activeKeys: string[] = []
      let totalReviews = 0
      for (const row of grouped.rows || []) {
        const pid = String(row.product_id)
        const scopeKey = `product:${pid}`
        activeKeys.push(scopeKey)
        totalReviews += Number(row.total_reviews || 0)
        const newId = `ragg_${randomBytes(12).toString("hex")}`
        await pg.raw(
          `insert into "pod_review_aggregate" (
             "id", "scope_key", "product_id", "product_handle",
             "verified_count", "verified_rating_sum", "verified_s1", "verified_s2", "verified_s3", "verified_s4", "verified_s5",
             "real_count", "real_rating_sum", "real_s1", "real_s2", "real_s3", "real_s4", "real_s5",
             "demo_count", "demo_rating_sum", "demo_s1", "demo_s2", "demo_s3", "demo_s4", "demo_s5",
             "created_at", "updated_at"
           ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           on conflict ("scope_key") do update set
             "product_handle" = excluded."product_handle",
             "verified_count" = excluded."verified_count",
             "verified_rating_sum" = excluded."verified_rating_sum",
             "verified_s1" = excluded."verified_s1",
             "verified_s2" = excluded."verified_s2",
             "verified_s3" = excluded."verified_s3",
             "verified_s4" = excluded."verified_s4",
             "verified_s5" = excluded."verified_s5",
             "real_count" = excluded."real_count",
             "real_rating_sum" = excluded."real_rating_sum",
             "real_s1" = excluded."real_s1",
             "real_s2" = excluded."real_s2",
             "real_s3" = excluded."real_s3",
             "real_s4" = excluded."real_s4",
             "real_s5" = excluded."real_s5",
             "demo_count" = excluded."demo_count",
             "demo_rating_sum" = excluded."demo_rating_sum",
             "demo_s1" = excluded."demo_s1",
             "demo_s2" = excluded."demo_s2",
             "demo_s3" = excluded."demo_s3",
             "demo_s4" = excluded."demo_s4",
             "demo_s5" = excluded."demo_s5",
             "deleted_at" = null,
             "updated_at" = excluded."updated_at"`,
          [
            newId,
            scopeKey,
            pid,
            row.product_handle != null ? String(row.product_handle) : null,
            Number(row.verified_count ?? 0),
            Number(row.verified_rating_sum ?? 0),
            Number(row.verified_s1 ?? 0),
            Number(row.verified_s2 ?? 0),
            Number(row.verified_s3 ?? 0),
            Number(row.verified_s4 ?? 0),
            Number(row.verified_s5 ?? 0),
            Number(row.real_count ?? 0),
            Number(row.real_rating_sum ?? 0),
            Number(row.real_s1 ?? 0),
            Number(row.real_s2 ?? 0),
            Number(row.real_s3 ?? 0),
            Number(row.real_s4 ?? 0),
            Number(row.real_s5 ?? 0),
            Number(row.demo_count ?? 0),
            Number(row.demo_rating_sum ?? 0),
            Number(row.demo_s1 ?? 0),
            Number(row.demo_s2 ?? 0),
            Number(row.demo_s3 ?? 0),
            Number(row.demo_s4 ?? 0),
            Number(row.demo_s5 ?? 0),
            now,
            now,
          ]
        )
      }

      // Remove stale rows (including legacy 'site' row since site summary is derived via SQL SUM)
      if (activeKeys.length > 0) {
        await pg.raw(
          `delete from "pod_review_aggregate" where not ("scope_key" = any(?))`,
          [activeKeys]
        )
      } else {
        await pg.raw(`delete from "pod_review_aggregate"`)
      }

      // Refresh product_type and template_name from product->pod_template link
      await pg.raw(`
        do $$
        begin
          if to_regclass('public.product_product_pod_pod_template') is not null
             and to_regclass('public.pod_template') is not null then
            update "pod_review_aggregate" a
            set "product_type" = lower(coalesce(nullif(trim(t."product_type"), ''), 'other')),
                "template_name" = coalesce(nullif(trim(t."name"), ''), nullif(trim(t."product_type"), ''), 'Other')
            from "product_product_pod_pod_template" l
            join "pod_template" t on t."id" = l."pod_template_id" and t."deleted_at" is null
            where a."product_id" = l."product_id"
              and l."deleted_at" is null
              and a."product_id" is not null;
          end if;
        end $$;
      `)

      await this.backfillAllReviewTopics(pg)
      return { products: activeKeys.length, reviews: totalReviews }
    }

    // Fallback when PG_CONNECTION is not passed
    const byProduct = new Map<
      string,
      {
        handle: string | null
        rows: Array<{
          rating: number
          is_demo: boolean
          provenance?: string | null
          order_line_id?: string | null
          source?: string | null
        }>
      }
    >()
    let totalReviews = 0
    let skip = 0
    while (true) {
      const batch = await this.listReviews({ status: "approved" }, { skip, take: PAGE_SIZE })
      for (const r of batch) {
        totalReviews += 1
        const item = {
          rating: Number(r.rating),
          is_demo: Boolean(r.is_demo),
          provenance: r.provenance ?? null,
          order_line_id: r.order_line_id ?? null,
          source: r.source ?? null,
        }
        const entry = byProduct.get(r.product_id) ?? { handle: r.product_handle ?? null, rows: [] }
        if (!entry.handle && r.product_handle) entry.handle = r.product_handle
        entry.rows.push(item)
        byProduct.set(r.product_id, entry)
      }
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }

    const existingAggs: Array<{ id: string; scope_key: string }> = []
    let aggSkip = 0
    while (true) {
      const aggBatch = await this.listReviewAggregates({}, { skip: aggSkip, take: PAGE_SIZE })
      for (const a of aggBatch) existingAggs.push({ id: a.id, scope_key: a.scope_key })
      if (aggBatch.length < PAGE_SIZE) break
      aggSkip += PAGE_SIZE
    }
    const activeKeys = new Set<string>()
    for (const [productId, data] of byProduct.entries()) {
      const key = `product:${productId}`
      activeKeys.add(key)
      await this.upsertAggregateRow(key, {
        product_id: productId,
        product_handle: data.handle,
        product_type: null,
        template_name: null,
        ...computeAggregateCounters(data.rows),
      })
    }

    const staleIds = existingAggs.filter((a) => !activeKeys.has(a.scope_key)).map((a) => a.id)
    if (staleIds.length > 0) {
      await this.deleteReviewAggregates(staleIds)
    }

    return { products: byProduct.size, reviews: totalReviews }
  }

  private async upsertAggregateRow(
    scopeKey: string,
    values: {
      product_id: string | null
      product_handle: string | null
      product_type?: string | null
      template_name?: string | null
      verified_count: number
      verified_rating_sum: number
      verified_s1: number
      verified_s2: number
      verified_s3: number
      verified_s4: number
      verified_s5: number
      real_count: number
      real_rating_sum: number
      real_s1: number
      real_s2: number
      real_s3: number
      real_s4: number
      real_s5: number
      demo_count: number
      demo_rating_sum: number
      demo_s1: number
      demo_s2: number
      demo_s3: number
      demo_s4: number
      demo_s5: number
    }
  ): Promise<void> {
    const existing = await this.listReviewAggregates({ scope_key: scopeKey }, { take: 1 })
    if (existing[0]) {
      await this.updateReviewAggregates({
        id: existing[0].id,
        ...values,
      })
    } else {
      await this.createReviewAggregates({
        scope_key: scopeKey,
        ...values,
      })
    }
  }

  async getProductAggregateBreakdown(
    filter: { product_id?: string; product_handle?: string },
    options?: { includeDemo?: boolean }
  ): Promise<AggregateBreakdown> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const where: Record<string, unknown> = filter.product_id
      ? { scope_key: `product:${filter.product_id}` }
      : filter.product_handle
        ? { product_handle: filter.product_handle }
        : {}
    if (Object.keys(where).length === 0) {
      return this.getSiteAggregateBreakdown({ includeDemo })
    }
    const rows = await this.listReviewAggregates(where, { take: 1 })
    if (rows[0]) {
      return aggregateRowToBreakdown(rows[0], includeDemo)
    }
    // Check if there are any approved reviews for this product before returning empty
    const sample = await this.listReviews(
      {
        status: "approved",
        ...(filter.product_id ? { product_id: filter.product_id } : {}),
        ...(filter.product_handle ? { product_handle: filter.product_handle } : {}),
      },
      { take: 1 }
    )
    if (sample[0]) {
      await this.refreshAggregatesForProduct(sample[0].product_id, sample[0].product_handle)
      const rebuilt = await this.listReviewAggregates(
        { scope_key: `product:${sample[0].product_id}` },
        { take: 1 }
      )
      return aggregateRowToBreakdown(rebuilt[0], includeDemo)
    }
    return aggregateRowToBreakdown(null, includeDemo)
  }

  async listAllApprovedReviewsForProduct(
    filter: {
      product_id?: string
      product_handle?: string
    },
    options?: { includeDemo?: boolean }
  ): Promise<ReviewRecord[]> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const out: ReviewRecord[] = []
    let skip = 0
    while (true) {
      const where: Record<string, unknown> = { status: "approved" }
      if (!includeDemo) where.is_demo = false
      if (filter.product_id) where.product_id = filter.product_id
      if (filter.product_handle) where.product_handle = filter.product_handle

      const batch = await this.listReviews(where, {
        skip,
        take: PAGE_SIZE,
        order: { created_at: "DESC" },
      })

      for (const row of batch) {
        if (!includeDemo && Boolean(row.is_demo)) continue
        out.push(mapReviewRow(row))
      }

      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    out.sort((a, b) => {
      const aMs = (a.reviewed_at ?? a.created_at).getTime()
      const bMs = (b.reviewed_at ?? b.created_at).getTime()
      return bMs - aMs
    })
    return out
  }

  async listRecentApprovedReviews(
    limit = 6,
    options?: { includeDemo?: boolean }
  ): Promise<{ total: number; reviews: ReviewRecord[] }> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const safeLimit = Math.max(1, Math.min(24, Math.floor(limit)))
    const where: Record<string, unknown> = { status: "approved" }
    if (!includeDemo) where.is_demo = false

    const [rows, total] = await this.listAndCountReviews(where, {
      skip: 0,
      take: safeLimit,
      order: { created_at: "DESC" },
    })

    return {
      total,
      reviews: rows
        .filter((row) => includeDemo || !Boolean(row.is_demo))
        .map(mapReviewRow),
    }
  }

  async getApprovedSummaryForProduct(
    filter: {
      product_id?: string
      product_handle?: string
    },
    options?: { includeDemo?: boolean; verifiedOnly?: boolean }
  ): Promise<ReviewSummaryStats> {
    const breakdown = await this.getProductAggregateBreakdown(filter, options)
    if (options?.verifiedOnly) return breakdown.verified
    return breakdown.display
  }

  async getApprovedSummariesByProductIds(
    productIds: string[],
    options?: { includeDemo?: boolean; verifiedOnly?: boolean }
  ): Promise<Map<string, ReviewSummaryStats>> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const unique = [...new Set(productIds.filter(Boolean))]
    const out = new Map<string, ReviewSummaryStats>()
    if (unique.length === 0) return out

    const missingIds: string[] = []
    for (let i = 0; i < unique.length; i += PAGE_SIZE) {
      const chunk = unique.slice(i, i + PAGE_SIZE)
      const scopeKeys = chunk.map((id) => `product:${id}`)
      const aggRows = await this.listReviewAggregates({ scope_key: scopeKeys }, { take: chunk.length })
      const found = new Set<string>()
      for (const row of aggRows) {
        if (!row.product_id) continue
        found.add(row.product_id)
        const bd = aggregateRowToBreakdown(row, includeDemo)
        const stats = options?.verifiedOnly ? bd.verified : bd.display
        if (stats.count > 0) {
          out.set(row.product_id, stats)
        }
      }
      for (const id of chunk) {
        if (!found.has(id)) missingIds.push(id)
      }
    }

    // Fallback for any product not yet in pod_review_aggregate
    if (missingIds.length > 0) {
      const grouped = new Map<string, Array<{ rating: number }>>()
      for (let i = 0; i < missingIds.length; i += PAGE_SIZE) {
        const chunk = missingIds.slice(i, i + PAGE_SIZE)
        let skip = 0
        while (true) {
          const where: Record<string, unknown> = { product_id: chunk, status: "approved" }
          if (!includeDemo) where.is_demo = false
          if (options?.verifiedOnly) where.provenance = "verified_order"
          const batch = await this.listReviews(where, { skip, take: PAGE_SIZE })
          for (const r of batch) {
            if (!includeDemo && Boolean(r.is_demo)) continue
            if (options?.verifiedOnly && normalizeReviewProvenance(r) !== "verified_order") continue
            const list = grouped.get(r.product_id) ?? []
            list.push({ rating: Number(r.rating) })
            grouped.set(r.product_id, list)
          }
          if (batch.length < PAGE_SIZE) break
          skip += PAGE_SIZE
        }
      }
      for (const [pid, list] of grouped.entries()) {
        out.set(pid, computeReviewSummary(list))
      }
    }

    return out
  }

  async countHelpfulVotesByReviewIds(
    reviewIds: string[],
    options?: { includeDemo?: boolean }
  ): Promise<Map<string, number>> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const unique = [...new Set(reviewIds.filter(Boolean))]
    const counts = new Map<string, number>()
    for (let i = 0; i < unique.length; i += PAGE_SIZE) {
      const chunk = unique.slice(i, i + PAGE_SIZE)
      let skip = 0
      while (true) {
        const where: Record<string, unknown> = { review_id: chunk }
        if (!includeDemo) where.is_demo = false
        const batch = await this.listReviewHelpfulVotes(where, { skip, take: PAGE_SIZE })
        for (const vote of batch) {
          if (!includeDemo && Boolean(vote.is_demo)) continue
          counts.set(vote.review_id, (counts.get(vote.review_id) ?? 0) + 1)
        }
        if (batch.length < PAGE_SIZE) break
        skip += PAGE_SIZE
      }
    }
    return counts
  }

  async recordRealReviewPhotos(
    reviewId: string,
    productId: string,
    urls: string[]
  ): Promise<void> {
    if (!urls.length) return
    await this.createReviewPhotos(
      urls.map((url) => ({
        review_id: reviewId,
        product_id: productId,
        url,
        is_demo: false,
      }))
    )
  }

  /**
   * Always re-reads the first page (skip: 0) until zero rows remain,
   * so deleting rows never skips the next page.
   */
  async deleteReviewArtifacts(reviewId: string): Promise<void> {
    while (true) {
      const photos = await this.listReviewPhotos({ review_id: reviewId }, { skip: 0, take: PAGE_SIZE })
      if (photos.length === 0) break
      await this.deleteReviewPhotos(photos.map((p) => p.id))
      if (photos.length < PAGE_SIZE) break
    }
    while (true) {
      const votes = await this.listReviewHelpfulVotes(
        { review_id: reviewId },
        { skip: 0, take: PAGE_SIZE }
      )
      if (votes.length === 0) break
      await this.deleteReviewHelpfulVotes(votes.map((v) => v.id))
      if (votes.length < PAGE_SIZE) break
    }
    if (
      typeof this.listReviewTopics === "function" &&
      (Object.prototype.hasOwnProperty.call(this, "listReviewTopics") ||
        Boolean((this as unknown as { baseRepository_?: unknown }).baseRepository_))
    ) {
      while (true) {
        const topics = await this.listReviewTopics(
          { review_id: reviewId },
          { skip: 0, take: PAGE_SIZE }
        )
        if (topics.length === 0) break
        await this.deleteReviewTopics(topics.map((t) => t.id))
        if (topics.length < PAGE_SIZE) break
      }
    }
  }
}

export default ReviewsModuleService
