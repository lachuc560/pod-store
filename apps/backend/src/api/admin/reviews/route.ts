import { errorMessage } from "../../../lib/error-message"
import { randomBytes } from "node:crypto"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IFileModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { adminImageUrl } from "../../../lib/admin-image-url"
import { buildProductHandle } from "../../../lib/catalog-data"
import { graphAllPaged, type QueryGraphLike } from "../../../lib/pagination"
import { syncProductsInSearch } from "../../../lib/search-index"
import { revalidateStorefrontTags } from "../../../lib/storefront-revalidate"
import { resolvePgConnectionOptional } from "../../../lib/upload-attachments"
import { POD_MODULE } from "../../../modules/pod"
import type PodModuleService from "../../../modules/pod/service"
import { REVIEWS_MODULE } from "../../../modules/reviews"
import type ReviewsModuleService from "../../../modules/reviews/service"
import {
  buildImportOrderLineKey,
  extractReviewPhotos,
  normalizeImportSource,
  normalizeReviewProvenance,
} from "../../../modules/reviews/service"
import { PhotoUploadError, validateAndReencodePhoto } from "../../store/pod/uploads/route"

const ALLOWED_STATUSES = new Set(["pending", "approved", "rejected"])
// Strictly local controlled paths only — remote http(s) URLs are rejected (Item 18)
const ALLOWED_LOCAL_PHOTO_PATH_RE = /^\/(?:img|api\/uploads)\/[a-zA-Z0-9._/-]{3,160}$/

function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null
    return parsed.toString()
  } catch {
    return null
  }
}

function isSafeLocalPhotoPath(raw: string): boolean {
  if (!ALLOWED_LOCAL_PHOTO_PATH_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("\\")) return false
  return true
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const statusParam =
    typeof req.query?.status === "string" ? req.query.status.trim().toLowerCase() : "pending"
  const rawPage = Number(req.query?.page ?? 1)
  const rawLimit = Number(req.query?.limit ?? 20)
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(100, Math.floor(rawLimit)) : 20

  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)

  const where: Record<string, unknown> = {}
  if (ALLOWED_STATUSES.has(statusParam)) {
    where.status = statusParam
  }

  const [rows, total] = await reviewsService.listAndCountReviews(where, {
    skip: (page - 1) * limit,
    take: limit,
    order: { created_at: "DESC" },
  })

  const [, pendingCount] = await reviewsService.listAndCountReviews({ status: "pending" }, { take: 1 })
  const [, approvedCount] = await reviewsService.listAndCountReviews({ status: "approved" }, { take: 1 })
  const [, rejectedCount] = await reviewsService.listAndCountReviews({ status: "rejected" }, { take: 1 })

  res.status(200).json({
    reviews: rows.map((r) => {
      const provenance = normalizeReviewProvenance(r)
      return {
        id: r.id,
        product_id: r.product_id,
        product_handle: r.product_handle,
        order_id: r.order_id,
        order_line_id: r.order_line_id,
        author_name: r.author_name,
        author_email: r.author_email,
        rating: Number(r.rating),
        title: r.title,
        body: r.body,
        photos: extractReviewPhotos(r.photos),
        photo_urls: extractReviewPhotos(r.photos).map(adminImageUrl),
        verified: provenance === "verified_order",
        provenance,
        external_id: r.external_id ?? null,
        source: r.source ?? null,
        source_url: r.source_url ?? null,
        order_ref: r.order_ref ?? null,
        reviewed_at: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
        status: r.status,
        moderation_note: r.moderation_note ?? null,
        moderated_at: r.moderated_at ? new Date(r.moderated_at).toISOString() : null,
        created_at: new Date(r.created_at).toISOString(),
      }
    }),
    counts: {
      pending: pendingCount,
      approved: approvedCount,
      rejected: rejectedCount,
    },
    page,
    limit,
    total,
  })
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as Record<string, unknown>

  // Strict boolean check for approve (Item 17): only exact boolean true approves; non-boolean types return 400.
  if (body.approve !== undefined && typeof body.approve !== "boolean") {
    res.status(400).json({ error: "approve must be a boolean (true or false)." })
    return
  }
  const approve = body.approve === true

  const rating = Number(body.rating)
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    res.status(400).json({ error: "Rating must be a whole number from 1 to 5." })
    return
  }

  const authorName =
    typeof body.author_name === "string" ? body.author_name.trim().replace(/\s+/g, " ") : ""
  if (authorName.length < 1 || authorName.length > 80) {
    res.status(400).json({ error: "author_name must be between 1 and 80 characters." })
    return
  }

  const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ") : ""
  if (title.length < 2 || title.length > 120) {
    res.status(400).json({ error: "title must be between 2 and 120 characters." })
    return
  }

  const textBody = typeof body.body === "string" ? body.body.trim() : ""
  if (textBody.length < 5 || textBody.length > 2000) {
    res.status(400).json({ error: "body must be between 5 and 2000 characters." })
    return
  }

  const source = typeof body.source === "string" ? body.source.trim() : ""
  const externalId = typeof body.external_id === "string" ? body.external_id.trim() : ""
  const orderRef = typeof body.order_ref === "string" ? body.order_ref.trim() : ""
  const rawSourceUrl = typeof body.source_url === "string" ? body.source_url.trim() : ""
  const sourceUrl = rawSourceUrl ? normalizeHttpUrl(rawSourceUrl) : null

  if (!source) {
    res.status(400).json({ error: "source is required." })
    return
  }
  if (!externalId || externalId.length > 120) {
    res.status(400).json({ error: "external_id is required (1 to 120 characters)." })
    return
  }
  if (rawSourceUrl && !sourceUrl) {
    res.status(400).json({ error: "source_url must be a valid http or https URL." })
    return
  }

  let reviewedAt: Date | null = null
  if (typeof body.date === "string" && body.date.trim()) {
    const parsedDate = new Date(body.date.trim())
    if (Number.isNaN(parsedDate.getTime())) {
      res.status(400).json({ error: "date must be a valid ISO date." })
      return
    }
    reviewedAt = parsedDate
  }

  // Reject remote photo URLs strictly (Item 18).
  const rawPhotos: string[] = []
  if (typeof body.photo === "string" && body.photo.trim()) {
    rawPhotos.push(body.photo.trim())
  }
  if (Array.isArray(body.photos)) {
    for (const p of body.photos) {
      if (typeof p === "string" && p.trim()) rawPhotos.push(p.trim())
    }
  }
  const photos: string[] = []
  for (const p of rawPhotos.slice(0, 4)) {
    if (/^(?:https?:)?\/\//i.test(p)) {
      res.status(400).json({
        error: "Remote photo URLs are not allowed for imported reviews. Copy local files into store storage.",
      })
      return
    }
    if (!isSafeLocalPhotoPath(p)) {
      res.status(400).json({ error: "Invalid local photo path." })
      return
    }
    if (!photos.includes(p)) photos.push(p)
  }

  // Resolve product by product_id, product_handle, or design_uid + template
  const explicitProductId = typeof body.product_id === "string" ? body.product_id.trim() : ""
  const designUid = typeof body.design_uid === "string" ? body.design_uid.trim() : ""
  const templateHandle = typeof body.template === "string" ? body.template.trim() : ""
  const explicitHandle =
    typeof body.product_handle === "string" && body.product_handle.trim()
      ? body.product_handle.trim()
      : designUid && templateHandle
        ? buildProductHandle(designUid, templateHandle)
        : ""

  if (!explicitProductId && !explicitHandle) {
    res.status(400).json({
      error: "Provide product_id, product_handle, or both design_uid and template.",
    })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const filter = explicitProductId ? { id: explicitProductId } : { handle: explicitHandle }
  const products = await graphAllPaged<{ id: string; handle: string }>(
    query,
    "product",
    ["id", "handle"],
    filter
  )
  const product = products[0]
  if (!product) {
    res.status(404).json({ error: "Target product not found." })
    return
  }

  const orderLineKey = buildImportOrderLineKey(source, externalId)
  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)

  const existing = await reviewsService.listReviews({ order_line_id: orderLineKey }, { take: 1 })
  if (existing.length > 0) {
    res.status(200).json({
      ok: true,
      duplicate: true,
      review: {
        id: existing[0].id,
        product_id: existing[0].product_id,
        product_handle: existing[0].product_handle,
        status: existing[0].status,
        provenance: normalizeReviewProvenance(existing[0]),
        verified: false,
        external_id: existing[0].external_id ?? externalId,
        source: existing[0].source ?? null,
      },
    })
    return
  }

  // Optional local photo ingestion (base64 file data uploaded by import tool -> stored in Modules.FILE)
  const ingestedUploadIds: string[] = []
  if (Array.isArray(body.photo_files)) {
    const fileModuleService = req.scope.resolve<IFileModuleService>(Modules.FILE)
    const podService = req.scope.resolve<PodModuleService>(POD_MODULE)
    for (const item of body.photo_files.slice(0, 4)) {
      if (!item || typeof item !== "object") continue
      const contentB64 = (item as { content_base64?: unknown }).content_base64
      if (typeof contentB64 !== "string" || !contentB64.trim()) continue
      const buf = Buffer.from(contentB64, "base64")
      let processed
      try {
        processed = await validateAndReencodePhoto(buf)
      } catch (err) {
        const msg = err instanceof PhotoUploadError ? err.message : "Invalid imported photo file."
        res.status(400).json({ error: msg })
        return
      }
      const storageName = `pod-upload-import-${randomBytes(16).toString("hex")}.${processed.ext}`
      const savedFiles = await fileModuleService.createFiles([
        {
          filename: storageName,
          mimeType: processed.mimeType,
          content: processed.buffer.toString("base64"),
          access: "private",
        },
      ])
      const saved = savedFiles[0]
      if (saved?.id) {
        const upl = await podService.createPodUploads({
          storage_key: saved.id,
          byte_size: processed.buffer.length,
          width: processed.width,
          height: processed.height,
          content_type: processed.mimeType,
          owner_token: "admin-import",
          purpose: "review",
          owner_key: orderLineKey,
          attached_cart_id: null,
          attached_order_id: null,
          attached_entity_type: "review",
          attached_entity_id: null,
        })
        ingestedUploadIds.push(upl.id)
        const storedUrl = `/api/uploads/${encodeURIComponent(upl.id)}`
        if (!photos.includes(storedUrl)) photos.push(storedUrl)
      }
    }
  }

  const status = approve ? "approved" : "pending"
  const now = new Date()

  // Imported reviews are NEVER marked verified_order / verified: true (Item 16).
  const created = await reviewsService.createReviews({
    product_id: product.id,
    product_handle: product.handle,
    order_id: orderRef ? `import:${normalizeImportSource(source)}:${orderRef}` : orderLineKey,
    order_line_id: orderLineKey,
    author_name: authorName,
    author_email:
      typeof body.author_email === "string" && body.author_email.trim()
        ? body.author_email.trim()
        : "imported@example.invalid",
    rating,
    title,
    body: textBody,
    photos: { items: photos },
    has_photos: photos.length > 0,
    verified: false,
    provenance: "imported",
    external_id: externalId,
    source,
    source_url: sourceUrl,
    order_ref: orderRef || null,
    reviewed_at: reviewedAt ?? now,
    status,
    moderation_note: approve ? "Approved on import" : null,
    moderated_at: approve ? now : null,
    is_demo: false,
  })

  if (ingestedUploadIds.length > 0) {
    const podService = req.scope.resolve<PodModuleService>(POD_MODULE)
    for (const uplId of ingestedUploadIds) {
      await podService.updatePodUploads({
        id: uplId,
        status: "attached",
        attached_entity_type: "review",
        attached_entity_id: created.id,
      })
    }
  }

  if (photos.length > 0 && typeof reviewsService.recordRealReviewPhotos === "function") {
    await reviewsService.recordRealReviewPhotos(created.id, product.id, photos)
  }

  if (approve) {
    const pg = resolvePgConnectionOptional(req.scope)
    let productType: string | null = null
    let templateName: string | null = null
    try {
      const { data: prodMetaRows } = await query.graph({
        entity: "product",
        fields: ["id", "pod_template.product_type", "pod_template.name"],
        filters: { id: product.id },
      })
      const pm = (prodMetaRows as Array<{ pod_template?: { product_type?: string; name?: string } }>)[0]
      if (pm?.pod_template) {
        productType = (pm.pod_template.product_type || "other").toLowerCase()
        templateName = pm.pod_template.name || pm.pod_template.product_type || "Other"
      }
    } catch {
      // Non-fatal
    }

    if (pg && typeof reviewsService.applyProductAggregateDeltaSql === "function") {
      const conn = {
        async execute(sql: string, params?: unknown[]) {
          const r = await pg.raw(sql, params)
          return r.rows || []
        },
      }
      await reviewsService.applyProductAggregateDeltaSql(
        conn,
        {
          product_id: product.id,
          product_handle: product.handle,
          rating,
          is_demo: false,
          provenance: "imported",
          order_line_id: orderLineKey,
          source,
        },
        1,
        { product_type: productType, template_name: templateName, now }
      )
      await reviewsService.syncReviewTopicsSql(conn, created.id, title, textBody, true, now)
    } else if (typeof reviewsService.refreshAggregatesForProduct === "function") {
      await reviewsService.refreshAggregatesForProduct(product.id, product.handle, pg, {
        product_type: productType,
        template_name: templateName,
      })
    }
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    try {
      await syncProductsInSearch(req.scope, [product.id])
    } catch (err) {
      logger.warn(
        `Search sync after review import failed for ${product.id}: ${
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
        `product:${product.handle}`,
        `reviews:${product.handle}`,
      ],
      logger
    )
  }

  res.status(201).json({
    ok: true,
    duplicate: false,
    review: {
      id: created.id,
      product_id: created.product_id,
      product_handle: created.product_handle,
      status: created.status,
      provenance: "imported",
      verified: false,
      external_id: created.external_id ?? externalId,
      source: created.source ?? null,
      source_url: created.source_url ?? null,
      order_ref: created.order_ref ?? null,
      reviewed_at: created.reviewed_at ? new Date(created.reviewed_at).toISOString() : null,
    },
  })
}
